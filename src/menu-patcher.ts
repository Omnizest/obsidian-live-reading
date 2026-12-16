import { setIcon } from "obsidian";

const EDIT_ICON_CLASS_LIST = [
  "lucide-edit-3",
  "lucide-edit",
  "lucide-pencil",
  "lucide-pencil-line",
  "lucide-pen-line",
  "lucide-pen",
  "lucide-square-pen",
  "lucide-file-edit",
  "lucide-file-pen",
  "lucide-file-pen-line",
];

const READING_ICON_CLASS_LIST = ["lucide-book-open", "lucide-book-open-check"];

const SOURCE_ICON_CLASS_LIST = ["lucide-code-2", "lucide-code", "lucide-code-xml"];

const EDIT_ICON_SET = new Set<string>(EDIT_ICON_CLASS_LIST);
const READING_ICON_SET = new Set<string>(READING_ICON_CLASS_LIST);
const SOURCE_ICON_SET = new Set<string>(SOURCE_ICON_CLASS_LIST);

export const EDIT_ICON_SELECTOR = EDIT_ICON_CLASS_LIST.map((c) => `.${c}`).join(", ");
export const READING_ICON_SELECTOR = READING_ICON_CLASS_LIST.map((c) => `.${c}`).join(", ");
export const SOURCE_ICON_SELECTOR = SOURCE_ICON_CLASS_LIST.map((c) => `.${c}`).join(", ");
export const TOGGLE_BTN_ICON_SELECTOR = `${READING_ICON_SELECTOR}, ${EDIT_ICON_SELECTOR}`;

export interface StatusModeMenuCallbacks {
  onSelectLivePreview: () => void;
  onSelectSourceMode: () => void;
  onSelectNativeReading: () => void;
}

export interface IdentifiedModeMenuItems {
  readingItem: HTMLElement;
  sourceItem: HTMLElement | null;
  livePreviewItem: HTMLElement;
}

function classifyMenuItemIcon(item: HTMLElement): "reading" | "source" | "edit" | null {
  // Fast path: check direct `.menu-item-icon` child's `<svg>` classList via O(1) Set lookup
  // (avoids 15 comma-separated CSS selector queries per item).
  const children = item.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.classList.contains("menu-item-icon")) continue;
    const svg = child.firstElementChild;
    if (svg && svg.classList && typeof svg.classList.length === "number") {
      for (let j = 0; j < svg.classList.length; j++) {
        const cls = svg.classList[j];
        if (READING_ICON_SET.has(cls)) return "reading";
        if (SOURCE_ICON_SET.has(cls)) return "source";
        if (EDIT_ICON_SET.has(cls)) return "edit";
      }
    }
  }

  if (item.querySelector(READING_ICON_SELECTOR) !== null) return "reading";
  if (item.querySelector(SOURCE_ICON_SELECTOR) !== null) return "source";
  if (item.querySelector(EDIT_ICON_SELECTOR) !== null) return "edit";
  return null;
}

/**
 * Identifies the Reading view, Source mode, and Live Preview items inside an Obsidian `.menu`.
 * Uses O(1) Set lookup over `<svg>` classList (zero comma-separated querySelector scans)
 * with a resilient 3-item fallback if a theme customizes one icon.
 */
export function identifyEditorModeMenuItems(
  menu: HTMLElement
): IdentifiedModeMenuItems | null {
  const items = menu.querySelectorAll<HTMLElement>(".menu-item");
  const len = items.length;
  // Obsidian's status bar editor mode menu has 3 items (Reading view, Live Preview, Source mode).
  // Reject larger menus (such as the tab's "More options" menu, which also contains Reading view
  // and Rename with a pencil icon) so we never hijack unrelated actions.
  if (len < 2 || len > 4) {
    return null;
  }

  let readingItem: HTMLElement | null = null;
  let sourceItem: HTMLElement | null = null;
  let livePreviewItem: HTMLElement | null = null;

  for (let i = 0; i < len; i++) {
    const el = items[i];
    const kind = classifyMenuItemIcon(el);
    if (kind === "reading" && !readingItem) readingItem = el;
    else if (kind === "source" && !sourceItem) sourceItem = el;
    else if (kind === "edit" && !livePreviewItem) livePreviewItem = el;
  }

  // Fallback for Obsidian's 3-item editor status menu when a theme overrides one icon class.
  if (len === 3) {
    const matchedCount =
      (readingItem ? 1 : 0) + (sourceItem ? 1 : 0) + (livePreviewItem ? 1 : 0);
    if (matchedCount === 2) {
      for (let i = 0; i < len; i++) {
        const el = items[i];
        if (el !== readingItem && el !== sourceItem && el !== livePreviewItem) {
          if (!readingItem) readingItem = el;
          else if (!livePreviewItem) livePreviewItem = el;
          else if (!sourceItem) sourceItem = el;
          break;
        }
      }
    }
  }

  if (len === 4 && (!readingItem || !sourceItem || !livePreviewItem)) {
    return null;
  }

  if (!readingItem || !livePreviewItem) {
    return null;
  }

  return { readingItem, sourceItem, livePreviewItem };
}

function findCheckmarkNode(item: HTMLElement): Element | null {
  const modChecked = item.querySelector(".menu-item-icon.mod-checked");
  if (modChecked) return modChecked;

  const checkSvg = item.querySelector(".lucide-check");
  if (!checkSvg) return null;

  return (
    Array.from(item.children).find(
      (child) => child === checkSvg || child.contains(checkSvg)
    ) ?? checkSvg
  );
}

function moveCheckmarkToReading(
  readingItem: HTMLElement,
  otherItems: HTMLElement[]
): void {
  let movedCheckNode: Element | null = findCheckmarkNode(readingItem);

  for (const item of otherItems) {
    const checkNode = findCheckmarkNode(item);
    if (checkNode) {
      if (!movedCheckNode) {
        readingItem.appendChild(checkNode);
        movedCheckNode = checkNode;
      } else {
        checkNode.remove();
      }
    }
    if (item.classList.contains("is-checked")) {
      item.classList.remove("is-checked");
    }
    if (item.classList.contains("selected")) {
      item.classList.remove("selected");
    }
  }

  // If Obsidian didn't render a checkmark node yet, create one on the Reading view item.
  if (!movedCheckNode && typeof readingItem.createDiv === "function") {
    const iconDiv = readingItem.createDiv({ cls: "menu-item-icon mod-checked" });
    setIcon(iconDiv, "check");
  }

  readingItem.classList.add("is-checked");
}

function closeMenuElement(menu: HTMLElement): void {
  const doc = menu.ownerDocument ?? activeDocument;
  const escEvent = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  if (typeof menu.dispatchEvent === "function") {
    menu.dispatchEvent(escEvent);
  }
  if (menu.isConnected && doc) {
    doc.dispatchEvent(escEvent);
  }
  if (menu.isConnected) {
    menu.remove();
  }
}

/**
 * Patches Obsidian's editor mode popup menu while the active Markdown tab is in Live Reading:
 * 1. Moves the checkmark (`✓`) from Live Preview / Source mode onto Reading view.
 * 2. Intercepts clicks on Live Preview, Source mode, and Reading view so mode switching never locks up.
 *
 * Returns `true` if the menu was recognized and patched (or already patched).
 */
export function patchEditorModeMenu(
  menu: HTMLElement,
  callbacks: StatusModeMenuCallbacks
): boolean {
  if (!menu.classList.contains("menu")) {
    return false;
  }

  if (menu.dataset.liveReadingPatched === "true") {
    return true;
  }

  const found = identifyEditorModeMenuItems(menu);
  if (!found) {
    return false;
  }

  menu.dataset.liveReadingPatched = "true";

  const { readingItem, sourceItem, livePreviewItem } = found;
  const otherItems = [livePreviewItem, ...(sourceItem ? [sourceItem] : [])];

  // 1. Move checkmark onto Reading view.
  moveCheckmarkToReading(readingItem, otherItems);

  // 2. Clicking "Live Preview" exits Live Reading directly into Live Preview.
  livePreviewItem.addEventListener(
    "click",
    (evt: MouseEvent) => {
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      closeMenuElement(menu);
      callbacks.onSelectLivePreview();
    },
    true
  );

  // 3. Clicking "Source mode" exits Live Reading directly into Source mode.
  if (sourceItem) {
    sourceItem.addEventListener(
      "click",
      (evt: MouseEvent) => {
        evt.preventDefault();
        evt.stopPropagation();
        evt.stopImmediatePropagation();
        closeMenuElement(menu);
        callbacks.onSelectSourceMode();
      },
      true
    );
  }

  // 4. Clicking "Reading view" keeps Live Reading (Alt+Click opens native Reading view).
  readingItem.addEventListener(
    "click",
    (evt: MouseEvent) => {
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      closeMenuElement(menu);
      if (evt.altKey) {
        callbacks.onSelectNativeReading();
      }
    },
    true
  );

  return true;
}
