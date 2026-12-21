import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { loadConfig, type Config } from "./config.js";
import { createEngine, type Engine, type HandleOptions } from "./engine.js";
import { GradeSchema, summarize, type Grade, type RunResult } from "./eval/summary.js";
import { createLlm } from "./llm/client.js";
import { fetchImageWithTimeout } from "./match/verify.js";
import { createLensProvider, createVisionProvider } from "./search/imageSearch.js";
import { createNaverProvider } from "./search/naver.js";
import { openStore, type Store } from "./store/db.js";
import type { EngineRequest, ImageSearchProvider, MediaKind } from "./types.js";

const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const MEDIA_KINDS: MediaKind[] = ["reel", "post", "screenshot"];
const CONTENT_TYPES: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
};
const SAFE_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const field = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** 실제 의존성으로 엔진을 조립한다 */
export function buildEngine(config: Config): { engine: Engine; store: Store } {
  let imageSearch: ImageSearchProvider | null = null;
  if (config.imageSearch === "vision") {
    if (!config.googleVisionApiKey) throw new Error("FE_IMAGE_SEARCH=vision에는 GOOGLE_VISION_API_KEY가 필요합니다");
    imageSearch = createVisionProvider(config.googleVisionApiKey);
  } else if (config.imageSearch === "lens") {
    if (!config.serpApiKey) throw new Error("FE_IMAGE_SEARCH=lens에는 SERPAPI_KEY가 필요합니다");
    if (!config.publicBaseUrl) throw new Error("FE_IMAGE_SEARCH=lens에는 PUBLIC_BASE_URL(이 서버가 외부에서 보이는 주소)이 필요합니다");
    const publicBaseUrl = config.publicBaseUrl;
    // 렌즈 대행 서비스는 이미지 주소를 받으므로, 잘라 낸 이미지를 외부에서 볼 수 있는 곳에 둔다
    const publish = async (jpeg: Buffer) => {
      const dir = join(config.dataDir, "public-crops");
      await mkdir(dir, { recursive: true });
      const name = `${randomUUID()}.jpg`;
      await writeFile(join(dir, name), jpeg);
      return `${publicBaseUrl}/media/public-crops/${name}`;
    };
    imageSearch = createLensProvider(config.serpApiKey, publish, config.lensCostKrw);
  }

  const store = openStore(config.dataDir);
  const engine = createEngine({
    config,
    llm: createLlm(config),
    store,
    shopping: config.naverClientId && config.naverClientSecret ? [createNaverProvider(config)] : [],
    imageSearch,
    converters: [], // 제휴 링크 변환기는 4단계에서 붙인다
    fetchImage: fetchImageWithTimeout,
  });
  return { engine, store };
}

/**
 * 공개 전용 서버: 이미지 검색(lens)용으로 잘라 낸 이미지만 내보낸다.
 * 터널로 외부에 여는 것은 이 서버뿐이어야 한다. 테스트 화면, 기록, 원본 장면은 여기에 없다.
 */
export function createPublicApp(config: Config): Hono {
  const app = new Hono();
  app.get("/media/public-crops/*", async (c) => {
    let name: string;
    try {
      name = decodeURIComponent(new URL(c.req.url).pathname.slice("/media/public-crops/".length));
    } catch {
      return c.json({ error: "잘못된 경로" }, 400);
    }
    if (!SAFE_SEGMENT.test(name) || name.includes("..")) return c.json({ error: "잘못된 경로" }, 400);
    const path = join(config.dataDir, "public-crops", name);
    if (!existsSync(path)) return c.json({ error: "없는 파일" }, 404);
    return c.body(await readFile(path), 200, { "Content-Type": CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream" });
  });
  return app;
}

export function createApp(engine: Engine, store: Store, config: Config, evalDir = "eval"): Hono {
  const app = new Hono();

  const optionsFor = (model: string | undefined): HandleOptions => (model ? { llm: createLlm(config, { model }) } : {});

  app.onError((err, c) => c.json({ error: message(err) }, 500));

  app.post("/api/request", async (c) => {
    if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD_BYTES) return c.json({ error: "파일이 너무 큽니다 (최대 100MB)" }, 413);
    const body = await c.req.parseBody();
    const userId = field(body.userId) ?? "tester";
    const text = field(body.text);
    const file = body.file instanceof File && body.file.size > 0 ? body.file : null;

    let req: EngineRequest;
    if (file) {
      if (file.size > MAX_UPLOAD_BYTES) return c.json({ error: "파일이 너무 큽니다 (최대 100MB)" }, 413);
      const kind = MEDIA_KINDS.find((k) => k === body.kind) ?? "screenshot";
      const data = Buffer.from(await file.arrayBuffer());
      if (file.type.startsWith("video/")) {
        const dir = join(config.dataDir, "uploads");
        await mkdir(dir, { recursive: true });
        const ext = extname(file.name).toLowerCase();
        const path = join(dir, `${randomUUID()}${/^\.[a-z0-9]{1,5}$/.test(ext) ? ext : ".mp4"}`);
        await writeFile(path, data);
        req = { type: "media", userId, kind, media: { kind: "video", path }, caption: field(body.caption), text };
      } else {
        req = { type: "media", userId, kind, media: { kind: "image", data }, caption: field(body.caption), text };
      }
    } else if (text) {
      req = { type: "text", userId, text };
    } else {
      return c.json({ error: "파일이나 글 중 하나는 있어야 합니다" }, 400);
    }
    return c.json(await engine.handle(req, optionsFor(field(body.model))));
  });

  app.post("/api/button", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const payload = field(body?.payload);
    if (!payload) return c.json({ error: "payload가 필요합니다" }, 400);
    const req: EngineRequest = { type: "button", userId: field(body?.userId) ?? "tester", payload };
    return c.json(await engine.handle(req, optionsFor(field(body?.model))));
  });

  app.get("/api/records", (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit")) || 50));
    return c.json(store.listRecords(limit));
  });

  // /media/<requestId>/<파일> 과 /media/public-crops/<파일> 만 준다
  app.get("/media/*", async (c) => {
    let segments: string[];
    try {
      segments = decodeURIComponent(new URL(c.req.url).pathname.slice("/media/".length)).split("/");
    } catch {
      return c.json({ error: "잘못된 경로" }, 400);
    }
    if (segments.length !== 2 || !segments.every((s) => SAFE_SEGMENT.test(s) && !s.includes(".."))) {
      return c.json({ error: "잘못된 경로" }, 400);
    }
    const [first, name] = segments;
    const path = first === "public-crops" ? join(config.dataDir, "public-crops", name) : join(config.dataDir, "media", first, name);
    if (!existsSync(path)) return c.json({ error: "없는 파일" }, 404);
    return c.body(await readFile(path), 200, { "Content-Type": CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream" });
  });

  // ---- 평가 ----
  const SAFE_NAME = /^[A-Za-z0-9_-]+$/;
  const readJson = async <T>(path: string, fallback: T): Promise<T> => {
    try {
      return JSON.parse(await readFile(path, "utf8")) as T;
    } catch {
      return fallback;
    }
  };
  const loadRun = async (run: string) => {
    const dir = join(evalDir, "runs", run);
    if (!existsSync(join(dir, "results.json"))) return null;
    const results = await readJson<RunResult[]>(join(dir, "results.json"), []);
    const grades = await readJson<Record<string, Grade>>(join(dir, "grades.json"), {});
    const info = await readJson<Record<string, unknown> | null>(join(dir, "run.json"), null);
    return { run, info, results, grades, summary: summarize(results, grades) };
  };

  app.get("/api/eval/runs", async (c) => {
    const entries = await readdir(join(evalDir, "runs"), { withFileTypes: true }).catch(() => []);
    const runs = entries.filter((e) => e.isDirectory() && SAFE_NAME.test(e.name)).map((e) => e.name).sort().reverse();
    return c.json(await Promise.all(runs.map(async (run) => ({ run, info: await readJson<unknown>(join(evalDir, "runs", run, "run.json"), null) }))));
  });

  app.get("/api/eval/runs/:run", async (c) => {
    const run = c.req.param("run");
    if (!SAFE_NAME.test(run)) return c.json({ error: "잘못된 이름" }, 400);
    const loaded = await loadRun(run);
    return loaded ? c.json(loaded) : c.json({ error: "없는 실행" }, 404);
  });

  app.put("/api/eval/runs/:run/grades/:sampleId", async (c) => {
    const { run, sampleId } = c.req.param();
    if (!SAFE_NAME.test(run) || !SAFE_NAME.test(sampleId)) return c.json({ error: "잘못된 이름" }, 400);
    const loaded = await loadRun(run);
    if (!loaded) return c.json({ error: "없는 실행" }, 404);
    const grade = GradeSchema.safeParse(await c.req.json().catch(() => null));
    if (!grade.success) return c.json({ error: "채점 형식이 잘못되었습니다" }, 400);
    const grades = { ...loaded.grades, [sampleId]: grade.data };
    await writeFile(join(evalDir, "runs", run, "grades.json"), JSON.stringify(grades, null, 2));
    return c.json({ grades, summary: summarize(loaded.results, grades) });
  });

  app.get("/api/eval/samples/:sampleId/media", async (c) => {
    const sampleId = c.req.param("sampleId");
    if (!SAFE_NAME.test(sampleId)) return c.json({ error: "잘못된 이름" }, 400);
    const dir = join(evalDir, "samples", sampleId);
    const names = await readdir(dir).catch(() => [] as string[]);
    const name = names.find((n) => /^media\.(jpe?g|png|webp|mp4|mov|webm)$/i.test(n));
    if (!name) return c.json({ error: "없는 샘플" }, 404);
    return c.body(await readFile(join(dir, name)), 200, { "Content-Type": CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream" });
  });

  app.get("/", async (c) => c.html(await readFile(join(PUBLIC_DIR, "index.html"), "utf8")));
  app.get("/eval.html", async (c) => c.html(await readFile(join(PUBLIC_DIR, "eval.html"), "utf8")));

  return app;
}

async function main() {
  try {
    process.loadEnvFile();
  } catch {
    // .env가 없으면 환경 변수만 쓴다
  }
  const config = loadConfig(process.env);
  if (!config.openRouterApiKey) throw new Error("OPENROUTER_API_KEY가 없습니다. .env에 넣어 주세요.");
  if (!config.model) console.warn("FE_MODEL이 비어 있습니다. 테스트 화면에서 요청마다 모델 ID를 넣어야 합니다.");
  if (!config.naverClientId || !config.naverClientSecret) console.warn("네이버 검색 키가 없어 쇼핑 검색 결과가 나오지 않습니다.");

  const { engine, store } = buildEngine(config);
  const purge = () => store.purgeMedia(Date.now()).catch((e) => console.warn(`미디어 정리 실패: ${message(e)}`));
  await purge();
  setInterval(purge, 24 * 3600_000).unref();

  execFile(config.ffmpegPath, ["-version"], (error) => {
    if (error) console.warn(`ffmpeg를 실행할 수 없습니다 (FFMPEG_PATH=${config.ffmpegPath}). 영상은 처리할 수 없습니다.`);
  });

  // 테스트 화면은 기본으로 이 컴퓨터에서만 접속된다 (기록과 원본 장면이 보이므로 외부에 열지 않는다)
  serve({ fetch: createApp(engine, store, config).fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`테스트 화면: http://localhost:${info.port}`);
  });
  if (config.imageSearch === "lens") {
    serve({ fetch: createPublicApp(config).fetch, port: config.publicPort, hostname: "127.0.0.1" }, (info) => {
      console.log(`공개 전용 서버(잘라 낸 이미지만): http://localhost:${info.port}  ← 터널은 이 포트에 걸고, 그 주소를 PUBLIC_BASE_URL에 넣습니다`);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(message(e));
    process.exit(1);
  });
}
