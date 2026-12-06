import { useEffect, useRef, useState } from "react";
import { uploadArticleImage, uploadArticleImageFromUrl } from "../../api/articles";
import { normalizeSourceMetadata } from "../../api/normalize";
import { initialEditorBlocks, editorSourceSignature } from "./article-editor-draft";
import useDraft, { clearLegacyDrafts, isDraftStale } from "../../hooks/useDraft";
import "./article-editor.css";
import { useLocation } from "react-router-dom";
import { accountStorageKey, safeGetItem, safeSetItem } from "../../utils/storage";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  FilePlus2,
  FileText,
  Pencil,
  Save,
  Upload,
} from "lucide-react";
import Tooltip from "../ui/Tooltip";

const EMPTY_SOURCE_METADATA = normalizeSourceMetadata();

export default function ArticleInput({
  title,
  article,
  sourceMetadata = EMPTY_SOURCE_METADATA,
  onSourceMetadataChange,
  articleId,
  articleLoading = false,
  articleUpdatedAt = "",
  blocks: propsBlocks,
  onTitleChange,
  onArticleChange,
  onBlocksChange,
  onSave,
  onNewArticle,
  onBackToArticles,
  saveMessage,
  forceExpanded = false,
}) {
  // View mode is per-article. New articles default to edit mode.
  const [isCollapsed, setIsCollapsed] = useState(() => {
    // forceExpanded prop overrides everything (used when ReaderPage explicitly enters edit mode)
    if (forceExpanded) return false;
    if (!articleId) return false; // new article -> edit mode
    try {
      const saved = safeGetItem(accountStorageKey(`reader-view-mode:${articleId}`));
      if (saved !== null) {
        return JSON.parse(saved);
      }
    } catch {}
    return true; // existing article -> reading mode
  });
  const [blocks, setBlocks] = useState(() =>
    initialEditorBlocks(article, propsBlocks)
  );


  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const editorRef = useRef(null);
  const inputTimer = useRef(null);
  const isComposing = useRef(false);
  const initializedRef = useRef(false);
  const selectedImageEl = useRef(null);
  const isReplacingRef = useRef(false);
  const checkedIdsRef = useRef(new Set());
  const lastRenderedArticleIdRef = useRef(null);
  // Content signature the editor was opened with. Used to tell "the user has
  // unsaved changes" apart from "the article was just loaded".
  const initialSignatureRef = useRef("");
  // Set as soon as the user touches the editor, so a restore prompt never
  // replaces input that is already on screen.
  const userEditedRef = useRef(false);

  const location = useLocation();

  const isCreatePage = location.pathname === "/articles/new";

  /* ---------- helpers ---------- */

  function blocksToText(blks) {
    return (blks || [])
      .filter((b) => b.type === "text")
      .map((b) => b.content || "")
      .join("\n\n");
  }

  function serializeDOMToBlocks() {
    if (!editorRef.current) return blocks;
    // Use querySelectorAll to survive browser DOM restructuring inside contentEditable
    const imageWrappers = Array.from(
      editorRef.current.querySelectorAll(".article-editor-image")
    );
    const imagePositions = new Map();
    for (const wrapper of imageWrappers) {
      const pos = childNodeIndexOf(editorRef.current, wrapper);
      if (pos >= 0) imagePositions.set(pos, wrapper);
    }

    const nodes = Array.from(editorRef.current.childNodes);
    const result = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      // Image block – detected via class match (handles both direct children
      // and wrappers buried by browser quirks)
      if (node.nodeType === Node.ELEMENT_NODE && node.classList?.contains("article-editor-image")) {
        const img = node.querySelector("img");
        const src = img?.getAttribute("src") || "";
        if (src) result.push({ type: "image", content: src });
        continue;
      }
      // If an image wrapper exists deeper in this child (browser wrapping), extract it
      if (imagePositions.has(i)) {
        const wrapper = imagePositions.get(i);
        const img = wrapper.querySelector("img");
        const src = img?.getAttribute("src") || "";
        if (src) result.push({ type: "image", content: src });
        continue;
      }
      // Also check whether this node CONTAINS an image wrapper as a descendant
      if (node.nodeType === Node.ELEMENT_NODE && !node.classList?.contains("article-editor-image")) {
        const innerImage = node.querySelector(".article-editor-image");
        if (innerImage) {
          const img = innerImage.querySelector("img");
          const src = img?.getAttribute("src") || "";
          if (src) result.push({ type: "image", content: src });
          continue;
        }
      }
      if (node.nodeType === Node.TEXT_NODE) {
        result.push({ type: "text", content: node.textContent || "" });
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        result.push({ type: "text", content: node.innerText || node.textContent || "" });
      }
    }
    return compactBlocks(result);
  }

  /** Merge runs of consecutive empty text blocks into a single empty block
   *  so the editor stays compact and serialised payloads are minimal. */
  function compactBlocks(blks) {
    const out = [];
    for (let i = 0; i < blks.length; i++) {
      const b = blks[i];
      if (b.type === "text" && (b.content || "").trim() === "") {
        const prev = out[out.length - 1];
        if (prev?.type === "text" && (prev.content || "").trim() === "") continue;
        out.push(b);
      } else {
        out.push(b);
      }
    }
    return out.length ? out : [{ type: "text", content: "" }];
  }

  
/** Convert data URL to File object for upload */
function dataUrlToFile(dataUrl, fileName) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mimeType = match[1];
  const base64 = match[2];
  const byteString = atob(base64);
  const arrayBuffer = new ArrayBuffer(byteString.length);
  const uint8Array = new Uint8Array(arrayBuffer);
  for (let i = 0; i < byteString.length; i++) {
    uint8Array[i] = byteString.charCodeAt(i);
  }
  const blob = new Blob([arrayBuffer], { type: mimeType });
  return new File([blob], fileName, { type: mimeType });
}

/** Parse HTML from clipboard and extract DeepRead blocks in order
 *  Returns array of { type: 'text'|'image', content, tempSrc? }
 *  For images: content is the original src, tempSrc marks it needs upload
 */
function parseHtmlToBlocks(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  
  // Remove unwanted elements
  const unwantedSelectors = 'script, style, noscript, iframe, form, input, button, select, textarea, nav, header, footer, aside, .ad, .advertisement, [class*="ad-"], [id*="ad-"]';
  doc.querySelectorAll(unwantedSelectors).forEach(el => el.remove());
  
  // Get body content
  const body = doc.body;
  
  // We'll traverse the DOM in-order and build blocks sequentially
  // This avoids double-processing text nodes inside block elements
  const blocks = [];
  let currentText = '';
  
  function flushText() {
    if (currentText.trim()) {
      blocks.push({ type: 'text', content: currentText.trim() });
      currentText = '';
    }
  }
  
  function traverse(node) {
    // Skip comment nodes
    if (node.nodeType === Node.COMMENT_NODE) return;
    
    // Handle text nodes - accumulate text
    if (node.nodeType === Node.TEXT_NODE) {
      currentText += node.textContent;
      return;
    }
    
    // Handle element nodes
    if (node.nodeType === Node.ELEMENT_NODE) {
      const tagName = node.tagName.toLowerCase();
      
      // Handle images - flush accumulated text first, then add image block
      if (tagName === 'img') {
        flushText();
        const src = node.getAttribute('src') || '';
        if (src) {
          blocks.push({ type: 'image', content: src, tempSrc: src });
        }
        return;
      }
      
      // Handle block-level elements - they create paragraph boundaries
      const blockTags = ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol', 'li', 'br', 'hr'];
      const isBlock = blockTags.includes(tagName);
      
      if (isBlock) {
        // Block elements create paragraph boundaries - flush current text
        flushText();
      }
      
      // Recurse into children (for nested images, etc.)
      for (const child of node.childNodes) {
        traverse(child);
      }
      
      // After block elements, add paragraph break (except br, hr which are inline-ish)
      if (isBlock && !['br', 'hr'].includes(tagName)) {
        // Paragraph boundary - text after this will start a new block
        // flushText already called above, so next text starts fresh
      }
    }
  }
  
  traverse(body);
  
  // Flush any remaining text
  flushText();
  
  return blocks.length ? blocks : [{ type: 'text', content: '' }];
}

/** Insert multiple blocks at cursor position, maintaining order */
async function insertBlocksAtCursor(blocksToInsert) {
  const sel = window.getSelection();
  let range = null;
  if (sel?.rangeCount) {
    range = sel.getRangeAt(0).cloneRange();
  }
  
  // Find reference node for insertion (the node after which we'll insert)
  let refNode = null;
  if (
    range &&
    editorRef.current &&
    editorRef.current.contains(range.commonAncestorContainer)
  ) {
    let cursorChild = range.commonAncestorContainer;
    while (cursorChild && cursorChild.parentNode !== editorRef.current) {
      cursorChild = cursorChild.parentNode;
    }
    if (cursorChild && cursorChild.parentNode === editorRef.current) {
      // If cursor is inside a text block, insert after that block
      if (cursorChild.classList?.contains('article-editor-text')) {
        refNode = cursorChild.nextSibling;
      } else {
        refNode = cursorChild;
      }
    }
  }
  
  // If no valid cursor position, append to end (refNode = null means append)
  
  let lastTextAnchor = null;
  
  for (let i = 0; i < blocksToInsert.length; i++) {
    const block = blocksToInsert[i];
    
    if (block.type === 'text') {
      // Create text block
      const textBlock = createTextBlock(block.content);
      if (refNode) {
        editorRef.current.insertBefore(textBlock, refNode);
      } else {
        editorRef.current.appendChild(textBlock);
      }
      lastTextAnchor = textBlock;
      // Next insertion should be after this text block
      refNode = textBlock.nextSibling;
    } else if (block.type === 'image') {
      // Create placeholder for image
      const placeholder = document.createElement('div');
      placeholder.className = 'article-editor-image';
      placeholder.setAttribute('contenteditable', 'false');
      placeholder.textContent = 'Uploading image…';
      placeholder.style.cssText = 'padding:16px 12px;color:#64748b;font-style:italic;text-align:center;';
      
      // Text anchor after image
      const textAnchor = createTextBlock();
      
      // Insert placeholder, then textAnchor after it
      if (refNode) {
        editorRef.current.insertBefore(placeholder, refNode);
        editorRef.current.insertBefore(textAnchor, refNode);
      } else {
        editorRef.current.appendChild(placeholder);
        editorRef.current.appendChild(textAnchor);
      }
      
      // Upload image
      let finalUrl = '';
      try {
        if (block.tempSrc?.startsWith('data:')) {
          // Data URL - convert to file and upload
          const fileName = 'pasted-image-' + Date.now() + '-' + i + '.png';
          const file = dataUrlToFile(block.tempSrc, fileName);
          if (file) {
            const result = await uploadArticleImage(file);
            finalUrl = result?.url || result?.path || '';
          }
        } else if (block.tempSrc?.startsWith('http://') || block.tempSrc?.startsWith('https://')) {
          // Remote URL - use backend proxy
          const result = await uploadArticleImageFromUrl(block.tempSrc);
          finalUrl = result?.url || result?.path || '';
        } else {
          // Already a local URL
          finalUrl = block.tempSrc;
        }
        
        if (finalUrl && placeholder.parentNode) {
          const newWrapper = createImageWrapper(finalUrl);
          placeholder.replaceWith(newWrapper);
        } else if (!finalUrl) {
          placeholder.textContent = 'Upload failed. Remove this block or try again.';
          placeholder.style.color = '#b91c1c';
        }
      } catch (error) {
        console.error('Image upload failed:', error);
        placeholder.textContent = 'Upload failed. Remove this block or try again.';
        placeholder.style.color = '#b91c1c';
      }
      
      lastTextAnchor = textAnchor;
      // Next insertion should be after the text anchor
      refNode = textAnchor.nextSibling;
    }
  }
  
  // Place cursor in the last text anchor
  if (lastTextAnchor) {
    placeCursorInBlock(lastTextAnchor);
  }
  
  ensureTrailingTextBlock();
  syncNow();
}

/** Returns the index of `descendant` among the childNodes of `parent`,
   *  walking up through intermediate ancestors. */
  function childNodeIndexOf(parent, descendant) {
    let el = descendant;
    while (el && el.parentNode !== parent) {
      el = el.parentNode;
    }
    if (!el || el.parentNode !== parent) return -1;
    return Array.from(parent.childNodes).indexOf(el);
  }

  /** Create an editable text block with a <br> anchor so the cursor
   *  reliably lands inside contentEditable. */
  function createTextBlock(content) {
    const div = document.createElement("div");
    div.className = "article-editor-text";
    if (content) {
      div.textContent = content;
    } else {
      div.appendChild(document.createElement("br"));
    }
    return div;
  }

  /** Place the selection at the start of `block`. */
  function placeCursorInBlock(block) {
    const sel = window.getSelection();
    if (!sel || !block) return;
    const range = document.createRange();
    range.selectNodeContents(block);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  /** Ensure the editor's last child is an editable text block so the user
   *  can always type after the final image. */
  function ensureTrailingTextBlock() {
    if (!editorRef.current) return;
    const last = editorRef.current.lastChild;
    if (!last || last.classList?.contains("article-editor-image")) {
      editorRef.current.appendChild(createTextBlock());
    }
  }

  function createImageWrapper(src) {
    const wrapper = document.createElement("div");
    wrapper.className = "article-editor-image";
    wrapper.setAttribute("contenteditable", "false");
    wrapper.setAttribute("data-block-type", "image");
    wrapper.setAttribute("data-image-src", src);

    const img = document.createElement("img");
    img.src = src;
    img.setAttribute("src", src);
    img.draggable = false;
    wrapper.appendChild(img);

    const actions = document.createElement("div");
    actions.className = "article-editor-image-actions";

    const replaceBtn = document.createElement("button");
    replaceBtn.className = "article-editor-image-action";
    replaceBtn.type = "button";
    replaceBtn.textContent = "Replace";
    replaceBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      replaceImageBlock(wrapper);
    });

    const removeBtn = document.createElement("button");
    removeBtn.className = "article-editor-image-action article-editor-image-remove";
    removeBtn.type = "button";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      removeImageBlock(wrapper);
    });

    actions.appendChild(replaceBtn);
    actions.appendChild(removeBtn);
    wrapper.appendChild(actions);

    return wrapper;
  }

  function renderBlocksToDOM(blks) {
    if (!editorRef.current) return;
    selectedImageEl.current = null;
    editorRef.current.innerHTML = "";
    for (const block of blks) {
      if (block.type === "image" && block.content) {
        editorRef.current.appendChild(createImageWrapper(block.content));
      } else if (block.type === "text") {
        editorRef.current.appendChild(createTextBlock(block.content));
      }
    }
    ensureTrailingTextBlock();
  }

  /* ---------- draft ---------- */

  const { readDraft, saveDraft, clearDraft } = useDraft(articleId);

  const [showRestorePrompt, setShowRestorePrompt] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState(null);

  // Drafts written by the previous random-key implementation are unreachable;
  // drop them once so they stop accumulating in localStorage.
  useEffect(() => {
    clearLegacyDrafts();
  }, []);

  function handleRestoreDraft() {
    const draft = readDraft();
    if (!draft?.blocks?.length) return;
    userEditedRef.current = true;
    setBlocks(draft.blocks);
    renderBlocksToDOM(draft.blocks);
    if (draft.title && onTitleChange) onTitleChange(draft.title);
    onSourceMetadataChange?.(normalizeSourceMetadata(draft.sourceMetadata));
    if (onBlocksChange) onBlocksChange(draft.blocks);
    if (onArticleChange) onArticleChange(blocksToText(draft.blocks));
    setShowRestorePrompt(false);
    setDraftSavedAt(null);
  }

  function handleIgnoreDraft() {
    setShowRestorePrompt(false);
    setDraftSavedAt(null);
    // Discarding is final: the draft must not come back on the next visit.
    clearDraft();
  }

  /* ---------- lifecycle ---------- */

  // First mount: populate DOM from props, then check for draft
  useEffect(() => {
    if (!initializedRef.current) {
      const initBlocks = initialEditorBlocks(article, propsBlocks);
      setBlocks(initBlocks);
      renderBlocksToDOM(initBlocks);
      initializedRef.current = true;
      lastRenderedArticleIdRef.current = articleId ?? "__new__";
      initialSignatureRef.current = editorSourceSignature(null, initBlocks);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The content the editor was opened with is the baseline for "unsaved
  // change" detection. It moves when the article finishes loading, so a freshly
  // loaded article is never mistaken for an edit and turned into a draft.
  useEffect(() => {
    if (articleLoading) return;
    initialSignatureRef.current = editorSourceSignature(
      null,
      initialEditorBlocks(article, propsBlocks)
    );
  }, [articleId, articleLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // After first mount: offer a draft that genuinely differs from what is on
  // screen. Never replace input the user has already produced in this session.
  useEffect(() => {
    if (!initializedRef.current) return;
    if (articleLoading) return;
    const idKey = articleId || "__new__";
    if (checkedIdsRef.current.has(idKey)) return;
    checkedIdsRef.current.add(idKey);

    const draft = readDraft();
    if (!draft?.blocks?.length) return;

    // The server copy moved on after this draft was written: restoring it would
    // put older text back over newer data.
    if (isDraftStale(draft, articleUpdatedAt)) {
      clearDraft();
      return;
    }

    // The user is already typing here; their input wins.
    if (userEditedRef.current) return;

    const current = initialEditorBlocks(article, propsBlocks);
    const sameBlocks =
      editorSourceSignature(null, draft.blocks) ===
      editorSourceSignature(null, current);
    const draftSourceMetadata = normalizeSourceMetadata(draft.sourceMetadata);
    const currentSourceMetadata = normalizeSourceMetadata(sourceMetadata);
    const sameSourceMetadata = Object.keys(draftSourceMetadata).every(
      (key) => draftSourceMetadata[key] === currentSourceMetadata[key]
    );
    const sameTitle = String(draft.title || "") === String(title || "");

    if (sameBlocks && sameSourceMetadata && sameTitle) {
      // Nothing to recover: the draft is a copy of what is already on screen.
      clearDraft();
      return;
    }

    setDraftSavedAt(draft.savedAt || null);
    setShowRestorePrompt(true);
  }, [
    articleId,
    articleLoading,
    readDraft,
    article,
    propsBlocks,
    sourceMetadata,
    title,
    articleUpdatedAt,
    clearDraft,
  ]);

  // When article identity changes (new article opened), re-initialise DOM.
  // Uses articleId (identity) not article (content) so typing never triggers this.
  useEffect(() => {
    if (!initializedRef.current || !editorRef.current) return;

    const currentId = articleId ?? "__new__";
    if (currentId === lastRenderedArticleIdRef.current) return;

    selectedImageEl.current = null;
    const initBlocks = initialEditorBlocks(article, propsBlocks);
    setBlocks(initBlocks);
    renderBlocksToDOM(initBlocks);
    lastRenderedArticleIdRef.current = currentId;
  }, [articleId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Propagate isCollapsed based on article existence
  // Only auto-expand for NEW articles (no articleId).
  // Existing articles keep their persisted view mode (or default reading mode).
  useEffect(() => {
    if (!articleId && !article) setIsCollapsed(false);
  }, [article, articleId]);

  // When the editor transitions from collapsed → expanded the contentEditable
  // DOM element mounts for the first time.  If the mount effect (#1) already
  // ran before the DOM existed, populate it now with the current blocks.
  // This is deliberately a single-effect fix — it does NOT re-render on every
  // blocks change, which would reset the cursor while typing.
  useEffect(() => {
    if (isCollapsed) return;
    if (!editorRef.current) return;
    if (editorRef.current.hasChildNodes()) return;
    renderBlocksToDOM(blocks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCollapsed]);

  // Persist view mode (collapsed/expanded) to localStorage per article
  // Only persist for saved articles (with articleId)
  useEffect(() => {
    if (!articleId) return;
    try {
      safeSetItem(accountStorageKey(`reader-view-mode:${articleId}`), JSON.stringify(isCollapsed));
    } catch {}
  }, [isCollapsed, articleId]);

  // Auto-save blocks, title, and source metadata to localStorage on every change
  useEffect(() => {
    if (articleLoading) return;

    const hasBody = blocks.some((block) => String(block?.content ?? "").trim());

    if (!hasBody) {
      // The editor was deliberately emptied. Keeping the draft would restore
      // the text the user just deleted, so drop it instead of writing a blank
      // draft forever.
      if (userEditedRef.current) clearDraft();
      return;
    }

    // Nothing has been edited away from what the article already contains.
    if (editorSourceSignature(null, blocks) === initialSignatureRef.current) {
      return;
    }

    saveDraft(
      blocks,
      title,
      normalizeSourceMetadata(sourceMetadata),
      articleUpdatedAt
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks, title, sourceMetadata, articleLoading]);

  /* ---------- DOM events ---------- */

  /** Immediately serialise DOM → blocks and propagate to parent.
   *  Used after image operations so the Reader updates without the 300 ms
   *  typing debounce. */
  function syncNow() {
    clearTimeout(inputTimer.current);
    userEditedRef.current = true;
    const newBlocks = serializeDOMToBlocks();
    setBlocks(newBlocks);
    if (onBlocksChange) {
      const imageBlocks = newBlocks.filter(b => b.type === "image");
      ;
      onBlocksChange(newBlocks);
    }
    if (onArticleChange) onArticleChange(blocksToText(newBlocks));
  }

  function handleInput() {
    if (isComposing.current) return;
    userEditedRef.current = true;
    clearTimeout(inputTimer.current);
    inputTimer.current = setTimeout(() => {
      const newBlocks = serializeDOMToBlocks();
      const text = blocksToText(newBlocks);
      setBlocks(newBlocks);
      if (onBlocksChange) {
        const imageBlocks = newBlocks.filter(b => b.type === "image");
        ;
        onBlocksChange(newBlocks);
      }
      if (onArticleChange) onArticleChange(text);
    }, 300);
  }

  async function handlePaste(e) {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    const items = clipboardData.items;
    
    // First priority: direct image files (existing behavior)
    if (items) {
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          e.preventDefault();
          const file = item.getAsFile();
          if (!file) continue;
          await insertImageAtCursor(file);
          return;
        }
      }
    }

    // Second priority: HTML content (web page copy)
    const html = clipboardData.getData("text/html");
    if (html) {
      e.preventDefault();
      
      // Parse HTML to blocks
      const blocks = parseHtmlToBlocks(html);
      
      // Check if there are any images to upload
      const hasImages = blocks.some(b => b.type === 'image' && b.tempSrc);
      
      if (hasImages) {
        // Insert blocks with upload handling
        await insertBlocksAtCursor(blocks);
      } else {
        // Text only - insert as text blocks
        const textContent = blocks
          .filter(b => b.type === 'text')
          .map(b => b.content)
          .join('\n\n');
        
        // Insert at cursor
        document.execCommand('insertText', false, textContent);
        setTimeout(() => handleInput(), 10);
      }
      return;
    }

    // Plain-text paste: let browser handle it, then sync
    setTimeout(() => handleInput(), 10);
  }

  function handleDrop(e) {
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    const imageFile = [...files].find((f) => f.type.startsWith("image/"));
    if (!imageFile) return;

    // Place caret at drop point
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (range) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    insertImageAtCursor(imageFile);
  }

  /* ---------- image insertion ---------- */

  async function insertImageAtCursor(file) {
    const sel = window.getSelection();
    let range = null;
    if (sel?.rangeCount) {
      range = sel.getRangeAt(0).cloneRange();
    }

    // Placeholder while uploading
    const placeholder = document.createElement("div");
    placeholder.className = "article-editor-image";
    placeholder.setAttribute("contenteditable", "false");
    placeholder.textContent = "Uploading image\u2026";
    placeholder.style.cssText =
      "padding:16px 12px;color:#64748b;font-style:italic;text-align:center;";

    // Text anchor that will sit after the image.
    // May be reassigned if an existing empty block can be reused.
    let textAnchor = createTextBlock();

    if (
      range &&
      editorRef.current &&
      editorRef.current.contains(range.commonAncestorContainer)
    ) {
      // Normalise to editorRef's direct-child level so we always insert
      // image + text anchor as top-level siblings (never inside a text block).
      let cursorChild = range.commonAncestorContainer;
      while (cursorChild && cursorChild.parentNode !== editorRef.current) {
        cursorChild = cursorChild.parentNode;
      }

      const isEmpty = (el) =>
        el?.classList?.contains("article-editor-text") &&
        (el.innerText || el.textContent || "").trim() === "";

      const thisBlockEmpty =
        cursorChild &&
        cursorChild.parentNode === editorRef.current &&
        isEmpty(cursorChild);

      const nextBlockEmpty =
        cursorChild &&
        cursorChild.parentNode === editorRef.current &&
        isEmpty(cursorChild.nextSibling);

      // NEW: If cursor is inside a non-empty text block and not at the very end,
      // split the text content so the image is placed at the exact cursor position
      // (e.g. "Hello |world" → [Hello][image][world]), rather than after the
      // entire paragraph.
      let didSplit = false;
      if (
        cursorChild?.classList?.contains("article-editor-text") &&
        range
      ) {
        const afterRange = document.createRange();
        afterRange.setStart(range.startContainer, range.startOffset);
        afterRange.setEnd(cursorChild, cursorChild.childNodes.length);
        const afterText = afterRange.toString();

        if (afterText) {
          const beforeRange = document.createRange();
          beforeRange.selectNodeContents(cursorChild);
          beforeRange.setEnd(range.startContainer, range.startOffset);
          const beforeText = beforeRange.toString();

          // Replace current text block with the part before the cursor
          cursorChild.innerHTML = "";
          if (beforeText) {
            cursorChild.textContent = beforeText;
          } else {
            cursorChild.appendChild(document.createElement("br"));
          }

          // textAnchor now holds the part after the cursor
          textAnchor = createTextBlock(afterText);
          didSplit = true;
        }
      }

      if (cursorChild && cursorChild.parentNode === editorRef.current) {
        if (didSplit) {
          // Text was split — insert placeholder + textAnchor after cursorChild
          const ref = cursorChild.nextSibling;
          editorRef.current.insertBefore(placeholder, ref);
          editorRef.current.insertBefore(textAnchor, ref);
        } else if (nextBlockEmpty) {
          // Reuse the next empty block instead of creating a new anchor.
          textAnchor = cursorChild.nextSibling;
          editorRef.current.insertBefore(placeholder, textAnchor);
        } else if (thisBlockEmpty) {
          // Cursor is already in an empty block — reuse it.
          textAnchor = cursorChild;
          editorRef.current.insertBefore(placeholder, cursorChild);
        } else {
          const ref = cursorChild.nextSibling;
          editorRef.current.insertBefore(placeholder, ref);
          editorRef.current.insertBefore(textAnchor, ref);
        }
      } else {
        editorRef.current.appendChild(placeholder);
        editorRef.current.appendChild(textAnchor);
      }
    } else {
      // No selection – append to end.  Reuse trailing empty block if present.
      const last = editorRef.current?.lastChild;
      if (
        last?.classList?.contains("article-editor-text") &&
        (last.innerText || last.textContent || "").trim() === ""
      ) {
        textAnchor = last;
        editorRef.current.insertBefore(placeholder, last);
      } else {
        editorRef.current.appendChild(placeholder);
        editorRef.current.appendChild(textAnchor);
      }
    }

    try {
      const result = await uploadArticleImage(file);
      const url = result?.url || result?.path || "";
      const newWrapper = createImageWrapper(url);

      if (placeholder.parentNode) {
        placeholder.replaceWith(newWrapper);
      }

      // Place cursor in the text anchor so the user can type after the image
      placeCursorInBlock(textAnchor);
    } catch {
      placeholder.textContent = "Upload failed. Remove this block or try again.";
      placeholder.style.color = "#b91c1c";
    }

    syncNow();
  }

  /* ---------- image management ---------- */

  function selectImageBlock(wrapper) {
    const prev = selectedImageEl.current;
    if (prev && prev !== wrapper) {
      prev.classList.remove("is-selected");
    }
    if (wrapper.classList.contains("is-selected")) {
      wrapper.classList.remove("is-selected");
      selectedImageEl.current = null;
    } else {
      wrapper.classList.add("is-selected");
      selectedImageEl.current = wrapper;
    }
  }

  function deselectAllImages() {
    const prev = selectedImageEl.current;
    if (prev) {
      prev.classList.remove("is-selected");
      selectedImageEl.current = null;
    }
  }

  function removeImageBlock(wrapper) {
    if (wrapper?.parentNode) {
      const prev = wrapper.previousSibling;
      const next = wrapper.nextSibling;
      wrapper.remove();
      deselectAllImages();

      // When both neighbours are empty text blocks, remove one so we
      // don't accumulate redundant anchors.
      const isEmpty = (el) =>
        el?.classList?.contains("article-editor-text") &&
        (el.innerText || el.textContent || "").trim() === "";
      if (isEmpty(prev) && isEmpty(next)) {
        next.remove();
      }

      ensureTrailingTextBlock();
      syncNow();
    }
  }

  async function replaceImageBlock(wrapper) {
    if (isReplacingRef.current) return;
    isReplacingRef.current = true;

    const replaceBtn = wrapper.querySelector(".article-editor-image-action");
    const originalText = replaceBtn?.textContent || "Replace";
    if (replaceBtn) {
      replaceBtn.textContent = "Uploading\u2026";
      replaceBtn.disabled = true;
    }

    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file || !wrapper?.parentNode) {
        isReplacingRef.current = false;
        if (replaceBtn) {
          replaceBtn.textContent = originalText;
          replaceBtn.disabled = false;
        }
        return;
      }

      const img = wrapper.querySelector("img");
      const oldSrc = img?.getAttribute("src") || "";
      if (img) img.style.opacity = "0.4";

      try {
        const result = await uploadArticleImage(file);
        const url = result?.url || result?.path || "";
        if (img && url) {
          img.src = url;
          img.setAttribute("src", url);
          img.style.opacity = "";
          wrapper.setAttribute("data-image-src", url);
        }
      } catch {
        if (img) {
          img.src = oldSrc;
          img.setAttribute("src", oldSrc);
          img.style.opacity = "";
        }
      }

      isReplacingRef.current = false;
      if (replaceBtn) {
        replaceBtn.textContent = originalText;
        replaceBtn.disabled = false;
      }

      syncNow();
    };
    input.click();
  }

  function handleEditorClick(e) {
    const imageWrapper = e.target.closest(".article-editor-image");
    if (imageWrapper && editorRef.current?.contains(imageWrapper)) {
      selectImageBlock(imageWrapper);
    } else {
      deselectAllImages();
    }
  }

  /* ---------- save ---------- */

  async function handleSave() {
    if (isSaving) return;

    setIsSaving(true);
    setSaveError("");

    const currentBlocks = serializeDOMToBlocks();
    setBlocks(currentBlocks);

    try {
      await onSave({
        content: blocksToText(currentBlocks),
        blocks: currentBlocks,
      });
    } catch (error) {
      // Nothing was persisted: keep the draft, keep the editor open and show
      // the reason next to the save controls instead of pretending success.
      setSaveError(
        typeof error?.message === "string" && error.message
          ? error.message
          : "Unable to save article."
      );
      return;
    } finally {
      setIsSaving(false);
    }

    clearDraft();
    setShowRestorePrompt(false);
    setIsCollapsed(true);
  }

  /* ---------- TXT upload ---------- */

  async function handleFileChange(event) {
  const file = event.target.files?.[0];
  if (!file || !file.name.toLowerCase().endsWith(".txt")) return;

  try {
    const content = await file.text();

    const importedBlocks = [
      {
        type: "text",
        content: content,
      },
    ];

    // Update internal editor state
    setBlocks(importedBlocks);

    // Render imported content inside the actual editor
    setIsCollapsed(false);

    requestAnimationFrame(() => {
      renderBlocksToDOM(importedBlocks);
    });

    // Update parent article state
    onArticleChange?.(content);
    onBlocksChange?.(importedBlocks);
    onTitleChange?.(file.name.replace(/\.txt$/i, ""));

  } catch (error) {
    console.error("Failed to import TXT file:", error);
    alert("Failed to import TXT file.");
  } finally {
    event.target.value = "";
  }
}

const startNewArticle = () => {
  // 清空编辑器 DOM
  if (editorRef.current) {
    editorRef.current.innerHTML = "";
    editorRef.current.appendChild(createTextBlock(""));
  }

  // 清空 React state
  const emptyBlocks = [
    {
      type: "text",
      content: "",
    },
  ];

  setBlocks(emptyBlocks);

  // 清空标题
  if (onTitleChange) {
    onTitleChange("");
  }

  onSourceMetadataChange?.(normalizeSourceMetadata());

  // 清空文章内容
  if (onArticleChange) {
    onArticleChange("");
  }

  // 同步 blocks 给父组件
  if (onBlocksChange) {
    onBlocksChange(emptyBlocks);
  }

  // 清理草稿
  clearDraft();

  // 清理图片选择状态
  deselectAllImages();

  // 新文章进入编辑状态
  setIsCollapsed(false);

  // 通知父组件创建新文章
  if (onNewArticle) {
    onNewArticle();
  }
};

  /* ---------- collapsed view ---------- */

  if (isCollapsed) {
  const charCount = (article || "").length.toLocaleString();
  const normalizedSource = normalizeSourceMetadata(sourceMetadata);
  const hasSourceMetadata = Object.values(normalizedSource).some(
    (value) => String(value || "").trim()
  );
  let sourceUrl = "";
  try {
    const url = new URL(normalizedSource.sourceUrl);
    if (["http:", "https:"].includes(url.protocol)) sourceUrl = url.href;
  } catch {}

  return (
    <section className="article-input article-summary">
      <div className="article-summary-header">
        {onBackToArticles && (
          <button
            className="back-to-articles"
            onClick={onBackToArticles}
            type="button"
          >
            <ArrowLeft size={15} />
            <span>Back to articles</span>
          </button>
        )}
      </div>

      <div className="article-summary-content">
        <div className="article-summary-icon">
          <FileText size={21} />
        </div>

        <div className="article-summary-info">
          <p className="eyebrow">Current article</p>
          <strong>{title || "Untitled article"}</strong>
          <p className="article-meta">
            {charCount} characters
          </p>
          {hasSourceMetadata && (
            <div className="article-source-display">
              {/* {normalizedSource.sourceName && (
                <span className="article-source-display__name">
                  {normalizedSource.sourceName}
                </span>
              )} */}
              {normalizedSource.sourceAuthor && (
                <span className="article-source-display__author">
                  by {normalizedSource.sourceAuthor}
                </span>
              )}
             {/* {normalizedSource.sourcePublishedAt && (
                <time
                  className="article-source-display__date"
                  dateTime={normalizedSource.sourcePublishedAt}
                >
                  {new Date(`${normalizedSource.sourcePublishedAt}T00:00:00`).toLocaleDateString(
                    "en-GB",
                    {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    }
                  )}
                </time>
              )} */}
              {sourceUrl && (
                <a
                  className="article-source-display__link"
                  href={sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  View original
                </a>
                )}
            </div>
          )}
          {saveMessage && (
            <p className="save-message">{saveMessage}</p>
          )}
        </div>

        <Tooltip text="Edit article">
  <button
    className="article-edit-button"
    onClick={() => setIsCollapsed(false)}
    type="button"
    aria-label="Edit article"
  >
    <Pencil size={17} />
  </button>
</Tooltip>
      </div>
    </section>
  );
}

  /* ---------- editor view ---------- */

  const hasContent = blocks.some((b) => b.content?.trim());

  return (
    <section className="article-input">
      {showRestorePrompt && (
        <div className="draft-restore-banner">
          <span className="draft-restore-message">
            ⚠️ Unsaved draft found{articleId ? " for this article" : ""}.
            {draftSavedAt
              ? ` Saved ${new Date(draftSavedAt).toLocaleString()}.`
              : ""}
          </span>
          <div className="draft-restore-actions">
            <button
              className="primary-button"
              type="button"
              onClick={handleRestoreDraft}
            >
              Restore
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={handleIgnoreDraft}
            >
              Ignore
            </button>
          </div>
        </div>
      )}
      <div className="article-actions">
        {onBackToArticles && (
          <button
            className="back-to-articles"
            onClick={onBackToArticles}
            type="button"
          >
            <ArrowLeft size={16} />
            <span>Back to articles</span>
          </button>
        )}

        <label className="upload-button">
          <Upload size={16} /> Upload
          <input
            type="file"
            accept=".txt,text/plain"
            onChange={handleFileChange}
          />
        </label>
        <button
          className="secondary-button"
          onClick={startNewArticle}
          type="button"
        >
          <FilePlus2 size={16} /> New
        </button>
        {article && (
          <button
            className="secondary-button collapse-button"
            onClick={() => {
              syncNow();
              setIsCollapsed(true);
            }}
            type="button"
            aria-label="Collapse article editor"
            title="Collapse"
          >
            <ChevronDown size={15} />
          </button>
        )}
        <button
          className="primary-button save-article-button"
          onClick={handleSave}
          type="button"
          disabled={isSaving || !hasContent}
        >
          <Save size={16} /> {isSaving ? "Saving..." : "Save "}
        </button>
      </div>

      {saveError && (
        <p className="save-error" role="alert">
          {saveError}
        </p>
      )}

      <label className="input-label" htmlFor="article-title">
        Article title
      </label>
      <input
        className="title-input"
        id="article-title"
        value={title || ""}
        placeholder="Untitled article"
        onChange={(event) => { const value = event.target.value; ; ; ; onTitleChange?.(value); }}
      />

      <section className="article-source-fields" aria-labelledby="article-source-heading">
        <h3 id="article-source-heading">Article Source (optional)</h3>
        <div className="article-source-fields__grid">
          {/* <label className="article-source-field">
            <span>Source name</span>
            <input
              type="text"
              value={sourceMetadata.sourceName || ""}
              onChange={(event) => onSourceMetadataChange?.({
                ...normalizeSourceMetadata(sourceMetadata),
                sourceName: event.target.value,
              })}
            />
          </label> */}
          <label className="article-source-field">
            <span>Original URL</span>
            <input
              type="url"
              value={sourceMetadata.sourceUrl || ""}
              onChange={(event) => onSourceMetadataChange?.({
                ...normalizeSourceMetadata(sourceMetadata),
                sourceUrl: event.target.value,
              })}
            />
          </label>
          <label className="article-source-field">
            <span>Author</span>
            <input
              type="text"
              value={sourceMetadata.sourceAuthor || ""}
              onChange={(event) => onSourceMetadataChange?.({
                ...normalizeSourceMetadata(sourceMetadata),
                sourceAuthor: event.target.value,
              })}
            />
          </label>
          {/* <label className="article-source-field">
            <span>Published date</span>
            <input
              type="date"
              value={(sourceMetadata.sourcePublishedAt || "").slice(0, 10)}
              onChange={(event) => onSourceMetadataChange?.({
                ...normalizeSourceMetadata(sourceMetadata),
                sourcePublishedAt: event.target.value,
              })}
            />
          </label> */}
        </div>
      </section>

      <label className="input-label" htmlFor="article-input">
        Article Content
      </label>
      <div
        id="article-input"
        ref={editorRef}
        className="article-rich-editor"
        contentEditable
        suppressContentEditableWarning
        data-placeholder="Write or paste your article here..."
        onInput={handleInput}
        onPaste={handlePaste}
        onDrop={handleDrop}
        onDragOver={(e) => e.preventDefault()}
        onCompositionStart={() => {
          isComposing.current = true;
        }}
        onCompositionEnd={() => {
          isComposing.current = false;
          handleInput();
        }}
        onClick={handleEditorClick}
      />

      {saveMessage && <p className="save-message">{saveMessage}</p>}
    </section>
  );
}