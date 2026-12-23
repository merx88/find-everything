const TARGET_MALLS = ["29cm", "w컨셉", "wconcept", "무신사", "musinsa", "에이블리", "ably", "지그재그", "zigzag"];
const EXCLUDED_WORDS = ["해외", "직구", "구매대행", "중고"];
const EXCLUDED_MALLS = ["번개장터", "당근", "중고나라"];

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** 타겟이 실제로 쓰는 쇼핑몰이거나 그 브랜드의 자사몰인가 */
export function isTargetMall(mall: string, brand: string | null): boolean {
  const m = norm(mall);
  if (TARGET_MALLS.some((t) => m.includes(t))) return true;
  const b = brand ? norm(brand) : "";
  return b.length > 0 && m.includes(b);
}

export function isCoupang(mall: string): boolean {
  const m = norm(mall);
  return m.includes("쿠팡") || m.includes("coupang");
}

/** 해외 직구, 구매대행, 중고 상품 */
export function isExcluded(p: { title: string; mall: string }): boolean {
  if (EXCLUDED_WORDS.some((w) => p.title.includes(w) || p.mall.includes(w))) return true;
  return EXCLUDED_MALLS.some((m) => p.mall.includes(m));
}

// ---- 상품 찾기 재설계 (2026-12-23) ----

const USED_SELLERS = ["번개장터", "당근", "중고나라", "후루츠패밀리", "메루카리", "mercari", "필웨이", "ebay", "poshmark", "grailed", "depop", "vinted"];
const RESALE_SELLERS = ["kream", "크림", "stockx", "솔드아웃", "soldout", "novelship"];
const OVERSEAS_WORDS = ["해외", "직구", "구매대행"];

/** 판매처 이름에 들어 있는 말 → 그 판매처 사이트 주소에 있어야 하는 말 */
const SELLER_HOSTS: [string[], string][] = [
  [["무신사", "musinsa"], "musinsa"],
  [["29cm"], "29cm"],
  [["w컨셉", "wconcept"], "wconcept"],
  [["에이블리", "ably"], "a-bly"],
  [["지그재그", "zigzag"], "zigzag"],
  [["쿠팡", "coupang"], "coupang"],
  [["kream", "크림"], "kream"],
  [["ssg"], "ssg"],
  [["g마켓", "gmarket"], "gmarket"],
  [["11번가"], "11st"],
  [["롯데온"], "lotteon"],
  [["ssf"], "ssfshop"],
  [["아마존", "amazon"], "amazon"],
  [["stockx"], "stockx"],
];

/** 판매처 이름에 흔히 붙어 사이트를 가려내지 못하는 낱말 */
const GENERIC_SELLER_WORDS = ["online", "store", "shop", "official", "mall", "korea", "com", "www"];

/** 중고나 개인 간 거래인가 */
export function isUsedSeller(p: { title: string; seller: string }): boolean {
  const seller = norm(p.seller);
  if (USED_SELLERS.some((u) => seller.includes(u))) return true;
  return /used/i.test(p.title) || p.title.includes("중고");
}

/** 새 상품 리셀 플랫폼인가 */
export function isResaleSeller(seller: string): boolean {
  const s = norm(seller);
  return RESALE_SELLERS.some((r) => s.includes(r));
}

/** 해외 직구나 구매대행 상품인가 (제목과 판매처의 낱말로 판단) */
export function isOverseasListing(p: { title: string; seller: string }): boolean {
  return OVERSEAS_WORDS.some((w) => p.title.includes(w) || p.seller.includes(w));
}

/** 두 이름이 같은 판매처를 가리키는가 */
export function sameSeller(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return (x.length >= 2 && y.includes(x)) || (y.length >= 2 && x.includes(y));
}

/** 주소의 호스트가 그 판매처의 사이트인가 */
export function hostMatchesSeller(host: string, seller: string): boolean {
  const h = host.toLowerCase();
  const s = norm(seller);
  for (const [names, hostWord] of SELLER_HOSTS) {
    if (names.some((n) => s.includes(n))) return h.includes(hostWord);
  }
  // 표에 없는 판매처는 이름의 영문·숫자 부분이 주소에 들어 있는지로 본다
  const words = (seller.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !GENERIC_SELLER_WORDS.includes(w));
  const compactHost = h.replace(/[^a-z0-9]/g, "");
  return words.some((w) => compactHost.includes(w));
}

/** 판매처 목록의 순서: 0 타겟 쇼핑몰·공식몰, 1 그 밖의 국내, 2 리셀, 3 해외 */
export function sellerRank(s: { name: string; kind: "store" | "resale"; overseas: boolean }, brand: string | null): number {
  if (s.overseas) return 3;
  if (s.kind === "resale") return 2;
  return isTargetMall(s.name, brand) ? 0 : 1;
}
