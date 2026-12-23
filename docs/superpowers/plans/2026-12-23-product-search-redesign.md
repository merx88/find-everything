# 상품 찾기 재설계 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 네이버 쇼핑 검색에 기대던 상품 찾기를 Serper(구글 렌즈, 구글 쇼핑, 웹 검색) 기반으로 바꾸고, 답장을 "같은 상품을 파는 곳 최대 5곳 + 비슷한 더 저렴한 상품 최대 3개"로 바꾼다.

**Architecture:** 새 흐름은 `모으기(collect) → 판정(judge) → 판매처 고르기(sellers) → 비슷한 상품 고르기(similar) → 링크 찾기(links) → 답장 구성(composeAnswer)` 이다. 새 모듈을 새 이름으로 먼저 만들고(Task 1~8), 엔진을 한 번에 갈아 끼우면서 옛 모듈을 지운다(Task 9). 그래서 Task마다 전체 테스트가 통과한 상태로 끝난다.

**Tech Stack:** 기존과 같다(Node 22.13+, TypeScript, vitest, zod 4, sharp, Hono, OpenRouter). 검색은 Serper HTTP API.

**Spec:** `docs/superpowers/specs/2026-12-23-product-search-redesign-design.md`(이하 "재설계 문서"). 바뀌지 않는 부분은 `docs/superpowers/specs/2026-12-20-insta-outfit-finder-design.md`.

## Global Constraints

- "같은 상품"은 AI 판정이 `same`이고 출처 규칙을 만족할 때만이다: 렌즈 후보는 그대로 인정, 쇼핑 후보는 브랜드 단서로 찾은 것(`shopping_exact`)만 인정, 키워드 후보(`shopping_similar`)의 `same`은 `similar`로 내린다.
- 판매처 목록에는 중고와 개인 간 거래, 쇼핑몰이 아닌 페이지를 넣지 않는다. 판매처당 하나, 최대 5곳.
- 가격은 아는 곳만 보여 준다. 모르면 `가격은 페이지에서 확인`. 원화가 아닌 가격은 모르는 것으로 본다.
- 비슷한 상품은 최대 3개, 가격을 아는 후보만, 중고와 해외 직구·구매대행 제외, 쿠팡은 가장 싼 칸에서만.
- 링크는 판매처 사이트의 직접 링크를 우선한다. 웹 검색으로 찾은 링크가 그 판매처 사이트가 아니면 쓰지 않는다(구글 상품 페이지 링크로 대신하거나 카드를 뺀다).
- 문구는 재설계 문서 4장과 6.5의 문구를 글자 그대로 쓴다(Task 7에 옮겨 적음).
- 사람을 식별하지 않는다. 쇼핑몰 페이지를 직접 긁지 않는다. 렌즈에는 잘라 낸 물건 사진만 보낸다(`boxUncertain`이면 렌즈를 건너뛴다).
- 기본값: 제한 시간 60초, 영상 장면 6장(다시 볼 때 12장), AI에 보내는 후보 최대 18개.
- 비용은 Serper 크레딧(렌즈 3, 쇼핑 2, 웹 검색 1) × `FE_SERPER_KRW_PER_CREDIT`(기본 1.4)와 AI 비용을 합쳐 기록한다.

## Review Focus

1. Serper 호출 일부가 실패(401, 429, 시간 초과)한다 → 나머지 결과로 계속하고 경고를 남긴다. 전부 실패하면 "결과 없음"이나 캡션 단서만으로 답한다. (Task 3, 9)
2. 쇼핑 가격이 원화가 아니거나(`$68`) 숫자가 아니다 → 가격 없음으로 본다. 0원이나 NaN이 카드에 나오지 않는다. (Task 2)
3. 웹 검색이 다른 사이트의 링크를 돌려준다 → 그 링크를 쓰지 않는다. (Task 6)
4. `PUBLIC_BASE_URL`이 없다 → 렌즈를 건너뛰고 경고를 남기고, 쇼핑 검색만으로 답한다. (Task 9)
5. 같은 판매처가 색만 다른 페이지로 여러 번 나온다 → 색이 같은 것 하나만 남는다. (Task 5)

## File Structure

```
src/types.ts                 새 타입 추가 (Task 1), 옛 타입 삭제 (Task 9)
src/config.ts                Serper 설정과 새 기본값 (Task 1), 옛 설정 삭제 (Task 9)
src/search/malls.ts          중고·리셀·판매처 이름 맞추기 규칙 추가 (Task 1)
src/search/serper.ts         Serper 수단: 렌즈, 쇼핑, 웹 검색 (Task 2)
src/search/collect.ts        후보 모으기 (Task 3)
src/match/judge.ts           AI 판정 (Task 4)
src/match/sellers.ts         판매처 목록과 가격 붙이기 (Task 5)
src/match/similar.ts         비슷한 상품 고르기 (Task 5)
src/search/links.ts          웹 검색으로 직접 링크 찾기 (Task 6)
src/reply/messages.ts        새 문구 추가 (Task 7)
src/reply/answer.ts          새 답장 구성 (Task 7)
src/recognize/recognize.ts   같은 상품 검색어, 지목 여부 (Task 8)
src/engine.ts, src/server.ts 새 흐름으로 교체 (Task 9)
삭제 (Task 9): src/search/naver.ts, imageSearch.ts, gather.ts, src/match/verify.ts, select.ts, src/reply/compose.ts 와 그 테스트
public/index.html, public/eval.html, src/eval/summary.ts, README.md, .env.example (Task 10)
```

---

### Task 1: 새 타입, 설정, 판매처 규칙

**Files:** Modify `src/types.ts`, `src/config.ts`, `src/search/malls.ts`, `.env.example` · Test `tests/config.test.ts`, `tests/search/malls.test.ts`

**Interfaces — Produces:**

```ts
// src/types.ts 에 추가 (옛 타입은 그대로 둔다)
export interface LensHit { title: string; seller: string; link: string; imageUrl: string; thumbnailUrl: string }
export interface ShoppingHit { title: string; seller: string; price: number; imageUrl: string; googleLink: string | null }
export interface WebHit { title: string; link: string }
export interface SearchResult<T> { hits: T[]; credits: number }
export interface SearchProvider {
  name: string;
  lens(imageUrl: string): Promise<SearchResult<LensHit>>;
  shopping(query: string): Promise<SearchResult<ShoppingHit>>;
  web(query: string): Promise<SearchResult<WebHit>>;
}
export type ListingOrigin = "lens" | "shopping_exact" | "shopping_similar";
export interface Listing {
  key: string;                 // `${origin}:${link ?? googleLink ?? seller + "|" + title}`
  origin: ListingOrigin;
  title: string; seller: string;
  link: string | null;         // 판매처 직접 링크 (렌즈 후보만 처음부터 있다)
  googleLink: string | null;   // 구글 상품 페이지 링크
  price: number | null;        // 원
  imageUrl: string;            // 판정에 쓸 썸네일 주소
}
export type PageKind = "store" | "resale" | "used" | "other";
export interface JudgedListing extends Listing { verdict: Verdict; sameColor: boolean; similarity: number; pageKind: PageKind; overseas: boolean }
export interface Seller {
  name: string; link: string; direct: boolean;   // direct=false 면 구글 상품 페이지 링크
  price: number | null; imageUrl: string; kind: "store" | "resale"; overseas: boolean;
  affiliate?: "general" | "coupang";
}
export interface SimilarCard { label: "budget" | "mid" | "premium"; title: string; seller: string; price: number; imageUrl: string; link: string; affiliate?: "general" | "coupang" }
export type Answer =
  | { kind: "found"; identified: Identified | null; sellers: Seller[]; sellersSameColor: boolean;
      sellersHiddenByPrice: boolean; similar: SimilarCard[]; similarAllCheaper: boolean }
  | { kind: "no_results" };
// Item 에 추가
//   exactQuery?: string | null   같은 상품을 찾을 쇼핑 검색어
// Recognition 에 추가
//   userNamedItem?: boolean      사용자 글이 특정 물건을 지목했는가

// src/config.ts 에 추가
//   serperApiKey: string | null        SERPER_API_KEY
//   serperBase: string                 SERPER_BASE, 기본 "https://google.serper.dev"
//   serperKrwPerCredit: number         FE_SERPER_KRW_PER_CREDIT, 기본 1.4
// 기본값 변경: verifyMax 18, frameCount 6, timeoutMs 60000

// src/search/malls.ts 에 추가
export function isUsedSeller(p: { title: string; seller: string }): boolean;
export function isResaleSeller(seller: string): boolean;
export function isOverseasListing(p: { title: string; seller: string }): boolean; // 해외·직구·구매대행 낱말
export function sameSeller(a: string, b: string): boolean;
export function hostMatchesSeller(host: string, seller: string): boolean;
export function sellerRank(s: { name: string; kind: "store" | "resale"; overseas: boolean }, brand: string | null): number; // 0 타겟·공식몰, 1 국내, 2 리셀, 3 해외
```

- 중고: 판매처에 `번개장터`, `당근`, `중고나라`, `후루츠패밀리`, `메루카리`, `mercari`, `필웨이` 가 들어가거나 제목에 `USED`(대소문자 무시) 또는 `중고`.
- 리셀: 판매처에 `kream`, `크림`, `stockx`, `솔드아웃`, `soldout`, `novelship`.
- `sameSeller`: 소문자화하고 공백을 뺀 뒤 같거나, 길이 2 이상인 한쪽이 다른 쪽에 들어 있으면 true.
- `hostMatchesSeller`: 아래 표에 판매처가 있으면 호스트에 그 낱말이 들어 있어야 한다. 표에 없으면 판매처 이름의 영문·숫자 부분(3자 이상)이 호스트에 들어 있으면 true, 영문 부분이 없으면 false.

| 판매처에 들어 있는 말 | 호스트에 있어야 하는 말 |
|---|---|
| 무신사, musinsa | musinsa |
| 29cm | 29cm |
| w컨셉, wconcept, w concept | wconcept |
| 에이블리, ably | a-bly |
| 지그재그, zigzag | zigzag |
| 쿠팡, coupang | coupang |
| kream, 크림 | kream |
| ssg | ssg |
| g마켓, gmarket | gmarket |
| 11번가 | 11st |
| 롯데온 | lotteon |
| ssf | ssfshop |
| 아마존, amazon | amazon |
| stockx | stockx |

- `sellerRank`: 해외면 3, 리셀이면 2, `isTargetMall(name, brand)`면 0, 아니면 1.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// tests/config.test.ts 에 추가·수정
test("Serper 설정과 새 기본값", () => {
  const c = loadConfig({});
  expect(c.serperApiKey).toBeNull();
  expect(c.serperBase).toBe("https://google.serper.dev");
  expect(c.serperKrwPerCredit).toBe(1.4);
  expect(c.verifyMax).toBe(18); expect(c.frameCount).toBe(6); expect(c.timeoutMs).toBe(60000);
});
// tests/search/malls.test.ts 에 추가
test("중고와 리셀", () => {
  expect(isUsedSeller({ title: "맨투맨", seller: "번개장터" })).toBe(true);
  expect(isUsedSeller({ title: "USED] 마르디 맨투맨", seller: "무신사" })).toBe(true);
  expect(isUsedSeller({ title: "맨투맨", seller: "무신사" })).toBe(false);
  expect(isResaleSeller("KREAM")).toBe(true); expect(isResaleSeller("StockX")).toBe(true); expect(isResaleSeller("무신사")).toBe(false);
});
test("판매처 이름 맞추기", () => {
  expect(sameSeller("W Concept", "wconcept")).toBe(true);
  expect(sameSeller("무신사", "무신사 스토어")).toBe(true);
  expect(sameSeller("무신사", "29CM")).toBe(false);
  expect(hostMatchesSeller("www.musinsa.com", "무신사")).toBe(true);
  expect(hostMatchesSeller("www.coupang.com", "무신사")).toBe(false);
  expect(hostMatchesSeller("m.a-bly.com", "에이블리")).toBe(true);
  expect(hostMatchesSeller("mardimercredi.com", "mardimercredi.co")).toBe(true);
  expect(hostMatchesSeller("example.com", "후아유")).toBe(false);
});
test("판매처 순서", () => {
  expect(sellerRank({ name: "무신사", kind: "store", overseas: false }, null)).toBe(0);
  expect(sellerRank({ name: "브랜드A 공식몰", kind: "store", overseas: false }, "브랜드A")).toBe(0);
  expect(sellerRank({ name: "SSG", kind: "store", overseas: false }, null)).toBe(1);
  expect(sellerRank({ name: "KREAM", kind: "resale", overseas: false }, null)).toBe(2);
  expect(sellerRank({ name: "Amazon", kind: "store", overseas: true }, null)).toBe(3);
});
test("해외 직구 낱말", () => { expect(isOverseasListing({ title: "해외직구 코트", seller: "A" })).toBe(true); });
```

기존 `tests/config.test.ts`의 기본값 단언(`verifyMax 12`, `frameCount 4`, `timeoutMs 30000`)을 새 값으로 고친다.

- [ ] **Step 2: 실패 확인.** Run `npx vitest run tests/config.test.ts tests/search/malls.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run `npx vitest run && npm run typecheck` → PASS. 기본값 변경으로 깨지는 기존 테스트(엔진의 장면 수 등)가 있으면 그 테스트가 값을 직접 주도록 고친다.
- [ ] **Step 5: Commit** `Add types, settings and seller rules for the search redesign`

---

### Task 2: Serper 검색 수단

**Files:** Create `src/search/serper.ts` · Test `tests/search/serper.test.ts`

**Interfaces — Produces:** `createSerperProvider(config: Config, fetchFn?: typeof fetch): SearchProvider` (name `"serper"`), `parseWon(text: unknown): number | null`

- 공통: `POST {serperBase}/{lens|shopping|search}`, 헤더 `X-API-KEY: {serperApiKey}`, `Content-Type: application/json`, 본문에 `gl: "kr"`, `hl: "ko"`. 키가 없으면 `SERPER_API_KEY`를 담은 오류. 200이 아니면 상태 코드를 담은 오류. 제한 시간은 렌즈 15초, 나머지 10초. `credits`는 응답의 `credits`가 숫자면 그 값, 아니면 렌즈 3, 쇼핑 2, 웹 검색 1.
- 렌즈: 본문 `{ url }`. 응답 `organic[]`에서 `title`, `source`→`seller`, `link`, `imageUrl`, `thumbnailUrl`. `link`나 `title`이 없으면 버린다. `thumbnailUrl`이 없으면 `imageUrl`을 쓰고 둘 다 없으면 버린다.
- 쇼핑: 본문 `{ q, num: 20 }`. 응답 `shopping[]`에서 `title`, `source`→`seller`, `price`→`parseWon`, `imageUrl`, `link`→`googleLink`(없으면 null). 가격이 null이거나 `title`, `seller`, `imageUrl`이 없으면 버린다.
- 웹 검색: 본문 `{ q, num: 10 }`. 응답 `organic[]`에서 `title`, `link`.
- `parseWon`: 문자열이 `₩`로 시작하거나 `원`으로 끝날 때만 숫자를 뽑는다. 결과가 0보다 큰 정수가 아니면 null.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("parseWon", () => {
  expect(parseWon("₩89,000")).toBe(89000); expect(parseWon("89,000원")).toBe(89000);
  expect(parseWon("$68")).toBeNull(); expect(parseWon("₩0")).toBeNull(); expect(parseWon(undefined)).toBeNull(); expect(parseWon("가격문의")).toBeNull();
});
test("렌즈: 요청과 응답 변환", async () => {
  // 응답 organic: 정상 2개, link 없는 것 1개, thumbnailUrl 없는 것 1개(imageUrl 있음)
  // 기대: hits 3개, 첫 hit = {title, seller:"무신사", link:"https://www.musinsa.com/products/1", imageUrl, thumbnailUrl}, credits 3
  // 요청: url "https://google.serper.dev/lens", headers["X-API-KEY"] "k", body {url:"https://p/a.jpg", gl:"kr", hl:"ko"}
});
test("쇼핑: 원화 가격이 있는 것만", async () => {
  // shopping: {price:"₩39,000", link 있음}, {price:"$68"}, {price 없음}, {price:"₩45,000", link 없음}
  // 기대: hits 2개, [0].price 39000, [0].googleLink 문자열, [1].googleLink null, credits 2. body {q:"…", num:20, gl:"kr", hl:"ko"}
});
test("웹 검색 변환", async () => { /* organic 2개 → hits 2개, credits 1 */ });
test("응답의 credits를 쓴다", async () => { /* {credits: 5} → 5 */ });
test("200이 아니면 상태 코드를 담은 오류", async () => { /* 429 → rejects /429/ */ });
test("키가 없으면 오류", async () => { /* rejects /SERPER_API_KEY/ , fetch 호출 없음 */ });
test("결과 필드가 없으면 빈 배열", async () => { /* {} → hits [] */ });
```

- [ ] **Step 2: 실패 확인.** Run `npx vitest run tests/search/serper.test.ts` → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run `npx vitest run tests/search/serper.test.ts && npm run typecheck` → PASS
- [ ] **Step 5: 실제 호출 확인.** 이 작업 환경에는 키가 저장돼 있다. `NODE_USE_ENV_PROXY=1`로 `shopping("아디다스 삼바 OG")`와 `web("아디다스 삼바 OG B75806 구매")`를 한 번씩 불러 hits가 1개 이상이고 필드가 채워지는지 본다(`SERPER_API_KEY`에는 아무 문자열이나 넣는다. 프록시가 실제 키로 바꾼다).
- [ ] **Step 6: Commit** `Add Serper provider for lens, shopping and web search`

---

### Task 3: 후보 모으기

**Files:** Create `src/search/collect.ts` · Test `tests/search/collect.test.ts`

**Interfaces — Consumes:** `SearchProvider`, `Item`, `Constraints`, `isUsedSeller`, `isOverseasListing` · **Produces:**

```ts
export interface CollectDeps { search: SearchProvider; verifyMax: number }
export interface Collected { listings: Listing[]; exactSearched: boolean; warnings: string[]; credits: number }
export function collect(target: Item, cropUrl: string | null, constraints: Constraints, queriesOverride: string[] | null, deps: CollectDeps): Promise<Collected>;
```

세 갈래를 동시에 돌린다.

1. **렌즈** (`cropUrl`이 있을 때만): hits → `origin "lens"`, `link` = hit.link, `imageUrl` = hit.thumbnailUrl, `price` null. `isUsedSeller`면 뺀다. 앞에서 8개.
2. **같은 상품 쇼핑:** 검색어 = `target.exactQuery` → 없으면 브랜드가 있을 때 `"{brand} {productName ?? category}"` → 없으면 건너뜀. 색 조건이 있고 검색어에 그 색이 없으면 끝에 붙인다. hits → `origin "shopping_exact"`. `isUsedSeller`면 뺀다. 앞에서 4개. 검색을 실제로 했으면 `exactSearched: true`.
3. **비슷한 상품 쇼핑:** 검색어 = `queriesOverride ?? target.queries`(색 조건이 있으면 지금 구현처럼 색을 바꾼다) 중 앞 2개. hits → `origin "shopping_similar"`. `isUsedSeller`, `isOverseasListing`, 가격 조건 밖이면 뺀다. 검색어별로 한 개씩 돌아가며 남은 자리(`verifyMax` − 앞 두 갈래 수)를 채운다.

`key`로 중복을 없앤다. 개별 호출 실패는 `warnings`에 `"serper {lens|shopping|web}:{검색어 또는 lens}: {메시지}"`로 남기고 계속한다. `credits`는 성공한 호출의 합.

- [ ] **Step 1: 실패하는 테스트 쓰기** (가짜 `SearchProvider`: 검색어 → hits 표, 렌즈 hits 고정)

```ts
test("세 갈래가 출처와 함께 모인다", async () => {
  // lens 2개, exact("브랜드A 하프코트") 1개, similar("베이지 울 하프코트") 3개
  expect(r.listings.map(l => l.origin)).toEqual(["lens","lens","shopping_exact","shopping_similar","shopping_similar","shopping_similar"]);
  expect(r.listings[0]).toMatchObject({ link: "https://www.musinsa.com/products/1", price: null, googleLink: null });
  expect(r.listings[2]).toMatchObject({ link: null, price: 219000 });
  expect(r.exactSearched).toBe(true); expect(r.credits).toBe(3 + 2 + 2);
});
test("cropUrl이 없으면 렌즈를 부르지 않는다", async () => {});
test("exactQuery가 있으면 그것으로, 없으면 브랜드+상품명, 브랜드도 없으면 건너뛴다", async () => {});
test("중고는 어느 갈래에서든 빠진다", async () => {});
test("비슷한 상품에서는 해외 직구와 가격 조건 밖이 빠진다", async () => {});
test("갈래별 상한: 렌즈 8, 같은 상품 4, 전체 verifyMax", async () => { /* 렌즈 20, exact 10, similar 30개, verifyMax 18 → 8, 4, 6 */ });
test("검색어는 2개까지만 쓴다", async () => {});
test("색 조건이 있으면 검색어의 색을 바꾸고 같은 상품 검색어에 색을 붙인다", async () => {});
test("한 갈래가 실패해도 나머지로 계속한다", async () => { /* lens throw 429 → listings는 쇼핑만, warnings 1개 /serper lens/ , credits에 렌즈 없음 */ });
test("전부 실패하면 빈 목록과 경고", async () => {});
```

- [ ] **Step 2: 실패 확인.** Run `npx vitest run tests/search/collect.test.ts` → FAIL
- [ ] **Step 3: 구현** (`src/search/gather.ts`의 색 바꾸기를 옮겨 온다)
- [ ] **Step 4: 통과 확인.** → PASS
- [ ] **Step 5: Commit** `Add candidate collection from lens and shopping search`

---

### Task 4: AI 판정

**Files:** Create `src/match/judge.ts` · Test `tests/match/judge.test.ts`

**Interfaces — Consumes:** `Llm`, `Listing`, `JudgedListing`, `Item`, `Identified`, `thumbnail`, `ImageFetcher` · **Produces:**

```ts
export type ImageFetcher = (url: string) => Promise<Buffer>;
export const fetchImageWithTimeout: ImageFetcher;                 // 3초
export interface JudgeOptions { wantedColor?: string; signal?: AbortSignal }
export function judge(target: Item, crop: Buffer, listings: Listing[], llm: Llm, fetchImage: ImageFetcher, opts?: JudgeOptions):
  Promise<{ judged: JudgedListing[]; identified: Identified | null; warnings: string[]; costKrw: number; model: string | null }>;
```

- 사진 내려받기, 실패한 후보 빼기, 전부 실패하면 AI를 부르지 않기는 `src/match/verify.ts`와 같다.
- AI 입력: 원본 사진, 그리고 후보마다 `"후보 {n} [{렌즈|쇼핑}]: {title} / {seller}"`와 사진. `wantedColor`가 있으면 지금처럼 알린다. `step`은 `"verify"` 그대로.
- AI 출력: `{ results: [{ index, verdict, sameColor, similarity, pageKind: "store"|"resale"|"used"|"other", overseas: boolean }], brand: string | null, productName: string | null }`.
- 후처리:
  - 결과에 없는 후보는 `unrelated`, similarity 0, pageKind `other`, overseas false.
  - `origin`이 `shopping_similar`인 후보의 `same`은 `similar`로 내린다.
  - `isUsedSeller`면 pageKind를 `used`로, `isResaleSeller`면 `resale`로 덮어쓴다.
  - `link`의 호스트가 `.kr`로 끝나면 overseas를 false로 덮어쓴다.
  - `identified`: 후처리 뒤 `same`이 하나라도 있고 AI가 `brand`와 `productName`을 둘 다 줬으면 그것. 아니면 `target.brand`와 `target.productName`이 둘 다 있을 때 그것. 아니면 null.
- 지시문 요점: verify.ts의 규칙에 더해, 페이지 종류(쇼핑몰 / 새 상품 리셀 / 중고·개인 거래 / 블로그·SNS·기사 등 그 외)와 해외 판매처 여부를 제목과 판매처 이름으로 판단한다. 브랜드와 상품명은 캡션 단서와 `same` 후보들의 제목이 뒷받침할 때만 채운다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("키워드 쇼핑 후보의 same은 similar로 내린다", async () => { /* lens same→same, shopping_exact same→same, shopping_similar same→similar */ });
test("중고·리셀 판매처는 규칙으로 덮어쓴다", async () => { /* seller "번개장터" + AI store → used, "KREAM" + AI store → resale */ });
test(".kr 링크는 해외가 아니다", async () => { /* link https://kream.co.kr/… + AI overseas true → false */ });
test("상품 이름: same이 있고 AI가 이름을 주면 그것", async () => { expect(r.identified).toEqual({ brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" }); });
test("상품 이름: same이 없으면 AI의 이름을 쓰지 않고 캡션 단서로", async () => {});
test("상품 이름: 단서가 없으면 null", async () => {});
test("사진을 못 받은 후보는 빼고, 전부 실패하면 AI를 부르지 않는다", async () => {});
test("AI에 후보 번호, 출처, 제목, 판매처가 들어간다", async () => { /* "후보 1 [렌즈]: … / 무신사" */ });
test("결과에 없는 후보는 unrelated", async () => {});
```

- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** `Add listing judgement with page kind and product name`

---

### Task 5: 판매처 목록과 비슷한 상품 고르기

**Files:** Create `src/match/sellers.ts`, `src/match/similar.ts` · Test `tests/match/sellers.test.ts`, `tests/match/similar.test.ts`

**Interfaces — Produces:**

```ts
// sellers.ts
export interface SellerDraft { name: string; link: string | null; googleLink: string | null; title: string;
  price: number | null; imageUrl: string; kind: "store" | "resale"; overseas: boolean }
export interface SellerPick { sellers: SellerDraft[]; sameColor: boolean; hiddenByPrice: boolean; basePrice: number | null }
export function buildSellers(judged: JudgedListing[], extraPrices: ShoppingHit[], identified: Identified | null,
  constraints: Constraints, brand: string | null): SellerPick;
export function titleMatchesProduct(title: string, identified: Identified): boolean;
// similar.ts
export interface SimilarDraft { label: "budget" | "mid" | "premium"; listing: JudgedListing }
export function pickSimilar(judged: JudgedListing[], basePrice: number | null, constraints: Constraints, requireColor: boolean):
  { cards: SimilarDraft[]; allCheaper: boolean };
```

`buildSellers` 순서:

```
1. 자격: verdict same, pageKind store 또는 resale
2. 색: sameColor 인 것이 하나라도 있으면 그것만 남기고 sameColor=true, 없으면 전부 두고 sameColor=false
3. 판매처별로 묶는다 (sameSeller). 한 묶음에서:
   link = 렌즈 후보의 link (없으면 null), googleLink = 쇼핑 후보의 googleLink
   price = 묶음 안 쇼핑 후보 가격의 최솟값 (없으면 null)
   title/imageUrl = 렌즈 후보의 것, 없으면 쇼핑 후보의 것
   kind = 묶음에 resale 이 있으면 resale, overseas = 묶음의 렌즈 후보 값(없으면 쇼핑 후보 값)
4. 가격이 아직 null 인 판매처: extraPrices 중 sameSeller 이고 (identified 가 있으면) titleMatchesProduct 인 것의 최솟값
5. 가격 조건: 가격을 알고 조건을 벗어나는 판매처를 뺀다. 이 때문에 하나도 안 남으면 hiddenByPrice=true
6. 정렬: sellerRank 오름차순 → 가격 아는 곳 먼저(싼 순) → 가격 모르는 곳
7. 앞에서 5곳
8. basePrice = 남은 판매처 중 kind store 이고 overseas 가 아닌 곳의 최소 가격 (없으면 null)
```

`titleMatchesProduct`: 제목과 상품명을 소문자화하고 공백·기호로 나눈다. 상품명 낱말의 절반 이상이 제목에 들어 있으면 true.

`pickSimilar`:

```
자격: verdict similar, price 있음, pageKind used 아님, isOverseasListing 아님, overseas 아님, 가격 조건 안
requireColor 이고 sameColor 인 것이 있으면 그것만
basePrice 가 있으면 price < basePrice 인 것만 (allCheaper=true). 하나도 없으면 cards [] 
basePrice 가 없으면 제한 없음 (allCheaper=false)
가격 순으로 최대 3묶음으로 나눠 묶음마다 가장 닮은 것 (src/match/select.ts 의 pickTiers 를 옮겨 온다:
  유사도 → 타겟 쇼핑몰 → 낮은 가격, 쿠팡은 가장 싼 묶음에서만)
라벨: 3개 budget·mid·premium / 2개 budget·premium / 1개 mid (쿠팡이면 budget)
```

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
// sellers
test("렌즈 링크에 쇼핑 가격을 붙여 판매처 하나로 만든다", () => {
  // lens same 무신사(link), shopping_exact same "무신사 스토어" 89000 → sellers [{name:"무신사", link:"https://www.musinsa.com/…", price:89000}]
});
test("쇼핑에서만 나온 같은 상품도 판매처가 된다 (link null, googleLink 있음)", () => {});
test("중고와 쇼핑몰이 아닌 페이지는 빠진다", () => { /* pageKind used, other */ });
test("같은 색이 있으면 그것만, 없으면 다른 색을 보여 주고 sameColor false", () => {});
test("같은 판매처의 여러 페이지는 하나로", () => { /* 무신사 3개 → 1개 */ });
test("순서: 타겟·공식몰 → 국내 → 리셀 → 해외, 같은 묶음은 가격 아는 곳 먼저 싼 순", () => {
  // Amazon(해외), KREAM 123000, SSG 95000, 무신사(가격 없음), 29CM 89000 → [29CM, 무신사, SSG, KREAM, Amazon]
});
test("최대 5곳", () => {});
test("extraPrices는 판매처가 같고 제목이 상품명과 맞을 때만 붙는다", () => {});
test("가격 조건: 조건 밖 가격을 아는 곳은 빠지고 모르는 곳은 남는다", () => {});
test("가격 조건으로 전부 빠지면 hiddenByPrice", () => {});
test("basePrice는 국내 일반 판매처의 최소 가격이고 리셀·해외만 있으면 null", () => {});
test("titleMatchesProduct", () => {
  expect(titleMatchesProduct("마르디 메크르디 플라워마르디 스웨트셔츠 오트밀", { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" })).toBe(true);
  expect(titleMatchesProduct("마르디 메크르디 볼캡", { brand: "마르디 메크르디", productName: "플라워마르디 스웨트셔츠" })).toBe(false);
});
// similar
test("basePrice보다 싼 것만, allCheaper true", () => {});
test("basePrice보다 싼 것이 없으면 빈 목록", () => {});
test("basePrice가 없으면 제한 없이 3묶음, allCheaper false", () => { /* 7개 → budget, mid, premium (select.test 의 첫 사례와 같은 값) */ });
test("가격 없는 후보, 중고, 해외, same/unrelated는 쓰지 않는다", () => {});
test("쿠팡은 가장 싼 묶음에서만, 하나뿐이면 budget", () => {});
test("색을 요구하면 그 색만, 없으면 다른 색이라도", () => {});
test("가격 조건 적용", () => {});
```

- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** `Add seller list building and cheaper alternative selection`

---

### Task 6: 직접 링크 찾기

**Files:** Create `src/search/links.ts` · Test `tests/search/links.test.ts`

**Interfaces — Produces:**

```ts
export interface LinkNeed { title: string; seller: string }
export function findDirectLinks(needs: LinkNeed[], search: SearchProvider): Promise<{ links: (string | null)[]; warnings: string[]; credits: number }>;
```

- need마다 `search.web("{title} {seller}")`를 동시에 부른다. hits 중 호스트가 `hostMatchesSeller(host, seller)`인 첫 링크를 고른다. 없으면 null.
- 링크가 `http`로 시작하지 않거나 URL로 읽을 수 없으면 건너뛴다.
- 호출이 실패하면 그 자리는 null이고 경고를 남긴다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("판매처 사이트의 첫 링크를 고른다", async () => {
  // hits: coupang 링크, musinsa 링크 / seller "무신사" → musinsa 링크
});
test("판매처 사이트가 없으면 null", async () => {});
test("검색이 실패하면 null과 경고, 다른 need는 계속", async () => {});
test("need마다 한 번씩 부르고 credits를 더한다", async () => { /* need 3개 → web 3번, credits 3 */ });
test("빈 목록이면 부르지 않는다", async () => {});
```

- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** `Add direct link lookup through web search`

---

### Task 7: 새 문구와 답장 구성

**Files:** Modify `src/reply/messages.ts` · Create `src/reply/answer.ts` · Test `tests/reply/answer.test.ts`

**Interfaces — Produces:**

```ts
// messages.ts 의 MSG 에 추가
sameButPrice: "같은 상품은 찾았지만, 말씀하신 가격에 맞는 곳은 없었어요.",
identifiedNoSeller: "어떤 상품인지는 찾았어요.",
noSellerNow: "지금 살 수 있는 곳은 못 찾았어요.",
similarCheaper: "비슷한 디자인, 더 저렴하게 👇",
similarAlso: "비슷한 상품도 골랐어요 👇",
priceUnknown: "가격은 페이지에서 확인",
// answer.ts
export function composeAnswer(answer: Answer, target: Item, otherItems: Item[]): OutMessage[];
```

메시지 순서:

1. 머리말 글. `nameLine` = identified가 있으면 `"{brand} · {productName}"`.
   - 판매처 있음: `sellersSameColor ? MSG.same : MSG.sameOtherColor` + (nameLine이 있으면 줄바꿈 + nameLine)
   - 판매처 없음 + `sellersHiddenByPrice`: `MSG.sameButPrice` + 줄바꿈 + nameLine(있으면)
   - 판매처 없음 + identified 있음: `MSG.identifiedNoSeller` + 줄바꿈 + nameLine + 줄바꿈 + `MSG.noSellerNow`
   - 판매처도 identified도 없음: `MSG.similarOnly`
   - `no_results`: `MSG.noResults`
   - `target.scope === "out"`이고 found면 줄바꿈 + `MSG.outOfScope`
2. 판매처 카드(있을 때). 제목 = 판매처 이름, 부제 = (`리셀 · ` 또는 `해외 · ` 접두, 둘 다면 `리셀 · `만) + (가격이 있으면 `89,000원`, 없으면 `MSG.priceUnknown`), 버튼 `보러가기`, url = link.
3. 판매처나 비슷한 상품 카드에 `affiliate`가 있으면 고지(쿠팡이 있으면 쿠팡 문구). 비슷한 상품 카드 뒤가 아니라 **모든 카드 뒤에 한 번**.
4. 비슷한 상품이 있으면: 머리말이 `MSG.similarOnly`가 아닌 경우에만 `similarAllCheaper ? MSG.similarCheaper : MSG.similarAlso` 글을 넣고, 이어서 비슷한 상품 카드(제목 `[가성비|중간|프리미엄] {title}`, 부제 `{가격}원 · {seller}`).
5. 다른 품목 버튼(지금과 같음).

제목과 부제는 80자, 버튼은 20자와 13개로 자른다(지금과 같음).

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("판매처와 비슷한 상품이 있는 답장", () => {
  expect(texts(out)).toEqual(["찾았어요! 같은 상품이에요 ✨\n마르디 메크르디 · 플라워마르디 스웨트셔츠", "(cards)", "비슷한 디자인, 더 저렴하게 👇", "(cards)", "다른 옷도 찾아드릴까요?"]);
  expect(cards(out[1])[0]).toEqual({ title: "공식몰", subtitle: "89,000원", imageUrl: expect.any(String), buttonTitle: "보러가기", url: "https://mardimercredi.com/p/1" });
  expect(cards(out[1]).map(c => c.subtitle)).toEqual(["89,000원", "가격은 페이지에서 확인", "리셀 · 123,000원", "해외 · 가격은 페이지에서 확인"]);
  expect(cards(out[3])[0]).toMatchObject({ title: "[가성비] 플라워 프린트 맨투맨", subtitle: "19,900원 · 에이블리" });
});
test("색만 다름", () => { /* "찾았어요! 같은 상품인데 색이 달라요.\n…" */ });
test("이름을 모르면 둘째 줄이 없다", () => { /* "찾았어요! 같은 상품이에요 ✨" */ });
test("가격 조건으로 판매처가 다 빠짐", () => { /* "같은 상품은 찾았지만, 말씀하신 가격에 맞는 곳은 없었어요.\n브랜드 · 상품명" */ });
test("상품은 알지만 파는 곳이 없음", () => { /* "어떤 상품인지는 찾았어요.\n브랜드 · 상품명\n지금 살 수 있는 곳은 못 찾았어요." , 비슷한 상품이 없으면 메시지 1개 */ });
test("상품을 못 알아냄: 비슷한 상품 앞에 따로 글을 넣지 않는다", () => { /* [MSG.similarOnly, "(cards)"] */ });
test("비슷한 상품이 모두 더 싸지 않으면 '비슷한 상품도 골랐어요 👇'", () => {});
test("결과 없음과 다른 품목 버튼", () => {});
test("범위 밖 안내, 제휴 고지는 카드 뒤에 한 번", () => {});
```

- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** → PASS
- [ ] **Step 5: Commit** `Add reply composition for sellers and cheaper alternatives`

---

### Task 8: 옷 인식 보강

**Files:** Modify `src/recognize/recognize.ts` · Test `tests/recognize/recognize.test.ts`

- AI 출력에 `exactQuery: string | null`(품목마다)과 `userNamedItem: boolean`(전체)을 추가한다. `Item.exactQuery`, `Recognition.userNamedItem`에 싣는다. 빈 문자열은 null.
- 지시문에 추가: `exactQuery`는 브랜드와 상품명을 알 때 그 상품을 쇼핑에서 찾을 검색어이고, 브랜드를 보통 영문으로 쓰면 영문 브랜드명과 영문 상품명으로 쓴다. 근거가 없으면 null. `queries`는 비슷한 상품을 찾는 검색어이므로 브랜드명을 넣지 않는다. `userNamedItem`은 사용자 글이 특정 물건을 가리키면 true(장면에서 못 찾았어도).

- [ ] **Step 1: 실패하는 테스트 쓰기**

```ts
test("exactQuery와 userNamedItem을 싣는다", async () => {
  // raw: items[0].exactQuery "Mardi Mercredi Flowermardi sweatshirt", items[1].exactQuery "", userNamedItem true
  expect(r.recognition.items.map(i => i.exactQuery)).toEqual(["Mardi Mercredi Flowermardi sweatshirt", null]);
  expect(r.recognition.userNamedItem).toBe(true);
});
```

기존 테스트의 가짜 응답에 두 필드를 더한다(도우미 `rawItem`, `recognition`).

- [ ] **Step 2: 실패 확인** → FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인.** Run `npx vitest run && npm run typecheck` → PASS (엔진 테스트의 가짜 응답에도 두 필드를 더한다)
- [ ] **Step 5: Commit** `Recognition returns an exact-product query and whether the user named an item`

---

### Task 9: 엔진을 새 흐름으로 교체

**Files:** Modify `src/engine.ts`, `src/server.ts`, `src/store/db.ts`(주석만), `src/types.ts`, `src/config.ts`, `src/eval/summary.ts`, `tests/engine.test.ts`, `tests/server.test.ts`, `tests/eval/*.test.ts`, `tests/helpers/fixtures.ts` · Delete `src/search/naver.ts`, `src/search/imageSearch.ts`, `src/search/gather.ts`, `src/match/verify.ts`, `src/match/select.ts`, `src/reply/compose.ts`, 그 테스트들

**Interfaces — Produces:**

```ts
export interface EngineDeps {
  config: Config; llm: Llm; store: Store;
  search: SearchProvider;
  /** 잘라 낸 사진을 외부에서 볼 수 있는 주소로 올린다. 없으면 렌즈를 건너뛴다 */
  publish: ((jpeg: Buffer) => Promise<string>) | null;
  converters: LinkConverter[]; fetchImage: ImageFetcher;
  now?: () => number; newId?: () => string;
}
// Trace: outcome → answer: Answer | null, verified → judged: JudgedListing[]
// LinkConverter.matches(seller: string): boolean  로 바꾼다 (판매처 이름으로 맞춘다)
```

`findAndReply`의 새 순서(단계 이름은 trace.steps에 그대로 남긴다):

```
crop = cropBox(...)
cropUrl = publish && !item.boxUncertain ? await publish(crop) : null
   (publish 가 없으면 경고 "PUBLIC_BASE_URL 이 없어 렌즈를 건너뜁니다", boxUncertain 이면 기존 경고)
"collect"  collect(item, cropUrl, constraints, queriesOverride)
"judge"    listings 가 있으면 judge(...)            → judged, identified
           없으면 identified = 캡션 단서(브랜드+상품명) 또는 null
"prices"   identified 가 있고 exactSearched 가 false 면 search.shopping("{brand} {productName}") → extraPrices (실패하면 경고, 빈 배열)
"select"   buildSellers(judged, extraPrices, identified, constraints, item.brand)
           pickSimilar(judged, basePrice, constraints, Boolean(color))
"links"    판매처 중 link 가 null 인 것(앞에서 3곳까지)과 비슷한 상품 카드 전부 → findDirectLinks
           판매처: 찾은 링크(direct true) → 없으면 googleLink(direct false) → 없으면 그 판매처를 뺀다
           비슷한 상품: 찾은 링크 → 없으면 googleLink → 없으면 그 카드를 뺀다 (라벨은 다시 매기지 않는다)
applyConverters(판매처와 비슷한 상품 모두, matches 는 판매처 이름으로)
answer = 판매처도 identified 도 비슷한 상품도 없고 hiddenByPrice 도 아니면 no_results, 아니면 found
"compose"  composeAnswer(answer, item, others)
lastCardPrices = 비슷한 상품 카드 가격들, 없으면 가격을 아는 판매처 가격들 (둘 다 없으면 그대로 둔다)
비용: (collect.credits + prices 크레딧 + links.credits) × serperKrwPerCredit + AI 비용
```

**영상 다시 보기:** media가 video이고 `recognition.userNamedItem`이 true인데 `targetId`가 사용자가 지목한 품목이 아니면(= AI의 `userTargetIndex`가 null), 장면을 12장으로 다시 뽑아 인식을 한 번 더 한다. 그래도 지목한 품목을 못 찾으면 `MSG.noItems`로 끝낸다. 이를 위해 `recognize`의 반환에 `userTargetFound: boolean`을 더한다.

**그 밖:**

- `sameFound`(기록) = answer가 found이고 판매처가 1곳 이상.
- `src/eval/summary.ts`의 `labeledSame` = `trace.answer`가 found이고 (판매처가 1곳 이상이거나 identified가 있음).
- `buildEngine`: `search = createSerperProvider(config)`, `publish`는 `publicBaseUrl`이 있을 때만 만든다(지금의 렌즈용 publish 그대로). 공개 전용 서버는 `publicBaseUrl`이 있으면 띄운다. 시작할 때 `SERPER_API_KEY`가 없으면 경고.
- `src/config.ts`에서 `naver*`, `imageSearch`, `googleVisionApiKey`, `serpApiKey`, `lensCostKrw`를 지운다. `src/types.ts`에서 옛 타입(`Product`, `Evidence`, `Candidate`, `ImageMatch`, `ShoppingProvider`, `ImageSearchProvider`, `Verified`, `Card`, `CardLabel`, `FoundHeader`, `Outcome`)을 지운다.

- [ ] **Step 1: 실패하는 테스트 쓰기.** `tests/engine.test.ts`의 `setup`을 가짜 `SearchProvider`(렌즈 hits, 검색어별 쇼핑 hits, 검색어별 웹 hits)와 `publish`로 바꾸고, 기존 시나리오를 새 답장에 맞게 고친다. 새로 추가하는 테스트:

```ts
test("같은 상품: 판매처 카드와 더 저렴한 비슷한 상품", async () => {
  // lens: 무신사(link), 공식몰(link) / exact 쇼핑: 무신사 89000 / similar 쇼핑: A 19900(에이블리), B 39000(지그재그)
  // web("… 에이블리") → a-bly 링크, web("… 지그재그") → zigzag 링크
  expect(texts(r)).toEqual([MSG.ack, "찾았어요! 같은 상품이에요 ✨\n브랜드A · 하프코트", "(cards)", MSG.similarCheaper, "(cards)"]);
  expect(sellerCards.map(c => [c.title, c.subtitle])).toEqual([["무신사", "89,000원"], ["브랜드A 공식몰", "가격은 페이지에서 확인"]]);
  expect(r.trace.steps.map(s => s.name)).toEqual(["frames", "recognize", "collect", "judge", "select", "links", "compose"]);
  expect(r.trace.costKrw).toBeCloseTo(20 + (3 + 2 + 2 + 2) * 1.4);   // AI 2번 10원씩 + 렌즈 3, 쇼핑 2회, 웹 2회
});
test("publish가 없으면 렌즈를 건너뛰고 경고, 쇼핑만으로 답한다", async () => { /* search.lens 호출 0, warnings /PUBLIC_BASE_URL/ */ });
test("렌즈에는 publish가 준 주소가 들어간다", async () => {});
test("이름은 AI가 알아냈는데 같은 상품 쇼핑을 아직 안 했으면 가격 검색을 한 번 더 한다", async () => { /* steps 에 "prices", extraPrices 로 가격이 붙는다 */ });
test("쇼핑에서만 나온 판매처는 웹 검색으로 직접 링크를 찾는다", async () => {});
test("직접 링크를 못 찾으면 구글 상품 페이지 링크, 그것도 없으면 뺀다", async () => {});
test("웹 검색이 다른 사이트를 돌려주면 그 링크를 쓰지 않는다", async () => {});
test("검색이 전부 실패하면 결과 없음 (캡션 단서가 있으면 이름만 안내)", async () => {});
test("가격 조건으로 판매처가 다 빠지면 그렇게 말한다", async () => {});
test("더 싼 거: 지난 답장의 비슷한 상품 최저가보다 낮은 상한", async () => {});
test("영상에서 지목한 물건을 못 찾으면 12장으로 다시 본다", async () => { /* 인식 2번, 두 번째에는 이미지 12장 */ });
test("다시 봐도 없으면 옷 없음", async () => {});
```

시간 초과·취소, 하루 한도, 기억 만료, 깨진 이미지, 버튼, 범위 밖, 제휴 변환기, 요청별 모델 테스트는 새 구조에 맞춰 그대로 유지한다.

- [ ] **Step 2: 실패 확인.** Run `npx vitest run tests/engine.test.ts` → FAIL
- [ ] **Step 3: 구현하고 옛 파일을 지운다**
- [ ] **Step 4: 통과 확인.** Run `npx vitest run && npm run typecheck` → 전체 PASS
- [ ] **Step 5: Commit** `Switch the engine to the seller-list flow and remove the old search path`

---

### Task 10: 화면, 평가, 문서

**Files:** Modify `public/index.html`, `public/eval.html`, `README.md`, `.env.example`, `docs/superpowers/plans/2026-12-21-stage1-core-engine.md`(머리에 "상품 찾기는 2026-12-23 계획이 대체" 한 줄)

- `public/index.html`의 내부 과정: 결과 줄을 "판매처 N곳, 비슷한 상품 N개, 상품 이름"으로, 후보 표의 열을 `판정, 출처(렌즈/쇼핑), 종류, 유사도, 같은 색, 가격, 판매처, 제목`으로 바꾼다. 문자열은 계속 `textContent`로 넣는다.
- `public/eval.html`: `isSame`을 `trace.answer` 기준(판매처가 있거나 상품 이름이 있음)으로 바꾸고, 두 번째 채점 질문을 "상품 이름과 판매처 링크가 그 상품이 맞나요?"로 바꾼다.
- `README.md`와 `.env.example`: 네이버·Vision·SerpApi 내용을 지우고 Serper 키(`SERPER_API_KEY`), `PUBLIC_BASE_URL`과 터널(없으면 렌즈를 건너뜀), 새 기본값, 답장 모양을 적는다.

- [ ] **Step 1:** 위 변경을 한다. `tests/server.test.ts`의 화면 관련 단언이 깨지면 고친다.
- [ ] **Step 2:** Run `npx vitest run && npm run typecheck` → PASS
- [ ] **Step 3: 눈으로 확인.** Serper와 OpenRouter를 흉내 낸 로컬 대역 서버(판정용 썸네일도 대역 서버가 준다)와 `PUBLIC_BASE_URL=http://localhost:3001`로 서버를 띄워, 테스트 화면에서 판매처 카드·비슷한 상품 카드·버튼·후속 요청이 보이는지, 평가 실행과 채점이 되는지 브라우저로 확인한다.
- [ ] **Step 4: 실제 호출 확인(부분).** 이 작업 환경에서 실제 Serper와 OpenRouter로, 공개된 쇼핑몰 사진 주소를 렌즈에 넣어 `collect`까지 실제로 돌려 본다. 후보 썸네일 내려받기는 이 환경에서 막혀 있으므로 판정 이후는 운영자 컴퓨터에서 확인한다.
- [ ] **Step 5: Commit** `Update test screen, grading page and docs for the redesign`

---

## 완료 조건 (운영자와 함께)

1. 운영자 컴퓨터에서 `.env`에 OpenRouter 키와 모델, Serper 키를 넣고, 터널로 3001번 포트를 열어 `PUBLIC_BASE_URL`을 넣는다.
2. 테스트 화면에서 실제 이미지로 판매처와 비슷한 상품이 나오는지 본다.
3. 평가 세트로 재설계 문서 9장의 기준(쓸 만한 답 80%, 같은 상품 표기 정밀도 90%)과 응답 시간, 건당 비용을 확인한다.
4. 첫 실제 실행에서 확인할 것: 판정용 썸네일 내려받기, 일상 사진과 액세서리에서의 렌즈 품질, 가격 짝짓기가 맞는지.
