import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import type { Engine } from "../src/engine.js";
import { buildEngine, createApp, createPublicApp } from "../src/server.js";
import { openStore, type Store } from "../src/store/db.js";
import type { EngineResult, Trace } from "../src/types.js";
import { jpeg } from "./helpers/fixtures.js";

const trace: Trace = {
  requestId: "r1", steps: [], warnings: [], recognition: null, cropPath: null, sourceClues: [], candidateCount: 0, judged: [],
  answer: null, costKrw: 0, error: null, models: {},
};
const result: EngineResult = { messages: [{ type: "text", text: "찾는 중이에요 👀" }], trace };

let dir: string;
let store: Store;
let handle: ReturnType<typeof vi.fn>;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fe-server-"));
  store = openStore(dir);
  handle = vi.fn().mockResolvedValue(result);
  const engine: Engine = { handle: handle as unknown as Engine["handle"] };
  app = createApp(engine, store, loadConfig({ FE_DATA_DIR: dir, FE_MODEL: "vendor/default", OPENROUTER_API_KEY: "k" }));
});
afterEach(() => store.close());

const bytes = (b: Buffer) => new Uint8Array(b);
const form = (fields: Record<string, string | File>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

test("파일이 있으면 media 요청", async () => {
  const png = await jpeg();
  const res = await app.request("/api/request", { method: "POST", body: form({ kind: "post", caption: "c", text: "이 코트", file: new File([bytes(png)], "a.jpg", { type: "image/jpeg" }) }) });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(JSON.parse(JSON.stringify(result)));
  const [req, opts] = handle.mock.calls[0];
  expect(req).toMatchObject({ type: "media", userId: "tester", kind: "post", caption: "c", text: "이 코트", media: { kind: "image" } });
  expect(Buffer.isBuffer(req.media.data)).toBe(true);
  expect(req.media.data.equals(png)).toBe(true);
  expect(opts?.llm).toBeUndefined();
});

test("kind가 없거나 이상하면 screenshot으로 본다", async () => {
  await app.request("/api/request", { method: "POST", body: form({ kind: "weird", file: new File([bytes(await jpeg())], "a.jpg", { type: "image/jpeg" }) }) });
  expect(handle.mock.calls[0][0].kind).toBe("screenshot");
});

test("영상 파일은 디스크에 저장해 path로 넘긴다", async () => {
  const res = await app.request("/api/request", { method: "POST", body: form({ kind: "reel", userId: "u9", file: new File([bytes(Buffer.from("fake video"))], "../evil name.mp4", { type: "video/mp4" }) }) });
  expect(res.status).toBe(200);
  const req = handle.mock.calls[0][0];
  expect(req).toMatchObject({ type: "media", userId: "u9", kind: "reel", media: { kind: "video" } });
  expect(req.media.path.startsWith(join(dir, "uploads"))).toBe(true);
  expect(req.media.path).not.toContain("..");
  expect(existsSync(req.media.path)).toBe(true);
});

test("파일 없이 글만 있으면 text 요청", async () => {
  await app.request("/api/request", { method: "POST", body: form({ text: "더 싼 거" }) });
  expect(handle.mock.calls[0][0]).toEqual({ type: "text", userId: "tester", text: "더 싼 거" });
});

test("파일도 글도 없으면 400", async () => {
  const res = await app.request("/api/request", { method: "POST", body: form({ caption: "c" }) });
  expect(res.status).toBe(400);
  expect(handle).not.toHaveBeenCalled();
});

test("model을 주면 그 모델의 llm이 opts.llm으로 넘어간다", async () => {
  await app.request("/api/request", { method: "POST", body: form({ text: "더 싼 거", model: "vendor/other" }) });
  const opts = handle.mock.calls[0][1];
  expect(typeof opts.llm.call).toBe("function");
});

test("버튼", async () => {
  const res = await app.request("/api/button", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "u", payload: "item:item2" }) });
  expect(res.status).toBe(200);
  expect(handle.mock.calls[0][0]).toEqual({ type: "button", userId: "u", payload: "item:item2" });
});

test("버튼: payload가 없으면 400", async () => {
  const res = await app.request("/api/button", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "u" }) });
  expect(res.status).toBe(400);
});

test("너무 큰 업로드는 413", async () => {
  const res = await app.request("/api/request", { method: "POST", headers: { "Content-Length": String(101 * 1024 * 1024) }, body: form({ text: "x" }) });
  expect(res.status).toBe(413);
  expect(handle).not.toHaveBeenCalled();
});

test("/media는 저장된 장면과 공개용 이미지를 준다", async () => {
  mkdirSync(join(dir, "media", "r1"), { recursive: true });
  writeFileSync(join(dir, "media", "r1", "frame-0.jpg"), "frame");
  mkdirSync(join(dir, "public-crops"), { recursive: true });
  writeFileSync(join(dir, "public-crops", "a.jpg"), "crop");
  const frame = await app.request("/media/r1/frame-0.jpg");
  expect(frame.status).toBe(200);
  expect(frame.headers.get("content-type")).toBe("image/jpeg");
  expect(await frame.text()).toBe("frame");
  expect(await (await app.request("/media/public-crops/a.jpg")).text()).toBe("crop");
  expect((await app.request("/media/r1/missing.jpg")).status).toBe(404);
});

test("/media는 경로 탈출을 막는다", async () => {
  expect((await app.request("/media/..%2Ffe.db")).status).toBe(400);
  expect((await app.request("/media/r1/..%2F..%2Ffe.db")).status).toBe(400);
  expect((await app.request("/media/public-crops/..%2F..%2Ffe.db")).status).toBe(400);
});

test("/api/records", async () => {
  store.addRecord({ id: "a", userId: "u1", createdAt: 1, kind: "reel", text: null, targetCategory: "코트", targetScope: "in", sameFound: false, trace });
  const res = await app.request("/api/records?limit=5");
  expect(res.status).toBe(200);
  expect((await res.json()).map((r: { id: string }) => r.id)).toEqual(["a"]);
});

test("/ 는 테스트 화면을 준다", async () => {
  const res = await app.request("/");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/html");
  expect(await res.text()).toContain("</html>");
});

test("엔진이 예외를 내면 500과 메시지", async () => {
  handle.mockRejectedValueOnce(new Error("boom"));
  const res = await app.request("/api/request", { method: "POST", body: form({ text: "x" }) });
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "boom" });
});

test("buildEngine: 키가 없어도 조립은 되고 글만 보내면 사용법 안내가 온다", async () => {
  const built = buildEngine(loadConfig({ FE_DATA_DIR: join(dir, "built") }));
  const r = await built.engine.handle({ type: "text", userId: "u1", text: "안녕" });
  expect(r.messages).toHaveLength(1);
  built.store.close();
});

describe("평가 API", () => {
  let evalDir: string;
  let evalApp: ReturnType<typeof createApp>;
  const sameAnswer = {
    kind: "found", identified: { brand: "B", productName: "P" }, sellersSameColor: true, sellersHiddenByPrice: false, similar: [], similarAllCheaper: false,
    sellers: [{ name: "무신사", link: "https://m/1", direct: true, price: null, imageUrl: "https://t/1", kind: "store", overseas: false }],
  };
  const runResult = (sampleId: string, header: "same" | null) => ({
    sampleId,
    meta: { kind: "post", hasBrandClue: true },
    result: { messages: [], trace: { ...trace, answer: header ? sameAnswer : { kind: "no_results" } } },
    totalMs: 1000,
  });
  beforeEach(() => {
    evalDir = join(dir, "eval");
    mkdirSync(join(evalDir, "runs", "20261221-120000-vision"), { recursive: true });
    mkdirSync(join(evalDir, "runs", "20261221-130000-lens"), { recursive: true });
    writeFileSync(join(evalDir, "runs", "20261221-120000-vision", "results.json"), JSON.stringify([runResult("s1", "same"), runResult("s2", null)]));
    writeFileSync(join(evalDir, "runs", "20261221-120000-vision", "run.json"), JSON.stringify({ label: "vision", model: "vendor/a" }));
    writeFileSync(join(evalDir, "runs", "20261221-130000-lens", "results.json"), "[]");
    mkdirSync(join(evalDir, "samples", "s1"), { recursive: true });
    writeFileSync(join(evalDir, "samples", "s1", "media.jpg"), "sample-bytes");
    const engine: Engine = { handle: handle as unknown as Engine["handle"] };
    evalApp = createApp(engine, store, loadConfig({ FE_DATA_DIR: dir }), evalDir);
  });
  const put = (run: string, sample: string, body: unknown) =>
    evalApp.request(`/api/eval/runs/${run}/grades/${sample}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  test("실행 목록은 최신순", async () => {
    const res = await evalApp.request("/api/eval/runs");
    expect(await res.json()).toEqual([
      { run: "20261221-130000-lens", info: null },
      { run: "20261221-120000-vision", info: { label: "vision", model: "vendor/a" } },
    ]);
  });

  test("채점 저장과 조회", async () => {
    const saved = await put("20261221-120000-vision", "s1", { usable: true, sameLabelCorrect: true });
    expect(saved.status).toBe(200);
    expect((await saved.json()).summary).toMatchObject({ graded: 1, usableRate: 1, sameLabelPrecision: 1 });
    await put("20261221-120000-vision", "s2", { usable: false, sameLabelCorrect: null });
    const res = await evalApp.request("/api/eval/runs/20261221-120000-vision");
    const body = await res.json();
    expect(body.results).toHaveLength(2);
    expect(body.info).toEqual({ label: "vision", model: "vendor/a" });
    expect(body.grades).toEqual({ s1: { usable: true, sameLabelCorrect: true }, s2: { usable: false, sameLabelCorrect: null } });
    expect(body.summary).toMatchObject({ total: 2, graded: 2, usableRate: 0.5 });
  });

  test("잘못된 채점 본문은 400", async () => {
    expect((await put("20261221-120000-vision", "s1", { usable: "yes" })).status).toBe(400);
  });

  test("run이나 sample 이름에 허용되지 않는 글자가 있으면 400", async () => {
    expect((await evalApp.request("/api/eval/runs/..%2F..%2Fdata")).status).toBe(400);
    expect((await put("20261221-120000-vision", "a.b", { usable: true, sameLabelCorrect: null })).status).toBe(400);
    expect((await evalApp.request("/api/eval/samples/..%2Fx/media")).status).toBe(400);
  });

  test("없는 실행은 404", async () => {
    expect((await evalApp.request("/api/eval/runs/nope")).status).toBe(404);
    expect((await put("nope", "s1", { usable: true, sameLabelCorrect: null })).status).toBe(404);
  });

  test("샘플 원본 파일", async () => {
    const res = await evalApp.request("/api/eval/samples/s1/media");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(await res.text()).toBe("sample-bytes");
    expect((await evalApp.request("/api/eval/samples/s9/media")).status).toBe(404);
  });

  test("/eval.html", async () => {
    const res = await evalApp.request("/eval.html");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("</html>");
  });
});

describe("공개 전용 서버 (lens용)", () => {
  test("잘라 낸 이미지만 내보내고 나머지는 전부 404", async () => {
    mkdirSync(join(dir, "public-crops"), { recursive: true });
    writeFileSync(join(dir, "public-crops", "a.jpg"), "crop");
    mkdirSync(join(dir, "media", "r1"), { recursive: true });
    writeFileSync(join(dir, "media", "r1", "frame-0.jpg"), "full frame");
    const pub = createPublicApp(loadConfig({ FE_DATA_DIR: dir }));
    const ok = await pub.request("/media/public-crops/a.jpg");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(await ok.text()).toBe("crop");
    for (const path of ["/", "/api/records", "/api/eval/runs", "/media/r1/frame-0.jpg", "/eval.html", "/media/public-crops/missing.jpg"]) {
      expect((await pub.request(path)).status, path).toBe(404);
    }
    expect((await pub.request("/api/request", { method: "POST", body: form({ text: "x" }) })).status).toBe(404);
    expect((await pub.request("/media/public-crops/..%2F..%2Ffe.db")).status).toBe(400);
  });
});

test("buildEngine의 공개 도구: 사진을 올리고 주소를 돌려주며, 지우면 파일이 사라진다", async () => {
  const { createPublisher } = await import("../src/server.js");
  const publisher = createPublisher(loadConfig({ FE_DATA_DIR: dir, PUBLIC_BASE_URL: "https://pub.example" }))!;
  const url = await publisher.put(Buffer.from("crop-bytes"), "crop");
  expect(url).toMatch(/^https:\/\/pub\.example\/media\/public-crops\/crop-[0-9a-f-]+\.jpg$/);
  const file = join(dir, "public-crops", url.split("/").pop()!);
  expect(existsSync(file)).toBe(true);
  await publisher.remove(url);
  expect(existsSync(file)).toBe(false);
  // 이 폴더 밖을 가리키는 주소는 건드리지 않는다
  writeFileSync(join(dir, "keep.txt"), "x");
  await publisher.remove("https://pub.example/media/public-crops/..%2Fkeep.txt");
  await publisher.remove("https://elsewhere.example/keep.txt");
  expect(existsSync(join(dir, "keep.txt"))).toBe(true);
  expect(createPublisher(loadConfig({ FE_DATA_DIR: dir }))).toBeNull();
});
