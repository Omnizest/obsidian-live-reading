import { setIcon } from "obsidian";

const EDIT_ICONS = [
  "lucide-edit-3", "lucide-edit", "lucide-pencil", "lucide-pencil-line", "lucide-pen-line",
  "lucide-pen", "lucide-square-pen", "lucide-file-edit", "lucide-file-pen", "lucide-file-pen-line",
];
const READING_ICONS = ["lucide-book-open", "lucide-book-open-check"];
const SOURCE_ICONS = ["lucide-code-2", "lucide-code", "lucide-code-xml"];

const EDIT_SET = new Set(EDIT_ICONS);
const READING_SET = new Set(READING_ICONS);
const SOURCE_SET = new Set(SOURCE_ICONS);

export const EDIT_ICON_SELECTOR = EDIT_ICONS.map((c) => `.${c}`).join(", ");
export const READING_ICON_SELECTOR = READING_ICONS.map((c) => `.${c}`).join(", ");
export const SOURCE_ICON_SELECTOR = SOURCE_ICONS.map((c) => `.${c}`).join(", ");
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

function classifyItemIcon(item: HTMLElement): "reading" | "source" | "edit" | null {
  const children = item.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (!child.classList.contains("menu-item-icon")) continue;
    const svg = child.firstElementChild;
    if (svg?.classList && typeof svg.classList.length === "number") {
      for (let j = 0; j < svg.classList.length; j++) {
        const cls = svg.classList[j];
        if (READING_SET.has(cls)) return "reading";
        if (SOURCE_SET.has(cls)) return "source";
        if (EDIT_SET.has(cls)) return "edit";
      }
    }
  }
  if (item.querySelector(READING_ICON_SELECTOR)) return "reading";
  if (item.querySelector(SOURCE_ICON_SELECTOR)) return "source";
  if (item.querySelector(EDIT_ICON_SELECTOR)) return "edit";
  return null;
}

export function identifyEditorModeMenuItems(menu: HTMLElement): IdentifiedModeMenuItems | null {
  const items = menu.querySelectorAll<HTMLElement>(".menu-item");
  const len = items.length;
  if (len < 2 || len > 4) return null;

  let readingItem: HTMLElement | null = null;
  let sourceItem: HTMLElement | null = null;
  let livePreviewItem: HTMLElement | null = null;

  for (let i = 0; i < len; i++) {
    const el = items[i];
    const kind = classifyItemIcon(el);
    if (kind === "reading" && !readingItem) readingItem = el;
    else if (kind === "source" && !sourceItem) sourceItem = el;
    else if (kind === "edit" && !livePreviewItem) livePreviewItem = el;
  }

  if (len === 3 && (readingItem ? 1 : 0) + (sourceItem ? 1 : 0) + (livePreviewItem ? 1 : 0) === 2) {
    for (let i = 0; i < len; i++) {
      const el = items[i];
      if (el !== readingItem && el !== sourceItem && el !== livePreviewItem) {
        if (!readingItem) readingItem = el;
        else if (!livePreviewItem) livePreviewItem = el;
        else sourceItem = el;
        break;
      }
    }
  }

  if (!readingItem || !livePreviewItem || (len === 4 && !sourceItem)) return null;
  return { readingItem, sourceItem, livePreviewItem };
}

function findCheckmarkNode(item: HTMLElement): Element | null {
  const modChecked = item.querySelector(".menu-item-icon.mod-checked");
  if (modChecked) return modChecked;
  const checkSvg = item.querySelector(".lucide-check");
  if (!checkSvg) return null;
  for (let i = 0; i < item.children.length; i++) {
    const c = item.children[i];
    if (c === checkSvg || c.contains(checkSvg)) return c;
  }
  return checkSvg;
}

function closeMenuElement(menu: HTMLElement): void {
  const doc = menu.ownerDocument ?? activeDocument;
  const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  if (typeof menu.dispatchEvent === "function") menu.dispatchEvent(esc);
  if (menu.isConnected && doc) doc.dispatchEvent(esc);
  if (menu.isConnected) menu.remove();
}

function hookMenuClick(item: HTMLElement, menu: HTMLElement, fn: (evt: MouseEvent) => void): void {
  item.addEventListener(
    "click",
    (evt: MouseEvent) => {
      evt.preventDefault();
      evt.stopPropagation();
      evt.stopImmediatePropagation();
      closeMenuElement(menu);
      fn(evt);
    },
    true
  );
}

export function patchEditorModeMenu(menu: HTMLElement, callbacks: StatusModeMenuCallbacks): boolean {
  if (!menu.classList.contains("menu")) return false;
  if (menu.dataset.liveReadingPatched === "true") return true;

  const found = identifyEditorModeMenuItems(menu);
  if (!found) return false;

  menu.dataset.liveReadingPatched = "true";
  const { readingItem, sourceItem, livePreviewItem } = found;
  const others = sourceItem ? [livePreviewItem, sourceItem] : [livePreviewItem];

  let movedCheck = findCheckmarkNode(readingItem);
  for (const item of others) {
    const check = findCheckmarkNode(item);
    if (check) {
      if (!movedCheck) {
        readingItem.appendChild(check);
        movedCheck = check;
      } else {
        check.remove();
      }
    }
    item.classList.remove("is-checked", "selected");
  }
  if (!movedCheck && typeof readingItem.createDiv === "function") {
    setIcon(readingItem.createDiv({ cls: "menu-item-icon mod-checked" }), "check");
  }
  readingItem.classList.add("is-checked");

  hookMenuClick(livePreviewItem, menu, () => callbacks.onSelectLivePreview());
  if (sourceItem) hookMenuClick(sourceItem, menu, () => callbacks.onSelectSourceMode());
  hookMenuClick(readingItem, menu, (evt) => {
    if (evt.altKey) callbacks.onSelectNativeReading();
  });

  return true;
}
