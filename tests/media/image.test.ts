import sharp from "sharp";
import { clampBox, cropBox, normalizeImage, thumbnail, UnreadableMediaError } from "../../src/media/image.js";

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#888888" } })
    .png()
    .toBuffer();

test("normalizeImage는 긴 변을 1568로 줄이고 JPEG로 만든다", async () => {
  const meta = await sharp(await normalizeImage(await solid(4000, 2000))).metadata();
  expect(meta.format).toBe("jpeg");
  expect(meta.width).toBe(1568);
  expect(meta.height).toBe(784);
});

test("normalizeImage는 작은 이미지를 키우지 않는다", async () => {
  const meta = await sharp(await normalizeImage(await solid(300, 200))).metadata();
  expect([meta.width, meta.height]).toEqual([300, 200]);
});

test("깨진 입력은 UnreadableMediaError", async () => {
  await expect(normalizeImage(Buffer.from("not an image"))).rejects.toThrow(UnreadableMediaError);
  await expect(thumbnail(Buffer.from("not an image"))).rejects.toThrow(UnreadableMediaError);
  await expect(normalizeImage(Buffer.alloc(0))).rejects.toThrow(UnreadableMediaError);
});

test("clampBox", () => {
  const c = clampBox({ x: -0.2, y: 0.5, w: 0.6, h: 0.9 });
  expect(c.x).toBe(0);
  expect(c.y).toBe(0.5);
  expect(c.w).toBeCloseTo(0.4);
  expect(c.h).toBeCloseTo(0.5);
  expect(clampBox({ x: 0.5, y: 0.5, w: 0, h: 0.3 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  expect(clampBox({ x: 2, y: 2, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  expect(clampBox({ x: NaN, y: 0, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
});

test("cropBox는 이미지 변 길이의 5%만큼 넓혀 자른다", async () => {
  const jpeg = await normalizeImage(await solid(1000, 1000));
  const meta = await sharp(await cropBox(jpeg, { x: 0.2, y: 0.2, w: 0.4, h: 0.4 })).metadata();
  expect([meta.width, meta.height]).toEqual([500, 500]);
});

test("cropBox는 이미지 밖으로 나가지 않는다", async () => {
  const jpeg = await normalizeImage(await solid(1000, 800));
  const meta = await sharp(await cropBox(jpeg, { x: 0, y: 0, w: 0.5, h: 1 })).metadata();
  expect([meta.width, meta.height]).toEqual([550, 800]);
});

test("thumbnail은 긴 변 512 이하", async () => {
  const meta = await sharp(await thumbnail(await solid(2000, 1000))).metadata();
  expect(meta.format).toBe("jpeg");
  expect([meta.width, meta.height]).toEqual([512, 256]);
});
