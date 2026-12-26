import { randomUUID } from "node:crypto";
import { applyConverters, type LinkConverter } from "./affiliate/converters.js";
import type { Config } from "./config.js";
import { interpret } from "./followup/interpret.js";
import type { Llm } from "./llm/client.js";
import { extractFrames } from "./media/frames.js";
import { cropBox, normalizeImage, UnreadableMediaError } from "./media/image.js";
import { judge, type ImageFetcher } from "./match/judge.js";
import { basePriceOf, buildSellers, plainProductName, MAX_SELLERS } from "./match/sellers.js";
import { pickSimilar } from "./match/similar.js";
import { recognize } from "./recognize/recognize.js";
import { composeAnswer } from "./reply/answer.js";
import { MSG } from "./reply/messages.js";
import { collect } from "./search/collect.js";
import { findDirectLinks, shoppingSearchLink } from "./search/links.js";
import type { ConversationState, Store } from "./store/db.js";
import type {
  Answer, Constraints, EngineRequest, EngineResult, Identified, Item, LensHit, OutMessage, PhotoFetch, SearchProvider, Seller, ShoppingHit, SimilarCard, Trace,
} from "./types.js";

/** 렌즈는 이미지 주소를 받으므로 사진을 잠깐 공개해야 한다. 요청이 끝나면 지운다 */
export interface Publisher {
  /** scene: 사진 전체, crop: 잘라 낸 물건 사진 */
  put(jpeg: Buffer, kind: "scene" | "crop"): Promise<string>;
  remove(url: string): Promise<void>;
  /** 그 사진을 가져간 요청들. 기록하지 않는 구현이면 없다 */
  fetches?(url: string): PhotoFetch[];
}

export interface EngineDeps {
  config: Config;
  llm: Llm;
  store: Store;
  search: SearchProvider;
  /** 렌즈에 보낼 사진을 외부에서 볼 수 있는 주소로 올린다. 없으면 렌즈(사진으로 찾기)를 건너뛴다 */
  publisher: Publisher | null;
  converters: LinkConverter[];
  fetchImage: ImageFetcher;
  now?: () => number;
  newId?: () => string;
}

/** 직접 링크가 없는 판매처 중 웹 검색으로 링크를 찾아 줄 곳의 수 */
const MAX_SELLER_LINK_LOOKUPS = 3;
/** 지목한 물건을 영상에서 못 찾았을 때 다시 볼 장면 수 */
const RELOOK_FRAMES = 12;
/** 사진 전체 렌즈 결과 중 인식 단계에 단서로 보여 줄 수, 대화 기억에 남길 수 */
const MAX_SOURCE_CLUES = 8;
const MAX_SCENE_HITS_KEPT = 10;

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
      cropPath: null, publicFetches: [], sourceClues: [], judged: [], answer: null, costKrw: 0, error: null, models: {},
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
    // 렌즈용으로 공개한 사진들. 끝나면 모두 지운다
    const published: { url: string; kind: "scene" | "crop" }[] = [];
    /** 렌즈가 오류 없이 결과 0개를 준 사진 */
    const emptyLens = new Set<"scene" | "crop">();
    const publish = async (jpeg: Buffer, kind: "scene" | "crop"): Promise<string> => {
      guard();
      const url = await deps.publisher!.put(jpeg, kind);
      published.push({ url, kind });
      return url;
    };
    const finish = async (kind: string): Promise<EngineResult> => {
      closed = true;
      // 검색 서비스는 사진을 열지 못해도 오류 없이 결과 0개를 준다. 사진을 실제로 가져갔는지 기록을 보고 원인을 가른다
      const fetchesOf = deps.publisher?.fetches?.bind(deps.publisher);
      if (fetchesOf) trace.publicFetches = published.map((p) => ({ kind: p.kind, fetches: fetchesOf(p.url) }));
      for (const photo of emptyLens) {
        const label = photo === "scene" ? "사진 전체" : "잘라 낸 사진";
        const fetches = trace.publicFetches.filter((f) => f.kind === photo).flatMap((f) => f.fetches);
        const reason = !fetchesOf
          ? "검색 서비스가 사진을 열지 못했거나, 정말 결과가 없는 경우입니다."
          : fetches.some((f) => f.status === 200)
            ? `사진은 가져갔는데 결과가 없었습니다 (가져간 곳: ${[...new Set(fetches.map((f) => f.agent))].join(", ")}).`
            : "아무도 사진을 가져가지 않았습니다: 검색 서비스가 공개 주소(PUBLIC_BASE_URL)에 닿지 못합니다.";
        trace.warnings.push(`${label}의 렌즈 결과가 0개입니다. ${reason}`);
      }
      const removals = await Promise.allSettled(published.map((p) => deps.publisher!.remove(p.url)));
      for (const r of removals) if (r.status === "rejected") trace.warnings.push(`공개한 사진을 지우지 못했습니다: ${message(r.reason)}`);
      const answer = trace.answer;
      store.addRecord({
        id: trace.requestId,
        userId: req.userId,
        createdAt: startedAt,
        kind,
        text: req.type === "media" ? (req.text ?? null) : req.type === "text" ? req.text : null,
        targetCategory: target?.category ?? null,
        targetScope: target?.scope ?? null,
        sameFound: answer?.kind === "found" && answer.sellers.length > 0,
        trace,
      });
      return { messages, trace };
    };
    const addCredits = (credits: number) => {
      trace.costKrw += credits * config.serperKrwPerCredit;
    };

    /** 대상 품목의 상품을 찾아 답장을 만든다 */
    const findAndReply = async (state: ConversationState, frames: Buffer[], queriesOverride: string[] | null) => {
      const item = state.recognition.items.find((i) => i.id === state.targetId)!;
      target = item;
      const crop = await cropBox(frames[item.frameIndex] ?? frames[0], item.box);
      trace.cropPath = await store.saveCrop(trace.requestId, crop);
      guard();
      const { color } = state.constraints;

      // 렌즈에는 잘라 낸 물건 사진의 공개 주소가 필요하다
      let cropUrl: string | null = null;
      if (item.boxUncertain) {
        trace.warnings.push("품목 영역이 불확실해 렌즈(사진으로 찾기)를 건너뜁니다");
      } else if (!deps.publisher) {
        trace.warnings.push("사진을 공개할 곳(Cloudinary 설정 또는 PUBLIC_BASE_URL)이 없어 렌즈(사진으로 찾기)를 건너뜁니다");
      } else {
        try {
          cropUrl = await publish(crop, "crop");
        } catch (e) {
          if (e instanceof CancelledError) throw e;
          trace.warnings.push(`잘라 낸 사진을 공개하지 못해 렌즈를 건너뜁니다: ${message(e)}`);
        }
        guard();
      }

      const collected = await timed("collect", () => collect(item, cropUrl, state.constraints, queriesOverride, state.sceneHits ?? [], { search: deps.search, verifyMax: config.verifyMax }));
      trace.warnings.push(...collected.warnings);
      if (collected.lensEmpty) emptyLens.add("crop");
      trace.candidateCount = collected.listings.length;
      addCredits(collected.credits);

      let identified: Identified | null = item.brand && item.productName ? { brand: item.brand, productName: item.productName } : null;
      if (collected.listings.length > 0) {
        const judgement = await timed("judge", () => judge(item, crop, collected.listings, llm, deps.fetchImage, { wantedColor: color, signal: abort.signal }));
        trace.warnings.push(...judgement.warnings);
        trace.judged = judgement.judged;
        trace.costKrw += judgement.costKrw;
        if (judgement.model) trace.models.verify = judgement.model;
        identified = judgement.identified;
      }

      // 판매처는 찾았는데 가격을 하나도 못 붙였으면, AI가 알아낸 상품 이름으로 쇼핑 검색을 한 번 더 해 가격을 찾는다.
      // 처음의 같은 상품 검색은 이름을 알기 전에 한 것이라 엉뚱한 상품만 나왔을 수 있다. 같은 검색어면 다시 하지 않는다.
      let extraPrices: ShoppingHit[] = [];
      const known = identified;
      const priceQuery = known ? `${known.brand} ${plainProductName(known.productName)}`.trim() : null;
      const firstPick = buildSellers(trace.judged, collected.priceHits, identified, state.constraints, item.brand).sellers;
      if (priceQuery && priceQuery !== collected.exactQuery && firstPick.length > 0 && firstPick.every((s) => s.price === null)) {
        extraPrices = await timed("prices", async () => {
          try {
            const result = await deps.search.shopping(priceQuery);
            addCredits(result.credits);
            return result.hits;
          } catch (e) {
            trace.warnings.push(`serper shopping(가격): ${message(e)}`);
            return [];
          }
        });
      }

      const sellerPick = await timed("select", () =>
        buildSellers(trace.judged, [...collected.priceHits, ...extraPrices], identified, state.constraints, item.brand),
      );

      // 쇼핑 검색 결과에는 판매처 직접 링크가 없으므로 웹 검색으로 찾는다
      const { sellers, similar, similarAllCheaper } = await timed("links", async () => {
        const drafts = sellerPick.sellers;
        const lookups = drafts.filter((d) => d.link === null).slice(0, MAX_SELLER_LINK_LOOKUPS);
        const sellerLinks = await findDirectLinks(lookups.map((d) => ({ title: d.title, seller: d.name })), deps.search);
        trace.warnings.push(...sellerLinks.warnings);
        addCredits(sellerLinks.credits);

        const linked: Seller[] = [];
        for (const d of drafts) {
          const lookedUp = lookups.includes(d) ? sellerLinks.links[lookups.indexOf(d)] : null;
          const direct = d.link ?? lookedUp;
          const link = direct ?? d.googleLink ?? shoppingSearchLink(d.title, d.name);
          linked.push({ name: d.name, link, direct: direct !== null, price: d.price, imageUrl: d.imageUrl, kind: d.kind, overseas: d.overseas });
        }
        const sellerList = linked.slice(0, MAX_SELLERS);

        // "더 저렴하게"의 기준은 실제로 보여 주는 판매처의 가격이다
        const similarPick = pickSimilar(trace.judged, basePriceOf(sellerList), state.constraints, Boolean(color));
        const similarLinks = await findDirectLinks(similarPick.cards.map((c) => ({ title: c.listing.title, seller: c.listing.seller })), deps.search);
        trace.warnings.push(...similarLinks.warnings);
        addCredits(similarLinks.credits);
        // 직접 링크 → 구글 상품 페이지 링크 → 구글 쇼핑에서 그 상품을 찾는 링크 순으로 쓴다
        const similarList: SimilarCard[] = similarPick.cards.map((c, i) => ({
          label: c.label,
          title: c.listing.title,
          seller: c.listing.seller,
          price: c.listing.price!,
          imageUrl: c.listing.imageUrl,
          link: similarLinks.links[i] ?? c.listing.googleLink ?? shoppingSearchLink(c.listing.title, c.listing.seller),
        }));
        return { sellers: sellerList, similar: similarList, similarAllCheaper: similarPick.allCheaper };
      });

      const finalSellers = await applyConverters(sellers, (s) => s.name, deps.converters);
      const finalSimilar = await applyConverters(similar, (c) => c.seller, deps.converters);
      guard();

      const hiddenByPrice = sellerPick.hiddenByPrice;
      const answer: Answer =
        finalSellers.length === 0 && finalSimilar.length === 0 && !identified && !hiddenByPrice
          ? { kind: "no_results" }
          : {
              kind: "found",
              identified,
              sellers: finalSellers,
              sellersSameColor: sellerPick.sameColor,
              sellersHiddenByPrice: hiddenByPrice,
              similar: finalSimilar,
              similarAllCheaper,
            };
      trace.answer = answer;

      const others = state.recognition.items.filter((i) => i.id !== item.id);
      const reply = await timed("compose", () => composeAnswer(answer, item, others));
      // "더 싼 거"의 기준: 비슷한 상품 카드의 가격, 없으면 가격을 아는 판매처의 가격
      const shownPrices = finalSimilar.length > 0 ? finalSimilar.map((c) => c.price) : finalSellers.flatMap((s) => (s.price !== null ? [s.price] : []));
      if (shownPrices.length > 0) store.putConversation(req.userId, { ...state, lastCardPrices: shownPrices });
      for (const m of reply) await emit(m);
    };

    const work = async () => {
      if (req.type === "media") {
        const media = req.media;
        const readFrames = (count: number) =>
          timed("frames", async () => (media.kind === "image" ? [await normalizeImage(media.data)] : await extractFrames(media.path, count, config.ffmpegPath)));
        // 이미지와 스크린샷은 사진 전체를 먼저 렌즈에 보내 "같은 사진이 올라온 곳"을 찾는다.
        // 화보나 상품 사진이면 여기서 브랜드를 알 수 있다. 영상의 한 장면은 웹에 같은 사진이 있을 가능성이 낮아 하지 않는다.
        let sceneHits: LensHit[] = [];
        const searchScene = async (frame: Buffer) => {
          if (media.kind !== "image" || !deps.publisher) return;
          sceneHits = await timed("scene", async () => {
            try {
              const result = await deps.search.lens(await publish(frame, "scene"));
              addCredits(result.credits);
              if (result.hits.length === 0) emptyLens.add("scene");
              return result.hits;
            } catch (e) {
              if (e instanceof CancelledError) throw e;
              trace.warnings.push(`사진 전체 렌즈 검색 실패: ${message(e)}`);
              return [];
            }
          });
          trace.sourceClues = sceneHits.slice(0, MAX_SOURCE_CLUES).map((h) => `${h.title} / ${h.seller}`);
        };
        const look = async (frames: Buffer[]) => {
          const result = await timed("recognize", () =>
            recognize({ frames, caption: req.caption, text: req.text, sourceClues: trace.sourceClues, signal: abort.signal }, llm),
          );
          trace.recognition = result.recognition;
          trace.costKrw += result.costKrw;
          trace.models.recognize = result.model;
          return result;
        };

        let frames: Buffer[];
        let recognized: Awaited<ReturnType<typeof recognize>>;
        try {
          frames = await readFrames(config.frameCount);
          await searchScene(frames[0]);
          recognized = await look(frames);
          // 영상에서 지목한 물건을 못 찾았으면 더 촘촘히 한 번 더 본다
          if (media.kind === "video" && !recognized.userTargetFound) {
            frames = await readFrames(RELOOK_FRAMES);
            recognized = await look(frames);
            if (!recognized.userTargetFound) return void (await say(MSG.noItems));
          }
        } catch (e) {
          if (e instanceof UnreadableMediaError) {
            trace.warnings.push(e.message);
            return void (await say(MSG.unsupported));
          }
          throw e;
        }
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
          sceneHits: sceneHits.slice(0, MAX_SCENE_HITS_KEPT),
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
      return await finish("unsupported");
    }
    const conversation = req.type === "media" ? null : store.getConversation(req.userId, startedAt);
    const buttonItemId = req.type === "button" ? (/^item:(.+)$/.exec(req.payload)?.[1] ?? null) : null;
    if (req.type !== "media") {
      const knownButton = req.type !== "button" || conversation?.recognition.items.some((i) => i.id === buttonItemId);
      if (!conversation || !knownButton) {
        await say(MSG.help);
        return await finish("help");
      }
    }
    if (store.countToday(req.userId, startedAt) >= config.dailyLimit) {
      await say(MSG.dailyLimit);
      return await finish("limit");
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
    return await finish(req.type === "media" ? req.kind : req.type === "text" ? "followup" : "button");
  }

  return { handle };
}
