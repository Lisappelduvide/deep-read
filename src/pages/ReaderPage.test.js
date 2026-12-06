import assert from "node:assert/strict";
import { act, createElement, useEffect } from "react";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

/**
 * Route-state handling, new-article id binding and save-failure behaviour.
 *
 * Phase 04 batch A1/A2/A3 regression tests. They drive the real ReaderPage
 * through a jsdom DOM so that the wiring between ReaderPage, ArticleInput and
 * the router is exercised, not just the individual helpers.
 */

const DRAFT_KEY = (articleId) =>
  `deepread:account:unavailable:unavailable:deep-read-draft-${articleId}`;

function apiResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function settle(rounds = 3) {
  for (let index = 0; index < rounds; index += 1) {
    await flush();
  }
}

async function click(t, element) {
  assert.ok(element, "expected an element to click");
  await act(async () => {
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Replace the editor body and let the debounced input handler commit it. */
async function typeIntoEditor(document, text) {
  const editor = document.querySelector("#article-input");
  assert.ok(editor, "the rich editor should be mounted");

  await act(async () => {
    editor.textContent = text;
    editor.dispatchEvent(new window.Event("input", { bubbles: true }));
    // ArticleInput debounces serialisation by 300 ms.
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
}

async function renderReaderPage(t, { initialEntry, fetchHandler, pushTarget = null, props = {}, setupDom = null }) {
  const server = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: "custom",
  });
  t.after(() => server.close());

  const { default: ReaderPage } = await server.ssrLoadModule(
    "/src/pages/ReaderPage.jsx",
  );
  const originalFetch = globalThis.fetch;
  const watchedGlobals = [
    "window",
    "document",
    "navigator",
    "localStorage",
    "requestAnimationFrame",
    "Node",
    "Event",
    "MouseEvent",
    "FileReader",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  const originalGlobals = watchedGlobals
    .map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  const dom = new JSDOM("<!doctype html><div id=\"root\"></div>", {
    pretendToBeVisual: true,
    url: "http://localhost/",
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.Node = dom.window.Node;
  globalThis.Event = dom.window.Event;
  globalThis.MouseEvent = dom.window.MouseEvent;
  globalThis.FileReader = dom.window.FileReader;
  dom.window.scrollTo = () => {};
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = fetchHandler;
  // jsdom has no layout engine, so tests that need hit-testing install their
  // own caret lookup here.
  if (setupDom) setupDom(dom.window.document, dom.window);

  const { MemoryRouter, Route, Routes, useLocation, useNavigate } = await import("react-router-dom");
  const { createRoot } = await import("react-dom/client");

  const baseProps = {
    role: "user",
    article: "",
    articleTitle: "",
    highlights: [],
    blocks: [],
    onArticleChange() {},
    onTitleChange() {},
    onArticleSaved() {},
    onNewArticle() {},
    onBackToArticles() {},
    onBlocksChange() {},
    theme: "light",
    setTheme() {},
    ...props,
  };

  // Mirrors App.jsx: the reader is keyed by pathname so that moving from
  // /articles/new to /articles/:id re-mounts it with the new route id.
  function ReaderRoute() {
    const location = useLocation();
    return createElement(ReaderPage, { ...baseProps, key: location.pathname });
  }

  function LocationProbe() {
    const location = useLocation();
    return createElement("div", { id: "location-probe" }, location.pathname);
  }

  function PushNavigator() {
    const navigate = useNavigate();
    useEffect(() => {
      navigate(pushTarget.pathname, { state: pushTarget.state });
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    return null;
  }

  const root = createRoot(document.getElementById("root"));

  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        createElement(LocationProbe),
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: "/articles/new",
            element: createElement(ReaderRoute),
          }),
          createElement(Route, {
            path: "/articles/:id",
            element: createElement(ReaderRoute),
          }),
          pushTarget
            ? createElement(Route, {
                path: "/",
                element: createElement(PushNavigator),
              })
            : null,
        ),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  await settle();

  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  return {
    document,
    currentPath: () => document.getElementById("location-probe").textContent,
  };
}

/* ------------------------------------------------------------------ *
 * Route state freshness (A3)
 * ------------------------------------------------------------------ */

test("History traversal re-reads the article instead of trusting a stale route snapshot", async (t) => {
  const staleSnapshot = {
    id: "stale-article",
    title: "Stale title",
    content: "OLD SNAPSHOT CONTENT",
    highlights: [],
    blocks: [{ id: "stale-block", type: "text", content: "OLD SNAPSHOT CONTENT" }],
    sourceMetadata: {},
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const serverArticle = {
    id: "stale-article",
    title: "Current title",
    content: "CURRENT SERVER CONTENT",
    highlights: [],
    blocks: [{ id: "stale-block", type: "text", content: "CURRENT SERVER CONTENT" }],
    sourceMetadata: {},
    updated_at: "2026-12-03T00:00:00.000Z",
  };
  const articleRequests = [];

  const { document } = await renderReaderPage(t, {
    // MemoryRouter renders its initial entry as a POP navigation, which is the
    // same navigation type the browser uses for back/forward.
    initialEntry: { pathname: "/articles/stale-article", state: { article: staleSnapshot } },
    fetchHandler: async (url) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/stale-article") {
        articleRequests.push(url);
        return apiResponse(serverArticle);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  assert.deepEqual(articleRequests, ["/api/articles/stale-article"]);

  const renderedBody = document.querySelector(".content").textContent;
  assert.match(renderedBody, /CURRENT SERVER CONTENT/);
  assert.doesNotMatch(renderedBody, /OLD SNAPSHOT CONTENT/);
});

test("In-app navigation still preloads the article from route state without refetching", async (t) => {
  const article = {
    id: "home-article",
    title: "Home article",
    content: "The complete article body from Today’s Reading.",
    highlights: [],
    blocks: [{ id: "home-block", type: "text", content: "The complete article body from Today’s Reading." }],
    sourceMetadata: {},
  };
  const articleRequests = [];

  const { document, currentPath } = await renderReaderPage(t, {
    initialEntry: "/",
    pushTarget: { pathname: "/articles/home-article", state: { article } },
    fetchHandler: async (url) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (String(url).startsWith("/api/articles/")) {
        articleRequests.push(url);
        throw new Error(`Route state should have prevented this request: ${url}`);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  assert.equal(currentPath(), "/articles/home-article");
  assert.deepEqual(articleRequests, []);
  assert.match(
    document.querySelector(".content").textContent,
    /The complete article body from Today’s Reading\./,
  );
});

test("Reader still fetches the article when route state has no matching full article", async (t) => {
  const article = {
    id: "direct-article",
    title: "Direct article",
    content: "The article body loaded from the API.",
    highlights: [],
    blocks: [{ id: "direct-block", type: "text", content: "The article body loaded from the API." }],
    sourceMetadata: {},
  };
  const articleRequests = [];

  const { document } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/direct-article", state: { article: { id: "other-article" } } },
    fetchHandler: async (url) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/direct-article") {
        articleRequests.push(url);
        return apiResponse(article);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  assert.match(document.querySelector(".content").textContent, /The article body loaded from the API\./);
  assert.deepEqual(articleRequests, ["/api/articles/direct-article"]);
});

test("Reader preserves long article paragraphs across pages", async (t) => {
  const body = `${"First sentence. Second sentence. ".repeat(120)}END_OF_ARTICLE.`;
  const article = {
    id: "long-article",
    title: "Long article",
    content: body,
    highlights: [],
    blocks: [{ id: "long-block", type: "text", content: body }],
    sourceMetadata: {},
  };

  const { document } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/long-article", state: { article } },
    fetchHandler: async (url) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/long-article") return apiResponse(article);
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  let renderedBody = document.querySelector(".content").textContent;
  assert.match(renderedBody, /First sentence\./);

  let nextPage = document.querySelector('[aria-label="Next page"]');
  while (nextPage && !nextPage.disabled) {
    await act(async () => {
      nextPage.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    renderedBody += document.querySelector(".content").textContent;
    nextPage = document.querySelector('[aria-label="Next page"]');
  }

  assert.match(renderedBody, /END_OF_ARTICLE\./);
});

/* ------------------------------------------------------------------ *
 * New article id binding (A1)
 * ------------------------------------------------------------------ */

test("Saving a new article binds the server id and reuses it on the next save", async (t) => {
  const savedArticle = {
    id: "article-server-1",
    title: "Typed title",
    content: "FRESH BODY",
    highlights: [],
    blocks: [{ id: "fresh-block", type: "text", content: "FRESH BODY" }],
    sourceMetadata: {},
    updated_at: "2026-12-03T00:00:00.000Z",
  };
  const savedPayloads = [];

  const { document, currentPath } = await renderReaderPage(t, {
    initialEntry: "/articles/new",
    fetchHandler: async (url, options = {}) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles" && options.method === "POST") {
        savedPayloads.push(JSON.parse(options.body));
        return apiResponse(savedArticle);
      }
      if (String(url).startsWith("/api/articles/")) {
        throw new Error(`A saved article must not be refetched: ${url}`);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  assert.equal(currentPath(), "/articles/new");

  await typeIntoEditor(document, "FRESH BODY");
  await click(t, document.querySelector(".save-article-button"));
  await settle();

  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].id, null, "the first save has no id yet");
  assert.equal(
    currentPath(),
    "/articles/article-server-1",
    "the route must switch to the server-generated id",
  );

  // Saving again must update the same article rather than create a second one.
  await click(t, document.querySelector('[aria-label="Edit article"]'));
  await settle();
  await click(t, document.querySelector(".save-article-button"));
  await settle();

  assert.equal(savedPayloads.length, 2);
  assert.equal(savedPayloads[1].id, "article-server-1");
  assert.equal(currentPath(), "/articles/article-server-1");
});

test("Editing an existing article keeps saving to that article", async (t) => {
  const article = {
    id: "existing-article",
    title: "Existing",
    content: "ORIGINAL BODY",
    highlights: [],
    blocks: [{ id: "existing-block", type: "text", content: "ORIGINAL BODY" }],
    sourceMetadata: {},
  };
  const savedPayloads = [];

  const { document, currentPath } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/existing-article", state: { article } },
    fetchHandler: async (url, options = {}) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/existing-article") return apiResponse(article);
      if (url === "/api/articles" && options.method === "POST") {
        savedPayloads.push(JSON.parse(options.body));
        return apiResponse(article);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  await click(t, document.querySelector('[aria-label="Edit article"]'));
  await settle();
  await typeIntoEditor(document, "UPDATED BODY");
  await click(t, document.querySelector(".save-article-button"));
  await settle();

  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0].id, "existing-article");
  assert.equal(currentPath(), "/articles/existing-article");
});

/* ------------------------------------------------------------------ *
 * Save failure handling (A2)
 * ------------------------------------------------------------------ */

test("A failed save keeps the draft and the editor open and shows the error", async (t) => {
  const article = {
    id: "failing-article",
    title: "Existing",
    content: "ORIGINAL BODY",
    highlights: [],
    blocks: [{ id: "failing-block", type: "text", content: "ORIGINAL BODY" }],
    sourceMetadata: {},
  };

  const { document } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/failing-article", state: { article } },
    fetchHandler: async (url, options = {}) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/failing-article") return apiResponse(article);
      if (url === "/api/articles" && options.method === "POST") {
        return apiResponse({ error: "Failed to save article." }, 500);
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  const draftKey = DRAFT_KEY("failing-article");
  window.localStorage.setItem(
    draftKey,
    JSON.stringify({
      blocks: [{ type: "text", content: "ORIGINAL BODY" }],
      title: "Existing",
      savedAt: Date.now(),
    }),
  );

  await click(t, document.querySelector('[aria-label="Edit article"]'));
  await settle();
  await typeIntoEditor(document, "EDITED BUT NOT SAVED");
  await click(t, document.querySelector(".save-article-button"));
  await settle();

  const editor = document.querySelector("#article-input");
  assert.ok(editor, "the editor must stay open after a failed save");
  assert.match(editor.textContent, /EDITED BUT NOT SAVED/);

  const error = document.querySelector(".save-error");
  assert.ok(error, "the failure must be shown next to the save controls");
  assert.equal(error.getAttribute("role"), "alert");
  assert.match(error.textContent, /Failed to save article\./);

  assert.notEqual(
    window.localStorage.getItem(draftKey),
    null,
    "a failed save must not clear the draft",
  );
});

test("A successful save clears the draft and collapses the editor", async (t) => {
  const article = {
    id: "saving-article",
    title: "Existing",
    content: "ORIGINAL BODY",
    highlights: [],
    blocks: [{ id: "saving-block", type: "text", content: "ORIGINAL BODY" }],
    sourceMetadata: {},
  };

  const { document } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/saving-article", state: { article } },
    fetchHandler: async (url, options = {}) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/saving-article") return apiResponse(article);
      if (url === "/api/articles" && options.method === "POST") {
        return apiResponse({ ...article, content: "SAVED BODY" });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  const draftKey = DRAFT_KEY("saving-article");
  window.localStorage.setItem(
    draftKey,
    JSON.stringify({
      blocks: [{ type: "text", content: "ORIGINAL BODY" }],
      title: "Existing",
      savedAt: Date.now(),
    }),
  );

  await click(t, document.querySelector('[aria-label="Edit article"]'));
  await settle();
  await typeIntoEditor(document, "SAVED BODY");
  await click(t, document.querySelector(".save-article-button"));
  await settle();

  assert.equal(
    window.localStorage.getItem(draftKey),
    null,
    "a successful save must clear the draft",
  );
  assert.equal(
    document.querySelector("#article-input"),
    null,
    "a successful save must collapse the editor",
  );
  assert.equal(document.querySelector(".save-error"), null);
});

/* ------------------------------------------------------------------ *
 * Draft base version after a save (B1 / P2-05)
 * ------------------------------------------------------------------ */

test("A draft written after a save is based on the saved version", async (t) => {
  const article = {
    id: "rebased-article",
    title: "Rebased",
    content: "ORIGINAL BODY",
    highlights: [],
    blocks: [{ id: "rebased-block", type: "text", content: "ORIGINAL BODY" }],
    sourceMetadata: {},
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  const savedVersion = "2026-12-03T01:00:00.000Z";

  const { document } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/rebased-article", state: { article } },
    fetchHandler: async (url, options = {}) => {
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      if (url === "/api/articles/rebased-article") return apiResponse(article);
      if (url === "/api/articles" && options.method === "POST") {
        return apiResponse({ ...article, content: "SAVED BODY", updated_at: savedVersion });
      }
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  await click(t, document.querySelector('[aria-label="Edit article"]'));
  await settle();
  await typeIntoEditor(document, "SAVED BODY");
  await click(t, document.querySelector(".save-article-button"));
  await settle();

  // Edit again after the save: the new draft belongs to the saved version.
  await click(t, document.querySelector('[aria-label="Edit article"]'));
  await settle();
  await typeIntoEditor(document, "EDITED AFTER SAVE");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1600));
  });

  const draft = JSON.parse(window.localStorage.getItem(DRAFT_KEY("rebased-article")) || "null");
  assert.ok(draft, "editing after a save must still produce a draft");
  assert.equal(
    draft.baseUpdatedAt,
    savedVersion,
    "the draft must be based on the version the server just wrote",
  );
});

/* ------------------------------------------------------------------ *
 * Eudic sync permission (B2 / P2-04)
 * ------------------------------------------------------------------ */

/**
 * Drive the real lookup → save → sync path. jsdom has no layout engine, so the
 * caret lookup the reader uses for hit-testing is stubbed to point at the first
 * rendered word; everything after that is the production code path.
 */
async function saveFirstWordWithRole(t, role) {
  const article = {
    id: "word-article",
    title: "Word article",
    content: "Alpha beta gamma.",
    highlights: [],
    blocks: [{ id: "word-block", type: "text", content: "Alpha beta gamma." }],
    sourceMetadata: {},
  };

  const axiosRequests = [];
  const axios = (await import("axios")).default;
  const originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    const url = String(config.url || "");
    axiosRequests.push(`${String(config.method).toUpperCase()} ${url}`);
    if (url.startsWith("/api/dictionary/")) {
      return {
        data: {
          found: true,
          word: "Alpha",
          definition: "the first letter of the Greek alphabet",
          partOfSpeech: "noun",
        },
        status: 200,
        statusText: "OK",
        headers: {},
        config,
      };
    }
    if (url === "/api/eudic/vocabulary") {
      return { data: { ok: true }, status: 201, statusText: "Created", headers: {}, config };
    }
    throw new Error(`Unexpected request through axios: ${url}`);
  };
  t.after(() => {
    axios.defaults.adapter = originalAdapter;
  });

  const { document } = await renderReaderPage(t, {
    initialEntry: { pathname: "/articles/word-article", state: { article } },
    props: { role },
    setupDom(domDocument) {
      domDocument.caretRangeFromPoint = () => {
        const word = domDocument.querySelector(".word");
        const range = domDocument.createRange();
        range.setStart(word.firstChild, 1);
        range.collapse(true);
        return range;
      };
    },
    fetchHandler: async (url, options = {}) => {
      if (String(url).startsWith("/api/vocabulary/check/")) {
        return apiResponse({ saved: false });
      }
      if (url === "/api/vocabulary" && options.method === "POST") {
        return apiResponse({ word: "Alpha", definition: "the first letter of the Greek alphabet" });
      }
      if (url === "/api/articles/word-article") return apiResponse(article);
      if (String(url).startsWith("/api/vocabulary")) return apiResponse({ items: [] });
      throw new Error(`Unexpected request: ${url}`);
    },
  });

  await click(t, document.querySelector(".word"));
  await settle(4);

  const saveButton = document.querySelector(".dictionary-save");
  assert.ok(saveButton, "looking up a word must offer the save action");

  await click(t, saveButton);
  await settle(4);

  return { document, axiosRequests };
}

test("An administrator saves the word without touching Eudic", async (t) => {
  const { document, axiosRequests } = await saveFirstWordWithRole(t, "administrator");

  assert.deepEqual(
    axiosRequests.filter((request) => request.includes("/api/eudic/")),
    [],
    "administrator must not reach the Eudic endpoint",
  );
  assert.equal(
    document.querySelector(".sync-message").textContent.trim(),
    "Saved to Vocabulary.",
  );
});

test("A regular user saves the word without touching Eudic", async (t) => {
  const { document, axiosRequests } = await saveFirstWordWithRole(t, "user");

  assert.deepEqual(
    axiosRequests.filter((request) => request.includes("/api/eudic/")),
    [],
    "no role may reach the Eudic endpoint",
  );
  assert.equal(
    document.querySelector(".sync-message").textContent.trim(),
    "Saved to Vocabulary.",
  );
});

test("The retired 'admin' string no longer unlocks the Eudic sync", async (t) => {
  const { document, axiosRequests } = await saveFirstWordWithRole(t, "admin");

  assert.deepEqual(
    axiosRequests.filter((request) => request.includes("/api/eudic/")),
    [],
    "'admin' is not a role in this system and must not grant the sync",
  );
  assert.equal(
    document.querySelector(".sync-message").textContent.trim(),
    "Saved to Vocabulary.",
  );
});
