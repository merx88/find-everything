import { sameSeller, sellerRank } from "../search/malls.js";
import type { Constraints, Identified, JudgedListing, ShoppingHit } from "../types.js";

/** 링크를 확정하기 전의 판매처 */
export interface SellerDraft {
  name: string;
  /** 판매처 직접 링크. 쇼핑 검색에서만 나온 판매처는 null이다 */
  link: string | null;
  googleLink: string | null;
  /** 직접 링크를 웹 검색으로 찾을 때 쓸 상품 제목 */
  title: string;
  price: number | null;
  imageUrl: string;
  kind: "store" | "resale";
  overseas: boolean;
}

export interface SellerPick {
  sellers: SellerDraft[];
  /** 보여 주는 판매처가 원본과 같은 색인가 */
  sameColor: boolean;
  /** 같은 상품을 파는 곳은 있었지만 가격 조건 때문에 모두 빠졌다 */
  hiddenByPrice: boolean;
  /** "같은 상품의 가격": 국내 일반 판매처의 가장 싼 가격. 리셀이나 해외 가격만 알면 null */
  basePrice: number | null;
}

const MAX_SELLERS = 5;

const words = (s: string) => s.toLowerCase().split(/[^0-9a-z가-힣]+/).filter(Boolean);

/** 제목이 그 상품의 것인가: 상품명 낱말의 절반 이상이 제목에 들어 있어야 한다 */
export function titleMatchesProduct(title: string, identified: Identified): boolean {
  const nameWords = words(identified.productName);
  if (nameWords.length === 0) return false;
  const compactTitle = title.toLowerCase().replace(/\s+/g, "");
  const hits = nameWords.filter((w) => compactTitle.includes(w)).length;
  return hits * 2 >= nameWords.length;
}

const min = (values: number[]): number | null => (values.length > 0 ? Math.min(...values) : null);

/** 같은 상품으로 판정된 후보를 판매처별로 묶어 최대 5곳을 고른다 */
export function buildSellers(
  judged: JudgedListing[],
  extraPrices: ShoppingHit[],
  identified: Identified | null,
  constraints: Constraints,
  brand: string | null,
): SellerPick {
  let eligible = judged.filter((j) => j.verdict === "same" && (j.pageKind === "store" || j.pageKind === "resale"));
  if (eligible.length === 0) return { sellers: [], sameColor: true, hiddenByPrice: false, basePrice: null };

  const sameColor = eligible.some((j) => j.sameColor);
  if (sameColor) eligible = eligible.filter((j) => j.sameColor);

  // 판매처별로 묶는다. 렌즈 후보(직접 링크가 있음)를 먼저 보아 묶음의 이름과 링크를 정한다
  const groups: JudgedListing[][] = [];
  for (const listing of [...eligible].sort((a, b) => Number(b.origin === "lens") - Number(a.origin === "lens"))) {
    const group = groups.find((g) => sameSeller(g[0].seller, listing.seller));
    if (group) group.push(listing);
    else groups.push([listing]);
  }

  let sellers: SellerDraft[] = groups.map((group) => {
    const head = group[0];
    const name = head.seller;
    let price = min(group.flatMap((l) => (l.price !== null ? [l.price] : [])));
    if (price === null && identified) {
      price = min(extraPrices.filter((h) => sameSeller(h.seller, name) && titleMatchesProduct(h.title, identified)).map((h) => h.price));
    }
    return {
      name,
      link: group.find((l) => l.link)?.link ?? null,
      googleLink: group.find((l) => l.googleLink)?.googleLink ?? null,
      title: head.title,
      price,
      imageUrl: head.imageUrl,
      kind: group.some((l) => l.pageKind === "resale") ? "resale" : "store",
      overseas: head.overseas,
    };
  });

  const before = sellers.length;
  sellers = sellers.filter(
    (s) =>
      s.price === null ||
      ((constraints.maxPrice === undefined || s.price <= constraints.maxPrice) && (constraints.minPrice === undefined || s.price >= constraints.minPrice)),
  );
  const hiddenByPrice = before > 0 && sellers.length === 0;

  sellers.sort(
    (a, b) =>
      sellerRank(a, brand) - sellerRank(b, brand) ||
      Number(a.price === null) - Number(b.price === null) ||
      (a.price ?? 0) - (b.price ?? 0),
  );
  sellers = sellers.slice(0, MAX_SELLERS);

  const basePrice = min(sellers.flatMap((s) => (s.price !== null && s.kind === "store" && !s.overseas ? [s.price] : [])));
  return { sellers, sameColor, hiddenByPrice, basePrice };
}
