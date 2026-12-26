import type { Constraints, Item, LensHit, Listing, SearchProvider, ShoppingHit } from "../types.js";
import { isNonStorePage, isOverseasListing, isUsedSeller } from "./malls.js";

export interface CollectDeps {
  search: SearchProvider;
  /** AI 판정에 보낼 후보의 최대 수 */
  verifyMax: number;
}

export interface Collected {
  listings: Listing[];
  /** 같은 상품을 찾는 쇼핑 검색을 실제로 했는가 (했으면 가격 보충 검색을 다시 하지 않는다) */
  exactSearched: boolean;
  /** 같은 상품 검색에 쓴 검색어. 하지 않았으면 null */
  exactQuery: string | null;
  /** 같은 상품 검색 결과 중 판정에 보내지 않은 것. 판매처에 가격을 붙이는 데만 쓴다 */
  priceHits: ShoppingHit[];
  warnings: string[];
  credits: number;
}

const MAX_LENS = 8;
/** 사진 전체로 찾은 결과 중 후보로 쓸 수. 렌즈 후보는 둘을 합쳐 10개까지다 */
const MAX_SCENE = 4;
const MAX_LENS_TOTAL = 10;
const MAX_EXACT = 4;
/** 한 사이트의 렌즈 결과가 후보 자리를 독차지하지 않게 한다 */
const MAX_LENS_PER_SITE = 2;
const MAX_SIMILAR_QUERIES = 2;

/** 렌즈가 빈 결과를 줄 때의 안내. 검색 서비스는 사진 주소를 열지 못해도 오류를 내지 않는다 */
export const EMPTY_LENS_HINT = "공개 주소(PUBLIC_BASE_URL)를 외부에서 열 수 없으면 이렇게 됩니다. 터널이 켜져 있고 그 주소가 .env와 같은지 확인하세요";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const unique = (list: string[]) => [...new Set(list.map((q) => q.trim()).filter(Boolean))];

/**
 * 후보를 모은다: 렌즈(잘라 낸 사진으로 찾기), 같은 상품 쇼핑(브랜드 단서로 찾기), 비슷한 상품 쇼핑(키워드로 찾기).
 * sceneHits는 사진 전체로 이미 찾아 둔 렌즈 결과다(같은 사진이 올라온 페이지들).
 * 한 갈래가 실패해도 나머지로 계속한다.
 */
export async function collect(
  target: Item,
  cropUrl: string | null,
  constraints: Constraints,
  queriesOverride: string[] | null,
  sceneHits: LensHit[],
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
      // 검색 서비스가 사진을 열지 못해도 오류 없이 빈 결과를 준다
      if (r.hits.length === 0) warnings.push(`잘라 낸 사진의 렌즈 결과가 0개입니다. ${EMPTY_LENS_HINT}`);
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

  const seenLinks = new Set<string>(); // 같은 페이지가 사진 전체 결과와 잘라 낸 사진 결과 양쪽에 나오면 한 번만
  const perSite = new Map<string, number>();
  const siteOf = (link: string) => {
    try {
      return new URL(link).hostname.replace(/^(www|m)\./, "");
    } catch {
      return link;
    }
  };
  // 렌즈 결과의 앞쪽은 SNS 글인 경우가 많다. 그런 글은 건너뛰어 뒤쪽의 판매 페이지까지 후보가 되게 한다
  const addLens = (hits: LensHit[], origin: "lens" | "lens_scene", max: number) => {
    let added = 0;
    for (const hit of hits) {
      if (added >= max) break;
      if (isUsedSeller(hit) || isNonStorePage(hit.link) || seenLinks.has(hit.link)) continue;
      const site = siteOf(hit.link);
      if ((perSite.get(site) ?? 0) >= MAX_LENS_PER_SITE) continue;
      perSite.set(site, (perSite.get(site) ?? 0) + 1);
      seenLinks.add(hit.link);
      const key = `${origin}:${hit.link}`;
      listings.set(key, { key, origin, title: hit.title, seller: hit.seller, link: hit.link, googleLink: null, price: null, imageUrl: hit.thumbnailUrl });
      added++;
    }
    return added;
  };
  const sceneAdded = addLens(sceneHits, "lens_scene", MAX_SCENE);
  addLens(lensHits, "lens", Math.min(MAX_LENS, MAX_LENS_TOTAL - sceneAdded));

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

  return { listings: [...listings.values()], exactSearched: exactHits !== null, exactQuery: exactHits !== null ? exactQuery : null, priceHits: usableExact.slice(MAX_EXACT), warnings, credits };
}
