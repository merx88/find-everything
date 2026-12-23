import { pickSimilar } from "../../src/match/similar.js";
import type { JudgedListing } from "../../src/types.js";

let n = 0;
const s = (over: Partial<JudgedListing> = {}): JudgedListing => {
  const id = n++;
  return {
    key: `k${id}`, origin: "shopping_similar", title: `상품 ${id}`, seller: "A몰", link: null, googleLink: `https://www.google.com/search?prd=${id}`, price: 50000,
    imageUrl: `https://t/${id}`, verdict: "similar", sameColor: true, similarity: 70, pageKind: "store", overseas: false, ...over,
  };
};
const brief = (r: ReturnType<typeof pickSimilar>) => r.cards.map((c) => [c.label, c.listing.price]);

test("basePrice가 없으면 제한 없이 3묶음, allCheaper false", () => {
  const list = [10, 20, 30, 40, 50, 60, 70].map((p, i) => s({ price: p * 1000, similarity: i === 1 ? 90 : 70 }));
  const r = pickSimilar(list, null, {}, false);
  expect(brief(r)).toEqual([["budget", 20000], ["mid", 40000], ["premium", 60000]]);
  expect(r.allCheaper).toBe(false);
});

test("basePrice보다 싼 것만, allCheaper true", () => {
  const r = pickSimilar([s({ price: 30000 }), s({ price: 60000 }), s({ price: 120000 })], 89000, {}, false);
  expect(brief(r)).toEqual([["budget", 30000], ["premium", 60000]]);
  expect(r.allCheaper).toBe(true);
});

test("basePrice보다 싼 것이 없으면 빈 목록", () => {
  expect(pickSimilar([s({ price: 90000 }), s({ price: 120000 })], 89000, {}, false)).toEqual({ cards: [], allCheaper: true });
});

test("2개면 budget·premium, 1개면 mid", () => {
  expect(brief(pickSimilar([s({ price: 30000 }), s({ price: 80000 })], null, {}, false))).toEqual([["budget", 30000], ["premium", 80000]]);
  expect(brief(pickSimilar([s({ price: 30000 })], null, {}, false))).toEqual([["mid", 30000]]);
});

test("가격 없는 후보, 중고, 해외, same·unrelated는 쓰지 않는다", () => {
  const r = pickSimilar(
    [s({ price: null }), s({ pageKind: "used", price: 1000 }), s({ overseas: true, price: 2000 }), s({ title: "해외직구 맨투맨", price: 3000 }), s({ verdict: "same", price: 4000 }), s({ verdict: "unrelated", price: 5000 }), s({ price: 30000 })],
    null, {}, false,
  );
  expect(brief(r)).toEqual([["mid", 30000]]);
});

test("렌즈에서 나온 비슷한 후보는 가격이 없어 쓰지 않는다", () => {
  expect(pickSimilar([s({ origin: "lens", price: null, link: "https://a.example/1" })], null, {}, false).cards).toEqual([]);
});

test("묶음 안에서는 유사도 → 타겟 쇼핑몰 → 낮은 가격", () => {
  const r = pickSimilar([s({ price: 10000 }), s({ price: 12000, seller: "무신사" }), s({ price: 50000, similarity: 80 }), s({ price: 90000, similarity: 60 })], null, {}, false);
  expect(brief(r)).toEqual([["budget", 12000], ["mid", 50000], ["premium", 90000]]);
});

test("쿠팡은 가장 싼 묶음에서만", () => {
  const r = pickSimilar(
    [s({ seller: "쿠팡", price: 10000, similarity: 60 }), s({ price: 20000 }), s({ seller: "쿠팡", price: 50000, similarity: 99 }), s({ price: 55000, similarity: 60 }), s({ price: 90000 })],
    null, {}, false,
  );
  expect(brief(r)).toEqual([["budget", 20000], ["mid", 55000], ["premium", 90000]]);
});

test("하나뿐인 후보가 쿠팡이면 budget", () => {
  expect(brief(pickSimilar([s({ seller: "쿠팡", price: 30000 })], null, {}, false))).toEqual([["budget", 30000]]);
});

test("색을 요구하면 그 색만, 없으면 다른 색이라도", () => {
  const black = s({ price: 50000, sameColor: true });
  const beige = s({ price: 30000, sameColor: false, similarity: 99 });
  expect(pickSimilar([black, beige], null, {}, true).cards.map((c) => c.listing.key)).toEqual([black.key]);
  expect(pickSimilar([beige], null, {}, true).cards.map((c) => c.listing.key)).toEqual([beige.key]);
});

test("가격 조건 적용", () => {
  const r = pickSimilar([s({ price: 30000 }), s({ price: 60000 }), s({ price: 90000 })], null, { minPrice: 40000, maxPrice: 70000 }, false);
  expect(brief(r)).toEqual([["mid", 60000]]);
});

test("빈 입력", () => {
  expect(pickSimilar([], null, {}, false)).toEqual({ cards: [], allCheaper: false });
});
