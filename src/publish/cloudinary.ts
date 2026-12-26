import { createHash, randomUUID } from "node:crypto";
import type { Publisher } from "../engine.js";

export interface CloudinaryAccount {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

const FOLDER = "find-everything";
const TIMEOUT_MS = 15_000;

/** Cloudinary 서명: file, api_key를 뺀 매개변수를 이름순으로 "이름=값"을 &로 잇고, 끝에 비밀 값을 붙여 SHA-1 */
export function cloudinarySignature(params: Record<string, string>, apiSecret: string): string {
  const toSign = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
  return createHash("sha1").update(toSign + apiSecret).digest("hex");
}

/**
 * 렌즈에 보낼 사진을 Cloudinary에 잠깐 올렸다가 지운다.
 * 검색 서비스가 임시 터널 주소(trycloudflare.com)의 사진은 가져가지 않아서, 가져가는 것이 확인된 저장소에 올린다.
 */
export function createCloudinaryPublisher(account: CloudinaryAccount, fetchFn: typeof fetch = fetch, now: () => number = Date.now): Publisher {
  const base = `https://api.cloudinary.com/v1_1/${encodeURIComponent(account.cloudName)}/image`;
  const idByUrl = new Map<string, string>();

  const post = async (action: "upload" | "destroy", params: Record<string, string>, file?: Buffer): Promise<Record<string, unknown>> => {
    const form = new FormData();
    if (file) form.set("file", new Blob([new Uint8Array(file)], { type: "image/jpeg" }), "photo.jpg");
    for (const [k, v] of Object.entries(params)) form.set(k, v);
    form.set("api_key", account.apiKey);
    form.set("signature", cloudinarySignature(params, account.apiSecret));
    const res = await fetchFn(`${base}/${action}`, { method: "POST", body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const reason = (json.error as { message?: string } | undefined)?.message ?? "";
      throw new Error(`Cloudinary ${action} 실패 (${res.status})${reason ? `: ${reason}` : ""}`);
    }
    return json;
  };
  const timestamp = () => String(Math.floor(now() / 1000));

  return {
    async put(jpeg, kind) {
      const publicId = `${FOLDER}/${kind}-${randomUUID()}`;
      const json = await post("upload", { public_id: publicId, timestamp: timestamp() }, jpeg);
      const url = typeof json.secure_url === "string" ? json.secure_url : null;
      if (!url) throw new Error("Cloudinary upload: 사진 주소를 받지 못했습니다");
      idByUrl.set(url, publicId);
      return url;
    },
    async remove(url) {
      const publicId = idByUrl.get(url);
      if (!publicId) return;
      idByUrl.delete(url);
      await post("destroy", { public_id: publicId, timestamp: timestamp() });
    },
  };
}
