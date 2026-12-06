import { useCallback, useEffect, useRef } from "react";
import {
  accountStorageKey,
  safeGetItem,
  safeSetItem,
  safeRemoveItem,
} from "../utils/storage";

const PREFIX = "deep-read-draft";
const SAVE_DEBOUNCE = 1500;

/**
 * Storage key for a draft.
 *
 * An existing article is keyed by its id. A new article has no id yet, so it is
 * keyed by a single constant. The previous implementation derived the key from
 * a per-mount random id, which meant a draft was written under a key that no
 * later mount could ever compute again — the draft existed but was unreachable.
 *
 * The account prefix added by accountStorageKey keeps drafts of different
 * accounts (and of the separate admin/guest databases) apart.
 */
export function draftStorageKey(articleId) {
  return accountStorageKey(
    articleId ? `${PREFIX}-${articleId}` : `${PREFIX}-new`
  );
}

/**
 * A draft is only valid for the article version it was written against.
 *
 * Comparing the base version recorded in the draft with the version currently
 * on the server is a pure equality check, so it cannot be defeated by clock
 * skew between the browser and the server the way a savedAt vs updated_at
 * comparison can. When either side is unknown the caller falls back to
 * comparing the draft content with the content on screen.
 */
export function isDraftStale(draft, articleUpdatedAt) {
  if (!draft || !draft.savedAt) return true;
  const base = draft.baseUpdatedAt;
  if (!base || !articleUpdatedAt) return false;
  return String(base) !== String(articleUpdatedAt);
}

/**
 * Remove drafts written by the old random-temp-key code. Those keys can never
 * be computed again, so the entries are dead weight in localStorage.
 */
export function clearLegacyDrafts() {
  const prefix = accountStorageKey(`${PREFIX}-temp-`);
  const stale = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.startsWith(prefix)) stale.push(key);
    }
  } catch {
    return 0;
  }
  stale.forEach((key) => safeRemoveItem(key));
  return stale.length;
}

export default function useDraft(articleId) {
  // The key must follow the current article id, but callbacks are created once;
  // a ref keeps them reading the latest value without re-creating the closures.
  const articleIdRef = useRef(articleId);
  articleIdRef.current = articleId;

  // Only the newest payload is ever kept, so a queued write can never land
  // after a newer one.
  const pendingRef = useRef(null);
  const timerRef = useRef(null);

  const getKey = useCallback(() => draftStorageKey(articleIdRef.current), []);

  const writePending = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return false;
    return safeSetItem(
      getKey(),
      JSON.stringify({ ...pending, savedAt: Date.now() })
    );
  }, [getKey]);

  /** Read the draft for the current article. Returns null when there is none. */
  const readDraft = useCallback(() => {
    try {
      const raw = safeGetItem(getKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.savedAt) return parsed;
      return null;
    } catch {
      return null;
    }
  }, [getKey]);

  /** Debounced write of blocks, title, source metadata and the base version. */
  const saveDraft = useCallback(
    (blocks, title, sourceMetadata, baseUpdatedAt) => {
      pendingRef.current = {
        blocks,
        title,
        sourceMetadata,
        baseUpdatedAt: baseUpdatedAt || null,
      };
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        writePending();
      }, SAVE_DEBOUNCE);
    },
    [writePending]
  );

  /** Write a queued draft immediately (used before the editor goes away). */
  const flushDraft = useCallback(() => {
    if (!timerRef.current) return false;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    return writePending();
  }, [writePending]);

  /**
   * Remove the draft for the current article. Dropping the queued payload is
   * part of clearing: otherwise a timer scheduled a moment before the clear
   * would write the draft back after it had been removed.
   */
  const clearDraft = useCallback(() => {
    clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current = null;
    safeRemoveItem(getKey());
    // Legacy broken key from older code
    safeRemoveItem(accountStorageKey(`${PREFIX}-null`));
  }, [getKey]);

  // Unmounting (route change, navigating away, closing the editor) must not
  // throw away the last edits: flush whatever is still queued.
  useEffect(() => {
    return () => {
      flushDraft();
    };
  }, [flushDraft]);

  return { readDraft, saveDraft, flushDraft, clearDraft };
}
