import { isCoupang, isTargetMall } from "../search/malls.js";
import type { Card, CardLabel, Identified, Outcome, Verified } from "../types.js";

const target = (v: Verified) => isTargetMall(v.mall, v.brand);
const byPrice = (a: Verified, b: Verified) => a.price - b.price;

/** 더 나은 후보가 앞에 오는 비교: 유사도 높은 쪽 → 타겟 쇼핑몰 → 가격 낮은 쪽 */
const better = (a: Verified, b: Verified) =>
  b.similarity - a.similarity || Number(target(b)) - Number(target(a)) || a.price - b.price;

/** 같은 상품을 파는 곳이 여럿이면 하나만 고른다 */
function pickSame(sames: Verified[]): Verified | null {
  let pool = sames;
  if (pool.some((v) => v.sameColor)) pool = pool.filter((v) => v.sameColor);
  if (pool.some((v) => !isCoupang(v.mall))) pool = pool.filter((v) => !isCoupang(v.mall));
  return [...pool].sort((a, b) => Number(target(b)) - Number(target(a)) || a.price - b.price)[0] ?? null;
}

/**
 * 가격 오름차순으로 n개 묶음으로 나눠 묶음마다 가장 나은 후보를 하나씩 고른다.
 * 쿠팡 후보는 가장 싼 묶음에서만 고를 수 있다.
 */
function pickTiers(list: Verified[], n: number): Verified[] {
  const sorted = [...list].sort(byPrice);
  const groups = Math.min(n, sorted.length);
  const picks: Verified[] = [];
  let start = 0;
  for (let g = 0; g < groups; g++) {
    const size = Math.floor(sorted.length / groups) + (g < sorted.length % groups ? 1 : 0);
    let group = sorted.slice(start, start + size);
    start += size;
    if (g > 0) group = group.filter((v) => !isCoupang(v.mall));
    const best = [...group].sort(better)[0];
    if (best) picks.push(best);
  }
  return picks.sort(byPrice);
}

const TIER_LABELS: Record<number, CardLabel[]> = {
  1: ["mid"],
  2: ["budget", "premium"],
  3: ["budget", "mid", "premium"],
};

export interface SelectOptions {
  /** 사용자가 색을 지정했다. 그 색의 대체품이 있으면 그것만 쓴다 */
  requireColor?: boolean;
}

/** 검증된 후보에서 같은 상품 하나와 가격대별 대체품을 고른다 */
export function select(verified: Verified[], identified: Identified | null, opts: SelectOptions = {}): Outcome {
  const sames = verified.filter((v) => v.verdict === "same");
  // 다른 판매처의 같은 상품은 카드로 쓰지 않으므로 대체품은 similar에서만 고른다
  let similar = verified.filter((v) => v.verdict === "similar");
  if (opts.requireColor && similar.some((v) => v.sameColor)) similar = similar.filter((v) => v.sameColor);
  const same = pickSame(sames);

  if (!same) {
    const picks = pickTiers(similar, 3);
    if (picks.length === 0) {
      return identified ? { kind: "found", header: "identified_unavailable", cards: [], identified } : { kind: "no_results" };
    }
    // 쿠팡은 가성비 칸에서만 보여 준다: 하나뿐인 대체품이 쿠팡이면 [중간]이 아니라 [가성비]다
    const labels: CardLabel[] = picks.length === 1 && isCoupang(picks[0].mall) ? ["budget"] : TIER_LABELS[picks.length];
    return {
      kind: "found",
      header: identified ? "identified_unavailable" : "similar_only",
      cards: picks.map((candidate, i) => ({ label: labels[i], candidate })),
      identified,
    };
  }

  // 같은 상품이 있으면 나머지 칸은 그보다 싼 대체품 위주로 채운다
  let picks = pickTiers(similar.filter((v) => v.price < same.price), 2);
  const rest = similar.filter((v) => !picks.includes(v) && !isCoupang(v.mall)).sort(better);
  for (;;) {
    while (picks.length < 2 && rest.length > 0) picks.push(rest.shift()!);
    picks.sort(byPrice);
    // 쿠팡 대체품은 가장 싼 대체품이고 같은 상품보다 쌀 때만 남긴다 (가성비 칸에서만)
    const kept = picks.filter((v, i) => !isCoupang(v.mall) || (i === 0 && v.price < same.price));
    if (kept.length === picks.length) break;
    picks = kept;
  }

  let cheaperSeen = 0;
  const alternatives: Card[] = picks.map((candidate) => {
    if (candidate.price >= same.price) return { label: "premium", candidate };
    return { label: cheaperSeen++ === 0 ? "budget" : "mid", candidate };
  });
  const sameLabel: CardLabel = same.sameColor ? "same" : "same_other_color";
  return {
    kind: "found",
    header: sameLabel,
    cards: [{ label: sameLabel, candidate: same }, ...alternatives],
    identified,
  };
}
