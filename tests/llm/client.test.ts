import { z } from "zod";
import { loadConfig } from "../../src/config.js";
import { createLlm, extractJson, LlmApiError, LlmOutputError, resolveModel } from "../../src/llm/client.js";

const ok = (content: string, extra: Record<string, unknown> = {}) =>
  new Response(
    JSON.stringify({
      model: "vendor/model-a",
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.01 },
      ...extra,
    }),
  );
const cfg = (extra: Record<string, string> = {}) =>
  loadConfig({ FE_MODEL: "vendor/model-a", OPENROUTER_API_KEY: "k", ...extra });
const schema = z.object({ n: z.number() });
const call = { step: "recognize" as const, system: "s", content: [{ type: "text" as const, text: "t" }], schema, schemaName: "test" };
const bodyOf = (f: ReturnType<typeof vi.fn>, i = 0) => JSON.parse(f.mock.calls[i][1].body);

test("모델 결정 순서", () => {
  const c = loadConfig({ FE_MODEL: "a", FE_MODEL_VERIFY: "b" });
  expect(resolveModel(c, "recognize")).toBe("a");
  expect(resolveModel(c, "verify")).toBe("b");
  expect(resolveModel(c, "verify", { model: "c" })).toBe("c");
  expect(resolveModel(c, "verify", { model: "c", verify: "d" })).toBe("d");
  expect(() => resolveModel(loadConfig({}), "recognize")).toThrow(/FE_MODEL/);
});

test("구조화 출력, 비용, 모델을 돌려준다", async () => {
  const f = vi.fn().mockResolvedValue(ok('{"n":1}'));
  const llm = createLlm(cfg(), undefined, f);
  const r = await llm.call({
    ...call,
    content: [
      { type: "text", text: "t" },
      { type: "image", jpeg: Buffer.from("x") },
    ],
  });
  expect(r.data).toEqual({ n: 1 });
  expect(r.costKrw).toBeCloseTo(14);
  expect(r.model).toBe("vendor/model-a");
  const [url, init] = f.mock.calls[0];
  const body = bodyOf(f);
  expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(init.method).toBe("POST");
  expect(init.headers.Authorization).toBe("Bearer k");
  expect(body.model).toBe("vendor/model-a");
  expect(body.max_tokens).toBe(8000);
  expect(body.response_format.type).toBe("json_schema");
  expect(body.response_format.json_schema).toMatchObject({ name: "test", strict: true });
  expect(body.response_format.json_schema.schema).toMatchObject({
    type: "object",
    properties: { n: { type: "number" } },
    required: ["n"],
    additionalProperties: false,
  });
  expect(body.messages[0].role).toBe("system");
  expect(body.messages[0].content.startsWith("s\n\n")).toBe(true);
  expect(body.messages[0].content).toContain('"properties"');
  expect(body.messages[1].content[0]).toEqual({ type: "text", text: "t" });
  expect(body.messages[1].content[1]).toEqual({
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64," + Buffer.from("x").toString("base64") },
  });
  expect(body.usage).toEqual({ include: true });
  expect(body.reasoning).toBeUndefined();
});

test("단계별 모델과 요청별 모델을 쓴다", async () => {
  const f = vi.fn().mockImplementation(async () => ok('{"n":1}'));
  await createLlm(cfg({ FE_MODEL_VERIFY: "vendor/v" }), undefined, f).call({ ...call, step: "verify" });
  expect(bodyOf(f, 0).model).toBe("vendor/v");
  await createLlm(cfg({ FE_MODEL_VERIFY: "vendor/v" }), { model: "vendor/override" }, f).call({ ...call, step: "verify" });
  expect(bodyOf(f, 1).model).toBe("vendor/override");
});

test("FE_EFFORT가 있으면 reasoning을 보낸다", async () => {
  const f = vi.fn().mockResolvedValue(ok('{"n":1}'));
  await createLlm(cfg({ FE_EFFORT: "low" }), undefined, f).call(call);
  expect(bodyOf(f).reasoning).toEqual({ effort: "low" });
});

test("코드 울타리로 감싼 JSON도 읽는다", async () => {
  const f = vi.fn().mockResolvedValue(ok('```json\n{"n":2}\n```'));
  expect((await createLlm(cfg(), undefined, f).call(call)).data).toEqual({ n: 2 });
});

test("extractJson", () => {
  expect(extractJson('앞말 {"a":{"b":1}} 뒷말')).toEqual({ a: { b: 1 } });
  expect(() => extractJson("JSON 없음")).toThrow(LlmOutputError);
  expect(() => extractJson("{깨진")).toThrow(LlmOutputError);
});

test("스키마에 안 맞으면 LlmOutputError", async () => {
  const f = vi.fn().mockResolvedValue(ok('{"n":"x"}'));
  await expect(createLlm(cfg(), undefined, f).call(call)).rejects.toThrow(LlmOutputError);
});

test("JSON이 아니면 LlmOutputError", async () => {
  const f = vi.fn().mockResolvedValue(ok("죄송합니다"));
  await expect(createLlm(cfg(), undefined, f).call(call)).rejects.toThrow(LlmOutputError);
});

test("내용이 비어 있으면 LlmOutputError", async () => {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [] })));
  await expect(createLlm(cfg(), undefined, f).call(call)).rejects.toThrow(LlmOutputError);
});

test("400이면 response_format 없이 한 번 다시 보낸다", async () => {
  const f = vi
    .fn()
    .mockResolvedValueOnce(new Response("{}", { status: 400 }))
    .mockResolvedValueOnce(ok('{"n":3}'));
  const r = await createLlm(cfg(), undefined, f).call(call);
  expect(r.data).toEqual({ n: 3 });
  expect(f).toHaveBeenCalledTimes(2);
  expect(bodyOf(f, 0).response_format).toBeDefined();
  expect(bodyOf(f, 1).response_format).toBeUndefined();
});

test("다시 보내도 실패하면 LlmApiError", async () => {
  const f = vi.fn().mockImplementation(async () => new Response("no", { status: 400 }));
  await expect(createLlm(cfg(), undefined, f).call(call)).rejects.toThrow(LlmApiError);
  expect(f).toHaveBeenCalledTimes(2);
});

test("500은 다시 보내지 않고 LlmApiError", async () => {
  const f = vi.fn().mockImplementation(async () => new Response("boom", { status: 500 }));
  const err = await createLlm(cfg(), undefined, f)
    .call(call)
    .catch((e) => e);
  expect(err).toBeInstanceOf(LlmApiError);
  expect(err.status).toBe(500);
  expect(f).toHaveBeenCalledTimes(1);
});

test("usage.cost가 없으면 비용 0이고 모델은 요청한 모델", async () => {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: '{"n":1}' } }] })));
  const r = await createLlm(cfg(), undefined, f).call(call);
  expect(r.costKrw).toBe(0);
  expect(r.model).toBe("vendor/model-a");
});

test("키가 없으면 오류", async () => {
  const f = vi.fn();
  await expect(createLlm(loadConfig({ FE_MODEL: "a" }), undefined, f).call(call)).rejects.toThrow(/OPENROUTER_API_KEY/);
  expect(f).not.toHaveBeenCalled();
});

test("FE_MAX_TOKENS와 요청별 maxTokens", async () => {
  const f = vi.fn().mockImplementation(async () => ok('{"n":1}'));
  await createLlm(cfg({ FE_MAX_TOKENS: "12000" }), undefined, f).call(call);
  expect(bodyOf(f, 0).max_tokens).toBe(12000);
  await createLlm(cfg(), undefined, f).call({ ...call, maxTokens: 1000 });
  expect(bodyOf(f, 1).max_tokens).toBe(1000);
});

test("signal을 fetch에 넘긴다", async () => {
  const f = vi.fn().mockResolvedValue(ok('{"n":1}'));
  const controller = new AbortController();
  await createLlm(cfg(), undefined, f).call({ ...call, signal: controller.signal });
  expect(f.mock.calls[0][1].signal).toBe(controller.signal);
});

test("200 응답에 error가 담겨 오면 그 메시지로 LlmApiError", async () => {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 402, message: "Insufficient credits" } })));
  const err = await createLlm(cfg(), undefined, f).call(call).catch((e) => e);
  expect(err).toBeInstanceOf(LlmApiError);
  expect(err.status).toBe(402);
  expect(err.message).toContain("Insufficient credits");
});

test("출력이 잘렸으면 FE_MAX_TOKENS를 알려 주는 LlmOutputError", async () => {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: '{"n":' } }] })));
  const err = await createLlm(cfg(), undefined, f).call(call).catch((e) => e);
  expect(err).toBeInstanceOf(LlmOutputError);
  expect(err.message).toMatch(/잘렸/);
  expect(err.message).toContain("FE_MAX_TOKENS");
});

test("추론에 토큰을 다 써 내용이 비어도 잘림으로 알려 준다", async () => {
  const f = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "" } }] })));
  await expect(createLlm(cfg(), undefined, f).call(call)).rejects.toThrow(/FE_MAX_TOKENS/);
});
