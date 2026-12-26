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


/** 상품을 파는 곳이 아닌 것이 확실한 사이트: SNS, 영상, 블로그, 커뮤니티, 검색 페이지 */
const NON_STORE_HOSTS = [
  "x.com", "twitter.com", "instagram.com", "threads.com", "threads.net", "facebook.com", "youtube.com", "youtu.be", "tiktok.com",
  "reddit.com", "tumblr.com", "weibo.com", "weibo.cn", "sina.cn", "sina.com.cn", "xiaohongshu.com", "bilibili.com", "lemon8-app.com",
  "blog.naver.com", "cafe.naver.com", "post.naver.com", "tistory.com", "brunch.co.kr", "dcinside.com", "theqoo.net", "namu.wiki",
  "wikipedia.org", "search.yahoo.co.jp", "search.yahoo.com",
];

/**
 * 링크가 SNS 글, 블로그, 검색 페이지처럼 상품을 살 수 없는 곳인가.
 * 기사나 화보 페이지처럼 사이트만 봐서는 알 수 없는 것은 걸러 내지 않고 AI 판정에 맡긴다.
 */
export function isNonStorePage(link: string): boolean {
  let host: string;
  try {
    host = new URL(link).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.split(".").includes("pinterest")) return true;
  return NON_STORE_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
}

const NON_PRODUCT_SEGMENTS = new Set(["blog", "blogs", "news", "article", "articles", "magazine", "editorial", "lookbook", "lookbooks", "campaign", "campaigns", "journal", "stories", "press"]);

/** 쇼핑몰 사이트 안이라도 소식, 화보, 매거진 페이지면 상품을 살 수 있는 페이지가 아니다 */
export function isNonProductPath(link: string): boolean {
  try {
    return new URL(link).pathname.toLowerCase().split("/").some((segment) => NON_PRODUCT_SEGMENTS.has(segment));
  } catch {
    return false;
  }
}

const USED_SELLERS = ["번개장터", "당근", "중고나라", "후루츠패밀리", "메루카리", "mercari", "필웨이", "ebay", "poshmark", "grailed", "depop", "vinted"];
const RESALE_SELLERS = ["kream", "stockx", "솔드아웃", "soldout", "novelship"];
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
const GENERIC_SELLER_WORDS = ["online", "store", "shop", "official", "mall", "korea", "com", "www", "co", "kr", "net", "the", "and", "of", "inc"];
/** 주소에서 판매처를 가려내지 못하는 부분 */
const GENERIC_HOST_LABELS = ["www", "m", "com", "co", "kr", "net", "org", "jp", "au", "uk", "us", "io", "cn"];

/** 표의 이름이 판매처 이름에 들어 있는가. "크림"은 다른 가게 이름에도 흔히 들어가므로 이름 전체가 같을 때만 */
const aliasMatches = (normalized: string, alias: string) => (alias === "크림" ? normalized === alias : normalized.includes(alias));
/** 한글과 영문 표기가 달라도 같은 곳으로 보기 위한 대표 이름 */
function canonicalSeller(name: string): string | null {
  const n = norm(name);
  const group = SELLER_HOSTS.find(([names]) => names.some((alias) => aliasMatches(n, alias)));
  return group ? group[1] : null;
}

/** 중고나 개인 간 거래인가 */
export function isUsedSeller(p: { title: string; seller: string }): boolean {
  const seller = norm(p.seller);
  if (USED_SELLERS.some((u) => seller.includes(u))) return true;
  // "Unused", "중고등학생" 같은 말에 걸리지 않게 낱말 경계를 본다
  return [p.title, p.seller].some((text) => /\bused\b/i.test(text) || /중고(?!등)/.test(text));
}

/** 새 상품 리셀 플랫폼인가 */
export function isResaleSeller(seller: string): boolean {
  const s = norm(seller);
  return RESALE_SELLERS.some((r) => s.includes(r)) || canonicalSeller(seller) === "kream";
}

/** 해외 직구나 구매대행 상품인가 (제목과 판매처의 낱말로 판단) */
export function isOverseasListing(p: { title: string; seller: string }): boolean {
  return OVERSEAS_WORDS.some((w) => p.title.includes(w) || p.seller.includes(w));
}

/** 두 이름이 같은 판매처를 가리키는가 */
export function sameSeller(a: string, b: string): boolean {
  const ca = canonicalSeller(a);
  const cb = canonicalSeller(b);
  if (ca || cb) return ca === cb;
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // 짧은 조각이 우연히 겹치는 경우("On"과 "Amazon", "COS"와 "Costco")를 같은 곳으로 보지 않는다
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  const minLength = /[가-힣]/.test(shorter) ? 3 : 4;
  return shorter.length >= minLength && longer.includes(shorter);
}

/** 주소의 호스트가 그 판매처의 사이트인가 */
export function hostMatchesSeller(host: string, seller: string): boolean {
  const h = host.toLowerCase();
  const s = norm(seller);
  for (const [names, hostWord] of SELLER_HOSTS) {
    if (names.some((alias) => aliasMatches(s, alias))) return h.includes(hostWord);
  }
  // 표에 없는 판매처: 이름의 영문·숫자 부분을 이어 붙인 것과 주소의 이름 부분을 통째로 견준다.
  // 이름의 일부가 주소 어딘가에 들어 있는 것만으로는 인정하지 않는다("The North Face"와 facebook.com).
  const key = (seller.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !GENERIC_SELLER_WORDS.includes(w)).join("");
  if (key.length < 3) return false;
  const labels = h.split(".").filter((l) => !GENERIC_HOST_LABELS.includes(l)).map((l) => l.replace(/[^a-z0-9]/g, ""));
  return labels.some((label) => label === key || (key.length >= 5 && label.includes(key)) || (label.length >= 5 && key.includes(label)));
}

/** 판매처 목록의 순서: 0 타겟 쇼핑몰·공식몰, 1 그 밖의 국내, 2 리셀, 3 해외 */
export function sellerRank(s: { name: string; kind: "store" | "resale"; overseas: boolean }, brand: string | null): number {
  if (s.overseas) return 3;
  if (s.kind === "resale") return 2;
  return isTargetMall(s.name, brand) ? 0 : 1;
}
