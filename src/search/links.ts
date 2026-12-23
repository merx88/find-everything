import type { SearchProvider } from "../types.js";
import { hostMatchesSeller } from "./malls.js";

export interface LinkNeed {
  title: string;
  seller: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 쇼핑 검색 결과에는 판매처 직접 링크가 없어서, 웹 검색(상품 제목 + 판매처 이름)으로 찾는다.
 * 그 판매처 사이트의 링크가 아니면 쓰지 않는다.
 */
export async function findDirectLinks(
  needs: LinkNeed[],
  search: SearchProvider,
): Promise<{ links: (string | null)[]; warnings: string[]; credits: number }> {
  const warnings: string[] = [];
  let credits = 0;
  const links = await Promise.all(
    needs.map(async (need) => {
      try {
        const result = await search.web(`${need.title} ${need.seller}`);
        credits += result.credits;
        for (const hit of result.hits) {
          let url: URL;
          try {
            url = new URL(hit.link);
          } catch {
            continue;
          }
          if ((url.protocol === "https:" || url.protocol === "http:") && hostMatchesSeller(url.host, need.seller)) return hit.link;
        }
        return null;
      } catch (e) {
        warnings.push(`serper web:${need.title} ${need.seller}: ${message(e)}`);
        return null;
      }
    }),
  );
  return { links, warnings, credits };
}
