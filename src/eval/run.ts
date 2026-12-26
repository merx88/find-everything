import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config.js";
import type { Engine, HandleOptions } from "../engine.js";
import { createLlm } from "../llm/client.js";
import type { EngineRequest, EngineResult } from "../types.js";
import { SampleMetaSchema, summarize, type RunResult } from "./summary.js";

const IMAGE_NAMES = ["media.jpg", "media.jpeg", "media.png", "media.webp"];
const VIDEO_NAMES = ["media.mp4", "media.mov", "media.webm"];
/** 채점 화면의 주소에 들어가는 이름이라 이 글자만 허용한다 */
const SAFE_SAMPLE_ID = /^[A-Za-z0-9_-]+$/;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const failed = (sampleId: string, error: string): EngineResult => ({
  messages: [],
  trace: {
    requestId: `eval-${sampleId}`, steps: [], warnings: [], recognition: null, cropPath: null, publicFetches: [], sourceClues: [], candidateCount: 0,
    judged: [], answer: null, costKrw: 0, error, models: {},
  },
});

/**
 * 샘플 폴더의 모든 샘플을 한 번에 하나씩 엔진에 넣고 결과를 runDir/results.json에 쓴다.
 * 샘플마다 사용자 ID를 달리해 대화 기억이 섞이지 않게 한다.
 */
export async function runSamples(
  samplesDir: string,
  runDir: string,
  engine: Engine,
  opts: HandleOptions = {},
  warn: (message: string) => void = (m) => console.warn(m),
): Promise<RunResult[]> {
  const entries = await readdir(samplesDir, { withFileTypes: true }).catch(() => []);
  const sampleIds = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const results: RunResult[] = [];
  await mkdir(runDir, { recursive: true });
  // 중간에 멈춰도 이미 돌린(비용을 낸) 결과가 남도록 샘플마다 쓴다
  const save = () => writeFile(join(runDir, "results.json"), JSON.stringify(results, null, 2));

  for (const sampleId of sampleIds) {
    if (!SAFE_SAMPLE_ID.test(sampleId)) {
      warn(`${sampleId}: 폴더 이름은 영문, 숫자, -, _ 만 쓸 수 있어 건너뜁니다`);
      continue;
    }
    const dir = join(samplesDir, sampleId);
    let meta;
    try {
      meta = SampleMetaSchema.parse(JSON.parse(await readFile(join(dir, "meta.json"), "utf8")));
    } catch (e) {
      warn(`${sampleId}: meta.json을 읽을 수 없어 건너뜁니다 (${message(e).slice(0, 120)})`);
      continue;
    }
    const image = IMAGE_NAMES.map((n) => join(dir, n)).find(existsSync);
    const video = VIDEO_NAMES.map((n) => join(dir, n)).find(existsSync);
    if (!image && !video) {
      warn(`${sampleId}: media 파일이 없어 건너뜁니다 (media.jpg, media.png, media.mp4 등)`);
      continue;
    }

    const started = Date.now();
    let result: EngineResult;
    try {
      const req: EngineRequest = {
        type: "media",
        userId: `eval-${sampleId}`,
        kind: meta.kind,
        media: image ? { kind: "image", data: await readFile(image) } : { kind: "video", path: video! },
        caption: meta.caption,
        text: meta.text,
      };
      result = await engine.handle(req, opts);
    } catch (e) {
      result = failed(sampleId, message(e));
    }
    results.push({ sampleId, meta, result, totalMs: Date.now() - started, mediaKind: image ? "image" : "video" });
    await save();
  }

  await save();
  return results;
}

function parseArgs(argv: string[]): { label: string; model: string | null } {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
  };
  return { label: (value("--label") ?? "run").replace(/[^A-Za-z0-9_-]/g, "-"), model: value("--model") };
}

async function main() {
  try {
    process.loadEnvFile();
  } catch {
    // .env가 없으면 환경 변수만 쓴다
  }
  const { label, model } = parseArgs(process.argv.slice(2));
  // 평가에서는 하루 한도를 적용하지 않는다
  const config = { ...loadConfig(process.env), dailyLimit: Number.POSITIVE_INFINITY };
  if (!config.openRouterApiKey) throw new Error("OPENROUTER_API_KEY가 없습니다. .env에 넣어 주세요.");
  if (!model && !config.model) throw new Error("모델이 정해지지 않았습니다. --model 이나 FE_MODEL을 넣어 주세요.");

  const { buildEngine } = await import("../server.js");
  const { engine, store } = buildEngine(config);
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const run = `${stamp}-${label}`;
  const runDir = join("eval", "runs", run);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "run.json"),
    JSON.stringify(
      {
        label,
        model: model ?? config.model,
        modelRecognize: model ?? config.modelRecognize,
        modelVerify: model ?? config.modelVerify,
        modelFollowup: model ?? config.modelFollowup,
        effort: config.effort,
        lens: Boolean(config.publicBaseUrl),
        verifyMax: config.verifyMax,
        frameCount: config.frameCount,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  console.log(`평가 실행: ${run}`);
  const results = await runSamples(join("eval", "samples"), runDir, engine, model ? { llm: createLlm(config, { model }) } : {});
  store.close();
  const summary = summarize(results, {});
  const errors = results.filter((r) => r.result.trace.error).length;
  console.log(`샘플 ${summary.total}개, 오류 ${errors}개`);
  if (summary.medianMs !== null) console.log(`응답 시간 중앙값: ${(summary.medianMs / 1000).toFixed(1)}초`);
  if (summary.avgCostKrw !== null) console.log(`건당 비용 평균: ${summary.avgCostKrw.toFixed(1)}원`);
  console.log(`채점: npm run dev 후 http://localhost:${config.port}/eval.html`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(message(e));
    process.exit(1);
  });
}
