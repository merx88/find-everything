import { z } from "zod";
import type { Llm, LlmContent } from "../llm/client.js";
import { clampBox, isValidBox } from "../media/image.js";
import type { Constraints, Item, Recognition } from "../types.js";

export interface RecognizeInput {
  frames: Buffer[];
  caption?: string;
  text?: string;
  /** 같은 사진이 올라온 페이지들의 "제목 / 판매처" (사진 전체로 렌즈를 돌린 결과) */
  sourceClues?: string[];
  signal?: AbortSignal;
}

const RawItem = z.object({
  label: z.string(),
  category: z.string(),
  scope: z.enum(["in", "out"]),
  color: z.string(),
  material: z.string(),
  fit: z.string(),
  details: z.array(z.string()),
  brand: z.string().nullable(),
  productName: z.string().nullable(),
  brandSource: z.enum(["caption", "logo", "source"]).nullable(),
  prominence: z.number(),
  frameIndex: z.number(),
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  queries: z.array(z.string()),
  exactQuery: z.string().nullable(),
});

const RecognitionOutput = z.object({
  items: z.array(RawItem),
  userNamedItem: z.boolean(),
  userTargetIndex: z.number().nullable(),
  maxPrice: z.number().nullable(),
  minPrice: z.number().nullable(),
  color: z.string().nullable(),
});

const SYSTEM = `너는 인스타그램 릴스나 게시물의 장면에서 사람들이 사고 싶어 할 물건을 찾아 정리하는 일을 한다.

규칙:
- 장면에 보이는, 찾아서 살 만한 물건을 모두 items에 나열한다: 옷, 신발, 가방, 액세서리(주얼리, 모자, 벨트, 스카프, 선글라스 등), 가구, 소품, 화장품 등.
- 찾을 만한 물건이 하나도 없으면(풍경, 음식, 글자만 있는 화면 등) items를 빈 배열로 둔다.
- 사진 속 사람이 누구인지는 추측하지 않고, 어디에도 쓰지 않는다. 물건만 본다.
- scope: 옷, 신발, 가방, 액세서리면 "in", 그 외(가구, 소품, 화장품 등)는 "out".
- label: 버튼에 쓸 짧은 한국어 이름(20자 이내). 예: "코트", "슬랙스", "숄더백".
- category: 물건의 종류. color, material, fit(핏과 기장), details(눈에 띄는 디테일)를 한국어로 쓴다. 알 수 없으면 빈 문자열이나 빈 배열.
- brand, productName: 캡션에 적혀 있거나, 사진 속 로고로 확인되거나, 사진 출처 단서가 뒷받침할 때만 채운다. 추측하지 않는다. 근거가 없으면 null. brandSource는 근거가 캡션이면 "caption", 로고면 "logo", 사진 출처 단서면 "source", 없으면 null.
- 사진 출처 단서: 이 사진과 같은 사진이 올라온 웹 페이지들의 제목과 사이트 이름이다. 어느 브랜드의 화보나 상품 사진인지 알려 주는 단서로만 쓴다. 여러 단서가 같은 브랜드를 가리킬 때 믿는다. 단서에 사람 이름이 있어도 사람에 대한 것은 어디에도 쓰지 않는다.
- prominence: 화면에서 가장 크고 중심에 있는 물건이 1, 그다음이 2 … (물건마다 다른 숫자).
- frameIndex: 그 물건이 가장 잘 보이는 장면의 번호. box: 그 장면에서 물건이 차지하는 영역(왼쪽 위 x, y와 너비 w, 높이 h, 모두 0~1 비율).
- queries: 한국 쇼핑몰에서 **비슷한** 물건을 찾을 한국어 검색어 1~3개. 구체적인 것부터. 브랜드명은 넣지 않는다. 예: "베이지 울 더블 하프코트", "베이지 하프코트".
- exactQuery: 브랜드와 상품명을 알 때, **바로 그 상품**을 쇼핑에서 찾을 검색어. 브랜드를 보통 영문으로 쓰면 영문 브랜드명과 영문 상품명으로 쓴다(예: "Mardi Mercredi Flowermardi sweatshirt"). 색과 사이즈는 넣지 않는다. 근거가 없으면 null.
- userNamedItem: 사용자 글이 특정 물건을 가리키면 true("이 코트", "팔찌 찾아줘"). 그 물건을 장면에서 못 찾았어도 true다. 그냥 공유만 했거나 물건을 가리키지 않으면 false.
- 사용자 글이 가리키는 물건이 items에 있으면 userTargetIndex에 그 순번(0부터)을 넣는다. 가리키지 않았거나 장면에서 못 찾았으면 null.
- 사용자가 원하는 색을 말했으면 queries는 그 색으로 쓴다.
- 사용자 글에 가격 조건이 있으면 maxPrice, minPrice에 원 단위 숫자로 넣는다("5만 원 이하" → maxPrice 50000). 원하는 색을 말했으면 color에 넣는다. 없으면 null.`;

/** 대상 품목을 고른다: 지목한 품목 → 범위 안에서 가장 눈에 띄는 품목 → 전체에서 가장 눈에 띄는 품목 */
export function pickTarget(items: Item[], userTargetIndex: number | null): string | null {
  if (userTargetIndex !== null && Number.isInteger(userTargetIndex) && items[userTargetIndex]) {
    return items[userTargetIndex].id;
  }
  const byProminence = (list: Item[]) => [...list].sort((a, b) => a.prominence - b.prominence)[0];
  const inScope = items.filter((i) => i.scope === "in");
  return (byProminence(inScope) ?? byProminence(items))?.id ?? null;
}

const blankToNull = (s: string | null): string | null => (s && s.trim() ? s.trim() : null);

export async function recognize(
  input: RecognizeInput,
  llm: Llm,
): Promise<{ recognition: Recognition; userTargetFound: boolean; costKrw: number; model: string }> {
  const content: LlmContent[] = [];
  input.frames.forEach((jpeg, i) => {
    content.push({ type: "text", text: `장면 ${i}` }, { type: "image", jpeg });
  });
  content.push({
    type: "text",
    text:
      `캡션: ${input.caption?.trim() || "(없음)"}\n사용자 글: ${input.text?.trim() || "(없음)"}` +
      (input.sourceClues?.length ? `\n사진 출처 단서:\n${input.sourceClues.map((c) => `- ${c}`).join("\n")}` : ""),
  });

  const { data, costKrw, model } = await llm.call({
    step: "recognize",
    system: SYSTEM,
    content,
    schema: RecognitionOutput,
    schemaName: "recognition",
    signal: input.signal,
  });

  const items: Item[] = data.items.map((raw, i) => {
    const queries = raw.queries.map((q) => q.trim()).filter(Boolean).slice(0, 3);
    return {
      ...raw,
      id: `item${i + 1}`,
      label: (raw.label.trim() || raw.category.trim() || "물건").slice(0, 20),
      brand: blankToNull(raw.brand),
      productName: blankToNull(raw.productName),
      frameIndex: Number.isInteger(raw.frameIndex) && raw.frameIndex >= 0 && raw.frameIndex < input.frames.length ? raw.frameIndex : 0,
      box: clampBox(raw.box),
      ...(isValidBox(raw.box) ? {} : { boxUncertain: true }),
      queries: queries.length > 0 ? queries : [`${raw.color} ${raw.category}`.trim()],
      exactQuery: blankToNull(raw.exactQuery),
    };
  });

  const constraints: Constraints = {};
  if (data.maxPrice !== null && data.maxPrice > 0) constraints.maxPrice = data.maxPrice;
  if (data.minPrice !== null && data.minPrice > 0) constraints.minPrice = data.minPrice;
  if (blankToNull(data.color)) constraints.color = data.color!.trim();

  const namedIndexValid = data.userTargetIndex !== null && Number.isInteger(data.userTargetIndex) && Boolean(items[data.userTargetIndex]);
  return {
    recognition: { items, targetId: pickTarget(items, data.userTargetIndex), constraints, userNamedItem: data.userNamedItem },
    // 사용자가 물건을 지목했는데 장면에서 찾지 못했으면 false (영상을 더 촘촘히 다시 볼 신호)
    userTargetFound: !data.userNamedItem || namedIndexValid,
    costKrw,
    model,
  };
}
