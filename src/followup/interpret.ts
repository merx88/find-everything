import { z } from "zod";
import type { Llm } from "../llm/client.js";
import type { ConversationState } from "../store/db.js";
import type { Constraints } from "../types.js";

export type FollowUp =
  | { intent: "help" }
  | { intent: "search"; targetId: string; constraints: Constraints; queriesOverride: string[] | null };

const FollowUpOutput = z.object({
  intent: z.enum(["refine", "new_target", "unrelated"]),
  targetIndex: z.number().nullable(),
  cheaper: z.boolean(),
  maxPrice: z.number().nullable(),
  minPrice: z.number().nullable(),
  color: z.string().nullable(),
  queries: z.array(z.string()).nullable(),
});

const SYSTEM = `너는 쇼핑 도우미 봇의 대화에서 사용자가 방금 보낸 글의 뜻을 분류한다. 사용자는 앞서 사진이나 영상을 공유했고, 봇은 그 안의 물건 하나에 대해 상품을 찾아 주었다.

규칙:
- intent:
  - "refine": 지금 대상 물건을 다른 조건(가격, 색 등)으로 다시 찾아 달라는 요청.
  - "new_target": 목록의 다른 물건을 찾아 달라는 요청("바지도", "가방은?"). targetIndex에 그 물건의 번호를 넣는다. 목록에 없는 물건이면 targetIndex는 null.
  - "unrelated": 물건 찾기와 무관한 말(인사, 잡담, 다른 질문).
- cheaper: "더 싼 거", "더 저렴한 건?"처럼 더 싼 것을 원하면 true.
- maxPrice, minPrice: 글에 금액이 있으면 원 단위 숫자로 넣는다("5만 원 이하" → maxPrice 50000). 없으면 null.
- color: 색을 바꿔 달라는 요청이면 그 색을 넣는다. 아니면 null.
- queries: 색을 바꿔 달라는 요청일 때만, 현재 검색어에서 색만 바꾼 새 검색어를 넣는다. 아니면 null.`;

const positive = (n: number | null): n is number => n !== null && n > 0;

export async function interpret(
  text: string,
  state: ConversationState,
  llm: Llm,
  signal?: AbortSignal,
): Promise<{ followUp: FollowUp; costKrw: number; model: string }> {
  const items = state.recognition.items;
  const current = items.find((i) => i.id === state.targetId);
  const listing = items.map((it, i) => `${i}: ${it.label} (${[it.color, it.category].filter(Boolean).join(" ")})`).join("\n");

  const { data, costKrw, model } = await llm.call({
    step: "followup",
    system: SYSTEM,
    content: [
      {
        type: "text",
        text: [
          `사용자 글: ${text}`,
          `물건 목록:\n${listing}`,
          `현재 대상: ${items.findIndex((i) => i.id === state.targetId)}`,
          `현재 검색어: ${(current?.queries ?? []).join(", ")}`,
        ].join("\n\n"),
      },
    ],
    schema: FollowUpOutput,
    schemaName: "follow_up",
    signal,
  });

  const done = (followUp: FollowUp) => ({ followUp, costKrw, model });
  if (data.intent === "unrelated") return done({ intent: "help" });

  const stated: Constraints = {};
  if (positive(data.maxPrice)) stated.maxPrice = data.maxPrice;
  if (positive(data.minPrice)) stated.minPrice = data.minPrice;
  if (data.color?.trim()) stated.color = data.color.trim();

  if (data.intent === "new_target") {
    const next = data.targetIndex !== null && Number.isInteger(data.targetIndex) ? items[data.targetIndex] : undefined;
    if (!next) return done({ intent: "help" });
    // 대상이 바뀌면 이전 조건은 버리고 이번에 말한 조건만 쓴다
    return done({ intent: "search", targetId: next.id, constraints: stated, queriesOverride: null });
  }

  const constraints: Constraints = { ...state.constraints, ...stated };
  if (data.cheaper && stated.maxPrice === undefined && state.lastCardPrices.length > 0) {
    constraints.maxPrice = Math.min(...state.lastCardPrices) - 1;
  }
  const queries = stated.color ? (data.queries ?? []).map((q) => q.trim()).filter(Boolean) : [];
  return done({
    intent: "search",
    targetId: state.targetId,
    constraints,
    queriesOverride: queries.length > 0 ? queries : null,
  });
}
