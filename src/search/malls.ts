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
