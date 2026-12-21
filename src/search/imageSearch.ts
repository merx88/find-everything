import type { ImageMatch, ImageSearchProvider } from "../types.js";
import type { FetchLike } from "./naver.js";
import { stripHtml } from "./text.js";

/** 판매 페이지 제목에서 쇼핑 검색어로 쓸 부분만 남긴다 */
export function titleToQuery(pageTitle: string): string {
  const cleaned = pageTitle
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const longest = cleaned
    .split(/ \| | - | : /)
    .map((part) => part.trim())
    .reduce((best, part) => (part.length > best.length ? part : best), "");
  return longest.slice(0, 40).trim();
}

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

interface VisionPage {
  url?: string;
  pageTitle?: string;
  fullMatchingImages?: { url?: string }[];
  partialMatchingImages?: { url?: string }[];
}

/** 구글 Cloud Vision 웹 감지 (공식). 1,000건당 3.5달러 → 건당 약 5원 */
export function createVisionProvider(apiKey: string, fetchFn: FetchLike = fetch): ImageSearchProvider {
  return {
    name: "vision",
    costKrw: 5,
    async search(jpeg: Buffer): Promise<ImageMatch[]> {
      const res = await fetchFn(`https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [{ image: { content: jpeg.toString("base64") }, features: [{ type: "WEB_DETECTION", maxResults: 10 }] }],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Vision 이미지 검색 실패 (${res.status})`);
      const json = (await res.json()) as { responses?: { webDetection?: { pagesWithMatchingImages?: VisionPage[] } }[] };
      const pages = json.responses?.[0]?.webDetection?.pagesWithMatchingImages ?? [];
      return pages
        .filter((p): p is VisionPage & { url: string } => typeof p.url === "string" && p.url.length > 0)
        .map((p) => ({
          pageUrl: p.url,
          pageTitle: stripHtml(p.pageTitle ?? ""),
          imageUrl: p.fullMatchingImages?.[0]?.url ?? p.partialMatchingImages?.[0]?.url ?? null,
          price: null,
          source: hostOf(p.url),
        }));
    },
  };
}

interface LensMatch {
  title?: unknown;
  link?: unknown;
  source?: unknown;
  thumbnail?: unknown;
  price?: { extracted_value?: unknown; currency?: unknown };
}

/**
 * 구글 렌즈 대행 서비스(SerpApi, 비공식). 이미지 파일이 아니라 공개 주소를 받으므로
 * publish가 잘라 낸 이미지를 외부에서 볼 수 있는 주소로 올려 준다.
 */
export function createLensProvider(
  apiKey: string,
  publish: (jpeg: Buffer) => Promise<string>,
  costKrw: number,
  fetchFn: FetchLike = fetch,
): ImageSearchProvider {
  return {
    name: "lens",
    costKrw,
    async search(jpeg: Buffer): Promise<ImageMatch[]> {
      const url = new URL("https://serpapi.com/search.json");
      url.searchParams.set("engine", "google_lens");
      url.searchParams.set("url", await publish(jpeg));
      url.searchParams.set("hl", "ko");
      url.searchParams.set("country", "kr");
      url.searchParams.set("api_key", apiKey);
      const res = await fetchFn(url.toString(), { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(`Lens 이미지 검색 실패 (${res.status})`);
      const json = (await res.json()) as { visual_matches?: LensMatch[] };
      const out: ImageMatch[] = [];
      for (const m of json.visual_matches ?? []) {
        if (typeof m.link !== "string" || !m.link || typeof m.title !== "string" || !m.title) continue;
        const currency = m.price?.currency;
        const value = m.price?.extracted_value;
        const isWon = currency === "₩" || currency === "KRW";
        out.push({
          pageUrl: m.link,
          pageTitle: stripHtml(m.title),
          imageUrl: typeof m.thumbnail === "string" && m.thumbnail ? m.thumbnail : null,
          price: isWon && typeof value === "number" && value > 0 ? value : null,
          source: typeof m.source === "string" && m.source ? m.source : hostOf(m.link),
        });
      }
      return out;
    },
  };
}
