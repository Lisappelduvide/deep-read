import assert from "node:assert/strict";
import { act, createElement, useRef } from "react";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import {
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { createRoot } from "react-dom/client";
import {
  FORBIDDEN_PATH,
  getNavigationItems,
  getRoleRedirect,
  isReadingRole,
  isValidAppRole,
  USER_MANAGEMENT_PATH,
} from "./access.js";

/**
 * Route guard behaviour driven through React Router, not just assertions on
 * getRoleRedirect's return value. GuardedRoutes mirrors App.jsx: every render
 * asks the real guard for a redirect and mounts <Navigate replace /> when one
 * is returned. LocationProbe reports where the router actually settled.
 */

const READING_PATHS = [
  "/articles",
  "/articles/new",
  "/articles/abc",
  "/vocabulary",
  "/highlight",
  "/about",
];

const ALL_PATHS = ["/", USER_MANAGEMENT_PATH, FORBIDDEN_PATH, ...READING_PATHS];

async function createHarness(t) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const keys = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"];
  const originals = keys.map((key) => [
    key,
    Object.getOwnPropertyDescriptor(globalThis, key),
  ]);
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: dom.window.navigator,
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  function LocationProbe() {
    return createElement("div", { id: "path" }, useLocation().pathname);
  }

  function GuardedRoutes({ role }) {
    const location = useLocation();
    const redirects = useRef(0);
    const redirect = getRoleRedirect(role, location.pathname);
    if (redirect) {
      redirects.current += 1;
      // A guard that redirects to its own target would loop forever in the
      // real app; surface it as a visible failure instead of hanging the test.
      if (redirects.current > 8) {
        return createElement("div", { id: "path" }, "REDIRECT_LOOP");
      }
      return createElement(Navigate, { to: redirect, replace: true });
    }
    return createElement(
      Routes,
      null,
      ...ALL_PATHS.map((path) =>
        createElement(Route, {
          key: path,
          path,
          element: createElement("div", { className: "page" }, path),
        }),
      ),
    );
  }

  const root = createRoot(document.getElementById("root"));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  return async function visit(role, initialPath) {
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          {
            key: `${String(role)}-${initialPath}`,
            initialEntries: [initialPath],
          },
          createElement(LocationProbe),
          createElement(GuardedRoutes, { role }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return document.getElementById("path").textContent;
  };
}

test("administrator can reach only management pages", async (t) => {
  const visit = await createHarness(t);

  assert.equal(await visit("administrator", "/"), "/");
  assert.equal(
    await visit("administrator", USER_MANAGEMENT_PATH),
    USER_MANAGEMENT_PATH,
  );
  for (const path of READING_PATHS) {
    assert.equal(
      await visit("administrator", path),
      "/",
      `administrator must be redirected away from ${path}`,
    );
  }
});

test("regular user keeps existing reading access and cannot reach admin", async (t) => {
  const visit = await createHarness(t);

  for (const path of ["/", ...READING_PATHS]) {
    assert.equal(await visit("user", path), path, `user must keep ${path}`);
  }
  assert.equal(await visit("user", USER_MANAGEMENT_PATH), "/");
});

test("guest keeps existing reading access and cannot reach admin", async (t) => {
  const visit = await createHarness(t);

  for (const path of ["/", ...READING_PATHS]) {
    assert.equal(await visit("guest", path), path, `guest must keep ${path}`);
  }
  assert.equal(await visit("guest", USER_MANAGEMENT_PATH), "/");
});

test("unknown and missing roles are rejected to /forbidden without a redirect loop", async (t) => {
  const visit = await createHarness(t);

  for (const role of ["hacker", "Admin", "", undefined, null, 0, {}]) {
    for (const path of ["/", USER_MANAGEMENT_PATH, ...READING_PATHS]) {
      assert.equal(
        await visit(role, path),
        FORBIDDEN_PATH,
        `${JSON.stringify(role)} must be rejected from ${path}`,
      );
    }
    assert.equal(
      await visit(role, FORBIDDEN_PATH),
      FORBIDDEN_PATH,
      "/forbidden must be reachable without a redirect loop",
    );
  }
});

test("navigation menu exposes entries only to recognised roles", () => {
  const adminPaths = getNavigationItems("administrator").map((item) => item.path);
  assert.deepEqual(adminPaths, ["/", USER_MANAGEMENT_PATH]);

  for (const role of ["user", "guest"]) {
    const paths = getNavigationItems(role).map((item) => item.path);
    assert.ok(paths.includes("/articles"), `${String(role)} must keep reading nav`);
    assert.ok(
      !paths.includes(USER_MANAGEMENT_PATH),
      `${String(role)} must not see management nav`,
    );
  }

  for (const role of ["unknown", "", undefined, null, 0, {}]) {
    assert.deepEqual(
      getNavigationItems(role),
      [],
      `${JSON.stringify(role)} must not see any navigation entry`,
    );
  }
});

test("role helpers use strict whitelists with no implicit default", () => {
  for (const role of ["user", "guest"]) {
    assert.equal(isReadingRole(role), true, `${role} must be a reading role`);
    assert.equal(isValidAppRole(role), true, `${role} must be a valid app role`);
  }

  assert.equal(isReadingRole("administrator"), false);
  assert.equal(isValidAppRole("administrator"), true);

  for (const role of ["", "admin", "Administrator", undefined, null, 0, {}]) {
    assert.equal(isReadingRole(role), false, `${JSON.stringify(role)} must not read`);
    assert.equal(isValidAppRole(role), false, `${JSON.stringify(role)} must be invalid`);
    assert.equal(getRoleRedirect(role, "/"), FORBIDDEN_PATH);
    assert.equal(getRoleRedirect(role, FORBIDDEN_PATH), null);
  }
});
