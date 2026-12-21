import { execFile } from "node:child_process";
import { normalizeImage, UnreadableMediaError } from "./image.js";

/** ffmpeg 자체를 실행할 수 없다 (설치되지 않았거나 경로가 틀림). 콘텐츠 문제가 아니다 */
export class FfmpegUnavailableError extends Error {}

interface Ran {
  stdout: Buffer;
  stderr: string;
  failed: boolean;
}

function run(bin: string, args: string[]): Promise<Ran> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 20_000 }, (error, stdout, stderr) => {
      // 실행 파일 자체를 못 띄운 경우는 설정 오류다. ffmpeg의 0이 아닌 종료 코드는 호출한 쪽이 판단한다.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT" || code === "EACCES") {
        return reject(new FfmpegUnavailableError(`ffmpeg를 실행할 수 없습니다 (FFMPEG_PATH=${bin}). ffmpeg를 설치하거나 FFMPEG_PATH를 고쳐 주세요.`));
      }
      if (error && typeof code === "string") return reject(error);
      resolve({ stdout, stderr: stderr.toString("utf8"), failed: Boolean(error) });
    });
  });
}

async function durationSeconds(videoPath: string, ffmpegPath: string): Promise<number> {
  // 출력 파일 없이 부르면 ffmpeg는 입력 정보를 stderr에 쓰고 끝난다
  const { stderr } = await run(ffmpegPath, ["-hide_banner", "-i", videoPath]);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!m) throw new UnreadableMediaError("영상 길이를 알 수 없습니다");
  const seconds = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  if (!(seconds > 0)) throw new UnreadableMediaError("영상 길이가 0입니다");
  return seconds;
}

/** 영상에서 고르게 떨어진 시점의 장면을 count장 뽑아 JPEG로 돌려준다 */
export async function extractFrames(videoPath: string, count: number, ffmpegPath: string): Promise<Buffer[]> {
  try {
    const duration = await durationSeconds(videoPath, ffmpegPath);
    const frames = await Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const at = ((i + 0.5) / count) * duration;
        const { stdout, failed } = await run(ffmpegPath, [
          "-v", "error", "-ss", at.toFixed(3), "-i", videoPath,
          "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "-",
        ]);
        if (failed || stdout.length === 0) throw new UnreadableMediaError("장면을 뽑지 못했습니다");
        return normalizeImage(stdout);
      }),
    );
    return frames;
  } catch (e) {
    if (e instanceof UnreadableMediaError || e instanceof FfmpegUnavailableError) throw e;
    throw new UnreadableMediaError(`영상을 읽을 수 없습니다: ${(e as Error).message}`);
  }
}
