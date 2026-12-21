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
  maxTokens?: number;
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
        max_tokens: req.maxTokens ?? 4000,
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
        choices?: { message?: { content?: unknown } }[];
        usage?: { cost?: unknown };
      } | null;
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content !== "string" || content.trim() === "") throw new LlmOutputError("AI 응답이 비어 있습니다");
      const parsed = req.schema.safeParse(extractJson(content));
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
