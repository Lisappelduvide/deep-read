import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

/**
 * App-level permission verification through the real authentication entry and
 * the real AppRoutes effects. No permission logic is reimplemented here: every
 * assertion observes requests or components produced by src/App.jsx itself.
 */

let viteServer;
let React;
let createRoot;
let MemoryRouter;
let App;
let AppRoutes;
let clearArticleListCache;
let clearVocabularyCache;

before(async () => {
  viteServer = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
    // Keep React in the Node module graph so SSR-loaded App.jsx and the
    // renderer share one React instance.
    ssr: {
      external: [
        "react",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "react-dom",
        "react-dom/client",
        "react-router-dom",
      ],
    },
    plugins: [
      {
        name: "app-access-react-bridge",
        resolveId(id) {
          if (id === "virtual:app-access-react") return "\0virtual:app-access-react";
          return null;
        },
        load(id) {
          if (id !== "\0virtual:app-access-react") return null;
          return [
            'import * as React from "react";',
            'import { createRoot } from "react-dom/client";',
            'import { MemoryRouter } from "react-router-dom";',
            "export { React, createRoot, MemoryRouter };",
          ].join("\n");
        },
      },
    ],
  });

  // React, the renderer and React Router must come from the same Vite SSR
  // module graph as App.jsx; mixing Node-resolved React with SSR-loaded
  // components produces two React instances and an invalid-hook-call error.
  ({ React, createRoot, MemoryRouter } = await viteServer.ssrLoadModule(
    "virtual:app-access-react",
  ));
  ({ default: App, AppRoutes } = await viteServer.ssrLoadModule("/src/App.jsx"));
  ({ clearArticleListCache } = await viteServer.ssrLoadModule(
    "/src/api/articles.js",
  ));
  ({ clearVocabularyCache } = await viteServer.ssrLoadModule(
    "/src/api/vocabulary.js",
  ));
});

after(async () => {
  await viteServer.close();
});

function apiResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function makeFetch({ role, includeRole, calls }) {
  return async (url, options = {}) => {
    const path = String(url).split("?")[0];
    calls.push({ url: String(url), method: options.method || "GET" });

    if (path === "/api/auth/me") {
      const body = { userId: 7, username: "tester" };
      if (includeRole) body.role = role;
      return apiResponse(body, 200);
    }
    if (path === "/api/auth/login") {
      return apiResponse({ userId: 7, username: "tester", role: role || "" }, 200);
    }
    if (path === "/api/auth/logout") {
      return apiResponse({ ok: true }, 200);
    }
    if (path === "/api/articles") {
      return apiResponse({
        items: [],
        total: 0,
        allTotal: 0,
        untaggedTotal: 0,
        page: 1,
        limit: 100,
        totalPages: 1,
      });
    }
    if (path.startsWith("/api/articles/")) {
      return apiResponse({
        id: path.split("/").pop(),
        title: "",
        content: "",
        highlights: [],
        blocks: [],
        tags: [],
        updatedAt: new Date(0).toISOString(),
      });
    }
    if (path === "/api/vocabulary") {
      return apiResponse({ items: [], total: 0, page: 1, limit: 4, totalPages: 1 });
    }
    if (path === "/api/admin/overview") {
      return apiResponse({
        stats: { totalUsers: 0, activeUsers: 0, disabledUsers: 0, guestUsers: 0 },
        recentUsers: [],
      });
    }
    if (path === "/api/admin/users") return apiResponse([]);
    return apiResponse({}, 200);
  };
}

function readingCalls(calls) {
  return calls
    .map(({ url }) => url.split("?")[0])
    .filter(
      (path) =>
        path === "/api/articles" ||
        path === "/api/vocabulary" ||
        path.startsWith("/api/articles/"),
    );
}

async function settle(react, rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await react.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function createHarness(t, { role = "user", includeRole = true, path = "/" } = {}) {
  const calls = [];
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: `http://localhost${path}`,
    pretendToBeVisual: true,
  });
  const keys = [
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
    "fetch",
  ];
  const originals = keys.map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.Node = dom.window.Node;
  globalThis.Event = dom.window.Event;
  globalThis.MouseEvent = dom.window.MouseEvent;
  globalThis.FileReader = dom.window.FileReader;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = makeFetch({ role, includeRole, calls });
  dom.window.scrollTo = () => {};

  clearArticleListCache();
  clearVocabularyCache();

  const root = createRoot(document.getElementById("root"));

  t.after(async () => {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  return { React, App, AppRoutes, MemoryRouter, root, dom, calls };
}

async function renderApp(harness) {
  await harness.React.act(async () => {
    harness.root.render(harness.React.createElement(harness.App));
  });
  await settle(harness.React);
}

async function renderAppRoutes(harness, role, path = "/") {
  await harness.React.act(async () => {
    harness.root.render(
      harness.React.createElement(
        harness.MemoryRouter,
        { initialEntries: [path] },
        harness.React.createElement(harness.AppRoutes, {
          role,
          authenticated: true,
          username: "tester",
          onLogout() {},
        }),
      ),
    );
  });
  await settle(harness.React);
}

test("real App with administrator role mounts admin home and loads no reading data", async (t) => {
  const harness = await createHarness(t, { role: "administrator" });
  await renderApp(harness);

  assert.deepEqual(readingCalls(harness.calls), []);
  assert.ok(document.querySelector(".administrator-home"));
  assert.ok(!document.querySelector(".home-page"));
  assert.ok(
    harness.calls.some(({ url }) => url.startsWith("/api/admin/overview")),
    "administrator home should still load its own overview",
  );
});

for (const role of ["user", "guest"]) {
  test(`real App with ${role} role loads reading data`, async (t) => {
    const harness = await createHarness(t, { role });
    await renderApp(harness);

    const reads = readingCalls(harness.calls);
    assert.ok(reads.includes("/api/articles"), "article list should load");
    assert.ok(reads.includes("/api/vocabulary"), "vocabulary should load");
    assert.ok(document.querySelector(".home-page"));
    assert.ok(!document.querySelector(".access-denied"));
  });
}

test("real App with 200 response missing role shows denial screen and mounts no data page", async (t) => {
  const harness = await createHarness(t, { includeRole: false });
  await renderApp(harness);

  assert.ok(document.querySelector(".access-denied"));
  assert.ok(!document.querySelector(".home-page"));
  assert.ok(!document.querySelector(".administrator-home"));
  assert.ok(!document.querySelector(".app-nav"));
  assert.deepEqual(readingCalls(harness.calls), []);
});

test("real App with missing role at article detail path never requests article detail", async (t) => {
  const harness = await createHarness(t, {
    includeRole: false,
    path: "/articles/abc",
  });
  await renderApp(harness);

  assert.ok(document.querySelector(".access-denied"));
  assert.ok(
    !harness.calls.some(({ url }) => url.split("?")[0] === "/api/articles/abc"),
    "article detail must not be fetched for a missing role",
  );
  assert.deepEqual(readingCalls(harness.calls), []);
});

test("real App with empty-string role is rejected without reading data", async (t) => {
  const harness = await createHarness(t, { role: "", includeRole: true });
  await renderApp(harness);

  assert.ok(document.querySelector(".access-denied"));
  assert.deepEqual(readingCalls(harness.calls), []);
});

test("unknown role has no navigation entry to prefetch articles", async (t) => {
  const harness = await createHarness(t, { role: "hacker" });
  await renderApp(harness);

  assert.ok(document.querySelector(".access-denied"));
  assert.equal(document.querySelector('a[href="/articles"]'), null);
  const before = readingCalls(harness.calls).length;
  await harness.React.act(async () => {
    document.body.dispatchEvent(
      new harness.dom.window.MouseEvent("mouseover", { bubbles: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(readingCalls(harness.calls).length, before);
});

test("denial-screen logout clears authentication and returns to the login screen", async (t) => {
  const harness = await createHarness(t, { includeRole: false });
  await renderApp(harness);

  const button = document.querySelector(".access-denied button");
  assert.ok(button, "denial screen must expose a logout button");
  await harness.React.act(async () => {
    button.dispatchEvent(
      new harness.dom.window.MouseEvent("click", { bubbles: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await settle(harness.React);

  assert.ok(
    document.querySelector("form.auth-form input[autocomplete='username']"),
    "login screen should be visible after logout",
  );
  assert.ok(!document.querySelector(".access-denied"));
  assert.equal(harness.dom.window.location.pathname, "/");
  assert.ok(
    harness.calls.some(
      ({ url, method }) => url === "/api/auth/logout" && method === "POST",
    ),
  );
  assert.deepEqual(readingCalls(harness.calls), []);
});

async function checkAppRoutesWhitelist(t, role, expectReading) {
  const harness = await createHarness(t, { role });
  await renderAppRoutes(harness, role, "/");

  const reads = readingCalls(harness.calls);
  if (expectReading) {
    assert.ok(reads.includes("/api/articles"), `${role} should load articles`);
    assert.ok(reads.includes("/api/vocabulary"), `${role} should load vocabulary`);
  } else {
    assert.deepEqual(
      reads,
      [],
      `${JSON.stringify(role)} must be blocked by the effect whitelist`,
    );
  }
}

test("AppRoutes effect whitelist: administrator issues no reading request", async (t) => {
  await checkAppRoutesWhitelist(t, "administrator", false);
});

test("AppRoutes effect whitelist: user keeps reading requests", async (t) => {
  await checkAppRoutesWhitelist(t, "user", true);
});

test("AppRoutes effect whitelist: guest keeps reading requests", async (t) => {
  await checkAppRoutesWhitelist(t, "guest", true);
});

test("AppRoutes effect whitelist: unknown role issues no reading request", async (t) => {
  await checkAppRoutesWhitelist(t, "unknown", false);
});

test("AppRoutes effect whitelist: empty role issues no reading request", async (t) => {
  await checkAppRoutesWhitelist(t, "", false);
});
