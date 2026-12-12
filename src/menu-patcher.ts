import { setIcon } from "obsidian";

export const EDIT_ICON_SELECTOR = [
  ".lucide-edit-3",
  ".lucide-edit",
  ".lucide-pencil",
  ".lucide-pencil-line",
  ".lucide-pen-line",
  ".lucide-pen",
  ".lucide-square-pen",
  ".lucide-file-edit",
  ".lucide-file-pen",
  ".lucide-file-pen-line",
].join(", ");

export const READING_ICON_SELECTOR = [
  ".lucide-book-open",
  ".lucide-book-open-check",
].join(", ");

export const SOURCE_ICON_SELECTOR = [
  ".lucide-code-2",
  ".lucide-code",
  ".lucide-code-xml",
].join(", ");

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

/**
 * Identifies the Reading view, Source mode, and Live Preview items inside an Obsidian `.menu`.
 * Uses icon class matching first, with a resilient 3-item fallback if a theme customizes one icon.
 */
export function identifyEditorModeMenuItems(
  menu: HTMLElement
): IdentifiedModeMenuItems | null {
  const items = Array.from(menu.querySelectorAll<HTMLElement>(".menu-item"));
  // Obsidian's status bar editor mode menu has 3 items (Reading view, Live Preview, Source mode).
  // Reject larger menus (such as the tab's "More options" menu, which also contains Reading view
  // and Rename with a pencil icon) so we never hijack unrelated actions.
  if (items.length < 2 || items.length > 4) {
    return null;
  }

  let readingItem =
    items.find((el) => el.querySelector(READING_ICON_SELECTOR) !== null) ?? null;
  let sourceItem =
    items.find((el) => el.querySelector(SOURCE_ICON_SELECTOR) !== null) ?? null;
  let livePreviewItem =
    items.find((el) => el.querySelector(EDIT_ICON_SELECTOR) !== null) ?? null;

  // Fallback for Obsidian's 3-item editor status menu when a theme overrides one icon class.
  if (items.length === 3) {
    const matched = [readingItem, sourceItem, livePreviewItem].filter(Boolean);
    if (matched.length === 2) {
      const remaining = items.find(
        (el) => el !== readingItem && el !== sourceItem && el !== livePreviewItem
      );
      if (remaining) {
        if (!readingItem) readingItem = remaining;
        else if (!livePreviewItem) livePreviewItem = remaining;
        else if (!sourceItem) sourceItem = remaining;
      }
    }
  }

  if (items.length === 4 && (!readingItem || !sourceItem || !livePreviewItem)) {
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
