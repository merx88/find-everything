import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { loadConfig, type Config } from "./config.js";
import sharp from "sharp";
import { createCloudinaryPublisher } from "./publish/cloudinary.js";
import { createEngine, type Engine, type HandleOptions, type Publisher } from "./engine.js";
import { GradeSchema, summarize, type Grade, type RunResult } from "./eval/summary.js";
import { createLlm } from "./llm/client.js";
import { fetchImageWithTimeout } from "./match/judge.js";
import { createSerperProvider } from "./search/serper.js";
import { openStore, type Store } from "./store/db.js";
import type { EngineRequest, MediaKind, PhotoFetch } from "./types.js";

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

/**
 * 렌즈는 이미지 주소를 받으므로, 사진을 외부에서 볼 수 있는 곳(공개 전용 서버)에 잠깐 둔다.
 * PUBLIC_BASE_URL이 없으면 null이고, 그때는 렌즈를 건너뛴다.
 */
/** 공개 사진을 가져간 요청의 기록. 공개 전용 서버가 적고, 공개 도구가 읽는다 */
export interface AccessLog {
  record(name: string, fetch: PhotoFetch): void;
  read(name: string): PhotoFetch[];
  clear(name: string): void;
}
export function createAccessLog(): AccessLog {
  const byName = new Map<string, PhotoFetch[]>();
  return {
    record: (name, fetch) => void byName.set(name, [...(byName.get(name) ?? []), fetch]),
    read: (name) => byName.get(name) ?? [],
    clear: (name) => void byName.delete(name),
  };
}

export function createPublisher(config: Config, log?: AccessLog, fetchFn: typeof fetch = fetch): Publisher | null {
  // Cloudinary 설정이 있으면 그쪽에 올린다. 검색 서비스가 임시 터널 주소의 사진은 가져가지 않기 때문이다
  if (config.cloudinary) return createCloudinaryPublisher(config.cloudinary, fetchFn);
  const publicBaseUrl = config.publicBaseUrl;
  if (!publicBaseUrl) return null;
  const dir = join(config.dataDir, "public-crops");
  const prefix = `${publicBaseUrl}/media/public-crops/`;
  return {
    async put(jpeg, kind) {
      await mkdir(dir, { recursive: true });
      const name = `${kind}-${randomUUID()}.jpg`;
      await writeFile(join(dir, name), jpeg);
      return prefix + name;
    },
    async remove(url) {
      if (!url.startsWith(prefix)) return;
      const name = url.slice(prefix.length);
      if (!SAFE_SEGMENT.test(name) || name.includes("..")) return;
      await rm(join(dir, name), { force: true });
      log?.clear(name);
    },
    ...(log ? { fetches: (url: string) => (url.startsWith(prefix) ? log.read(url.slice(prefix.length)) : []) } : {}),
  };
}

export interface PublicUrlCheck {
  status: "off" | "ok" | "warn" | "fail";
  detail: string;
}

const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?)|\.local$/i;
// 확인용으로 올리는 아주 작은 JPEG
const PROBE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z",
  "base64",
);

/**
 * 공개 주소(PUBLIC_BASE_URL)로 올린 사진이 실제로 열리는지 확인한다.
 * 렌즈 검색 서비스는 사진을 열지 못해도 오류 없이 빈 결과를 주기 때문에, 터널이 꺼졌거나 주소가 바뀐 것을 달리 알 방법이 없다.
 */
export async function checkPublicUrl(config: Config, fetchFn: typeof fetch = fetch): Promise<PublicUrlCheck> {
  if (config.cloudinary) return checkCloudinary(config, fetchFn);
  const publisher = createPublisher(config);
  if (!publisher || !config.publicBaseUrl) return { status: "off", detail: "사진을 공개할 곳(Cloudinary 설정 또는 PUBLIC_BASE_URL)이 없어 렌즈(사진으로 찾기)를 쓰지 않습니다." };
  let host: string;
  try {
    host = new URL(config.publicBaseUrl).hostname;
  } catch {
    return { status: "fail", detail: `PUBLIC_BASE_URL이 주소 형식이 아닙니다: ${config.publicBaseUrl}` };
  }
  if (PRIVATE_HOST.test(host)) {
    return { status: "fail", detail: `PUBLIC_BASE_URL(${config.publicBaseUrl})이 이 컴퓨터나 내부 네트워크만 가리킵니다. 검색 서비스가 열 수 없으니 터널 주소를 넣어야 합니다.` };
  }
  const url = await publisher.put(PROBE_JPEG, "crop");
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { status: "fail", detail: `공개 주소가 ${res.status} 응답을 줍니다. 터널이 꺼졌거나 주소가 바뀌었을 수 있습니다 (${config.publicBaseUrl}).` };
    const type = res.headers.get("content-type") ?? "";
    const body = Buffer.from(await res.arrayBuffer());
    if (!type.startsWith("image/") || !body.equals(PROBE_JPEG)) {
      return { status: "fail", detail: `공개 주소에서 사진이 아닌 것이 옵니다 (${type || "형식 없음"}). 터널이 다른 포트를 가리키거나 터널 서비스의 안내 페이지가 끼어든 것일 수 있습니다.` };
    }
    if (/(^|\.)trycloudflare\.com$/i.test(host)) {
      return {
        status: "warn",
        detail: `공개 주소로 사진은 열리지만 임시 터널(trycloudflare.com) 주소입니다. 2026-12-27에 확인했을 때 검색 서비스가 이 주소의 사진을 가져가지 않아 렌즈 결과가 0개였습니다. .env에 Cloudinary 설정을 넣는 방법을 권합니다 (README 참고).`,
      };
    }
    return { status: "ok", detail: `공개 주소로 사진이 열립니다 (${config.publicBaseUrl}).` };
  } catch (e) {
    return { status: "fail", detail: `공개 주소에 연결하지 못했습니다: ${message(e)}. 터널이 꺼졌거나 주소가 바뀌었을 수 있습니다 (${config.publicBaseUrl}).` };
  } finally {
    await publisher.remove(url);
  }
}

async function checkCloudinary(config: Config, fetchFn: typeof fetch): Promise<PublicUrlCheck> {
  const publisher = createCloudinaryPublisher(config.cloudinary!, fetchFn);
  let url: string | null = null;
  try {
    // Cloudinary는 실제 이미지만 받으므로 작은 사진을 만들어 올린다
    const probe = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#888888" } }).jpeg().toBuffer();
    url = await publisher.put(probe, "crop");
    const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !type.startsWith("image/")) return { status: "fail", detail: `Cloudinary에 올린 사진이 열리지 않습니다 (${res.status} ${type}).` };
    return { status: "ok", detail: `Cloudinary(${config.cloudinary!.cloudName})에 사진을 올려 공개합니다. 요청이 끝나면 지웁니다.` };
  } catch (e) {
    return { status: "fail", detail: `Cloudinary 확인 실패: ${message(e)}. .env의 CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET을 확인하세요.` };
  } finally {
    if (url) await publisher.remove(url).catch(() => {});
  }
}

/** 실제 의존성으로 엔진을 조립한다 */
export function buildEngine(config: Config, log?: AccessLog): { engine: Engine; store: Store } {
  const store = openStore(config.dataDir);
  const engine = createEngine({
    config,
    llm: createLlm(config),
    store,
    search: createSerperProvider(config),
    publisher: createPublisher(config, log),
    converters: [], // 제휴 링크 변환기는 4단계에서 붙인다
    fetchImage: fetchImageWithTimeout,
  });
  return { engine, store };
}

/**
 * 공개 전용 서버: 렌즈(사진으로 찾기)용으로 잘라 낸 이미지만 내보낸다.
 * 터널로 외부에 여는 것은 이 서버뿐이어야 한다. 테스트 화면, 기록, 원본 장면은 여기에 없다.
 */
export function createPublicApp(config: Config, log?: AccessLog): Hono {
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
    log?.record(name, { method: c.req.method, status: 200, agent: c.req.header("User-Agent") ?? "(없음)" });
    return c.body(await readFile(path), 200, { "Content-Type": CONTENT_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream" });
  });
  return app;
}

export function createApp(engine: Engine, store: Store, config: Config, evalDir = "eval", fetchFn: typeof fetch = fetch): Hono {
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

  // 테스트 화면이 열릴 때 설정 상태를 보여 준다
  app.get("/api/status", async (c) => c.json({ publicUrl: await checkPublicUrl(config, fetchFn) }));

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
  if (!config.serperApiKey) console.warn("SERPER_API_KEY가 없어 상품을 찾을 수 없습니다.");
  if (!config.publicBaseUrl && !config.cloudinary) console.warn("사진을 공개할 곳(Cloudinary 설정 또는 PUBLIC_BASE_URL)이 없어 렌즈(사진으로 찾기)를 건너뜁니다. 캡션에 브랜드가 있을 때만 같은 상품을 찾습니다.");

  const accessLog = createAccessLog();
  const { engine, store } = buildEngine(config, accessLog);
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
  const reportCheck = (check: PublicUrlCheck) => (check.status === "ok" ? console.log(`사진 공개 확인: ${check.detail}`) : console.warn(`⚠ 사진 공개 확인: ${check.detail}`));
  if (config.cloudinary) {
    void checkPublicUrl(config).then(reportCheck);
  } else if (config.publicBaseUrl) {
    serve({ fetch: createPublicApp(config, accessLog).fetch, port: config.publicPort, hostname: "127.0.0.1" }, (info) => {
      console.log(`공개 전용 서버(렌즈에 보낼 사진만): http://localhost:${info.port}  ← 터널은 이 포트에 걸고, 그 주소를 PUBLIC_BASE_URL에 넣습니다`);
      void checkPublicUrl(config).then(reportCheck);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(message(e));
    process.exit(1);
  });
}
