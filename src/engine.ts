import { randomUUID } from "node:crypto";
import { applyConverters, type LinkConverter } from "./affiliate/converters.js";
import type { Config } from "./config.js";
import { interpret } from "./followup/interpret.js";
import type { Llm } from "./llm/client.js";
import { extractFrames } from "./media/frames.js";
import { cropBox, normalizeImage, UnreadableMediaError } from "./media/image.js";
import { select } from "./match/select.js";
import { verify, type ImageFetcher } from "./match/verify.js";
import { recognize } from "./recognize/recognize.js";
import { compose } from "./reply/compose.js";
import { MSG } from "./reply/messages.js";
import { gather } from "./search/gather.js";
import type { ConversationState, Store } from "./store/db.js";
import type {
  Constraints, EngineRequest, EngineResult, Identified, ImageSearchProvider, Item, OutMessage, Outcome, ShoppingProvider, Trace,
} from "./types.js";

export interface EngineDeps {
  config: Config;
  llm: Llm;
  store: Store;
  shopping: ShoppingProvider[];
  imageSearch: ImageSearchProvider | null;
  converters: LinkConverter[];
  fetchImage: ImageFetcher;
  now?: () => number;
  newId?: () => string;
}

export interface HandleOptions {
  /** 메시지가 만들어지는 대로 채널에 보낸다 */
  send?: (m: OutMessage) => Promise<void>;
  /** 이 요청만 다른 llm(다른 모델)을 쓴다 */
  llm?: Llm;
}

export interface Engine {
  handle(req: EngineRequest, opts?: HandleOptions): Promise<EngineResult>;
}

class TimeoutError extends Error {}
/** 시간 초과로 취소된 요청의 늦은 작업을 멈추기 위한 표시 */
class CancelledError extends Error {}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createEngine(deps: EngineDeps): Engine {
  const { config, store } = deps;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;

  async function handle(req: EngineRequest, opts: HandleOptions = {}): Promise<EngineResult> {
    const llm = opts.llm ?? deps.llm;
    const startedAt = now();
    const trace: Trace = {
      requestId: newId(), steps: [], warnings: [], recognition: null, candidateCount: 0,
      verified: [], outcome: null, costKrw: 0, error: null, models: {},
    };
    const messages: OutMessage[] = [];
    let closed = false; // 끝난 요청이 메시지를 더 보내지 못하게 한다
    let target: Item | null = null;
    // 시간 초과되면 취소한다. 늦게 끝난 단계가 기억, 기록, 비용을 건드리지 못하게 단계 사이마다 확인한다.
    const abort = new AbortController();
    const guard = () => {
      if (abort.signal.aborted) throw new CancelledError("취소된 요청");
    };

    const emit = async (m: OutMessage) => {
      if (closed) return;
      messages.push(m);
      if (!opts.send) return;
      try {
        await opts.send(m);
      } catch (e) {
        trace.warnings.push(`메시지 전송 실패: ${message(e)}`);
      }
    };
    const say = (text: string) => emit({ type: "text", text });
    const timed = async <T>(name: string, fn: () => Promise<T> | T): Promise<T> => {
      guard();
      const t0 = Date.now();
      const value = await fn();
      guard(); // 기다리는 동안 취소됐으면 결과를 버린다
      trace.steps.push({ name, ms: Date.now() - t0 });
      return value;
    };
    const finish = (kind: string): EngineResult => {
      closed = true;
      const outcome = trace.outcome;
      store.addRecord({
        id: trace.requestId,
        userId: req.userId,
        createdAt: startedAt,
        kind,
        text: req.type === "media" ? (req.text ?? null) : req.type === "text" ? req.text : null,
        targetCategory: target?.category ?? null,
        targetScope: target?.scope ?? null,
        sameFound: outcome?.kind === "found" && (outcome.header === "same" || outcome.header === "same_other_color"),
        trace,
      });
      return { messages, trace };
    };

    /** 대상 품목의 상품을 찾아 답장을 만든다 */
    const findAndReply = async (state: ConversationState, frames: Buffer[], queriesOverride: string[] | null) => {
      const item = state.recognition.items.find((i) => i.id === state.targetId)!;
      target = item;
      const crop = await cropBox(frames[item.frameIndex] ?? frames[0], item.box);
      const { maxPrice, minPrice, color } = state.constraints;
      // 가격 조건으로 걸러 낸 것을 "살 곳을 못 찾았다"고 말하지 않도록, 가격 조건이 있으면 상품 이름 안내를 하지 않는다
      const priceLimited = maxPrice !== undefined || minPrice !== undefined;
      const identified: Identified | null =
        item.brand && item.productName && !priceLimited ? { brand: item.brand, productName: item.productName } : null;

      const gathered = await timed("gather", () =>
        gather(item, crop, state.constraints, queriesOverride, { shopping: deps.shopping, imageSearch: deps.imageSearch, verifyMax: config.verifyMax }),
      );
      trace.warnings.push(...gathered.warnings);
      trace.candidateCount = gathered.candidates.length;
      trace.costKrw += gathered.costKrw;

      if (gathered.candidates.length > 0) {
        const checked = await timed("verify", () =>
          verify(item, crop, gathered.candidates, llm, deps.fetchImage, { wantedColor: color, signal: abort.signal }),
        );
        trace.warnings.push(...checked.warnings);
        trace.verified = checked.verified;
        trace.costKrw += checked.costKrw;
        if (checked.model) trace.models.verify = checked.model;
      }

      let outcome: Outcome = await timed("select", () => select(trace.verified, identified, { requireColor: Boolean(color) }));
      if (outcome.kind === "found" && outcome.cards.length > 0) {
        outcome = { ...outcome, cards: await applyConverters(outcome.cards, deps.converters) };
        guard();
      }
      trace.outcome = outcome;

      const others = state.recognition.items.filter((i) => i.id !== item.id);
      const reply = await timed("compose", () => compose(outcome, item, others));
      if (outcome.kind === "found" && outcome.cards.length > 0) {
        store.putConversation(req.userId, { ...state, lastCardPrices: outcome.cards.map((c) => c.candidate.price) });
      }
      for (const m of reply) await emit(m);
    };

    const work = async () => {
      if (req.type === "media") {
        let frames: Buffer[];
        try {
          frames = await timed("frames", async () =>
            req.media.kind === "image"
              ? [await normalizeImage(req.media.data)]
              : await extractFrames(req.media.path, config.frameCount, config.ffmpegPath),
          );
        } catch (e) {
          if (e instanceof UnreadableMediaError) {
            trace.warnings.push(e.message);
            return void (await say(MSG.unsupported));
          }
          throw e;
        }
        const recognized = await timed("recognize", () => recognize({ frames, caption: req.caption, text: req.text, signal: abort.signal }, llm));
        trace.recognition = recognized.recognition;
        trace.costKrw += recognized.costKrw;
        trace.models.recognize = recognized.model;
        const { recognition } = recognized;
        if (!recognition.targetId) return void (await say(MSG.noItems));

        const framePaths = await store.saveFrames(trace.requestId, frames);
        guard();
        const state: ConversationState = {
          requestId: trace.requestId,
          recognition,
          targetId: recognition.targetId,
          constraints: recognition.constraints,
          framePaths,
          lastCardPrices: [],
          updatedAt: startedAt,
        };
        store.putConversation(req.userId, state);
        return findAndReply(state, frames, null);
      }

      // 글이나 버튼: 앞에서 기억이 있음을 확인했다
      const previous = conversation!;
      let targetId: string;
      let constraints: Constraints;
      let queriesOverride: string[] | null = null;

      if (req.type === "text") {
        const interpreted = await timed("followup", () => interpret(req.text, previous, llm, abort.signal));
        trace.costKrw += interpreted.costKrw;
        trace.models.followup = interpreted.model;
        if (interpreted.followUp.intent === "help") return void (await say(MSG.help));
        ({ targetId, constraints, queriesOverride } = interpreted.followUp);
      } else {
        targetId = buttonItemId!;
        constraints = {};
      }

      // 대상을 바꾼 경우 지난 답장의 가격은 새 대상과 무관하다
      const state: ConversationState = {
        ...previous,
        targetId,
        constraints,
        lastCardPrices: targetId === previous.targetId ? previous.lastCardPrices : [],
        updatedAt: startedAt,
      };
      guard();
      store.putConversation(req.userId, state);
      const frames = await store.loadFrames(state.framePaths);
      guard();
      return findAndReply(state, frames, queriesOverride);
    };

    // 비용이 들지 않는 응답들
    if (req.type === "unsupported") {
      await say(MSG.unsupported);
      return finish("unsupported");
    }
    const conversation = req.type === "media" ? null : store.getConversation(req.userId, startedAt);
    const buttonItemId = req.type === "button" ? (/^item:(.+)$/.exec(req.payload)?.[1] ?? null) : null;
    if (req.type !== "media") {
      const knownButton = req.type !== "button" || conversation?.recognition.items.some((i) => i.id === buttonItemId);
      if (!conversation || !knownButton) {
        await say(MSG.help);
        return finish("help");
      }
    }
    if (store.countToday(req.userId, startedAt) >= config.dailyLimit) {
      await say(MSG.dailyLimit);
      return finish("limit");
    }

    await say(MSG.ack);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new TimeoutError(`시간 초과 (${config.timeoutMs}ms)`)), config.timeoutMs);
        }),
      ]);
    } catch (e) {
      abort.abort(); // 아직 돌고 있는 작업과 AI 호출을 멈춘다
      trace.error = message(e);
      await say(MSG.error);
    } finally {
      clearTimeout(timer);
    }
    return finish(req.type === "media" ? req.kind : req.type === "text" ? "followup" : "button");
  }

  return { handle };
}
