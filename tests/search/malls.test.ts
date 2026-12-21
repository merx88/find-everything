import { isCoupang, isExcluded, isTargetMall } from "../../src/search/malls.js";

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
