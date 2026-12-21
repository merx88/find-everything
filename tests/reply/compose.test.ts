import { compose, renderText } from "../../src/reply/compose.js";
import { MSG } from "../../src/reply/messages.js";
import type { Card, OutMessage, Outcome } from "../../src/types.js";
import { item, verifiedOf } from "../helpers/fixtures.js";

const coat = item({ id: "item1", label: "코트", prominence: 1 });
const slacks = item({ id: "item2", label: "슬랙스", prominence: 2 });
const bag = item({ id: "item3", label: "가방", prominence: 3 });
const sameCard: Card = {
  label: "same",
  candidate: verifiedOf({ verdict: "same", title: "울 하프코트", brand: "브랜드A", price: 219000, mall: "29CM", link: "https://29cm/1", imageUrl: "https://img/1.jpg" }),
};
const midCard: Card = { label: "mid", candidate: verifiedOf({ title: "울 블렌드 하프코트", price: 89000, mall: "무신사", link: "https://musinsa/2" }) };
const budgetCard: Card = { label: "budget", candidate: verifiedOf({ title: "베이지 하프코트", price: 39900, mall: "쿠팡", link: "https://coupang/3" }) };
const foundSame: Outcome = { kind: "found", header: "same", cards: [sameCard, budgetCard, midCard], identified: null };
const similarOnly: Outcome = { kind: "found", header: "similar_only", cards: [budgetCard, midCard], identified: null };
const text = (m: OutMessage) => (m.type === "text" ? m.text : "(cards)");
const cards = (m: OutMessage) => {
  if (m.type !== "cards") throw new Error("cards가 아님");
  return m.cards;
};

test("문구는 기획서 그대로", () => {
  expect(MSG.ack).toBe("찾는 중이에요 👀");
  expect(MSG.same).toBe("찾았어요! 같은 상품이에요 ✨");
  expect(MSG.similarOnly).toBe("똑같은 건 못 찾았지만, 비슷한 상품을 가격대별로 골랐어요.");
  expect(MSG.noItems).toBe("옷을 못 찾았어요 😢 옷이 잘 보이는 장면을 캡처해서 보내 주세요.");
  expect(MSG.unsupported).toBe("이 콘텐츠는 제가 볼 수 없어요. 화면을 캡처해서 사진으로 보내 주세요.");
  expect(MSG.error).toBe("지금 찾는 데 문제가 생겼어요. 잠시 후 다시 공유해 주세요.");
  expect(MSG.dailyLimit).toBe("오늘은 여기까지 찾아드릴 수 있어요. 내일 다시 만나요!");
  expect(MSG.help).toBe(
    '안녕하세요! 인스타에서 본 옷을 찾아 드리는 봇이에요 👗 마음에 드는 릴스나 게시물을 저한테 공유해 주세요. "이 코트 찾아줘"처럼 한마디 붙이면 더 정확해요.',
  );
});

test("같은 상품 답장의 구성", () => {
  const out = compose(foundSame, coat, [slacks, bag]);
  expect(out).toHaveLength(3); // 제휴 카드가 없으므로 고지 없음
  expect(out[0]).toEqual({ type: "text", text: "찾았어요! 같은 상품이에요 ✨" });
  expect(cards(out[1])).toEqual([
    { title: "[같은 상품] 브랜드A 울 하프코트", subtitle: "219,000원 · 29CM", imageUrl: "https://img/1.jpg", buttonTitle: "보러가기", url: "https://29cm/1" },
    { title: "[가성비] 베이지 하프코트", subtitle: "39,900원 · 쿠팡", imageUrl: expect.any(String), buttonTitle: "보러가기", url: "https://coupang/3" },
    { title: "[중간] 울 블렌드 하프코트", subtitle: "89,000원 · 무신사", imageUrl: expect.any(String), buttonTitle: "보러가기", url: "https://musinsa/2" },
  ]);
  expect(out[2]).toEqual({
    type: "text",
    text: "다른 옷도 찾아드릴까요?",
    quickReplies: [
      { title: "슬랙스", payload: "item:item2" },
      { title: "가방", payload: "item:item3" },
    ],
  });
});

test("라벨 글자", () => {
  const out = compose(
    { kind: "found", header: "same_other_color", cards: [{ ...sameCard, label: "same_other_color" }, { ...midCard, label: "premium" }], identified: null },
    coat,
    [],
  );
  expect(text(out[0])).toBe("찾았어요! 같은 상품인데 색이 달라요.");
  expect(cards(out[1]).map((c) => c.title.split("]")[0] + "]")).toEqual(["[같은 상품·다른 색]", "[프리미엄]"]);
});

test("다른 품목이 없으면 버튼 메시지가 없다", () => {
  expect(compose(similarOnly, coat, [])).toHaveLength(2);
});

test("제휴 카드가 있으면 고지가 붙는다", () => {
  const out = compose({ ...similarOnly, cards: [{ ...budgetCard, affiliate: "general" }, midCard] } as Outcome, coat, [slacks]);
  expect(out.map(text)).toEqual([MSG.similarOnly, "(cards)", MSG.disclosureGeneral, MSG.others]);
});

test("쿠팡 제휴가 섞이면 쿠팡 문구", () => {
  const out = compose({ ...similarOnly, cards: [{ ...budgetCard, affiliate: "coupang" }, { ...midCard, affiliate: "general" }] } as Outcome, coat, []);
  expect(text(out[2])).toBe("이 메시지는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.");
});

test("범위 밖 물건이면 머리말에 안내가 덧붙는다", () => {
  const sofa = item({ scope: "out", label: "소파" });
  expect(text(compose(similarOnly, sofa, [])[0])).toBe(
    "똑같은 건 못 찾았지만, 비슷한 상품을 가격대별로 골랐어요.\n이런 물건은 아직 옷만큼 정확하지 않을 수 있어요.",
  );
});

test("결과 없음", () => {
  expect(compose({ kind: "no_results" }, coat, [])).toEqual([{ type: "text", text: MSG.noResults }]);
});

test("결과 없음이어도 다른 품목 버튼은 붙는다", () => {
  const out = compose({ kind: "no_results" }, coat, [slacks]);
  expect(out.map(text)).toEqual([MSG.noResults, MSG.others]);
});

test("살 곳 없음: 카드가 있을 때와 없을 때 문구", () => {
  const identified = { brand: "A", productName: "하프코트" };
  const withCards = compose({ kind: "found", header: "identified_unavailable", cards: [midCard], identified }, coat, []);
  expect(text(withCards[0])).toBe("이 옷은 A의 하프코트예요. 지금 살 수 있는 곳은 못 찾아서, 비슷한 상품을 골랐어요.");
  expect(withCards).toHaveLength(2);
  const noCards = compose({ kind: "found", header: "identified_unavailable", cards: [], identified }, coat, []);
  expect(noCards).toEqual([{ type: "text", text: "이 옷은 A의 하프코트예요. 지금 살 수 있는 곳은 못 찾았어요." }]);
});

test("제목은 80자로 자른다", () => {
  const long: Card = { label: "mid", candidate: verifiedOf({ title: "가".repeat(120) }) };
  const title = cards(compose({ kind: "found", header: "similar_only", cards: [long], identified: null }, coat, [])[1])[0].title;
  expect(title).toHaveLength(80);
  expect(title.endsWith("…")).toBe(true);
});

test("버튼은 눈에 띄는 순서로 13개, 글자는 20자까지", () => {
  const others = Array.from({ length: 15 }, (_, i) => item({ id: `item${i + 2}`, label: i === 0 ? "가".repeat(30) : `품목${i}`, prominence: 20 - i }));
  const last = compose(similarOnly, coat, others).at(-1)!;
  if (last.type !== "text") throw new Error("text가 아님");
  expect(last.quickReplies).toHaveLength(13);
  expect(last.quickReplies![0]).toEqual({ title: "품목14", payload: "item:item16" });
  expect(last.quickReplies!.every((q) => q.title.length <= 20)).toBe(true);
});

test("제목에 이미 브랜드가 있으면 다시 붙이지 않는다", () => {
  const c: Card = { label: "mid", candidate: verifiedOf({ title: "브랜드A 울 하프코트", brand: "브랜드A" }) };
  expect(cards(compose({ kind: "found", header: "similar_only", cards: [c], identified: null }, coat, [])[1])[0].title).toBe("[중간] 브랜드A 울 하프코트");
});

test("renderText", () => {
  const rendered = renderText(compose(similarOnly, coat, [slacks]));
  expect(rendered).toBe(
    [
      MSG.similarOnly,
      "[가성비] 베이지 하프코트\n39,900원 · 쿠팡\nhttps://coupang/3",
      "[중간] 울 블렌드 하프코트\n89,000원 · 무신사\nhttps://musinsa/2",
      MSG.others,
    ].join("\n\n"),
  );
});
