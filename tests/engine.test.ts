import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LinkConverter } from "../src/affiliate/converters.js";
import { loadConfig } from "../src/config.js";
import { createEngine, type Engine } from "../src/engine.js";
import { LlmOutputError, type Llm, type LlmCall } from "../src/llm/client.js";
import { MSG } from "../src/reply/messages.js";
import { openStore, type Store } from "../src/store/db.js";
import type { Constraints, EngineRequest, EngineResult, OutMessage, Product, ShoppingProvider } from "../src/types.js";
import { jpeg } from "./helpers/fixtures.js";

const T0 = Date.parse("2026-12-21T12:00:00+09:00");

const rawItem = (over: Record<string, unknown> = {}) => ({
  label: "코트", category: "코트", scope: "in", color: "베이지", material: "울", fit: "하프", details: [],
  brand: null, productName: null, brandSource: null, prominence: 1, frameIndex: 0,
  box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, queries: ["베이지 울 하프코트"], exactQuery: null, ...over,
});
const recognition = (items: unknown[], over: Record<string, unknown> = {}) => ({
  items, userNamedItem: false, userTargetIndex: null, maxPrice: null, minPrice: null, color: null, ...over,
});
const product = (id: string, over: Partial<Product> = {}): Product => ({
  key: `naver:${id}`, title: `상품 ${id}`, brand: null, mall: "A몰", price: 50000,
  link: `https://shop.example/${id}`, imageUrl: `https://img.example/${id}.jpg`, provider: "naver", ...over,
});

interface World {
  recognize?: unknown;
  /** 상품 제목 → 판정. 없는 제목은 similar */
  verdicts?: Record<string, string>;
  followup?: unknown;
  products?: Record<string, Product[]>;
  llmDelayMs?: number;
  llmError?: Error;
  dailyLimit?: number;
  timeoutMs?: number;
  converters?: LinkConverter[];
  env?: Record<string, string>;
}

let photo: Buffer;
let frame: Buffer;
beforeAll(async () => {
  photo = await jpeg(300, 300);
  frame = await jpeg(600, 800);
});

function setup(world: World) {
  const dir = mkdtempSync(join(tmpdir(), "fe-engine-"));
  const store: Store = openStore(dir);
  const llmCalls: LlmCall<unknown>[] = [];
  const llm: Llm = {
    async call<T>(req: LlmCall<T>) {
      llmCalls.push(req as LlmCall<unknown>);
      if (world.llmDelayMs) await new Promise((r) => setTimeout(r, world.llmDelayMs));
      if (world.llmError) throw world.llmError;
      let raw: unknown;
      if (req.step === "recognize") raw = world.recognize;
      else if (req.step === "followup") raw = world.followup;
      else {
        const titles = req.content.flatMap((c) => (c.type === "text" ? [/^후보 (\d+): (.*) \/ /.exec(c.text)] : [])).filter(Boolean) as RegExpExecArray[];
        raw = { results: titles.map((m) => ({ index: Number(m[1]), verdict: world.verdicts?.[m[2]] ?? "similar", sameColor: true, similarity: 70 })) };
      }
      return { data: req.schema.parse(raw), costKrw: 10, ms: 1, model: `fake/${req.step}` };
    },
  };
  const searches: { query: string }[] = [];
  const shopping: ShoppingProvider = {
    name: "naver",
    async search(query, limit) {
      searches.push({ query });
      return (world.products?.[query] ?? []).slice(0, limit);
    },
  };
  let now = T0;
  let seq = 0;
  const engine: Engine = createEngine({
    config: loadConfig({ FE_DATA_DIR: dir, FE_DAILY_LIMIT: String(world.dailyLimit ?? 30), FE_TIMEOUT_MS: String(world.timeoutMs ?? 30000), ...world.env }),
    llm, store, shopping: [shopping], imageSearch: null, converters: world.converters ?? [],
    fetchImage: async () => photo,
    now: () => now,
    newId: () => `req${++seq}`,
  });
  return { engine, store, llmCalls, searches, dir, world, advance: (ms: number) => { now += ms; } };
}

const mediaReq = (over: Partial<Extract<EngineRequest, { type: "media" }>> = {}): EngineRequest => ({
  type: "media", userId: "u1", kind: "reel", media: { kind: "image", data: frame }, ...over,
});
const texts = (r: EngineResult) => r.messages.map((m) => (m.type === "text" ? m.text : "(cards)"));
const stepCalls = (calls: LlmCall<unknown>[], step: string) => calls.filter((c) => c.step === step).length;

const coatAndSlacks = recognition([
  rawItem({ brand: "브랜드A", productName: "하프코트", brandSource: "caption" }),
  rawItem({ label: "슬랙스", category: "슬랙스", prominence: 2, queries: ["그레이 와이드 슬랙스"] }),
]);
const coatProducts = {
  "브랜드A 하프코트": [product("same", { title: "브랜드A 하프코트", brand: "브랜드A", mall: "29CM", price: 219000 })],
  "베이지 울 하프코트": [product("a", { title: "울 하프코트 A", price: 39900 }), product("b", { title: "울 하프코트 B", price: 89000 })],
  "그레이 와이드 슬랙스": [product("s1", { title: "와이드 슬랙스", price: 45000 })],
};

test("시나리오 1: 같은 상품", async () => {
  const w = setup({ recognize: coatAndSlacks, products: coatProducts, verdicts: { "브랜드A 하프코트": "same" } });
  const sent: OutMessage[] = [];
  const r = await w.engine.handle(mediaReq({ caption: "코트 @브랜드A 하프코트", text: "이 코트 찾아줘" }), { send: async (m) => { sent.push(m); } });
  expect(sent[0]).toEqual({ type: "text", text: "찾는 중이에요 👀" });
  expect(sent).toEqual(r.messages);
  expect(texts(r)).toEqual([MSG.ack, MSG.same, "(cards)", MSG.others]);
  const cards = r.messages[2].type === "cards" ? r.messages[2].cards : [];
  expect(cards.map((c) => c.title)).toEqual(["[같은 상품] 브랜드A 하프코트", "[가성비] 울 하프코트 A", "[중간] 울 하프코트 B"]);
  expect(r.trace.steps.map((s) => s.name)).toEqual(["frames", "recognize", "gather", "verify", "select", "compose"]);
  expect(r.trace.costKrw).toBe(20);
  expect(r.trace.models).toEqual({ recognize: "fake/recognize", verify: "fake/verify" });
  expect(r.trace.candidateCount).toBe(3);
  expect(r.trace.error).toBeNull();
  expect(w.store.listRecords(1)[0]).toMatchObject({ id: "req1", userId: "u1", kind: "reel", text: "이 코트 찾아줘", sameFound: true, targetCategory: "코트", targetScope: "in" });
  // 인식에는 캡션과 사용자 글이 들어갔다
  const recognizeText = w.llmCalls[0].content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  expect(recognizeText).toContain("코트 @브랜드A 하프코트");
});

test("시나리오 2: 비슷한 상품만", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)"]);
  expect(w.store.listRecords(1)[0].sameFound).toBe(false);
});

test("시나리오 3: 여러 벌 → 다른 옷 버튼, 버튼을 누르면 재분석 없이 그 품목", async () => {
  const w = setup({ recognize: coatAndSlacks, products: coatProducts });
  const r1 = await w.engine.handle(mediaReq());
  const last = r1.messages.at(-1)!;
  expect(last).toEqual({ type: "text", text: MSG.others, quickReplies: [{ title: "슬랙스", payload: "item:item2" }] });
  const r2 = await w.engine.handle({ type: "button", userId: "u1", payload: "item:item2" });
  expect(stepCalls(w.llmCalls, "recognize")).toBe(1);
  expect(r2.trace.steps.map((s) => s.name)).toEqual(["gather", "verify", "select", "compose"]);
  const cards = r2.messages.find((m) => m.type === "cards");
  expect(cards && cards.type === "cards" && cards.cards[0].title).toBe("[중간] 와이드 슬랙스");
  // 이제 다른 옷 버튼은 코트다
  expect(r2.messages.at(-1)).toMatchObject({ quickReplies: [{ title: "코트", payload: "item:item1" }] });
  expect(w.store.listRecords(1)[0]).toMatchObject({ kind: "button", targetCategory: "슬랙스" });
});

test("시나리오 4: 더 싼 거 → 가격 상한이 걸린 결과", async () => {
  const w = setup({
    recognize: recognition([rawItem()]),
    products: { "베이지 울 하프코트": [product("a", { title: "A", price: 39900 }), product("b", { title: "B", price: 89000 }), product("c", { title: "C", price: 19900 })] },
    followup: { intent: "refine", targetIndex: null, cheaper: true, maxPrice: null, minPrice: null, color: null, queries: null },
  });
  // 첫 답장: 19900, 39900, 89000
  await w.engine.handle(mediaReq());
  w.world.products!["베이지 울 하프코트"].push(product("d", { title: "D", price: 9900 }));
  const r = await w.engine.handle({ type: "text", userId: "u1", text: "더 싼 거 없어?" });
  const cards = r.messages.find((m) => m.type === "cards");
  expect(cards && cards.type === "cards" && cards.cards.map((c) => c.subtitle)).toEqual(["9,900원 · A몰"]);
  expect(r.trace.steps.map((s) => s.name)).toEqual(["followup", "gather", "verify", "select", "compose"]);
  expect(r.trace.models.followup).toBe("fake/followup");
  expect(w.store.listRecords(1)[0]).toMatchObject({ kind: "followup", text: "더 싼 거 없어?" });
});

test("공유와 함께 온 가격 조건을 적용한다", async () => {
  const w = setup({ recognize: recognition([rawItem()], { maxPrice: 50000 }), products: coatProducts });
  const r = await w.engine.handle(mediaReq({ text: "5만 원 이하로" }));
  const cards = r.messages.find((m) => m.type === "cards");
  expect(cards && cards.type === "cards" && cards.cards.map((c) => c.subtitle)).toEqual(["39,900원 · A몰"]);
});

test("후속 요청이 무관한 말이면 사용법 안내", async () => {
  const w = setup({
    recognize: recognition([rawItem()]), products: coatProducts,
    followup: { intent: "unrelated", targetIndex: null, cheaper: false, maxPrice: null, minPrice: null, color: null, queries: null },
  });
  await w.engine.handle(mediaReq());
  const r = await w.engine.handle({ type: "text", userId: "u1", text: "오늘 날씨 어때?" });
  expect(texts(r)).toEqual([MSG.ack, MSG.help]);
});

test("시나리오 6: 옷 없음", async () => {
  const w = setup({ recognize: recognition([]) });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.noItems]);
  expect(w.store.getConversation("u1", T0)).toBeNull();
});

test("시나리오 6: 결과 없음", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: {} });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.noResults]);
  expect(r.trace.steps.map((s) => s.name)).toEqual(["frames", "recognize", "gather", "select", "compose"]);
});

test("모든 후보가 무관하면 결과 없음", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts, verdicts: { "울 하프코트 A": "unrelated", "울 하프코트 B": "unrelated" } });
  expect(texts(await w.engine.handle(mediaReq()))).toEqual([MSG.ack, MSG.noResults]);
});

test("브랜드와 상품명은 알지만 후보가 없으면 이름만 알려 준다", async () => {
  const w = setup({ recognize: recognition([rawItem({ brand: "브랜드A", productName: "하프코트", brandSource: "caption" })]), products: {} });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, "이 옷은 브랜드A의 하프코트예요. 지금 살 수 있는 곳은 못 찾았어요."]);
});

test("시나리오 7: 공유물 없이 글만", async () => {
  const w = setup({});
  const r = await w.engine.handle({ type: "text", userId: "u1", text: "안녕" });
  expect(texts(r)).toEqual([MSG.help]);
  expect(w.llmCalls).toHaveLength(0);
  expect(w.store.listRecords(1)[0].kind).toBe("help");
});

test("기억이 만료된 뒤의 글과 버튼은 사용법 안내", async () => {
  const w = setup({ recognize: coatAndSlacks, products: coatProducts });
  await w.engine.handle(mediaReq());
  w.advance(25 * 3600_000);
  const before = w.llmCalls.length;
  expect(texts(await w.engine.handle({ type: "text", userId: "u1", text: "더 싼 거" }))).toEqual([MSG.help]);
  expect(texts(await w.engine.handle({ type: "button", userId: "u1", payload: "item:item2" }))).toEqual([MSG.help]);
  expect(w.llmCalls.length).toBe(before);
});

test("모르는 품목 버튼과 형식이 다른 버튼은 사용법 안내", async () => {
  const w = setup({ recognize: coatAndSlacks, products: coatProducts });
  await w.engine.handle(mediaReq());
  expect(texts(await w.engine.handle({ type: "button", userId: "u1", payload: "item:item99" }))).toEqual([MSG.help]);
  expect(texts(await w.engine.handle({ type: "button", userId: "u1", payload: "something-else" }))).toEqual([MSG.help]);
});

test("깨진 이미지는 볼 수 없는 콘텐츠", async () => {
  const w = setup({ recognize: recognition([rawItem()]) });
  const r = await w.engine.handle(mediaReq({ media: { kind: "image", data: Buffer.from("not an image") } }));
  expect(texts(r)).toEqual([MSG.ack, MSG.unsupported]);
  expect(r.trace.error).toBeNull();
  expect(w.llmCalls).toHaveLength(0);
});

test("영상이 아닌 파일을 영상으로 올림", async () => {
  const w = setup({ recognize: recognition([rawItem()]) });
  const bogus = join(w.dir, "bogus.mp4");
  writeFileSync(bogus, "this is not a video");
  const r = await w.engine.handle(mediaReq({ media: { kind: "video", path: bogus } }));
  expect(texts(r)).toEqual([MSG.ack, MSG.unsupported]);
});

test("unsupported 요청", async () => {
  const w = setup({});
  const r = await w.engine.handle({ type: "unsupported", userId: "u1" });
  expect(texts(r)).toEqual([MSG.unsupported]);
  expect(w.store.listRecords(1)[0].kind).toBe("unsupported");
});

test("하루 한도", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts, dailyLimit: 2 });
  await w.engine.handle(mediaReq());
  await w.engine.handle(mediaReq());
  const before = w.llmCalls.length;
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.dailyLimit]);
  expect(w.llmCalls.length).toBe(before);
  // 다른 사용자는 영향 없음
  expect(texts(await w.engine.handle(mediaReq({ userId: "u2" })))[0]).toBe(MSG.ack);
  // 다음 날은 다시 된다
  w.advance(24 * 3600_000);
  expect(texts(await w.engine.handle(mediaReq()))[0]).toBe(MSG.ack);
});

test("시간 초과", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts, llmDelayMs: 300, timeoutMs: 50 });
  const sent: OutMessage[] = [];
  const r = await w.engine.handle(mediaReq(), { send: async (m) => { sent.push(m); } });
  expect(texts(r)).toEqual([MSG.ack, MSG.error]);
  expect(r.trace.error).toMatch(/시간 초과/);
  // 늦게 끝난 작업이 메시지를 더 보내지 않는다
  await new Promise((res) => setTimeout(res, 500));
  expect(sent).toHaveLength(2);
});

test("llm 출력 오류와 API 오류는 오류 문구", async () => {
  const w = setup({ recognize: recognition([rawItem()]), llmError: new LlmOutputError("형식 오류") });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.error]);
  expect(r.trace.error).toBe("형식 오류");
  expect(w.store.listRecords(1)[0].trace.error).toBe("형식 오류");
});

test("범위 밖 물건은 안내가 붙고 기록에 scope out", async () => {
  const w = setup({
    recognize: recognition([rawItem({ label: "소파", category: "소파", scope: "out", queries: ["패브릭 소파"] })]),
    products: { "패브릭 소파": [product("sofa", { title: "패브릭 3인 소파", price: 450000 })] },
  });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)[1]).toBe(`${MSG.similarOnly}\n${MSG.outOfScope}`);
  expect(w.store.listRecords(1)[0]).toMatchObject({ targetCategory: "소파", targetScope: "out" });
});

test("제휴 변환기가 있으면 링크가 바뀌고 고지가 붙는다", async () => {
  const converter: LinkConverter = { name: "all", disclosure: "general", matches: () => true, convert: async (url) => `${url}?aff=1` };
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts, converters: [converter] });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)", MSG.disclosureGeneral]);
  const cards = r.messages[2].type === "cards" ? r.messages[2].cards : [];
  expect(cards[0].url).toBe("https://shop.example/a?aff=1");
});

test("opts.llm을 주면 그 요청만 그 llm을 쓴다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts });
  const other: Llm = { call: async () => { throw new Error("다른 llm이 불렸다"); } };
  const r = await w.engine.handle(mediaReq(), { llm: other });
  expect(r.trace.error).toBe("다른 llm이 불렸다");
  expect(w.llmCalls).toHaveLength(0);
});

test("send가 실패해도 처리는 끝까지 간다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts });
  const r = await w.engine.handle(mediaReq(), { send: async () => { throw new Error("전송 실패"); } });
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)"]);
  expect(r.trace.warnings.some((x) => x.includes("전송 실패"))).toBe(true);
});

test("시간 초과된 요청의 늦은 작업이 새 요청의 기억을 덮어쓰지 않는다", async () => {
  const w = setup({ recognize: coatAndSlacks, products: coatProducts, llmDelayMs: 600, timeoutMs: 200 });
  const a = await w.engine.handle(mediaReq());
  expect(texts(a)).toEqual([MSG.ack, MSG.error]);
  // 사용자가 다시 공유한다 (이번에는 빨리 끝난다)
  w.world.llmDelayMs = 0;
  w.world.recognize = recognition([rawItem({ label: "슬랙스", category: "슬랙스", queries: ["그레이 와이드 슬랙스"] })]);
  const b = await w.engine.handle(mediaReq());
  expect(texts(b)[1]).toBe(MSG.similarOnly);
  await new Promise((res) => setTimeout(res, 900)); // A의 늦은 작업이 끝날 시간
  const state = w.store.getConversation("u1", T0)!;
  expect(state.requestId).toBe("req2");
  expect(state.recognition.items[0].category).toBe("슬랙스");
  // A는 멈췄다: 검증 호출은 B의 한 번뿐이고, A의 결과와 비용은 그대로다
  expect(stepCalls(w.llmCalls, "verify")).toBe(1);
  expect(a.trace.outcome).toBeNull();
  expect(a.trace.costKrw).toBe(0);
  expect(a.trace.recognition).toBeNull();
});

test("시간 초과되면 진행 중인 AI 호출에 취소 신호를 보낸다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts, llmDelayMs: 400, timeoutMs: 100 });
  await w.engine.handle(mediaReq());
  expect(w.llmCalls[0].signal?.aborted).toBe(true);
});

test("정상 처리에서는 취소 신호가 꺼진 채로 전달된다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), products: coatProducts });
  await w.engine.handle(mediaReq());
  expect(w.llmCalls.map((c) => c.signal?.aborted)).toEqual([false, false]);
});

const brandedCoat = recognition([rawItem({ brand: "브랜드A", productName: "하프코트", brandSource: "caption" })], { maxPrice: 50000 });

test("가격 상한 때문에 같은 상품이 빠졌으면 '살 곳을 못 찾았다'고 하지 않는다", async () => {
  const w = setup({ recognize: brandedCoat, products: coatProducts, verdicts: { "브랜드A 하프코트": "same" } });
  const r = await w.engine.handle(mediaReq({ text: "5만 원 이하로" }));
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)"]);
});

test("가격 상한 아래에 아무것도 없으면 결과 없음", async () => {
  const w = setup({ recognize: brandedCoat, products: { "브랜드A 하프코트": coatProducts["브랜드A 하프코트"] }, verdicts: { "브랜드A 하프코트": "same" } });
  const r = await w.engine.handle(mediaReq({ text: "5만 원 이하로" }));
  expect(texts(r)).toEqual([MSG.ack, MSG.noResults]);
});

test("같은 상품을 보여 준 뒤 '더 싼 거'에도 '살 곳을 못 찾았다'고 하지 않는다", async () => {
  const w = setup({
    recognize: recognition([rawItem({ brand: "브랜드A", productName: "하프코트", brandSource: "caption" })]),
    products: { "브랜드A 하프코트": coatProducts["브랜드A 하프코트"] },
    verdicts: { "브랜드A 하프코트": "same" },
    followup: { intent: "refine", targetIndex: null, cheaper: true, maxPrice: null, minPrice: null, color: null, queries: null },
  });
  expect(texts(await w.engine.handle(mediaReq()))[1]).toBe(MSG.same);
  const r = await w.engine.handle({ type: "text", userId: "u1", text: "더 싼 거 없어?" });
  expect(texts(r)).toEqual([MSG.ack, MSG.noResults]);
});

test("공유와 함께 말한 색으로 찾는다", async () => {
  const w = setup({
    recognize: recognition([rawItem()], { color: "검정" }),
    products: { "검정 울 하프코트": [product("k", { title: "검정 울 하프코트", price: 70000 })] },
  });
  const r = await w.engine.handle(mediaReq({ text: "검정으로 찾아줘" }));
  expect(w.searches.map((s) => s.query)).toEqual(["검정 울 하프코트"]);
  const verifyText = w.llmCalls[1].content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  expect(verifyText).toContain("원하는 색: 검정");
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)"]);
});

test("ffmpeg를 실행할 수 없으면 콘텐츠 탓을 하지 않고 오류로 알린다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), env: { FFMPEG_PATH: "/nonexistent/ffmpeg" } });
  const video = join(w.dir, "clip.mp4");
  writeFileSync(video, "anything");
  const r = await w.engine.handle(mediaReq({ media: { kind: "video", path: video } }));
  expect(texts(r)).toEqual([MSG.ack, MSG.error]);
  expect(r.trace.error).toMatch(/ffmpeg/);
});

test("읽을 수 없는 콘텐츠의 이유를 경고에 남긴다", async () => {
  const w = setup({});
  const r = await w.engine.handle(mediaReq({ media: { kind: "image", data: Buffer.from("not an image") } }));
  expect(r.trace.warnings.join("\n")).toMatch(/이미지를 읽을 수 없습니다/);
});
