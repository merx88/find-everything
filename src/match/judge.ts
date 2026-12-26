import { z } from "zod";
import type { Llm, LlmContent } from "../llm/client.js";
import { thumbnail } from "../media/image.js";
import { isResaleSeller, isUsedSeller, isNonProductPath } from "../search/malls.js";
import type { Identified, Item, JudgedListing, Listing, PageKind } from "../types.js";

/** 후보 상품 사진을 내려받는다 (제한 시간 3초) */
export type ImageFetcher = (url: string) => Promise<Buffer>;

export const fetchImageWithTimeout: ImageFetcher = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`사진 내려받기 실패 (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
};

export interface JudgeOptions {
  /** 사용자가 원하는 색. 있으면 sameColor는 이 색과 같은지를 뜻한다 */
  wantedColor?: string;
  signal?: AbortSignal;
}

const JudgeOutput = z.object({
  results: z.array(
    z.object({
      index: z.number(),
      verdict: z.enum(["same", "similar", "unrelated"]),
      sameColor: z.boolean(),
      similarity: z.number(),
      pageKind: z.enum(["store", "resale", "used", "other"]),
      overseas: z.boolean(),
    }),
  ),
  brand: z.string().nullable(),
  productName: z.string().nullable(),
});

const SYSTEM = `너는 쇼핑 후보가 원본 사진 속 물건과 같은 상품인지 판정한다.

첫 이미지는 사용자가 찾는 원본 물건이다. 그 뒤로 후보가 번호, 출처, 제목, 판매처와 함께 나온다. 후보마다 판정한다.
출처: [렌즈]는 잘라 낸 물건 사진으로 찾은 결과, [렌즈·사진 전체]는 원본 사진 전체로 찾은 결과(같은 사진이 올라온 화보, 기사, SNS 글일 수 있다), [쇼핑]은 쇼핑 검색 결과다.

규칙:
- verdict
  - same: 브랜드와 모델이 같은 바로 그 상품일 때만. 색만 다르면 same으로 하되 sameColor를 false로 한다.
  - 브랜드가 없는 물건은 같은 사진이거나, 형태와 디테일(단추, 주머니, 깃, 봉제선, 무늬, 장식 등)이 모두 일치할 때만 same.
  - 조금이라도 확신이 없으면 same이 아니라 similar로 한다. 틀린 것을 같다고 하는 것이 가장 나쁜 실수다.
  - similar: 종류가 같고 전체 인상이 닮아 대신 살 만한 상품.
  - unrelated: 종류가 다르거나 닮지 않은 것.
- sameColor: 후보의 색이 원본과 같은가.
- similarity: 원본과 얼마나 닮았는지 0~100.
- pageKind (제목과 판매처 이름으로 판단)
  - store: 새 상품을 파는 쇼핑몰이나 브랜드 공식몰.
  - resale: 새 상품을 되파는 리셀 플랫폼.
  - used: 중고나 개인 간 거래.
  - other: 블로그, SNS, 기사, 커뮤니티, 화보·캠페인 소개처럼 그 상품을 파는 페이지가 아닌 것. 같은 사진이 실려 있어도 그 물건을 살 수 있는 페이지가 아니면 other다.
- overseas: 한국 밖의 판매처면 true.
- brand, productName: 원본 물건의 브랜드와 상품명. 캡션 단서나 same으로 판정한 후보들의 제목이 뒷받침할 때만 채운다. 색과 사이즈는 상품명에 넣지 않는다. 확신이 없으면 null.
- 사진 속 사람이 누구인지는 판단하지 않는다. 물건만 비교한다.
- 모든 후보에 대해 index(후보 번호)와 함께 결과를 하나씩 낸다.`;

const ORIGIN_TEXT: Record<Listing["origin"], string> = { lens: "렌즈", lens_scene: "렌즈·사진 전체", shopping_exact: "쇼핑", shopping_similar: "쇼핑" };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clean = (s: string | null): string | null => (s && s.trim() ? s.trim() : null);
const compact = (s: string) => s.toLowerCase().replace(/[^0-9a-z가-힣]+/g, "");

/** 쇼핑 후보의 제목에 그 브랜드가 들어 있는가 (한글 브랜드명 또는 같은 상품 검색어의 앞머리로 본다) */
function brandInTitle(title: string, target: Item): boolean {
  if (!target.brand) return true;
  const t = compact(title);
  if (t.includes(compact(target.brand))) return true;
  const lead = compact((target.exactQuery ?? "").split(/\s+/).slice(0, 2).join(""));
  return lead.length >= 3 && t.includes(lead);
}

/** 후보를 원본과 비교해 같은 상품인지, 어떤 페이지인지 판정하고 상품 이름을 정한다 */
export async function judge(
  target: Item,
  crop: Buffer,
  listings: Listing[],
  llm: Llm,
  fetchImage: ImageFetcher,
  opts: JudgeOptions = {},
): Promise<{ judged: JudgedListing[]; identified: Identified | null; warnings: string[]; costKrw: number; model: string | null }> {
  const warnings: string[] = [];
  const fromCaption: Identified | null = target.brand && target.productName ? { brand: target.brand, productName: target.productName } : null;

  // 사진을 동시에 받아 줄인다. 실패한 후보만 빼고 나머지로 계속한다.
  const photos = await Promise.allSettled(listings.map(async (l) => thumbnail(await fetchImage(l.imageUrl))));
  const usable: { listing: Listing; photo: Buffer }[] = [];
  photos.forEach((r, i) => {
    if (r.status === "fulfilled") usable.push({ listing: listings[i], photo: r.value });
    else warnings.push(`후보 사진을 받지 못함 (${listings[i].seller}): ${message(r.reason)}`);
  });
  if (usable.length === 0) return { judged: [], identified: fromCaption, warnings, costKrw: 0, model: null };

  const head: LlmContent[] = [
    {
      type: "text",
      text:
        `원본 물건: ${[target.color, target.material, target.category].filter(Boolean).join(" ")}` +
        (target.brand ? `\n캡션 단서: ${[target.brand, target.productName].filter(Boolean).join(" ")}` : "") +
        (opts.wantedColor ? `\n원하는 색: ${opts.wantedColor} (sameColor는 후보가 이 색인지로 판단한다)` : ""),
    },
    { type: "image", jpeg: crop },
  ];
  type Usable = (typeof usable)[number];
  const ask = async (group: Usable[]) => {
    const content = [...head];
    group.forEach(({ listing, photo }, i) => {
      content.push(
        { type: "text", text: `후보 ${i + 1} [${ORIGIN_TEXT[listing.origin]}]: ${listing.title} / ${listing.seller}` },
        { type: "image", jpeg: photo },
      );
    });
    const { data, costKrw, model } = await llm.call({ step: "verify", system: SYSTEM, content, schema: JudgeOutput, schemaName: "judgement", signal: opts.signal });
    const byIndex = new Map(data.results.map((r) => [r.index, r]));
    return { data, costKrw, model, results: new Map(group.map(({ listing }, i) => [listing.key, byIndex.get(i + 1)])) };
  };

  // "같은 상품인가"를 가릴 후보(렌즈, 브랜드 단서 쇼핑)와 "비슷한가"만 볼 후보(키워드 쇼핑)를 따로, 동시에 물어본다.
  // 한 번에 스무 개 넘게 물으면 뒤쪽 후보의 판정이 거칠어지고, 나눠 물으면 더 빨리 끝난다.
  const mainGroup = usable.filter((u) => u.listing.origin !== "shopping_similar");
  const similarGroup = usable.filter((u) => u.listing.origin === "shopping_similar");
  const [main, similar] = await Promise.all([
    mainGroup.length > 0 ? ask(mainGroup) : null,
    similarGroup.length > 0
      ? ask(similarGroup).catch((e) => {
          // 같은 상품 쪽 결과가 있으면 비슷한 상품 쪽 실패는 경고로만 남긴다. 그쪽뿐이었다면 실패다
          if (mainGroup.length === 0 || opts.signal?.aborted) throw e;
          warnings.push(`비슷한 상품 판정 실패: ${message(e)}`);
          return null;
        })
      : null,
  ]);
  const answered = usable.filter((u) => (u.listing.origin === "shopping_similar" ? similar : main) !== null);
  const resultOf = (listing: Listing) => (listing.origin === "shopping_similar" ? similar : main)?.results.get(listing.key);
  const data = main?.data ?? { brand: null, productName: null };
  const costKrw = (main?.costKrw ?? 0) + (similar?.costKrw ?? 0);
  const model = main?.model ?? similar?.model ?? null;

  const judged: JudgedListing[] = answered.map(({ listing }) => {
    const r = resultOf(listing);
    if (!r) return { ...listing, verdict: "unrelated", sameColor: false, similarity: 0, pageKind: "other", overseas: false };
    // 키워드 쇼핑 검색으로 나온 후보는 "같은 상품"의 근거가 없으므로 비슷함으로 내린다
    // 브랜드 단서로 찾은 쇼핑 후보라도 제목의 브랜드가 다르면 같은 상품일 수 없다
    const unsupported = listing.origin === "shopping_similar" || (listing.origin === "shopping_exact" && !brandInTitle(listing.title, target));
    const verdict = r.verdict === "same" && unsupported ? "similar" : r.verdict;
    let pageKind: PageKind = r.pageKind;
    if (isUsedSeller(listing)) pageKind = "used";
    else if (isResaleSeller(listing.seller)) pageKind = "resale";
    else if (listing.link && isNonProductPath(listing.link)) pageKind = "other";
    let overseas = r.overseas;
    if (listing.link) {
      try {
        if (new URL(listing.link).hostname.endsWith(".kr")) overseas = false;
      } catch {
        // 읽을 수 없는 주소면 AI의 판단을 그대로 둔다
      }
    }
    return { ...listing, verdict, sameColor: r.sameColor, similarity: Math.min(100, Math.max(0, r.similarity)), pageKind, overseas };
  });

  const brand = clean(data.brand);
  const productName = clean(data.productName);
  const identified = judged.some((j) => j.verdict === "same") && brand && productName ? { brand, productName } : fromCaption;
  return { judged, identified, warnings, costKrw, model };
}
