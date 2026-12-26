import { findDirectLinks, shoppingSearchLink } from "../../src/search/links.js";
import type { SearchProvider, WebHit } from "../../src/types.js";

function provider(table: Record<string, WebHit[] | Error>) {
  const queries: string[] = [];
  const search: SearchProvider = {
    name: "fake",
    lens: async () => ({ hits: [], credits: 3 }),
    shopping: async () => ({ hits: [], credits: 2 }),
    async web(q) {
      queries.push(q);
      const hit = table[q];
      if (hit instanceof Error) throw hit;
      return { hits: hit ?? [], credits: 1 };
    },
  };
  return { search, queries };
}
const hit = (link: string): WebHit => ({ title: "t", link });

test("판매처 사이트의 첫 링크를 고른다", async () => {
  const { search, queries } = provider({
    "플라워 맨투맨 무신사": [hit("https://www.coupang.com/vp/products/1"), hit("https://www.musinsa.com/products/7"), hit("https://www.musinsa.com/products/8")],
  });
  const r = await findDirectLinks([{ title: "플라워 맨투맨", seller: "무신사" }], search);
  expect(r).toEqual({ links: ["https://www.musinsa.com/products/7"], warnings: [], credits: 1 });
  expect(queries).toEqual(["플라워 맨투맨 무신사"]);
});

test("판매처 사이트가 없으면 null (다른 사이트 링크를 쓰지 않는다)", async () => {
  const { search } = provider({ "맨투맨 무신사": [hit("https://www.coupang.com/vp/products/1"), hit("https://blog.naver.com/x")] });
  expect((await findDirectLinks([{ title: "맨투맨", seller: "무신사" }], search)).links).toEqual([null]);
});

test("http 주소가 아니거나 읽을 수 없는 링크는 건너뛴다", async () => {
  const { search } = provider({ "맨투맨 무신사": [hit("javascript:alert(1)//musinsa"), hit("not a url musinsa"), hit("https://www.musinsa.com/products/9")] });
  expect((await findDirectLinks([{ title: "맨투맨", seller: "무신사" }], search)).links).toEqual(["https://www.musinsa.com/products/9"]);
});

test("검색이 실패하면 null과 경고, 다른 need는 계속", async () => {
  const { search } = provider({ "A 무신사": new Error("Serper search 실패 (429)"), "B 에이블리": [hit("https://m.a-bly.com/goods/3")] });
  const r = await findDirectLinks([{ title: "A", seller: "무신사" }, { title: "B", seller: "에이블리" }], search);
  expect(r.links).toEqual([null, "https://m.a-bly.com/goods/3"]);
  expect(r.warnings).toEqual([expect.stringMatching(/web.*429/)]);
  expect(r.credits).toBe(1);
});

test("need마다 한 번씩 부르고 credits를 더한다", async () => {
  const { search, queries } = provider({});
  const r = await findDirectLinks([{ title: "A", seller: "a" }, { title: "B", seller: "b" }, { title: "C", seller: "c" }], search);
  expect(queries).toHaveLength(3);
  expect(r.credits).toBe(3);
  expect(r.links).toEqual([null, null, null]);
});

test("빈 목록이면 부르지 않는다", async () => {
  const { search, queries } = provider({});
  expect(await findDirectLinks([], search)).toEqual({ links: [], warnings: [], credits: 0 });
  expect(queries).toEqual([]);
});

test("구글 쇼핑에서 그 상품을 찾는 링크", () => {
  expect(shoppingSearchLink("엔젤 카모 후드 집업 핑크-XL", "벤힛")).toBe(`https://www.google.com/search?udm=28&gl=kr&hl=ko&q=${encodeURIComponent("엔젤 카모 후드 집업 핑크-XL 벤힛")}`);
});

test("판매처 사이트라도 첫 화면, 목록, 후기, 검색 페이지는 상품 링크로 쓰지 않는다", async () => {
  const { search } = provider({
    "랩 카모 후드 집업 onic": [
      hit("https://www.onic.kr/"), hit("https://www.onic.kr/product/list.html?cate_no=44&page=3"), hit("https://www.onic.kr/category/outer/24/"),
      hit("https://www.onic.kr/search?q=camo"), hit("https://www.onic.kr/product/wrap-camo-hood/123/"),
    ],
    "엔젤 카모 후드 집업 무신사": [hit("https://www.musinsa.com/review/78607964"), hit("https://www.musinsa.com/review/goods/5332361"), hit("https://www.musinsa.com/category/002022?brand=a")],
  });
  const r = await findDirectLinks([{ title: "랩 카모 후드 집업", seller: "onic" }, { title: "엔젤 카모 후드 집업", seller: "무신사" }], search);
  expect(r.links).toEqual(["https://www.onic.kr/product/wrap-camo-hood/123/", null]);
});
