import {
  hostMatchesSeller, isCoupang, isExcluded, isOverseasListing, isResaleSeller, isTargetMall, isUsedSeller, sameSeller, sellerRank,
} from "../../src/search/malls.js";

test("타겟 쇼핑몰", () => {
  expect(isTargetMall("29CM", null)).toBe(true);
  expect(isTargetMall("W컨셉", null)).toBe(true);
  expect(isTargetMall("W Concept", null)).toBe(true);
  expect(isTargetMall("MUSINSA", null)).toBe(true);
  expect(isTargetMall("무신사 스토어", null)).toBe(true);
  expect(isTargetMall("에이블리", null)).toBe(true);
  expect(isTargetMall("지그재그", null)).toBe(true);
  expect(isTargetMall("마르디 메크르디 공식몰", "마르디 메크르디")).toBe(true);
  expect(isTargetMall("쿠팡", null)).toBe(false);
  expect(isTargetMall("A몰", "브랜드B")).toBe(false);
  expect(isTargetMall("A몰", "")).toBe(false);
});

test("쿠팡", () => {
  expect(isCoupang("쿠팡")).toBe(true);
  expect(isCoupang("Coupang")).toBe(true);
  expect(isCoupang("무신사")).toBe(false);
});

test("제외 규칙", () => {
  expect(isExcluded({ title: "[해외] 울 코트", mall: "A" })).toBe(true);
  expect(isExcluded({ title: "울 코트 구매대행", mall: "A" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "직구몰" })).toBe(true);
  expect(isExcluded({ title: "중고 울 코트", mall: "A" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "번개장터" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "당근마켓" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "중고나라" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "무신사" })).toBe(false);
});

test("중고와 리셀", () => {
  expect(isUsedSeller({ title: "맨투맨", seller: "번개장터" })).toBe(true);
  expect(isUsedSeller({ title: "맨투맨", seller: "당근마켓" })).toBe(true);
  expect(isUsedSeller({ title: "맨투맨", seller: "후루츠패밀리" })).toBe(true);
  expect(isUsedSeller({ title: "맨투맨", seller: "メルカリ - Mercari" })).toBe(true);
  expect(isUsedSeller({ title: "USED] 마르디 맨투맨", seller: "무신사" })).toBe(true);
  expect(isUsedSeller({ title: "중고 맨투맨", seller: "A" })).toBe(true);
  expect(isUsedSeller({ title: "Samba OG", seller: "eBay" })).toBe(true);
  expect(isUsedSeller({ title: "Samba OG", seller: "Poshmark" })).toBe(true);
  expect(isUsedSeller({ title: "맨투맨", seller: "무신사" })).toBe(false);
  expect(isResaleSeller("KREAM")).toBe(true);
  expect(isResaleSeller("StockX")).toBe(true);
  expect(isResaleSeller("무신사")).toBe(false);
});

test("판매처 이름 맞추기", () => {
  expect(sameSeller("W Concept", "wconcept")).toBe(true);
  expect(sameSeller("무신사", "무신사 스토어")).toBe(true);
  expect(sameSeller("무신사", "29CM")).toBe(false);
  expect(sameSeller("A", "ABC마트")).toBe(false);
  expect(hostMatchesSeller("www.musinsa.com", "무신사")).toBe(true);
  expect(hostMatchesSeller("www.coupang.com", "무신사")).toBe(false);
  expect(hostMatchesSeller("m.a-bly.com", "에이블리")).toBe(true);
  expect(hostMatchesSeller("www.wconcept.co.kr", "W Concept")).toBe(true);
  expect(hostMatchesSeller("mardimercredi.com", "mardimercredi.co")).toBe(true);
  expect(hostMatchesSeller("www.adidas.co.kr", "adidas online store")).toBe(true);
  expect(hostMatchesSeller("example.com", "후아유")).toBe(false);
});

test("판매처 순서", () => {
  expect(sellerRank({ name: "무신사", kind: "store", overseas: false }, null)).toBe(0);
  expect(sellerRank({ name: "브랜드A 공식몰", kind: "store", overseas: false }, "브랜드A")).toBe(0);
  expect(sellerRank({ name: "SSG", kind: "store", overseas: false }, null)).toBe(1);
  expect(sellerRank({ name: "KREAM", kind: "resale", overseas: false }, null)).toBe(2);
  expect(sellerRank({ name: "Amazon", kind: "store", overseas: true }, null)).toBe(3);
  expect(sellerRank({ name: "StockX", kind: "resale", overseas: true }, null)).toBe(3);
});

test("해외 직구 낱말", () => {
  expect(isOverseasListing({ title: "해외직구 코트", seller: "A" })).toBe(true);
  expect(isOverseasListing({ title: "코트", seller: "구매대행몰" })).toBe(true);
  expect(isOverseasListing({ title: "코트", seller: "무신사" })).toBe(false);
});
