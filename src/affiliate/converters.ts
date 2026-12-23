/** 쇼핑몰별 제휴 링크 변환기. 판매처 이름으로 맞춘다. 지금은 등록된 변환기가 없다(4단계에서 붙인다) */
export interface LinkConverter {
  name: string;
  disclosure: "general" | "coupang";
  matches(seller: string): boolean;
  convert(url: string): Promise<string>;
}

/** 카드마다 처음 맞는 변환기로 링크를 바꾼다. 변환에 실패하면 원래 링크를 그대로 둔다 */
export function applyConverters<T extends { link: string; affiliate?: "general" | "coupang" }>(
  cards: T[],
  sellerOf: (card: T) => string,
  converters: LinkConverter[],
): Promise<T[]> {
  return Promise.all(
    cards.map(async (card): Promise<T> => {
      const converter = converters.find((c) => c.matches(sellerOf(card)));
      if (!converter) return card;
      try {
        return { ...card, link: await converter.convert(card.link), affiliate: converter.disclosure };
      } catch {
        return card;
      }
    }),
  );
}
