import { gather, type GatherDeps } from "../../src/search/gather.js";
import type { ImageMatch, ImageSearchProvider, Product, ShoppingProvider } from "../../src/types.js";
import { item } from "../helpers/fixtures.js";

const product = (id: string, over: Partial<Product> = {}): Product => ({
  key: `naver:${id}`,
  title: `상품 ${id}`,
  brand: null,
  mall: "A몰",
  price: 50000,
  link: `https://shop.example/${id}`,
  imageUrl: `https://img.example/${id}.jpg`,
  provider: "naver",
  ...over,
});

/** 검색어 → 결과 표로 동작하는 가짜 쇼핑 수단. 값이 Error면 던진다 */
function shop(table: Record<string, Product[] | Error>): ShoppingProvider & { queries: string[] } {
  const queries: string[] = [];
  return {
    name: "naver",
    queries,
    async search(query, limit) {
      queries.push(query);
      const hit = table[query];
      if (hit instanceof Error) throw hit;
      return (hit ?? []).slice(0, limit);
    },
  };
}
const imageSearch = (matches: ImageMatch[] | Error): ImageSearchProvider & { calls: number } => {
  const p = {
    name: "lens",
    costKrw: 20,
    calls: 0,
    async search() {
      p.calls++;
      if (matches instanceof Error) throw matches;
      return matches;
    },
  };
  return p;
};
const crop = Buffer.from("crop");
const deps = (shopping: ShoppingProvider, img: ImageSearchProvider | null = null, verifyMax = 12): GatherDeps => ({
  shopping: [shopping],
  imageSearch: img,
  verifyMax,
});

test("브랜드 단서, 키워드, 이미지 검색 근거가 붙는다", async () => {
  const s = shop({
    "A 하프코트": [product("1")],
    "베이지 울 코트": [product("1"), product("2")],
    "브랜드A 울 하프코트": [product("9")],
  });
  const img = imageSearch([{ pageUrl: "https://blog.example/p", pageTitle: "브랜드A 울 하프코트 | 블로그", imageUrl: null, price: null, source: "blog.example" }]);
  const target = item({ brand: "A", productName: "하프코트", queries: ["베이지 울 코트"] });
  const r = await gather(target, crop, {}, null, deps(s, img));
  const byKey = Object.fromEntries(r.candidates.map((c) => [c.key, [...c.evidence].sort()]));
  expect(byKey).toEqual({ "naver:1": ["brand_clue", "keyword"], "naver:2": ["keyword"], "naver:9": ["image_match"] });
  expect(r.imageMatches).toHaveLength(1);
  expect(r.costKrw).toBe(20);
  expect(r.warnings).toEqual([]);
});

test("브랜드만 있고 상품명이 없으면 브랜드와 종류로 찾는다", async () => {
  const s = shop({});
  await gather(item({ brand: "A", productName: null, category: "코트", queries: ["q"] }), crop, {}, null, deps(s));
  expect(s.queries).toContain("A 코트");
});

test("가격이 있는 이미지 검색 결과는 바로 후보가 된다", async () => {
  const img = imageSearch([
    { pageUrl: "https://shop/x", pageTitle: "코트", imageUrl: "https://i/x.jpg", price: 120000, source: "29CM" },
    { pageUrl: "https://shop/y", pageTitle: "코트2", imageUrl: null, price: 90000, source: "B" },
  ]);
  const r = await gather(item(), crop, {}, null, deps(shop({}), img));
  expect(r.candidates).toEqual([
    { key: "https://shop/x", title: "코트", brand: null, mall: "29CM", price: 120000, link: "https://shop/x", imageUrl: "https://i/x.jpg", provider: "lens", evidence: ["image_match"] },
  ]);
});

test("이미지 검색 결과는 앞 3개 제목만 검색어로 쓴다", async () => {
  const titles = ["가 코트", "나 코트", "다 코트", "라 코트"];
  const img = imageSearch(titles.map((t, i) => ({ pageUrl: `https://p/${i}`, pageTitle: t, imageUrl: null, price: null, source: null })));
  const s = shop({});
  await gather(item({ queries: ["q"] }), crop, {}, null, deps(s, img));
  expect(s.queries.sort()).toEqual(["q", "가 코트", "나 코트", "다 코트"].sort());
});

test("가격 조건을 적용한다", async () => {
  const s = shop({ q: [product("1", { price: 30000 }), product("2", { price: 50000 }), product("3", { price: 80000 })] });
  const r = await gather(item({ queries: ["q"] }), crop, { maxPrice: 50000, minPrice: 40000 }, null, deps(s));
  expect(r.candidates.map((c) => c.key)).toEqual(["naver:2"]);
});

test("제외 대상은 뺀다", async () => {
  const s = shop({ q: [product("1", { title: "해외직구 코트" }), product("2")] });
  const r = await gather(item({ queries: ["q"] }), crop, {}, null, deps(s));
  expect(r.candidates.map((c) => c.key)).toEqual(["naver:2"]);
});

test("verifyMax로 줄이되 근거 있는 후보가 먼저", async () => {
  const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => product(`${prefix}${i}`));
  const s = shop({ "A 코트": many("b", 3), q1: many("x", 15), q2: many("y", 15) });
  const r = await gather(item({ brand: "A", category: "코트", queries: ["q1", "q2"] }), crop, {}, null, deps(s, null, 12));
  expect(r.candidates).toHaveLength(12);
  const keys = r.candidates.map((c) => c.key);
  expect(keys.slice(0, 3)).toEqual(["naver:b0", "naver:b1", "naver:b2"]);
  // 나머지는 검색어별로 한 개씩 돌아가며
  expect(keys.slice(3, 7)).toEqual(["naver:x0", "naver:y0", "naver:x1", "naver:y1"]);
});

test("근거 있는 후보는 verifyMax의 절반까지만 먼저 채운다", async () => {
  const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => product(`${prefix}${i}`));
  const s = shop({ "A 코트": many("b", 10), q1: many("x", 15) });
  const r = await gather(item({ brand: "A", category: "코트", queries: ["q1"] }), crop, {}, null, deps(s, null, 12));
  const keys = r.candidates.map((c) => c.key);
  expect(keys.filter((k) => k.startsWith("naver:b"))).toHaveLength(6);
  expect(keys.filter((k) => k.startsWith("naver:x"))).toHaveLength(6);
});

test("키워드 후보가 모자라면 남은 자리를 근거 있는 후보로 채운다", async () => {
  const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => product(`${prefix}${i}`));
  const s = shop({ "A 코트": many("b", 10), q1: many("x", 2) });
  const r = await gather(item({ brand: "A", category: "코트", queries: ["q1"] }), crop, {}, null, deps(s, null, 12));
  expect(r.candidates).toHaveLength(12);
});

test("검색어 하나가 실패해도 나머지로 계속한다", async () => {
  const s = shop({ "베이지 울 코트": new Error("네이버 쇼핑 검색 실패 (429)"), "울 하프코트": [product("1"), product("2")] });
  const r = await gather(item({ queries: ["베이지 울 코트", "울 하프코트"] }), crop, {}, null, deps(s));
  expect(r.candidates).toHaveLength(2);
  expect(r.warnings).toEqual([expect.stringMatching(/^naver:베이지 울 코트: .*429/)]);
});

test("전부 실패하면 빈 후보와 경고", async () => {
  const s = shop({ a: new Error("500"), b: new Error("timeout") });
  const r = await gather(item({ queries: ["a", "b"] }), crop, {}, null, deps(s));
  expect(r.candidates).toEqual([]);
  expect(r.warnings).toHaveLength(2);
});

test("이미지 검색이 실패해도 키워드 결과는 남고 비용은 0", async () => {
  const s = shop({ q: [product("1")] });
  const r = await gather(item({ queries: ["q"] }), crop, {}, null, deps(s, imageSearch(new Error("401"))));
  expect(r.candidates.map((c) => c.key)).toEqual(["naver:1"]);
  expect(r.warnings).toEqual([expect.stringMatching(/^lens: .*401/)]);
  expect(r.costKrw).toBe(0);
});

test("이미지 검색 수단이 없으면 호출하지 않고 costKrw는 0", async () => {
  const r = await gather(item({ queries: ["q"] }), crop, {}, null, deps(shop({ q: [product("1")] })));
  expect(r.costKrw).toBe(0);
  expect(r.imageMatches).toEqual([]);
});

test("queriesOverride가 있으면 target.queries 대신 쓴다", async () => {
  const s = shop({});
  await gather(item({ queries: ["원래 검색어"] }), crop, {}, ["검정 울 하프코트"], deps(s));
  expect(s.queries).toEqual(["검정 울 하프코트"]);
});

test("영역이 불확실한 품목은 이미지 검색에 보내지 않는다", async () => {
  const img = imageSearch([{ pageUrl: "https://p/1", pageTitle: "코트", imageUrl: null, price: null, source: null }]);
  const r = await gather(item({ queries: ["q"], boxUncertain: true }), crop, {}, null, deps(shop({ q: [product("1")] }), img));
  expect(img.calls).toBe(0);
  expect(r.costKrw).toBe(0);
  expect(r.candidates).toHaveLength(1);
  expect(r.warnings).toEqual([expect.stringMatching(/이미지 검색을 건너/)]);
});

test("색 조건이 있으면 검색어의 색을 바꾼다", async () => {
  const s = shop({});
  const target = item({ color: "베이지", brand: "A", productName: "하프코트", queries: ["베이지 울 하프코트", "울 하프코트"] });
  await gather(target, crop, { color: "검정" }, null, deps(s));
  expect(s.queries.sort()).toEqual(["A 하프코트", "A 하프코트 검정", "검정 울 하프코트"].sort());
});

test("색 조건이 있어도 queriesOverride가 있으면 그것을 쓴다", async () => {
  const s = shop({});
  await gather(item({ queries: ["베이지 코트"] }), crop, { color: "검정" }, ["블랙 울 코트"], deps(s));
  expect(s.queries).toEqual(["블랙 울 코트"]);
});
