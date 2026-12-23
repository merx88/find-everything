import type { Answer, Item, OutMessage, ReplyCard, Seller, SimilarCard } from "../types.js";
import { MSG } from "./messages.js";

const TIER_TEXT: Record<SimilarCard["label"], string> = { budget: "[가성비]", mid: "[중간]", premium: "[프리미엄]" };
const MAX_TEXT = 80;
const MAX_QUICK_REPLIES = 13;
const MAX_QUICK_REPLY_TITLE = 20;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

function sellerCard(s: Seller): ReplyCard {
  const prefix = s.kind === "resale" ? "리셀 · " : s.overseas ? "해외 · " : "";
  return {
    title: clip(s.name, MAX_TEXT),
    subtitle: clip(prefix + (s.price !== null ? won(s.price) : MSG.priceUnknown), MAX_TEXT),
    imageUrl: s.imageUrl,
    buttonTitle: "보러가기",
    url: s.link,
  };
}

function similarCard(c: SimilarCard): ReplyCard {
  return {
    title: clip(`${TIER_TEXT[c.label]} ${c.title}`, MAX_TEXT),
    subtitle: clip(`${won(c.price)} · ${c.seller}`, MAX_TEXT),
    imageUrl: c.imageUrl,
    buttonTitle: "보러가기",
    url: c.link,
  };
}

/**
 * 답장을 만든다: 머리말 → 판매처 카드 → (비슷한 상품 안내 →) 비슷한 상품 카드 → 제휴 고지 → 다른 품목 버튼.
 * 조사가 어긋나지 않도록 상품 이름은 줄을 바꿔 따로 쓴다.
 */
export function composeAnswer(answer: Answer, target: Item, otherItems: Item[]): OutMessage[] {
  const messages: OutMessage[] = [];

  if (answer.kind === "no_results") {
    messages.push({ type: "text", text: MSG.noResults });
  } else {
    const nameLine = answer.identified ? `${answer.identified.brand} · ${answer.identified.productName}` : null;
    const lines: string[] = [];
    let similarIsTheAnswer = false; // 머리말이 이미 "비슷한 상품을 골랐다"고 말하는 경우
    if (answer.sellers.length > 0) {
      lines.push(answer.sellersSameColor ? MSG.same : MSG.sameOtherColor);
      if (nameLine) lines.push(nameLine);
    } else if (answer.sellersHiddenByPrice) {
      lines.push(MSG.sameButPrice);
      if (nameLine) lines.push(nameLine);
    } else if (nameLine) {
      lines.push(MSG.identifiedNoSeller, nameLine, MSG.noSellerNow);
    } else {
      lines.push(MSG.similarOnly);
      similarIsTheAnswer = true;
    }
    if (target.scope === "out") lines.push(MSG.outOfScope);
    messages.push({ type: "text", text: lines.join("\n") });

    if (answer.sellers.length > 0) messages.push({ type: "cards", cards: answer.sellers.map(sellerCard) });
    if (answer.similar.length > 0) {
      if (!similarIsTheAnswer) messages.push({ type: "text", text: answer.similarAllCheaper ? MSG.similarCheaper : MSG.similarAlso });
      messages.push({ type: "cards", cards: answer.similar.map(similarCard) });
    }

    const affiliates = [...answer.sellers, ...answer.similar].map((c) => c.affiliate);
    if (affiliates.includes("coupang")) messages.push({ type: "text", text: MSG.disclosureCoupang });
    else if (affiliates.some(Boolean)) messages.push({ type: "text", text: MSG.disclosureGeneral });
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
