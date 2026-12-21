import { loadConfig } from "../../src/config.js";
import { createNaverProvider } from "../../src/search/naver.js";

const cfg = loadConfig({ NAVER_CLIENT_ID: "id", NAVER_CLIENT_SECRET: "secret" });
const naverItem = (over: Record<string, string> = {}) => ({
  title: "<b>울</b> 코트 &amp; 머플러",
  link: "https://search.shopping.naver.com/catalog/1",
  image: "https://shopping-phinf.pstatic.net/1.jpg",
  lprice: "89000",
  hprice: "",
  mallName: "무신사",
  productId: "1",
  productType: "2",
  brand: "A",
  maker: "",
  ...over,
});
const respond = (items: unknown[], status = 200) => vi.fn().mockResolvedValue(new Response(JSON.stringify({ items }), { status }));

test("응답을 Product로 바꾸고 걸러 낸다", async () => {
  const f = respond([
    naverItem(),
    naverItem({ productId: "2", productType: "5" }),
    naverItem({ productId: "3", title: "해외직구 코트" }),
    naverItem({ productId: "4", lprice: "0" }),
    naverItem({ productId: "5", mallName: "번개장터" }),
  ]);
  const out = await createNaverProvider(cfg, f).search("울 코트", 20);
  expect(out).toEqual([
    {
      key: "naver:1",
      title: "울 코트 & 머플러",
      brand: "A",
      mall: "무신사",
      price: 89000,
      link: "https://search.shopping.naver.com/catalog/1",
      imageUrl: "https://shopping-phinf.pstatic.net/1.jpg",
      provider: "naver",
    },
  ]);
});

test("요청 주소와 헤더", async () => {
  const f = respond([]);
  await createNaverProvider(cfg, f).search("베이지 울 코트", 20);
  const [url, init] = f.mock.calls[0];
  const u = new URL(url);
  expect(u.origin + u.pathname).toBe("https://openapi.naver.com/v1/search/shop.json");
  expect(u.searchParams.get("query")).toBe("베이지 울 코트");
  expect(u.searchParams.get("display")).toBe("20");
  expect(u.searchParams.get("sort")).toBe("sim");
  expect(init.headers["X-Naver-Client-Id"]).toBe("id");
  expect(init.headers["X-Naver-Client-Secret"]).toBe("secret");
});

test("빈 brand는 null, 링크나 사진이 없는 항목은 버린다", async () => {
  const f = respond([naverItem({ brand: "" }), naverItem({ productId: "2", image: "" }), naverItem({ productId: "3", link: "" })]);
  const out = await createNaverProvider(cfg, f).search("x", 20);
  expect(out).toHaveLength(1);
  expect(out[0].brand).toBeNull();
});

test("items가 없는 응답은 빈 배열", async () => {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ total: 0 })));
  expect(await createNaverProvider(cfg, f).search("x", 20)).toEqual([]);
});

test("200이 아니면 상태 코드를 담은 오류", async () => {
  const p = createNaverProvider(cfg, respond([], 429));
  await expect(p.search("x", 20)).rejects.toThrow(/429/);
});

test("키가 없으면 오류", async () => {
  const p = createNaverProvider(loadConfig({}), respond([]));
  await expect(p.search("x", 20)).rejects.toThrow(/NAVER_CLIENT_ID/);
});
