import assert from "node:assert/strict";
import { test } from "node:test";

import { canSyncVocabularyToEudic } from "./access.js";

/**
 * Eudic sync permission (phase 04 batch B2 / P2-04, then permission decision).
 *
 * The guard used to compare the role with "admin", which never existed in this
 * system (the account table only allows "user" and "administrator"; guests are a
 * separate identity). That comparison was true for every real role, so the
 * Eudic branch was offered to everyone. Product decision now disables the sync
 * entirely: no role, including administrator, may push to Eudic.
 */

test("No role may sync vocabulary to Eudic", () => {
  for (const role of ["administrator", "user", "guest", "admin"]) {
    assert.equal(
      canSyncVocabularyToEudic(role),
      false,
      `role ${JSON.stringify(role)} must not be allowed to sync`,
    );
  }
});

test("A missing or malformed role falls back to no privilege", () => {
  for (const role of [undefined, null, "", "Administrator", 0, {}]) {
    assert.equal(
      canSyncVocabularyToEudic(role),
      false,
      `role ${JSON.stringify(role)} must not be allowed to sync`,
    );
  }
});
