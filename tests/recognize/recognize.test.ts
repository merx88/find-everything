import { pickTarget, recognize } from "../../src/recognize/recognize.js";
import { fakeLlm, item, jpeg } from "../helpers/fixtures.js";

const items = [
  item({ id: "item1", scope: "out", prominence: 1 }),
  item({ id: "item2", scope: "in", prominence: 3 }),
  item({ id: "item3", scope: "in", prominence: 2 }),
];

test("말없이 공유하면 범위 안에서 가장 눈에 띄는 품목", () => {
  expect(pickTarget(items, null)).toBe("item3");
});

test("사용자가 지목하면 범위 밖이어도 그 품목", () => {
  expect(pickTarget(items, 0)).toBe("item1");
});

test("범위 안 품목이 없으면 전체에서 가장 눈에 띄는 품목", () => {
  const outs = [item({ id: "item1", scope: "out", prominence: 2 }), item({ id: "item2", scope: "out", prominence: 1 })];
  expect(pickTarget(outs, null)).toBe("item2");
});

test("품목이 없으면 null", () => {
  expect(pickTarget([], null)).toBeNull();
});

test("잘못된 지목 번호는 무시", () => {
  expect(pickTarget(items, 9)).toBe("item3");
  expect(pickTarget(items, -1)).toBe("item3");
});

const rawItem = (over: Record<string, unknown> = {}) => ({
  label: "코트",
  category: "코트",
  scope: "in",
  color: "베이지",
  material: "울",
  fit: "하프",
  details: ["더블 버튼"],
  brand: null,
  productName: null,
  brandSource: null,
  prominence: 1,
  frameIndex: 0,
  box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
  queries: ["베이지 울 하프코트"],
  exactQuery: null,
  ...over,
});

test("recognize는 id를 붙이고 값을 다듬는다", async () => {
  const { llm } = fakeLlm({
    recognize: {
      items: [
        rawItem({
          label: "가".repeat(25),
          box: { x: -1, y: 0, w: 3, h: 1 },
          queries: ["a", "b", "c", "d", "e"],
          frameIndex: 7,
        }),
        rawItem({ label: "슬랙스", category: "슬랙스", prominence: 2 }),
      ],
      userNamedItem: false, userTargetIndex: null,
      maxPrice: 50000,
      minPrice: null,
      color: null,
    },
  });
  const r = await recognize({ frames: [await jpeg()], text: "5만원 이하" }, llm);
  expect(r.recognition.items.map((i) => i.id)).toEqual(["item1", "item2"]);
  expect(r.recognition.items[0].label).toHaveLength(20);
  expect(r.recognition.items[0].box).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  expect(r.recognition.items[0].queries).toEqual(["a", "b", "c"]);
  expect(r.recognition.items[0].frameIndex).toBe(0);
  expect(r.recognition.constraints).toEqual({ maxPrice: 50000 });
  expect(r.recognition.targetId).toBe("item1");
  expect(r.costKrw).toBe(10);
  expect(r.model).toBe("fake/recognize");
});

test("사용자가 지목한 품목이 대상이 된다", async () => {
  const { llm } = fakeLlm({
    recognize: {
      items: [rawItem(), rawItem({ label: "슬랙스", category: "슬랙스", prominence: 2 })],
      userNamedItem: false, userTargetIndex: 1,
      maxPrice: null,
      minPrice: null,
      color: "검정",
    },
  });
  const r = await recognize({ frames: [await jpeg()], text: "바지만 검정으로" }, llm);
  expect(r.recognition.targetId).toBe("item2");
  expect(r.recognition.constraints).toEqual({ color: "검정" });
});

test("품목이 없으면 targetId는 null", async () => {
  const { llm } = fakeLlm({ recognize: { items: [], userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null } });
  const r = await recognize({ frames: [await jpeg()] }, llm);
  expect(r.recognition).toEqual({ items: [], targetId: null, constraints: {}, userNamedItem: false });
});

test("빈 브랜드 문자열은 null로, 검색어가 없으면 종류와 색으로 채운다", async () => {
  const { llm } = fakeLlm({
    recognize: {
      items: [rawItem({ brand: "  ", productName: "", queries: [] })],
      userNamedItem: false, userTargetIndex: null,
      maxPrice: null,
      minPrice: null,
      color: null,
    },
  });
  const r = await recognize({ frames: [await jpeg()] }, llm);
  expect(r.recognition.items[0].brand).toBeNull();
  expect(r.recognition.items[0].productName).toBeNull();
  expect(r.recognition.items[0].queries).toEqual(["베이지 코트"]);
});

test("llm에 장면 수만큼 이미지와 캡션, 사용자 글이 들어간다", async () => {
  const { llm, calls } = fakeLlm({ recognize: { items: [], userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null } });
  const a = await jpeg();
  const b = await jpeg(100, 100);
  await recognize({ frames: [a, b], caption: "오늘의 코디 @brand", text: "이 코트 찾아줘" }, llm);
  const call = calls[0];
  expect(call.step).toBe("recognize");
  const images = call.content.filter((c) => c.type === "image");
  expect(images).toHaveLength(2);
  const text = call.content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
  expect(text).toContain("장면 0");
  expect(text).toContain("장면 1");
  expect(text).toContain("오늘의 코디 @brand");
  expect(text).toContain("이 코트 찾아줘");
  expect(call.system).toMatch(/누구인지/);
});

test("영역이 잘못돼 장면 전체로 바꾼 품목은 boxUncertain으로 표시한다", async () => {
  const { llm } = fakeLlm({
    recognize: {
      items: [
        rawItem({ box: { x: 0.5, y: 0.5, w: 0, h: 0.3 } }),
        rawItem({ box: { x: 0, y: 0, w: 1, h: 1 } }),
        rawItem({ box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } }),
      ],
      userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null,
    },
  });
  const r = await recognize({ frames: [await jpeg()] }, llm);
  expect(r.recognition.items.map((i) => i.boxUncertain === true)).toEqual([true, false, false]);
});

test("exactQuery와 userNamedItem을 싣는다", async () => {
  const { llm } = fakeLlm({
    recognize: {
      items: [rawItem({ exactQuery: " Mardi Mercredi Flowermardi sweatshirt " }), rawItem({ exactQuery: "" }), rawItem()],
      userNamedItem: true, userTargetIndex: 1, maxPrice: null, minPrice: null, color: null,
    },
  });
  const r = await recognize({ frames: [await jpeg()], text: "이 맨투맨 찾아줘" }, llm);
  expect(r.recognition.items.map((i) => i.exactQuery)).toEqual(["Mardi Mercredi Flowermardi sweatshirt", null, null]);
  expect(r.recognition.userNamedItem).toBe(true);
  expect(r.userTargetFound).toBe(true);
});

test("지목한 물건을 장면에서 못 찾으면 userTargetFound가 false", async () => {
  const { llm } = fakeLlm({ recognize: { items: [rawItem()], userNamedItem: true, userTargetIndex: null, maxPrice: null, minPrice: null, color: null } });
  const r = await recognize({ frames: [await jpeg()], text: "팔찌 찾아줘" }, llm);
  expect(r.recognition.userNamedItem).toBe(true);
  expect(r.userTargetFound).toBe(false);
  expect(r.recognition.targetId).toBe("item1");
});

test("지목하지 않았으면 userTargetFound는 true", async () => {
  const { llm } = fakeLlm({ recognize: { items: [rawItem()], userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null } });
  expect((await recognize({ frames: [await jpeg()] }, llm)).userTargetFound).toBe(true);
});

test("지시문에 영문 검색어와 지목 여부 안내가 있다", async () => {
  const { llm, calls } = fakeLlm({ recognize: { items: [], userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null } });
  await recognize({ frames: [await jpeg()] }, llm);
  expect(calls[0].system).toContain("exactQuery");
  expect(calls[0].system).toContain("userNamedItem");
});

test("사진 출처 단서가 llm에 들어가고 brandSource로 source를 받는다", async () => {
  const { llm, calls } = fakeLlm({
    recognize: { items: [rawItem({ brand: "AAPE", brandSource: "source" })], userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null },
  });
  const r = await recognize({ frames: [await jpeg()], sourceClues: ["AAPE TAPS ALPHA DRIVE ONE - AAPE.COM / AAPE.COM", "에이프(@aape) 화보 / Instagram"] }, llm);
  const text = calls[0].content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
  expect(text).toContain("사진 출처 단서");
  expect(text).toContain("AAPE TAPS ALPHA DRIVE ONE - AAPE.COM / AAPE.COM");
  expect(r.recognition.items[0]).toMatchObject({ brand: "AAPE", brandSource: "source" });
  expect(calls[0].system).toContain("사진 출처 단서");
});

test("출처 단서가 없으면 그 항목을 넣지 않는다", async () => {
  const { llm, calls } = fakeLlm({ recognize: { items: [], userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null } });
  await recognize({ frames: [await jpeg()] }, llm);
  const text = calls[0].content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
  expect(text).not.toContain("사진 출처 단서");
});
