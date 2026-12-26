import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Engine } from "../../src/engine.js";
import { runSamples } from "../../src/eval/run.js";
import type { EngineRequest, EngineResult, Trace } from "../../src/types.js";

const trace: Trace = {
  requestId: "r", steps: [], warnings: [], recognition: null, cropPath: null, publicFetches: [], sourceClues: [], candidateCount: 0, judged: [],
  answer: { kind: "no_results" }, costKrw: 5, error: null, models: {},
};
const ok: EngineResult = { messages: [{ type: "text", text: "ok" }], trace };

let samples: string;
let runDir: string;
beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "fe-eval-"));
  samples = join(root, "samples");
  runDir = join(root, "runs", "run1");
  mkdirSync(samples, { recursive: true });
});
const addSample = (id: string, mediaName: string | null, meta: unknown) => {
  mkdirSync(join(samples, id), { recursive: true });
  if (mediaName) writeFileSync(join(samples, id, mediaName), "bytes");
  if (meta !== undefined) writeFileSync(join(samples, id, "meta.json"), typeof meta === "string" ? meta : JSON.stringify(meta));
};
const fakeEngine = (impl: (req: EngineRequest) => Promise<EngineResult> = async () => ok) => {
  const handle = vi.fn(impl);
  return { engine: { handle: handle as unknown as Engine["handle"] }, handle };
};

test("샘플마다 엔진을 부르고 results.json을 쓴다", async () => {
  addSample("b-post", "media.jpg", { kind: "post", caption: "캡션", text: "이 코트", note: "정답 메모", hasBrandClue: true });
  addSample("a-reel", "media.mp4", { kind: "reel", hasBrandClue: false });
  const { engine, handle } = fakeEngine();
  const out = await runSamples(samples, runDir, engine);
  expect(out.map((r) => r.sampleId)).toEqual(["a-reel", "b-post"]);
  const reqs = handle.mock.calls.map((c) => c[0]) as Extract<EngineRequest, { type: "media" }>[];
  expect(reqs[0]).toMatchObject({ type: "media", userId: "eval-a-reel", kind: "reel", media: { kind: "video", path: join(samples, "a-reel", "media.mp4") } });
  expect(reqs[1]).toMatchObject({ type: "media", userId: "eval-b-post", kind: "post", caption: "캡션", text: "이 코트", media: { kind: "image" } });
  expect(out[1].meta).toEqual({ kind: "post", caption: "캡션", text: "이 코트", note: "정답 메모", hasBrandClue: true });
  expect(out[1].result).toEqual(ok);
  expect(out.map((r) => r.mediaKind)).toEqual(["video", "image"]);
  expect(typeof out[1].totalMs).toBe("number");
  expect(JSON.parse(readFileSync(join(runDir, "results.json"), "utf8"))).toEqual(JSON.parse(JSON.stringify(out)));
});

test("요청별 옵션(모델)을 엔진에 넘긴다", async () => {
  addSample("a", "media.png", { kind: "screenshot", hasBrandClue: false });
  const { engine, handle } = fakeEngine();
  const opts = { llm: { call: async () => { throw new Error("unused"); } } };
  await runSamples(samples, runDir, engine, opts);
  expect((handle.mock.calls[0] as unknown[])[1]).toBe(opts);
});

test("샘플 하나가 예외를 내도 계속한다", async () => {
  addSample("a", "media.jpg", { kind: "post", hasBrandClue: false });
  addSample("b", "media.jpg", { kind: "post", hasBrandClue: false });
  const { engine } = fakeEngine(async (req) => {
    if (req.userId === "eval-a") throw new Error("엔진 폭발");
    return ok;
  });
  const out = await runSamples(samples, runDir, engine);
  expect(out).toHaveLength(2);
  expect(out[0].result.trace.error).toBe("엔진 폭발");
  expect(out[0].result.messages).toEqual([]);
  expect(out[1].result).toEqual(ok);
});

test("meta.json이 없거나 깨졌거나 미디어가 없는 샘플은 건너뛰고 경고", async () => {
  addSample("no-meta", "media.jpg", undefined);
  addSample("bad-json", "media.jpg", "{깨진");
  addSample("bad-kind", "media.jpg", { kind: "story", hasBrandClue: false });
  addSample("no-media", null, { kind: "post", hasBrandClue: false });
  addSample("good", "media.jpg", { kind: "post", hasBrandClue: false });
  const { engine } = fakeEngine();
  const warnings: string[] = [];
  const out = await runSamples(samples, runDir, engine, {}, (w) => warnings.push(w));
  expect(out.map((r) => r.sampleId)).toEqual(["good"]);
  expect(warnings).toHaveLength(4);
  expect(warnings.join("\n")).toMatch(/no-meta/);
});

test("샘플 폴더가 없으면 빈 결과", async () => {
  const { engine } = fakeEngine();
  expect(await runSamples(join(samples, "missing"), runDir, engine)).toEqual([]);
});

test("채점 화면이 받지 못하는 폴더 이름은 건너뛰고 경고", async () => {
  addSample("코트 01", "media.jpg", { kind: "post", hasBrandClue: false });
  addSample("coat.v2", "media.jpg", { kind: "post", hasBrandClue: false });
  addSample("coat-01", "media.jpg", { kind: "post", hasBrandClue: false });
  const { engine } = fakeEngine();
  const warnings: string[] = [];
  const out = await runSamples(samples, runDir, engine, {}, (w) => warnings.push(w));
  expect(out.map((r) => r.sampleId)).toEqual(["coat-01"]);
  expect(warnings).toHaveLength(2);
  expect(warnings[0]).toMatch(/영문, 숫자/);
});

test("샘플 하나가 끝날 때마다 results.json에 쓴다", async () => {
  addSample("a", "media.jpg", { kind: "post", hasBrandClue: false });
  addSample("b", "media.jpg", { kind: "post", hasBrandClue: false });
  const seen: number[] = [];
  const { engine } = fakeEngine(async (req) => {
    if (req.userId === "eval-b") seen.push(JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")).length);
    return ok;
  });
  await runSamples(samples, runDir, engine);
  expect(seen).toEqual([1]);
});
