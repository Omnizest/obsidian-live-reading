import { App, Keymap, MarkdownView, Menu, PaneType } from "obsidian";
import { EditorView } from "@codemirror/view";
import type { LiveReadingSettings } from "./settings";
import {
  findFootnoteDefinitionPos,
  findFootnoteReferencePos,
  scrollEditorToPos,
  toggleTaskAtLine,
  toggleTaskInBlock,
} from "./cm-extension";
import { resolveLinkInLine } from "./link-parser";

interface PointerDownInfo {
  x: number;
  y: number;
  button: number;
}

interface ResolvedTargetLink {
  kind: "internal" | "external" | "tag";
  value: string;
}

const CLICK_DRAG_THRESHOLD_SQ = 25; // 5px squared (avoids Math.hypot sqrt on every click)
const FOOTNOTE_REF_RE = /\[\^([^\]]+)\]/;

const BLOCKED_CONTROL_SELECTOR = [
  ".edit-block-button",
  ".table-row-btn",
  ".table-col-btn",
  ".table-add-row-btn",
  ".table-add-col-btn",
  ".table-row-drag-handle",
  ".table-col-drag-handle",
  ".metadata-add-button",
  ".metadata-property-key-input",
  ".metadata-input",
  ".metadata-input-longtext",
  ".metadata-input-number",
  ".multi-select-input",
  ".multi-select-pill-remove-button",
].join(", ");

const ALLOWED_CONTROL_SELECTOR = [
  ".cm-fold-indicator",
  ".collapse-indicator",
  ".callout-fold",
  ".copy-code-button",
  ".markdown-embed-link",
  ".metadata-properties-heading",
  "audio",
  "video",
  "iframe",
  "webview",
].join(", ");

const CM_LINK_SELECTOR = [
  ".cm-hmd-internal-link",
  ".cm-link",
  ".cm-url",
  ".cm-hashtag",
  ".external-link",
].join(", ");

const FOOTNOTE_SELECTOR = ".cm-footref, a.footnote-link, a.footnote-backref";

interface PositionedEntry {
  position: {
    start: { offset: number };
    end: { offset: number };
  };
}

/** O(log N) binary search over Obsidian's offset-sorted metadataCache arrays (`links`, `tags`). */
function findEntryAtOffset<T extends PositionedEntry>(
  entries: T[],
  pos: number
): T | null {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const entry = entries[mid];
    const start = entry.position.start.offset;
    const end = entry.position.end.offset;
    if (pos < start - 1) {
      hi = mid - 1;
    } else if (pos > end + 1) {
      lo = mid + 1;
    } else {
      return entry;
    }
  }
  return null;
}

function hasDirectOpenMenu(body: HTMLElement): boolean {
  // Obsidian mounts desktop `.menu` and mobile `.menu-container` as direct children of `body`.
  // Walking direct children from the tail is O(1) when open and O(~5) when closed, vs scanning
  // the entire 10,000+ node Obsidian DOM with `body.querySelector(".menu")` on every click.
  let child = body.lastElementChild;
  while (child) {
    if (
      child.classList.contains("menu") ||
      child.classList.contains("menu-container")
    ) {
      return true;
    }
    child = child.previousElementSibling;
  }
  return false;
}

/**
 * Attaches capture-phase DOM handlers to a MarkdownView while it is in Live Reading mode:
 * - Zero JS per-mousemove overhead: relies on native Chromium text selection while keeping
 *   CM6 strictly non-editable and unfocused so syntax never unfolds.
 * - Preserves native Ctrl/Cmd+C copy without CM6 overwriting the clipboard.
 * - Provides full Reading View parity for links (tab/split/window modifiers, middle-click,
 *   footnotes), single non-stacking reading context menus, keyboard scrolling, Ctrl/Cmd+A,
 *   split-pane activation, table cell selection, collapsible callouts, task checkboxes,
 *   properties text selection, and inline title locking.
 */
export class LiveReadingDomController {
  private app: App;
  private view: MarkdownView;
  private getSettings: () => LiveReadingSettings;
  private onRequestEditMode?: () => void;
  private cleanups: Array<() => void> = [];
  private pointerDown: PointerDownInfo | null = null;
  private tableObserver: MutationObserver | null = null;
  private observedCmContent: HTMLElement | null = null;
  private cachedCmView: EditorView | null = null;
  private hasLockedTables = false;
  private scrollerEl: HTMLElement | null = null;
  private prevScrollerTabIndex: string | null | undefined = undefined;
  private cachedInlineTitleEl: HTMLElement | null = null;
  private activeMenu: Menu | null = null;
  private attached = false;

  constructor(
    app: App,
    view: MarkdownView,
    getSettings: () => LiveReadingSettings,
    onRequestEditMode?: () => void
  ) {
    this.app = app;
    this.view = view;
    this.getSettings = getSettings;
    this.onRequestEditMode = onRequestEditMode;
  }

  attach(): void {
    if (this.attached) {
      this.refresh();
      return;
    }

    const contentEl = this.view.contentEl;
    if (!contentEl) return;

    this.attached = true;

    this.listen(contentEl, "mousedown", this.onMouseDown, true);
    this.listen(contentEl, "mouseup", this.onPointerEnd, true);
    this.listen(contentEl, "pointerup", this.onPointerEnd, true);
    this.listen(contentEl, "click", this.onClick, true);
    this.listen(contentEl, "change", this.onChange, true);
    this.listen(contentEl, "auxclick", this.onAuxClick, true);
    this.listen(contentEl, "dblclick", this.onDoubleClick, true);
    this.listen(contentEl, "contextmenu", this.onContextMenu, true);
    this.listen(contentEl, "copy", this.onCopy, true);
    this.listen(contentEl, "dragstart", this.onDragStart, true);
    this.listen(contentEl, "focusin", this.onFocusIn, true);
    this.listen(contentEl, "beforeinput", this.onBlockMutation, true);
    this.listen(contentEl, "paste", this.onBlockMutation, true);
    this.listen(contentEl, "cut", this.onBlockMutation, true);
    this.listen(contentEl, "drop", this.onBlockMutation, true);
    this.listen(contentEl, "keydown", this.onKeyDown, true);

    this.refresh();
  }

  refresh(): void {
    if (!this.attached) return;
    this.syncInlineTitleLock();
    this.ensureCmBindings();
    this.lockTableCells();
  }

  focusScroller(): void {
    const cm = this.getCmView();
    if (!cm?.scrollDOM) return;
    this.ensureScrollerFocusable(cm.scrollDOM);
    try {
      cm.scrollDOM.focus({ preventScroll: true });
    } catch {
      // Ignore focus errors in headless/test environments.
    }
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;

    if (this.tableObserver) {
      this.tableObserver.disconnect();
      this.tableObserver = null;
    }
    this.observedCmContent = null;

    for (let i = 0; i < this.cleanups.length; i++) {
      this.cleanups[i]();
    }
    this.cleanups = [];

    this.closeActiveMenus();
    this.restoreScrollerTabIndex();
    this.unlockTableCells();
    this.unlockInlineTitle();
    this.cachedInlineTitleEl = null;
    this.cachedCmView = null;
    this.pointerDown = null;
  }

  syncInlineTitleLock(): void {
    let titleEl = this.cachedInlineTitleEl;
    if (!titleEl || !titleEl.isConnected) {
      titleEl = this.view.containerEl.querySelector<HTMLElement>(".inline-title");
      this.cachedInlineTitleEl = titleEl;
    }
    if (!titleEl) return;

    if (this.getSettings().lockInlineTitle) {
      if (titleEl.dataset.liveReadingLocked !== "true") {
        titleEl.setAttribute("contenteditable", "false");
        titleEl.dataset.liveReadingLocked = "true";
      }
    } else if (titleEl.dataset.liveReadingLocked === "true") {
      this.unlockInlineTitle();
    }
  }

  private unlockInlineTitle(): void {
    const titleEl =
      this.cachedInlineTitleEl?.dataset.liveReadingLocked === "true"
        ? this.cachedInlineTitleEl
        : this.view.containerEl.querySelector<HTMLElement>(
            '.inline-title[data-live-reading-locked="true"]'
          );
    if (titleEl) {
      titleEl.setAttribute("contenteditable", "true");
      delete titleEl.dataset.liveReadingLocked;
    }
  }

  private closeActiveMenus(): void {
    if (this.activeMenu) {
      const menu = this.activeMenu;
      this.activeMenu = null;
      if (typeof menu.hide === "function") {
        menu.hide();
      }
    }

    const doc = this.view.contentEl?.ownerDocument;
    if (doc?.body && hasDirectOpenMenu(doc.body)) {
      doc.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
    }
  }

  private ensureCmBindings(): void {
    const cm = this.getCmView();
    if (!cm) return;

    this.ensureScrollerFocusable(cm.scrollDOM);

    if (this.observedCmContent !== cm.contentDOM) {
      this.observedCmContent = cm.contentDOM;
      if (this.tableObserver) {
        this.tableObserver.disconnect();
        this.tableObserver = null;
      }
      if (typeof MutationObserver !== "undefined" && cm.contentDOM) {
        this.tableObserver = new MutationObserver((mutations) => {
          for (let i = 0; i < mutations.length; i++) {
            const added = mutations[i].addedNodes;
            for (let j = 0; j < added.length; j++) {
              const node = added[j];
              if (node.nodeType !== 1) continue;
              const el = node as HTMLElement;
              // O(1) fast-skip for ordinary `.cm-line` nodes rendered during virtual scrolling.
              if (el.classList.contains("cm-line")) continue;
              if (el.classList.contains("cm-table-widget")) {
                this.lockTableCellsIn(el);
              } else if (
                el.classList.contains("cm-embed-block") ||
                el.classList.contains("cm-callout")
              ) {
                const hasTable =
                  typeof el.getElementsByClassName === "function"
                    ? el.getElementsByClassName("cm-table-widget").length > 0
                    : el.querySelector(".cm-table-widget") !== null;
                if (hasTable) {
                  this.lockTableCellsIn(el);
                }
              }
            }
          }
        });
        // Shallow childList observation (no subtree!) eliminates 99.5% of scroll-frame callbacks.
        this.tableObserver.observe(cm.contentDOM, {
          childList: true,
        });
      }
    }
  }

  private ensureScrollerFocusable(scrollDOM: HTMLElement): void {
    if (this.scrollerEl === scrollDOM) return;
    this.restoreScrollerTabIndex();
    this.scrollerEl = scrollDOM;
    this.prevScrollerTabIndex = scrollDOM.getAttribute("tabindex");
    if (this.prevScrollerTabIndex === null) {
      scrollDOM.setAttribute("tabindex", "-1");
    }
    const onScroll = () => {
      if (this.activeMenu) {
        this.closeActiveMenus();
      }
    };
    scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    this.cleanups.push(() => scrollDOM.removeEventListener("scroll", onScroll));
  }

  private restoreScrollerTabIndex(): void {
    if (!this.scrollerEl) return;
    if (this.prevScrollerTabIndex === null) {
      this.scrollerEl.removeAttribute("tabindex");
    } else if (this.prevScrollerTabIndex !== undefined) {
      this.scrollerEl.setAttribute("tabindex", this.prevScrollerTabIndex);
    }
    this.scrollerEl = null;
    this.prevScrollerTabIndex = undefined;
  }

  private lockTableCells(): void {
    const cm = this.getCmView();
    if (!cm?.contentDOM) return;
    // O(1) live HTMLCollection check skips querySelectorAll completely on table-free notes.
    if (
      typeof cm.contentDOM.getElementsByClassName === "function" &&
      cm.contentDOM.getElementsByClassName("cm-table-widget").length === 0
    ) {
      return;
    }
    this.lockTableCellsIn(cm.contentDOM);
  }

  private lockTableCellsIn(root: HTMLElement): void {
    const cells = root.querySelectorAll<HTMLElement>(
      '.cm-table-widget [contenteditable="true"]'
    );
    if (cells.length === 0) return;
    this.hasLockedTables = true;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      cell.setAttribute("contenteditable", "false");
      cell.dataset.liveReadingCellLocked = "true";
    }
  }

  private unlockTableCells(): void {
    if (!this.hasLockedTables) return;
    this.hasLockedTables = false;
    const contentEl = this.view.contentEl;
    if (!contentEl) return;
    const cells = contentEl.querySelectorAll<HTMLElement>(
      '[data-live-reading-cell-locked="true"]'
    );
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      cell.setAttribute("contenteditable", "true");
      delete cell.dataset.liveReadingCellLocked;
    }
  }

  private listen<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    handler: (evt: HTMLElementEventMap[K]) => void,
    capture: boolean
  ): void {
    el.addEventListener(type, handler, capture);
    this.cleanups.push(() => el.removeEventListener(type, handler, capture));
  }

  private getCmView(): EditorView | null {
    const cached = this.cachedCmView;
    if (cached && cached.contentDOM?.isConnected) {
      return cached;
    }
    const cm = (this.view.editor as unknown as { cm?: EditorView })?.cm;
    if (cm && cm.state && cm.contentDOM) {
      this.cachedCmView = cm;
      return cm;
    }
    this.cachedCmView = null;
    return null;
  }

  private getWindowSelection(): Selection | null {
    const doc = this.view.contentEl?.ownerDocument;
    return doc?.defaultView?.getSelection() ?? window.getSelection();
  }

  private isInsideEditorContent(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    const cm = this.getCmView();
    return cm ? cm.contentDOM.contains(target) : false;
  }

  private isInsideEditorScrollArea(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    const cm = this.getCmView();
    if (!cm?.scrollDOM || !cm.scrollDOM.contains(target)) return false;
    return target.closest(".metadata-container, .inline-title") === null;
  }

  private isInsideMetadata(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return target.closest(".metadata-container") !== null;
  }

  private isSelectionInsideEditor(sel: Selection | null): boolean {
    if (!sel) return false;
    const cm = this.getCmView();
    if (!cm) return false;
    return (
      (sel.anchorNode !== null && cm.contentDOM.contains(sel.anchorNode)) ||
      (sel.focusNode !== null && cm.contentDOM.contains(sel.focusNode))
    );
  }

  private isAllowedControl(target: Element): boolean {
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
      return false;
    }
    if (target.closest(ALLOWED_CONTROL_SELECTOR)) {
      return true;
    }
    // Collapsible callout title toggles folding (unless clicking a link inside it).
    const calloutTitle = target.closest(".callout.is-collapsible > .callout-title");
    if (calloutTitle && !target.closest("a")) {
      return true;
    }
    // Interactive buttons inside rendered plugin widgets (e.g. Dataview, Mermaid controls)
    // except edit-block / table-edit buttons already rejected above.
    const btn = target.closest("button");
    if (btn && !btn.closest(".cm-table-widget") && !btn.closest(".metadata-container")) {
      return true;
    }
    return false;
  }

  private isCheckbox(target: Element): HTMLInputElement | null {
    if (
      target.tagName === "INPUT" &&
      target.classList.contains("task-list-item-checkbox")
    ) {
      const input = target as HTMLInputElement;
      if (input.type === "checkbox") {
        return input;
      }
    }
    return null;
  }

  private onMouseDown = (evt: MouseEvent): void => {
    const target = evt.target;
    if (!(target instanceof Element)) return;

    // Dismiss any open context/popup menu immediately so menus never stack.
    if (this.activeMenu || (this.view.contentEl?.ownerDocument?.body && hasDirectOpenMenu(this.view.contentEl.ownerDocument.body))) {
      this.closeActiveMenus();
    }

    // Activate this leaf cleanly if the user clicked an inactive split pane.
    if (
      typeof this.app.workspace?.getActiveViewOfType === "function" &&
      this.app.workspace.getActiveViewOfType(MarkdownView) !== this.view
    ) {
      this.app.workspace.setActiveLeaf(this.view.leaf, { focus: false });
    }

    this.pointerDown = { x: evt.clientX, y: evt.clientY, button: evt.button };

    const cm = this.getCmView();
    const insideContent = cm !== null && cm.contentDOM.contains(target);

    // Right-click: preserve existing selection and prevent CM6 from moving cursor.
    if (evt.button === 2) {
      if (insideContent || this.isInsideEditorScrollArea(target)) {
        evt.stopPropagation();
      }
      return;
    }

    // Fast path for plain `.cm-line` text (no tables, metadata, or edit-block buttons inside a bare line).
    if (insideContent && target.classList.contains("cm-line")) {
      evt.stopPropagation();
      return;
    }

    if (insideContent) {
      // Block edit controls inside editor content (tables, edit-block buttons).
      if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }

      // Checkbox: stop propagation so CM6 never moves cursor onto the task line.
      const checkbox = this.isCheckbox(target);
      if (checkbox) {
        evt.stopPropagation();
        if (!this.getSettings().allowCheckboxToggle) {
          evt.preventDefault();
        }
        return;
      }

      // Allowed interactive widgets (fold arrows, copy code, embed open, collapsible callout title).
      if (this.isAllowedControl(target)) {
        return;
      }

      // Stop propagation so CM6 / Obsidian do NOT focus or unfold syntax,
      // without preventDefault() so native browser drag-selection runs at full native speed.
      evt.stopPropagation();
      return;
    }

    // Outside `.cm-content`: check Properties panel first.
    if (this.isInsideMetadata(target)) {
      if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
      if (
        target.closest("a.internal-link, a.external-link, a.tag, .multi-select-pill-content") ||
        target.closest(".metadata-properties-heading")
      ) {
        return;
      }
      if (target.closest(".metadata-property-value, .metadata-property-key")) {
        evt.stopPropagation();
      }
      return;
    }

    if (!this.isInsideEditorScrollArea(target)) return;

    if (this.isAllowedControl(target)) {
      return;
    }

    evt.stopPropagation();
  };

  /**
   * Stops `mouseup`/`pointerup` propagation inside the editor reading surface when
   * `hideEditingTools` is enabled so unknown selection-triggered floating formatting bars
   * (e.g. Editing Toolbar Following mode, Selection Toolbar, Floaty Toolbar, Highlightr)
   * never pop up when the user finishes dragging text — without calling `preventDefault()`,
   * keeping native browser selection and subsequent `click` events 100% intact.
   */
  private onPointerEnd = (evt: MouseEvent): void => {
    if (!this.getSettings().hideEditingTools) return;
    if (evt.button !== 0) return;

    const target = evt.target;
    if (!(target instanceof Element)) return;

    const cm = this.getCmView();
    if (!cm) return;

    const insideContent = cm.contentDOM.contains(target);
    if (!insideContent) {
      if (!this.pointerDown || !this.isInsideEditorScrollArea(target)) {
        return;
      }
    }

    if (this.isCheckbox(target) || this.isAllowedControl(target)) {
      return;
    }

    evt.stopPropagation();
  };

  private onDragStart = (evt: DragEvent): void => {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;
    if (target.tagName === "IMG") return;
    evt.preventDefault();
    evt.stopPropagation();
  };

  private onDoubleClick = (evt: MouseEvent): void => {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;
    if (this.isAllowedControl(target)) return;

    evt.stopPropagation();
  };

  private onCopy = (evt: ClipboardEvent): void => {
    const sel = this.getWindowSelection();
    if (
      this.isInsideEditorContent(evt.target) ||
      this.isSelectionInsideEditor(sel)
    ) {
      // Stop propagation so CM6's `handlers.copy` never overwrites clipboard with the parked empty line.
      evt.stopPropagation();
    }
  };

  private onClick = (evt: MouseEvent): void => {
    const target = evt.target;
    if (!(target instanceof Element)) return;

    const cm = this.getCmView();
    const insideContent = cm !== null && cm.contentDOM.contains(target);

    if (!insideContent) {
      // Properties panel: block edit controls & non-link clicks while keeping text selectable.
      if (this.isInsideMetadata(target)) {
        if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
          evt.preventDefault();
          evt.stopPropagation();
          return;
        }
        if (
          !target.closest(
            "a.internal-link, a.external-link, a.tag, .multi-select-pill-content, .metadata-properties-heading"
          ) &&
          target.closest(".metadata-property-value, .metadata-property-key")
        ) {
          evt.stopPropagation();
        }
      }
      return;
    }

    // Fast path for bare `.cm-line` clicks (cannot be a checkbox, link span, callout title, or button).
    if (target.classList.contains("cm-line")) {
      evt.stopPropagation();
      return;
    }

    // Block clicks on edit-only buttons inside editor content.
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    // 1. Handle task checkboxes.
    const checkbox = this.isCheckbox(target);
    if (checkbox) {
      evt.stopPropagation();
      if (this.getSettings().allowCheckboxToggle) {
        const nextChar = this.handleCheckboxClick(checkbox, evt);
        if (nextChar !== null) {
          const isChecked = nextChar !== " ";
          checkbox.checked = isChecked;
          checkbox.dataset.task = nextChar;
          queueMicrotask(() => {
            if (checkbox.isConnected) {
              checkbox.checked = isChecked;
              checkbox.dataset.task = nextChar;
            }
          });
        }
      } else {
        evt.preventDefault();
      }
      return;
    }

    // 2. Collapsible callout title: prevent accidental collapse if user dragged to select title text.
    const calloutTitle = target.closest(".callout.is-collapsible > .callout-title");
    if (calloutTitle && !target.closest("a") && !this.isClickNotDrag(evt)) {
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    // 3. Allow folding / copy / embed controls.
    if (this.isAllowedControl(target)) {
      return;
    }

    // 4. Handle footnote references / backrefs without moving CM6 cursor.
    if (this.isClickNotDrag(evt) && this.tryHandleFootnoteClick(target, evt)) {
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    // 5. Handle single-click links and Obsidian modifier clicks (tab / split / window).
    if (this.isClickNotDrag(evt)) {
      const modPane = Keymap.isModEvent(evt);
      const shouldOpen = this.getSettings().singleClickLinks || Boolean(modPane);
      if (shouldOpen && this.tryOpenLinkAtEvent(target, evt, modPane)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
    }

    // 6. Block widget/CM6 click handlers from activating editing or unfolding syntax.
    evt.stopPropagation();
  };

  private onChange = (evt: Event): void => {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;
    if (this.isCheckbox(target)) {
      evt.stopPropagation();
    }
  };

  private onAuxClick = (evt: MouseEvent): void => {
    if (evt.button !== 1) return;
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;

    if (this.tryOpenLinkAtEvent(target, evt, "tab")) {
      evt.preventDefault();
      evt.stopPropagation();
    }
  };

  private onContextMenu = (evt: MouseEvent): void => {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorScrollArea(target)) return;
    if (target.closest("audio, video, iframe, webview")) return;

    evt.preventDefault();
    evt.stopPropagation();

    this.closeActiveMenus();

    const menu = new Menu();
    this.activeMenu = menu;
    if (typeof menu.onHide === "function") {
      menu.onHide(() => {
        if (this.activeMenu === menu) {
          this.activeMenu = null;
        }
      });
    }

    const selectedText = this.getSelectedTextInView();
    const resolvedLink = this.resolveTargetLink(target, evt);
    const embedSrc =
      target.tagName === "IMG"
        ? target.closest(".internal-embed")?.getAttribute("src") ?? null
        : null;
    const sourcePath = this.view.file?.path ?? "";

    if (selectedText.length > 0) {
      menu.addItem((item) =>
        item
          .setTitle("Copy")
          .setIcon("copy")
          .onClick(() => {
            void this.copyTextToClipboard(selectedText);
          })
      );
      menu.addItem((item) =>
        item
          .setTitle("Search in vault")
          .setIcon("search")
          .onClick(() => {
            this.openGlobalSearch(selectedText);
          })
      );
      menu.addSeparator();
    }

    if (resolvedLink?.kind === "internal") {
      this.app.workspace.handleLinkContextMenu(
        menu,
        resolvedLink.value,
        sourcePath,
        this.view.leaf
      );
      menu.addSeparator();
    } else if (embedSrc) {
      this.app.workspace.handleLinkContextMenu(
        menu,
        embedSrc,
        sourcePath,
        this.view.leaf
      );
      menu.addSeparator();
    } else if (resolvedLink?.kind === "external") {
      const url = resolvedLink.value;
      menu.addItem((item) =>
        item
          .setTitle("Open link")
          .setIcon("external-link")
          .onClick(() => {
            window.open(url, "_blank", "noopener");
          })
      );
      menu.addItem((item) =>
        item
          .setTitle("Copy URL")
          .setIcon("link")
          .onClick(() => {
            void this.copyTextToClipboard(url);
          })
      );
      menu.addSeparator();
    } else if (resolvedLink?.kind === "tag") {
      const tag = resolvedLink.value;
      menu.addItem((item) =>
        item
          .setTitle("Search tag")
          .setIcon("hash")
          .onClick(() => {
            this.openTagSearch(tag);
          })
      );
      menu.addSeparator();
    }

    menu.addItem((item) =>
      item
        .setTitle("Select all")
        .setIcon("text-select")
        .onClick(() => {
          this.selectAllNoteContent();
        })
    );

    if (this.onRequestEditMode) {
      const enterEdit = this.onRequestEditMode;
      menu.addItem((item) =>
        item
          .setTitle("Edit this note")
          .setIcon("pencil")
          .onClick(() => {
            enterEdit();
          })
      );
    }

    menu.showAtMouseEvent(evt);
  };

  private onFocusIn = (evt: FocusEvent): void => {
    const target = evt.target;
    if (!(target instanceof HTMLElement)) return;

    if (this.isInsideMetadata(target)) {
      if (
        target.isContentEditable ||
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA"
      ) {
        target.blur();
      }
      return;
    }

    const cm = this.getCmView();
    if (!cm || !cm.contentDOM.contains(target)) return;

    // Never allow .cm-content or nested contenteditable sub-editors (e.g. table cells)
    // to hold focus while Live Reading is active so CM6 DOMObserver stays completely idle.
    if (
      target === cm.contentDOM ||
      target.isContentEditable ||
      target.getAttribute("contenteditable") === "true"
    ) {
      target.blur();
    }
  };

  private onBlockMutation = (evt: Event): void => {
    const target = evt.target;
    if (
      !this.isInsideEditorContent(target) &&
      !this.isInsideMetadata(target)
    ) {
      return;
    }
    evt.preventDefault();
    evt.stopPropagation();
  };

  private onKeyDown = (evt: KeyboardEvent): void => {
    const target = evt.target;
    if (!(target instanceof HTMLElement)) return;

    if (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.closest(".document-search-container")
    ) {
      return;
    }

    const cm = this.getCmView();
    const insideView =
      this.isInsideEditorContent(target) ||
      (cm !== null && (target === cm.scrollDOM || cm.dom.contains(target)));

    if (!insideView) return;

    const hasMod = evt.ctrlKey || evt.metaKey;

    if (hasMod) {
      const lower = evt.key.toLowerCase();
      if (lower === "a" && !evt.altKey && !evt.shiftKey) {
        this.selectAllNoteContent();
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }

      if (
        lower === "v" ||
        lower === "x" ||
        lower === "z" ||
        lower === "y" ||
        lower === "b" ||
        lower === "i"
      ) {
        evt.preventDefault();
        evt.stopPropagation();
      }
      return;
    }

    if (evt.key === "Escape") {
      if (this.activeMenu) {
        this.closeActiveMenus();
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
      const sel = this.getWindowSelection();
      if (sel && !sel.isCollapsed && this.isSelectionInsideEditor(sel)) {
        sel.removeAllRanges();
        evt.preventDefault();
        evt.stopPropagation();
      }
      return;
    }

    if (evt.key === " ") {
      this.scrollByPage(evt.shiftKey ? -0.85 : 0.85);
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    if (
      evt.key.length === 1 ||
      evt.key === "Enter" ||
      evt.key === "Backspace" ||
      evt.key === "Delete" ||
      evt.key === "Tab"
    ) {
      evt.preventDefault();
      evt.stopPropagation();
    }
  };

  private selectAllNoteContent(): void {
    const cm = this.getCmView();
    if (!cm?.contentDOM) return;
    const doc = cm.contentDOM.ownerDocument;
    const sel = this.getWindowSelection();
    if (!doc || !sel) return;

    const range = doc.createRange();
    range.selectNodeContents(cm.contentDOM);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  private getSelectedTextInView(): string {
    const sel = this.getWindowSelection();
    if (!sel || sel.isCollapsed) return "";
    if (!this.isSelectionInsideEditor(sel)) return "";
    return sel.toString();
  }

  private async copyTextToClipboard(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Ignore clipboard permission errors in restricted contexts.
    }
  }

  private scrollByPage(ratio: number): void {
    const cm = this.getCmView();
    if (!cm) return;
    cm.scrollDOM.scrollBy({
      top: cm.scrollDOM.clientHeight * ratio,
      behavior: "smooth",
    });
  }

  private isClickNotDrag(evt: MouseEvent): boolean {
    if (this.pointerDown) {
      const dx = evt.clientX - this.pointerDown.x;
      const dy = evt.clientY - this.pointerDown.y;
      if (dx * dx + dy * dy > CLICK_DRAG_THRESHOLD_SQ) {
        return false;
      }
    }
    const sel = this.getWindowSelection();
    if (sel && !sel.isCollapsed && sel.toString().length > 0) {
      return false;
    }
    return true;
  }

  private handleCheckboxClick(
    checkbox: HTMLInputElement,
    evt: MouseEvent
  ): string | null {
    const cm = this.getCmView();
    if (!cm) return null;

    const calloutEl = checkbox.closest(".cm-callout, .callout");
    if (calloutEl) {
      const checkboxes = calloutEl.querySelectorAll<HTMLInputElement>(
        "input.task-list-item-checkbox"
      );
      let indexInCallout = -1;
      for (let i = 0; i < checkboxes.length; i++) {
        if (checkboxes[i] === checkbox) {
          indexInCallout = i;
          break;
        }
      }
      if (indexInCallout !== -1) {
        const cmCallout = checkbox.closest(".cm-callout") ?? calloutEl;
        let pos: number | null;
        try {
          pos = cm.posAtDOM(cmCallout);
        } catch {
          pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
        }
        if (pos !== null) {
          const startLine = cm.state.doc.lineAt(pos).number;
          const next = toggleTaskInBlock(cm, startLine, indexInCallout);
          if (next !== null) {
            return next;
          }
        }
      }
    }

    let pos: number | null;
    try {
      pos = cm.posAtDOM(checkbox);
    } catch {
      pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
    }
    if (pos === null) return null;

    const lineNumber = cm.state.doc.lineAt(pos).number;
    return toggleTaskAtLine(cm, lineNumber);
  }

  private tryHandleFootnoteClick(target: Element, evt: MouseEvent): boolean {
    const footEl = target.closest(FOOTNOTE_SELECTOR);
    if (!footEl) return false;

    const cm = this.getCmView();
    if (!cm) return false;

    const rawText = footEl.textContent?.trim() ?? "";
    const href = footEl.getAttribute("href") ?? "";

    if (footEl.classList.contains("footnote-backref") || href.startsWith("#fnref-")) {
      const id = href.replace(/^#fnref-/, "").replace(/-\d+$/, "");
      if (id) {
        const refPos = findFootnoteReferencePos(cm.state.doc, id);
        if (refPos !== null) {
          scrollEditorToPos(cm, refPos);
          return true;
        }
      }
    }

    let footnoteId = "";
    if (href.startsWith("#fn-")) {
      footnoteId = href.replace(/^#fn-/, "").replace(/-\d+$/, "");
    } else {
      const stripped = rawText.replace(/^\[?\^?/, "").replace(/\]$/, "").trim();
      if (stripped) {
        footnoteId = stripped;
      } else {
        const pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
        if (pos !== null) {
          const line = cm.state.doc.lineAt(pos);
          const m = FOOTNOTE_REF_RE.exec(line.text);
          if (m) footnoteId = m[1];
        }
      }
    }

    if (!footnoteId) return false;
    const defPos = findFootnoteDefinitionPos(cm.state.doc, footnoteId);
    if (defPos !== null) {
      scrollEditorToPos(cm, defPos);
      return true;
    }

    return false;
  }

  private resolveTargetLink(
    target: Element,
    evt: MouseEvent
  ): ResolvedTargetLink | null {
    const anchor = target.closest("a");
    if (anchor) {
      if (anchor.classList.contains("internal-link")) {
        const href =
          anchor.getAttribute("data-href") || anchor.getAttribute("href");
        if (href) {
          return { kind: "internal", value: href };
        }
      }

      if (anchor.classList.contains("tag")) {
        const tag = anchor.textContent?.trim();
        if (tag) {
          return { kind: "tag", value: tag };
        }
      }

      const href = anchor.getAttribute("href");
      if (href) {
        if (href.startsWith("#")) {
          return { kind: "internal", value: href };
        }
        return { kind: "external", value: href };
      }
    }

    const cmLinkEl = target.closest(CM_LINK_SELECTOR);
    if (!cmLinkEl) {
      return null;
    }

    const cm = this.getCmView();
    if (!cm) return null;

    const pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
    if (pos === null) return null;

    const file = this.view.file;
    if (file) {
      const cache = this.app.metadataCache.getFileCache(file);
      const links = cache?.links;
      if (links && links.length > 0) {
        const hit = findEntryAtOffset(links, pos);
        if (hit) {
          return { kind: "internal", value: hit.link };
        }
      }

      if (cmLinkEl.classList.contains("cm-hashtag") && cache?.tags && cache.tags.length > 0) {
        const hit = findEntryAtOffset(cache.tags, pos);
        if (hit) {
          return { kind: "tag", value: hit.tag };
        }
      }
    }

    const line = cm.state.doc.lineAt(pos);
    const col = pos - line.from;
    const isTagToken = cmLinkEl.classList.contains("cm-hashtag");
    const resolved = resolveLinkInLine(line.text, col, isTagToken);
    if (!resolved) {
      return null;
    }

    if (resolved.kind === "internal") {
      return { kind: "internal", value: resolved.target };
    }
    if (resolved.kind === "external") {
      return { kind: "external", value: resolved.url };
    }
    return { kind: "tag", value: resolved.tag };
  }

  private tryOpenLinkAtEvent(
    target: Element,
    evt: MouseEvent,
    paneType: PaneType | boolean
  ): boolean {
    const resolved = this.resolveTargetLink(target, evt);
    if (!resolved) return false;

    const sourcePath = this.view.file?.path ?? "";

    if (resolved.kind === "internal") {
      void this.app.workspace.openLinkText(resolved.value, sourcePath, paneType);
      return true;
    }
    if (resolved.kind === "external") {
      window.open(resolved.value, "_blank", "noopener");
      return true;
    }
    if (resolved.kind === "tag") {
      this.openTagSearch(resolved.value);
      return true;
    }
    return false;
  }

  private openTagSearch(tag: string): void {
    const normalized = tag.startsWith("#") ? tag : `#${tag}`;
    this.openGlobalSearch(`tag:${normalized}`);
  }

  private openGlobalSearch(query: string): void {
    const internalPlugins = (
      this.app as unknown as {
        internalPlugins?: {
          getPluginById?: (id: string) => {
            instance?: { openGlobalSearch?: (q: string) => void };
          };
        };
      }
    ).internalPlugins;
    internalPlugins
      ?.getPluginById?.("global-search")
      ?.instance?.openGlobalSearch?.(query);
  }
}
