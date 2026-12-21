import type { Candidate, Constraints, Evidence, ImageMatch, ImageSearchProvider, Item, Product, ShoppingProvider } from "../types.js";
import { titleToQuery } from "./imageSearch.js";
import { isExcluded } from "./malls.js";

export interface GatherDeps {
  shopping: ShoppingProvider[];
  imageSearch: ImageSearchProvider | null;
  verifyMax: number;
}

export interface GatherResult {
  candidates: Candidate[];
  imageMatches: ImageMatch[];
  warnings: string[];
  costKrw: number;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 세 갈래(브랜드 단서, 키워드, 이미지 검색)로 후보를 모아 검증할 만큼만 남긴다.
 * 개별 검색이 실패해도 나머지 결과로 계속한다.
 */
export async function gather(
  target: Item,
  crop: Buffer,
  constraints: Constraints,
  queriesOverride: string[] | null,
  deps: GatherDeps,
): Promise<GatherResult> {
  const warnings: string[] = [];

  /** 한 검색어를 모든 쇼핑 수단에 넣는다. 실패한 수단은 경고로 남기고 건너뛴다 */
  const searchAll = async (query: string, limit: number): Promise<Product[]> => {
    const settled = await Promise.allSettled(deps.shopping.map((p) => p.search(query, limit)));
    return settled.flatMap((r, i) => {
      if (r.status === "fulfilled") return r.value;
      warnings.push(`${deps.shopping[i].name}:${query}: ${message(r.reason)}`);
      return [];
    });
  };

  const brandQuery = target.brand ? `${target.brand} ${target.productName ?? target.category}`.trim() : null;
  const keywordQueries = [...new Set((queriesOverride ?? target.queries).map((q) => q.trim()).filter(Boolean))];

  const imageTrack = async (): Promise<{ matches: ImageMatch[]; products: Product[]; cost: number }> => {
    if (!deps.imageSearch) return { matches: [], products: [], cost: 0 };
    let matches: ImageMatch[];
    try {
      matches = await deps.imageSearch.search(crop);
    } catch (e) {
      warnings.push(`${deps.imageSearch.name}: ${message(e)}`);
      return { matches: [], products: [], cost: 0 };
    }
    // 가격, 사진, 판매처가 모두 있는 결과는 그대로 후보가 된다
    const direct: Product[] = matches.flatMap((m) =>
      m.price !== null && m.imageUrl && m.source
        ? [{ key: m.pageUrl, title: m.pageTitle, brand: null, mall: m.source, price: m.price, link: m.pageUrl, imageUrl: m.imageUrl, provider: deps.imageSearch!.name }]
        : [],
    );
    // 앞 3개 결과의 제목은 쇼핑 검색어로 쓴다
    const titleQueries = [...new Set(matches.slice(0, 3).map((m) => titleToQuery(m.pageTitle)).filter(Boolean))];
    const derived = (await Promise.all(titleQueries.map((q) => searchAll(q, 10)))).flat();
    return { matches, products: [...direct, ...derived], cost: deps.imageSearch.costKrw };
  };

  const [brandProducts, keywordLists, image] = await Promise.all([
    brandQuery ? searchAll(brandQuery, 20) : Promise.resolve([] as Product[]),
    Promise.all(keywordQueries.map((q) => searchAll(q, 20))),
    imageTrack(),
  ]);

  const allowed = (p: Product) =>
    !isExcluded(p) &&
    (constraints.maxPrice === undefined || p.price <= constraints.maxPrice) &&
    (constraints.minPrice === undefined || p.price >= constraints.minPrice);

  // key로 합치며 근거를 모은다
  const byKey = new Map<string, Candidate>();
  const add = (products: Product[], evidence: Evidence) => {
    for (const p of products) {
      if (!allowed(p)) continue;
      const existing = byKey.get(p.key);
      if (!existing) byKey.set(p.key, { ...p, evidence: [evidence] });
      else if (!existing.evidence.includes(evidence)) existing.evidence.push(evidence);
    }
  };
  add(brandProducts, "brand_clue");
  add(image.products, "image_match");
  keywordLists.forEach((list) => add(list, "keyword"));

  // 검증할 후보 고르기: 근거 있는 후보를 절반까지 먼저, 나머지는 키워드 검색어별로 돌아가며
  const chosen = new Map<string, Candidate>();
  const take = (c: Candidate | undefined) => {
    if (c && chosen.size < deps.verifyMax) chosen.set(c.key, c);
  };
  const strong = [...byKey.values()].filter((c) => c.evidence.includes("brand_clue") || c.evidence.includes("image_match"));
  strong.slice(0, Math.floor(deps.verifyMax / 2)).forEach(take);

  const queues = keywordLists.map((list) => list.filter(allowed).map((p) => byKey.get(p.key)!));
  for (let i = 0; chosen.size < deps.verifyMax && queues.some((q) => i < q.length); i++) {
    for (const q of queues) take(q[i]);
  }
  strong.forEach(take); // 자리가 남으면 나머지 근거 있는 후보로 채운다

  return { candidates: [...chosen.values()], imageMatches: image.matches, warnings, costKrw: image.cost };
}
