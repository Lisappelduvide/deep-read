import assert from "node:assert/strict";
import { act, createElement } from "react";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

/**
 * Draft persistence and recovery (phase 04 batch B1 / P2-05).
 *
 * These tests drive the real ArticleInput through jsdom so that the draft hook,
 * the restore prompt and the save callbacks are exercised together, the same
 * way the editor is wired in the app.
 */

const NEW_DRAFT_KEY = "deepread:account:unavailable:unavailable:deep-read-draft-new";

function draftKeyFor(articleId) {
  return `deepread:account:unavailable:unavailable:deep-read-draft-${articleId}`;
}

function seedDraft(key, payload) {
  window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), ...payload }));
}

function readDraft(key) {
  const raw = window.localStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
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

async function click(element) {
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

async function createHarness(t) {
  const server = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: "custom",
  });
  t.after(() => server.close());

  const { default: ArticleInput } = await server.ssrLoadModule(
    "/src/components/article/ArticleInput.jsx",
  );
  const { setStorageAccount } = await server.ssrLoadModule("/src/utils/storage.js");

  const watchedGlobals = [
    "window",
    "document",
    "navigator",
    "localStorage",
    "requestAnimationFrame",
    "Node",
    "Event",
    "MouseEvent",
    "IS_REACT_ACT_ENVIRONMENT",
  ];
  const originalGlobals = watchedGlobals.map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);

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
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const { MemoryRouter } = await import("react-router-dom");
  const { createRoot } = await import("react-dom/client");

  const defaults = {
    title: "",
    article: "",
    sourceMetadata: undefined,
    onSourceMetadataChange() {},
    articleId: null,
    articleLoading: false,
    articleUpdatedAt: "",
    blocks: [],
    onTitleChange() {},
    onArticleChange() {},
    onBlocksChange() {},
    onSave: async () => {},
    onNewArticle() {},
    onBackToArticles() {},
    saveMessage: "",
    forceExpanded: true,
  };

  let root = null;

  async function mount(props = {}) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const element = createElement(
      MemoryRouter,
      { initialEntries: [props.pathname || "/articles/new"] },
      createElement(ArticleInput, { ...defaults, ...props }),
    );
    await act(async () => {
      root.render(element);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
  }

  async function unmount() {
    if (!root) return;
    const current = root;
    root = null;
    await act(async () => current.unmount());
  }

  t.after(async () => {
    await unmount();
    dom.window.close();
    for (const [key, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  return { document, mount, unmount, setStorageAccount };
}

/* ------------------------------------------------------------------ *
 * Automatic persistence
 * ------------------------------------------------------------------ */

test("Typing in a new article writes a draft under a stable key", async (t) => {
  const { document, mount } = await createHarness(t);
  await mount();

  await typeIntoEditor(document, "DRAFTED BODY");
  // The draft write is debounced by 1500 ms after the 300 ms input debounce.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1600));
  });

  const draft = readDraft(NEW_DRAFT_KEY);
  assert.ok(draft, "a draft must be stored under the stable new-article key");
  assert.equal(draft.blocks[0].content, "DRAFTED BODY");
});

test("Unmounting flushes a draft that has not been written yet", async (t) => {
  const { document, mount, unmount } = await createHarness(t);
  await mount();

  await typeIntoEditor(document, "TYPED THEN LEFT");
  assert.equal(
    window.localStorage.getItem(NEW_DRAFT_KEY),
    null,
    "the debounce window must still be open at this point",
  );

  await unmount();

  const draft = readDraft(NEW_DRAFT_KEY);
  assert.ok(draft, "leaving the editor must not throw the last edits away");
  assert.equal(draft.blocks[0].content, "TYPED THEN LEFT");
});

test("Blank content does not create a draft", async (t) => {
  const { document, mount } = await createHarness(t);
  await mount();

  await typeIntoEditor(document, "   ");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1600));
  });

  assert.equal(
    window.localStorage.getItem(NEW_DRAFT_KEY),
    null,
    "whitespace-only content must not be persisted",
  );
});

/* ------------------------------------------------------------------ *
 * Recovery
 * ------------------------------------------------------------------ */

test("A stored draft is offered and restores the body and the title", async (t) => {
  const { document, mount } = await createHarness(t);
  const titles = [];

  seedDraft(NEW_DRAFT_KEY, {
    blocks: [{ type: "text", content: "RECOVERED BODY" }],
    title: "Recovered title",
    sourceMetadata: { sourceName: "", sourceUrl: "", sourceAuthor: "", sourcePublishedAt: "" },
  });

  await mount({ onTitleChange: (value) => titles.push(value) });

  const banner = document.querySelector(".draft-restore-banner");
  assert.ok(banner, "an existing draft must be announced, not silently applied");
  assert.match(banner.textContent, /Unsaved draft found/);

  await click(document.querySelector(".draft-restore-actions .primary-button"));
  await settle();

  assert.match(document.querySelector("#article-input").textContent, /RECOVERED BODY/);
  assert.deepEqual(titles, ["Recovered title"]);
  assert.equal(document.querySelector(".draft-restore-banner"), null);
});

test("Discarding a draft removes it so it cannot come back", async (t) => {
  const { document, mount } = await createHarness(t);

  seedDraft(NEW_DRAFT_KEY, {
    blocks: [{ type: "text", content: "STALE BODY" }],
    title: "",
  });

  await mount();
  assert.ok(document.querySelector(".draft-restore-banner"));

  await click(document.querySelector(".draft-restore-actions .secondary-button"));
  await settle();

  assert.equal(document.querySelector(".draft-restore-banner"), null);
  assert.equal(
    window.localStorage.getItem(NEW_DRAFT_KEY),
    null,
    "a discarded draft must not be offered again",
  );
});

test("A draft written against an older article version is dropped, not offered", async (t) => {
  const { document, mount } = await createHarness(t);
  const article = {
    id: "versioned-article",
    title: "Versioned",
    content: "SERVER BODY",
    blocks: [{ type: "text", content: "SERVER BODY" }],
  };

  seedDraft(draftKeyFor("versioned-article"), {
    blocks: [{ type: "text", content: "OLD LOCAL BODY" }],
    title: "Versioned",
    baseUpdatedAt: "2026-01-01T00:00:00.000Z",
  });

  await mount({
    pathname: "/articles/versioned-article",
    articleId: "versioned-article",
    article: article.content,
    title: article.title,
    blocks: article.blocks,
    articleUpdatedAt: "2026-02-02T00:00:00.000Z",
  });

  assert.equal(
    document.querySelector(".draft-restore-banner"),
    null,
    "a draft that predates the server copy must not be offered",
  );
  assert.equal(
    window.localStorage.getItem(draftKeyFor("versioned-article")),
    null,
    "an unusable draft must be cleaned up",
  );
});

test("A draft identical to the loaded article is not offered", async (t) => {
  const { document, mount } = await createHarness(t);
  const blocks = [{ type: "text", content: "SERVER BODY" }];

  seedDraft(draftKeyFor("same-article"), { blocks, title: "Same" });

  await mount({
    pathname: "/articles/same-article",
    articleId: "same-article",
    article: "SERVER BODY",
    title: "Same",
    blocks,
    articleUpdatedAt: "2026-02-02T00:00:00.000Z",
  });

  assert.equal(document.querySelector(".draft-restore-banner"), null);
  assert.equal(window.localStorage.getItem(draftKeyFor("same-article")), null);

  // A freshly loaded article is not an edit: nothing may be written back.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1600));
  });
  assert.equal(
    window.localStorage.getItem(draftKeyFor("same-article")),
    null,
    "loading an article must not manufacture a draft",
  );
});

/* ------------------------------------------------------------------ *
 * Isolation and the A2 interaction
 * ------------------------------------------------------------------ */

test("Drafts of different accounts never mix", async (t) => {
  const { document, mount, unmount, setStorageAccount } = await createHarness(t);

  setStorageAccount(1, "user");
  await mount();
  await typeIntoEditor(document, "ACCOUNT ONE BODY");
  await unmount();

  assert.ok(
    window.localStorage.getItem("deepread:account:admin:1:deep-read-draft-new"),
    "account 1 must own its draft",
  );

  setStorageAccount(2, "user");
  await mount();

  assert.equal(
    document.querySelector(".draft-restore-banner"),
    null,
    "account 2 must not be offered account 1's draft",
  );
  assert.match(document.querySelector("#article-input").textContent, /^$/);
});

test("Content typed before a failed save can be recovered afterwards", async (t) => {
  const { document, mount, unmount } = await createHarness(t);

  await mount({
    onSave: async () => {
      throw new Error("Failed to save article.");
    },
  });

  await typeIntoEditor(document, "EDITED BUT NOT SAVED");
  await click(document.querySelector(".save-article-button"));
  await settle();

  // The failed save must leave the editor and the content in place (batch A2).
  assert.match(document.querySelector("#article-input").textContent, /EDITED BUT NOT SAVED/);
  assert.ok(document.querySelector(".save-error"));

  await unmount();
  await mount();

  const banner = document.querySelector(".draft-restore-banner");
  assert.ok(banner, "the unsaved work must be offered after coming back");
  await click(document.querySelector(".draft-restore-actions .primary-button"));
  await settle();

  assert.match(
    document.querySelector("#article-input").textContent,
    /EDITED BUT NOT SAVED/,
    "the recovered body must match what the user had typed",
  );
});
