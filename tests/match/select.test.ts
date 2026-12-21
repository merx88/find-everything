import { select } from "../../src/match/select.js";
import type { Outcome, Verified } from "../../src/types.js";
import { verifiedOf } from "../helpers/fixtures.js";

let n = 0;
const v = (over: Partial<Verified> = {}): Verified => verifiedOf({ key: `k${n++}`, ...over });
const found = (o: Outcome) => {
  if (o.kind !== "found") throw new Error("found가 아님");
  return o;
};
const brief = (o: Outcome) => found(o).cards.map((c) => [c.label, c.candidate.price]);

test("비슷한 상품 7개 → 3칸", () => {
  const list = [10, 20, 30, 40, 50, 60, 70].map((p, i) => v({ price: p * 1000, similarity: i === 1 ? 90 : 70 }));
  const o = select(list, null);
  expect(o).toMatchObject({ kind: "found", header: "similar_only", identified: null });
  expect(brief(o)).toEqual([
    ["budget", 20000],
    ["mid", 40000],
    ["premium", 60000],
  ]);
});

test("묶음 안에서는 유사도 → 타겟 쇼핑몰 → 낮은 가격 순으로 고른다", () => {
  const o = select(
    [
      v({ price: 10000, similarity: 70 }),
      v({ price: 12000, similarity: 70, mall: "무신사" }),
      v({ price: 50000, similarity: 80 }),
      v({ price: 90000, similarity: 60 }),
    ],
    null,
  );
  // 4개 → 묶음 [10000, 12000], [50000], [90000]
  expect(brief(o)).toEqual([
    ["budget", 12000],
    ["mid", 50000],
    ["premium", 90000],
  ]);
});

test("2개면 budget, premium / 1개면 mid", () => {
  expect(brief(select([v({ price: 30000 }), v({ price: 80000 })], null))).toEqual([
    ["budget", 30000],
    ["premium", 80000],
  ]);
  expect(brief(select([v({ price: 30000 })], null))).toEqual([["mid", 30000]]);
});

test("unrelated는 카드가 되지 않는다", () => {
  expect(select([v({ verdict: "unrelated" })], null)).toEqual({ kind: "no_results" });
  expect(brief(select([v({ verdict: "unrelated", price: 1000 }), v({ price: 30000 })], null))).toEqual([["mid", 30000]]);
});

test("같은 상품이 있으면 맨 위, 나머지는 더 싼 대체품", () => {
  const o = select(
    [v({ key: "s", verdict: "same", price: 200000 }), v({ key: "a", price: 40000 }), v({ key: "b", price: 90000 }), v({ key: "c", price: 300000 })],
    null,
  );
  expect(found(o).header).toBe("same");
  expect(found(o).cards.map((c) => [c.label, c.candidate.key])).toEqual([
    ["same", "s"],
    ["budget", "a"],
    ["mid", "b"],
  ]);
});

test("더 싼 대체품이 모자라면 비싼 것으로 채우고 premium 라벨", () => {
  const o = select([v({ verdict: "same", price: 50000 }), v({ price: 30000 }), v({ price: 80000 })], null);
  expect(brief(o)).toEqual([
    ["same", 50000],
    ["budget", 30000],
    ["premium", 80000],
  ]);
});

test("같은 상품만 있고 대체품이 없으면 카드 1장", () => {
  expect(brief(select([v({ verdict: "same", price: 50000 })], null))).toEqual([["same", 50000]]);
});

test("같은 상품 판매처가 여럿이면 타겟 쇼핑몰의 최저가 하나", () => {
  const o = select(
    [
      v({ key: "a", verdict: "same", mall: "A몰", price: 180000 }),
      v({ key: "m", verdict: "same", mall: "무신사", price: 195000 }),
      v({ key: "c", verdict: "same", mall: "29CM", price: 190000 }),
    ],
    null,
  );
  expect(found(o).cards.map((c) => c.candidate.key)).toEqual(["c"]);
});

test("타겟 쇼핑몰에 없으면 전체 최저가", () => {
  const o = select([v({ key: "a", verdict: "same", mall: "A몰", price: 180000 }), v({ key: "b", verdict: "same", mall: "B몰", price: 170000 })], null);
  expect(found(o).cards[0].candidate.key).toBe("b");
});

test("브랜드 자사몰도 타겟 쇼핑몰로 본다", () => {
  const o = select(
    [v({ key: "a", verdict: "same", mall: "A몰", price: 170000 }), v({ key: "own", verdict: "same", mall: "브랜드X 공식몰", brand: "브랜드X", price: 180000 })],
    null,
  );
  expect(found(o).cards[0].candidate.key).toBe("own");
});

test("색만 다른 같은 상품", () => {
  const o = select([v({ verdict: "same", sameColor: false, price: 50000 })], null);
  expect(found(o).header).toBe("same_other_color");
  expect(found(o).cards[0].label).toBe("same_other_color");
});

test("같은 색이 있으면 다른 색보다 우선", () => {
  const o = select(
    [v({ key: "other", verdict: "same", sameColor: false, price: 40000, mall: "무신사" }), v({ key: "exact", verdict: "same", sameColor: true, price: 60000 })],
    null,
  );
  expect(found(o).header).toBe("same");
  expect(found(o).cards[0].candidate.key).toBe("exact");
});

test("쿠팡은 가장 싼 칸에서만", () => {
  const o = select(
    [
      v({ key: "cp1", mall: "쿠팡", price: 10000, similarity: 60 }),
      v({ key: "a", price: 20000 }),
      v({ key: "cp2", mall: "쿠팡", price: 50000, similarity: 99 }),
      v({ key: "b", price: 55000, similarity: 60 }),
      v({ key: "c", price: 90000 }),
    ],
    null,
  );
  // 5개 → 묶음 [cp1, a], [cp2, b], [c]
  expect(found(o).cards.map((c) => [c.label, c.candidate.key])).toEqual([
    ["budget", "a"],
    ["mid", "b"],
    ["premium", "c"],
  ]);
});

test("가장 싼 칸에서는 쿠팡도 고를 수 있다", () => {
  const o = select([v({ key: "cp", mall: "쿠팡", price: 10000, similarity: 90 }), v({ key: "a", price: 20000 }), v({ key: "b", price: 60000 }), v({ key: "c", price: 90000 })], null);
  expect(found(o).cards[0]).toMatchObject({ label: "budget", candidate: { key: "cp" } });
});

test("쿠팡만 남은 비싼 칸은 건너뛴다", () => {
  const o = select([v({ key: "a", price: 10000 }), v({ key: "cp", mall: "쿠팡", price: 50000 }), v({ key: "c", price: 90000 })], null);
  expect(found(o).cards.map((c) => [c.label, c.candidate.key])).toEqual([
    ["budget", "a"],
    ["premium", "c"],
  ]);
});

test("같은 상품이 쿠팡과 다른 곳에 있으면 다른 곳", () => {
  const o = select([v({ key: "cp", verdict: "same", mall: "쿠팡", price: 100000 }), v({ key: "a", verdict: "same", mall: "A몰", price: 150000 })], null);
  expect(found(o).cards[0].candidate.key).toBe("a");
});

test("같은 상품이 쿠팡에만 있으면 쿠팡", () => {
  const o = select([v({ key: "cp", verdict: "same", mall: "쿠팡", price: 100000 })], null);
  expect(found(o).cards[0].candidate.key).toBe("cp");
});

test("브랜드와 상품명은 알지만 살 곳이 없음", () => {
  const identified = { brand: "A", productName: "하프코트" };
  expect(select([v({ price: 30000 })], identified)).toMatchObject({ kind: "found", header: "identified_unavailable", identified });
  expect(select([], identified)).toEqual({ kind: "found", header: "identified_unavailable", cards: [], identified });
  expect(select([v({ verdict: "unrelated" })], identified)).toMatchObject({ header: "identified_unavailable", cards: [] });
});

test("같은 상품을 찾았으면 identified가 있어도 same", () => {
  const o = select([v({ verdict: "same", price: 50000 })], { brand: "A", productName: "하프코트" });
  expect(found(o).header).toBe("same");
});

test("빈 입력은 no_results", () => {
  expect(select([], null)).toEqual({ kind: "no_results" });
});
