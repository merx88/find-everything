import type { Constraints, Item, Listing, SearchProvider, ShoppingHit } from "../types.js";
import { isOverseasListing, isUsedSeller } from "./malls.js";

export interface CollectDeps {
  search: SearchProvider;
  /** AI 판정에 보낼 후보의 최대 수 */
  verifyMax: number;
}

export interface Collected {
  listings: Listing[];
  /** 같은 상품을 찾는 쇼핑 검색을 실제로 했는가 (했으면 가격 보충 검색을 다시 하지 않는다) */
  exactSearched: boolean;
  /** 같은 상품 검색 결과 중 판정에 보내지 않은 것. 판매처에 가격을 붙이는 데만 쓴다 */
  priceHits: ShoppingHit[];
  warnings: string[];
  credits: number;
}

const MAX_LENS = 8;
const MAX_EXACT = 4;
const MAX_SIMILAR_QUERIES = 2;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const unique = (list: string[]) => [...new Set(list.map((q) => q.trim()).filter(Boolean))];

/**
 * 세 갈래로 후보를 모은다: 렌즈(사진으로 찾기), 같은 상품 쇼핑(브랜드 단서로 찾기), 비슷한 상품 쇼핑(키워드로 찾기).
 * 한 갈래가 실패해도 나머지로 계속한다.
 */
export async function collect(
  target: Item,
  cropUrl: string | null,
  constraints: Constraints,
  queriesOverride: string[] | null,
  deps: CollectDeps,
): Promise<Collected> {
  const { search } = deps;
  const warnings: string[] = [];
  let credits = 0;

  const wantedColor = constraints.color?.trim() || null;
  /** 검색어의 색을 사용자가 원하는 색으로 바꾼다 */
  const recolor = (q: string): string => {
    if (!wantedColor || q.includes(wantedColor)) return q;
    return target.color && q.includes(target.color) ? q.replace(target.color, wantedColor) : `${wantedColor} ${q}`;
  };

  // 브랜드 단서가 없으면 같은 상품 검색을 하지 않는다. 단서 없이 찾은 결과를 "같은 상품"의 근거로 삼지 않기 위해서다
  let exactQuery = target.brand ? target.exactQuery?.trim() || `${target.brand} ${target.productName ?? target.category}`.trim() : null;
  if (exactQuery && wantedColor && !exactQuery.includes(wantedColor)) exactQuery = `${exactQuery} ${wantedColor}`;
  const similarQueries = unique(queriesOverride ?? target.queries.map(recolor)).slice(0, MAX_SIMILAR_QUERIES);

  const shop = async (query: string): Promise<ShoppingHit[] | null> => {
    try {
      const r = await search.shopping(query);
      credits += r.credits;
      return r.hits;
    } catch (e) {
      warnings.push(`serper shopping:${query}: ${message(e)}`);
      return null;
    }
  };
  const lens = async () => {
    if (!cropUrl) return [];
    try {
      const r = await search.lens(cropUrl);
      credits += r.credits;
      return r.hits;
    } catch (e) {
      warnings.push(`serper lens: ${message(e)}`);
      return [];
    }
  };

  const [lensHits, exactHits, similarLists] = await Promise.all([
    lens(),
    exactQuery ? shop(exactQuery) : Promise.resolve(null),
    Promise.all(similarQueries.map(shop)),
  ]);

  const listings = new Map<string, Listing>();
  const seenShopping = new Set<string>(); // 같은 쇼핑 결과가 두 갈래에 걸쳐 나오면 한 번만
  const fromShopping = (hit: ShoppingHit, origin: "shopping_exact" | "shopping_similar"): Listing => ({
    key: `${origin}:${hit.googleLink ?? `${hit.seller}|${hit.title}`}`,
    origin,
    title: hit.title,
    seller: hit.seller,
    link: null,
    googleLink: hit.googleLink,
    price: hit.price,
    imageUrl: hit.imageUrl,
  });

  for (const hit of lensHits.filter((h) => !isUsedSeller(h)).slice(0, MAX_LENS)) {
    const key = `lens:${hit.link}`;
    if (!listings.has(key)) {
      listings.set(key, { key, origin: "lens", title: hit.title, seller: hit.seller, link: hit.link, googleLink: null, price: null, imageUrl: hit.thumbnailUrl });
    }
  }

  const usableExact = (exactHits ?? []).filter((h) => !isUsedSeller(h));
  for (const hit of usableExact.slice(0, MAX_EXACT)) {
    const identity = `${hit.seller}|${hit.title}`;
    if (seenShopping.has(identity)) continue;
    seenShopping.add(identity);
    const listing = fromShopping(hit, "shopping_exact");
    listings.set(listing.key, listing);
  }

  const allowedSimilar = (h: ShoppingHit) =>
    !isUsedSeller(h) &&
    !isOverseasListing(h) &&
    (constraints.maxPrice === undefined || h.price <= constraints.maxPrice) &&
    (constraints.minPrice === undefined || h.price >= constraints.minPrice);
  const queues = similarLists.map((list) => (list ?? []).filter(allowedSimilar));
  for (let i = 0; listings.size < deps.verifyMax && queues.some((q) => i < q.length); i++) {
    for (const queue of queues) {
      const hit = queue[i];
      if (!hit || listings.size >= deps.verifyMax) continue;
      const identity = `${hit.seller}|${hit.title}`;
      if (seenShopping.has(identity)) continue;
      seenShopping.add(identity);
      const listing = fromShopping(hit, "shopping_similar");
      listings.set(listing.key, listing);
    }
  }

  return { listings: [...listings.values()], exactSearched: exactHits !== null, priceHits: usableExact.slice(MAX_EXACT), warnings, credits };
}
