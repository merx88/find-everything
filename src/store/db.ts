import { mkdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Constraints, LensHit, Recognition, Trace } from "../types.js";

export interface ConversationState {
  requestId: string;
  recognition: Recognition;
  targetId: string;
  constraints: Constraints;
  /** dataDir/media/<requestId>/frame-<n>.jpg */
  framePaths: string[];
  lastCardPrices: number[];
  /** 사진 전체로 찾아 둔 렌즈 결과. 다른 옷 버튼이나 후속 요청에서 다시 검색하지 않고 쓴다 */
  sceneHits?: LensHit[];
  /** ms */
  updatedAt: number;
}

export interface RequestRecord {
  id: string;
  userId: string;
  createdAt: number;
  kind: string;
  text: string | null;
  targetCategory: string | null;
  targetScope: string | null;
  sameFound: boolean;
  trace: Trace;
}

export interface Store {
  saveFrames(requestId: string, frames: Buffer[]): Promise<string[]>;
  loadFrames(paths: string[]): Promise<Buffer[]>;
  /** 잘라 낸 사진을 저장하고 /media/ 아래의 상대 경로를 돌려준다 */
  saveCrop(requestId: string, jpeg: Buffer): Promise<string>;
  /** 24시간이 지난 기억은 null */
  getConversation(userId: string, now: number): ConversationState | null;
  putConversation(userId: string, state: ConversationState): void;
  /** 한국 시간 날짜 기준으로 오늘 비용이 든 요청 수 */
  countToday(userId: string, now: number): number;
  addRecord(record: RequestRecord): void;
  /** 최신순 */
  listRecords(limit: number): RequestRecord[];
  /** 오래된 미디어를 지우고 지운 항목 수를 돌려준다 (기본 30일) */
  purgeMedia(now: number, olderThanDays?: number): Promise<number>;
  close(): void;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const CONVERSATION_TTL = 24 * HOUR;
const KST_OFFSET = 9 * HOUR;
/** 비용이 들지 않아 하루 한도에 세지 않는 요청 종류 */
const FREE_KINDS = ["help", "limit", "unsupported"];
const MEDIA_DIRS = ["media", "uploads", "public-crops"];

interface RequestRow {
  id: string;
  user_id: string;
  created_at: number;
  kind: string;
  text: string | null;
  target_category: string | null;
  target_scope: string | null;
  same_found: number;
  trace: string;
}

export function openStore(dataDir: string): Store {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "fe.db"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      user_id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      kind TEXT NOT NULL,
      text TEXT,
      target_category TEXT,
      target_scope TEXT,
      same_found INTEGER NOT NULL,
      trace TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS requests_user_time ON requests (user_id, created_at);
  `);

  return {
    async saveFrames(requestId, frames) {
      const dir = join(dataDir, "media", requestId);
      await mkdir(dir, { recursive: true });
      return Promise.all(
        frames.map(async (frame, i) => {
          const path = join(dir, `frame-${i}.jpg`);
          await writeFile(path, frame);
          return path;
        }),
      );
    },

    async saveCrop(requestId, jpeg) {
      const dir = join(dataDir, "media", requestId);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "crop.jpg"), jpeg);
      return `${requestId}/crop.jpg`;
    },

    loadFrames(paths) {
      return Promise.all(paths.map((p) => readFile(p)));
    },

    getConversation(userId, now) {
      const row = db.prepare("SELECT state, updated_at FROM conversations WHERE user_id = ?").get(userId) as
        | { state: string; updated_at: number }
        | undefined;
      if (!row || now - row.updated_at > CONVERSATION_TTL) return null;
      return JSON.parse(row.state) as ConversationState;
    },

    putConversation(userId, state) {
      db.prepare(
        "INSERT INTO conversations (user_id, state, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(user_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
      ).run(userId, JSON.stringify(state), state.updatedAt);
    },

    countToday(userId, now) {
      const dayStart = Math.floor((now + KST_OFFSET) / DAY) * DAY - KST_OFFSET;
      const placeholders = FREE_KINDS.map(() => "?").join(", ");
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND created_at >= ? AND created_at < ? AND kind NOT IN (${placeholders})`,
        )
        .get(userId, dayStart, dayStart + DAY, ...FREE_KINDS) as { n: number };
      return row.n;
    },

    addRecord(r) {
      db.prepare(
        "INSERT INTO requests (id, user_id, created_at, kind, text, target_category, target_scope, same_found, trace) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(r.id, r.userId, r.createdAt, r.kind, r.text, r.targetCategory, r.targetScope, r.sameFound ? 1 : 0, JSON.stringify(r.trace));
    },

    listRecords(limit) {
      const rows = db.prepare("SELECT * FROM requests ORDER BY created_at DESC, rowid DESC LIMIT ?").all(limit) as unknown as RequestRow[];
      return rows.map((row) => ({
        id: row.id,
        userId: row.user_id,
        createdAt: row.created_at,
        kind: row.kind,
        text: row.text,
        targetCategory: row.target_category,
        targetScope: row.target_scope,
        sameFound: row.same_found === 1,
        trace: JSON.parse(row.trace) as Trace,
      }));
    },

    async purgeMedia(now, olderThanDays = 30) {
      const cutoff = now - olderThanDays * DAY;
      let removed = 0;
      for (const sub of MEDIA_DIRS) {
        const dir = join(dataDir, sub);
        const names = await readdir(dir).catch(() => [] as string[]);
        for (const name of names) {
          const path = join(dir, name);
          const info = await stat(path).catch(() => null);
          if (info && info.mtimeMs < cutoff) {
            await rm(path, { recursive: true, force: true });
            removed++;
          }
        }
      }
      return removed;
    },

    close() {
      db.close();
    },
  };
}
