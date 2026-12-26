import { createHash } from "node:crypto";
import { cloudinarySignature, createCloudinaryPublisher } from "../../src/publish/cloudinary.js";

const account = { cloudName: "demo-cloud", apiKey: "key-123", apiSecret: "secret-abc" };

interface Sent {
  url: string;
  fields: Record<string, string>;
  fileBytes: number | null;
  fileType: string | null;
}
function fakeCloudinary(respond: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const form = init!.body as FormData;
    const fields: Record<string, string> = {};
    let fileBytes: number | null = null;
    let fileType: string | null = null;
    for (const [k, v] of form.entries()) {
      if (typeof v === "string") fields[k] = v;
      else {
        fileBytes = v.size;
        fileType = v.type;
      }
    }
    const record = { url: String(input), fields, fileBytes, fileType };
    sent.push(record);
    return respond(record);
  };
  return { sent, fetchFn };
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

test("서명: 매개변수를 이름순으로 &로 잇고 비밀 값을 붙여 SHA-1", () => {
  const expected = createHash("sha1").update("public_id=sample_image&timestamp=1315060510abcd").digest("hex");
  expect(cloudinarySignature({ timestamp: "1315060510", public_id: "sample_image" }, "abcd")).toBe(expected);
});

test("올리기: 사진, 키, 시각, 이름, 서명을 보내고 돌려받은 https 주소를 쓴다", async () => {
  const { sent, fetchFn } = fakeCloudinary((s) => ok({ secure_url: `https://res.cloudinary.com/demo-cloud/image/upload/v1/${s.fields.public_id}.jpg`, public_id: s.fields.public_id }));
  const publisher = createCloudinaryPublisher(account, fetchFn, () => 1_800_000_000_000);
  const url = await publisher.put(Buffer.from("jpeg-bytes"), "scene");
  expect(url).toMatch(/^https:\/\/res\.cloudinary\.com\/demo-cloud\/image\/upload\/v1\/find-everything\/scene-[0-9a-f-]+\.jpg$/);
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe("https://api.cloudinary.com/v1_1/demo-cloud/image/upload");
  expect(sent[0].fileBytes).toBe(10);
  expect(sent[0].fileType).toBe("image/jpeg");
  const { public_id, timestamp, api_key, signature } = sent[0].fields;
  expect(public_id).toMatch(/^find-everything\/scene-[0-9a-f-]+$/);
  expect(timestamp).toBe("1800000000");
  expect(api_key).toBe("key-123");
  expect(signature).toBe(cloudinarySignature({ public_id, timestamp }, "secret-abc"));
  // 비밀 값 자체는 보내지 않는다
  expect(JSON.stringify(sent[0].fields)).not.toContain("secret-abc");
});

test("올리기 실패: 서비스가 준 이유를 담아 오류를 낸다", async () => {
  const { fetchFn } = fakeCloudinary(() => new Response(JSON.stringify({ error: { message: "Invalid Signature" } }), { status: 401 }));
  await expect(createCloudinaryPublisher(account, fetchFn).put(Buffer.from("x"), "crop")).rejects.toThrow(/Cloudinary.*401.*Invalid Signature/);
  const odd = fakeCloudinary(() => ok({ nothing: true }));
  await expect(createCloudinaryPublisher(account, odd.fetchFn).put(Buffer.from("x"), "crop")).rejects.toThrow(/주소를 받지 못했습니다/);
});

test("지우기: 올릴 때의 이름으로 삭제를 요청한다. 모르는 주소는 건드리지 않는다", async () => {
  const { sent, fetchFn } = fakeCloudinary((s) => (s.url.endsWith("/upload") ? ok({ secure_url: `https://res.cloudinary.com/demo-cloud/image/upload/v1/${s.fields.public_id}.jpg` }) : ok({ result: "ok" })));
  const publisher = createCloudinaryPublisher(account, fetchFn, () => 1_800_000_000_000);
  const url = await publisher.put(Buffer.from("x"), "crop");
  await publisher.remove("https://res.cloudinary.com/demo-cloud/image/upload/v1/other.jpg");
  expect(sent).toHaveLength(1);
  await publisher.remove(url);
  expect(sent[1].url).toBe("https://api.cloudinary.com/v1_1/demo-cloud/image/destroy");
  expect(sent[1].fields.public_id).toBe(sent[0].fields.public_id);
  expect(sent[1].fields.signature).toBe(cloudinarySignature({ public_id: sent[1].fields.public_id, timestamp: "1800000000" }, "secret-abc"));
  // 한 번 지운 것은 다시 요청하지 않는다
  await publisher.remove(url);
  expect(sent).toHaveLength(2);
});

test("지우기 실패는 오류로 알린다 (호출한 쪽이 계속할지 정한다)", async () => {
  const { fetchFn } = fakeCloudinary((s) => (s.url.endsWith("/upload") ? ok({ secure_url: "https://res.cloudinary.com/demo-cloud/image/upload/v1/a.jpg" }) : new Response("{}", { status: 500 })));
  const publisher = createCloudinaryPublisher(account, fetchFn);
  const url = await publisher.put(Buffer.from("x"), "crop");
  await expect(publisher.remove(url)).rejects.toThrow(/Cloudinary.*500/);
});
