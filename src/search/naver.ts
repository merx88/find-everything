import type { Config } from "../config.js";
import type { Product, ShoppingProvider } from "../types.js";
import { isExcluded } from "./malls.js";
import { stripHtml } from "./text.js";

export type FetchLike = typeof fetch;

interface NaverItem {
  title?: string;
  link?: string;
  image?: string;
  lprice?: string;
  mallName?: string;
  productId?: string;
  productType?: string;
  brand?: string;
}

/** 네이버 쇼핑 검색 API. productType 4 이상은 중고, 단종, 판매 예정 상품이다 */
export function createNaverProvider(config: Config, fetchFn: FetchLike = fetch): ShoppingProvider {
  return {
    name: "naver",
    async search(query: string, limit: number): Promise<Product[]> {
      if (!config.naverClientId || !config.naverClientSecret) {
        throw new Error("NAVER_CLIENT_ID와 NAVER_CLIENT_SECRET이 필요합니다");
      }
      const url = new URL(`${config.naverApiBase}/v1/search/shop.json`);
      url.searchParams.set("query", query);
      url.searchParams.set("display", String(limit));
      url.searchParams.set("sort", "sim");
      const res = await fetchFn(url.toString(), {
        headers: { "X-Naver-Client-Id": config.naverClientId, "X-Naver-Client-Secret": config.naverClientSecret },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`네이버 쇼핑 검색 실패 (${res.status})`);
      const json = (await res.json()) as { items?: NaverItem[] };

      const products: Product[] = [];
      for (const it of json.items ?? []) {
        const title = stripHtml(it.title ?? "");
        const mall = (it.mallName ?? "").trim();
        const price = Number(it.lprice);
        if (!title || !it.link || !it.image || !(price > 0)) continue;
        if (Number(it.productType) >= 4) continue;
        if (isExcluded({ title, mall })) continue;
        products.push({
          key: it.productId ? `naver:${it.productId}` : it.link,
          title,
          brand: it.brand?.trim() ? it.brand.trim() : null,
          mall,
          price,
          link: it.link,
          imageUrl: it.image,
          provider: "naver",
        });
      }
      return products;
    },
  };
}
