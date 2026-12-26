import { basePriceOf, buildSellers, bestPrice, titleMatchesProduct, type SellerDraft } from "../../src/match/sellers.js";
import type { JudgedListing, ShoppingHit } from "../../src/types.js";

let n = 0;
const j = (over: Partial<JudgedListing> = {}): JudgedListing => {
  const id = n++;
  return {
    key: `k${id}`, origin: "lens", title: `상품 ${id}`, seller: "A몰", link: `https://a.example/${id}`, googleLink: null, price: null,
    imageUrl: `https://thumb/${id}`, verdict: "same", sameColor: true, similarity: 90, pageKind: "store", overseas: false, ...over,
  };
};
const shop = (over: Partial<JudgedListing> = {}) => j({ origin: "shopping_exact", link: null, googleLink: "https://www.google.com/search?prd=1", price: 50000, ...over });
const hit = (over: Partial<ShoppingHit> = {}): ShoppingHit => ({ title: "브랜드A 하프코트", seller: "A몰", price: 70000, imageUrl: "https://t/x", googleLink: null, ...over });
const id = { brand: "브랜드A", productName: "하프코트" };
const names = (r: ReturnType<typeof buildSellers>) => r.sellers.map((s) => s.name);

test("렌즈 링크에 쇼핑 가격을 붙여 판매처 하나로 만든다", () => {
  const r = buildSellers(
    [j({ seller: "무신사", link: "https://www.musinsa.com/products/1", title: "렌즈 제목", imageUrl: "https://thumb/l" }), shop({ seller: "무신사 스토어", price: 89000 }), shop({ seller: "무신사", price: 92000 })],
    [], id, {}, null,
  );
  expect(r.sellers).toEqual([
    { name: "무신사", link: "https://www.musinsa.com/products/1", googleLink: "https://www.google.com/search?prd=1", title: "렌즈 제목", price: 89000, imageUrl: "https://thumb/l", kind: "store", overseas: false },
  ]);
  expect(r.sameColor).toBe(true);
});

test("쇼핑에서만 나온 같은 상품도 판매처가 된다 (link null)", () => {
  const r = buildSellers([shop({ seller: "SSG", price: 95000, title: "쇼핑 제목" })], [], id, {}, null);
  expect(r.sellers).toEqual([expect.objectContaining({ name: "SSG", link: null, googleLink: "https://www.google.com/search?prd=1", price: 95000, title: "쇼핑 제목" })]);
});

test("same이 아니거나 중고·쇼핑몰이 아닌 페이지는 빠진다", () => {
  const r = buildSellers([j({ seller: "X", verdict: "similar" }), j({ seller: "번개", pageKind: "used" }), j({ seller: "블로그", pageKind: "other" }), j({ seller: "KREAM", pageKind: "resale" })], [], id, {}, null);
  expect(r.sellers.map((s) => [s.name, s.kind])).toEqual([["KREAM", "resale"]]);
});

test("같은 색이 있으면 그것만", () => {
  const r = buildSellers([j({ seller: "무신사", sameColor: false }), j({ seller: "29CM", sameColor: true })], [], id, {}, null);
  expect(names(r)).toEqual(["29CM"]);
  expect(r.sameColor).toBe(true);
});

test("같은 색이 없으면 다른 색을 보여 주고 sameColor false", () => {
  const r = buildSellers([j({ seller: "무신사", sameColor: false })], [], id, {}, null);
  expect(names(r)).toEqual(["무신사"]);
  expect(r.sameColor).toBe(false);
});

test("같은 판매처의 여러 페이지는 하나로 (첫 렌즈 링크)", () => {
  const r = buildSellers([j({ seller: "무신사", link: "https://www.musinsa.com/products/1" }), j({ seller: "무신사", link: "https://www.musinsa.com/products/2" }), j({ seller: "무신사" })], [], id, {}, null);
  expect(r.sellers).toHaveLength(1);
  expect(r.sellers[0].link).toBe("https://www.musinsa.com/products/1");
});

test("순서: 타겟·공식몰 → 국내 → 리셀 → 해외, 같은 묶음은 가격 아는 곳 먼저 싼 순", () => {
  const r = buildSellers(
    [
      j({ seller: "Amazon", overseas: true }),
      j({ seller: "KREAM", pageKind: "resale" }), shop({ seller: "KREAM", price: 123000, pageKind: "resale" }),
      j({ seller: "SSG" }), shop({ seller: "SSG", price: 95000 }),
      j({ seller: "무신사" }),
      j({ seller: "29CM" }), shop({ seller: "29CM", price: 89000 }),
      j({ seller: "W컨셉" }), shop({ seller: "W컨셉", price: 99000 }),
    ],
    [], id, {}, null,
  );
  expect(names(r)).toEqual(["29CM", "W컨셉", "무신사", "SSG", "KREAM", "Amazon"]);
});

test("브랜드 공식몰은 맨 앞 묶음", () => {
  const r = buildSellers([j({ seller: "SSG" }), j({ seller: "브랜드A 공식몰" })], [], id, {}, "브랜드A");
  expect(names(r)).toEqual(["브랜드A 공식몰", "SSG"]);
});

test("buildSellers는 상한을 두지 않는다 (링크를 확정한 뒤 엔진이 5곳으로 줄인다)", () => {
  const r = buildSellers(["a1", "b2", "c3", "d4", "e5", "f6", "g7"].map((s) => j({ seller: `몰${s}` })), [], id, {}, null);
  expect(r.sellers).toHaveLength(7);
});

test("extraPrices는 판매처가 같고 제목이 상품명과 맞을 때만 붙는다", () => {
  const listings = [j({ seller: "무신사" }), j({ seller: "29CM" }), j({ seller: "SSG" })];
  const r = buildSellers(listings, [hit({ seller: "무신사", price: 89000 }), hit({ seller: "무신사", price: 79000 }), hit({ seller: "29CM", title: "브랜드A 볼캡", price: 30000 }), hit({ seller: "쿠팡", price: 50000 })], id, {}, null);
  expect(r.sellers.map((s) => [s.name, s.price])).toEqual([["무신사", 79000], ["29CM", null], ["SSG", null]]);
});

test("이미 가격이 있으면 extraPrices로 덮어쓰지 않는다", () => {
  const r = buildSellers([j({ seller: "무신사" }), shop({ seller: "무신사", price: 89000 })], [hit({ seller: "무신사", price: 10000 })], id, {}, null);
  expect(r.sellers[0].price).toBe(89000);
});

test("상품 이름을 모르면 extraPrices를 쓰지 않는다", () => {
  const r = buildSellers([j({ seller: "무신사" })], [hit({ seller: "무신사", price: 89000 })], null, {}, null);
  expect(r.sellers[0].price).toBeNull();
});

test("가격 조건: 조건 밖 가격을 아는 곳은 빠지고 모르는 곳은 남는다", () => {
  const r = buildSellers([j({ seller: "무신사" }), shop({ seller: "무신사", price: 89000 }), j({ seller: "29CM" }), j({ seller: "SSG" }), shop({ seller: "SSG", price: 45000 })], [], id, { maxPrice: 50000 }, null);
  expect(names(r)).toEqual(["29CM", "SSG"]);
  expect(r.hiddenByPrice).toBe(false);
});

test("가격 조건으로 전부 빠지면 hiddenByPrice", () => {
  const r = buildSellers([j({ seller: "무신사" }), shop({ seller: "무신사", price: 89000 })], [], id, { maxPrice: 50000 }, null);
  expect(r.sellers).toEqual([]);
  expect(r.hiddenByPrice).toBe(true);
});

test("basePriceOf는 국내 일반 판매처의 최소 가격이고 리셀·해외만 있으면 null", () => {
  const d = (over: Partial<SellerDraft>): SellerDraft => ({ name: "A", link: "https://a/1", googleLink: null, title: "t", price: null, imageUrl: "https://t/1", kind: "store", overseas: false, ...over });
  expect(basePriceOf([d({ price: 95000 }), d({ price: 89000 }), d({ price: 60000, kind: "resale" }), d({ price: null })])).toBe(89000);
  expect(basePriceOf([d({ price: 123000, kind: "resale" }), d({ price: 70000, overseas: true })])).toBeNull();
  expect(basePriceOf([])).toBeNull();
});

test("같은 상품이 없으면 빈 결과", () => {
  expect(buildSellers([j({ verdict: "similar" })], [], id, {}, null)).toEqual({ sellers: [], sameColor: true, hiddenByPrice: false });
});

test("titleMatchesProduct: 상품명 낱말이 모두 들어 있어야 한다", () => {
  const p = { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" };
  expect(titleMatchesProduct("마르디 메크르디 플라워마르디 스웨트셔츠 오트밀", p)).toBe(true);
  expect(titleMatchesProduct("(W) Mardi Mercredi 플라워마르디 스웨트셔츠", p)).toBe(true);
  expect(titleMatchesProduct("마르디 메크르디 키즈 로고 스웨트셔츠", p)).toBe(false);
  expect(titleMatchesProduct("마르디 메크르디 볼캡", p)).toBe(false);
});

test("bestPrice: 군더더기가 가장 적은 제목의 가격을 쓰고, 가장 싼 값을 고르지 않는다", () => {
  const p = { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" };
  const hits = [
    hit({ seller: "무신사", title: "마르디 메크르디 키즈 플라워마르디 스웨트셔츠 미니", price: 39000 }),
    hit({ seller: "무신사", title: "마르디 메크르디 플라워마르디 스웨트셔츠", price: 89000 }),
    hit({ seller: "무신사", title: "마르디 메크르디 키즈 로고 스웨트셔츠", price: 29000 }),
    hit({ seller: "29CM", title: "마르디 메크르디 플라워마르디 스웨트셔츠", price: 50000 }),
  ];
  expect(bestPrice(hits, "무신사", p)).toBe(89000);
  expect(bestPrice(hits, "SSG", p)).toBeNull();
});

test("extraPrices: 다른 상품의 더 싼 가격이 붙지 않는다", () => {
  const p = { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" };
  const r = buildSellers([j({ seller: "무신사" })], [hit({ seller: "무신사", title: "마르디 메크르디 키즈 로고 스웨트셔츠", price: 39000 }), hit({ seller: "무신사", title: "마르디 메크르디 플라워마르디 스웨트셔츠 오트밀", price: 89000 })], p, {}, null);
  expect(r.sellers[0].price).toBe(89000);
});

test("사진 전체로 찾은 후보의 링크도 판매처의 직접 링크가 된다", () => {
  const r = buildSellers([shop({ seller: "AAPE", price: 329000 }), j({ origin: "lens_scene", seller: "AAPE", link: "https://aape.com/p/1", title: "장면 제목" })], [], id, {}, null);
  expect(r.sellers).toEqual([expect.objectContaining({ name: "AAPE", link: "https://aape.com/p/1", price: 329000, title: "장면 제목" })]);
});

test("상품명의 괄호 속 설명(색 등)은 제목 맞추기에서 뺀다", () => {
  const id2 = { brand: "AAPE", productName: "AAPER 카모 집업 후디 (핑크/레드 카모)" };
  expect(titleMatchesProduct("에이프AAPE AAPER 카모 집업 후디 / AAPSWMD396XXRGRR", id2)).toBe(true);
  expect(titleMatchesProduct("에이프AAPE Moonface 집업 후디", id2)).toBe(false);
  expect(titleMatchesProduct("아무 제목", { brand: "A", productName: "(색만 있음)" })).toBe(false);
});
