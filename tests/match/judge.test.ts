import { judge } from "../../src/match/judge.js";
import type { Listing } from "../../src/types.js";
import { fakeLlm, item, jpeg } from "../helpers/fixtures.js";

const listing = (key: string, over: Partial<Listing> = {}): Listing => ({
  key, origin: "lens", title: `상품 ${key}`, seller: "A몰", link: `https://a.example/${key}`, googleLink: null, price: null, imageUrl: `https://thumb/${key}`, ...over,
});
const res = (index: number, verdict: string, over: Record<string, unknown> = {}) => ({ index, verdict, sameColor: true, similarity: 80, pageKind: "store", overseas: false, ...over });
const out = (results: unknown[], brand: string | null = null, productName: string | null = null) => ({ results, brand, productName });

let crop: Buffer;
let photo: Buffer;
beforeAll(async () => {
  crop = await jpeg();
  photo = await jpeg(400, 400);
});
const okFetch = async () => photo;

test("키워드 쇼핑 후보의 same은 similar로 내린다", async () => {
  const listings = [listing("l"), listing("e", { origin: "shopping_exact", link: null, price: 89000 }), listing("s", { origin: "shopping_similar", link: null, price: 30000 })];
  const { llm } = fakeLlm({ verify: out([res(1, "same"), res(2, "same"), res(3, "same")]) });
  const r = await judge(item(), crop, listings, llm, okFetch);
  expect(r.judged.map((j) => [j.key, j.verdict])).toEqual([["l", "same"], ["e", "same"], ["s", "similar"]]);
});

test("판정 값을 후보에 붙인다", async () => {
  const { llm } = fakeLlm({ verify: out([res(1, "similar", { sameColor: false, similarity: 64, pageKind: "other", overseas: true })]) });
  const l = listing("x", { link: "https://shop.example.com/x" });
  const r = await judge(item(), crop, [l], llm, okFetch);
  expect(r.judged[0]).toEqual({ ...l, verdict: "similar", sameColor: false, similarity: 64, pageKind: "other", overseas: true });
  expect(r.costKrw).toBe(10);
  expect(r.model).toBe("fake/verify");
});

test("중고·리셀 판매처는 규칙으로 덮어쓴다", async () => {
  const listings = [listing("u", { seller: "번개장터" }), listing("k", { seller: "KREAM" }), listing("t", { title: "USED] 맨투맨" })];
  const { llm } = fakeLlm({ verify: out([res(1, "same"), res(2, "same"), res(3, "same")]) });
  const r = await judge(item(), crop, listings, llm, okFetch);
  expect(r.judged.map((j) => j.pageKind)).toEqual(["used", "resale", "used"]);
});

test(".kr 링크는 해외가 아니다", async () => {
  const listings = [listing("k", { link: "https://kream.co.kr/products/1" }), listing("a", { link: "https://www.amazon.com/dp/1" })];
  const { llm } = fakeLlm({ verify: out([res(1, "same", { overseas: true }), res(2, "same", { overseas: true })]) });
  const r = await judge(item(), crop, listings, llm, okFetch);
  expect(r.judged.map((j) => j.overseas)).toEqual([false, true]);
});

test("상품 이름: same이 있고 AI가 이름을 주면 그것", async () => {
  const { llm } = fakeLlm({ verify: out([res(1, "same")], " 마르디 메크르디 ", "플라워마르디 스웨트셔츠") });
  const r = await judge(item({ brand: "다른 단서", productName: "다른 이름" }), crop, [listing("l")], llm, okFetch);
  expect(r.identified).toEqual({ brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" });
});

test("상품 이름: same이 없으면 AI의 이름을 쓰지 않고 캡션 단서로", async () => {
  const { llm } = fakeLlm({ verify: out([res(1, "similar")], "AI 브랜드", "AI 상품") });
  const withClue = await judge(item({ brand: "브랜드A", productName: "하프코트" }), crop, [listing("l")], llm, okFetch);
  expect(withClue.identified).toEqual({ brand: "브랜드A", productName: "하프코트" });
  const noClue = await judge(item(), crop, [listing("l")], llm, okFetch);
  expect(noClue.identified).toBeNull();
});

test("상품 이름: AI가 브랜드만 주면 캡션 단서로 넘어간다", async () => {
  const { llm } = fakeLlm({ verify: out([res(1, "same")], "브랜드만", null) });
  expect((await judge(item(), crop, [listing("l")], llm, okFetch)).identified).toBeNull();
});

test("사진을 못 받은 후보는 빼고 계속한다", async () => {
  const { llm, calls } = fakeLlm({ verify: out([res(1, "similar")]) });
  const fetchImage = async (url: string) => {
    if (url === "https://thumb/b") throw new Error("timeout");
    return photo;
  };
  const r = await judge(item(), crop, [listing("a"), listing("b")], llm, fetchImage);
  expect(r.judged.map((j) => j.key)).toEqual(["a"]);
  expect(r.warnings).toEqual([expect.stringMatching(/timeout/)]);
  expect(calls[0].content.filter((c) => c.type === "image")).toHaveLength(2);
});

test("전부 실패하거나 후보가 없으면 AI를 부르지 않고 캡션 단서만 돌려준다", async () => {
  const { llm, calls } = fakeLlm({});
  const failing = async () => {
    throw new Error("down");
  };
  const r = await judge(item({ brand: "브랜드A", productName: "하프코트" }), crop, [listing("a")], llm, failing);
  expect(calls).toHaveLength(0);
  expect(r).toMatchObject({ judged: [], identified: { brand: "브랜드A", productName: "하프코트" }, costKrw: 0, model: null });
  expect((await judge(item(), crop, [], llm, okFetch)).identified).toBeNull();
});

test("결과에 없는 후보는 unrelated", async () => {
  const { llm } = fakeLlm({ verify: out([res(2, "similar")]) });
  const r = await judge(item(), crop, [listing("a"), listing("b")], llm, okFetch);
  expect(r.judged[0]).toMatchObject({ verdict: "unrelated", similarity: 0, pageKind: "other", overseas: false });
  expect(r.judged[1].verdict).toBe("similar");
});

test("AI에 후보 번호, 출처, 제목, 판매처, 원하는 색, 취소 신호가 들어간다", async () => {
  const { llm, calls } = fakeLlm({ verify: out([]) });
  const controller = new AbortController();
  await judge(item({ color: "베이지", category: "코트" }), crop,
    [listing("a", { title: "마르디 맨투맨", seller: "무신사" }), listing("b", { origin: "shopping_exact", title: "오트밀 맨투맨", seller: "에이블리", link: null, price: 19900 })],
    llm, okFetch, { wantedColor: "검정", signal: controller.signal });
  const text = calls[0].content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
  expect(text).toContain("후보 1 [렌즈]: 마르디 맨투맨 / 무신사");
  expect(text).toContain("후보 2 [쇼핑]: 오트밀 맨투맨 / 에이블리");
  expect(text).toContain("원하는 색: 검정");
  expect(calls[0].step).toBe("verify");
  expect(calls[0].signal).toBe(controller.signal);
  expect(calls[0].content[1]).toEqual({ type: "image", jpeg: crop });
  expect(calls[0].system).toMatch(/누구인지/);
});

test("similarity를 0~100으로 맞춘다", async () => {
  const { llm } = fakeLlm({ verify: out([res(1, "similar", { similarity: 140 }), res(2, "similar", { similarity: -3 })]) });
  const r = await judge(item(), crop, [listing("a"), listing("b")], llm, okFetch);
  expect(r.judged.map((j) => j.similarity)).toEqual([100, 0]);
});

test("브랜드 단서와 다른 브랜드의 쇼핑 후보는 same으로 인정하지 않는다", async () => {
  const listings = [
    listing("ok", { origin: "shopping_exact", title: "브랜드A 울 하프코트", link: null, price: 219000 }),
    listing("other", { origin: "shopping_exact", title: "브랜드B 울 하프코트", link: null, price: 99000 }),
    listing("en", { origin: "shopping_exact", title: "Brand A Wool Half Coat", link: null, price: 210000 }),
    listing("lens", { title: "울 하프코트" }),
  ];
  const { llm } = fakeLlm({ verify: out([res(1, "same"), res(2, "same"), res(3, "same"), res(4, "same")]) });
  const r = await judge(item({ brand: "브랜드A", productName: "하프코트", exactQuery: "Brand A half coat" }), crop, listings, llm, okFetch);
  expect(r.judged.map((x) => [x.key, x.verdict])).toEqual([["ok", "same"], ["other", "similar"], ["en", "same"], ["lens", "same"]]);
});

test("사진 전체로 찾은 후보는 따로 표시하고, same을 그대로 인정한다", async () => {
  const { llm, calls } = fakeLlm({ verify: out([res(1, "same")]) });
  const r = await judge(item(), crop, [listing("s", { origin: "lens_scene", title: "AAPE 카모 집업", seller: "AAPE.COM" })], llm, okFetch);
  const text = calls[0].content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
  expect(text).toContain("후보 1 [렌즈·사진 전체]: AAPE 카모 집업 / AAPE.COM");
  expect(r.judged[0].verdict).toBe("same");
});

const byTitle = (verdicts: Record<string, string>, name: [string | null, string | null] = [null, null]) => (req: { content: { type: string; text?: string }[] }) => {
  const found = req.content.flatMap((c) => (c.type === "text" ? [/^후보 (\d+) \[[^\]]+\]: (.*) \/ /.exec(c.text!)] : [])).filter(Boolean) as RegExpExecArray[];
  return out(found.map((m) => res(Number(m[1]), verdicts[m[2]] ?? "unrelated")), ...name);
};
const callTexts = (c: { content: { type: string; text?: string }[] }) => c.content.filter((x) => x.type === "text").map((x) => x.text!).join("\n");

test("비슷한 상품 후보는 같은 상품 후보와 따로 물어본다", async () => {
  const listings = [
    listing("l"), listing("s1", { origin: "shopping_similar", link: null, price: 30000 }),
    listing("e", { origin: "shopping_exact", link: null, price: 89000 }), listing("s2", { origin: "shopping_similar", link: null, price: 40000 }),
  ];
  const { llm, calls } = fakeLlm({ verify: byTitle({ "상품 l": "same", "상품 e": "similar", "상품 s1": "similar", "상품 s2": "unrelated" }, ["브랜드A", "하프코트"]) });
  const r = await judge(item({ brand: "상품" }), crop, listings, llm, okFetch);
  expect(calls).toHaveLength(2);
  expect(callTexts(calls[0])).toContain("후보 1 [렌즈]: 상품 l / A몰");
  expect(callTexts(calls[0])).toContain("후보 2 [쇼핑]: 상품 e / A몰");
  expect(callTexts(calls[0])).not.toContain("상품 s1");
  expect(callTexts(calls[1])).toContain("후보 1 [쇼핑]: 상품 s1 / A몰");
  expect(callTexts(calls[1])).toContain("후보 2 [쇼핑]: 상품 s2 / A몰");
  expect(calls[1].content.filter((c) => c.type === "image")).toHaveLength(3);
  // 결과는 원래 순서대로, 비용은 두 번의 합
  expect(r.judged.map((j) => [j.key, j.verdict])).toEqual([["l", "same"], ["s1", "similar"], ["e", "similar"], ["s2", "unrelated"]]);
  expect(r.costKrw).toBe(20);
  expect(r.identified).toEqual({ brand: "브랜드A", productName: "하프코트" });
});

test("한 종류의 후보만 있으면 한 번만 물어본다", async () => {
  const { llm, calls } = fakeLlm({ verify: byTitle({}) });
  await judge(item(), crop, [listing("s1", { origin: "shopping_similar" }), listing("s2", { origin: "shopping_similar" })], llm, okFetch);
  expect(calls).toHaveLength(1);
});

test("비슷한 상품 쪽 판정이 실패해도 같은 상품 쪽 결과는 쓴다", async () => {
  const answer = byTitle({ "상품 l": "same" }, ["브랜드A", "하프코트"]);
  const { llm } = fakeLlm({
    verify: (req: { content: { type: string; text?: string }[] }) => {
      if (callTexts(req).includes("상품 s1")) throw new Error("모델 오류");
      return answer(req);
    },
  });
  const r = await judge(item(), crop, [listing("l"), listing("s1", { origin: "shopping_similar" })], llm, okFetch);
  expect(r.judged.map((j) => [j.key, j.verdict])).toEqual([["l", "same"]]);
  expect(r.warnings.join("\n")).toMatch(/비슷한 상품 판정 실패.*모델 오류/);
  expect(r.identified).toEqual({ brand: "브랜드A", productName: "하프코트" });
});

test("같은 상품 쪽 판정이 실패하면 오류로 끝낸다", async () => {
  const { llm } = fakeLlm({
    verify: (req: { content: { type: string; text?: string }[] }) => {
      if (callTexts(req).includes("상품 l")) throw new Error("모델 오류");
      return out([]);
    },
  });
  await expect(judge(item(), crop, [listing("l"), listing("s1", { origin: "shopping_similar" })], llm, okFetch)).rejects.toThrow("모델 오류");
});

test("브랜드 사이트의 소식, 화보 페이지는 AI가 판매처라고 해도 판매 페이지로 보지 않는다", async () => {
  const { llm } = fakeLlm({ verify: out([res(1, "same"), res(2, "same")]) });
  const r = await judge(item(), crop, [listing("n", { link: "https://aape.com/blogs/news/campaign" }), listing("p", { link: "https://aape.com/products/zip-hoodie" })], llm, okFetch);
  expect(r.judged.map((j) => j.pageKind)).toEqual(["other", "store"]);
});
