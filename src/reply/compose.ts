import type { Card, CardLabel, Item, OutMessage, Outcome, ReplyCard } from "../types.js";
import { MSG } from "./messages.js";

const LABEL_TEXT: Record<CardLabel, string> = {
  same: "[같은 상품]",
  same_other_color: "[같은 상품·다른 색]",
  budget: "[가성비]",
  mid: "[중간]",
  premium: "[프리미엄]",
};

const MAX_TITLE = 80;
const MAX_QUICK_REPLIES = 13;
const MAX_QUICK_REPLY_TITLE = 20;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function toReplyCard(card: Card): ReplyCard {
  const { candidate } = card;
  const brand = candidate.brand && !candidate.title.includes(candidate.brand) ? `${candidate.brand} ` : "";
  return {
    title: clip(`${LABEL_TEXT[card.label]} ${brand}${candidate.title}`, MAX_TITLE),
    subtitle: clip(`${candidate.price.toLocaleString("ko-KR")}원 · ${candidate.mall}`, MAX_TITLE),
    imageUrl: candidate.imageUrl,
    buttonTitle: "보러가기",
    url: candidate.link,
  };
}

function header(outcome: Outcome): string {
  if (outcome.kind === "no_results") return MSG.noResults;
  switch (outcome.header) {
    case "same":
      return MSG.same;
    case "same_other_color":
      return MSG.sameOtherColor;
    case "similar_only":
      return MSG.similarOnly;
    case "identified_unavailable": {
      if (!outcome.identified) return MSG.similarOnly;
      const { brand, productName } = outcome.identified;
      return outcome.cards.length > 0 ? MSG.identifiedUnavailable(brand, productName) : MSG.identifiedOnly(brand, productName);
    }
  }
}

/** 선택 결과를 채널에 보낼 메시지 목록으로 만든다: 머리말 → 카드 → 제휴 고지 → 다른 품목 버튼 */
export function compose(outcome: Outcome, target: Item, otherItems: Item[]): OutMessage[] {
  const messages: OutMessage[] = [];
  const cards = outcome.kind === "found" ? outcome.cards : [];

  let head = header(outcome);
  if (outcome.kind === "found" && target.scope === "out") head += `\n${MSG.outOfScope}`;
  messages.push({ type: "text", text: head });

  if (cards.length > 0) {
    messages.push({ type: "cards", cards: cards.map(toReplyCard) });
    if (cards.some((c) => c.affiliate === "coupang")) messages.push({ type: "text", text: MSG.disclosureCoupang });
    else if (cards.some((c) => c.affiliate)) messages.push({ type: "text", text: MSG.disclosureGeneral });
  }

  if (otherItems.length > 0) {
    messages.push({
      type: "text",
      text: MSG.others,
      quickReplies: [...otherItems]
        .sort((a, b) => a.prominence - b.prominence)
        .slice(0, MAX_QUICK_REPLIES)
        .map((it) => ({ title: it.label.slice(0, MAX_QUICK_REPLY_TITLE), payload: `item:${it.id}` })),
    });
  }
  return messages;
}

/** 카드 전송이 안 될 때 쓸 글 버전 */
export function renderText(messages: OutMessage[]): string {
  return messages
    .flatMap((m) => (m.type === "text" ? [m.text] : m.cards.map((c) => `${c.title}\n${c.subtitle}\n${c.url}`)))
    .join("\n\n");
}
