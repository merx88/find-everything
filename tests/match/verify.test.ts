import { verify } from "../../src/match/verify.js";
import { candidate, fakeLlm, item, jpeg } from "../helpers/fixtures.js";

const c1 = candidate({ key: "k1", title: "코트 1", imageUrl: "https://img/1.jpg", evidence: ["keyword"] });
const c2 = candidate({ key: "k2", title: "코트 2", brand: "A", imageUrl: "https://img/2.jpg", evidence: ["brand_clue"] });
const c3 = candidate({ key: "k3", title: "코트 3", imageUrl: "https://img/3.jpg", evidence: ["image_match", "keyword"] });
const result = (index: number, verdict: string, over: Record<string, unknown> = {}) => ({ index, verdict, sameColor: true, similarity: 80, ...over });

let crop: Buffer;
let photo: Buffer;
beforeAll(async () => {
  crop = await jpeg();
  photo = await jpeg(800, 800);
});
const okFetch = async () => photo;

test("근거 없는 same은 similar로 내린다", async () => {
  const { llm } = fakeLlm({ verify: { results: [result(1, "same"), result(2, "same"), result(3, "same")] } });
  const { verified } = await verify(item(), crop, [c1, c2, c3], llm, okFetch);
  expect(verified.map((v) => [v.key, v.verdict])).toEqual([
    ["k1", "similar"],
    ["k2", "same"],
    ["k3", "same"],
  ]);
});

test("판정, 색, 유사도를 후보에 붙인다", async () => {
  const { llm } = fakeLlm({ verify: { results: [result(1, "similar", { similarity: 65, sameColor: false }), result(2, "unrelated", { similarity: 5 })] } });
  const r = await verify(item(), crop, [c1, c2], llm, okFetch);
  expect(r.verified[0]).toEqual({ ...c1, verdict: "similar", sameColor: false, similarity: 65 });
  expect(r.verified[1].verdict).toBe("unrelated");
  expect(r.costKrw).toBe(10);
  expect(r.model).toBe("fake/verify");
});

test("사진을 못 받은 후보는 빼고 계속한다", async () => {
  const { llm, calls } = fakeLlm({ verify: { results: [result(1, "similar")] } });
  const fetchImage = async (url: string) => {
    if (url === c2.imageUrl) throw new Error("timeout");
    return photo;
  };
  const { verified, warnings } = await verify(item(), crop, [c1, c2], llm, fetchImage);
  expect(verified.map((v) => v.key)).toEqual(["k1"]);
  expect(warnings).toEqual([expect.stringMatching(/k2.*timeout/)]);
  expect(calls[0].content.filter((c) => c.type === "image")).toHaveLength(2); // crop + c1
});

test("깨진 사진을 받은 후보도 뺀다", async () => {
  const { llm } = fakeLlm({ verify: { results: [result(1, "similar")] } });
  const fetchImage = async (url: string) => (url === c1.imageUrl ? Buffer.from("not an image") : photo);
  const { verified, warnings } = await verify(item(), crop, [c1, c2], llm, fetchImage);
  expect(verified.map((v) => v.key)).toEqual(["k2"]);
  expect(warnings).toHaveLength(1);
});

test("모든 사진이 실패하면 llm을 부르지 않는다", async () => {
  const { llm, calls } = fakeLlm({ verify: { results: [] } });
  const r = await verify(item(), crop, [c1, c2], llm, async () => {
    throw new Error("down");
  });
  expect(calls).toHaveLength(0);
  expect(r.verified).toEqual([]);
  expect(r.costKrw).toBe(0);
  expect(r.model).toBeNull();
});

test("후보가 없으면 llm을 부르지 않는다", async () => {
  const { llm, calls } = fakeLlm({});
  expect((await verify(item(), crop, [], llm, okFetch)).verified).toEqual([]);
  expect(calls).toHaveLength(0);
});

test("결과에 없는 후보는 unrelated", async () => {
  const { llm } = fakeLlm({ verify: { results: [result(2, "similar")] } });
  const { verified } = await verify(item(), crop, [c1, c2], llm, okFetch);
  expect(verified.map((v) => [v.verdict, v.similarity])).toEqual([
    ["unrelated", 0],
    ["similar", 80],
  ]);
});

test("similarity를 0~100으로 맞춘다", async () => {
  const { llm } = fakeLlm({ verify: { results: [result(1, "similar", { similarity: 140 }), result(2, "similar", { similarity: -5 })] } });
  const { verified } = await verify(item(), crop, [c1, c2], llm, okFetch);
  expect(verified.map((v) => v.similarity)).toEqual([100, 0]);
});

test("llm에는 원본 품목, 후보 번호와 제목, 줄인 사진이 순서대로 들어간다", async () => {
  const { llm, calls } = fakeLlm({ verify: { results: [] } });
  await verify(item({ category: "코트", color: "베이지" }), crop, [c1, c2], llm, okFetch);
  const content = calls[0].content;
  expect(calls[0].step).toBe("verify");
  expect(content[1]).toEqual({ type: "image", jpeg: crop });
  const texts = content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text);
  expect(texts.join("\n")).toContain("후보 1: 코트 1 / 브랜드 없음");
  expect(texts.join("\n")).toContain("후보 2: 코트 2 / A");
  const images = content.filter((c) => c.type === "image") as { jpeg: Buffer }[];
  expect(images).toHaveLength(3);
  expect(images[1].jpeg.length).toBeLessThan(photo.length); // 512px로 줄였다
  expect(calls[0].system).toMatch(/누구인지/);
});

test("브랜드가 다른 후보의 same은 similar로 내린다", async () => {
  const other = candidate({ key: "o", title: "다른 브랜드 코트", brand: "브랜드B", evidence: ["brand_clue"] });
  const mine = candidate({ key: "m", title: "브랜드A 코트", brand: "브랜드 A", evidence: ["brand_clue"] });
  const unknown = candidate({ key: "u", title: "코트", brand: null, evidence: ["brand_clue"] });
  const { llm } = fakeLlm({ verify: { results: [result(1, "same"), result(2, "same"), result(3, "same")] } });
  const { verified } = await verify(item({ brand: "브랜드A" }), crop, [other, mine, unknown], llm, okFetch);
  expect(verified.map((v) => [v.key, v.verdict])).toEqual([["o", "similar"], ["m", "same"], ["u", "same"]]);
});

test("원하는 색이 있으면 llm에 알린다", async () => {
  const { llm, calls } = fakeLlm({ verify: { results: [] } });
  await verify(item({ color: "베이지" }), crop, [c1], llm, okFetch, { wantedColor: "검정" });
  const text = calls[0].content.filter((c) => c.type === "text").map((c) => (c as { text: string }).text).join("\n");
  expect(text).toContain("원하는 색: 검정");
});

test("signal을 llm에 넘긴다", async () => {
  const { llm, calls } = fakeLlm({ verify: { results: [] } });
  const controller = new AbortController();
  await verify(item(), crop, [c1], llm, okFetch, { signal: controller.signal });
  expect(calls[0].signal).toBe(controller.signal);
});
