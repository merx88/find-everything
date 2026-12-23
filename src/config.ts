export interface Config {
  openRouterApiKey: string | null;
  openRouterBase: string;
  /** OpenRouter 모델 ID. 기본값 없음 */
  model: string | null;
  modelRecognize: string | null;
  modelVerify: string | null;
  modelFollowup: string | null;
  effort: "low" | "medium" | "high" | null;
  serperApiKey: string | null;
  serperBase: string;
  /** Serper 크레딧 하나의 원화 값 (비용 추정용) */
  serperKrwPerCredit: number;
  naverClientId: string | null;
  naverClientSecret: string | null;
  naverApiBase: string;
  imageSearch: "none" | "vision" | "lens";
  googleVisionApiKey: string | null;
  serpApiKey: string | null;
  publicBaseUrl: string | null;
  dailyLimit: number;
  verifyMax: number;
  frameCount: number;
  timeoutMs: number;
  dataDir: string;
  /** 테스트 화면 서버가 붙는 주소. 기본은 이 컴퓨터에서만 접속 가능 */
  host: string;
  port: number;
  /** 이미지 검색용으로 잘라 낸 이미지만 내보내는 공개 전용 포트 */
  publicPort: number;
  /** AI 응답 최대 토큰 (추론 토큰 포함) */
  maxTokens: number;
  krwPerUsd: number;
  lensCostKrw: number;
  ffmpegPath: string;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env): Config {
  const str = (name: string): string | null => {
    const v = env[name]?.trim();
    return v ? v : null;
  };
  const oneOf = <T extends string>(name: string, allowed: readonly T[]): T | null => {
    const v = str(name);
    if (v === null) return null;
    if (!(allowed as readonly string[]).includes(v)) {
      throw new Error(`${name}: "${v}"는 쓸 수 없는 값입니다 (가능한 값: ${allowed.join(", ")})`);
    }
    return v as T;
  };
  const num = (name: string, fallback: number, min: number): number => {
    const v = str(name);
    if (v === null) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min) {
      throw new Error(`${name}: "${v}"는 ${min} 이상의 숫자여야 합니다`);
    }
    return n;
  };

  return {
    openRouterApiKey: str("OPENROUTER_API_KEY"),
    openRouterBase: (str("OPENROUTER_BASE") ?? "https://openrouter.ai/api/v1").replace(/\/+$/, ""),
    model: str("FE_MODEL"),
    modelRecognize: str("FE_MODEL_RECOGNIZE"),
    modelVerify: str("FE_MODEL_VERIFY"),
    modelFollowup: str("FE_MODEL_FOLLOWUP"),
    effort: oneOf("FE_EFFORT", ["low", "medium", "high"] as const),
    serperApiKey: str("SERPER_API_KEY"),
    serperBase: (str("SERPER_BASE") ?? "https://google.serper.dev").replace(/\/+$/, ""),
    serperKrwPerCredit: num("FE_SERPER_KRW_PER_CREDIT", 1.4, 0),
    naverClientId: str("NAVER_CLIENT_ID"),
    naverClientSecret: str("NAVER_CLIENT_SECRET"),
    naverApiBase: (str("NAVER_API_BASE") ?? "https://openapi.naver.com").replace(/\/+$/, ""),
    imageSearch: oneOf("FE_IMAGE_SEARCH", ["none", "vision", "lens"] as const) ?? "none",
    googleVisionApiKey: str("GOOGLE_VISION_API_KEY"),
    serpApiKey: str("SERPAPI_KEY"),
    publicBaseUrl: str("PUBLIC_BASE_URL")?.replace(/\/+$/, "") ?? null,
    dailyLimit: num("FE_DAILY_LIMIT", 30, 1),
    verifyMax: num("FE_VERIFY_MAX", 18, 1),
    frameCount: num("FE_FRAME_COUNT", 6, 1),
    timeoutMs: num("FE_TIMEOUT_MS", 60000, 1),
    dataDir: str("FE_DATA_DIR") ?? "./data",
    host: str("FE_HOST") ?? "127.0.0.1",
    port: num("PORT", 3000, 1),
    publicPort: num("FE_PUBLIC_PORT", 3001, 1),
    maxTokens: num("FE_MAX_TOKENS", 8000, 1),
    krwPerUsd: num("FE_KRW_PER_USD", 1400, 0),
    lensCostKrw: num("FE_LENS_COST_KRW", 20, 0),
    ffmpegPath: str("FFMPEG_PATH") ?? "ffmpeg",
  };
}
