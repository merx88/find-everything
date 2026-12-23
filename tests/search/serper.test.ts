import { loadConfig } from "../../src/config.js";
import { createSerperProvider, parseWon } from "../../src/search/serper.js";

const cfg = loadConfig({ SERPER_API_KEY: "k" });
const respond = (body: unknown, status = 200) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
const sent = (f: ReturnType<typeof vi.fn>) => ({ url: f.mock.calls[0][0] as string, init: f.mock.calls[0][1], body: JSON.parse(f.mock.calls[0][1].body) });

test("parseWon", () => {
  expect(parseWon("₩89,000")).toBe(89000);
  expect(parseWon("89,000원")).toBe(89000);
  expect(parseWon("₩1,234,500")).toBe(1234500);
  expect(parseWon("$68")).toBeNull();
  expect(parseWon("₩0")).toBeNull();
  expect(parseWon(undefined)).toBeNull();
  expect(parseWon(89000)).toBeNull();
  expect(parseWon("가격문의")).toBeNull();
});

test("렌즈: 요청과 응답 변환", async () => {
  const f = respond({
    organic: [
      { title: "마르디 맨투맨", source: "무신사", link: "https://www.musinsa.com/products/1", imageUrl: "https://img/1.jpg", thumbnailUrl: "https://thumb/1" },
      { title: "플라워마르디", source: "KREAM", link: "https://kream.co.kr/products/2", imageUrl: "https://img/2.jpg" },
      { title: "링크 없음", source: "A", imageUrl: "https://img/3.jpg", thumbnailUrl: "https://thumb/3" },
      { title: "사진 없음", source: "B", link: "https://b.example/4" },
      { source: "C", link: "https://c.example/5", thumbnailUrl: "https://thumb/5" },
    ],
    credits: 3,
  });
  const r = await createSerperProvider(cfg, f).lens("https://p/a.jpg");
  expect(r.credits).toBe(3);
  expect(r.hits).toEqual([
    { title: "마르디 맨투맨", seller: "무신사", link: "https://www.musinsa.com/products/1", imageUrl: "https://img/1.jpg", thumbnailUrl: "https://thumb/1" },
    { title: "플라워마르디", seller: "KREAM", link: "https://kream.co.kr/products/2", imageUrl: "https://img/2.jpg", thumbnailUrl: "https://img/2.jpg" },
  ]);
  const { url, init, body } = sent(f);
  expect(url).toBe("https://google.serper.dev/lens");
  expect(init.method).toBe("POST");
  expect(init.headers["X-API-KEY"]).toBe("k");
  expect(body).toEqual({ url: "https://p/a.jpg", gl: "kr", hl: "ko" });
});

test("렌즈: 판매처 이름이 없으면 링크의 호스트를 쓴다", async () => {
  const f = respond({ organic: [{ title: "코트", link: "https://www.shop.example/p/1", thumbnailUrl: "https://thumb/1" }] });
  expect((await createSerperProvider(cfg, f).lens("https://p/a.jpg")).hits[0].seller).toBe("www.shop.example");
});

test("쇼핑: 원화 가격이 있는 것만", async () => {
  const f = respond({
    shopping: [
      { title: "A", source: "에이블리", price: "₩39,000", imageUrl: "https://t/1", link: "https://www.google.com/search?ibp=oshop&q=a" },
      { title: "B", source: "Amazon", price: "$68", imageUrl: "https://t/2" },
      { title: "C", source: "무신사", imageUrl: "https://t/3" },
      { title: "D", source: "지그재그", price: "₩45,000", imageUrl: "https://t/4" },
      { title: "E", source: "쿠팡", price: "₩10,000" },
    ],
    credits: 2,
  });
  const r = await createSerperProvider(cfg, f).shopping("오트밀 맨투맨");
  expect(r.hits).toEqual([
    { title: "A", seller: "에이블리", price: 39000, imageUrl: "https://t/1", googleLink: "https://www.google.com/search?ibp=oshop&q=a" },
    { title: "D", seller: "지그재그", price: 45000, imageUrl: "https://t/4", googleLink: null },
  ]);
  expect(r.credits).toBe(2);
  expect(sent(f).url).toBe("https://google.serper.dev/shopping");
  expect(sent(f).body).toEqual({ q: "오트밀 맨투맨", num: 20, gl: "kr", hl: "ko" });
});

test("웹 검색 변환", async () => {
  const f = respond({ organic: [{ title: "T1", link: "https://www.musinsa.com/products/1", snippet: "s" }, { title: "no link" }], credits: 1 });
  const r = await createSerperProvider(cfg, f).web("마르디 맨투맨 무신사");
  expect(r).toEqual({ hits: [{ title: "T1", link: "https://www.musinsa.com/products/1" }], credits: 1 });
  expect(sent(f).url).toBe("https://google.serper.dev/search");
  expect(sent(f).body).toEqual({ q: "마르디 맨투맨 무신사", num: 10, gl: "kr", hl: "ko" });
});

test("응답에 credits가 없으면 기본값(렌즈 3, 쇼핑 2, 웹 1), 있으면 그 값", async () => {
  expect((await createSerperProvider(cfg, respond({})).lens("https://p/a.jpg")).credits).toBe(3);
  expect((await createSerperProvider(cfg, respond({})).shopping("q")).credits).toBe(2);
  expect((await createSerperProvider(cfg, respond({})).web("q")).credits).toBe(1);
  expect((await createSerperProvider(cfg, respond({ credits: 5 })).web("q")).credits).toBe(5);
});

test("결과 필드가 없으면 빈 배열", async () => {
  expect((await createSerperProvider(cfg, respond({})).shopping("q")).hits).toEqual([]);
});

test("200이 아니면 상태 코드를 담은 오류", async () => {
  await expect(createSerperProvider(cfg, respond({ message: "rate" }, 429)).shopping("q")).rejects.toThrow(/429/);
});

test("키가 없으면 오류", async () => {
  const f = respond({});
  await expect(createSerperProvider(loadConfig({}), f).web("q")).rejects.toThrow(/SERPER_API_KEY/);
  expect(f).not.toHaveBeenCalled();
});

test("SERPER_BASE를 따른다", async () => {
  const f = respond({});
  await createSerperProvider(loadConfig({ SERPER_API_KEY: "k", SERPER_BASE: "http://localhost:9" }), f).web("q");
  expect(sent(f).url).toBe("http://localhost:9/search");
});

test("parseWon은 정확한 원화 표기만 읽는다", () => {
  expect(parseWon("₩ 89,000")).toBe(89000);
  expect(parseWon("89000원")).toBe(89000);
  expect(parseWon("₩89,000.00")).toBeNull();
  expect(parseWon("12만원")).toBeNull();
  expect(parseWon("₩89,000 ~ ₩120,000")).toBeNull();
  expect(parseWon("₩89,00")).toBeNull();
  expect(parseWon("약 89,000원")).toBeNull();
});
