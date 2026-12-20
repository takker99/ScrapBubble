import { cacheFirstFetch, isExpired } from "./cache.ts";
import { type ID, toId } from "./id.ts";
import { type Listener, makeEmitter } from "./eventEmitter.ts";
import { type Bubble, type BubbleStorage, update } from "./storage.ts";
import { convert } from "./convert.ts";
import { createDebug } from "./debug.ts";
import {
  getLinks1hop,
  getLinks2hop,
  getPage,
  getProjectLinks1hop,
} from "./deps/scrapbox-std.ts";
import type {
  Page,
  ProjectId,
  ProjectRelatedPage,
  RelatedPage,
  UnixTime,
} from "./deps/scrapbox.ts";
import { createOk, isOk, unwrapOk } from "./deps/option-t.ts";
import type { Result } from "./deps/option-t.ts";

const logger = createDebug("ScrapBubble:bubble.ts");

const storage: BubbleStorage = new Map();
/** データを更新中のページのリスト */
const loadingIds = new Set<ID>();
const emitter = makeEmitter<ID, Bubble>();

/** bubble dataを読み込む
 *
 * データの更新は行わない
 *
 * @param pageIds 取得したいページのリスト
 * @return pageの情報。未初期化のときは`undefined`を返す
 */
export function* load(
  pageIds: Iterable<ID>,
): Generator<Bubble | undefined, void, unknown> {
  for (const pageId of pageIds) {
    yield storage.get(pageId);
  }
}

/** 特定のページの更新を購読する */
export const subscribe = (pageId: ID, listener: Listener<Bubble>): void =>
  emitter.on(pageId, listener);

/** 特定のページの更新購読を解除する */
export const unsubscribe = (pageId: ID, listener: Listener<Bubble>): void =>
  emitter.off(pageId, listener);

export interface PrefetchOptions {
  /** networkからデータを取得しないときは`true`を渡す*/
  ignoreFetch?: boolean;
  /** cacheの有効期限 (単位は秒) */
  maxAge?: UnixTime;
}

/** ページデータを取得し、cacheに格納する
 *
 * cacheは一定間隔ごとに更新される
 */
export const prefetch = async (
  title: string,
  projects: Iterable<string>,
  watchList: Set<ProjectId>,
  options?: PrefetchOptions,
): Promise<void> => {
  const promises: Promise<void>[] = [];
  // 最後に登録したものからfetchされるので、反転させておく
  // makeThrottleの仕様を参照
  for (const project of [...projects].reverse()) {
    const id = toId(project, title);
    if (loadingIds.has(id)) continue;
    promises.push(
      updateApiCache(project, title, watchList, options),
    );
  }

  await Promise.all(promises);
};

/** debug用カウンタ */
let counter = 0;

/** cacheおよびnetworkから新しいページデータを取得する
 *
 * もし更新があれば、更新通知も発行する
 */
const updateApiCache = async (
  project: string,
  title: string,
  watchList: Set<ProjectId>,
  options?: PrefetchOptions,
): Promise<void> => {
  const id = toId(project, title);
  if (loadingIds.has(id)) return;

  // 排他ロックをかける
  // これで同時に同じページの更新が走らないようにする
  loadingIds.add(id);
  const i = counter++;

  const timeTag = `[${i}] Check update ${id}`;
  logger.time(timeTag);
  try {
    const maxAge = options?.maxAge ?? 60;
    let page: Page | undefined;
    let links1hop: readonly RelatedPage[] = [];
    let links2hop: readonly RelatedPage[] = [];
    let projectLinks1hop: readonly ProjectRelatedPage[] = [];

    const apply = () => {
      if (!page) return;
      const converted = convert(project, page, {
        links1hop,
        links2hop,
        projectLinks1hop,
      });
      for (const [bubbleId, bubble] of converted) {
        const prev = storage.get(bubbleId);
        const updatedBubble = update(prev, bubble);
        if (!updatedBubble) continue;
        if (prev === updatedBubble) continue;
        storage.set(bubbleId, updatedBubble);
        emitter.dispatch(bubbleId, bubble);
      }
    };

    const fetchPage = async () => {
      const req = getPage.toRequest(project, title, { followRename: true });
      for await (
        const [type, res] of cacheFirstFetch(req, {
          ignoreSearch: true,
          saveFailedResponse: true,
          ignoreFetch: options?.ignoreFetch,
        })
      ) {
        logger.debug(`[${i}]${type} ${id}`);
        const result = await getPage.fromResponse(res);
        if (isOk(result)) {
          page = unwrapOk(result);
          apply();
        }

        if (options?.ignoreFetch === true) break;
        // 有効期限が切れているなら、新しくデータをnetworkから取ってくる
        if (type === "cache" && !isExpired(res, maxAge)) {
          break;
        }
      }
    };

    const fetchRelated = async <T>(
      endpoint: string,
      makeRequest: (nextId: string | undefined) => Request,
      fromResponse: (
        res: Response,
      ) => Promise<Result<PaginatedData<T>, unknown>>,
      updateData: (pages: readonly T[]) => void,
    ) => {
      // 同じcursorの取得を繰り返さないようにする
      const seen = new Set<string>();
      const chunks: (readonly T[])[] = [];
      let nextId: string | undefined;
      for (let pageIndex = 0;; pageIndex++) {
        const req = makeRequest(nextId);
        let next: string | undefined;
        for await (
          const [type, res] of cacheFirstFetch(req, {
            // cursor付きのrequestはqueryが異なるので、queryを無視せずにcacheを引く
            ignoreSearch: nextId === undefined,
            saveFailedResponse: true,
            ignoreFetch: options?.ignoreFetch,
          })
        ) {
          logger.debug(`[${i}]${type} ${endpoint} ${id}`);
          const result = await fromResponse(res);
          if (isOk(result)) {
            const data = unwrapOk(result);
            chunks[pageIndex] = data.pages;
            updateData(chunks.flat());
            apply();
            next = data.pagination.hasNext && data.pagination.nextId != null
              ? data.pagination.nextId
              : undefined;
          }

          if (options?.ignoreFetch === true) break;
          // 有効期限が切れているなら、新しくデータをnetworkから取ってくる
          if (type === "cache" && !isExpired(res, maxAge)) {
            break;
          }
        }
        if (!next || seen.has(next)) break;
        seen.add(next);
        nextId = next;
      }
    };

    const results = await Promise.allSettled([
      fetchPage(),
      fetchRelated(
        "links1hop",
        (nextId) =>
          getLinks1hop.toRequest(project, title, {
            followRename: true,
            nextId,
          }),
        async (res) =>
          toPaginatedData(
            await getLinks1hop.fromResponse(res),
            (data) => ({
              pages: data.links1hop,
              pagination: data.pagination,
            }),
          ),
        (pages) => {
          links1hop = pages;
        },
      ),
      fetchRelated(
        "links2hop",
        (nextId) =>
          getLinks2hop.toRequest(project, title, {
            followRename: true,
            nextId,
          }),
        async (res) =>
          toPaginatedData(
            await getLinks2hop.fromResponse(res),
            (data) => ({
              pages: data.links2hop,
              pagination: data.pagination,
            }),
          ),
        (pages) => {
          links2hop = pages;
        },
      ),
      fetchRelated(
        "projectLinks1hop",
        (nextId) =>
          getProjectLinks1hop.toRequest(project, title, {
            followRename: true,
            projects: [...watchList],
            nextId,
          }),
        async (res) =>
          toPaginatedData(
            await getProjectLinks1hop.fromResponse(res),
            (data) => ({
              pages: data.projectLinks1hop,
              pagination: data.pagination,
            }),
          ),
        (pages) => {
          projectLinks1hop = pages;
        },
      ),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        // 想定外のエラーはログに出す
        logger.error(result.reason);
      }
    }
  } catch (e: unknown) {
    // 想定外のエラーはログに出す
    logger.error(e);
  } finally {
    // ロック解除
    loadingIds.delete(id);
    logger.timeEnd(timeTag);
    counter--;
  }
};

interface PaginatedData<T> {
  pages: readonly T[];
  pagination: {
    hasNext: boolean;
    nextId: string | null;
  };
}

const toPaginatedData = <R, E, T>(
  result: Result<R, E>,
  extract: (data: R) => PaginatedData<T>,
): Result<PaginatedData<T>, E> => {
  if (!isOk(result)) return result;
  return createOk(extract(unwrapOk(result)));
};
