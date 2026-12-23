/** 품질 보장 범위: "in" = 옷·신발·가방·액세서리, "out" = 그 외 */
export type Scope = "in" | "out";

/** 장면 대비 0~1 좌표 */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Item {
  id: string;
  /** 버튼용 짧은 이름, 20자 이내 */
  label: string;
  category: string;
  scope: Scope;
  color: string;
  material: string;
  fit: string;
  details: string[];
  brand: string | null;
  productName: string | null;
  brandSource: "caption" | "logo" | null;
  /** 1 = 가장 눈에 띔 */
  prominence: number;
  frameIndex: number;
  box: Box;
  /** AI가 준 영역이 잘못돼 장면 전체로 바꿨다. 이런 품목은 이미지 검색에 보내지 않는다 */
  boxUncertain?: boolean;
  /** 쇼핑 검색어 1~3개 */
  queries: string[];
  /** 같은 상품을 찾을 쇼핑 검색어 (브랜드와 상품명을 알 때) */
  exactQuery?: string | null;
}

export interface Constraints {
  maxPrice?: number;
  minPrice?: number;
  color?: string;
}

export interface Recognition {
  items: Item[];
  targetId: string | null;
  constraints: Constraints;
  /** 사용자 글이 특정 물건을 지목했는가 (장면에서 못 찾았어도 true) */
  userNamedItem?: boolean;
}

export interface Product {
  /** `${provider}:${상품 ID}`, 없으면 link */
  key: string;
  title: string;
  brand: string | null;
  mall: string;
  /** 원 */
  price: number;
  link: string;
  imageUrl: string;
  provider: string;
}

export type Evidence = "brand_clue" | "image_match" | "keyword";

export interface Candidate extends Product {
  evidence: Evidence[];
}

export interface ImageMatch {
  pageUrl: string;
  pageTitle: string;
  imageUrl: string | null;
  /** 원화일 때만 값이 있다 */
  price: number | null;
  source: string | null;
}

export interface ShoppingProvider {
  name: string;
  search(query: string, limit: number): Promise<Product[]>;
}

export interface ImageSearchProvider {
  name: string;
  costKrw: number;
  search(jpeg: Buffer): Promise<ImageMatch[]>;
}

export type Verdict = "same" | "similar" | "unrelated";

export interface Verified extends Candidate {
  verdict: Verdict;
  sameColor: boolean;
  /** 0~100 */
  similarity: number;
}

export type CardLabel = "same" | "same_other_color" | "budget" | "mid" | "premium";

export interface Card {
  label: CardLabel;
  candidate: Verified;
  affiliate?: "general" | "coupang";
}

export interface Identified {
  brand: string;
  productName: string;
}

export type FoundHeader = "same" | "same_other_color" | "similar_only" | "identified_unavailable";

export type Outcome =
  | { kind: "found"; header: FoundHeader; cards: Card[]; identified: Identified | null }
  | { kind: "no_results" };

export interface QuickReply {
  title: string;
  payload: string;
}

export interface ReplyCard {
  title: string;
  subtitle: string;
  imageUrl: string;
  buttonTitle: string;
  url: string;
}

export type OutMessage =
  | { type: "text"; text: string; quickReplies?: QuickReply[] }
  | { type: "cards"; cards: ReplyCard[] };

export type MediaInput = { kind: "image"; data: Buffer } | { kind: "video"; path: string };

export type MediaKind = "reel" | "post" | "screenshot";

export type EngineRequest =
  | { type: "media"; userId: string; kind: MediaKind; media: MediaInput; caption?: string; text?: string }
  | { type: "text"; userId: string; text: string }
  /** payload = "item:<itemId>" */
  | { type: "button"; userId: string; payload: string }
  | { type: "unsupported"; userId: string };

export type LlmStep = "recognize" | "verify" | "followup";

export interface Trace {
  requestId: string;
  steps: { name: string; ms: number }[];
  warnings: string[];
  recognition: Recognition | null;
  candidateCount: number;
  verified: Verified[];
  outcome: Outcome | null;
  costKrw: number;
  error: string | null;
  models: Partial<Record<LlmStep, string>>;
}

export interface EngineResult {
  messages: OutMessage[];
  trace: Trace;
}

// ---- 상품 찾기 재설계 (2026-12-23) ----

export interface LensHit {
  title: string;
  seller: string;
  link: string;
  imageUrl: string;
  thumbnailUrl: string;
}

export interface ShoppingHit {
  title: string;
  seller: string;
  /** 원 */
  price: number;
  imageUrl: string;
  /** 구글 상품 페이지 링크 (판매처 링크가 아니다) */
  googleLink: string | null;
}

export interface WebHit {
  title: string;
  link: string;
}

export interface SearchResult<T> {
  hits: T[];
  credits: number;
}

/** 검색 수단. 지금은 Serper 하나이고, 쇼핑몰별 공식 API도 같은 틀로 끼운다 */
export interface SearchProvider {
  name: string;
  lens(imageUrl: string): Promise<SearchResult<LensHit>>;
  shopping(query: string): Promise<SearchResult<ShoppingHit>>;
  web(query: string): Promise<SearchResult<WebHit>>;
}

export type ListingOrigin = "lens" | "shopping_exact" | "shopping_similar";

/** 판정 전의 후보 */
export interface Listing {
  key: string;
  origin: ListingOrigin;
  title: string;
  seller: string;
  /** 판매처 직접 링크 (렌즈 후보만 처음부터 있다) */
  link: string | null;
  googleLink: string | null;
  price: number | null;
  /** 판정에 쓸 썸네일 주소 */
  imageUrl: string;
}

export type PageKind = "store" | "resale" | "used" | "other";

export interface JudgedListing extends Listing {
  verdict: Verdict;
  sameColor: boolean;
  /** 0~100 */
  similarity: number;
  pageKind: PageKind;
  overseas: boolean;
}

/** 같은 상품을 파는 곳 */
export interface Seller {
  name: string;
  link: string;
  /** false면 판매처가 아니라 구글 상품 페이지 링크 */
  direct: boolean;
  price: number | null;
  imageUrl: string;
  kind: "store" | "resale";
  overseas: boolean;
  affiliate?: "general" | "coupang";
}

export interface SimilarCard {
  label: "budget" | "mid" | "premium";
  title: string;
  seller: string;
  price: number;
  imageUrl: string;
  link: string;
  affiliate?: "general" | "coupang";
}

export type Answer =
  | {
      kind: "found";
      identified: Identified | null;
      sellers: Seller[];
      /** 보여 주는 판매처가 원본과 같은 색(색 조건이 있으면 그 색)인가 */
      sellersSameColor: boolean;
      /** 같은 상품을 파는 곳은 있었지만 가격 조건 때문에 모두 빠졌다 */
      sellersHiddenByPrice: boolean;
      similar: SimilarCard[];
      /** 비슷한 상품이 모두 같은 상품의 가격보다 싼가 */
      similarAllCheaper: boolean;
    }
  | { kind: "no_results" };
