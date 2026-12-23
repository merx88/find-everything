# 1단계 핵심 엔진 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **2026-12-23 변경:** 상품 찾기(검색 수단, 후보 모으기, 검증, 선택, 답장 구성)는 `2026-12-23-product-search-redesign.md` 계획으로 대체됐다. 네이버 쇼핑 검색 API가 종료됐기 때문이다.

**Goal:** 이미지나 영상, 캡션, 사용자 글을 넣으면 "가격대별 상품 답장"이 나오는 핵심 엔진과, 그것을 눈으로 확인하고 채점하는 테스트 화면을 만든다. 인스타 연결 없이 전 과정이 돈다.

**Architecture:** 엔진 하나(`src/engine.ts`)가 요청을 받아 옷 인식 → 상품 찾기 → 검증 → 가격대 선택 → 답장 구성을 순서대로 돌린다. 채널(지금은 테스트 화면), 쇼핑 검색 수단, 이미지 검색 수단, 제휴 링크 변환기는 전부 인터페이스 뒤에 두고 주입한다. 외부 호출(Claude, 네이버, 이미지 검색)은 모두 주입 가능한 함수라 테스트는 가짜로 돈다.

**Tech Stack:** Node 22.13 이상, TypeScript(ESM), vitest, zod 4, OpenRouter(HTTP 직접 호출), sharp, 시스템 ffmpeg, Hono(`hono`, `@hono/node-server`), 내장 `node:sqlite`.

**Spec:** `docs/superpowers/specs/2026-12-20-insta-outfit-finder-design.md` (이하 "기획서"). 이 계획은 기획서 11장의 **1단계만** 다룬다. 2단계(인스타 연결: 웹훅, 묶음 대기, 중복 제거), 3단계(공개), 4단계(제휴 링크 실제 연동)는 각각 별도 계획으로 쓴다.

## Global Constraints

- 사진 속 사람이 누구인지 판단하지 않는다. AI 지시문에 명시하고, 어떤 출력 필드에도 인물 정보를 두지 않는다.
- "같은 상품" 표기는 AI 판정이 `same`이고 근거(`brand_clue` 또는 `image_match`)가 있을 때만 한다. 근거가 없으면 `similar`로 내린다.
- 후보가 모자라면 있는 만큼만 보낸다. `unrelated` 판정은 절대 카드가 되지 않는다.
- 쿠팡 상품은 가장 싼 칸에서만 후보가 된다. 해외 직구, 구매대행, 중고 상품은 뺀다.
- 흐름 어디에도 "옷"을 가정하지 않는다. 품목 분야는 `Item.scope`(`"in"` = 옷·신발·가방·액세서리, `"out"` = 그 외)로만 구분한다.
- 답장 문구는 기획서 8장의 문구를 글자 그대로 쓴다(Task 9에 옮겨 적음).
- 응답 시간: 접수 문구는 다른 작업보다 먼저 보낸다. 전체 처리가 30초(`FE_TIMEOUT_MS`)를 넘으면 중단하고 오류 문구를 보낸다.
- 카드 제목과 부제는 80자 이내, 버튼(빠른 답장) 글자는 20자 이내, 버튼은 최대 13개.
- 쇼핑몰이나 인스타 페이지를 직접 긁지 않는다. 상품 정보는 검색 수단의 응답에서만 얻는다.
- **AI 호출은 전부 OpenRouter를 거친다 [운영자 결정].** 운영자가 여러 모델을 바꿔 가며 최적을 찾기 위해서다. 모델은 `FE_MODEL`(OpenRouter 모델 ID)로 정하고, 단계별로 다르게 쓰려면 `FE_MODEL_RECOGNIZE`, `FE_MODEL_VERIFY`, `FE_MODEL_FOLLOWUP`으로 덮어쓴다. 테스트 화면과 평가 실행에서는 요청마다 모델을 지정할 수 있다. 기본 모델은 두지 않는다. `FE_MODEL`이 없으면 시작할 때 오류를 낸다.
- 비용 목표는 답장 1건 50원 이하다. 모든 요청의 비용(OpenRouter가 돌려주는 값)과 쓴 모델을 기록해 평가에서 비교한다.
- 타인의 콘텐츠가 들어가는 `data/`, `eval/samples/`, `eval/runs/`는 git에 올리지 않는다.
- 비밀 값(API 키)은 `.env`에만 두고 커밋하지 않는다.

## Review Focus

1. 후보 상품 사진 일부가 내려받기에 실패하거나 느리다 → 실패한 후보만 빼고 나머지로 검증을 계속한다. (Task 7)
2. 쇼핑 검색이 일부 검색어에서 오류(429, 5xx, 시간 초과)를 낸다 → 나머지 검색어 결과로 계속하고, 전부 실패하면 "결과 없음" 문구로 끝난다. 예외로 죽지 않는다. (Task 6)
3. AI가 준 영역 좌표가 범위를 벗어나거나 넓이가 0이다 → 0~1로 잘라 맞추고, 그래도 넓이가 0이면 장면 전체를 쓴다. (Task 3)
4. 기억이 만료(24시간)됐거나 모르는 품목의 버튼이 눌렸거나 공유물 없이 글만 왔다 → 사용법 안내 문구를 보낸다. (Task 12)
5. 깨진 이미지나 영상이 아닌 파일이 올라온다 → "볼 수 없는 콘텐츠" 문구를 보낸다. 500 오류로 죽지 않는다. (Task 12)

## File Structure

```
package.json  tsconfig.json  vitest.config.ts  .gitignore  .env.example  README.md
src/config.ts               환경 변수 → Config
src/types.ts                전 모듈이 공유하는 타입
src/llm/client.ts           Claude 호출 래퍼 (구조화 출력, 비용 계산, 거절 처리)
src/media/image.ts          이미지 정규화, 영역 자르기, 썸네일
src/media/frames.ts         영상에서 장면 뽑기 (ffmpeg)
src/recognize/recognize.ts  F2 옷 인식
src/search/malls.ts         타겟 쇼핑몰, 쿠팡, 제외 규칙
src/search/naver.ts         네이버 쇼핑 검색 수단
src/search/imageSearch.ts   이미지 검색 수단 2종, 제목 → 검색어
src/search/gather.ts        F3 후보 모으기
src/match/verify.ts         F3 AI 검증
src/match/select.ts         F3 같은 상품 선택과 가격대 3칸
src/reply/messages.ts       8장 문구
src/reply/compose.ts        F4 답장 구성
src/affiliate/converters.ts F6 링크 변환기 틀 (1단계는 비어 있음)
src/store/db.ts             대화 기억, 기록(F7), 하루 한도, 미디어 정리
src/followup/interpret.ts   F5 후속 요청 이해
src/engine.ts               전체 흐름
src/server.ts               테스트 화면 서버
public/index.html           테스트 화면
public/eval.html            평가 채점 화면
src/eval/run.ts             평가 세트 실행기
src/eval/summary.ts         품질 지표 계산
tests/**                    위 파일과 같은 이름의 *.test.ts
```

---

### Task 1: 프로젝트 뼈대, 설정, 공유 타입

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `src/config.ts`, `src/types.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces: `loadConfig(env: Record<string, string | undefined>): Config`, 그리고 아래 `src/types.ts` 전체. 이후 모든 Task가 이 타입을 쓴다.

```ts
// src/types.ts
export type Scope = "in" | "out";
export interface Box { x: number; y: number; w: number; h: number } // 장면 대비 0~1
export interface Item {
  id: string;                 // "item1", "item2" …
  label: string;              // 버튼용 짧은 이름, 20자 이내. 예: "슬랙스"
  category: string;           // 예: "코트"
  scope: Scope;
  color: string; material: string; fit: string; details: string[];
  brand: string | null; productName: string | null;
  brandSource: "caption" | "logo" | null;
  prominence: number;         // 1 = 가장 눈에 띔
  frameIndex: number; box: Box;
  queries: string[];          // 쇼핑 검색어 1~3개
}
export interface Constraints { maxPrice?: number; minPrice?: number; color?: string }
export interface Recognition { items: Item[]; targetId: string | null; constraints: Constraints }

export interface Product {
  key: string;                // `${provider}:${상품 ID}` 없으면 link
  title: string; brand: string | null; mall: string; price: number; // 원
  link: string; imageUrl: string; provider: string;
}
export type Evidence = "brand_clue" | "image_match" | "keyword";
export interface Candidate extends Product { evidence: Evidence[] }
export interface ImageMatch {
  pageUrl: string; pageTitle: string; imageUrl: string | null;
  price: number | null;       // 원화일 때만 값이 있다
  source: string | null;      // 사이트나 쇼핑몰 이름
}
export interface ShoppingProvider { name: string; search(query: string, limit: number): Promise<Product[]> }
export interface ImageSearchProvider { name: string; costKrw: number; search(jpeg: Buffer): Promise<ImageMatch[]> }

export type Verdict = "same" | "similar" | "unrelated";
export interface Verified extends Candidate { verdict: Verdict; sameColor: boolean; similarity: number } // 0~100
export type CardLabel = "same" | "same_other_color" | "budget" | "mid" | "premium";
export interface Card { label: CardLabel; candidate: Verified; affiliate?: "general" | "coupang" }
export interface Identified { brand: string; productName: string }
export type Outcome =
  | { kind: "found"; header: "same" | "same_other_color" | "similar_only" | "identified_unavailable";
      cards: Card[]; identified: Identified | null }
  | { kind: "no_results" };

export interface QuickReply { title: string; payload: string }
export interface ReplyCard { title: string; subtitle: string; imageUrl: string; buttonTitle: string; url: string }
export type OutMessage =
  | { type: "text"; text: string; quickReplies?: QuickReply[] }
  | { type: "cards"; cards: ReplyCard[] };

export type MediaInput = { kind: "image"; data: Buffer } | { kind: "video"; path: string };
export type EngineRequest =
  | { type: "media"; userId: string; kind: "reel" | "post" | "screenshot"; media: MediaInput; caption?: string; text?: string }
  | { type: "text"; userId: string; text: string }
  | { type: "button"; userId: string; payload: string }   // "item:<itemId>"
  | { type: "unsupported"; userId: string };
export interface Trace {
  requestId: string; steps: { name: string; ms: number }[]; warnings: string[];
  recognition: Recognition | null; candidateCount: number; verified: Verified[];
  outcome: Outcome | null; costKrw: number; error: string | null;
  models: Partial<Record<"recognize" | "verify" | "followup", string>>;
}
export interface EngineResult { messages: OutMessage[]; trace: Trace }
```

```ts
// src/config.ts
export interface Config {
  openRouterApiKey: string | null; // OPENROUTER_API_KEY
  openRouterBase: string;   // OPENROUTER_BASE, 기본 "https://openrouter.ai/api/v1"
  model: string | null;     // FE_MODEL (OpenRouter 모델 ID). 기본값 없음
  modelRecognize: string | null; modelVerify: string | null; modelFollowup: string | null; // FE_MODEL_RECOGNIZE 등, 없으면 model
  effort: "low" | "medium" | "high" | null; // FE_EFFORT, 기본 null(보내지 않음)
  naverClientId: string | null; naverClientSecret: string | null;
  naverApiBase: string;     // NAVER_API_BASE, 기본 "https://openapi.naver.com"
  imageSearch: "none" | "vision" | "lens"; // FE_IMAGE_SEARCH, 기본 "none"
  googleVisionApiKey: string | null; serpApiKey: string | null;
  publicBaseUrl: string | null; // PUBLIC_BASE_URL
  dailyLimit: number;       // FE_DAILY_LIMIT, 기본 30
  verifyMax: number;        // FE_VERIFY_MAX, 기본 12
  frameCount: number;       // FE_FRAME_COUNT, 기본 4
  timeoutMs: number;        // FE_TIMEOUT_MS, 기본 30000
  dataDir: string;          // FE_DATA_DIR, 기본 "./data"
  port: number;             // PORT, 기본 3000
  krwPerUsd: number;        // FE_KRW_PER_USD, 기본 1400
  lensCostKrw: number;      // FE_LENS_COST_KRW, 기본 20
  ffmpegPath: string;       // FFMPEG_PATH, 기본 "ffmpeg"
}
```

- [ ] **Step 1: 뼈대 만들기.** `package.json`은 `"type": "module"`, `"engines": {"node": ">=22.13"}`, scripts `dev`(`tsx watch src/server.ts`), `start`(`tsx src/server.ts`), `test`(`vitest run`), `typecheck`(`tsc --noEmit`), `eval`(`tsx src/eval/run.ts`). 의존성: `zod`(4 버전), `sharp`, `hono`, `@hono/node-server`. 개발 의존성: `typescript`, `tsx`, `vitest`, `@types/node`. `tsconfig.json`은 `strict`, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`. `.gitignore`에 `node_modules`, `.env`, `data/`, `eval/samples/`, `eval/runs/`. `.env.example`에 위 Config의 모든 환경 변수 이름과 기본값.

- [ ] **Step 2: 실패하는 테스트 쓰기**

```ts
// tests/config.test.ts
import { loadConfig } from "../src/config.js";
test("기본값", () => {
  const c = loadConfig({});
  expect(c.model).toBeNull();
  expect(c.effort).toBeNull();
  expect(c.openRouterBase).toBe("https://openrouter.ai/api/v1");
  expect(c.imageSearch).toBe("none");
  expect(c.dailyLimit).toBe(30);
  expect(c.verifyMax).toBe(12);
  expect(c.frameCount).toBe(4);
  expect(c.timeoutMs).toBe(30000);
  expect(c.naverApiBase).toBe("https://openapi.naver.com");
});
test("환경 변수로 덮어쓰기", () => {
  const c = loadConfig({ FE_MODEL: "vendor/model-a", FE_MODEL_VERIFY: "vendor/model-b", FE_IMAGE_SEARCH: "lens", FE_DAILY_LIMIT: "5" });
  expect(c.model).toBe("vendor/model-a");
  expect(c.modelVerify).toBe("vendor/model-b");
  expect(c.modelRecognize).toBeNull();
  expect(c.imageSearch).toBe("lens");
  expect(c.dailyLimit).toBe(5);
});
test("잘못된 값은 오류", () => {
  expect(() => loadConfig({ FE_IMAGE_SEARCH: "bing" })).toThrow(/FE_IMAGE_SEARCH/);
  expect(() => loadConfig({ FE_DAILY_LIMIT: "abc" })).toThrow(/FE_DAILY_LIMIT/);
});
```

- [ ] **Step 3: 실패 확인.** Run: `npm install && npx vitest run tests/config.test.ts` → FAIL (`loadConfig` 없음)
- [ ] **Step 4: `src/types.ts`와 `loadConfig` 구현.** zod로 검증하고 오류 메시지에 변수 이름을 넣는다.
- [ ] **Step 5: 통과 확인.** Run: `npx vitest run tests/config.test.ts && npm run typecheck` → PASS, 타입 오류 0
- [ ] **Step 6: Commit** `git add -A && git commit -m "Scaffold project, config and shared types"`

---

### Task 2: AI 호출 래퍼 (OpenRouter)

**Files:**
- Create: `src/llm/client.ts`
- Test: `tests/llm/client.test.ts`

**Interfaces:**
- Consumes: `Config`
- Produces:

```ts
export type LlmStep = "recognize" | "verify" | "followup";
export type LlmContent =
  | { type: "text"; text: string }
  | { type: "image"; jpeg: Buffer };
export interface LlmCall<T> { step: LlmStep; system: string; content: LlmContent[]; schema: z.ZodType<T>; schemaName: string; maxTokens?: number } // 기본 4000
export interface LlmResult<T> { data: T; costKrw: number; ms: number; model: string }
export interface Llm { call<T>(req: LlmCall<T>): Promise<LlmResult<T>> }
export class LlmOutputError extends Error {}   // 응답이 비었거나 JSON이 아니거나 스키마에 안 맞음
export class LlmApiError extends Error { status: number }
export interface ModelOverride { model?: string; recognize?: string; verify?: string; followup?: string }
export function resolveModel(config: Config, step: LlmStep, override?: ModelOverride): string; // 못 정하면 변수 이름을 담은 오류
export function createLlm(config: Config, override?: ModelOverride, fetchFn?: typeof fetch): Llm;
export function extractJson(text: string): unknown; // 코드 울타리를 벗기고 첫 `{`부터 마지막 `}`까지를 파싱. 실패하면 LlmOutputError
```

- 모델 결정 순서: `override[step]` → `override.model` → `config.model{Step}` → `config.model`. 모두 없으면 오류(`FE_MODEL`을 메시지에 넣는다).
- 요청: `POST {openRouterBase}/chat/completions`, 헤더 `Authorization: Bearer {openRouterApiKey}`, `Content-Type: application/json`. 본문:

```json
{ "model": "...", "max_tokens": 4000,
  "messages": [ { "role": "system", "content": "<system>\n\n<스키마 안내>" },
                { "role": "user", "content": [ { "type": "text", "text": "..." },
                    { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,..." } } ] } ],
  "response_format": { "type": "json_schema", "json_schema": { "name": "<schemaName>", "strict": true, "schema": { } } },
  "usage": { "include": true } }
```

- `schema`는 `z.toJSONSchema(schema)`로 만든다. 스키마 안내는 "아래 JSON 스키마에 맞는 JSON 하나만 답한다"는 문장과 스키마 본문이다. 구조화 출력을 지원하지 않는 모델에서도 돌아가게 하려는 것이다.
- `config.effort`가 있으면 본문에 `"reasoning": { "effort": ... }`를 넣고, 없으면 넣지 않는다.
- 응답 처리: `choices[0].message.content`를 `extractJson`으로 파싱하고 zod로 검증한다. 실패하면 `LlmOutputError`. 비용은 `usage.cost`(달러)가 숫자면 `× krwPerUsd`, 없으면 0. `model`은 응답의 `model`(없으면 요청한 모델).
- 상태 코드 400 또는 404면 `response_format`을 뺀 본문으로 **한 번만** 다시 보낸다(구조화 출력 미지원 모델 대비). 그래도 200이 아니거나 다른 상태 코드면 `LlmApiError`.
- 요청 제한 시간은 두지 않는다(엔진의 30초 제한이 전체를 덮는다). `openRouterApiKey`가 없으면 호출 시 오류.
- 스키마를 쓰는 쪽(Task 4, 7, 11)은 선택 값 대신 `nullable`을 쓴다(엄격 모드는 모든 필드가 필수).

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// tests/llm/client.test.ts  (fakeFetch는 준비된 Response를 차례로 돌려주는 vi.fn)
const ok = (content: string, extra = {}) => new Response(JSON.stringify({ model: "vendor/model-a",
  choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.01 }, ...extra }));
test("모델 결정 순서", () => {
  const cfg = loadConfig({ FE_MODEL: "a", FE_MODEL_VERIFY: "b" });
  expect(resolveModel(cfg, "recognize")).toBe("a");
  expect(resolveModel(cfg, "verify")).toBe("b");
  expect(resolveModel(cfg, "verify", { model: "c" })).toBe("c");
  expect(resolveModel(cfg, "verify", { model: "c", verify: "d" })).toBe("d");
  expect(() => resolveModel(loadConfig({}), "recognize")).toThrow(/FE_MODEL/);
});
test("구조화 출력, 비용, 모델을 돌려준다", async () => {
  const f = vi.fn().mockResolvedValue(ok('{"n":1}'));
  const llm = createLlm(loadConfig({ FE_MODEL: "vendor/model-a", OPENROUTER_API_KEY: "k" }), undefined, f);
  const r = await llm.call({ step: "recognize", system: "s", content: [{ type: "text", text: "t" }, { type: "image", jpeg: Buffer.from("x") }],
    schema: z.object({ n: z.number() }), schemaName: "test" });
  expect(r.data).toEqual({ n: 1 });
  expect(r.costKrw).toBeCloseTo(14);         // 0.01달러 × 1400
  expect(r.model).toBe("vendor/model-a");
  const [url, init] = f.mock.calls[0]; const body = JSON.parse(init.body);
  expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(init.headers.Authorization).toBe("Bearer k");
  expect(body.model).toBe("vendor/model-a");
  expect(body.response_format.type).toBe("json_schema");
  expect(body.response_format.json_schema).toMatchObject({ name: "test", strict: true });
  expect(body.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + Buffer.from("x").toString("base64") } });
  expect(body.reasoning).toBeUndefined();
});
test("FE_EFFORT가 있으면 reasoning을 보낸다", async () => { /* FE_EFFORT=low → body.reasoning 은 {effort:"low"} */ });
test("코드 울타리로 감싼 JSON도 읽는다", async () => { /* content '```json\n{"n":2}\n```' → data {n:2} */ });
test("스키마에 안 맞으면 LlmOutputError", async () => { /* content '{"n":"x"}' → rejects.toThrow(LlmOutputError) */ });
test("JSON이 아니면 LlmOutputError", async () => {});
test("400이면 response_format 없이 한 번 다시 보낸다", async () => {
  const f = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 400 })).mockResolvedValueOnce(ok('{"n":3}'));
  // 결과 data {n:3}, f 호출 2번, 두 번째 본문에 response_format 없음
});
test("다시 보내도 실패하면 LlmApiError", async () => { /* 400, 400 → rejects.toThrow(LlmApiError), 호출 2번 */ });
test("500은 다시 보내지 않고 LlmApiError", async () => { /* 호출 1번, error.status 500 */ });
test("usage.cost가 없으면 비용 0", async () => {});
test("키가 없으면 오류", async () => { /* OPENROUTER_API_KEY 없음 → rejects.toThrow(/OPENROUTER_API_KEY/) */ });
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/llm/client.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/llm/client.test.ts && npm run typecheck` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add OpenRouter call wrapper with structured output and cost"`

---

### Task 3: 이미지와 영상 다루기

**Files:**
- Create: `src/media/image.ts`, `src/media/frames.ts`
- Test: `tests/media/image.test.ts`, `tests/media/frames.test.ts`

**Interfaces:**
- Produces:

```ts
// image.ts
export class UnreadableMediaError extends Error {}
export function normalizeImage(data: Buffer): Promise<Buffer>;   // JPEG, 긴 변 1568px 이하, EXIF 회전 반영
export function clampBox(box: Box): Box;                         // 0~1로 맞춤. 넓이 0이면 {x:0,y:0,w:1,h:1}
export function cropBox(jpeg: Buffer, box: Box): Promise<Buffer>; // clampBox 후 사방으로 이미지 변 길이의 5%만큼 넓혀(이미지 밖은 잘라 냄) 자름
export function thumbnail(data: Buffer): Promise<Buffer>;        // JPEG, 긴 변 512px 이하
// frames.ts
export function extractFrames(videoPath: string, count: number, ffmpegPath: string): Promise<Buffer[]>;
```

- `extractFrames`: 영상 길이 `d`를 구해 `(i + 0.5) / count * d` 시점(i = 0…count-1)의 장면을 뽑고 `normalizeImage`를 거친다. 길이를 못 구하거나 ffmpeg가 실패하면 `UnreadableMediaError`.
- `normalizeImage`, `thumbnail`은 sharp가 못 읽는 입력에 `UnreadableMediaError`를 던진다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// tests/media/image.test.ts  (입력은 sharp로 만든 단색 이미지)
test("normalizeImage는 긴 변을 1568로 줄인다", async () => {
  const big = await sharp({ create: { width: 4000, height: 2000, channels: 3, background: "#888" } }).png().toBuffer();
  const meta = await sharp(await normalizeImage(big)).metadata();
  expect(meta.format).toBe("jpeg"); expect(meta.width).toBe(1568); expect(meta.height).toBe(784);
});
test("깨진 입력은 UnreadableMediaError", async () => {
  await expect(normalizeImage(Buffer.from("not an image"))).rejects.toThrow(UnreadableMediaError);
});
test("clampBox", () => {
  expect(clampBox({ x: -0.2, y: 0.5, w: 0.6, h: 0.9 })).toEqual({ x: 0, y: 0.5, w: 0.4, h: 0.5 });
  expect(clampBox({ x: 0.5, y: 0.5, w: 0, h: 0.3 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  expect(clampBox({ x: 2, y: 2, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
});
test("cropBox는 5% 여유를 두고 자른다", async () => {
  // 1000x1000 입력, box {x:0.2,y:0.2,w:0.4,h:0.4} → 결과 500x500 (150~650)
});
test("thumbnail은 긴 변 512 이하", async () => {});

// tests/media/frames.test.ts
test("4장을 뽑는다", async () => {
  // beforeAll: ffmpeg -f lavfi -i testsrc=duration=4:size=320x240:rate=10 으로 임시 mp4 생성
  const frames = await extractFrames(tmpVideo, 4, "ffmpeg");
  expect(frames).toHaveLength(4);
  expect((await sharp(frames[0]).metadata()).format).toBe("jpeg");
});
test("영상이 아닌 파일은 UnreadableMediaError", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/media` → FAIL
- [ ] **Step 3: 구현.** ffmpeg는 `node:child_process`의 `execFile`로 부른다(셸 문자열 금지).
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/media` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add image normalization, cropping and video frame extraction"`

---

### Task 4: 옷 인식 (F2)

**Files:**
- Create: `src/recognize/recognize.ts`
- Test: `tests/recognize/recognize.test.ts`

**Interfaces:**
- Consumes: `Llm`, `Item`, `Recognition`, `clampBox`
- Produces:

```ts
export interface RecognizeInput { frames: Buffer[]; caption?: string; text?: string }
export function recognize(input: RecognizeInput, llm: Llm): Promise<{ recognition: Recognition; costKrw: number }>;
export function pickTarget(items: Item[], userTargetIndex: number | null): string | null;
```

- AI에게 요청하는 출력: `{ items: [...Item에서 id를 뺀 필드], userTargetIndex: number | null, maxPrice: number | null, minPrice: number | null, color: string | null }`. 코드가 순서대로 `id = "item" + (i+1)`을 붙이고, `box`는 `clampBox`를 거치고, `label`은 20자로 자르고, `queries`는 앞에서 3개만 쓴다. `frameIndex`가 범위를 벗어나면 0으로 한다.
- `pickTarget` 규칙: ① `userTargetIndex`가 유효하면 그 품목. ② 아니면 `scope === "in"` 중 `prominence`가 가장 작은 품목. ③ `in`이 없으면 전체 중 `prominence`가 가장 작은 품목. ④ 품목이 없으면 null.
- 지시문에 반드시 들어갈 내용(문장은 구현자가 쓴다): 장면마다 "장면 0", "장면 1" 글 블록을 이미지 앞에 둔다. 찾을 만한 물건(옷, 신발, 가방, 액세서리, 가구, 소품, 화장품 등)을 모두 나열한다. `scope`는 옷·신발·가방·액세서리면 `in`, 그 외는 `out`. 사람이 누구인지는 추측하지 않고 쓰지 않는다. `brand`와 `productName`은 캡션이나 로고에 근거가 있을 때만 채우고 추측하지 않는다. `queries`는 한국 쇼핑몰에서 쓸 한국어 검색어다. 사용자 글이 특정 품목을 가리키면 `userTargetIndex`에 넣고, 가격이나 색 조건이 있으면 해당 필드에 넣는다. 찾을 물건이 없으면 `items`를 비운다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// 가짜 llm: call이 미리 정한 data를 돌려준다. item(over)는 기본 품목을 만드는 도우미.
test("말없이 공유하면 범위 안에서 가장 눈에 띄는 품목", () => {
  const items = [item({ id: "item1", scope: "out", prominence: 1 }), item({ id: "item2", scope: "in", prominence: 3 }),
                 item({ id: "item3", scope: "in", prominence: 2 })];
  expect(pickTarget(items, null)).toBe("item3");
});
test("사용자가 지목하면 범위 밖이어도 그 품목", () => { expect(pickTarget(items, 0)).toBe("item1"); });
test("범위 안 품목이 없으면 전체에서 가장 눈에 띄는 품목", () => {});
test("품목이 없으면 null", () => { expect(pickTarget([], null)).toBeNull(); });
test("잘못된 지목 번호는 무시", () => { expect(pickTarget(items, 9)).toBe("item3"); });
test("recognize는 id를 붙이고 값을 다듬는다", async () => {
  // llm data: items 2개 (label 25자, box {x:-1,y:0,w:3,h:1}, queries 5개, frameIndex 7), maxPrice 50000
  const { recognition } = await recognize({ frames: [jpeg], text: "5만원 이하" }, fakeLlm);
  expect(recognition.items.map(i => i.id)).toEqual(["item1", "item2"]);
  expect(recognition.items[0].label.length).toBeLessThanOrEqual(20);
  expect(recognition.items[0].box).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  expect(recognition.items[0].queries).toHaveLength(3);
  expect(recognition.items[0].frameIndex).toBe(0);
  expect(recognition.constraints).toEqual({ maxPrice: 50000 });
});
test("llm에 장면 수만큼 이미지와 캡션, 사용자 글이 들어간다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/recognize` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/recognize` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add item recognition and target selection"`

---

### Task 5: 검색 수단 (네이버 쇼핑, 이미지 검색 2종)

**Files:**
- Create: `src/search/malls.ts`, `src/search/naver.ts`, `src/search/imageSearch.ts`
- Test: `tests/search/malls.test.ts`, `tests/search/naver.test.ts`, `tests/search/imageSearch.test.ts`

**Interfaces:**
- Consumes: `Product`, `ImageMatch`, `ShoppingProvider`, `ImageSearchProvider`, `Config`
- Produces:

```ts
// malls.ts
export function isTargetMall(mall: string, brand: string | null): boolean;
export function isCoupang(mall: string): boolean;
export function isExcluded(p: { title: string; mall: string }): boolean;
// naver.ts
export type FetchLike = typeof fetch;
export function createNaverProvider(config: Config, fetchFn?: FetchLike): ShoppingProvider; // name "naver"
// imageSearch.ts
export function createVisionProvider(apiKey: string, fetchFn?: FetchLike): ImageSearchProvider; // name "vision", costKrw 5
export function createLensProvider(apiKey: string, publish: (jpeg: Buffer) => Promise<string>, costKrw: number, fetchFn?: FetchLike): ImageSearchProvider; // name "lens"
export function titleToQuery(pageTitle: string): string;
```

- `isTargetMall`: 쇼핑몰 이름을 소문자로 바꾸고 공백을 뺀 뒤 `29cm`, `w컨셉`, `wconcept`, `무신사`, `musinsa`, `에이블리`, `ably`, `지그재그`, `zigzag` 중 하나를 포함하면 true. `brand`가 있고 쇼핑몰 이름이 브랜드 이름을 포함해도 true(자사몰).
- `isCoupang`: 이름에 `쿠팡` 또는 `coupang` 포함.
- `isExcluded`: 제목이나 쇼핑몰 이름에 `해외`, `직구`, `구매대행`, `중고`가 있거나, 쇼핑몰이 `번개장터`, `당근`, `중고나라`면 true.
- 네이버: `GET {naverApiBase}/v1/search/shop.json?query=&display={limit}&sort=sim`, 헤더 `X-Naver-Client-Id`, `X-Naver-Client-Secret`. 응답 `items[]`의 `title`(HTML 태그와 엔티티 제거), `link`, `image`, `lprice`(숫자로), `mallName`, `productId`, `productType`, `brand`를 쓴다. `productType`이 4 이상(중고, 단종, 판매 예정)이거나 가격이 0이거나 `isExcluded`면 뺀다. `key`는 `naver:{productId}`. 응답이 200이 아니면 상태 코드를 담은 오류를 던진다. 요청 제한 시간 5초.
- Vision: `POST https://vision.googleapis.com/v1/images:annotate?key=…`, 본문 `{requests:[{image:{content: base64}, features:[{type:"WEB_DETECTION", maxResults: 10}]}]}`. `responses[0].webDetection.pagesWithMatchingImages[]`를 `ImageMatch`로 바꾼다(`pageUrl` = `url`, `pageTitle` = 태그를 뺀 `pageTitle`, `imageUrl` = 첫 `fullMatchingImages` 또는 `partialMatchingImages`의 `url`, `price` null, `source` = URL의 호스트).
- Lens(SerpApi): `publish(jpeg)`로 공개 주소를 받아 `GET https://serpapi.com/search.json?engine=google_lens&url=…&hl=ko&country=kr&api_key=…`. `visual_matches[]`를 `ImageMatch`로 바꾼다(`link`, `title`, `thumbnail`, `source`, 그리고 `price.currency`가 `₩` 또는 `KRW`일 때만 `price.extracted_value`). 응답 형태는 첫 실제 호출 때 대조해 맞춘다. 모든 필드를 선택 값으로 읽고 `link`와 `title`이 없는 항목은 버린다.
- `titleToQuery`: 대괄호와 소괄호 안 내용을 지우고, ` | `, ` - `, ` : `로 나눈 조각 중 가장 긴 것을 고르고, 공백을 정리해 40자로 자른다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// tests/search/malls.test.ts
test("타겟 쇼핑몰", () => {
  expect(isTargetMall("29CM", null)).toBe(true);
  expect(isTargetMall("W컨셉", null)).toBe(true);
  expect(isTargetMall("MUSINSA", null)).toBe(true);
  expect(isTargetMall("마르디 메크르디 공식몰", "마르디 메크르디")).toBe(true);
  expect(isTargetMall("쿠팡", null)).toBe(false);
});
test("제외 규칙", () => {
  expect(isExcluded({ title: "[해외] 울 코트", mall: "A" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "번개장터" })).toBe(true);
  expect(isExcluded({ title: "울 코트", mall: "무신사" })).toBe(false);
});
// tests/search/naver.test.ts  (fetchFn은 고정 JSON을 돌려주는 가짜)
test("응답을 Product로 바꾸고 걸러 낸다", async () => {
  // items: ① 정상 {title:"<b>울</b> 코트 &amp; 머플러", lprice:"89000", mallName:"무신사", productId:"1", productType:"2", brand:"A"}
  //        ② productType "5"  ③ 제목 "해외직구 코트"  ④ lprice "0"
  const out = await createNaverProvider(cfg, fakeFetch).search("울 코트", 20);
  expect(out).toEqual([{ key: "naver:1", title: "울 코트 & 머플러", brand: "A", mall: "무신사", price: 89000,
    link: expect.any(String), imageUrl: expect.any(String), provider: "naver" }]);
});
test("요청 주소와 헤더", async () => { /* url에 query=…, display=20, sort=sim. 헤더 2개 */ });
test("빈 brand는 null", async () => {});
test("200이 아니면 오류", async () => { await expect(p.search("x", 20)).rejects.toThrow(/429/); });
// tests/search/imageSearch.test.ts
test("titleToQuery", () => {
  expect(titleToQuery("[무신사] 브랜드A 울 하프코트 베이지 - 사이즈 & 후기 | 무신사")).toBe("브랜드A 울 하프코트 베이지");
  expect(titleToQuery("가".repeat(60)).length).toBe(40);
});
test("vision 응답 변환", async () => { /* pagesWithMatchingImages 2개 → ImageMatch 2개, price null */ });
test("lens는 원화 가격만 싣는다", async () => { /* currency "$" → price null, "₩" → extracted_value */ });
test("lens는 publish가 준 주소를 url로 보낸다", async () => {});
test("link 없는 항목은 버린다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/search` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/search` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add Naver shopping and image search providers"`

---

### Task 6: 후보 모으기 (F3 앞부분)

**Files:**
- Create: `src/search/gather.ts`
- Test: `tests/search/gather.test.ts`

**Interfaces:**
- Consumes: `Item`, `Constraints`, `Candidate`, `ShoppingProvider`, `ImageSearchProvider`, `titleToQuery`, `isExcluded`
- Produces:

```ts
export interface GatherDeps { shopping: ShoppingProvider[]; imageSearch: ImageSearchProvider | null; verifyMax: number }
export interface GatherResult { candidates: Candidate[]; imageMatches: ImageMatch[]; warnings: string[]; costKrw: number }
export function gather(target: Item, crop: Buffer, constraints: Constraints, queriesOverride: string[] | null, deps: GatherDeps): Promise<GatherResult>;
```

동작(세 갈래를 동시에 돌린다):

1. **브랜드 단서:** `target.brand`가 있으면 검색어 `"{brand} {productName ?? category}"`를 모든 쇼핑 수단에 넣는다(각 20개). 근거 `brand_clue`.
2. **키워드:** `queriesOverride ?? target.queries` 각각을 모든 쇼핑 수단에 넣는다(각 20개). 근거 `keyword`.
3. **이미지 검색:** 수단이 있으면 `crop`으로 검색한다. 결과 중 앞 3개의 `titleToQuery(pageTitle)`를 쇼핑 검색에 넣는다(각 10개, 근거 `image_match`). 또 `price`, `imageUrl`, `source`가 모두 있는 결과는 그대로 후보가 된다(`key` = `pageUrl`, `mall` = `source`, `provider` = 수단 이름, 근거 `image_match`).
4. 합친 뒤: `isExcluded` 제거, `constraints.maxPrice`와 `minPrice` 적용, `key`로 중복을 합치며 근거를 합집합으로 만든다.
5. `verifyMax`개로 줄인다: 근거에 `brand_clue`나 `image_match`가 있는 후보를 먼저 최대 `verifyMax / 2`개, 나머지 자리는 키워드 검색어별 결과를 한 개씩 돌아가며 채운다.
6. 개별 검색 실패는 잡아서 `warnings`에 `"{수단}:{검색어}: {메시지}"`로 남기고 계속한다. `costKrw`는 이미지 검색을 실제로 호출했을 때 그 수단의 `costKrw`.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// 가짜 쇼핑 수단: 검색어 → Product[] 표. 가짜 이미지 검색: 고정 ImageMatch[].
test("브랜드 단서, 키워드, 이미지 검색 근거가 붙는다", async () => {
  // 같은 key "naver:1"이 브랜드 검색과 키워드 검색 양쪽에서 나옴
  const r = await gather(target({ brand: "A", productName: "하프코트", queries: ["베이지 울 코트"] }), crop, {}, null, deps);
  expect(r.candidates.find(c => c.key === "naver:1")!.evidence.sort()).toEqual(["brand_clue", "keyword"]);
  expect(r.candidates.find(c => c.key === "naver:9")!.evidence).toEqual(["image_match"]);
});
test("가격이 있는 이미지 검색 결과는 바로 후보가 된다", async () => {
  // ImageMatch {pageUrl:"https://shop/x", pageTitle:"코트", imageUrl:"https://i/x.jpg", price:120000, source:"29CM"}
  expect(r.candidates).toContainEqual(expect.objectContaining({ key: "https://shop/x", mall: "29CM", price: 120000, provider: "lens", evidence: ["image_match"] }));
});
test("가격 조건을 적용한다", async () => { /* {maxPrice: 50000} → 모든 후보 price ≤ 50000 */ });
test("verifyMax로 줄이되 근거 있는 후보가 먼저", async () => {
  // 키워드 후보 30개 + 브랜드 후보 3개, verifyMax 12 → 길이 12, 브랜드 후보 3개 모두 포함
});
test("검색어 하나가 실패해도 나머지로 계속한다", async () => {
  // "베이지 울 코트"는 throw Error("429"), "울 하프코트"는 결과 2개
  expect(r.candidates).toHaveLength(2);
  expect(r.warnings).toEqual([expect.stringMatching(/naver:베이지 울 코트: .*429/)]);
});
test("전부 실패하면 빈 후보와 경고", async () => { expect(r.candidates).toEqual([]); expect(r.warnings.length).toBe(2); });
test("이미지 검색이 실패해도 키워드 결과는 남는다", async () => {});
test("이미지 검색 수단이 없으면 호출하지 않고 costKrw는 0", async () => {});
test("queriesOverride가 있으면 target.queries 대신 쓴다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/search/gather.test.ts` → FAIL
- [ ] **Step 3: 구현** (`Promise.allSettled`)
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/search/gather.test.ts` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add candidate gathering across search tracks"`

---

### Task 7: AI 검증 (F3 가운데)

**Files:**
- Create: `src/match/verify.ts`
- Test: `tests/match/verify.test.ts`

**Interfaces:**
- Consumes: `Llm`, `Candidate`, `Verified`, `Item`, `thumbnail`
- Produces:

```ts
export type ImageFetcher = (url: string) => Promise<Buffer>; // 제한 시간 3초
export function verify(target: Item, crop: Buffer, candidates: Candidate[], llm: Llm, fetchImage: ImageFetcher):
  Promise<{ verified: Verified[]; warnings: string[]; costKrw: number }>;
```

- 후보 사진을 동시에 내려받아 `thumbnail`로 줄인다. 실패한 후보는 빼고 `warnings`에 남긴다. 남은 후보가 0이면 AI를 부르지 않고 빈 결과를 돌려준다.
- AI 입력 순서: 원본 품목 이미지(`crop`) → 후보마다 글 블록 `"후보 {n}: {title} / {brand ?? "브랜드 없음"}"`과 사진.
- AI 출력: `{ results: [{ index: number, verdict: "same"|"similar"|"unrelated", sameColor: boolean, similarity: number }] }`.
- 후처리: 결과에 없는 후보는 `unrelated`(similarity 0). `similarity`는 0~100으로 맞춘다. **`verdict`가 `same`인데 근거에 `brand_clue`도 `image_match`도 없으면 `similar`로 내린다.**
- 지시문에 들어갈 내용: `same`은 브랜드와 모델이 같은 상품일 때만(색만 다르면 `same`에 `sameColor: false`). 브랜드 없는 옷은 같은 사진이거나 디테일이 모두 일치할 때만 `same`. 확신이 없으면 `similar`. 종류가 다르거나 닮지 않았으면 `unrelated`. 사람은 판단하지 않는다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("근거 없는 same은 similar로 내린다", async () => {
  // 후보 c1 evidence ["keyword"], c2 evidence ["brand_clue"]. llm은 둘 다 same
  const { verified } = await verify(target, crop, [c1, c2], fakeLlm, okFetch);
  expect(verified.map(v => v.verdict)).toEqual(["similar", "same"]);
});
test("사진을 못 받은 후보는 빼고 계속한다", async () => {
  // fetchImage가 c2에서 throw. llm은 후보 1개만 받는다
  expect(verified.map(v => v.key)).toEqual([c1.key]);
  expect(warnings).toHaveLength(1);
  expect(imageBlocksSentToLlm).toBe(2); // crop + c1
});
test("모든 사진이 실패하면 llm을 부르지 않는다", async () => { expect(fakeLlm.call).not.toHaveBeenCalled(); expect(verified).toEqual([]); });
test("결과에 없는 후보는 unrelated", async () => {});
test("similarity를 0~100으로 맞춘다", async () => { /* 140 → 100, -5 → 0 */ });
test("index는 llm에 보낸 순서(1부터)와 대응한다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/match/verify.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/match/verify.test.ts` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add visual verification of candidates"`

---

### Task 8: 같은 상품 선택과 가격대 3칸 (F3 끝)

**Files:**
- Create: `src/match/select.ts`
- Test: `tests/match/select.test.ts`

**Interfaces:**
- Consumes: `Verified`, `Card`, `Outcome`, `Identified`, `isTargetMall`, `isCoupang`
- Produces: `export function select(verified: Verified[], identified: Identified | null): Outcome;`

알고리즘(순수 함수):

```
pool    = verified 중 verdict !== "unrelated"
sames   = pool 중 verdict === "same"
similar = pool 중 verdict === "similar"          // 다른 판매처의 같은 상품은 카드로 쓰지 않는다

pickSame(sames):
  sameColor === true 인 것이 하나라도 있으면 그것들만 남긴다
  쿠팡이 아닌 것이 하나라도 있으면 쿠팡을 뺀다
  정렬: 타겟 쇼핑몰 먼저 → 가격 낮은 순. 첫 번째를 고른다

better(a, b): similarity 높은 쪽 → 타겟 쇼핑몰인 쪽 → 가격 낮은 쪽

pickTiers(list, n):          // list를 가격 오름차순으로 정렬한 뒤
  k = list.length; g = min(n, k)
  list를 연속한 g개 묶음으로 나눈다 (앞 묶음부터 한 개씩 더 받는다: 7개를 3묶음 → 3, 2, 2)
  첫 묶음이 아닌 묶음에서는 쿠팡 후보를 빼고 고른다 (빼고 나서 비면 그 묶음은 건너뛴다)
  묶음마다 better 기준 최고 하나를 고른다 → 가격 오름차순 목록

same 이 없을 때:
  picks = pickTiers(similar, 3)
  라벨: 3개 → budget, mid, premium / 2개 → budget, premium / 1개 → mid
  picks가 있으면 found(header = identified ? "identified_unavailable" : "similar_only")
  picks가 없으면 identified ? found(header "identified_unavailable", cards []) : no_results

same 이 있을 때:
  cheaper = similar 중 price < same.price
  picks = pickTiers(cheaper, 2); 2개 미만이면 나머지 similar에서 better 순으로 채워 최대 2개
  라벨: same.price보다 싼 것 중 가장 싼 것 budget, 그다음 mid / same.price 이상은 premium
  cards = [same(label: sameColor ? "same" : "same_other_color"), ...picks 가격 오름차순]
  found(header = same 카드의 라벨)
```

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// v(over)는 Verified를 만드는 도우미. 기본 verdict "similar", similarity 70, mall "A몰", sameColor true
test("비슷한 상품 7개 → 3칸", () => {
  const list = [10, 20, 30, 40, 50, 60, 70].map((p, i) => v({ key: "k" + i, price: p * 1000, similarity: i === 1 ? 90 : 70 }));
  const o = select(list, null);
  expect(o).toMatchObject({ kind: "found", header: "similar_only" });
  expect(o.cards.map(c => [c.label, c.candidate.price])).toEqual([["budget", 20000], ["mid", 40000], ["premium", 60000]]);
});
test("2개면 budget, premium / 1개면 mid", () => {});
test("unrelated는 카드가 되지 않는다", () => { expect(select([v({ verdict: "unrelated" })], null)).toEqual({ kind: "no_results" }); });
test("같은 상품이 있으면 맨 위, 나머지는 더 싼 대체품", () => {
  const o = select([v({ key: "s", verdict: "same", price: 200000 }), v({ key: "a", price: 40000 }), v({ key: "b", price: 90000 }),
                    v({ key: "c", price: 300000 })], null);
  expect(o.header).toBe("same");
  expect(o.cards.map(c => [c.label, c.candidate.key])).toEqual([["same", "s"], ["budget", "a"], ["mid", "b"]]);
});
test("더 싼 대체품이 모자라면 비싼 것으로 채우고 premium 라벨", () => {
  // same 50000, similar: 30000, 80000 → [same, budget(30000), premium(80000)]
});
test("같은 상품 판매처가 여럿이면 타겟 쇼핑몰의 최저가 하나", () => {
  // same 3개: A몰 180000, 무신사 195000, 29CM 190000 → 29CM 선택. 나머지 same은 카드에 없음
});
test("색만 다른 같은 상품", () => { /* same 하나, sameColor false → header "same_other_color", 라벨 "same_other_color" */ });
test("같은 색이 있으면 다른 색보다 우선", () => {});
test("쿠팡은 가장 싼 칸에서만", () => {
  // similar: 쿠팡 10000(sim 60), A 20000, 쿠팡 50000(sim 99), B 55000(sim 60), C 90000 → mid 칸은 B, 쿠팡 50000 아님
});
test("같은 상품이 쿠팡과 다른 곳에 있으면 다른 곳", () => {});
test("브랜드와 상품명은 알지만 살 곳이 없음", () => {
  expect(select([v({ price: 30000 })], { brand: "A", productName: "하프코트" })).toMatchObject({ header: "identified_unavailable", identified: { brand: "A" } });
  expect(select([], { brand: "A", productName: "하프코트" })).toMatchObject({ kind: "found", header: "identified_unavailable", cards: [] });
});
test("빈 입력은 no_results", () => { expect(select([], null)).toEqual({ kind: "no_results" }); });
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/match/select.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/match/select.test.ts` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add same-product pick and price tier selection"`

---

### Task 9: 문구, 제휴 링크 틀, 답장 구성 (F4, F6)

**Files:**
- Create: `src/reply/messages.ts`, `src/reply/compose.ts`, `src/affiliate/converters.ts`
- Test: `tests/reply/compose.test.ts`, `tests/affiliate/converters.test.ts`

**Interfaces:**
- Consumes: `Outcome`, `Card`, `Item`, `OutMessage`, `Candidate`
- Produces:

```ts
// messages.ts — 글자 그대로
export const MSG = {
  help: '안녕하세요! 인스타에서 본 옷을 찾아 드리는 봇이에요 👗 마음에 드는 릴스나 게시물을 저한테 공유해 주세요. "이 코트 찾아줘"처럼 한마디 붙이면 더 정확해요.',
  ack: "찾는 중이에요 👀",
  same: "찾았어요! 같은 상품이에요 ✨",
  sameOtherColor: "찾았어요! 같은 상품인데 색이 달라요.",
  identifiedUnavailable: (brand: string, name: string) => `이 옷은 ${brand}의 ${name}예요. 지금 살 수 있는 곳은 못 찾아서, 비슷한 상품을 골랐어요.`,
  identifiedOnly: (brand: string, name: string) => `이 옷은 ${brand}의 ${name}예요. 지금 살 수 있는 곳은 못 찾았어요.`,
  similarOnly: "똑같은 건 못 찾았지만, 비슷한 상품을 가격대별로 골랐어요.",
  others: "다른 옷도 찾아드릴까요?",
  outOfScope: "이런 물건은 아직 옷만큼 정확하지 않을 수 있어요.",
  noItems: "옷을 못 찾았어요 😢 옷이 잘 보이는 장면을 캡처해서 보내 주세요.",
  unsupported: "이 콘텐츠는 제가 볼 수 없어요. 화면을 캡처해서 사진으로 보내 주세요.",
  noResults: "비슷한 상품을 찾지 못했어요. 다른 장면이나 다른 옷으로 다시 보내 주세요.",
  error: "지금 찾는 데 문제가 생겼어요. 잠시 후 다시 공유해 주세요.",
  dailyLimit: "오늘은 여기까지 찾아드릴 수 있어요. 내일 다시 만나요!",
  disclosureGeneral: "이 메시지에는 제휴 링크가 포함되어 있으며, 구매 시 일정 수수료를 받을 수 있어요.",
  disclosureCoupang: "이 메시지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.",
} as const;
// converters.ts
export interface LinkConverter { name: string; disclosure: "general" | "coupang"; matches(c: Candidate): boolean; convert(url: string): Promise<string> }
export function applyConverters(cards: Card[], converters: LinkConverter[]): Promise<Card[]>;
// compose.ts
export function compose(outcome: Outcome, target: Item, otherItems: Item[]): OutMessage[];
export function renderText(messages: OutMessage[]): string; // 카드 전송 실패 시 쓸 글 버전
```

- `identifiedOnly`는 기획서에 없는 문구다. 브랜드와 상품명은 알아냈는데 비슷한 상품도 없을 때 쓴다(계획에서 추가).
- `applyConverters`: 카드마다 처음 `matches`되는 변환기로 `candidate.link`를 바꾸고 `affiliate`에 그 `disclosure`를 넣는다. 변환이 실패하면 원래 링크를 그대로 두고 `affiliate`를 붙이지 않는다. 1단계에서 엔진에 넘기는 변환기 목록은 빈 배열이다.
- `compose` 결과 순서:
  1. 머리말 글. `header`에 따라 `same` / `sameOtherColor` / `similarOnly` / `identifiedUnavailable`(카드 0장이면 `identifiedOnly`). `target.scope === "out"`이면 줄을 바꿔 `outOfScope`를 덧붙인다. `no_results`면 `noResults` 한 줄이 전부이고 2, 3은 없다.
  2. 카드 메시지(카드가 있을 때만). 제목 = `[라벨] ` + (브랜드가 있고 제목에 브랜드가 없으면 브랜드 + 공백) + 상품 제목, 80자를 넘으면 79자 + `…`. 라벨 글자: `[같은 상품]`, `[같은 상품·다른 색]`, `[가성비]`, `[중간]`, `[프리미엄]`. 부제 = `89,000원 · 무신사`. 버튼 글자 `보러가기`.
  3. 제휴 고지 글(카드에 `affiliate`가 하나라도 있을 때만). `coupang`이 하나라도 있으면 `disclosureCoupang`, 아니면 `disclosureGeneral`.
  4. `otherItems`가 있으면 `others` 글에 빠른 답장을 붙인다. `prominence` 순, 최대 13개, `title` = `label`(20자 이내), `payload` = `item:{id}`. 이 메시지는 `no_results`일 때도 붙인다.
- `renderText`: 글 메시지는 그대로, 카드는 `제목\n부제\n주소`로 풀어 빈 줄로 잇는다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("같은 상품 답장의 구성", () => {
  const out = compose(foundSame, coat, [slacks, bag]);
  expect(out[0]).toEqual({ type: "text", text: "찾았어요! 같은 상품이에요 ✨" });
  expect(out[1].type).toBe("cards");
  expect(out[1].cards[0]).toEqual({ title: "[같은 상품] 브랜드A 울 하프코트", subtitle: "219,000원 · 29CM",
    imageUrl: expect.any(String), buttonTitle: "보러가기", url: expect.any(String) });
  expect(out[2]).toEqual({ type: "text", text: "다른 옷도 찾아드릴까요?",
    quickReplies: [{ title: "슬랙스", payload: "item:item2" }, { title: "가방", payload: "item:item3" }] });
  expect(out).toHaveLength(3); // 제휴 카드가 없으므로 고지 없음
});
test("제휴 카드가 있으면 고지가 붙는다", () => { /* affiliate "general" → out에 disclosureGeneral 글 */ });
test("쿠팡 제휴가 섞이면 쿠팡 문구", () => {});
test("범위 밖 물건이면 머리말에 안내가 덧붙는다", () => {
  expect(compose(similarOnly, sofa /* scope out */, [])[0].text)
    .toBe("똑같은 건 못 찾았지만, 비슷한 상품을 가격대별로 골랐어요.\n이런 물건은 아직 옷만큼 정확하지 않을 수 있어요.");
});
test("결과 없음", () => { expect(compose({ kind: "no_results" }, coat, [])).toEqual([{ type: "text", text: MSG.noResults }]); });
test("살 곳 없음: 카드가 있을 때와 없을 때 문구", () => {
  // cards 1장 → "이 옷은 A의 하프코트예요. 지금 살 수 있는 곳은 못 찾아서, 비슷한 상품을 골랐어요."
  // cards 0장 → "이 옷은 A의 하프코트예요. 지금 살 수 있는 곳은 못 찾았어요." 이고 카드 메시지 없음
});
test("제목은 80자, 버튼은 13개와 20자로 제한", () => {});
test("제목에 이미 브랜드가 있으면 다시 붙이지 않는다", () => {});
test("renderText", () => { /* 카드가 '제목\n부제\n주소'로 풀린다 */ });
// tests/affiliate/converters.test.ts
test("맞는 변환기가 링크를 바꾸고 affiliate를 붙인다", async () => {});
test("변환기가 없으면 그대로", async () => { expect(await applyConverters(cards, [])).toEqual(cards); });
test("변환 실패 시 원래 링크, affiliate 없음", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/reply tests/affiliate` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/reply tests/affiliate` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add reply copy, composer and affiliate converter slot"`

---

### Task 10: 저장소 (대화 기억, 기록, 하루 한도)

**Files:**
- Create: `src/store/db.ts`
- Test: `tests/store/db.test.ts`

**Interfaces:**
- Consumes: `Recognition`, `Constraints`, `Trace`
- Produces:

```ts
export interface ConversationState {
  requestId: string; recognition: Recognition; targetId: string; constraints: Constraints;
  framePaths: string[];          // dataDir/media/<requestId>/frame-<n>.jpg
  lastCardPrices: number[]; updatedAt: number; // ms
}
export interface RequestRecord {
  id: string; userId: string; createdAt: number; kind: string; text: string | null;
  targetCategory: string | null; targetScope: string | null; sameFound: boolean; trace: Trace;
}
export interface Store {
  saveFrames(requestId: string, frames: Buffer[]): Promise<string[]>;
  loadFrames(paths: string[]): Promise<Buffer[]>;
  getConversation(userId: string, now: number): ConversationState | null; // 24시간 지난 것은 null
  putConversation(userId: string, state: ConversationState): void;
  countToday(userId: string, now: number): number;   // 한국 시간 날짜 기준, 비용이 드는 요청만
  addRecord(record: RequestRecord): void;
  listRecords(limit: number): RequestRecord[];        // 최신순
  purgeMedia(now: number, olderThanDays?: number): Promise<number>; // 기본 30일, 지운 폴더 수
  close(): void;
}
export function openStore(dataDir: string): Store;
```

- `node:sqlite`의 `DatabaseSync`를 쓴다. 파일은 `dataDir/fe.db`. 표 두 개: `conversations(user_id PK, state JSON, updated_at)`, `requests(id PK, user_id, created_at, kind, text, target_category, target_scope, same_found, trace JSON)`.
- `countToday`는 `requests`에서 그 사용자의 오늘(Asia/Seoul) 행 중 `kind`가 `help`, `limit`이 아닌 것을 센다.
- `purgeMedia`는 `dataDir/media/`, `dataDir/uploads/`, `dataDir/public-crops/` 바로 아래에서 수정 시각이 기준보다 오래된 폴더와 파일을 지운다. 대화 기억은 건드리지 않는다(이미 24시간에 만료).

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// 각 테스트는 fs.mkdtemp로 만든 임시 폴더를 쓴다
test("대화 기억은 24시간 뒤 만료", () => {
  store.putConversation("u1", state({ updatedAt: T }));
  expect(store.getConversation("u1", T + 23 * 3600_000)).not.toBeNull();
  expect(store.getConversation("u1", T + 24 * 3600_000 + 1)).toBeNull();
});
test("새 기억이 이전 기억을 덮어쓴다", () => {});
test("장면 저장과 불러오기", async () => {
  const paths = await store.saveFrames("r1", [a, b]);
  expect(paths).toHaveLength(2);
  expect(await store.loadFrames(paths)).toEqual([a, b]);
});
test("countToday는 한국 날짜 기준이고 help, limit은 세지 않는다", () => {
  // 2026-12-21 23:50 KST 기록 1개, 2026-12-22 00:10 KST 기록 1개(kind "reel"), 00:20 KST kind "help" 1개
  expect(store.countToday("u1", Date.parse("2026-12-22T00:30:00+09:00"))).toBe(1);
});
test("기록은 최신순으로 나온다", () => {});
test("purgeMedia는 30일 지난 폴더만 지운다", async () => { /* utimes로 31일 전, 29일 전 폴더 → 1 반환, 29일 폴더는 남음 */ });
test("purgeMedia는 uploads와 public-crops의 오래된 파일도 지운다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/store` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/store` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add store for conversation memory, records and media cleanup"`

---

### Task 11: 후속 요청 이해 (F5)

**Files:**
- Create: `src/followup/interpret.ts`
- Test: `tests/followup/interpret.test.ts`

**Interfaces:**
- Consumes: `Llm`, `ConversationState`, `Constraints`, `Item`
- Produces:

```ts
export type FollowUp =
  | { intent: "help" }
  | { intent: "search"; targetId: string; constraints: Constraints; queriesOverride: string[] | null };
export function interpret(text: string, state: ConversationState, llm: Llm): Promise<{ followUp: FollowUp; costKrw: number }>;
```

- AI 입력: 사용자 글, 품목 목록(번호, `label`, `category`, `color`), 현재 대상 번호, 현재 대상의 `queries`. 이미지는 보내지 않는다.
- AI 출력: `{ intent: "refine" | "new_target" | "unrelated", targetIndex: number | null, cheaper: boolean, maxPrice: number | null, minPrice: number | null, color: string | null, queries: string[] | null }`.
- 코드의 변환 규칙:
  - `unrelated` → `{ intent: "help" }`.
  - `new_target`이고 `targetIndex`가 유효 → 그 품목, 조건은 `{}`에 이번 가격과 색 조건만 반영, `queriesOverride`는 null. `targetIndex`가 무효면 `help`.
  - `refine` → 대상은 `state.targetId`, 조건은 `state.constraints`에 이번 값을 덮어쓴다. `cheaper`가 true이고 `maxPrice`가 null이며 `state.lastCardPrices`가 비어 있지 않으면 `maxPrice = min(lastCardPrices) - 1`. `color`가 있으면 `queriesOverride`는 AI가 준 `queries`(없거나 비면 null), `color`가 없으면 null.
- 지시문에 들어갈 내용: 옷 찾기와 무관한 말은 `unrelated`. "더 싼 거"류는 `cheaper`. 금액은 원 단위 숫자("5만 원" → 50000). 색을 바꾸라는 요청이면 현재 검색어의 색만 바꾼 새 검색어를 `queries`에 넣는다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("더 싼 거 → 지난 답장 최저가보다 1원 낮은 상한", async () => {
  // state.lastCardPrices [89000, 39900, 219000], llm: {intent:"refine", cheaper:true, 나머지 null}
  expect(followUp).toEqual({ intent: "search", targetId: "item1", constraints: { maxPrice: 39899 }, queriesOverride: null });
});
test("5만 원 이하 → 명시된 상한이 우선", async () => { /* llm maxPrice 50000, cheaper true → maxPrice 50000 */ });
test("바지도 → 대상이 바뀌고 이전 조건은 지워진다", async () => {
  // state.constraints {maxPrice: 30000}, llm {intent:"new_target", targetIndex:1}
  expect(followUp).toEqual({ intent: "search", targetId: "item2", constraints: {}, queriesOverride: null });
});
test("검정으로 → 색 조건과 새 검색어", async () => {
  expect(followUp).toMatchObject({ constraints: { color: "검정" }, queriesOverride: ["검정 울 하프코트"] });
});
test("무관한 말 → help", async () => {});
test("없는 품목 번호 → help", async () => {});
test("지난 카드가 없으면 cheaper는 조건을 바꾸지 않는다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/followup` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/followup` → PASS
- [ ] **Step 5: Commit** `git commit -am "Add follow-up request interpretation"`

---

### Task 12: 엔진 (전체 흐름)

**Files:**
- Create: `src/engine.ts`
- Test: `tests/engine.test.ts`

**Interfaces:**
- Consumes: Task 2~11이 만든 모든 함수와 타입
- Produces:

```ts
export interface EngineDeps {
  config: Config; llm: Llm; store: Store;   // llm은 요청마다 다른 모델을 쓸 수 있게 handle의 옵션으로도 바꿀 수 있다
  shopping: ShoppingProvider[]; imageSearch: ImageSearchProvider | null;
  converters: LinkConverter[]; fetchImage: ImageFetcher;
  now?: () => number; newId?: () => string;
}
export interface HandleOptions { send?: (m: OutMessage) => Promise<void>; llm?: Llm } // llm을 주면 이 요청만 그 llm을 쓴다
export interface Engine { handle(req: EngineRequest, opts?: HandleOptions): Promise<EngineResult> }
export function createEngine(deps: EngineDeps): Engine;
```

흐름:

```
handle(req):
  unsupported                → [MSG.unsupported], 기록 kind "unsupported"
  text, 기억 없음(또는 만료)   → [MSG.help], 기록 kind "help"
  button, 기억 없음 또는 모르는 itemId → [MSG.help], 기록 kind "help"
  그 외(비용이 드는 요청):
    countToday ≥ dailyLimit   → [MSG.dailyLimit], 기록 kind "limit"
    send(MSG.ack)             ← 다른 작업보다 먼저
    media:
      장면 = image면 [normalizeImage], video면 extractFrames(frameCount)
             UnreadableMediaError → [ack, MSG.unsupported]
      recognize → items가 비면 [ack, MSG.noItems]
      framePaths 저장, 기억 저장(targetId, constraints)
      findAndReply(대상, constraints, null)
    text:
      interpret → help면 [ack, MSG.help]
                  search면 기억 갱신 후 findAndReply(대상, constraints, queriesOverride)
    button:
      대상 = payload의 item, constraints = {} 로 기억 갱신 후 findAndReply

findAndReply(target, constraints, queriesOverride):
  crop = cropBox(장면[target.frameIndex], target.box)
  gather → 후보 0개면 outcome = select([], identified)
           아니면 verify → select(verified, identified)
  identified = target.brand와 target.productName이 둘 다 있을 때 {brand, productName}, 아니면 null
  found면 cards에 applyConverters
  messages = compose(outcome, target, 대상이 아닌 품목들)
  기억의 lastCardPrices 갱신

모든 메시지는 send가 있으면 만들어지는 대로 send로도 보낸다.
전체를 timeoutMs와 경주시킨다. 시간 초과나 예기치 못한 예외 → [ack(이미 보냈으면), MSG.error], trace.error에 메시지.
LlmOutputError와 LlmApiError도 MSG.error로 처리한다.
끝에 항상 addRecord (kind = req의 kind / "followup" / "button" / "help" / "limit" / "unsupported").
trace.steps에는 frames, recognize, gather, verify, select, compose의 소요 시간을, costKrw에는 llm과 이미지 검색 비용 합계를, trace.models에는 단계별로 실제 쓴 모델 이름을 담는다.
```

- [ ] **Step 1: 실패하는 테스트 쓰기.** 가짜 `llm`(스키마 모양을 보고 인식, 검증, 후속 중 어떤 호출인지 구분해 준비된 값을 돌려준다), 가짜 쇼핑 수단, 임시 폴더의 실제 `Store`를 쓴다.

```ts
test("시나리오 1: 같은 상품", async () => {
  const sent: OutMessage[] = [];
  const r = await engine.handle(mediaReq({ caption: "코트 @브랜드A 하프코트", text: "이 코트 찾아줘" }), { send: async m => { sent.push(m); } });
  expect(sent[0]).toEqual({ type: "text", text: "찾는 중이에요 👀" });
  expect(r.messages[1]).toEqual({ type: "text", text: "찾았어요! 같은 상품이에요 ✨" });
  expect(r.messages[2].type).toBe("cards");
  expect(r.trace.steps.map(s => s.name)).toEqual(["frames", "recognize", "gather", "verify", "select", "compose"]);
  expect(store.listRecords(1)[0]).toMatchObject({ kind: "reel", sameFound: true, targetCategory: "코트" });
});
test("시나리오 2: 비슷한 상품만", async () => { /* messages[1].text === MSG.similarOnly */ });
test("시나리오 3: 여러 벌 → 다른 옷 버튼, 버튼을 누르면 재분석 없이 그 품목", async () => {
  const r1 = await engine.handle(mediaReq({}));
  expect(r1.messages.at(-1).quickReplies).toEqual([{ title: "슬랙스", payload: "item:item2" }]);
  const r2 = await engine.handle({ type: "button", userId: "u1", payload: "item:item2" });
  expect(recognizeCalls).toBe(1);                   // 인식은 한 번만
  expect(r2.trace.steps.map(s => s.name)).not.toContain("recognize");
});
test("시나리오 4: 더 싼 거 → 가격 상한이 걸린 결과", async () => { /* 두 번째 gather에 넘어간 maxPrice === 첫 답장 최저가 - 1 */ });
test("시나리오 6: 옷 없음", async () => { expect(texts(r)).toEqual([MSG.ack, MSG.noItems]); });
test("시나리오 6: 결과 없음", async () => { expect(texts(r)).toEqual([MSG.ack, MSG.noResults]); });
test("시나리오 7: 공유물 없이 글만", async () => { expect(texts(r)).toEqual([MSG.help]); expect(llm.call).not.toHaveBeenCalled(); });
test("기억이 만료된 뒤의 글과 버튼은 사용법 안내", async () => { /* now를 25시간 뒤로 → [MSG.help] */ });
test("모르는 품목 버튼은 사용법 안내", async () => { /* payload "item:item99" → [MSG.help] */ });
test("깨진 이미지는 볼 수 없는 콘텐츠", async () => { expect(texts(r)).toEqual([MSG.ack, MSG.unsupported]); expect(r.trace.error).toBeNull(); });
test("영상이 아닌 파일을 영상으로 올림", async () => { expect(texts(r)).toEqual([MSG.ack, MSG.unsupported]); });
test("unsupported 요청", async () => { expect(texts(r)).toEqual([MSG.unsupported]); });
test("하루 한도", async () => { /* dailyLimit 2, 세 번째 요청 → [MSG.dailyLimit], llm 호출 수 변화 없음 */ });
test("시간 초과", async () => { /* timeoutMs 50, llm이 200ms 지연 → [MSG.ack, MSG.error], trace.error 채워짐 */ });
test("llm 출력 오류와 API 오류는 오류 문구", async () => {});
test("범위 밖 물건은 안내가 붙고 기록에 scope out", async () => {});
test("제휴 변환기가 있으면 고지가 붙는다", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/engine.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run && npm run typecheck` → 전체 PASS
- [ ] **Step 5: Commit** `git commit -am "Add engine orchestrating the full request flow"`

---

### Task 13: 테스트 화면

**Files:**
- Create: `src/server.ts`, `public/index.html`, `README.md`
- Test: `tests/server.test.ts`

**Interfaces:**
- Consumes: `Engine`, `Store`, `Config`, 검색 수단 생성 함수들
- Produces:

```ts
export function createApp(engine: Engine, store: Store, config: Config): Hono;
export function buildEngine(config: Config): { engine: Engine; store: Store }; // 실제 의존성 조립
```

API:

| 경로 | 입력 | 출력 |
|---|---|---|
| `POST /api/request` | multipart: `userId`(기본 `tester`), `kind`(`reel`/`post`/`screenshot`), `file`(선택), `caption`, `text`, `model`(선택, 이 요청만 쓸 OpenRouter 모델 ID) | `EngineResult` JSON. `file`이 있으면 media 요청(MIME이 `video/`로 시작하면 `dataDir/uploads/`에 저장해 video로), 없고 `text`가 있으면 text 요청, 둘 다 없으면 400 |
| `POST /api/button` | JSON `{userId, payload, model?}` | `EngineResult` JSON |
| `GET /api/records?limit=50` | | `RequestRecord[]` |
| `GET /media/public-crops/<파일>` | | `dataDir/public-crops/<파일>` |
| `GET /media/<requestId>/<파일>` | | `dataDir/media/<requestId>/<파일>`. 두 경로 모두 해석한 경로에 `..`이 있거나 해당 폴더를 벗어나면 400 |
| `GET /` | | `public/index.html` |

- 업로드 한도는 100MB. 넘으면 413.
- `buildEngine`: 네이버 키가 있으면 네이버 수단을 넣는다. `imageSearch`가 `vision`이면 Vision 수단, `lens`면 Lens 수단을 넣되 `publish`는 잘라 낸 이미지를 `dataDir/public-crops/<id>.jpg`에 쓰고 `${publicBaseUrl}/media/public-crops/<id>.jpg`를 돌려준다. `lens`인데 `serpApiKey`나 `publicBaseUrl`이 없거나, `vision`인데 `googleVisionApiKey`가 없으면 시작할 때 변수 이름을 담은 오류를 낸다. 변환기는 빈 배열.
- 서버 시작 시 `store.purgeMedia(Date.now())`를 한 번 부르고 24시간마다 다시 부른다.
- `model`이 오면 `createLlm(config, { model })`로 만든 llm을 `handle`의 `opts.llm`으로 넘긴다.
- `public/index.html`(빌드 도구 없이 순수 HTML과 스크립트): 왼쪽에 입력 폼(파일, 종류, 캡션, 사용자 글, 사용자 ID, 모델 ID. 모델 ID는 브라우저에 기억해 둔다). 내부 과정에 단계별로 쓴 모델을 보여 준다. 오른쪽에 답장 미리보기(말풍선, 카드, 버튼. 버튼을 누르면 `/api/button` 호출)와 그 아래 내부 과정(인식된 품목 표, 후보 수, 후보별 판정과 유사도, 단계별 시간, 비용 추정, 경고, 오류). 내부 과정의 문자열은 `textContent`로 넣는다(HTML로 넣지 않는다).
- `README.md`: 필요한 것(Node 22.13 이상, ffmpeg), `.env` 채우는 법(OpenRouter 키와 모델 ID), `npm run dev`, 테스트 화면 주소, Lens 비교를 하려면 공개 주소(터널)가 필요하다는 점.

- [ ] **Step 1: 실패하는 테스트 쓰기** (`createApp`에 가짜 엔진을 넣고 `app.request`로 호출)

```ts
test("model을 주면 그 모델의 llm이 opts.llm으로 넘어간다", async () => {});
test("파일이 있으면 media 요청", async () => {
  const fd = new FormData(); fd.set("kind", "post"); fd.set("caption", "c"); fd.set("file", new File([png], "a.png", { type: "image/png" }));
  const res = await app.request("/api/request", { method: "POST", body: fd });
  expect(res.status).toBe(200);
  expect(fakeEngine.handle.mock.calls[0][0]).toMatchObject({ type: "media", userId: "tester", kind: "post", caption: "c", media: { kind: "image" } });
});
test("영상 파일은 디스크에 저장해 path로 넘긴다", async () => { /* media: {kind:"video", path: 존재하는 파일} */ });
test("파일 없이 글만 있으면 text 요청", async () => {});
test("파일도 글도 없으면 400", async () => {});
test("버튼", async () => { /* POST /api/button {userId:"u", payload:"item:item2"} → handle({type:"button",…}) */ });
test("/media는 경로 탈출을 막는다", async () => { expect((await app.request("/media/..%2Ffe.db")).status).toBe(400); });
test("/api/records", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/server.test.ts` → FAIL
- [ ] **Step 3: 구현** (`createApp`, `buildEngine`, `index.html`, `README.md`, 파일 끝에 직접 실행 시 `serve` 호출)
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run && npm run typecheck` → PASS
- [ ] **Step 5: 눈으로 확인.** Run: `npm run dev` 후 브라우저(Playwright)로 `http://localhost:3000`을 열어, 가짜 키 상태에서 이미지를 올리면 오류 문구 말풍선과 내부 과정의 오류가 보이는지 확인한다. 실제 키가 있으면 실제 결과를 확인한다.
- [ ] **Step 6: Commit** `git add -A && git commit -m "Add test screen server and page"`

---

### Task 14: 평가 세트 실행과 채점

**Files:**
- Create: `src/eval/run.ts`, `src/eval/summary.ts`, `public/eval.html`
- Modify: `src/server.ts` (평가 API 추가), `README.md` (평가 방법)
- Test: `tests/eval/summary.test.ts`, `tests/eval/run.test.ts`, `tests/server.test.ts`에 추가

**Interfaces:**
- Consumes: `Engine`, `EngineResult`
- Produces:

```ts
// 샘플 폴더: eval/samples/<sampleId>/media.(jpg|jpeg|png|mp4) + meta.json
export interface SampleMeta { kind: "reel" | "post" | "screenshot"; caption?: string; text?: string; note?: string; hasBrandClue: boolean }
export interface RunResult { sampleId: string; meta: SampleMeta; result: EngineResult; totalMs: number }
export interface Grade { usable: boolean; sameLabelCorrect: boolean | null } // 같은 상품 표기가 없으면 null
export interface Summary {
  total: number; graded: number;
  usableRate: number | null;            // usable true / graded
  sameLabelPrecision: number | null;    // 같은 상품으로 표기한 것 중 sameLabelCorrect true 비율
  sameFoundRateWithClue: number | null; // hasBrandClue 샘플 중 같은 상품 표기가 있고 맞은 비율
  medianMs: number | null; avgCostKrw: number | null;
  passUsable: boolean; passPrecision: boolean; // 기준 0.8, 0.9
}
export function runSamples(samplesDir: string, runDir: string, engine: Engine): Promise<RunResult[]>; // runDir/results.json에 쓴다
export function summarize(results: RunResult[], grades: Record<string, Grade>): Summary;
```

- `npm run eval -- --label <이름> [--model <모델 ID>]`(`--model`은 이번 실행만 쓸 모델. 실행 폴더의 `run.json`에 쓴 모델과 설정을 남긴다): `eval/samples`의 모든 샘플을 한 번에 하나씩 엔진에 넣는다. 샘플마다 사용자 ID를 `eval-<sampleId>`로 달리해 기억이 섞이지 않게 하고, 평가용 엔진은 하루 한도를 적용하지 않는다(`dailyLimit`을 무한대로). 결과는 `eval/runs/<YYYYMMDD-HHmmss>-<label>/results.json`. 끝나면 요약(등급 없이 시간과 비용만)을 출력한다. 샘플 하나가 예외를 내도 나머지는 계속한다.
- "같은 상품으로 표기"의 정의: `result.trace.outcome`이 `found`이고 `header`가 `same` 또는 `same_other_color`.
- 평가 API: `GET /api/eval/runs`(실행 목록), `GET /api/eval/runs/:run`(`results.json`, `grades.json`, `summarize` 결과), `PUT /api/eval/runs/:run/grades/:sampleId`(본문 `Grade`, `grades.json`에 저장), `GET /api/eval/samples/:sampleId/media`(샘플 원본 파일). `:run`과 `:sampleId`는 `[A-Za-z0-9_-]`만 허용, 아니면 400.
- `public/eval.html`: 실행을 고르면 샘플마다 원본 미디어, 정답 메모, 답장 미리보기, 채점 버튼(쓸 만함 / 아님, 같은 상품 표기가 있으면 맞음 / 틀림)이 보이고, 위쪽에 요약과 통과 여부가 보인다. 두 실행을 나란히 볼 수 있게 실행 선택 상자를 두 개 둔다.
- `README.md`에 추가: 샘플 폴더 만드는 법(운영자가 캡처나 화면 녹화로 준비, `meta.json` 예시), 실행 방법, 이미지 검색 비교 절차(`FE_IMAGE_SEARCH=vision`과 `lens`로 각각 실행해 `/eval.html`에서 비교), 모델 비교 절차(`--model`을 바꿔 가며 실행하고 `/eval.html`에서 두 실행을 나란히 비교).

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// tests/eval/summary.test.ts   res(id, header|null, ms, cost, hasBrandClue)는 RunResult 도우미
test("지표 계산", () => {
  const results = [res("a", "same", 8000, 40, true), res("b", "similar_only", 12000, 60, true),
                   res("c", "same_other_color", 9000, 50, false), res("d", null /* no_results */, 5000, 20, false)];
  const grades = { a: { usable: true, sameLabelCorrect: true }, b: { usable: true, sameLabelCorrect: null },
                   c: { usable: false, sameLabelCorrect: false }, d: { usable: false, sameLabelCorrect: null } };
  expect(summarize(results, grades)).toEqual({ total: 4, graded: 4, usableRate: 0.5, sameLabelPrecision: 0.5,
    sameFoundRateWithClue: 0.5, medianMs: 8500, avgCostKrw: 42.5, passUsable: false, passPrecision: false });
});
test("채점 전에는 비율이 null이고 통과는 false", () => {
  expect(summarize(results, {})).toMatchObject({ graded: 0, usableRate: null, sameLabelPrecision: null, passUsable: false });
});
test("기준 경계: 0.8과 0.9는 통과", () => {});
// tests/eval/run.test.ts
test("샘플마다 엔진을 부르고 results.json을 쓴다", async () => { /* 임시 폴더에 샘플 2개, 가짜 엔진 → 파일 내용 길이 2, userId가 eval-<id> */ });
test("샘플 하나가 예외를 내도 계속한다", async () => { /* 결과 2개, 실패한 쪽은 trace.error 채워짐 */ });
test("meta.json이 없거나 깨진 샘플은 건너뛰고 경고", async () => {});
// tests/server.test.ts 추가
test("채점 저장과 조회", async () => {});
test("run 이름에 허용되지 않는 글자가 있으면 400", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/eval tests/server.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run && npm run typecheck` → 전체 PASS
- [ ] **Step 5: 눈으로 확인.** 임시 샘플 1개(직접 만든 이미지)로 `npm run eval -- --label smoke`를 돌리고 `http://localhost:3000/eval.html`에서 실행이 보이고 채점이 저장되는지 확인한다.
- [ ] **Step 6: Commit** `git add -A && git commit -m "Add evaluation runner, grading page and quality summary"`

---

## 1단계 완료 조건 (운영자와 함께 확인)

자동 테스트만으로는 1단계가 끝나지 않는다. 다음은 실제 키와 실제 샘플이 있어야 한다.

1. 운영자가 `.env`에 OpenRouter, 네이버, 이미지 검색 키를 넣는다.
2. 운영자가 평가 세트 20~30개를 `eval/samples/`에 준비한다(기획서 10장).
3. `FE_IMAGE_SEARCH=vision`과 `lens`로 각각 평가를 돌리고, 운영자가 `/eval.html`에서 채점한다.
4. 통과 기준(기획서 14장): 쓸 만한 답 80% 이상, 같은 상품 표기 정밀도 90% 이상. 응답 시간(절반 이상 10초 이내)과 건당 비용(50원 이하 목표)도 요약에서 확인한다.
5. 기준에 못 미치면 지시문, 검색어 수, `FE_VERIFY_MAX`, 모델, `FE_EFFORT`를 바꿔 다시 돌린다. 어떤 모델을 쓸지는 운영자가 평가 결과를 보고 정한다.
6. 첫 실제 호출에서 확인할 것: 네이버 응답 형태와 타겟 쇼핑몰 포함 범위, Lens 응답 형태.
