import { z } from "zod";
import type { Llm, LlmContent } from "../llm/client.js";
import { thumbnail } from "../media/image.js";
import type { Candidate, Item, Verified } from "../types.js";

/** 후보 상품 사진을 내려받는다 (제한 시간 3초) */
export type ImageFetcher = (url: string) => Promise<Buffer>;

export const fetchImageWithTimeout: ImageFetcher = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`사진 내려받기 실패 (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
};

const VerifyOutput = z.object({
  results: z.array(
    z.object({
      index: z.number(),
      verdict: z.enum(["same", "similar", "unrelated"]),
      sameColor: z.boolean(),
      similarity: z.number(),
    }),
  ),
});

const SYSTEM = `너는 쇼핑 상품 사진이 원본 사진 속 물건과 같은 상품인지 판정한다.

첫 이미지는 사용자가 찾는 원본 물건이다. 그 뒤로 후보 상품이 번호와 함께 나온다. 후보마다 판정한다.

규칙:
- same: 브랜드와 모델이 같은 바로 그 상품일 때만. 색만 다르면 same으로 하되 sameColor를 false로 한다.
- 브랜드가 없는 물건은 같은 사진이거나, 형태와 디테일(단추, 주머니, 깃, 봉제선, 무늬, 장식 등)이 모두 일치할 때만 same.
- 조금이라도 확신이 없으면 same이 아니라 similar로 한다. 틀린 것을 같다고 하는 것이 가장 나쁜 실수다.
- similar: 종류가 같고 전체 인상이 닮아 대신 살 만한 상품.
- unrelated: 종류가 다르거나 닮지 않은 상품.
- sameColor: 후보의 색이 원본과 같은가.
- similarity: 원본과 얼마나 닮았는지 0~100.
- 사진 속 사람이 누구인지는 판단하지 않는다. 물건만 비교한다.
- 모든 후보에 대해 index(후보 번호)와 함께 결과를 하나씩 낸다.`;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface VerifyOptions {
  /** 사용자가 원하는 색. 있으면 sameColor는 이 색과 같은지를 뜻한다 */
  wantedColor?: string;
  signal?: AbortSignal;
}

const normBrand = (s: string) => s.toLowerCase().replace(/\s+/g, "");
/** 둘 다 브랜드가 있는데 서로 다른가 */
function brandMismatch(targetBrand: string | null, candidateBrand: string | null): boolean {
  if (!targetBrand || !candidateBrand) return false;
  const a = normBrand(targetBrand);
  const b = normBrand(candidateBrand);
  return !a.includes(b) && !b.includes(a);
}

export async function verify(
  target: Item,
  crop: Buffer,
  candidates: Candidate[],
  llm: Llm,
  fetchImage: ImageFetcher,
  opts: VerifyOptions = {},
): Promise<{ verified: Verified[]; warnings: string[]; costKrw: number; model: string | null }> {
  const warnings: string[] = [];

  // 사진을 동시에 받아 줄인다. 실패한 후보만 빼고 나머지로 계속한다.
  const photos = await Promise.allSettled(candidates.map(async (c) => thumbnail(await fetchImage(c.imageUrl))));
  const usable: { candidate: Candidate; photo: Buffer }[] = [];
  photos.forEach((r, i) => {
    if (r.status === "fulfilled") usable.push({ candidate: candidates[i], photo: r.value });
    else warnings.push(`후보 사진을 받지 못함 (${candidates[i].key}): ${message(r.reason)}`);
  });
  if (usable.length === 0) return { verified: [], warnings, costKrw: 0, model: null };

  const content: LlmContent[] = [
    {
      type: "text",
      text:
        `원본 물건: ${[target.color, target.material, target.category].filter(Boolean).join(" ")}` +
        (opts.wantedColor ? `\n원하는 색: ${opts.wantedColor} (sameColor는 후보가 이 색인지로 판단한다)` : ""),
    },
    { type: "image", jpeg: crop },
  ];
  usable.forEach(({ candidate, photo }, i) => {
    content.push({ type: "text", text: `후보 ${i + 1}: ${candidate.title} / ${candidate.brand ?? "브랜드 없음"}` }, { type: "image", jpeg: photo });
  });

  const { data, costKrw, model } = await llm.call({ step: "verify", system: SYSTEM, content, schema: VerifyOutput, schemaName: "verification", signal: opts.signal });
  const byIndex = new Map(data.results.map((r) => [r.index, r]));

  const verified: Verified[] = usable.map(({ candidate }, i) => {
    const r = byIndex.get(i + 1);
    if (!r) return { ...candidate, verdict: "unrelated", sameColor: false, similarity: 0 };
    // "같은 상품"은 브랜드 단서나 이미지 검색 결과가 뒷받침할 때만 인정한다
    const supported = candidate.evidence.includes("brand_clue") || candidate.evidence.includes("image_match");
    // 브랜드가 서로 다르면 같은 상품일 수 없다
    const sameAllowed = supported && !brandMismatch(target.brand, candidate.brand);
    return {
      ...candidate,
      verdict: r.verdict === "same" && !sameAllowed ? "similar" : r.verdict,
      sameColor: r.sameColor,
      similarity: Math.min(100, Math.max(0, r.similarity)),
    };
  });

  return { verified, warnings, costKrw, model };
}
