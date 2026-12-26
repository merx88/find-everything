import { collect, type CollectDeps } from "../../src/search/collect.js";
import type { LensHit, SearchProvider, ShoppingHit } from "../../src/types.js";
import { item } from "../helpers/fixtures.js";

const lensHit = (n: number, over: Partial<LensHit> = {}): LensHit => ({
  title: `렌즈 ${n}`, seller: `몰${n}`, link: `https://mall${n}.example/p/${n}`, imageUrl: `https://img/${n}.jpg`, thumbnailUrl: `https://thumb/${n}`, ...over,
});
const shopHit = (n: string, over: Partial<ShoppingHit> = {}): ShoppingHit => ({
  title: `쇼핑 ${n}`, seller: `샵${n}`, price: 50000, imageUrl: `https://t/${n}`, googleLink: `https://www.google.com/search?prd=${n}`, ...over,
});

interface World {
  lens?: LensHit[] | Error;
  shopping?: Record<string, ShoppingHit[] | Error>;
}
function provider(world: World) {
  const calls = { lens: [] as string[], shopping: [] as string[], web: [] as string[] };
  const search: SearchProvider = {
    name: "fake",
    async lens(url) {
      calls.lens.push(url);
      if (world.lens instanceof Error) throw world.lens;
      return { hits: world.lens ?? [], credits: 3 };
    },
    async shopping(q) {
      calls.shopping.push(q);
      const hit = world.shopping?.[q];
      if (hit instanceof Error) throw hit;
      return { hits: hit ?? [], credits: 2 };
    },
    async web(q) {
      calls.web.push(q);
      return { hits: [], credits: 1 };
    },
  };
  return { search, calls };
}
const deps = (search: SearchProvider, verifyMax = 18): CollectDeps => ({ search, verifyMax });
const many = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const coat = item({ brand: "브랜드A", productName: "하프코트", queries: ["베이지 울 하프코트"] });

test("세 갈래가 출처와 함께 모인다", async () => {
  const { search, calls } = provider({
    lens: [lensHit(1, { seller: "무신사", link: "https://www.musinsa.com/products/1" }), lensHit(2)],
    shopping: { "브랜드A 하프코트": [shopHit("e1", { price: 219000 })], "베이지 울 하프코트": [shopHit("s1"), shopHit("s2"), shopHit("s3")] },
  });
  const r = await collect(coat, "https://pub/crop.jpg", {}, null, [], deps(search));
  expect(r.listings.map((l) => l.origin)).toEqual(["lens", "lens", "shopping_exact", "shopping_similar", "shopping_similar", "shopping_similar"]);
  expect(r.listings[0]).toEqual({
    key: "lens:https://www.musinsa.com/products/1", origin: "lens", title: "렌즈 1", seller: "무신사",
    link: "https://www.musinsa.com/products/1", googleLink: null, price: null, imageUrl: "https://thumb/1",
  });
  expect(r.listings[2]).toMatchObject({ origin: "shopping_exact", link: null, price: 219000, googleLink: "https://www.google.com/search?prd=e1", imageUrl: "https://t/e1" });
  expect(r.exactSearched).toBe(true);
  expect(r.credits).toBe(3 + 2 + 2);
  expect(r.warnings).toEqual([]);
  expect(calls.lens).toEqual(["https://pub/crop.jpg"]);
});

test("cropUrl이 없으면 렌즈를 부르지 않는다", async () => {
  const { search, calls } = provider({ lens: [lensHit(1)], shopping: { "베이지 울 하프코트": [shopHit("s1")] } });
  const r = await collect(item({ queries: ["베이지 울 하프코트"] }), null, {}, null, [], deps(search));
  expect(calls.lens).toEqual([]);
  expect(r.listings.map((l) => l.origin)).toEqual(["shopping_similar"]);
  expect(r.exactSearched).toBe(false);
});

test("같은 상품 검색어: exactQuery → 브랜드+상품명 → 브랜드+종류 → 없으면 건너뜀", async () => {
  const run = async (over: Parameters<typeof item>[0]) => {
    const { search, calls } = provider({});
    const r = await collect(item({ queries: ["q"], ...over }), null, {}, null, [], deps(search));
    return { exact: calls.shopping.filter((q) => q !== "q"), searched: r.exactSearched };
  };
  expect(await run({ brand: "마르디 메크르디", productName: "플라워마르디", exactQuery: "Mardi Mercredi Flowermardi sweatshirt" })).toEqual({ exact: ["Mardi Mercredi Flowermardi sweatshirt"], searched: true });
  expect(await run({ brand: "브랜드A", productName: "하프코트" })).toEqual({ exact: ["브랜드A 하프코트"], searched: true });
  expect(await run({ brand: "브랜드A", productName: null, category: "코트" })).toEqual({ exact: ["브랜드A 코트"], searched: true });
  expect(await run({ brand: null })).toEqual({ exact: [], searched: false });
});

test("중고는 어느 갈래에서든 빠진다", async () => {
  const { search } = provider({
    lens: [lensHit(1, { seller: "번개장터" }), lensHit(2, { title: "USED] 코트" }), lensHit(3)],
    shopping: { "브랜드A 하프코트": [shopHit("e1", { seller: "후루츠패밀리" })], "베이지 울 하프코트": [shopHit("s1", { title: "중고 코트" }), shopHit("s2")] },
  });
  const r = await collect(coat, "https://pub/c.jpg", {}, null, [], deps(search));
  expect(r.listings.map((l) => l.title)).toEqual(["렌즈 3", "쇼핑 s2"]);
});

test("비슷한 상품에서는 해외 직구와 가격 조건 밖이 빠진다", async () => {
  const { search } = provider({
    shopping: {
      q: [shopHit("a", { title: "해외직구 코트" }), shopHit("b", { price: 30000 }), shopHit("c", { price: 60000 }), shopHit("d", { price: 90000 })],
    },
  });
  const r = await collect(item({ queries: ["q"] }), null, { minPrice: 40000, maxPrice: 70000 }, null, [], deps(search));
  expect(r.listings.map((l) => l.title)).toEqual(["쇼핑 c"]);
});

test("같은 상품 갈래에는 가격 조건을 걸지 않는다", async () => {
  const { search } = provider({ shopping: { "브랜드A 하프코트": [shopHit("e1", { price: 219000 })] } });
  const r = await collect(coat, null, { maxPrice: 50000 }, null, [], deps(search));
  expect(r.listings.map((l) => l.origin)).toEqual(["shopping_exact"]);
});

test("갈래별 상한: 렌즈 8, 같은 상품 4, 전체 verifyMax", async () => {
  const { search } = provider({
    lens: many(20, (i) => lensHit(i)),
    shopping: { "브랜드A 하프코트": many(10, (i) => shopHit(`e${i}`)), "베이지 울 하프코트": many(30, (i) => shopHit(`s${i}`)) },
  });
  const r = await collect(coat, "https://pub/c.jpg", {}, null, [], deps(search, 18));
  const count = (o: string) => r.listings.filter((l) => l.origin === o).length;
  expect([count("lens"), count("shopping_exact"), count("shopping_similar")]).toEqual([8, 4, 6]);
});

test("렌즈와 같은 상품 후보가 적으면 남는 자리를 비슷한 상품이 채운다", async () => {
  const { search } = provider({ shopping: { q: many(30, (i) => shopHit(`s${i}`)) } });
  const r = await collect(item({ queries: ["q"] }), null, {}, null, [], deps(search, 18));
  expect(r.listings).toHaveLength(18);
});

test("검색어는 2개까지만 쓰고 한 개씩 돌아가며 채운다", async () => {
  const { search, calls } = provider({ shopping: { q1: [shopHit("a1"), shopHit("a2")], q2: [shopHit("b1"), shopHit("b2")], q3: [shopHit("c1")] } });
  const r = await collect(item({ queries: ["q1", "q2", "q3"] }), null, {}, null, [], deps(search));
  expect(calls.shopping).toEqual(["q1", "q2"]);
  expect(r.listings.map((l) => l.title)).toEqual(["쇼핑 a1", "쇼핑 b1", "쇼핑 a2", "쇼핑 b2"]);
});

test("같은 결과가 두 검색어에서 나오면 한 번만", async () => {
  const same = shopHit("x");
  const { search } = provider({ shopping: { q1: [same], q2: [same, shopHit("y")] } });
  const r = await collect(item({ queries: ["q1", "q2"] }), null, {}, null, [], deps(search));
  expect(r.listings.map((l) => l.title)).toEqual(["쇼핑 x", "쇼핑 y"]);
});

test("색 조건이 있으면 검색어의 색을 바꾸고 같은 상품 검색어에 색을 붙인다", async () => {
  const { search, calls } = provider({});
  await collect(item({ color: "베이지", brand: "브랜드A", productName: "하프코트", queries: ["베이지 울 하프코트"] }), null, { color: "검정" }, null, [], deps(search));
  expect(calls.shopping.sort()).toEqual(["검정 울 하프코트", "브랜드A 하프코트 검정"].sort());
});

test("queriesOverride가 있으면 그것을 쓴다", async () => {
  const { search, calls } = provider({});
  await collect(item({ queries: ["원래"] }), null, {}, ["블랙 울 코트"], [], deps(search));
  expect(calls.shopping).toEqual(["블랙 울 코트"]);
});

test("한 갈래가 실패해도 나머지로 계속한다", async () => {
  const { search } = provider({ lens: new Error("Serper lens 실패 (429)"), shopping: { "브랜드A 하프코트": [shopHit("e1")], "베이지 울 하프코트": new Error("Serper shopping 실패 (500)") } });
  const r = await collect(coat, "https://pub/c.jpg", {}, null, [], deps(search));
  expect(r.listings.map((l) => l.origin)).toEqual(["shopping_exact"]);
  expect(r.warnings).toHaveLength(2);
  expect(r.warnings.join("\n")).toMatch(/lens.*429/);
  expect(r.warnings.join("\n")).toMatch(/shopping:베이지 울 하프코트.*500/);
  expect(r.credits).toBe(2);
  expect(r.exactSearched).toBe(true);
});

test("전부 실패하면 빈 목록과 경고, 같은 상품 검색은 안 한 것으로 본다", async () => {
  const { search } = provider({ lens: new Error("x"), shopping: { "브랜드A 하프코트": new Error("y"), "베이지 울 하프코트": new Error("z") } });
  const r = await collect(coat, "https://pub/c.jpg", {}, null, [], deps(search));
  expect(r.listings).toEqual([]);
  expect(r.warnings).toHaveLength(3);
  expect(r.credits).toBe(0);
  expect(r.exactSearched).toBe(false);
});

test("브랜드 단서가 없으면 exactQuery가 있어도 같은 상품 검색을 하지 않는다", async () => {
  const { search, calls } = provider({ shopping: { "Some Brand Coat": [shopHit("e1")] } });
  const r = await collect(item({ brand: null, exactQuery: "Some Brand Coat", queries: ["q"] }), null, {}, null, [], deps(search));
  expect(calls.shopping).toEqual(["q"]);
  expect(r.exactSearched).toBe(false);
  expect(r.listings.every((l) => l.origin !== "shopping_exact")).toBe(true);
});

test("판정에 보내지 않은 같은 상품 검색 결과는 가격 정보로 돌려준다", async () => {
  const { search } = provider({ shopping: { "브랜드A 하프코트": many(10, (i) => shopHit(`e${i}`, { price: 80000 + i })), "베이지 울 하프코트": [] } });
  const r = await collect(coat, null, {}, null, [], deps(search));
  expect(r.listings.filter((l) => l.origin === "shopping_exact")).toHaveLength(4);
  expect(r.priceHits.map((h) => h.title)).toEqual(["쇼핑 e4", "쇼핑 e5", "쇼핑 e6", "쇼핑 e7", "쇼핑 e8", "쇼핑 e9"]);
});

test("사진 전체로 찾은 결과도 후보가 된다 (최대 4개, 잘라 낸 사진 결과는 6개로 줄인다)", async () => {
  const { search } = provider({ lens: many(20, (i) => lensHit(i)) });
  const scene = many(10, (i) => lensHit(100 + i, { seller: `출처${i}` }));
  const r = await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, scene, deps(search));
  const count = (o: string) => r.listings.filter((l) => l.origin === o).length;
  expect([count("lens_scene"), count("lens")]).toEqual([4, 6]);
  expect(r.listings[0]).toMatchObject({ origin: "lens_scene", seller: "출처0", link: "https://mall100.example/p/100", price: null });
});

test("사진 전체 결과와 잘라 낸 사진 결과가 같은 페이지면 한 번만, 중고는 뺀다", async () => {
  const shared = lensHit(1);
  const { search } = provider({ lens: [shared, lensHit(2)] });
  const r = await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, [shared, lensHit(3, { seller: "번개장터" })], deps(search));
  expect(r.listings.map((l) => [l.origin, l.title])).toEqual([["lens_scene", "렌즈 1"], ["lens", "렌즈 2"]]);
});

test("잘라 낸 사진 주소가 없어도 사진 전체 결과는 쓴다", async () => {
  const { search, calls } = provider({});
  const r = await collect(item({ queries: [] }), null, {}, null, [lensHit(7)], deps(search));
  expect(calls.lens).toEqual([]);
  expect(r.listings.map((l) => l.origin)).toEqual(["lens_scene"]);
});

test("SNS 글은 렌즈 후보 자리를 차지하지 않아, 뒤쪽에 있는 판매 페이지까지 후보가 된다", async () => {
  const social = (n: number, host: string) => lensHit(n, { seller: host, link: `https://${host}/post/${n}` });
  const { search } = provider({
    lens: [social(1, "x.com"), social(2, "www.instagram.com"), social(3, "x.com"), social(4, "www.threads.com"), ...many(8, (i) => lensHit(10 + i))],
  });
  const scene = [social(5, "x.com"), social(6, "www.instagram.com"), social(7, "www.youtube.com"), social(8, "x.com"), lensHit(30), lensHit(31)];
  const r = await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, scene, deps(search));
  expect(r.listings.map((l) => [l.origin, l.title])).toEqual([
    ["lens_scene", "렌즈 30"], ["lens_scene", "렌즈 31"],
    ...many(8, (i) => ["lens", `렌즈 ${10 + i}`]),
  ]);
});

test("같은 사이트의 렌즈 결과는 2개까지만 후보로 쓴다", async () => {
  const same = (n: number) => lensHit(n, { seller: "Farfetch", link: `https://www.farfetch.com/shopping/item-${n}` });
  const { search } = provider({ lens: [same(1), same(2), same(3), same(4), lensHit(5), lensHit(6)] });
  const r = await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, [same(7)], deps(search));
  expect(r.listings.map((l) => l.title)).toEqual(["렌즈 7", "렌즈 1", "렌즈 5", "렌즈 6"]);
});

test("같은 상품 검색에 쓴 검색어를 돌려준다", async () => {
  const { search } = provider({});
  expect((await collect(coat, null, {}, null, [], deps(search))).exactQuery).toBe("브랜드A 하프코트");
  expect((await collect(item({ queries: ["q"] }), null, {}, null, [], deps(search))).exactQuery).toBeNull();
});

test("렌즈를 불렀는데 결과가 0개였는지 알려 준다", async () => {
  const { search } = provider({ lens: [] });
  expect((await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, [], deps(search))).lensEmpty).toBe(true);
  expect((await collect(item({ queries: [] }), null, {}, null, [], deps(search))).lensEmpty).toBe(false);
  const some = provider({ lens: [lensHit(1)] });
  expect((await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, [], deps(some.search))).lensEmpty).toBe(false);
  const failed = provider({ lens: new Error("429") });
  expect((await collect(item({ queries: [] }), "https://pub/c.jpg", {}, null, [], deps(failed.search))).lensEmpty).toBe(false);
});
