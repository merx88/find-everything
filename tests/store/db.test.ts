import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, type ConversationState, type RequestRecord, type Store } from "../../src/store/db.js";
import type { Trace } from "../../src/types.js";
import { item } from "../helpers/fixtures.js";

const T = Date.parse("2026-12-21T12:00:00+09:00");
const HOUR = 3600_000;
const DAY = 24 * HOUR;

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fe-store-"));
  store = openStore(dir);
});
afterEach(() => store.close());

const state = (over: Partial<ConversationState> = {}): ConversationState => ({
  requestId: "r1",
  recognition: { items: [item()], targetId: "item1", constraints: { maxPrice: 50000 } },
  targetId: "item1",
  constraints: { maxPrice: 50000 },
  framePaths: [],
  lastCardPrices: [39900, 89000],
  updatedAt: T,
  ...over,
});
const trace = (over: Partial<Trace> = {}): Trace => ({
  requestId: "r1",
  steps: [{ name: "recognize", ms: 1200 }],
  warnings: [],
  recognition: null,
  cropPath: null, publicFetches: [], sourceClues: [], candidateCount: 3,
  judged: [],
  answer: null,
  costKrw: 42,
  error: null,
  models: { recognize: "vendor/model-a" },
  ...over,
});
const record = (id: string, createdAt: number, kind = "reel", userId = "u1"): RequestRecord => ({
  id,
  userId,
  createdAt,
  kind,
  text: "이 코트 찾아줘",
  targetCategory: "코트",
  targetScope: "in",
  sameFound: true,
  trace: trace({ requestId: id }),
});

test("대화 기억은 24시간 뒤 만료", () => {
  store.putConversation("u1", state({ updatedAt: T }));
  expect(store.getConversation("u1", T + 23 * HOUR)).toEqual(state({ updatedAt: T }));
  expect(store.getConversation("u1", T + 24 * HOUR + 1)).toBeNull();
});

test("없는 사용자는 null", () => {
  expect(store.getConversation("nobody", T)).toBeNull();
});

test("새 기억이 이전 기억을 덮어쓴다", () => {
  store.putConversation("u1", state({ requestId: "r1" }));
  store.putConversation("u1", state({ requestId: "r2", targetId: "item2" }));
  expect(store.getConversation("u1", T)).toMatchObject({ requestId: "r2", targetId: "item2" });
});

test("사용자별로 따로 기억한다", () => {
  store.putConversation("u1", state({ requestId: "r1" }));
  store.putConversation("u2", state({ requestId: "r2" }));
  expect(store.getConversation("u1", T)!.requestId).toBe("r1");
});

test("장면 저장과 불러오기", async () => {
  const a = Buffer.from("frame-a");
  const b = Buffer.from("frame-b");
  const paths = await store.saveFrames("r1", [a, b]);
  expect(paths).toEqual([join(dir, "media", "r1", "frame-0.jpg"), join(dir, "media", "r1", "frame-1.jpg")]);
  expect(await store.loadFrames(paths)).toEqual([a, b]);
});

test("countToday는 한국 날짜 기준이고 help, limit, unsupported는 세지 않는다", () => {
  store.addRecord(record("a", Date.parse("2026-12-21T23:50:00+09:00")));
  store.addRecord(record("b", Date.parse("2026-12-22T00:10:00+09:00")));
  store.addRecord(record("c", Date.parse("2026-12-22T00:20:00+09:00"), "help"));
  store.addRecord(record("d", Date.parse("2026-12-22T00:21:00+09:00"), "limit"));
  store.addRecord(record("e", Date.parse("2026-12-22T00:22:00+09:00"), "unsupported"));
  store.addRecord(record("f", Date.parse("2026-12-22T00:23:00+09:00"), "reel", "u2"));
  expect(store.countToday("u1", Date.parse("2026-12-22T00:30:00+09:00"))).toBe(1);
  expect(store.countToday("u1", Date.parse("2026-12-21T23:59:00+09:00"))).toBe(1);
  expect(store.countToday("u1", Date.parse("2026-12-23T09:00:00+09:00"))).toBe(0);
});

test("기록은 최신순으로 나오고 내용이 보존된다", () => {
  store.addRecord(record("a", T));
  store.addRecord(record("b", T + 1000));
  store.addRecord(record("c", T + 2000));
  const list = store.listRecords(2);
  expect(list.map((r) => r.id)).toEqual(["c", "b"]);
  expect(list[0]).toEqual(record("c", T + 2000));
});

test("다시 열어도 기억과 기록이 남아 있다", () => {
  store.putConversation("u1", state());
  store.addRecord(record("a", T));
  store.close();
  store = openStore(dir);
  expect(store.getConversation("u1", T)).toEqual(state());
  expect(store.listRecords(10)).toHaveLength(1);
});

test("purgeMedia는 30일 지난 폴더만 지운다", async () => {
  const now = T;
  const old = join(dir, "media", "old");
  const recent = join(dir, "media", "recent");
  mkdirSync(old, { recursive: true });
  mkdirSync(recent, { recursive: true });
  writeFileSync(join(old, "frame-0.jpg"), "x");
  utimesSync(old, new Date(now - 31 * DAY), new Date(now - 31 * DAY));
  utimesSync(recent, new Date(now - 29 * DAY), new Date(now - 29 * DAY));
  expect(await store.purgeMedia(now)).toBe(1);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(recent)).toBe(true);
});

test("purgeMedia는 uploads와 public-crops의 오래된 파일도 지운다", async () => {
  const now = T;
  for (const sub of ["uploads", "public-crops"]) {
    mkdirSync(join(dir, sub), { recursive: true });
    writeFileSync(join(dir, sub, "old.bin"), "x");
    writeFileSync(join(dir, sub, "new.bin"), "x");
    utimesSync(join(dir, sub, "old.bin"), new Date(now - 40 * DAY), new Date(now - 40 * DAY));
    utimesSync(join(dir, sub, "new.bin"), new Date(now - DAY), new Date(now - DAY));
  }
  expect(await store.purgeMedia(now)).toBe(2);
  expect(existsSync(join(dir, "uploads", "old.bin"))).toBe(false);
  expect(existsSync(join(dir, "uploads", "new.bin"))).toBe(true);
  expect(existsSync(join(dir, "public-crops", "new.bin"))).toBe(true);
});

test("purgeMedia는 폴더가 없어도 0을 돌려준다", async () => {
  expect(await store.purgeMedia(T)).toBe(0);
});

test("같은 시각의 기록은 나중에 넣은 것이 먼저 나온다", () => {
  store.addRecord(record("a", T));
  store.addRecord(record("b", T));
  expect(store.listRecords(2).map((r) => r.id)).toEqual(["b", "a"]);
});
