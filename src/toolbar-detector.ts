export const DETECTED_TOOLBAR_CLASS = "live-reading-detected-toolbar";

const KNOWN_IDS = new Set([
  "editingToolbarModalBar", "editingToolbarPopoverBar", "editingToolbarSecond",
  "cMenuToolbarModalBar", "cMenuToolbarPopoverBar", "cMenuModalBar", "cMenuPopoverBar",
]);

const KNOWN_CLASSES = new Set([
  "editingToolbarModalBar", "editingToolbarPopoverBar", "editingToolbarSecond", "editing-toolbar",
  "cMenuToolbarModalBar", "cMenuToolbarPopoverBar", "cMenuModalBar", "cMenu-container", "cmenu-bar", "cmenu-toolbar",
  "selection-toolbar", "selection-format-toolbar", "floaty-toolbar", "selection-mark-menu",
  "awesome-format-bar", "hover-bar", "hover-toolbar", "editor-toolbar", "markdown-toolbar",
  "formatting-toolbar", "format-toolbar", "floating-toolbar", "highlightr-container", "highlightr-menu", "highlightr-popover",
  "mk-editor-toolbar", "mk-flow-menu", "mk-slash-menu", "mk-styler-bar", "slash-commander-container", "mobile-toolbar",
]);

const UNKNOWN_TOOLBAR_RE =
  /(?:editing[-_]?toolbar|editor[-_]?toolbar|markdown[-_]?toolbar|cmenu|format(?:ting)?[-_]?(?:toolbar|bar)|selection[-_]?(?:toolbar|bar|menu|mark[-_]?menu|format)|float(?:y|ing)[-_]?(?:toolbar|format|bar)|wysiwyg[-_]?toolbar|text[-_]?format(?:ting)?[-_]?(?:toolbar|bar)|(?:^|[\s_-])(?:hft|tt)[-_]?toolbar|highlightr[-_]?(?:container|menu|popover|toolbar)|toolbar[-_]?(?:modal|popover)[-]?bar)/i;

const EXCLUDED_CLASS_RE =
  /(?:^|\s)(?:workspace-|view-header|view-content|view-actions|nav-header|nav-buttons|status-bar|modal-container|modal-bg|titlebar|menu(?:\s|$)|menu-container|hover-popover|document-search-container|cm-search|cm-editor|cm-scroller|cm-content|cm-line|cm-gutters|markdown-source-view|markdown-reading-view|inline-title|metadata-container|floating-toc|live-reading-)/;

const EXCLUDED_ANCESTOR_SELECTOR =
  ".modal-container, .status-bar, .workspace-ribbon, .workspace-sidedock, .menu, .titlebar";

export function isEditingToolbarElement(el: HTMLElement): boolean {
  const id = el.id;
  if (id && (KNOWN_IDS.has(id) || UNKNOWN_TOOLBAR_RE.test(id))) return true;

  const className = typeof el.className === "string" ? el.className : "";
  if (!className) return false;

  // Fast reject common cm-line / workspace nodes before touching Sets or regexes.
  const c0 = className.charCodeAt(0);
  if (
    (c0 === 99 && className.startsWith("cm-line")) ||
    (c0 === 119 && className.startsWith("workspace-"))
  ) {
    return false;
  }

  const classes = el.classList;
  for (let i = 0; i < classes.length; i++) {
    if (KNOWN_CLASSES.has(classes[i])) return true;
  }

  return !EXCLUDED_CLASS_RE.test(className) && UNKNOWN_TOOLBAR_RE.test(className);
}

export function tagEditingToolbarIfMatched(el: HTMLElement, taggedSet?: Set<HTMLElement>): boolean {
  if (el.classList.contains(DETECTED_TOOLBAR_CLASS)) return true;
  if (!isEditingToolbarElement(el)) return false;
  if (typeof el.closest === "function" && el.closest(EXCLUDED_ANCESTOR_SELECTOR)) return false;
  el.classList.add(DETECTED_TOOLBAR_CLASS);
  taggedSet?.add(el);
  return true;
}

function scanDirectChildren(parent: Element | null, taggedSet: Set<HTMLElement>): void {
  let child = parent?.firstElementChild ?? null;
  while (child) {
    if (child.nodeType === 1) tagEditingToolbarIfMatched(child as HTMLElement, taggedSet);
    child = child.nextElementSibling;
  }
}

export function scanShallowToolbarContainers(
  doc: Document | null,
  leafContentEl: HTMLElement | null,
  taggedSet: Set<HTMLElement>
): void {
  if (doc) {
    scanDirectChildren(doc.body, taggedSet);
    const app = doc.querySelector(".app-container");
    scanDirectChildren(app, taggedSet);
    const ws = app?.querySelector(".workspace") ?? doc.querySelector(".workspace");
    scanDirectChildren(ws, taggedSet);
    const modRoot = ws?.querySelector(".workspace-split.mod-root") ?? doc.querySelector(".workspace-split.mod-root");
    scanDirectChildren(modRoot, taggedSet);
    if (modRoot) {
      const tabs = modRoot.querySelectorAll(".workspace-tabs, .workspace-tab-container");
      for (let i = 0; i < tabs.length; i++) scanDirectChildren(tabs[i], taggedSet);
    }
  }
  if (leafContentEl) {
    scanDirectChildren(leafContentEl.closest?.(".workspace-leaf") ?? leafContentEl.parentElement, taggedSet);
    scanDirectChildren(leafContentEl, taggedSet);
    const vc = leafContentEl.querySelector(".view-content");
    scanDirectChildren(vc, taggedSet);
    scanDirectChildren(vc?.querySelector(".markdown-source-view") ?? null, taggedSet);
  }
}

export function clearDetectedToolbars(taggedSet: Set<HTMLElement>): void {
  for (const el of taggedSet) el.classList.remove(DETECTED_TOOLBAR_CLASS);
  taggedSet.clear();
}
