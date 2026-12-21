import { applyConverters, type LinkConverter } from "../../src/affiliate/converters.js";
import type { Card } from "../../src/types.js";
import { verifiedOf } from "../helpers/fixtures.js";

const card = (mall: string, link: string): Card => ({ label: "mid", candidate: verifiedOf({ mall, link }) });
const coupang: LinkConverter = {
  name: "coupang",
  disclosure: "coupang",
  matches: (c) => c.mall === "쿠팡",
  convert: async (url) => `https://link.coupang.com/a?to=${encodeURIComponent(url)}`,
};

test("맞는 변환기가 링크를 바꾸고 affiliate를 붙인다", async () => {
  const input = [card("쿠팡", "https://coupang/1"), card("무신사", "https://musinsa/2")];
  const out = await applyConverters(input, [coupang]);
  expect(out[0].candidate.link).toBe("https://link.coupang.com/a?to=https%3A%2F%2Fcoupang%2F1");
  expect(out[0].affiliate).toBe("coupang");
  expect(out[1]).toEqual(input[1]);
  expect(input[0].candidate.link).toBe("https://coupang/1"); // 원본은 바꾸지 않는다
});

test("변환기가 없으면 그대로", async () => {
  const cards = [card("쿠팡", "https://coupang/1")];
  expect(await applyConverters(cards, [])).toEqual(cards);
});

test("변환 실패 시 원래 링크, affiliate 없음", async () => {
  const broken: LinkConverter = { ...coupang, convert: async () => { throw new Error("api down"); } };
  const out = await applyConverters([card("쿠팡", "https://coupang/1")], [broken]);
  expect(out[0].candidate.link).toBe("https://coupang/1");
  expect(out[0].affiliate).toBeUndefined();
});

test("처음 맞는 변환기만 쓴다", async () => {
  const second: LinkConverter = { name: "other", disclosure: "general", matches: () => true, convert: async () => "https://other" };
  const out = await applyConverters([card("쿠팡", "https://coupang/1")], [coupang, second]);
  expect(out[0].affiliate).toBe("coupang");
});
