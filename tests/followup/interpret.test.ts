import { interpret } from "../../src/followup/interpret.js";
import type { ConversationState } from "../../src/store/db.js";
import { fakeLlm, item } from "../helpers/fixtures.js";

const coat = item({ id: "item1", label: "코트", queries: ["베이지 울 하프코트"] });
const slacks = item({ id: "item2", label: "슬랙스", category: "슬랙스", prominence: 2 });
const state = (over: Partial<ConversationState> = {}): ConversationState => ({
  requestId: "r1",
  recognition: { items: [coat, slacks], targetId: "item1", constraints: {} },
  targetId: "item1",
  constraints: {},
  framePaths: [],
  lastCardPrices: [89000, 39900, 219000],
  updatedAt: 0,
  ...over,
});
const raw = (over: Record<string, unknown> = {}) => ({
  intent: "refine",
  targetIndex: null,
  cheaper: false,
  maxPrice: null,
  minPrice: null,
  color: null,
  queries: null,
  ...over,
});

test("더 싼 거 → 지난 답장 최저가보다 1원 낮은 상한", async () => {
  const { llm } = fakeLlm({ followup: raw({ cheaper: true }) });
  const r = await interpret("더 싼 거 없어?", state(), llm);
  expect(r.followUp).toEqual({ intent: "search", targetId: "item1", constraints: { maxPrice: 39899 }, queriesOverride: null });
  expect(r.costKrw).toBe(10);
  expect(r.model).toBe("fake/followup");
});

test("5만 원 이하 → 명시된 상한이 우선", async () => {
  const { llm } = fakeLlm({ followup: raw({ cheaper: true, maxPrice: 50000 }) });
  const r = await interpret("5만 원 이하로", state(), llm);
  expect(r.followUp).toMatchObject({ constraints: { maxPrice: 50000 } });
});

test("refine은 이전 조건 위에 덮어쓴다", async () => {
  const { llm } = fakeLlm({ followup: raw({ minPrice: 100000 }) });
  const r = await interpret("10만 원 이상으로", state({ constraints: { maxPrice: 300000, color: "검정" } }), llm);
  expect(r.followUp).toMatchObject({ targetId: "item1", constraints: { maxPrice: 300000, minPrice: 100000, color: "검정" } });
});

test("바지도 → 대상이 바뀌고 이전 조건은 지워진다", async () => {
  const { llm } = fakeLlm({ followup: raw({ intent: "new_target", targetIndex: 1 }) });
  const r = await interpret("바지도 찾아줘", state({ constraints: { maxPrice: 30000 } }), llm);
  expect(r.followUp).toEqual({ intent: "search", targetId: "item2", constraints: {}, queriesOverride: null });
});

test("대상을 바꾸면서 준 조건은 반영한다", async () => {
  const { llm } = fakeLlm({ followup: raw({ intent: "new_target", targetIndex: 1, maxPrice: 40000 }) });
  const r = await interpret("바지는 4만 원 이하로", state({ constraints: { color: "검정" } }), llm);
  expect(r.followUp).toMatchObject({ targetId: "item2", constraints: { maxPrice: 40000 } });
});

test("검정으로 → 색 조건과 새 검색어", async () => {
  const { llm } = fakeLlm({ followup: raw({ color: "검정", queries: ["검정 울 하프코트"] }) });
  const r = await interpret("검정으로 찾아줘", state(), llm);
  expect(r.followUp).toEqual({ intent: "search", targetId: "item1", constraints: { color: "검정" }, queriesOverride: ["검정 울 하프코트"] });
});

test("색을 바꿨는데 새 검색어가 없으면 override 없음", async () => {
  const { llm } = fakeLlm({ followup: raw({ color: "검정", queries: [] }) });
  expect((await interpret("검정", state(), llm)).followUp).toMatchObject({ queriesOverride: null });
});

test("색 조건이 없으면 llm이 준 검색어는 쓰지 않는다", async () => {
  const { llm } = fakeLlm({ followup: raw({ cheaper: true, queries: ["엉뚱한 검색어"] }) });
  expect((await interpret("더 싼 거", state(), llm)).followUp).toMatchObject({ queriesOverride: null });
});

test("무관한 말 → help", async () => {
  const { llm } = fakeLlm({ followup: raw({ intent: "unrelated" }) });
  expect((await interpret("오늘 날씨 어때?", state(), llm)).followUp).toEqual({ intent: "help" });
});

test("없는 품목 번호 → help", async () => {
  const { llm } = fakeLlm({ followup: raw({ intent: "new_target", targetIndex: 7 }) });
  expect((await interpret("모자도", state(), llm)).followUp).toEqual({ intent: "help" });
  const { llm: llm2 } = fakeLlm({ followup: raw({ intent: "new_target", targetIndex: null }) });
  expect((await interpret("모자도", state(), llm2)).followUp).toEqual({ intent: "help" });
});

test("지난 카드가 없으면 cheaper는 조건을 바꾸지 않는다", async () => {
  const { llm } = fakeLlm({ followup: raw({ cheaper: true }) });
  const r = await interpret("더 싼 거", state({ lastCardPrices: [], constraints: { maxPrice: 70000 } }), llm);
  expect(r.followUp).toMatchObject({ constraints: { maxPrice: 70000 } });
});

test("llm에는 글, 품목 목록, 현재 대상과 검색어가 들어가고 이미지는 없다", async () => {
  const { llm, calls } = fakeLlm({ followup: raw() });
  await interpret("검정으로", state(), llm);
  expect(calls[0].step).toBe("followup");
  expect(calls[0].content.every((c) => c.type === "text")).toBe(true);
  const text = calls[0].content.map((c) => (c as { text: string }).text).join("\n");
  expect(text).toContain("검정으로");
  expect(text).toContain("0: 코트");
  expect(text).toContain("1: 슬랙스");
  expect(text).toContain("베이지 울 하프코트");
});
