import sharp from "sharp";
import type { Llm, LlmCall } from "../../src/llm/client.js";
import type { Candidate, Item, Verified } from "../../src/types.js";

export function item(over: Partial<Item> = {}): Item {
  return {
    id: "item1",
    label: "코트",
    category: "코트",
    scope: "in",
    color: "베이지",
    material: "울",
    fit: "하프",
    details: [],
    brand: null,
    productName: null,
    brandSource: null,
    prominence: 1,
    frameIndex: 0,
    box: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
    queries: ["베이지 울 하프코트"],
    ...over,
  };
}

export function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    key: "naver:1",
    title: "울 하프코트",
    brand: null,
    mall: "A몰",
    price: 50000,
    link: "https://shop.example/1",
    imageUrl: "https://img.example/1.jpg",
    provider: "naver",
    evidence: ["keyword"],
    ...over,
  };
}

export function verifiedOf(over: Partial<Verified> = {}): Verified {
  return { ...candidate(), verdict: "similar", sameColor: true, similarity: 70, ...over };
}

export function jpeg(width = 200, height = 200): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: "#777777" } })
    .jpeg()
    .toBuffer();
}

/** 단계별로 준비한 값을 돌려주는 가짜 llm. 받은 호출은 calls에 쌓인다 */
export function fakeLlm(byStep: Partial<Record<LlmCall<unknown>["step"], unknown | ((req: LlmCall<unknown>) => unknown)>>) {
  const calls: LlmCall<unknown>[] = [];
  const llm: Llm = {
    async call<T>(req: LlmCall<T>) {
      calls.push(req as LlmCall<unknown>);
      const prepared = byStep[req.step];
      if (prepared === undefined) throw new Error(`fakeLlm: ${req.step} 단계의 응답이 준비되지 않았습니다`);
      const raw = typeof prepared === "function" ? (prepared as (r: LlmCall<unknown>) => unknown)(req as LlmCall<unknown>) : prepared;
      // 실제 llm처럼 스키마를 거친다
      return { data: req.schema.parse(raw), costKrw: 10, ms: 1, model: `fake/${req.step}` };
    },
  };
  return { llm, calls };
}
