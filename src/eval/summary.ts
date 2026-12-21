import { z } from "zod";
import type { EngineResult } from "../types.js";

/** eval/samples/<sampleId>/meta.json */
export const SampleMetaSchema = z.object({
  kind: z.enum(["reel", "post", "screenshot"]),
  caption: z.string().optional(),
  text: z.string().optional(),
  /** 정답 메모: 무슨 옷인지, 알면 실제 상품 */
  note: z.string().optional(),
  /** 캡션이나 로고에 브랜드 단서가 있는 샘플인가 */
  hasBrandClue: z.boolean(),
});
export type SampleMeta = z.infer<typeof SampleMetaSchema>;

export interface RunResult {
  sampleId: string;
  meta: SampleMeta;
  result: EngineResult;
  totalMs: number;
  /** 샘플 원본이 이미지인지 영상인지 (채점 화면 표시용) */
  mediaKind?: "image" | "video";
}

export const GradeSchema = z.object({
  /** 사람이 보기에 비슷함 이상인 상품이 하나라도 있는가 */
  usable: z.boolean(),
  /** "같은 상품" 표기가 맞는가. 표기가 없으면 null */
  sameLabelCorrect: z.boolean().nullable(),
});
export type Grade = z.infer<typeof GradeSchema>;

export interface Summary {
  total: number;
  graded: number;
  usableRate: number | null;
  sameLabelPrecision: number | null;
  sameFoundRateWithClue: number | null;
  medianMs: number | null;
  avgCostKrw: number | null;
  passUsable: boolean;
  passPrecision: boolean;
}

/** 기획서 14장의 1단계 품질 기준 */
export const USABLE_THRESHOLD = 0.8;
export const PRECISION_THRESHOLD = 0.9;

export function labeledSame(r: RunResult): boolean {
  const o = r.result.trace.outcome;
  return o?.kind === "found" && (o.header === "same" || o.header === "same_other_color");
}

const rate = (hits: number, total: number): number | null => (total > 0 ? hits / total : null);

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarize(results: RunResult[], grades: Record<string, Grade>): Summary {
  const graded = results.flatMap((r) => (grades[r.sampleId] ? [{ r, g: grades[r.sampleId] }] : []));
  const sameLabeled = graded.filter(({ r, g }) => labeledSame(r) && g.sameLabelCorrect !== null);
  const withClue = graded.filter(({ r }) => r.meta.hasBrandClue);

  const usableRate = rate(graded.filter(({ g }) => g.usable).length, graded.length);
  const sameLabelPrecision = rate(sameLabeled.filter(({ g }) => g.sameLabelCorrect).length, sameLabeled.length);
  return {
    total: results.length,
    graded: graded.length,
    usableRate,
    sameLabelPrecision,
    sameFoundRateWithClue: rate(withClue.filter(({ r, g }) => labeledSame(r) && g.sameLabelCorrect === true).length, withClue.length),
    medianMs: median(results.map((r) => r.totalMs)),
    avgCostKrw: results.length > 0 ? results.reduce((sum, r) => sum + r.result.trace.costKrw, 0) / results.length : null,
    passUsable: usableRate !== null && usableRate >= USABLE_THRESHOLD,
    passPrecision: sameLabelPrecision !== null && sameLabelPrecision >= PRECISION_THRESHOLD,
  };
}
