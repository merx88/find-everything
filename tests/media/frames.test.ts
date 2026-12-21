import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { extractFrames } from "../../src/media/frames.js";
import { UnreadableMediaError } from "../../src/media/image.js";

const dir = mkdtempSync(join(tmpdir(), "fe-frames-"));
const video = join(dir, "test.mp4");

beforeAll(() => {
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=320x240:rate=10", "-pix_fmt", "yuv420p", video]);
});

test("요청한 수만큼 JPEG 장면을 뽑는다", async () => {
  const frames = await extractFrames(video, 4, "ffmpeg");
  expect(frames).toHaveLength(4);
  const meta = await sharp(frames[0]).metadata();
  expect(meta.format).toBe("jpeg");
  expect([meta.width, meta.height]).toEqual([320, 240]);
  // 서로 다른 시점이므로 장면이 서로 다르다
  expect(frames[0].equals(frames[3])).toBe(false);
});

test("영상이 아닌 파일은 UnreadableMediaError", async () => {
  const bogus = join(dir, "bogus.mp4");
  writeFileSync(bogus, "this is not a video");
  await expect(extractFrames(bogus, 4, "ffmpeg")).rejects.toThrow(UnreadableMediaError);
});

test("없는 파일은 UnreadableMediaError", async () => {
  await expect(extractFrames(join(dir, "missing.mp4"), 4, "ffmpeg")).rejects.toThrow(UnreadableMediaError);
});

test("ffmpeg를 실행할 수 없으면 콘텐츠 문제가 아니라 설정 오류로 알린다", async () => {
  const err = await extractFrames(video, 4, "/nonexistent/ffmpeg").catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err).not.toBeInstanceOf(UnreadableMediaError);
  expect(err.message).toMatch(/ffmpeg/);
  expect(err.message).toContain("FFMPEG_PATH");
});
