import type { Candidate, Card } from "../types.js";

/** 쇼핑몰별 제휴 링크 변환기. 1단계에서는 등록된 변환기가 없다 */
export interface LinkConverter {
  name: string;
  disclosure: "general" | "coupang";
  matches(c: Candidate): boolean;
  convert(url: string): Promise<string>;
}

/** 카드마다 처음 맞는 변환기로 링크를 바꾼다. 변환에 실패하면 원래 링크를 그대로 둔다 */
export function applyConverters(cards: Card[], converters: LinkConverter[]): Promise<Card[]> {
  return Promise.all(
    cards.map(async (card): Promise<Card> => {
      const converter = converters.find((c) => c.matches(card.candidate));
      if (!converter) return card;
      try {
        const link = await converter.convert(card.candidate.link);
        return { ...card, candidate: { ...card.candidate, link }, affiliate: converter.disclosure };
      } catch {
        return card;
      }
    }),
  );
}
