import { createLensProvider, createVisionProvider, titleToQuery } from "../../src/search/imageSearch.js";

test("titleToQuery", () => {
  expect(titleToQuery("[무신사] 브랜드A 울 하프코트 베이지 - 사이즈 & 후기 | 무신사")).toBe("브랜드A 울 하프코트 베이지");
  expect(titleToQuery("브랜드A 하프코트 (베이지) : 29CM")).toBe("브랜드A 하프코트");
  expect(titleToQuery("가".repeat(60))).toHaveLength(40);
  expect(titleToQuery("  ")).toBe("");
});

test("vision 응답 변환", async () => {
  const f = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        responses: [
          {
            webDetection: {
              pagesWithMatchingImages: [
                { url: "https://www.29cm.co.kr/product/1", pageTitle: "<b>브랜드A</b> 하프코트", fullMatchingImages: [{ url: "https://i/1.jpg" }] },
                { url: "https://blog.example/post", pageTitle: "오늘의 코디", partialMatchingImages: [{ url: "https://i/2.jpg" }] },
                { pageTitle: "주소 없는 항목" },
              ],
            },
          },
        ],
      }),
    ),
  );
  const p = createVisionProvider("gkey", f);
  expect(p.name).toBe("vision");
  expect(p.costKrw).toBe(5);
  const out = await p.search(Buffer.from("img"));
  expect(out).toEqual([
    { pageUrl: "https://www.29cm.co.kr/product/1", pageTitle: "브랜드A 하프코트", imageUrl: "https://i/1.jpg", price: null, source: "www.29cm.co.kr" },
    { pageUrl: "https://blog.example/post", pageTitle: "오늘의 코디", imageUrl: "https://i/2.jpg", price: null, source: "blog.example" },
  ]);
  const [url, init] = f.mock.calls[0];
  expect(url).toBe("https://vision.googleapis.com/v1/images:annotate?key=gkey");
  const body = JSON.parse(init.body);
  expect(body.requests[0].image.content).toBe(Buffer.from("img").toString("base64"));
  expect(body.requests[0].features).toEqual([{ type: "WEB_DETECTION", maxResults: 10 }]);
});

test("vision: 결과가 없으면 빈 배열, 오류 상태면 예외", async () => {
  const empty = vi.fn().mockResolvedValue(new Response(JSON.stringify({ responses: [{}] })));
  expect(await createVisionProvider("k", empty).search(Buffer.from("x"))).toEqual([]);
  const bad = vi.fn().mockResolvedValue(new Response("denied", { status: 403 }));
  await expect(createVisionProvider("k", bad).search(Buffer.from("x"))).rejects.toThrow(/403/);
});

test("lens는 publish가 준 주소로 검색하고 원화 가격만 싣는다", async () => {
  const f = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        visual_matches: [
          { title: "브랜드A 하프코트", link: "https://www.29cm.co.kr/product/1", source: "29CM", thumbnail: "https://t/1.jpg", price: { value: "₩219,000", extracted_value: 219000, currency: "₩" } },
          { title: "Half coat", link: "https://us.example/p", source: "US Shop", thumbnail: "https://t/2.jpg", price: { value: "$150", extracted_value: 150, currency: "$" } },
          { title: "가격 없음", link: "https://kr.example/p", source: "KR", thumbnail: "https://t/3.jpg" },
          { title: "링크 없음" },
          { link: "https://no-title.example" },
        ],
      }),
    ),
  );
  const publish = vi.fn().mockResolvedValue("https://public.example/media/public-crops/a.jpg");
  const p = createLensProvider("skey", publish, 20, f);
  expect(p.name).toBe("lens");
  expect(p.costKrw).toBe(20);
  const out = await p.search(Buffer.from("crop"));
  expect(publish).toHaveBeenCalledWith(Buffer.from("crop"));
  expect(out).toEqual([
    { pageUrl: "https://www.29cm.co.kr/product/1", pageTitle: "브랜드A 하프코트", imageUrl: "https://t/1.jpg", price: 219000, source: "29CM" },
    { pageUrl: "https://us.example/p", pageTitle: "Half coat", imageUrl: "https://t/2.jpg", price: null, source: "US Shop" },
    { pageUrl: "https://kr.example/p", pageTitle: "가격 없음", imageUrl: "https://t/3.jpg", price: null, source: "KR" },
  ]);
  const u = new URL(f.mock.calls[0][0]);
  expect(u.origin + u.pathname).toBe("https://serpapi.com/search.json");
  expect(u.searchParams.get("engine")).toBe("google_lens");
  expect(u.searchParams.get("url")).toBe("https://public.example/media/public-crops/a.jpg");
  expect(u.searchParams.get("api_key")).toBe("skey");
  expect(u.searchParams.get("hl")).toBe("ko");
  expect(u.searchParams.get("country")).toBe("kr");
});

test("lens: 오류 상태면 예외", async () => {
  const bad = vi.fn().mockResolvedValue(new Response("no", { status: 401 }));
  await expect(createLensProvider("k", async () => "https://p/x.jpg", 20, bad).search(Buffer.from("x"))).rejects.toThrow(/401/);
});
