import { load, prefetch } from "./bubble.ts";
import { toId } from "./id.ts";
import { assertEquals } from "./deps/testing.ts";
import {
  getLinks1hop,
  getLinks2hop,
  getPage,
  getProjectLinks1hop,
} from "./deps/scrapbox-std.ts";

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      Date: new Date().toUTCString(),
    },
  });

const withFetch = async (
  fetchImpl: (input: RequestInfo | URL) => Response | Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    return await fetchImpl(input);
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
};

Deno.test("prefetch fetches page and related pages separately", async () => {
  const project = "bubble-test-project";
  const title = "TestPage";
  const requests: Request[] = [];

  await withFetch((input) => {
    const req = input instanceof Request ? input : new Request(input);
    requests.push(req.clone());
    const url = new URL(req.url);

    if (url.pathname.endsWith("/links1hop")) {
      if (url.searchParams.get("nextId") === "cursor-1") {
        return jsonResponse({
          links1hop: [{
            id: "b",
            title: "B",
            titleLc: "b",
            image: null,
            descriptions: ["[B]"],
            linksLc: ["testpage"],
            linked: 1,
            pageRank: 1,
            created: 1,
            updated: 2,
            accessed: 2,
            charsCount: 1,
            user: null,
            lastUpdateUser: null,
            users: [],
          }],
          charsCount: 10,
          hasBackLinksOrIcons: true,
          kcsControlTagsLc: [],
          searchBackend: "elasticsearch",
          synonyms: [],
          pagination: {
            perPage: 1,
            total: 2,
            hasNext: false,
            nextId: null,
            totalExceedsLimit: false,
            totalLimit: 100000,
          },
        });
      }
      return jsonResponse({
        links1hop: [{
          id: "a",
          title: "A",
          titleLc: "a",
          image: null,
          descriptions: ["[A]"],
          linksLc: ["testpage"],
          linked: 1,
          pageRank: 1,
          created: 1,
          updated: 2,
          accessed: 2,
          charsCount: 1,
          user: null,
          lastUpdateUser: null,
          users: [],
        }],
        charsCount: 10,
        hasBackLinksOrIcons: true,
        kcsControlTagsLc: [],
        searchBackend: "elasticsearch",
        synonyms: [],
        pagination: {
          perPage: 1,
          total: 2,
          hasNext: true,
          nextId: "cursor-1",
          totalExceedsLimit: false,
          totalLimit: 100000,
        },
      });
    }
    if (url.pathname.endsWith("/links2hop")) {
      return jsonResponse({
        links2hop: [{
          id: "c",
          title: "C",
          titleLc: "c",
          image: null,
          descriptions: ["[C]"],
          linksLc: ["a"],
          linked: 1,
          pageRank: 1,
          created: 1,
          updated: 2,
          accessed: 2,
          charsCount: 1,
          user: null,
          lastUpdateUser: null,
          users: [],
        }],
        hiddenHeadwordsLc: [],
        pagination: {
          perPage: 1000,
          total: 1,
          hasNext: false,
          nextId: null,
          totalExceedsLimit: false,
          totalLimit: 100000,
        },
      });
    }
    if (url.pathname.endsWith("/projectLinks1hop")) {
      return jsonResponse({
        projectLinks1hop: [{
          id: "d",
          title: "D",
          titleLc: "d",
          image: null,
          descriptions: ["[D]"],
          linked: 0,
          created: 1,
          updated: 2,
          accessed: 2,
          projectName: "other-project",
          user: null,
          lastUpdateUser: null,
          users: [],
        }],
        pagination: {
          perPage: 100,
          total: 1,
          hasNext: false,
          nextId: null,
          totalExceedsLimit: false,
          totalLimit: 100000,
        },
      });
    }
    if (url.pathname.endsWith(`/api/pages/v2/${project}/${title}`)) {
      return jsonResponse({
        id: "page-id",
        title,
        image: null,
        descriptions: ["[A]"],
        user: null,
        lastUpdateUser: null,
        users: [],
        pin: 0,
        views: 1,
        linked: 0,
        commitId: "commit-id",
        created: 1,
        updated: 2,
        accessed: 2,
        snapshotCreated: null,
        snapshotCount: 1,
        pageRank: 1,
        lastAccessed: 2,
        linesCount: 2,
        charsCount: 3,
        helpfeels: [],
        persistent: true,
        lines: [{
          id: "line-1",
          text: title,
          userId: "user-id",
          created: 1,
          updated: 1,
        }],
        links: ["A"],
        linksLc: ["a"],
        projectLinks: [],
        projectLinksLc: [],
        icons: [],
        iconsLc: [],
        files: [],
        infoboxDefinition: [],
        infoboxResult: [],
        infoboxDisableLinks: [],
      });
    }
    throw new Error(`Unexpected request: ${req.url}`);
  }, async () => {
    await prefetch(
      title,
      [project],
      new Set(["watch-id-1", "watch-id-2"]),
      { ignoreFetch: false, maxAge: 0 },
    );
  });

  // 取得したpageと関連ページがすべてbubbleとして読み込める
  const [page] = [...load([toId(project, title)])];
  assertEquals(page?.exists, true);
  assertEquals(page?.lines[0].text, title);
  assertEquals([...load([toId(project, "A")])][0]?.exists, true);
  assertEquals([...load([toId(project, "B")])][0]?.exists, true);
  assertEquals([...load([toId(project, "C")])][0]?.exists, true);
  assertEquals(
    [...load([toId("other-project", "D")])][0]?.exists,
    true,
  );

  // 外部projectにはproject IDを渡し、renameを追跡する
  const projectLinksReq = requests.find((req) =>
    req.url.includes("/projectLinks1hop")
  );
  const projectLinksUrl = new URL(projectLinksReq!.url);
  assertEquals(projectLinksUrl.searchParams.get("followRename"), "true");
  assertEquals(projectLinksUrl.searchParams.getAll("projects"), [
    "watch-id-1",
    "watch-id-2",
  ]);

  // 2ページ目はnextId付きで取得する
  const nextPageReq = requests.find((req) =>
    req.url.includes("/links1hop") &&
    new URL(req.url).searchParams.get("nextId") === "cursor-1"
  );
  assertEquals(!!nextPageReq, true);
});

Deno.test("prefetch ignoreFetch does not access the network", async () => {
  const project = "bubble-cache-test-project";
  const title = "CachedPage";
  const cacheNames = await caches.keys();
  const cacheName = cacheNames.find((name) => name.startsWith("ScrapBubble-"));
  if (!cacheName) throw new Error("ScrapBubble cache was not found");
  const cache = await caches.open(cacheName);

  const pageReq = getPage.toRequest(project, title, { followRename: true });
  const links1hopReq = getLinks1hop.toRequest(project, title, {
    followRename: true,
  });
  const links2hopReq = getLinks2hop.toRequest(project, title, {
    followRename: true,
  });
  const projectLinksReq = getProjectLinks1hop.toRequest(project, title, {
    followRename: true,
    projects: [],
  });

  const page = {
    id: "cached-page-id",
    title,
    image: null,
    descriptions: ["[CachedRelated]"],
    user: null,
    lastUpdateUser: null,
    users: [],
    pin: 0,
    views: 1,
    linked: 0,
    commitId: "cached-commit-id",
    created: 1,
    updated: 2,
    accessed: 2,
    snapshotCreated: null,
    snapshotCount: 1,
    pageRank: 1,
    lastAccessed: 2,
    linesCount: 2,
    charsCount: 3,
    helpfeels: [],
    persistent: true,
    lines: [{
      id: "cached-line-id",
      text: title,
      userId: "user-id",
      created: 1,
      updated: 1,
    }],
    links: [],
    linksLc: [],
    projectLinks: [],
    projectLinksLc: [],
    icons: [],
    iconsLc: [],
    files: [],
    infoboxDefinition: [],
    infoboxResult: [],
    infoboxDisableLinks: [],
  };
  const related = {
    id: "cached-related-id",
    title: "CachedRelated",
    titleLc: "cachedrelated",
    image: null,
    descriptions: ["[CachedRelated]"],
    linksLc: [],
    linked: 1,
    pageRank: 1,
    created: 1,
    updated: 2,
    accessed: 2,
    charsCount: 1,
    user: null,
    lastUpdateUser: null,
    users: [],
  };
  const pagination = {
    perPage: 1000,
    total: 1,
    hasNext: false,
    nextId: null,
    totalExceedsLimit: false,
    totalLimit: 100000,
  };

  const cachedRequests = [
    pageReq,
    links1hopReq,
    links2hopReq,
    projectLinksReq,
  ];
  await cache.put(pageReq, jsonResponse(page));
  await cache.put(
    links1hopReq,
    jsonResponse({
      links1hop: [related],
      charsCount: 1,
      hasBackLinksOrIcons: false,
      kcsControlTagsLc: [],
      searchBackend: "elasticsearch",
      synonyms: [],
      pagination,
    }),
  );
  await cache.put(
    links2hopReq,
    jsonResponse({
      links2hop: [],
      hiddenHeadwordsLc: [],
      pagination,
    }),
  );
  await cache.put(
    projectLinksReq,
    jsonResponse({
      projectLinks1hop: [],
      pagination,
    }),
  );

  let fetchCount = 0;
  try {
    await withFetch(() => {
      fetchCount++;
      return Promise.reject(new Error("network must not be accessed"));
    }, async () => {
      await prefetch(title, [project], new Set(), { ignoreFetch: true });
    });
  } finally {
    for (const req of cachedRequests) {
      await cache.delete(req);
    }
  }

  assertEquals(fetchCount, 0);
  const [pageBubble] = [...load([toId(project, title)])];
  assertEquals(pageBubble?.exists, true);
  assertEquals(pageBubble?.lines[0].text, title);
  assertEquals(
    [...load([toId(project, "CachedRelated")])][0]?.exists,
    true,
  );
});

Deno.test("non-persistent page with related pages", async () => {
  const project = "bubble-nonpersistent-project";
  const title = "RedLink";

  await withFetch((input) => {
    const req = input instanceof Request ? input : new Request(input);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/links1hop")) {
      return jsonResponse({
        links1hop: [{
          id: "parent-id",
          title: "Parent",
          titleLc: "parent",
          image: null,
          descriptions: ["[RedLink]"],
          linksLc: ["redlink"],
          linked: 0,
          pageRank: 1,
          created: 1,
          updated: 2,
          accessed: 2,
          charsCount: 1,
          user: null,
          lastUpdateUser: null,
          users: [],
        }],
        charsCount: 1,
        hasBackLinksOrIcons: true,
        kcsControlTagsLc: [],
        searchBackend: "elasticsearch",
        synonyms: [],
        pagination: {
          perPage: 1000,
          total: 1,
          hasNext: false,
          nextId: null,
          totalExceedsLimit: false,
          totalLimit: 100000,
        },
      });
    }
    if (url.pathname.endsWith("/links2hop")) {
      return jsonResponse({
        links2hop: [],
        hiddenHeadwordsLc: [],
        pagination: {
          perPage: 1000,
          total: 0,
          hasNext: false,
          nextId: null,
          totalExceedsLimit: false,
          totalLimit: 100000,
        },
      });
    }
    if (url.pathname.endsWith("/projectLinks1hop")) {
      return jsonResponse({
        projectLinks1hop: [],
        pagination: {
          perPage: 100,
          total: 0,
          hasNext: false,
          nextId: null,
          totalExceedsLimit: false,
          totalLimit: 100000,
        },
      });
    }
    if (url.pathname.endsWith(`/api/pages/v2/${project}/${title}`)) {
      return jsonResponse({
        id: "red-link-id",
        title,
        image: null,
        descriptions: [],
        user: null,
        lastUpdateUser: null,
        users: [],
        pin: 0,
        views: 0,
        linked: 0,
        created: 1,
        updated: 1,
        accessed: 1,
        snapshotCreated: null,
        pageRank: 0,
        lastAccessed: null,
        helpfeels: [],
        persistent: false,
        lines: [{
          id: "red-link-id",
          text: title,
          userId: "user-id",
          created: 1,
          updated: 1,
        }],
        links: [],
        linksLc: [],
        projectLinks: [],
        projectLinksLc: [],
        icons: [],
        iconsLc: [],
        files: [],
        infoboxDefinition: [],
        infoboxResult: [],
        infoboxDisableLinks: [],
      });
    }
    throw new Error(`Unexpected request: ${req.url}`);
  }, async () => {
    await prefetch(title, [project], new Set(), { maxAge: 0 });
  });

  const [pageBubble] = [...load([toId(project, title)])];
  assertEquals(pageBubble?.exists, false);
  assertEquals(pageBubble?.linked, ["parent"]);
  const [parentBubble] = [...load([toId(project, "Parent")])];
  assertEquals(parentBubble?.exists, true);
});
