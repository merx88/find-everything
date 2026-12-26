import { loadConfig } from "../src/config.js";

test("기본값", () => {
  const c = loadConfig({});
  expect(c.model).toBeNull();
  expect(c.effort).toBeNull();
  expect(c.openRouterBase).toBe("https://openrouter.ai/api/v1");
  expect(c.dailyLimit).toBe(30);
  expect(c.verifyMax).toBe(22);
  expect(c.frameCount).toBe(6);
  expect(c.timeoutMs).toBe(60000);
  expect(c.serperApiKey).toBeNull();
  expect(c.serperBase).toBe("https://google.serper.dev");
  expect(c.serperKrwPerCredit).toBe(1.4);
  expect(c.dataDir).toBe("./data");
  expect(c.port).toBe(3000);
  expect(c.krwPerUsd).toBe(1400);
  expect(c.ffmpegPath).toBe("ffmpeg");
  expect(c.host).toBe("127.0.0.1");
  expect(c.publicPort).toBe(3001);
  expect(c.maxTokens).toBe(8000);
});

test("환경 변수로 덮어쓰기", () => {
  const c = loadConfig({
    FE_MODEL: "vendor/model-a",
    FE_MODEL_VERIFY: "vendor/model-b",
    FE_DAILY_LIMIT: "5",
    FE_EFFORT: "low",
  });
  expect(c.model).toBe("vendor/model-a");
  expect(c.modelVerify).toBe("vendor/model-b");
  expect(c.modelRecognize).toBeNull();
  expect(c.dailyLimit).toBe(5);
  expect(c.effort).toBe("low");
});

test("빈 문자열은 없는 값으로 본다", () => {
  const c = loadConfig({ FE_MODEL: "", FE_DAILY_LIMIT: "", OPENROUTER_API_KEY: "  " });
  expect(c.model).toBeNull();
  expect(c.dailyLimit).toBe(30);
  expect(c.openRouterApiKey).toBeNull();
});

test("잘못된 값은 오류", () => {
  expect(() => loadConfig({ FE_DAILY_LIMIT: "abc" })).toThrow(/FE_DAILY_LIMIT/);
  expect(() => loadConfig({ FE_EFFORT: "extreme" })).toThrow(/FE_EFFORT/);
  expect(() => loadConfig({ FE_VERIFY_MAX: "0" })).toThrow(/FE_VERIFY_MAX/);
});

test("Serper 설정 덮어쓰기", () => {
  const c = loadConfig({ SERPER_API_KEY: "k", SERPER_BASE: "http://localhost:9/", FE_SERPER_KRW_PER_CREDIT: "2" });
  expect(c.serperApiKey).toBe("k");
  expect(c.serperBase).toBe("http://localhost:9");
  expect(c.serperKrwPerCredit).toBe(2);
});

test("Cloudinary 설정: 세 값이 모두 있어야 켜진다", () => {
  expect(loadConfig({}).cloudinary).toBeNull();
  expect(loadConfig({ CLOUDINARY_CLOUD_NAME: "c", CLOUDINARY_API_KEY: "k" }).cloudinary).toBeNull();
  expect(loadConfig({ CLOUDINARY_CLOUD_NAME: "c", CLOUDINARY_API_KEY: "k", CLOUDINARY_API_SECRET: "s" }).cloudinary).toEqual({ cloudName: "c", apiKey: "k", apiSecret: "s" });
});
