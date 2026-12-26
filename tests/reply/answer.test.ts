import { composeAnswer } from "../../src/reply/answer.js";
import { MSG } from "../../src/reply/messages.js";
import type { Answer, OutMessage, Seller, SimilarCard } from "../../src/types.js";
import { item } from "../helpers/fixtures.js";

const sweat = item({ id: "item1", label: "맨투맨" });
const pants = item({ id: "item2", label: "바지", prominence: 2 });
const seller = (over: Partial<Seller> = {}): Seller => ({
  name: "공식몰", link: "https://mardimercredi.com/p/1", direct: true, price: 89000, imageUrl: "https://thumb/1", kind: "store", overseas: false, ...over,
});
const similar = (over: Partial<SimilarCard> = {}): SimilarCard => ({
  label: "budget", title: "플라워 프린트 맨투맨", seller: "에이블리", price: 19900, imageUrl: "https://t/1", link: "https://m.a-bly.com/goods/1", ...over,
});
const identified = { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" };
const found = (over: Partial<Extract<Answer, { kind: "found" }>> = {}): Answer => ({
  kind: "found", identified, sellers: [seller()], sellersSameColor: true, sellersHiddenByPrice: false, similar: [], similarAllCheaper: false, ...over,
});
const texts = (out: OutMessage[]) => out.map((m) => (m.type === "text" ? m.text : "(cards)"));
const cards = (m: OutMessage) => {
  if (m.type !== "cards") throw new Error("cards가 아님");
  return m.cards;
};

test("새 문구", () => {
  expect(MSG.sameButPrice).toBe("같은 상품은 찾았지만, 말씀하신 가격에 맞는 곳은 없었어요.");
  expect(MSG.identifiedNoSeller).toBe("어떤 상품인지는 찾았어요.");
  expect(MSG.noSellerNow).toBe("지금 살 수 있는 곳은 못 찾았어요.");
  expect(MSG.similarCheaper).toBe("비슷한 디자인, 더 저렴하게 👇");
  expect(MSG.similarAlso).toBe("비슷한 상품도 골랐어요 👇");
  expect(MSG.priceUnknown).toBe("가격은 페이지에서 확인");
});

test("판매처와 비슷한 상품이 있는 답장", () => {
  const out = composeAnswer(
    found({
      sellers: [
        seller(),
        seller({ name: "무신사", link: "https://www.musinsa.com/products/1", price: null }),
        seller({ name: "KREAM", link: "https://kream.co.kr/products/2", price: 123000, kind: "resale" }),
        seller({ name: "Amazon", link: "https://www.amazon.com/dp/3", price: null, overseas: true }),
      ],
      similar: [similar(), similar({ label: "premium", title: "로고 맨투맨", seller: "지그재그", price: 39000, link: "https://zigzag.kr/p/2" })],
      similarAllCheaper: true,
    }),
    sweat,
    [pants],
  );
  expect(texts(out)).toEqual([
    "찾았어요! 같은 상품이에요 ✨\n마르디 메크르디 · 플라워마르디 스웨트셔츠",
    "(cards)",
    "비슷한 디자인, 더 저렴하게 👇",
    "(cards)",
    "다른 옷도 찾아드릴까요?",
  ]);
  expect(cards(out[1])[0]).toEqual({ title: "공식몰", subtitle: "89,000원", imageUrl: "https://thumb/1", buttonTitle: "보러가기", url: "https://mardimercredi.com/p/1" });
  expect(cards(out[1]).map((c) => c.subtitle)).toEqual(["89,000원", "가격은 페이지에서 확인", "리셀 · 123,000원", "해외 · 가격은 페이지에서 확인"]);
  expect(cards(out[3])).toEqual([
    { title: "[가성비] 플라워 프린트 맨투맨", subtitle: "19,900원 · 에이블리", imageUrl: "https://t/1", buttonTitle: "보러가기", url: "https://m.a-bly.com/goods/1" },
    { title: "[프리미엄] 로고 맨투맨", subtitle: "39,000원 · 지그재그", imageUrl: "https://t/1", buttonTitle: "보러가기", url: "https://zigzag.kr/p/2" },
  ]);
  expect(out[4]).toMatchObject({ quickReplies: [{ title: "바지", payload: "item:item2" }] });
});

test("리셀이면서 해외면 리셀만 표시", () => {
  const out = composeAnswer(found({ sellers: [seller({ name: "StockX", kind: "resale", overseas: true, price: null })] }), sweat, []);
  expect(cards(out[1])[0].subtitle).toBe("리셀 · 가격은 페이지에서 확인");
});

test("색만 다름", () => {
  expect(texts(composeAnswer(found({ sellersSameColor: false }), sweat, []))[0]).toBe("찾았어요! 같은 상품인데 색이 달라요.\n마르디 메크르디 · 플라워마르디 스웨트셔츠");
});

test("이름을 모르면 둘째 줄이 없다", () => {
  expect(texts(composeAnswer(found({ identified: null }), sweat, []))).toEqual(["찾았어요! 같은 상품이에요 ✨", "(cards)"]);
});

test("가격 조건으로 판매처가 다 빠짐", () => {
  const out = composeAnswer(found({ sellers: [], sellersHiddenByPrice: true, similar: [similar()] }), sweat, []);
  expect(texts(out)).toEqual(["같은 상품은 찾았지만, 말씀하신 가격에 맞는 곳은 없었어요.\n마르디 메크르디 · 플라워마르디 스웨트셔츠", MSG.similarAlso, "(cards)"]);
});

test("상품은 알지만 파는 곳이 없음", () => {
  const head = "어떤 상품인지는 찾았어요.\n마르디 메크르디 · 플라워마르디 스웨트셔츠\n지금 살 수 있는 곳은 못 찾았어요.";
  expect(texts(composeAnswer(found({ sellers: [] }), sweat, []))).toEqual([head]);
  expect(texts(composeAnswer(found({ sellers: [], similar: [similar()] }), sweat, []))).toEqual([head, MSG.similarAlso, "(cards)"]);
});

test("상품을 못 알아냄: 비슷한 상품 앞에 따로 글을 넣지 않는다", () => {
  const out = composeAnswer(found({ identified: null, sellers: [], similar: [similar({ label: "mid" })] }), sweat, []);
  expect(texts(out)).toEqual([MSG.similarOnly, "(cards)"]);
  expect(cards(out[1])[0].title).toBe("[중간] 플라워 프린트 맨투맨");
});

test("비슷한 상품이 모두 더 싼 것이 아니면 '비슷한 상품도 골랐어요 👇'", () => {
  expect(texts(composeAnswer(found({ similar: [similar()], similarAllCheaper: false }), sweat, []))[2]).toBe(MSG.similarAlso);
});

test("결과 없음과 다른 품목 버튼", () => {
  expect(composeAnswer({ kind: "no_results" }, sweat, [])).toEqual([{ type: "text", text: MSG.noResults }]);
  expect(texts(composeAnswer({ kind: "no_results" }, sweat, [pants]))).toEqual([MSG.noResults, MSG.others]);
});

test("범위 밖 안내", () => {
  const sofa = item({ scope: "out", label: "소파" });
  expect(texts(composeAnswer(found({ identified: null }), sofa, []))[0]).toBe(`찾았어요! 같은 상품이에요 ✨\n${MSG.outOfScope}`);
  expect(texts(composeAnswer({ kind: "no_results" }, sofa, []))).toEqual([MSG.noResults]);
});

test("제휴 고지는 모든 카드 뒤에 한 번", () => {
  const out = composeAnswer(found({ sellers: [seller({ affiliate: "general" })], similar: [similar({ affiliate: "coupang" })], similarAllCheaper: true }), sweat, [pants]);
  expect(texts(out)).toEqual([expect.any(String), "(cards)", MSG.similarCheaper, "(cards)", MSG.disclosureCoupang, MSG.others]);
  const general = composeAnswer(found({ sellers: [seller({ affiliate: "general" })] }), sweat, []);
  expect(texts(general)).toEqual([expect.any(String), "(cards)", MSG.disclosureGeneral]);
  expect(texts(composeAnswer(found(), sweat, []))).toHaveLength(2);
});

test("제목은 80자, 버튼은 13개와 20자", () => {
  const long = composeAnswer(found({ identified: null, sellers: [], similar: [similar({ title: "가".repeat(120) })] }), sweat, []);
  expect(cards(long[1])[0].title).toHaveLength(80);
  const others = Array.from({ length: 15 }, (_, i) => item({ id: `item${i + 2}`, label: "나".repeat(30), prominence: i + 2 }));
  const last = composeAnswer(found(), sweat, others).at(-1)!;
  if (last.type !== "text") throw new Error("text가 아님");
  expect(last.quickReplies).toHaveLength(13);
  expect(last.quickReplies![0].title).toHaveLength(20);
});
