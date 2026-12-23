import type { Config } from "../config.js";
import type { LensHit, SearchProvider, SearchResult, ShoppingHit, WebHit } from "../types.js";
import { stripHtml } from "./text.js";

const WON_NUMBER = "((?:[0-9]{1,3}(?:,[0-9]{3})+)|[0-9]+)";
const WON_PATTERNS = [new RegExp(`^₩\\s?${WON_NUMBER}$`), new RegExp(`^${WON_NUMBER}\\s?원$`)];

/**
 * "₩89,000"이나 "89,000원"처럼 정확한 원화 표기만 가격으로 읽는다.
 * 달러, 소수점, 범위("₩89,000 ~ ₩120,000"), "12만원" 같은 표기는 잘못 읽을 수 있으므로 가격을 모르는 것으로 본다.
 */
export function parseWon(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const t = text.trim();
  for (const pattern of WON_PATTERNS) {
    const m = pattern.exec(t);
    if (!m) continue;
    const n = Number(m[1].replace(/,/g, ""));
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

type Endpoint = "lens" | "shopping" | "search";
const DEFAULT_CREDITS: Record<Endpoint, number> = { lens: 3, shopping: 2, search: 1 };
const TIMEOUT_MS: Record<Endpoint, number> = { lens: 15000, shopping: 10000, search: 10000 };

/**
 * Serper: 구글 렌즈, 구글 쇼핑, 웹 검색 결과를 대신 가져와 주는 서비스.
 * 렌즈는 직접 링크를 주지만 가격이 없고, 쇼핑은 가격을 주지만 링크가 구글 상품 페이지로 간다.
 */
export function createSerperProvider(config: Config, fetchFn: typeof fetch = fetch): SearchProvider {
  async function call(endpoint: Endpoint, body: Record<string, unknown>): Promise<{ json: Record<string, unknown>; credits: number }> {
    if (!config.serperApiKey) throw new Error("SERPER_API_KEY가 없습니다");
    const res = await fetchFn(`${config.serperBase}/${endpoint}`, {
      method: "POST",
      headers: { "X-API-KEY": config.serperApiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, gl: "kr", hl: "ko" }),
      signal: AbortSignal.timeout(TIMEOUT_MS[endpoint]),
    });
    if (!res.ok) throw new Error(`Serper ${endpoint} 실패 (${res.status})`);
    const json = ((await res.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    return { json, credits: typeof json.credits === "number" ? json.credits : DEFAULT_CREDITS[endpoint] };
  }
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

  return {
    name: "serper",

    async lens(imageUrl): Promise<SearchResult<LensHit>> {
      const { json, credits } = await call("lens", { url: imageUrl });
      const hits: LensHit[] = [];
      for (const o of list(json.organic)) {
        const title = str(o.title);
        const link = str(o.link);
        const image = str(o.imageUrl);
        const thumbnail = str(o.thumbnailUrl) ?? image;
        if (!title || !link || !thumbnail) continue;
        hits.push({ title: stripHtml(title), seller: str(o.source) ?? hostOf(link) ?? "", link, imageUrl: image ?? thumbnail, thumbnailUrl: thumbnail });
      }
      return { hits, credits };
    },

    async shopping(query): Promise<SearchResult<ShoppingHit>> {
      const { json, credits } = await call("shopping", { q: query, num: 20 });
      const hits: ShoppingHit[] = [];
      for (const o of list(json.shopping)) {
        const title = str(o.title);
        const seller = str(o.source);
        const imageUrl = str(o.imageUrl);
        const price = parseWon(o.price);
        if (!title || !seller || !imageUrl || price === null) continue;
        hits.push({ title: stripHtml(title), seller, price, imageUrl, googleLink: str(o.link) });
      }
      return { hits, credits };
    },

    async web(query): Promise<SearchResult<WebHit>> {
      const { json, credits } = await call("search", { q: query, num: 10 });
      const hits: WebHit[] = [];
      for (const o of list(json.organic)) {
        const title = str(o.title);
        const link = str(o.link);
        if (title && link) hits.push({ title: stripHtml(title), link });
      }
      return { hits, credits };
    },
  };
}
