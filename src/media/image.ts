import sharp from "sharp";
import type { Box } from "../types.js";

/** 읽을 수 없는 이미지나 영상 */
export class UnreadableMediaError extends Error {}

const FULL: Box = { x: 0, y: 0, w: 1, h: 1 };

async function toJpeg(data: Buffer, maxSide: number): Promise<Buffer> {
  try {
    return await sharp(data)
      .rotate() // EXIF 회전 반영
      .resize({ width: maxSide, height: maxSide, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch (e) {
    throw new UnreadableMediaError(`이미지를 읽을 수 없습니다: ${(e as Error).message}`);
  }
}

/** JPEG, 긴 변 1568px 이하 */
export function normalizeImage(data: Buffer): Promise<Buffer> {
  return toJpeg(data, 1568);
}

/** JPEG, 긴 변 512px 이하 */
export function thumbnail(data: Buffer): Promise<Buffer> {
  return toJpeg(data, 512);
}

/** 장면과 겹치는 넓이가 있는 올바른 영역인가 */
export function isValidBox(box: Box): boolean {
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return false;
  const width = Math.min(1, box.x + box.w) - Math.max(0, box.x);
  const height = Math.min(1, box.y + box.h) - Math.max(0, box.y);
  return width > 0 && height > 0;
}

/** 좌표를 0~1로 맞춘다. 넓이가 0이거나 숫자가 아니면 장면 전체 */
export function clampBox(box: Box): Box {
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return { ...FULL };
  const x1 = Math.min(1, Math.max(0, box.x));
  const y1 = Math.min(1, Math.max(0, box.y));
  const x2 = Math.min(1, Math.max(0, box.x + box.w));
  const y2 = Math.min(1, Math.max(0, box.y + box.h));
  if (x2 - x1 <= 0 || y2 - y1 <= 0) return { ...FULL };
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

const PAD = 0.05;

/** 영역을 사방으로 이미지 변 길이의 5%만큼 넓혀(이미지 밖은 잘라 냄) 자른다 */
export async function cropBox(jpeg: Buffer, box: Box): Promise<Buffer> {
  const b = clampBox(box);
  try {
    const { width, height } = await sharp(jpeg).metadata();
    if (!width || !height) throw new Error("크기를 알 수 없음");
    const left = Math.round(Math.max(0, b.x - PAD) * width);
    const top = Math.round(Math.max(0, b.y - PAD) * height);
    const right = Math.round(Math.min(1, b.x + b.w + PAD) * width);
    const bottom = Math.round(Math.min(1, b.y + b.h + PAD) * height);
    return await sharp(jpeg)
      .extract({ left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch (e) {
    throw new UnreadableMediaError(`이미지를 자를 수 없습니다: ${(e as Error).message}`);
  }
}
