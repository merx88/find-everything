import { summarize, type Grade, type RunResult } from "../../src/eval/summary.js";
import type { Answer, Trace } from "../../src/types.js";

type Shape = "same" | "name_only" | "similar_only" | null;
const answerOf = (shape: Shape): Answer => {
  if (shape === null) return { kind: "no_results" };
  const base = { kind: "found" as const, sellersSameColor: true, sellersHiddenByPrice: false, similar: [], similarAllCheaper: false };
  if (shape === "same") {
    return { ...base, identified: { brand: "B", productName: "P" }, sellers: [{ name: "무신사", link: "https://m/1", direct: true, price: null, imageUrl: "https://t/1", kind: "store", overseas: false }] };
  }
  if (shape === "name_only") return { ...base, identified: { brand: "B", productName: "P" }, sellers: [] };
  return { ...base, identified: null, sellers: [] };
};
const trace = (shape: Shape, costKrw: number): Trace => ({
  requestId: "r", steps: [], warnings: [], recognition: null, cropPath: null, publicFetches: [], sourceClues: [], candidateCount: 0, judged: [],
  answer: answerOf(shape), costKrw, error: null, models: {},
});
const res = (sampleId: string, shape: Shape, totalMs: number, costKrw: number, hasBrandClue: boolean): RunResult => ({
  sampleId, meta: { kind: "post", hasBrandClue }, result: { messages: [], trace: trace(shape, costKrw) }, totalMs,
});

const results = [
  res("a", "same", 8000, 40, true),
  res("b", "similar_only", 12000, 60, true),
  res("c", "name_only", 9000, 50, false),
  res("d", null, 5000, 20, false),
];

test("지표 계산", () => {
  const grades: Record<string, Grade> = {
    a: { usable: true, sameLabelCorrect: true },
    b: { usable: true, sameLabelCorrect: null },
    c: { usable: false, sameLabelCorrect: false },
    d: { usable: false, sameLabelCorrect: null },
  };
  expect(summarize(results, grades)).toEqual({
    total: 4, graded: 4, usableRate: 0.5, sameLabelPrecision: 0.5, sameFoundRateWithClue: 0.5,
    medianMs: 8500, avgCostKrw: 42.5, passUsable: false, passPrecision: false,
  });
});

test("채점 전에는 비율이 null이고 통과는 false", () => {
  expect(summarize(results, {})).toEqual({
    total: 4, graded: 0, usableRate: null, sameLabelPrecision: null, sameFoundRateWithClue: null,
    medianMs: 8500, avgCostKrw: 42.5, passUsable: false, passPrecision: false,
  });
});

test("일부만 채점하면 채점한 것만으로 계산한다", () => {
  const s = summarize(results, { a: { usable: true, sameLabelCorrect: true } });
  expect(s).toMatchObject({ graded: 1, usableRate: 1, sameLabelPrecision: 1, sameFoundRateWithClue: 1, passUsable: true, passPrecision: true });
});

test("기준 경계: 0.8과 0.9는 통과", () => {
  const ten = Array.from({ length: 10 }, (_, i) => res(`s${i}`, "same", 1000, 10, false));
  const grades = Object.fromEntries(ten.map((r, i) => [r.sampleId, { usable: i < 8, sameLabelCorrect: i < 9 }]));
  expect(summarize(ten, grades)).toMatchObject({ usableRate: 0.8, sameLabelPrecision: 0.9, passUsable: true, passPrecision: true });
  grades.s7 = { usable: false, sameLabelCorrect: true };
  grades.s8 = { usable: false, sameLabelCorrect: false };
  expect(summarize(ten, grades)).toMatchObject({ usableRate: 0.7, sameLabelPrecision: 0.8, passUsable: false, passPrecision: false });
});

test("같은 상품 표기가 없는 결과의 sameLabelCorrect는 정밀도에 넣지 않는다", () => {
  const s = summarize([res("b", "similar_only", 1000, 10, false)], { b: { usable: true, sameLabelCorrect: false } });
  expect(s.sameLabelPrecision).toBeNull();
});

test("결과가 없으면 중앙값과 평균은 null", () => {
  expect(summarize([], {})).toMatchObject({ total: 0, medianMs: null, avgCostKrw: null });
});

test("홀수 개의 중앙값", () => {
  expect(summarize(results.slice(0, 3), {}).medianMs).toBe(9000);
});
