import { isCoupang, isOverseasListing, isTargetMall } from "../search/malls.js";
import type { Constraints, JudgedListing } from "../types.js";

export interface SimilarDraft {
  label: "budget" | "mid" | "premium";
  listing: JudgedListing;
}

type Priced = JudgedListing & { price: number };

const MAX_SIMILAR = 3;
const byPrice = (a: Priced, b: Priced) => a.price - b.price;
const target = (l: JudgedListing) => isTargetMall(l.seller, null);
/** 더 나은 후보가 앞에 오는 비교: 유사도 높은 쪽 → 타겟 쇼핑몰 → 가격 낮은 쪽 */
const better = (a: Priced, b: Priced) => b.similarity - a.similarity || Number(target(b)) - Number(target(a)) || a.price - b.price;

/**
 * 가격 오름차순으로 n개 묶음으로 나눠 묶음마다 가장 나은 후보를 하나씩 고른다.
 * 쿠팡 후보는 가장 싼 묶음에서만 고를 수 있다.
 */
function pickTiers(list: Priced[], n: number): Priced[] {
  const sorted = [...list].sort(byPrice);
  const groups = Math.min(n, sorted.length);
  const picks: Priced[] = [];
  let start = 0;
  for (let g = 0; g < groups; g++) {
    const size = Math.floor(sorted.length / groups) + (g < sorted.length % groups ? 1 : 0);
    let group = sorted.slice(start, start + size);
    start += size;
    if (g > 0) group = group.filter((l) => !isCoupang(l.seller));
    const best = [...group].sort(better)[0];
    if (best) picks.push(best);
  }
  return picks.sort(byPrice);
}

const LABELS: Record<number, SimilarDraft["label"][]> = { 1: ["mid"], 2: ["budget", "premium"], 3: ["budget", "mid", "premium"] };

/**
 * 비슷한 상품을 최대 3개 고른다. 같은 상품의 가격(basePrice)을 알면 그보다 싼 것만 쓴다.
 */
export function pickSimilar(
  judged: JudgedListing[],
  basePrice: number | null,
  constraints: Constraints,
  requireColor: boolean,
): { cards: SimilarDraft[]; allCheaper: boolean } {
  let pool = judged.filter(
    (j): j is Priced =>
      j.verdict === "similar" &&
      j.price !== null &&
      j.pageKind !== "used" &&
      !j.overseas &&
      !isOverseasListing(j) &&
      (constraints.maxPrice === undefined || j.price <= constraints.maxPrice) &&
      (constraints.minPrice === undefined || j.price >= constraints.minPrice),
  );
  if (requireColor && pool.some((j) => j.sameColor)) pool = pool.filter((j) => j.sameColor);

  const allCheaper = basePrice !== null;
  if (basePrice !== null) pool = pool.filter((j) => j.price < basePrice);

  const picks = pickTiers(pool, MAX_SIMILAR);
  if (picks.length === 0) return { cards: [], allCheaper };
  // 쿠팡은 가성비 칸에서만 보여 준다: 하나뿐인 후보가 쿠팡이면 [중간]이 아니라 [가성비]다
  const labels = picks.length === 1 && isCoupang(picks[0].seller) ? (["budget"] as const) : LABELS[picks.length];
  return { cards: picks.map((listing, i) => ({ label: labels[i], listing })), allCheaper };
}
