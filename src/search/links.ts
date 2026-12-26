import type { SearchProvider } from "../types.js";
import { hostMatchesSeller } from "./malls.js";

export interface LinkNeed {
  title: string;
  seller: string;
}

/**
 * 판매처 직접 링크도 구글 상품 페이지 링크도 없을 때 쓰는 마지막 링크: 구글 쇼핑에서 그 상품 제목과 판매처로 찾은 결과 화면.
 * 국내 작은 쇼핑몰의 쇼핑 검색 결과는 대부분 링크 없이 오기 때문에, 이것이 없으면 카드를 보여 줄 수 없다.
 */
export const shoppingSearchLink = (title: string, seller: string): string =>
  `https://www.google.com/search?udm=28&gl=kr&hl=ko&q=${encodeURIComponent(`${title} ${seller}`)}`;

/** 쇼핑몰의 첫 화면, 상품 목록, 후기, 검색 페이지인가. 그 상품의 페이지가 아니므로 링크로 쓰지 않는다 */
function isListingPage(url: URL): boolean {
  const path = url.pathname.toLowerCase();
  return path === "/" || path === "" || /(\/list\.html|\/category\/|\/categories\/|\/search|\/review|\/brand\/|\/brands\/|\/keywords\/)/.test(path);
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
          if ((url.protocol === "https:" || url.protocol === "http:") && hostMatchesSeller(url.host, need.seller) && !isListingPage(url)) return hit.link;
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
