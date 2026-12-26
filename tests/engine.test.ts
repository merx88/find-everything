import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LinkConverter } from "../src/affiliate/converters.js";
import { loadConfig } from "../src/config.js";
import { createEngine, type Engine } from "../src/engine.js";
import { LlmOutputError, type Llm, type LlmCall } from "../src/llm/client.js";
import { MSG } from "../src/reply/messages.js";
import { openStore, type Store } from "../src/store/db.js";
import type { EngineRequest, EngineResult, LensHit, OutMessage, SearchProvider, ShoppingHit, WebHit } from "../src/types.js";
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
const lensHit = (title: string, seller: string, link: string): LensHit => ({ title, seller, link, imageUrl: `https://img/${title}`, thumbnailUrl: `https://thumb/${title}` });
const shopHit = (title: string, seller: string, price: number, googleLink: string | null = `https://www.google.com/search?prd=${title}`): ShoppingHit => ({
  title, seller, price, imageUrl: `https://t/${title}`, googleLink,
});
const followup = (over: Record<string, unknown> = {}) => ({ intent: "refine", targetIndex: null, cheaper: false, maxPrice: null, minPrice: null, color: null, queries: null, ...over });

interface Judgement {
  verdict?: string;
  sameColor?: boolean;
  pageKind?: string;
  overseas?: boolean;
  similarity?: number;
}
interface World {
  /** 인식 응답. 함수면 몇 번째 인식 호출인지(0부터)를 받는다 */
  recognize?: unknown | ((call: number) => unknown);
  /** 후보 제목 → 판정. 없는 제목은 비슷함 */
  verdicts?: Record<string, Judgement>;
  judgeName?: { brand: string; productName: string } | null;
  followup?: unknown;
  lens?: LensHit[] | Error;
  removeError?: Error;
  /** 공개한 사진을 가져간 기록 */
  fetchesByKind?: Partial<Record<"scene" | "crop", { method: string; status: number; agent: string }[]>>;
  /** 사진 전체로 렌즈를 돌렸을 때의 결과 */
  sceneLens?: LensHit[] | Error;
  shopping?: Record<string, ShoppingHit[] | Error>;
  web?: Record<string, WebHit[]>;
  noPublish?: boolean;
  llmDelayMs?: number;
  llmError?: Error;
  dailyLimit?: number;
  timeoutMs?: number;
  converters?: LinkConverter[];
  env?: Record<string, string>;
}

let photo: Buffer;
let frame: Buffer;
let video: string;
beforeAll(async () => {
  photo = await jpeg(300, 300);
  frame = await jpeg(600, 800);
  video = join(mkdtempSync(join(tmpdir(), "fe-engine-video-")), "clip.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=320x240:rate=10", "-pix_fmt", "yuv420p", video]);
});

function setup(world: World) {
  const dir = mkdtempSync(join(tmpdir(), "fe-engine-"));
  const store: Store = openStore(dir);
  const llmCalls: LlmCall<unknown>[] = [];
  let recognizeCount = 0;
  const llm: Llm = {
    async call<T>(req: LlmCall<T>) {
      llmCalls.push(req as LlmCall<unknown>);
      if (world.llmDelayMs) await new Promise((r) => setTimeout(r, world.llmDelayMs));
      if (world.llmError) throw world.llmError;
      let raw: unknown;
      if (req.step === "recognize") raw = typeof world.recognize === "function" ? (world.recognize as (n: number) => unknown)(recognizeCount++) : world.recognize;
      else if (req.step === "followup") raw = world.followup;
      else {
        const found = req.content.flatMap((c) => (c.type === "text" ? [/^후보 (\d+) \[[^\]]+\]: (.*) \/ /.exec(c.text)] : [])).filter(Boolean) as RegExpExecArray[];
        raw = {
          results: found.map((m) => ({ index: Number(m[1]), verdict: "similar", sameColor: true, similarity: 70, pageKind: "store", overseas: false, ...world.verdicts?.[m[2]] })),
          brand: world.judgeName?.brand ?? null,
          productName: world.judgeName?.productName ?? null,
        };
      }
      return { data: req.schema.parse(raw), costKrw: 10, ms: 1, model: `fake/${req.step}` };
    },
  };
  const calls = { lens: [] as string[], shopping: [] as string[], web: [] as string[], published: [] as string[], removed: [] as string[] };
  const search: SearchProvider = {
    name: "fake",
    async lens(url) {
      calls.lens.push(url);
      const hits = url.includes("/scene/") ? (world.sceneLens ?? []) : (world.lens ?? []);
      if (hits instanceof Error) throw hits;
      return { hits, credits: 3 };
    },
    async shopping(q) {
      calls.shopping.push(q);
      const hit = world.shopping?.[q];
      if (hit instanceof Error) throw hit;
      return { hits: hit ?? [], credits: 2 };
    },
    async web(q) {
      calls.web.push(q);
      return { hits: world.web?.[q] ?? [], credits: 1 };
    },
  };
  let now = T0;
  let seq = 0;
  const engine: Engine = createEngine({
    config: loadConfig({ FE_DATA_DIR: dir, FE_DAILY_LIMIT: String(world.dailyLimit ?? 30), FE_TIMEOUT_MS: String(world.timeoutMs ?? 60000), ...world.env }),
    llm, store, search,
    publisher: world.noPublish
      ? null
      : {
          async put(_jpeg, kind) {
            const url = `https://pub.example/${kind}/${calls.published.length + 1}.jpg`;
            calls.published.push(url);
            return url;
          },
          async remove(url) {
            calls.removed.push(url);
            if (world.removeError) throw world.removeError;
          },
          fetches: (url) => (world.fetchesByKind?.[url.includes("/scene/") ? "scene" : "crop"] ?? []),
        },
    converters: world.converters ?? [],
    fetchImage: async () => photo,
    now: () => now,
    newId: () => `req${++seq}`,
  });
  return { engine, store, llmCalls, calls, dir, world, advance: (ms: number) => { now += ms; } };
}

const mediaReq = (over: Partial<Extract<EngineRequest, { type: "media" }>> = {}): EngineRequest => ({
  type: "media", userId: "u1", kind: "reel", media: { kind: "image", data: frame }, ...over,
});
const texts = (r: EngineResult) => r.messages.map((m) => (m.type === "text" ? m.text : "(cards)"));
const cardSets = (r: EngineResult) => r.messages.flatMap((m) => (m.type === "cards" ? [m.cards] : []));
const stepCalls = (list: LlmCall<unknown>[], step: string) => list.filter((c) => c.step === step).length;
const images = (c: LlmCall<unknown>) => c.content.filter((x) => x.type === "image").length;

const brandedCoat = rawItem({ brand: "브랜드A", productName: "하프코트", brandSource: "caption" });
const slacks = rawItem({ label: "슬랙스", category: "슬랙스", prominence: 2, queries: ["그레이 와이드 슬랙스"] });
/** 브랜드 단서가 있는 코트: 렌즈가 무신사와 공식몰을 찾고, 쇼핑이 무신사 가격과 더 싼 비슷한 상품을 준다 */
const sameWorld = (over: Partial<World> = {}): World => ({
  recognize: recognition([brandedCoat, slacks]),
  lens: [lensHit("브랜드A 하프코트", "무신사", "https://www.musinsa.com/products/1"), lensHit("브랜드A 하프코트 베이지", "브랜드A 공식몰", "https://brand-a.example/p/1")],
  shopping: {
    "브랜드A 하프코트": [shopHit("브랜드A 하프코트 정품", "무신사", 89000)],
    "베이지 울 하프코트": [shopHit("울 하프코트 A", "에이블리", 19900), shopHit("울 하프코트 B", "지그재그", 39000), shopHit("울 하프코트 C", "SSG", 150000)],
    "그레이 와이드 슬랙스": [shopHit("와이드 슬랙스", "에이블리", 45000)],
  },
  web: {
    "울 하프코트 A 에이블리": [{ title: "t", link: "https://m.a-bly.com/goods/1" }],
    "울 하프코트 B 지그재그": [{ title: "t", link: "https://zigzag.kr/catalog/2" }],
    "와이드 슬랙스 에이블리": [{ title: "t", link: "https://m.a-bly.com/goods/9" }],
  },
  verdicts: { "브랜드A 하프코트": { verdict: "same" }, "브랜드A 하프코트 베이지": { verdict: "same" }, "브랜드A 하프코트 정품": { verdict: "same" } },
  ...over,
});

test("같은 상품: 판매처 카드와 더 저렴한 비슷한 상품", async () => {
  const w = setup(sameWorld());
  const sent: OutMessage[] = [];
  const r = await w.engine.handle(mediaReq({ caption: "코트 @브랜드A 하프코트", text: "이 코트 찾아줘" }), { send: async (m) => { sent.push(m); } });
  expect(sent[0]).toEqual({ type: "text", text: MSG.ack });
  expect(sent).toEqual(r.messages);
  expect(texts(r)).toEqual([MSG.ack, "찾았어요! 같은 상품이에요 ✨\n브랜드A · 하프코트", "(cards)", MSG.similarCheaper, "(cards)", MSG.others]);
  const [sellers, similar] = cardSets(r);
  expect(sellers.map((c) => [c.title, c.subtitle, c.url])).toEqual([
    ["무신사", "89,000원", "https://www.musinsa.com/products/1"],
    ["브랜드A 공식몰", "가격은 페이지에서 확인", "https://brand-a.example/p/1"],
  ]);
  expect(similar.map((c) => [c.title, c.subtitle, c.url])).toEqual([
    ["[가성비] 울 하프코트 A", "19,900원 · 에이블리", "https://m.a-bly.com/goods/1"],
    ["[프리미엄] 울 하프코트 B", "39,000원 · 지그재그", "https://zigzag.kr/catalog/2"],
  ]);
  expect(r.trace.steps.map((s) => s.name)).toEqual(["frames", "scene", "recognize", "collect", "judge", "select", "links", "compose"]);
  expect(r.trace.costKrw).toBeCloseTo(30 + (3 + 3 + 2 + 2 + 2) * 1.4);
  expect(r.trace.models).toEqual({ recognize: "fake/recognize", verify: "fake/verify" });
  expect(r.trace.candidateCount).toBe(6);
  expect(r.trace.answer).toMatchObject({ kind: "found", identified: { brand: "브랜드A", productName: "하프코트" }, similarAllCheaper: true });
  expect(r.trace.error).toBeNull();
  expect(w.store.listRecords(1)[0]).toMatchObject({ id: "req1", kind: "reel", text: "이 코트 찾아줘", sameFound: true, targetCategory: "코트", targetScope: "in" });
  // 사진 전체를 먼저, 잘라 낸 사진을 그다음에 렌즈에 보낸다. 공개했던 사진은 끝나면 지운다
  expect(w.calls.lens).toEqual(["https://pub.example/scene/1.jpg", "https://pub.example/crop/2.jpg"]);
  expect(w.calls.removed.sort()).toEqual(["https://pub.example/crop/2.jpg", "https://pub.example/scene/1.jpg"]);
});

test("비슷한 상품만: 가격대별 3칸", async () => {
  const w = setup({
    recognize: recognition([rawItem()]),
    lens: [lensHit("어떤 코트", "A몰", "https://a.example/1")],
    shopping: { "베이지 울 하프코트": [shopHit("A", "에이블리", 19900, null), shopHit("B", "지그재그", 39000), shopHit("C", "무신사", 89000)] },
    web: { "A 에이블리": [{ title: "t", link: "https://m.a-bly.com/goods/1" }], "C 무신사": [{ title: "t", link: "https://www.coupang.com/x" }] },
  });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)"]);
  // A: 웹 검색으로 직접 링크 / B: 못 찾아 구글 상품 페이지 링크 / C: 다른 사이트 링크는 쓰지 않고 구글 상품 페이지 링크
  expect(cardSets(r)[0].map((c) => [c.title, c.url])).toEqual([
    ["[가성비] A", "https://m.a-bly.com/goods/1"],
    ["[중간] B", "https://www.google.com/search?prd=B"],
    ["[프리미엄] C", "https://www.google.com/search?prd=C"],
  ]);
  expect(w.store.listRecords(1)[0].sameFound).toBe(false);
});

test("직접 링크도 구글 상품 페이지 링크도 없으면 구글 쇼핑에서 그 상품을 찾는 링크를 쓴다 (카드를 버리지 않는다)", async () => {
  const w = setup({ recognize: recognition([rawItem()]), shopping: { "베이지 울 하프코트": [shopHit("울 코트 A", "작은가게", 19900, null), shopHit("B", "지그재그", 39000)] } });
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => [c.title, c.url])).toEqual([
    ["[가성비] 울 코트 A", `https://www.google.com/search?udm=28&gl=kr&hl=ko&q=${encodeURIComponent("울 코트 A 작은가게")}`],
    ["[프리미엄] B", "https://www.google.com/search?prd=B"],
  ]);
});

test("판매처도 링크를 못 찾으면 구글 쇼핑에서 찾는 링크를 쓴다", async () => {
  const w = setup(sameWorld({ noPublish: true, shopping: { "브랜드A 하프코트": [shopHit("브랜드A 하프코트 정품", "무신사", 89000, null)], "베이지 울 하프코트": [] } }));
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle, c.url])).toEqual([
    ["무신사", "89,000원", `https://www.google.com/search?udm=28&gl=kr&hl=ko&q=${encodeURIComponent("브랜드A 하프코트 정품 무신사")}`],
  ]);
  expect(r.trace.answer).toMatchObject({ sellers: [{ name: "무신사", direct: false }] });
});

test("publish가 없으면 렌즈를 건너뛰고 경고를 남기며 쇼핑만으로 답한다", async () => {
  const w = setup(sameWorld({ noPublish: true }));
  const r = await w.engine.handle(mediaReq());
  expect(w.calls.lens).toEqual([]);
  expect(r.trace.warnings.join("\n")).toMatch(/PUBLIC_BASE_URL/);
  // 쇼핑에서만 나온 무신사: 직접 링크를 못 찾아 구글 상품 페이지 링크
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle])).toEqual([["무신사", "89,000원"]]);
  expect(texts(r)[1]).toBe("찾았어요! 같은 상품이에요 ✨\n브랜드A · 하프코트");
});

test("쇼핑에서만 나온 판매처는 웹 검색으로 직접 링크를 찾는다", async () => {
  const w = setup(sameWorld({ noPublish: true, web: { "브랜드A 하프코트 정품 무신사": [{ title: "t", link: "https://www.musinsa.com/products/77" }] } }));
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0][0].url).toBe("https://www.musinsa.com/products/77");
  expect(r.trace.answer).toMatchObject({ sellers: [{ name: "무신사", direct: true }] });
});

test("이름은 AI가 알아냈는데 같은 상품 쇼핑을 안 했으면 가격 검색을 한 번 더 한다", async () => {
  const w = setup({
    recognize: recognition([rawItem()]),
    lens: [lensHit("마르디 플라워마르디 스웨트셔츠", "무신사", "https://www.musinsa.com/products/5")],
    verdicts: { "마르디 플라워마르디 스웨트셔츠": { verdict: "same" } },
    judgeName: { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" },
    shopping: { "마르디 메크르디 플라워마르디 스웨트셔츠": [shopHit("마르디 메크르디 플라워마르디 스웨트셔츠 오트밀", "무신사", 89000)] },
  });
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.steps.map((s) => s.name)).toEqual(["frames", "scene", "recognize", "collect", "judge", "prices", "select", "links", "compose"]);
  expect(texts(r)[1]).toBe("찾았어요! 같은 상품이에요 ✨\n마르디 메크르디 · 플라워마르디 스웨트셔츠");
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle])).toEqual([["무신사", "89,000원"]]);
  expect(w.calls.shopping).toContain("마르디 메크르디 플라워마르디 스웨트셔츠");
});

test("색만 다른 같은 상품", async () => {
  const w = setup(sameWorld({ verdicts: { "브랜드A 하프코트": { verdict: "same", sameColor: false }, "브랜드A 하프코트 베이지": { verdict: "unrelated" }, "브랜드A 하프코트 정품": { verdict: "unrelated" } } }));
  expect(texts(await w.engine.handle(mediaReq()))[1]).toBe("찾았어요! 같은 상품인데 색이 달라요.\n브랜드A · 하프코트");
});

test("중고와 쇼핑몰이 아닌 페이지는 판매처가 되지 않는다", async () => {
  const w = setup({
    recognize: recognition([brandedCoat]),
    lens: [lensHit("블로그 후기", "네이버 블로그", "https://blog.naver.com/x"), lensHit("리셀 코트", "KREAM", "https://kream.co.kr/products/3")],
    verdicts: { "블로그 후기": { verdict: "same", pageKind: "other" }, "리셀 코트": { verdict: "same" } },
  });
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle])).toEqual([["KREAM", "리셀 · 가격은 페이지에서 확인"]]);
});

test("검색이 전부 실패하면 결과 없음, 캡션 단서가 있으면 이름만 안내", async () => {
  const failing = { lens: new Error("Serper lens 실패 (429)"), shopping: { "베이지 울 하프코트": new Error("500"), "브랜드A 하프코트": new Error("500") } };
  const none = setup({ recognize: recognition([rawItem()]), ...failing });
  const r1 = await none.engine.handle(mediaReq());
  expect(texts(r1)).toEqual([MSG.ack, MSG.noResults]);
  expect(r1.trace.warnings.length).toBeGreaterThanOrEqual(2);
  expect(r1.trace.steps.map((s) => s.name)).toEqual(["frames", "scene", "recognize", "collect", "select", "links", "compose"]);
  const clue = setup({ recognize: recognition([brandedCoat]), ...failing });
  expect(texts(await clue.engine.handle(mediaReq()))).toEqual([MSG.ack, `${MSG.identifiedNoSeller}\n브랜드A · 하프코트\n${MSG.noSellerNow}`]);
});

test("모든 후보가 무관하면 결과 없음", async () => {
  const w = setup({ recognize: recognition([rawItem()]), shopping: { "베이지 울 하프코트": [shopHit("X", "A몰", 10000)] }, verdicts: { X: { verdict: "unrelated" } } });
  expect(texts(await w.engine.handle(mediaReq()))).toEqual([MSG.ack, MSG.noResults]);
});

test("가격 조건으로 판매처가 다 빠지면 그렇게 말하고 조건 안의 비슷한 상품을 보여 준다", async () => {
  const w = setup(sameWorld({
    recognize: recognition([brandedCoat], { maxPrice: 50000 }),
    lens: [lensHit("브랜드A 하프코트", "무신사", "https://www.musinsa.com/products/1")],
  }));
  const r = await w.engine.handle(mediaReq({ text: "5만 원 이하로" }));
  expect(texts(r)).toEqual([MSG.ack, `${MSG.sameButPrice}\n브랜드A · 하프코트`, MSG.similarAlso, "(cards)"]);
  expect(cardSets(r)[0].map((c) => c.subtitle)).toEqual(["19,900원 · 에이블리", "39,000원 · 지그재그"]);
});

test("더 싼 거: 지난 답장의 비슷한 상품 최저가보다 낮은 상한", async () => {
  const w = setup(sameWorld({ followup: followup({ cheaper: true }) }));
  await w.engine.handle(mediaReq());
  w.world.shopping!["베이지 울 하프코트"] = [shopHit("울 하프코트 D", "에이블리", 9900), shopHit("울 하프코트 A", "에이블리", 19900)];
  const r = await w.engine.handle({ type: "text", userId: "u1", text: "더 싼 거 없어?" });
  // 상한 19,899원: 무신사(89,000원)는 빠지고, 가격을 모르는 공식몰은 남는다
  const [sellers, similar] = cardSets(r);
  expect(sellers.map((c) => c.title)).toEqual(["브랜드A 공식몰"]);
  expect(similar.map((c) => c.subtitle)).toEqual(["9,900원 · 에이블리"]);
  expect(r.trace.steps[0].name).toBe("followup");
  expect(stepCalls(w.llmCalls, "recognize")).toBe(1);
  expect(w.store.listRecords(1)[0]).toMatchObject({ kind: "followup", text: "더 싼 거 없어?" });
});

test("비슷한 상품 카드가 없었으면 '더 싼 거'는 판매처 최저가를 기준으로 한다", async () => {
  const w = setup(sameWorld({ shopping: { "브랜드A 하프코트": [shopHit("브랜드A 하프코트 정품", "무신사", 89000)] }, followup: followup({ cheaper: true }) }));
  await w.engine.handle(mediaReq());
  expect(w.store.getConversation("u1", T0)!.lastCardPrices).toEqual([89000]);
});

test("공유와 함께 말한 색으로 찾는다", async () => {
  const w = setup({ recognize: recognition([rawItem()], { color: "검정" }), shopping: { "검정 울 하프코트": [shopHit("검정 코트", "무신사", 70000)] } });
  const r = await w.engine.handle(mediaReq({ text: "검정으로 찾아줘" }));
  expect(w.calls.shopping).toEqual(["검정 울 하프코트"]);
  const judgeText = w.llmCalls[1].content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  expect(judgeText).toContain("원하는 색: 검정");
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)"]);
});

test("여러 벌: 다른 옷 버튼을 누르면 재분석 없이 그 품목을 찾는다", async () => {
  const w = setup(sameWorld());
  const r1 = await w.engine.handle(mediaReq());
  expect(r1.messages.at(-1)).toEqual({ type: "text", text: MSG.others, quickReplies: [{ title: "슬랙스", payload: "item:item2" }] });
  w.world.lens = []; // 슬랙스를 잘라 낸 사진으로는 렌즈가 아무것도 못 찾는다고 하자
  const r2 = await w.engine.handle({ type: "button", userId: "u1", payload: "item:item2" });
  expect(stepCalls(w.llmCalls, "recognize")).toBe(1);
  expect(r2.trace.steps.map((s) => s.name)).toEqual(["collect", "judge", "select", "links", "compose"]);
  expect(cardSets(r2)[0].map((c) => [c.title, c.url])).toEqual([["[중간] 와이드 슬랙스", "https://m.a-bly.com/goods/9"]]);
  expect(r2.messages.at(-1)).toMatchObject({ quickReplies: [{ title: "코트", payload: "item:item1" }] });
  expect(w.store.listRecords(1)[0]).toMatchObject({ kind: "button", targetCategory: "슬랙스" });
});

test("후속 요청이 무관한 말이면 사용법 안내", async () => {
  const w = setup(sameWorld({ followup: followup({ intent: "unrelated" }) }));
  await w.engine.handle(mediaReq());
  expect(texts(await w.engine.handle({ type: "text", userId: "u1", text: "오늘 날씨 어때?" }))).toEqual([MSG.ack, MSG.help]);
});

test("영상에서 지목한 물건을 못 찾으면 12장으로 다시 본다", async () => {
  const w = setup({
    recognize: (call: number) =>
      call === 0
        ? recognition([rawItem()], { userNamedItem: true, userTargetIndex: null })
        : recognition([rawItem(), rawItem({ label: "팔찌", category: "팔찌", queries: ["실버 체인 팔찌"] })], { userNamedItem: true, userTargetIndex: 1 }),
    shopping: { "실버 체인 팔찌": [shopHit("체인 팔찌", "무신사", 29000)] },
  });
  const r = await w.engine.handle(mediaReq({ media: { kind: "video", path: video }, text: "팔찌 찾아줘" }));
  const recognizeCalls = w.llmCalls.filter((c) => c.step === "recognize");
  expect(recognizeCalls.map(images)).toEqual([6, 12]);
  expect(r.trace.recognition?.items.find((i) => i.id === r.trace.recognition?.targetId)?.category).toBe("팔찌");
  expect(texts(r)).toEqual([MSG.ack, MSG.similarOnly, "(cards)", MSG.others]);
  expect(r.trace.steps.map((s) => s.name).slice(0, 4)).toEqual(["frames", "recognize", "frames", "recognize"]);
  expect(r.trace.costKrw).toBeGreaterThanOrEqual(30);
});

test("다시 봐도 없으면 옷 없음", async () => {
  const w = setup({ recognize: recognition([rawItem()], { userNamedItem: true, userTargetIndex: null }) });
  const r = await w.engine.handle(mediaReq({ media: { kind: "video", path: video }, text: "팔찌 찾아줘" }));
  expect(texts(r)).toEqual([MSG.ack, MSG.noItems]);
  expect(stepCalls(w.llmCalls, "recognize")).toBe(2);
  expect(w.calls.shopping).toEqual([]);
});

test("이미지에서는 지목한 물건을 못 찾아도 다시 보지 않고 가장 눈에 띄는 물건을 찾는다", async () => {
  const w = setup({ recognize: recognition([rawItem()], { userNamedItem: true, userTargetIndex: null }), shopping: { "베이지 울 하프코트": [shopHit("A", "무신사", 50000)] } });
  const r = await w.engine.handle(mediaReq({ text: "팔찌 찾아줘" }));
  expect(stepCalls(w.llmCalls, "recognize")).toBe(1);
  expect(texts(r)[1]).toBe(MSG.similarOnly);
});

test("옷 없음", async () => {
  const w = setup({ recognize: recognition([]) });
  expect(texts(await w.engine.handle(mediaReq()))).toEqual([MSG.ack, MSG.noItems]);
  expect(w.store.getConversation("u1", T0)).toBeNull();
});

test("공유물 없이 글만", async () => {
  const w = setup({});
  const r = await w.engine.handle({ type: "text", userId: "u1", text: "안녕" });
  expect(texts(r)).toEqual([MSG.help]);
  expect(w.llmCalls).toHaveLength(0);
  expect(w.store.listRecords(1)[0].kind).toBe("help");
});

test("기억이 만료된 뒤의 글과 버튼, 모르는 버튼은 사용법 안내", async () => {
  const w = setup(sameWorld());
  await w.engine.handle(mediaReq());
  expect(texts(await w.engine.handle({ type: "button", userId: "u1", payload: "item:item99" }))).toEqual([MSG.help]);
  expect(texts(await w.engine.handle({ type: "button", userId: "u1", payload: "something-else" }))).toEqual([MSG.help]);
  w.advance(25 * 3600_000);
  const before = w.llmCalls.length;
  expect(texts(await w.engine.handle({ type: "text", userId: "u1", text: "더 싼 거" }))).toEqual([MSG.help]);
  expect(texts(await w.engine.handle({ type: "button", userId: "u1", payload: "item:item2" }))).toEqual([MSG.help]);
  expect(w.llmCalls.length).toBe(before);
});

test("깨진 이미지와 영상이 아닌 파일은 볼 수 없는 콘텐츠", async () => {
  const w = setup({ recognize: recognition([rawItem()]) });
  const r = await w.engine.handle(mediaReq({ media: { kind: "image", data: Buffer.from("not an image") } }));
  expect(texts(r)).toEqual([MSG.ack, MSG.unsupported]);
  expect(r.trace.error).toBeNull();
  expect(r.trace.warnings.join("\n")).toMatch(/이미지를 읽을 수 없습니다/);
  const bogus = join(w.dir, "bogus.mp4");
  writeFileSync(bogus, "this is not a video");
  expect(texts(await w.engine.handle(mediaReq({ media: { kind: "video", path: bogus } })))).toEqual([MSG.ack, MSG.unsupported]);
  expect(w.llmCalls).toHaveLength(0);
});

test("ffmpeg를 실행할 수 없으면 콘텐츠 탓을 하지 않고 오류로 알린다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), env: { FFMPEG_PATH: "/nonexistent/ffmpeg" } });
  const r = await w.engine.handle(mediaReq({ media: { kind: "video", path: video } }));
  expect(texts(r)).toEqual([MSG.ack, MSG.error]);
  expect(r.trace.error).toMatch(/ffmpeg/);
});

test("unsupported 요청", async () => {
  const w = setup({});
  expect(texts(await w.engine.handle({ type: "unsupported", userId: "u1" }))).toEqual([MSG.unsupported]);
  expect(w.store.listRecords(1)[0].kind).toBe("unsupported");
});

test("하루 한도", async () => {
  const w = setup(sameWorld({ dailyLimit: 2 }));
  await w.engine.handle(mediaReq());
  await w.engine.handle(mediaReq());
  const before = w.llmCalls.length;
  expect(texts(await w.engine.handle(mediaReq()))).toEqual([MSG.dailyLimit]);
  expect(w.llmCalls.length).toBe(before);
  expect(texts(await w.engine.handle(mediaReq({ userId: "u2" })))[0]).toBe(MSG.ack);
  w.advance(24 * 3600_000);
  expect(texts(await w.engine.handle(mediaReq()))[0]).toBe(MSG.ack);
});

test("시간 초과: 오류 문구, 취소 신호, 늦은 작업은 아무것도 건드리지 않는다", async () => {
  const w = setup(sameWorld({ llmDelayMs: 600, timeoutMs: 200 }));
  const sent: OutMessage[] = [];
  const a = await w.engine.handle(mediaReq(), { send: async (m) => { sent.push(m); } });
  expect(texts(a)).toEqual([MSG.ack, MSG.error]);
  expect(a.trace.error).toMatch(/시간 초과/);
  expect(w.llmCalls[0].signal?.aborted).toBe(true);
  // 사용자가 다시 공유한다 (이번에는 빨리 끝난다)
  w.world.llmDelayMs = 0;
  w.world.recognize = recognition([slacks]);
  w.world.lens = [];
  const b = await w.engine.handle(mediaReq());
  expect(texts(b)[1]).toBe(MSG.similarOnly);
  await new Promise((res) => setTimeout(res, 900)); // A의 늦은 작업이 끝날 시간
  expect(sent).toHaveLength(2);
  expect(w.store.getConversation("u1", T0)!.requestId).toBe("req2");
  expect(stepCalls(w.llmCalls, "verify")).toBe(1);
  expect(a.trace.answer).toBeNull();
  // 시간 초과 전에 끝난 사진 전체 검색(3크레딧)만 비용에 잡힌다. 늦게 끝난 AI 호출은 잡히지 않는다
  expect(a.trace.costKrw).toBeCloseTo(3 * 1.4);
});

test("정상 처리에서는 취소 신호가 꺼진 채로 전달된다", async () => {
  const w = setup(sameWorld());
  await w.engine.handle(mediaReq());
  // 옷 인식 1번 + 판정 2번(같은 상품 후보, 비슷한 상품 후보)
  expect(w.llmCalls.map((c) => c.signal?.aborted)).toEqual([false, false, false]);
});

test("AI 오류는 오류 문구", async () => {
  const w = setup({ recognize: recognition([rawItem()]), llmError: new LlmOutputError("형식 오류") });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)).toEqual([MSG.ack, MSG.error]);
  expect(r.trace.error).toBe("형식 오류");
  expect(w.store.listRecords(1)[0].trace.error).toBe("형식 오류");
});

test("범위 밖 물건은 안내가 붙고 기록에 scope out", async () => {
  const w = setup({
    recognize: recognition([rawItem({ label: "소파", category: "소파", scope: "out", queries: ["패브릭 소파"] })]),
    shopping: { "패브릭 소파": [shopHit("패브릭 3인 소파", "오늘의집", 450000)] },
  });
  const r = await w.engine.handle(mediaReq());
  expect(texts(r)[1]).toBe(`${MSG.similarOnly}\n${MSG.outOfScope}`);
  expect(w.store.listRecords(1)[0]).toMatchObject({ targetCategory: "소파", targetScope: "out" });
});

test("영역이 불확실한 품목은 렌즈에 보내지 않는다", async () => {
  const w = setup(sameWorld({ recognize: recognition([rawItem({ box: { x: 0.5, y: 0.5, w: 0, h: 0.2 } })]) }));
  const r = await w.engine.handle(mediaReq());
  // 사진 전체는 보내지만, 엉뚱하게 잘린 사진은 보내지 않는다
  expect(w.calls.lens).toEqual(["https://pub.example/scene/1.jpg"]);
  expect(w.calls.published).toEqual(["https://pub.example/scene/1.jpg"]);
  expect(r.trace.warnings.join("\n")).toMatch(/불확실/);
});

test("제휴 변환기는 판매처 이름으로 맞추고 고지가 붙는다", async () => {
  const converter: LinkConverter = { name: "musinsa", disclosure: "general", matches: (seller) => seller.includes("무신사"), convert: async (url) => `${url}?aff=1` };
  const w = setup(sameWorld({ converters: [converter] }));
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => c.url)).toEqual(["https://www.musinsa.com/products/1?aff=1", "https://brand-a.example/p/1"]);
  expect(texts(r)).toContain(MSG.disclosureGeneral);
});

test("opts.llm을 주면 그 요청만 그 llm을 쓴다", async () => {
  const w = setup(sameWorld());
  const other: Llm = { call: async () => { throw new Error("다른 llm이 불렸다"); } };
  const r = await w.engine.handle(mediaReq(), { llm: other });
  expect(r.trace.error).toBe("다른 llm이 불렸다");
  expect(w.llmCalls).toHaveLength(0);
});

test("send가 실패해도 처리는 끝까지 간다", async () => {
  const w = setup(sameWorld());
  const r = await w.engine.handle(mediaReq(), { send: async () => { throw new Error("전송 실패"); } });
  expect(texts(r)).toHaveLength(6);
  expect(r.trace.warnings.some((x) => x.includes("전송 실패"))).toBe(true);
});

test("링크를 못 찾은 판매처도 보여 주고, 그 가격이 '더 저렴하게'의 기준이 된다", async () => {
  const w = setup(sameWorld({
    noPublish: true,
    shopping: {
      "브랜드A 하프코트": [shopHit("브랜드A 하프코트 정품", "무신사", 89000, null)],
      "베이지 울 하프코트": [shopHit("울 하프코트 A", "에이블리", 19900), shopHit("울 하프코트 C", "SSG", 150000)],
    },
  }));
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle])).toEqual([["무신사", "89,000원"]]);
  // 89,000원보다 싼 것만 비슷한 상품으로 남는다
  expect(cardSets(r)[1].map((c) => c.subtitle)).toEqual(["19,900원 · 에이블리"]);
});

test("판매처는 5곳까지만 보여 준다 (링크가 없던 곳도 센다)", async () => {
  const names = ["가몰", "나몰", "다몰", "라몰", "마몰", "바몰"];
  const w = setup({
    recognize: recognition([brandedCoat]),
    noPublish: true,
    shopping: { "브랜드A 하프코트": names.slice(0, 4).map((n, i) => shopHit(`브랜드A 하프코트 ${n}`, n, 50000 + i * 1000, i === 0 ? null : `https://www.google.com/search?prd=${i}`)) },
    lens: [],
    verdicts: Object.fromEntries(names.map((n) => [`브랜드A 하프코트 ${n}`, { verdict: "same" }])),
  });
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => c.title)).toEqual(["가몰", "나몰", "다몰", "라몰"]);
});

test("판정에 보내지 않은 같은 상품 검색 결과의 가격도 판매처에 붙는다", async () => {
  const w = setup(sameWorld({
    lens: [lensHit("브랜드A 하프코트", "29CM", "https://www.29cm.co.kr/products/1")],
    shopping: {
      "브랜드A 하프코트": [
        shopHit("브랜드A 하프코트 1", "A몰", 91000), shopHit("브랜드A 하프코트 2", "B몰", 92000), shopHit("브랜드A 하프코트 3", "C몰", 93000), shopHit("브랜드A 하프코트 4", "D몰", 94000),
        shopHit("브랜드A 하프코트 베이지", "29CM", 85000), shopHit("브랜드A 키즈 코트", "29CM", 30000),
      ],
    },
    verdicts: { "브랜드A 하프코트": { verdict: "same" } },
  }));
  const r = await w.engine.handle(mediaReq());
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle])).toEqual([["29CM", "85,000원"]]);
});

test("사진 전체를 먼저 렌즈에 보내 출처를 단서로 쓴다", async () => {
  const w = setup({
    recognize: recognition([rawItem({ label: "집업 후디", category: "집업 후디", color: "레드 카모", brand: "AAPE", brandSource: "source", queries: ["레드 카모 집업 후디"], exactQuery: "AAPE camo zip hoodie" })]),
    sceneLens: [
      lensHit("AAPE TAPS ALPHA DRIVE ONE - AAPE.COM", "AAPE.COM", "https://www.aape.com/campaign/1"),
      lensHit("AAPE 카모 집업 후디 레드", "AAPE", "https://kr.aape.com/products/7"),
    ],
    lens: [lensHit("레드 카모 후드 집업", "A몰", "https://a.example/1")],
    shopping: { "AAPE camo zip hoodie": [shopHit("AAPE 카모 집업 후디 레드", "AAPE", 329000)], "레드 카모 집업 후디": [shopHit("카모 후드 집업", "무신사", 59000)] },
    verdicts: { "AAPE TAPS ALPHA DRIVE ONE - AAPE.COM": { verdict: "similar", pageKind: "other" }, "AAPE 카모 집업 후디 레드": { verdict: "same" } },
    judgeName: { brand: "AAPE", productName: "카모 집업 후디" },
  });
  const r = await w.engine.handle(mediaReq({ kind: "screenshot", text: "이 패딩 찾아줘" }));
  // 인식 단계에 출처 단서가 들어갔다
  const recognizeText = w.llmCalls[0].content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  expect(recognizeText).toContain("AAPE TAPS ALPHA DRIVE ONE - AAPE.COM / AAPE.COM");
  expect(r.trace.sourceClues).toEqual(["AAPE TAPS ALPHA DRIVE ONE - AAPE.COM / AAPE.COM", "AAPE 카모 집업 후디 레드 / AAPE"]);
  // 사진 전체로 찾은 판매 페이지가 판매처가 되고, 쇼핑의 가격이 붙는다
  expect(texts(r)[1]).toBe("찾았어요! 같은 상품이에요 ✨\nAAPE · 카모 집업 후디");
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle, c.url])).toEqual([["AAPE", "329,000원", "https://kr.aape.com/products/7"]]);
  expect(r.trace.judged.filter((j) => j.origin === "lens_scene")).toHaveLength(2);
});

test("영상은 사진 전체 검색을 하지 않는다", async () => {
  const w = setup({ recognize: recognition([rawItem()]), shopping: { "베이지 울 하프코트": [shopHit("A", "무신사", 50000)] } });
  const r = await w.engine.handle(mediaReq({ media: { kind: "video", path: video } }));
  expect(w.calls.lens.every((u) => !u.includes("/scene/"))).toBe(true);
  expect(r.trace.steps.map((s) => s.name)).not.toContain("scene");
});

test("사진 전체 검색이 실패해도 계속한다", async () => {
  const w = setup(sameWorld({ sceneLens: new Error("Serper lens 실패 (429)") }));
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.warnings.join("\n")).toMatch(/사진 전체.*429/);
  expect(texts(r)[1]).toBe("찾았어요! 같은 상품이에요 ✨\n브랜드A · 하프코트");
  expect(r.trace.sourceClues).toEqual([]);
});

test("버튼으로 다른 옷을 찾을 때 사진 전체 검색을 다시 하지 않고 기억해 둔 결과를 쓴다", async () => {
  const w = setup(sameWorld({ sceneLens: [lensHit("화보 페이지", "브랜드A", "https://brand-a.example/lookbook")] }));
  await w.engine.handle(mediaReq());
  const sceneCallsBefore = w.calls.lens.filter((u) => u.includes("/scene/")).length;
  w.world.lens = [];
  const r2 = await w.engine.handle({ type: "button", userId: "u1", payload: "item:item2" });
  expect(w.calls.lens.filter((u) => u.includes("/scene/")).length).toBe(sceneCallsBefore);
  expect(r2.trace.judged.some((j) => j.origin === "lens_scene")).toBe(true);
});

test("시간 초과로 끝나도 공개했던 사진은 지운다", async () => {
  const w = setup(sameWorld({ llmDelayMs: 400, timeoutMs: 100 }));
  await w.engine.handle(mediaReq());
  expect(w.calls.removed).toEqual(w.calls.published);
  expect(w.calls.published.length).toBeGreaterThanOrEqual(1);
});

test("같은 상품 검색을 했어도 가격을 하나도 못 붙였고 AI가 알아낸 이름이 다르면, 그 이름으로 가격을 한 번 더 찾는다", async () => {
  const w = setup({
    recognize: recognition([rawItem({ label: "집업 후디", category: "집업 후디", brand: "AAPE", brandSource: "source", queries: ["핑크 카모 집업 후디"] })]),
    lens: [lensHit("에이프(AAPE) AAPER 카모 집업 후디", "무신사", "https://www.musinsa.com/products/7662169")],
    verdicts: { "에이프(AAPE) AAPER 카모 집업 후디": { verdict: "same" } },
    judgeName: { brand: "AAPE", productName: "AAPER 카모 집업 후디 (핑크/레드 카모)" },
    shopping: {
      "AAPE 집업 후디": [shopHit("AAPEUNVS 후드 다운 재킷", "aape.com", 780000)],
      "AAPE AAPER 카모 집업 후디": [shopHit("에이프AAPE AAPER 카모 집업 후디 / AAPSWMD396XXRGRR", "무신사", 229000)],
    },
  });
  const r = await w.engine.handle(mediaReq());
  expect(w.calls.shopping).toContain("AAPE AAPER 카모 집업 후디");
  expect(r.trace.steps.map((s) => s.name)).toContain("prices");
  expect(cardSets(r)[0].map((c) => [c.title, c.subtitle])).toEqual([["무신사", "229,000원"]]);
});

test("AI가 알아낸 이름이 이미 검색한 이름과 같으면 가격 검색을 다시 하지 않는다", async () => {
  const w = setup(sameWorld({ shopping: { "브랜드A 하프코트": [], "베이지 울 하프코트": [] }, judgeName: { brand: "브랜드A", productName: "하프코트" } }));
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.steps.map((s) => s.name)).not.toContain("prices");
  expect(w.calls.shopping.filter((q) => q === "브랜드A 하프코트")).toHaveLength(1);
});

test("렌즈에 보낸 잘라 낸 사진을 기록에 남겨 테스트 화면에서 볼 수 있게 한다", async () => {
  const w = setup(sameWorld());
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.cropPath).toBe(`${r.trace.requestId}/crop.jpg`);
  expect(existsSync(join(w.dir, "media", r.trace.requestId, "crop.jpg"))).toBe(true);
});

test("렌즈가 결과를 하나도 못 내면 경고를 남긴다 (공개 주소를 외부에서 못 여는 경우가 대부분이다)", async () => {
  const w = setup({ recognize: recognition([rawItem()]), lens: [], sceneLens: [], shopping: { "베이지 울 하프코트": [shopHit("A", "무신사", 50000)] } });
  const r = await w.engine.handle(mediaReq());
  const warnings = r.trace.warnings.join("\n");
  expect(warnings).toMatch(/사진 전체.*결과가 0개.*PUBLIC_BASE_URL/);
  expect(warnings).toMatch(/잘라 낸 사진.*결과가 0개/);
});

test("렌즈 결과가 있으면 그 경고는 없다", async () => {
  const w = setup(sameWorld({ sceneLens: [lensHit("화보", "브랜드A", "https://brand-a.example/look")] }));
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.warnings.join("\n")).not.toMatch(/결과가 0개/);
});

test("공개한 사진을 누가 가져갔는지 기록에 남긴다", async () => {
  const w = setup(sameWorld({ fetchesByKind: { scene: [{ method: "GET", status: 200, agent: "Google" }] } }));
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.publicFetches).toEqual([
    { kind: "scene", fetches: [{ method: "GET", status: 200, agent: "Google" }] },
    { kind: "crop", fetches: [] },
  ]);
});

test("렌즈 결과가 0개일 때 경고가 사진을 가져갔는지 여부를 알려 준다", async () => {
  const none = setup({ recognize: recognition([rawItem()]), lens: [], sceneLens: [], shopping: {} });
  expect((await none.engine.handle(mediaReq())).trace.warnings.join("\n")).toMatch(/사진 전체.*아무도 사진을 가져가지 않았습니다/);
  const fetched = setup({ recognize: recognition([rawItem()]), lens: [], sceneLens: [], shopping: {}, fetchesByKind: { scene: [{ method: "GET", status: 200, agent: "Google" }], crop: [{ method: "GET", status: 200, agent: "Google" }] } });
  const text = (await fetched.engine.handle(mediaReq())).trace.warnings.join("\n");
  expect(text).toMatch(/사진 전체.*사진은 가져갔는데/);
  expect(text).toMatch(/잘라 낸 사진.*사진은 가져갔는데/);
});

test("공개한 사진을 지우지 못하면 경고를 남긴다 (외부 저장소에 사진이 남을 수 있으므로)", async () => {
  const w = setup(sameWorld({ removeError: new Error("Cloudinary destroy 실패 (500)") }));
  const r = await w.engine.handle(mediaReq());
  expect(r.trace.warnings.join("\n")).toMatch(/공개한 사진을 지우지 못했습니다.*500/);
  expect(texts(r)[1]).toBe("찾았어요! 같은 상품이에요 ✨\n브랜드A · 하프코트");
});
