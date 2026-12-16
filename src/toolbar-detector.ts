/**
 * Lightweight, zero-overhead detector for known and unknown Markdown editing toolbar plugins
 * (e.g. Editing Toolbar in top/fixed/cMenu/following modes, cMenu, Highlightr, Selection Toolbar,
 * Floaty Toolbar, Awesome Format Bar, HTML Font/Table Toolbar, Make.md, and future plugins).
 *
 * Design goals:
 * - Zero `querySelectorAll("*")` full-DOM scans: only inspects shallow direct children of
 *   workspace/leaf containers and newly added MutationObserver nodes.
 * - O(1) fast-reject on ordinary elements (checks id/className presence & cheap ASCII substring
 *   triggers before touching regexes).
 * - Never touches Obsidian's native UI (status bar, ribbon, modals, sidebars, menus, search bar,
 *   view header, hover page previews) or reading-oriented plugins like Floating TOC.
 */

export const DETECTED_TOOLBAR_CLASS = "live-reading-detected-toolbar";

// Exact known IDs (O(1) Set lookup).
const KNOWN_TOOLBAR_IDS = new Set<string>([
  "editingToolbarModalBar",
  "editingToolbarPopoverBar",
  "editingToolbarSecond",
  "cMenuToolbarModalBar",
  "cMenuToolbarPopoverBar",
  "cMenuModalBar",
  "cMenuPopoverBar",
]);

// Exact known classes (O(1) Set lookup).
const KNOWN_TOOLBAR_CLASSES = new Set<string>([
  "editingToolbarModalBar",
  "editingToolbarPopoverBar",
  "editingToolbarSecond",
  "editing-toolbar",
  "cMenuToolbarModalBar",
  "cMenuToolbarPopoverBar",
  "cMenuModalBar",
  "cMenu-container",
  "cmenu-bar",
  "cmenu-toolbar",
  "selection-toolbar",
  "selection-format-toolbar",
  "floaty-toolbar",
  "selection-mark-menu",
  "awesome-format-bar",
  "hover-bar",
  "hover-toolbar",
  "editor-toolbar",
  "markdown-toolbar",
  "formatting-toolbar",
  "format-toolbar",
  "floating-toolbar",
  "highlightr-container",
  "highlightr-menu",
  "highlightr-popover",
  "mk-editor-toolbar",
  "mk-flow-menu",
  "mk-slash-menu",
  "mk-styler-bar",
  "slash-commander-container",
  "mobile-toolbar",
]);

// Matches unknown/future editing/formatting toolbar IDs or class tokens (kebab, snake, or camelCase)
// while avoiding false positives on generic Obsidian workspace chrome or reading navigation tools.
const UNKNOWN_TOOLBAR_RE =
  /(?:editing[-_]?toolbar|editor[-_]?toolbar|markdown[-_]?toolbar|cmenu|format(?:ting)?[-_]?(?:toolbar|bar)|selection[-_]?(?:toolbar|bar|menu|mark[-_]?menu|format)|float(?:y|ing)[-_]?(?:toolbar|format|bar)|wysiwyg[-_]?toolbar|text[-_]?format(?:ting)?[-_]?(?:toolbar|bar)|(?:^|[\s_-])(?:hft|tt)[-_]?toolbar|highlightr[-_]?(?:container|menu|popover|toolbar)|toolbar[-_]?(?:modal|popover)[-]?bar)/i;

// Obsidian native chrome and reading-oriented UI that must NEVER be hidden.
const EXCLUDED_CLASS_RE =
  /(?:^|\s)(?:workspace-|view-header|view-content|view-actions|nav-header|nav-buttons|status-bar|modal-container|modal-bg|titlebar|menu(?:\s|$)|menu-container|hover-popover|document-search-container|cm-search|cm-editor|cm-scroller|cm-content|cm-line|cm-gutters|markdown-source-view|markdown-reading-view|inline-title|metadata-container|floating-toc|live-reading-)/;

const EXCLUDED_ANCESTOR_SELECTOR =
  ".modal-container, .status-bar, .workspace-ribbon, .workspace-sidedock, .menu, .titlebar";

// Fast substring gate: 99%+ of elements have none of these substrings and skip UNKNOWN_TOOLBAR_RE.
function mightBeToolbarToken(token: string): boolean {
  const lower = token.toLowerCase();
  return (
    lower.includes("toolbar") ||
    lower.includes("cmenu") ||
    lower.includes("format") ||
    lower.includes("selection") ||
    lower.includes("highlightr") ||
    lower.includes("hover-bar") ||
    lower.includes("mk-flow") ||
    lower.includes("mk-slash") ||
    lower.includes("mk-styler")
  );
}

/**
 * Classifies whether a DOM element is a Markdown editing toolbar (known or unknown plugin).
 * Designed to reject 99.9% of ordinary DOM nodes in O(1) without regex execution.
 */
export function isEditingToolbarElement(el: HTMLElement): boolean {
  const id = el.id;
  if (id) {
    if (KNOWN_TOOLBAR_IDS.has(id)) {
      return true;
    }
    if (mightBeToolbarToken(id) && UNKNOWN_TOOLBAR_RE.test(id)) {
      return true;
    }
  }

  const className = typeof el.className === "string" ? el.className : "";
  if (!className) return false;

  // O(1) classList membership check for known classes (runs before generic exclusions).
  const classes = el.classList;
  for (let i = 0; i < classes.length; i++) {
    if (KNOWN_TOOLBAR_CLASSES.has(classes[i])) {
      return true;
    }
  }

  // Fast reject Obsidian native chrome & reading widgets.
  if (EXCLUDED_CLASS_RE.test(className)) {
    return false;
  }

  // Fallback semantic pattern check for unknown/untested Markdown editing toolbar plugins.
  if (mightBeToolbarToken(className) && UNKNOWN_TOOLBAR_RE.test(className)) {
    return true;
  }

  return false;
}

/**
 * Inspects an element (and optionally its direct children) and tags any detected Markdown editing
 * toolbar with `DETECTED_TOOLBAR_CLASS`. Never tags elements inside excluded Obsidian chrome.
 */
export function tagEditingToolbarIfMatched(
  el: HTMLElement,
  taggedSet?: Set<HTMLElement>
): boolean {
  if (el.classList.contains(DETECTED_TOOLBAR_CLASS)) {
    return true;
  }

  if (!isEditingToolbarElement(el)) {
    return false;
  }

  if (typeof el.closest === "function" && el.closest(EXCLUDED_ANCESTOR_SELECTOR)) {
    return false;
  }

  el.classList.add(DETECTED_TOOLBAR_CLASS);
  if (taggedSet) {
    taggedSet.add(el);
  }
  return true;
}

function scanDirectChildren(
  parent: Element | null,
  taggedSet: Set<HTMLElement>
): void {
  if (!parent) return;
  let child = parent.firstElementChild;
  while (child) {
    if (child.nodeType === 1) {
      tagEditingToolbarIfMatched(child as HTMLElement, taggedSet);
    }
    child = child.nextElementSibling;
  }
}

/**
 * Performs a shallow, O(direct children) scan of Obsidian's toolbar mount points:
 * - Workspace/global floating layers (`body`, `.app-container`, `.workspace`, `.workspace-split.mod-root`)
 * - Per-leaf editor layers (`.workspace-leaf`, `.workspace-leaf-content`, `.view-content`, `.markdown-source-view`)
 *
 * Avoids `querySelectorAll("*")` completely — typically inspects < 40 elements total.
 */
export function scanShallowToolbarContainers(
  doc: Document | null,
  leafContentEl: HTMLElement | null,
  taggedSet: Set<HTMLElement>
): void {
  if (doc) {
    scanDirectChildren(doc.body, taggedSet);
    const appContainer = doc.querySelector(".app-container");
    scanDirectChildren(appContainer, taggedSet);
    const workspace = appContainer?.querySelector(".workspace") ?? doc.querySelector(".workspace");
    scanDirectChildren(workspace, taggedSet);
    const modRoot = workspace?.querySelector(".workspace-split.mod-root") ?? doc.querySelector(".workspace-split.mod-root");
    scanDirectChildren(modRoot, taggedSet);
    if (modRoot) {
      const tabContainers = modRoot.querySelectorAll(".workspace-tabs, .workspace-tab-container");
      for (let i = 0; i < tabContainers.length; i++) {
        scanDirectChildren(tabContainers[i], taggedSet);
      }
    }
  }

  if (leafContentEl) {
    const leafEl = leafContentEl.closest?.(".workspace-leaf") ?? leafContentEl.parentElement;
    scanDirectChildren(leafEl, taggedSet);
    scanDirectChildren(leafContentEl, taggedSet);
    const viewContent = leafContentEl.querySelector(".view-content");
    scanDirectChildren(viewContent, taggedSet);
    const sourceView = viewContent?.querySelector(".markdown-source-view") ?? null;
    scanDirectChildren(sourceView, taggedSet);
  }
}

/**
 * Removes all `DETECTED_TOOLBAR_CLASS` tags applied by this plugin (called on `onunload()`).
 */
export function clearDetectedToolbars(taggedSet: Set<HTMLElement>): void {
  for (const el of taggedSet) {
    el.classList.remove(DETECTED_TOOLBAR_CLASS);
  }
  taggedSet.clear();
}
