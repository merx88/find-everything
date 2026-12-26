import {
  hostMatchesSeller, isCoupang, isExcluded, isNonProductPath, isNonStorePage, isOverseasListing, isResaleSeller, isTargetMall, isUsedSeller, sameSeller, sellerRank,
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

test("중고 규칙: 판매처 이름의 USED도 잡고, 비슷한 낱말은 잡지 않는다", () => {
  expect(isUsedSeller({ title: "맨투맨", seller: "무신사 USED" })).toBe(true);
  expect(isUsedSeller({ title: "Unused 새상품 맨투맨", seller: "A" })).toBe(false);
  expect(isUsedSeller({ title: "Mused 로고 티셔츠", seller: "A" })).toBe(false);
  expect(isUsedSeller({ title: "중고등학생 교복 가디건", seller: "A" })).toBe(false);
  expect(isUsedSeller({ title: "맨투맨", seller: "중고명품 A" })).toBe(true);
});

test("리셀 규칙: 크림은 이름이 정확히 크림일 때만", () => {
  expect(isResaleSeller("크림")).toBe(true);
  expect(isResaleSeller("크림치즈마켓")).toBe(false);
  expect(isResaleSeller("KREAM (크림)")).toBe(true);
});

test("판매처 이름 맞추기: 한글과 영문 표기를 같은 곳으로 본다", () => {
  expect(sameSeller("W Concept", "W컨셉")).toBe(true);
  expect(sameSeller("Musinsa", "무신사 스토어")).toBe(true);
  expect(sameSeller("ABLY", "에이블리")).toBe(true);
  expect(sameSeller("Coupang", "쿠팡")).toBe(true);
  expect(sameSeller("KREAM", "크림")).toBe(true);
});

test("판매처 이름 맞추기: 짧은 조각이 겹친다고 같은 곳으로 보지 않는다", () => {
  expect(sameSeller("On", "Amazon.com")).toBe(false);
  expect(sameSeller("GU", "Gucci")).toBe(false);
  expect(sameSeller("COS", "Costco")).toBe(false);
  expect(sameSeller("크림", "크림치즈마켓")).toBe(false);
  expect(sameSeller("무신사", "29CM")).toBe(false);
  expect(sameSeller("하이버", "하이버샵")).toBe(true);
  expect(sameSeller("adidas", "adidas online store")).toBe(true);
});

test("사이트 맞추기: 이름의 일부가 주소 어딘가에 들어 있다고 그 판매처 사이트로 보지 않는다", () => {
  expect(hostMatchesSeller("www.facebook.com", "The North Face")).toBe(false);
  expect(hostMatchesSeller("www.thehandsome.com", "The North Face")).toBe(false);
  expect(hostMatchesSeller("news.naver.com", "New Balance")).toBe(false);
  expect(hostMatchesSeller("www.thenorthfacekorea.co.kr", "The North Face")).toBe(true);
  expect(hostMatchesSeller("www.newbalance.com", "New Balance")).toBe(true);
  expect(hostMatchesSeller("keepice.co.kr", "keepice.co.kr")).toBe(true);
  expect(hostMatchesSeller("www.amazon.com", "On")).toBe(false);
});

test("SNS, 블로그, 검색 페이지는 상품을 파는 곳이 아니다", () => {
  for (const link of [
    "https://x.com/a/status/1", "https://twitter.com/a", "https://www.instagram.com/p/abc/", "https://www.threads.com/@a/post/1",
    "https://es.pinterest.com/pin/1", "https://www.youtube.com/watch?v=1", "https://m.blog.naver.com/a/1", "https://cafe.naver.com/a",
    "https://search.yahoo.co.jp/realtime/search?p=a", "https://www.facebook.com/marketplace/item/1", "https://sina.cn/a", "https://a.tistory.com/1",
  ]) {
    expect(isNonStorePage(link), link).toBe(true);
  }
});

test("쇼핑몰과 그 밖의 사이트는 걸러 내지 않는다 (기사 같은 것은 AI 판정에 맡긴다)", () => {
  for (const link of [
    "https://www.musinsa.com/products/1", "https://aape.com/products/1", "https://smartstore.naver.com/a/products/1", "https://shopping.naver.com/a",
    "https://hypebeast.com/2026/12/a", "https://www.box.com/a", "https://linux.com/x", "주소가 아님",
  ]) {
    expect(isNonStorePage(link), link).toBe(false);
  }
});

test("쇼핑몰 사이트 안의 소식, 화보 페이지는 상품 페이지가 아니다", () => {
  for (const link of ["https://aape.com/blogs/news/aape-taps-alpha-drive-one-ald1", "https://brand.example/news/2026/a", "https://www.musinsa.com/magazine/1", "https://brand.example/lookbook/fw26", "https://brand.example/ko/journal/a"]) {
    expect(isNonProductPath(link), link).toBe(true);
  }
  for (const link of ["https://www.musinsa.com/products/7662169", "https://aape.com/collections/men/products/zip-hoodie", "https://brand.example/newsboy-cap", "주소가 아님"]) {
    expect(isNonProductPath(link), link).toBe(false);
  }
});
