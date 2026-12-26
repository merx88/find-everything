import { z } from "zod";
import type { Config } from "../config.js";
import type { LlmStep } from "../types.js";

export type { LlmStep };

export type LlmContent = { type: "text"; text: string } | { type: "image"; jpeg: Buffer };

export interface LlmCall<T> {
  step: LlmStep;
  system: string;
  content: LlmContent[];
  schema: z.ZodType<T>;
  schemaName: string;
  /** 없으면 config.maxTokens */
  maxTokens?: number;
  /** 요청이 취소되면 진행 중인 호출을 끊는다 */
  signal?: AbortSignal;
}

export interface LlmResult<T> {
  data: T;
  costKrw: number;
  ms: number;
  model: string;
}

export interface Llm {
  call<T>(req: LlmCall<T>): Promise<LlmResult<T>>;
}

/** 응답이 비었거나 JSON이 아니거나 스키마에 맞지 않는다 */
export class LlmOutputError extends Error {}

export class LlmApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ModelOverride {
  model?: string;
  recognize?: string;
  verify?: string;
  followup?: string;
}

const STEP_CONFIG_KEY = {
  recognize: "modelRecognize",
  verify: "modelVerify",
  followup: "modelFollowup",
} as const satisfies Record<LlmStep, keyof Config>;

export function resolveModel(config: Config, step: LlmStep, override?: ModelOverride): string {
  const model = override?.[step] ?? override?.model ?? config[STEP_CONFIG_KEY[step]] ?? config.model;
  if (!model) throw new Error("AI 모델이 정해지지 않았습니다. FE_MODEL에 OpenRouter 모델 ID를 넣어 주세요.");
  return model;
}

export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new LlmOutputError("AI 응답에 JSON이 없습니다");
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new LlmOutputError("AI 응답의 JSON을 읽을 수 없습니다");
  }
}

export function createLlm(config: Config, override?: ModelOverride, fetchFn: typeof fetch = fetch): Llm {
  return {
    async call<T>(req: LlmCall<T>): Promise<LlmResult<T>> {
      if (!config.openRouterApiKey) throw new Error("OPENROUTER_API_KEY가 없습니다");
      const model = resolveModel(config, req.step, override);
      const jsonSchema = z.toJSONSchema(req.schema);
      const body: Record<string, unknown> = {
        model,
        max_tokens: req.maxTokens ?? config.maxTokens,
        messages: [
          {
            role: "system",
            content: `${req.system}\n\n아래 JSON 스키마에 맞는 JSON 하나만 답한다. 다른 글은 쓰지 않는다.\n${JSON.stringify(jsonSchema)}`,
          },
          {
            role: "user",
            content: req.content.map((c) =>
              c.type === "text"
                ? { type: "text", text: c.text }
                : { type: "image_url", image_url: { url: `data:image/jpeg;base64,${c.jpeg.toString("base64")}` } },
            ),
          },
        ],
        response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: jsonSchema } },
        usage: { include: true },
      };
      if (config.effort) body.reasoning = { effort: config.effort };

      const post = (payload: Record<string, unknown>) =>
        fetchFn(`${config.openRouterBase}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${config.openRouterApiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: req.signal,
        });

      const started = Date.now();
      let res = await post(body);
      if (res.status === 400 || res.status === 404) {
        // 구조화 출력을 지원하지 않는 모델일 수 있다. 스키마는 지시문에도 들어 있으므로 형식 지정 없이 한 번 더 보낸다.
        const { response_format: _dropped, ...withoutFormat } = body;
        res = await post(withoutFormat);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new LlmApiError(res.status, `AI 호출 실패 (${res.status}, ${model}): ${detail}`);
      }

      const json = (await res.json().catch(() => null)) as {
        model?: unknown;
        error?: { code?: unknown; message?: unknown };
        choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
        usage?: { cost?: unknown };
      } | null;
      // OpenRouter는 공급자 오류를 200 응답의 error에 담아 보내기도 한다
      if (json?.error) {
        const status = Number(json.error.code);
        throw new LlmApiError(Number.isFinite(status) && status > 0 ? status : 502, `AI 호출 실패 (${model}): ${String(json.error.message ?? "알 수 없는 오류").slice(0, 300)}`);
      }
      const choice = json?.choices?.[0];
      const content = choice?.message?.content;
      const maxTokens = body.max_tokens as number;
      const truncated = new LlmOutputError(`AI 응답이 길이 제한(${maxTokens} 토큰)에 걸려 잘렸습니다. FE_MAX_TOKENS를 늘려 주세요.`);
      if (typeof content !== "string" || content.trim() === "") {
        throw choice?.finish_reason === "length" ? truncated : new LlmOutputError("AI 응답이 비어 있습니다");
      }
      let extracted: unknown;
      try {
        extracted = extractJson(content);
      } catch (e) {
        throw choice?.finish_reason === "length" ? truncated : e;
      }
      const parsed = req.schema.safeParse(extracted);
      if (!parsed.success) throw new LlmOutputError(`AI 응답이 형식에 맞지 않습니다: ${parsed.error.message.slice(0, 300)}`);

      const cost = json?.usage?.cost;
      return {
        data: parsed.data,
        costKrw: typeof cost === "number" ? cost * config.krwPerUsd : 0,
        ms: Date.now() - started,
        model: typeof json?.model === "string" ? json.model : model,
      };
    },
  };
}
