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
import {
  TABLE_DRAGGING_CLASS,
  TableGrid,
  TableRectSelection,
  applyTableSelectionHighlight,
  buildTableGrid,
  clearTableSelectionHighlight,
  computeTableRect,
  formatTableSelectionAsTsv,
} from "./table-selection";

interface PointerDownInfo { x: number; y: number; button: number; }
interface ResolvedTargetLink { kind: "internal" | "external" | "tag"; value: string; }
interface PositionedEntry { position: { start: { offset: number }; end: { offset: number } }; }

const CLICK_DRAG_THRESHOLD_SQ = 25;
const FOOTNOTE_REF_RE = /\[\^([^\]]+)\]/;

const BLOCKED_CONTROL_SELECTOR =
  ".edit-block-button, .table-row-btn, .table-col-btn, .table-add-row-btn, .table-add-col-btn, .table-row-drag-handle, .table-col-drag-handle";
const ALLOWED_CONTROL_SELECTOR =
  ".cm-fold-indicator, .collapse-indicator, .callout-fold, .copy-code-button, .markdown-embed-link, .metadata-properties-heading, audio, video, iframe, webview";
const CM_LINK_SELECTOR = ".cm-hmd-internal-link, .cm-link, .cm-url, .cm-hashtag, .external-link";
const FOOTNOTE_SELECTOR = ".cm-footref, a.footnote-link, a.footnote-backref";

function findEntryAtOffset<T extends PositionedEntry>(entries: T[], pos: number): T | null {
  let lo = 0;
  let hi = entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const entry = entries[mid];
    if (pos < entry.position.start.offset - 1) hi = mid - 1;
    else if (pos > entry.position.end.offset + 1) lo = mid + 1;
    else return entry;
  }
  return null;
}

function hasDirectOpenMenu(body: HTMLElement): boolean {
  let child = body.lastElementChild;
  while (child) {
    if (child.classList.contains("menu") || child.classList.contains("menu-container")) return true;
    child = child.previousElementSibling;
  }
  return false;
}

function asElement(target: EventTarget | null): Element | null {
  const n = target as { nodeType?: number } | null;
  return n && n.nodeType === 1 ? (n as unknown as Element) : null;
}

export class LiveReadingDomController {
  private cleanups: Array<() => void> = [];
  private pointerDown: PointerDownInfo | null = null;
  private tableDragCleanup: (() => void) | null = null;
  private tableSelectionCleanup: (() => void) | null = null;
  private activeTableSelection: TableRectSelection | null = null;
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
    private app: App,
    private view: MarkdownView,
    private getSettings: () => LiveReadingSettings,
    private onRequestEditMode?: (selection?: { anchor: number; head: number }) => void
  ) {}

  attach(): void {
    if (this.attached) { this.refresh(); return; }
    const contentEl = this.view.contentEl;
    if (!contentEl) return;

    this.attached = true;
    this.listen(contentEl, "pointerdown", this.onPointerDown, true);
    this.listen(contentEl, "mousedown", this.onMouseDown, true);
    this.listen(contentEl, "mouseup", this.onMouseUp, true);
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
    try { cm.scrollDOM.focus({ preventScroll: true }); } catch { /* headless */ }
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.tableObserver?.disconnect();
    this.tableObserver = null;
    this.observedCmContent = null;
    for (let i = 0; i < this.cleanups.length; i++) this.cleanups[i]();
    this.cleanups = [];
    this.stopTableDrag();
    this.clearTableRectSelection();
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
        : this.view.containerEl.querySelector<HTMLElement>('.inline-title[data-live-reading-locked="true"]');
    if (titleEl) {
      titleEl.setAttribute("contenteditable", "true");
      delete titleEl.dataset.liveReadingLocked;
    }
  }

  private closeActiveMenus(): void {
    if (this.activeMenu) {
      const menu = this.activeMenu;
      this.activeMenu = null;
      if (typeof menu.hide === "function") menu.hide();
    }
    const doc = this.view.contentEl?.ownerDocument;
    if (doc?.body && hasDirectOpenMenu(doc.body)) {
      doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }
  }

  private ensureCmBindings(): void {
    const cm = this.getCmView();
    if (!cm) return;
    this.ensureScrollerFocusable(cm.scrollDOM);

    if (this.observedCmContent === cm.contentDOM) return;
    this.observedCmContent = cm.contentDOM;
    this.tableObserver?.disconnect();
    this.tableObserver = null;

    if (typeof MutationObserver !== "undefined" && cm.contentDOM) {
      this.tableObserver = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (node.nodeType !== 1) continue;
            const el = node as HTMLElement;
            if (el.classList.contains("cm-line")) continue;
            if (el.classList.contains("cm-table-widget")) {
              this.lockTableCellsIn(el);
            } else if (el.classList.contains("cm-embed-block") || el.classList.contains("cm-callout")) {
              const hasTable =
                typeof el.getElementsByClassName === "function"
                  ? el.getElementsByClassName("cm-table-widget").length > 0
                  : el.querySelector(".cm-table-widget") !== null;
              if (hasTable) this.lockTableCellsIn(el);
            }
          }
        }
      });
      this.tableObserver.observe(cm.contentDOM, { childList: true });
    }
  }

  private ensureScrollerFocusable(scrollDOM: HTMLElement): void {
    if (this.scrollerEl === scrollDOM) return;
    this.restoreScrollerTabIndex();
    this.scrollerEl = scrollDOM;
    this.prevScrollerTabIndex = scrollDOM.getAttribute("tabindex");
    if (this.prevScrollerTabIndex === null) scrollDOM.setAttribute("tabindex", "-1");
    const onScroll = () => { if (this.activeMenu) this.closeActiveMenus(); };
    scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    this.cleanups.push(() => scrollDOM.removeEventListener("scroll", onScroll));
  }

  private restoreScrollerTabIndex(): void {
    if (!this.scrollerEl) return;
    if (this.prevScrollerTabIndex === null) this.scrollerEl.removeAttribute("tabindex");
    else if (this.prevScrollerTabIndex !== undefined) this.scrollerEl.setAttribute("tabindex", this.prevScrollerTabIndex);
    this.scrollerEl = null;
    this.prevScrollerTabIndex = undefined;
  }

  private lockTableCells(): void {
    const cm = this.getCmView();
    if (!cm?.contentDOM) return;
    if (
      typeof cm.contentDOM.getElementsByClassName === "function" &&
      cm.contentDOM.getElementsByClassName("cm-table-widget").length === 0
    ) {
      return;
    }
    this.lockTableCellsIn(cm.contentDOM);
  }

  private lockTableCellsIn(root: HTMLElement): void {
    const cells = root.querySelectorAll<HTMLElement>('.cm-table-widget [contenteditable="true"]');
    if (cells.length > 0) {
      this.hasLockedTables = true;
      for (let i = 0; i < cells.length; i++) {
        cells[i].setAttribute("contenteditable", "false");
        cells[i].dataset.liveReadingCellLocked = "true";
      }
    }
    const stale = root.querySelectorAll(
      ".cm-table-widget .is-selected, .cm-table-widget .table-cell-selected, .cm-table-widget .selected"
    );
    for (let i = 0; i < stale.length; i++) stale[i].classList.remove("is-selected", "table-cell-selected", "selected");
  }

  private unlockTableCells(): void {
    if (!this.hasLockedTables) return;
    this.hasLockedTables = false;
    const cells = this.view.contentEl?.querySelectorAll<HTMLElement>('[data-live-reading-cell-locked="true"]');
    if (!cells) return;
    for (let i = 0; i < cells.length; i++) {
      cells[i].setAttribute("contenteditable", "true");
      delete cells[i].dataset.liveReadingCellLocked;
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
    if (this.cachedCmView?.contentDOM?.isConnected) return this.cachedCmView;
    const cm = (this.view.editor as unknown as { cm?: EditorView })?.cm;
    this.cachedCmView = cm && cm.state && cm.contentDOM ? cm : null;
    return this.cachedCmView;
  }

  private getWindowSelection(): Selection | null {
    return this.view.contentEl?.ownerDocument?.defaultView?.getSelection() ?? window.getSelection();
  }

  private isInsideEditorContent(target: EventTarget | null): boolean {
    const cm = this.getCmView();
    return cm !== null && target instanceof Node && cm.contentDOM.contains(target);
  }

  private isInsideEditorScrollArea(target: EventTarget | null): boolean {
    const el = asElement(target);
    const cm = this.getCmView();
    return el !== null && cm !== null && cm.scrollDOM.contains(el) && el.closest(".metadata-container, .inline-title") === null;
  }

  private isSelectionInsideEditor(sel: Selection | null): boolean {
    const cm = this.getCmView();
    if (!sel || !cm) return false;
    return (
      (sel.anchorNode !== null && cm.contentDOM.contains(sel.anchorNode)) ||
      (sel.focusNode !== null && cm.contentDOM.contains(sel.focusNode))
    );
  }

  private isAllowedControl(target: Element): boolean {
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) return false;
    if (target.closest(ALLOWED_CONTROL_SELECTOR)) return true;
    if (target.closest(".callout.is-collapsible > .callout-title") && !target.closest("a")) return true;
    const btn = target.closest("button");
    return Boolean(btn && !btn.closest(".cm-table-widget") && !btn.closest(".metadata-container"));
  }

  private isCheckbox(target: Element): HTMLInputElement | null {
    if (target.tagName === "INPUT" && target.classList.contains("task-list-item-checkbox")) {
      const input = target as HTMLInputElement;
      if (input.type === "checkbox") return input;
    }
    return null;
  }

  private onPointerDown = (evt: PointerEvent): void => {
    const target = asElement(evt.target);
    if (!target) return;

    const tableWidget = target.closest(".cm-table-widget");
    if (!tableWidget) {
      if (this.activeTableSelection) this.clearTableRectSelection();
      return;
    }
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) { evt.preventDefault(); evt.stopPropagation(); return; }
    if (this.isCheckbox(target) || this.isAllowedControl(target)) return;

    const cell = target.closest<HTMLTableCellElement>("td, th");
    if (evt.button === 2) {
      if (this.activeTableSelection && (!cell || !this.activeTableSelection.cells.has(cell))) {
        this.clearTableRectSelection();
      }
      evt.stopPropagation();
      return;
    }

    if (this.activeTableSelection) this.clearTableRectSelection();
    if (evt.button === 0 && cell) {
      const table = cell.closest<HTMLTableElement>("table");
      if (table && tableWidget.contains(table)) this.startTableDrag(table, cell);
    }
    evt.stopPropagation();
  };

  private startTableDrag(table: HTMLTableElement, startCell: HTMLTableCellElement): void {
    this.stopTableDrag();
    const doc = table.ownerDocument ?? activeDocument;
    const win = doc?.defaultView ?? window;
    if (!doc || !win) return;

    let grid: TableGrid | null = null;
    let isRectMode = false;
    let lastEndCell = startCell;

    const onMove = (moveEvt: PointerEvent): void => {
      if (typeof moveEvt.buttons === "number" && (moveEvt.buttons & 1) === 0) { finishDrag(); return; }

      let hitEl = asElement(moveEvt.target);
      if ((!hitEl || !table.contains(hitEl)) && typeof doc.elementFromPoint === "function") {
        hitEl = doc.elementFromPoint(moveEvt.clientX, moveEvt.clientY);
      }
      const curCell = hitEl?.closest<HTMLTableCellElement>("td, th") ?? null;
      if (!curCell || !table.contains(curCell) || (!isRectMode && curCell === startCell)) return;

      if (!isRectMode) {
        isRectMode = true;
        grid = buildTableGrid(table);
        table.classList.add(TABLE_DRAGGING_CLASS);
        const sel = this.getWindowSelection();
        if (sel && !sel.isCollapsed) sel.removeAllRanges();
      }

      if (curCell === lastEndCell && this.activeTableSelection !== null) return;
      lastEndCell = curCell;

      const nextSelection = computeTableRect(grid ?? (grid = buildTableGrid(table)), startCell, curCell);
      if (!nextSelection) return;
      applyTableSelectionHighlight(this.activeTableSelection, nextSelection);
      this.activeTableSelection = nextSelection;
    };

    const finishDrag = (): void => {
      this.stopTableDrag();
      table.classList.remove(TABLE_DRAGGING_CLASS);
      if (isRectMode && this.activeTableSelection) this.attachTableSelectionListeners(doc);
    };

    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("pointerup", finishDrag, true);
    win.addEventListener("pointercancel", finishDrag, true);
    this.tableDragCleanup = () => {
      win.removeEventListener("pointermove", onMove, true);
      win.removeEventListener("pointerup", finishDrag, true);
      win.removeEventListener("pointercancel", finishDrag, true);
      table.classList.remove(TABLE_DRAGGING_CLASS);
    };
  }

  private stopTableDrag(): void {
    const fn = this.tableDragCleanup;
    this.tableDragCleanup = null;
    fn?.();
  }

  private attachTableSelectionListeners(doc: Document): void {
    this.detachTableSelectionListeners();
    const onDocPointerDown = (evt: PointerEvent): void => {
      const sel = this.activeTableSelection;
      if (!sel) { this.detachTableSelectionListeners(); return; }
      const target = asElement(evt.target);
      if (target) {
        if (evt.button === 2) {
          const cell = target.closest<HTMLTableCellElement>("td, th");
          if (cell && sel.cells.has(cell)) return;
        }
        if (sel.table.contains(target)) return;
      }
      this.clearTableRectSelection();
    };
    const onDocCopy = (evt: ClipboardEvent): void => { if (this.activeTableSelection) this.copyActiveTableSelection(evt); };
    const onDocKeyDown = (evt: KeyboardEvent): void => {
      if (evt.key === "Escape" && this.activeTableSelection) {
        this.clearTableRectSelection();
        evt.preventDefault();
        evt.stopPropagation();
      }
    };
    doc.addEventListener("pointerdown", onDocPointerDown, true);
    doc.addEventListener("copy", onDocCopy, true);
    doc.addEventListener("keydown", onDocKeyDown, true);
    this.tableSelectionCleanup = () => {
      doc.removeEventListener("pointerdown", onDocPointerDown, true);
      doc.removeEventListener("copy", onDocCopy, true);
      doc.removeEventListener("keydown", onDocKeyDown, true);
    };
  }

  private detachTableSelectionListeners(): void {
    const fn = this.tableSelectionCleanup;
    this.tableSelectionCleanup = null;
    fn?.();
  }

  private clearTableRectSelection(): void {
    this.detachTableSelectionListeners();
    clearTableSelectionHighlight(this.activeTableSelection);
    this.activeTableSelection = null;
  }

  private copyActiveTableSelection(evt: ClipboardEvent): boolean {
    if (!this.activeTableSelection) return false;
    const tsv = formatTableSelectionAsTsv(this.activeTableSelection);
    if (!tsv) return false;
    if (evt.clipboardData?.setData) evt.clipboardData.setData("text/plain", tsv);
    else void this.copyTextToClipboard(tsv);
    evt.preventDefault();
    evt.stopPropagation();
    return true;
  }

  private onMouseDown = (evt: MouseEvent): void => {
    const target = asElement(evt.target);
    if (!target) return;

    const body = this.view.contentEl?.ownerDocument?.body;
    if (this.activeMenu || (body && hasDirectOpenMenu(body))) this.closeActiveMenus();

    if (
      typeof this.app.workspace?.getActiveViewOfType === "function" &&
      this.app.workspace.getActiveViewOfType(MarkdownView) !== this.view
    ) {
      this.app.workspace.setActiveLeaf(this.view.leaf, { focus: false });
    }

    this.pointerDown = { x: evt.clientX, y: evt.clientY, button: evt.button };
    const cm = this.getCmView();
    const insideContent = cm !== null && cm.contentDOM.contains(target);

    if (evt.button === 2) {
      if (insideContent || this.isInsideEditorScrollArea(target)) evt.stopPropagation();
      return;
    }
    if (insideContent && target.classList.contains("cm-line")) { evt.stopPropagation(); return; }

    if (insideContent) {
      if (target.closest(BLOCKED_CONTROL_SELECTOR)) { evt.preventDefault(); evt.stopPropagation(); return; }
      if (this.isCheckbox(target)) {
        evt.stopPropagation();
        if (!this.getSettings().allowCheckboxToggle) evt.preventDefault();
        return;
      }
      if (!this.isAllowedControl(target)) evt.stopPropagation();
      return;
    }

    if (target.closest(".metadata-container")) return;
    if (this.isInsideEditorScrollArea(target) && !this.isAllowedControl(target)) evt.stopPropagation();
  };

  private onMouseUp = (evt: MouseEvent): void => {
    if (!this.getSettings().hideEditingTools || evt.button !== 0) return;
    const target = asElement(evt.target);
    const cm = this.getCmView();
    if (!target || !cm) return;
    if (!cm.contentDOM.contains(target) && (!this.pointerDown || !this.isInsideEditorScrollArea(target))) return;
    if (!this.isCheckbox(target) && !this.isAllowedControl(target)) evt.stopPropagation();
  };

  private onDragStart = (evt: DragEvent): void => {
    const target = asElement(evt.target);
    if (!target || !this.isInsideEditorContent(target) || target.tagName === "IMG") return;
    evt.preventDefault();
    evt.stopPropagation();
  };

  private onDoubleClick = (evt: MouseEvent): void => {
    const target = asElement(evt.target);
    if (target && this.isInsideEditorContent(target) && !this.isAllowedControl(target)) evt.stopPropagation();
  };

  private onCopy = (evt: ClipboardEvent): void => {
    if (this.activeTableSelection && this.copyActiveTableSelection(evt)) return;
    if (this.isInsideEditorContent(evt.target) || this.isSelectionInsideEditor(this.getWindowSelection())) {
      evt.stopPropagation();
    }
  };

  private onClick = (evt: MouseEvent): void => {
    const target = asElement(evt.target);
    if (!target || !this.isInsideEditorContent(target)) return;
    if (target.classList.contains("cm-line")) { evt.stopPropagation(); return; }
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) { evt.preventDefault(); evt.stopPropagation(); return; }

    const checkbox = this.isCheckbox(target);
    if (checkbox) {
      evt.stopPropagation();
      if (this.getSettings().allowCheckboxToggle) {
        const nextChar = this.handleCheckboxClick(checkbox, evt);
        if (nextChar !== null) {
          const checked = nextChar !== " ";
          checkbox.checked = checked;
          checkbox.dataset.task = nextChar;
          queueMicrotask(() => {
            if (checkbox.isConnected) { checkbox.checked = checked; checkbox.dataset.task = nextChar; }
          });
        }
      } else {
        evt.preventDefault();
      }
      return;
    }

    if (target.closest(".callout.is-collapsible > .callout-title") && !target.closest("a") && !this.isClickNotDrag(evt)) {
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }
    if (this.isAllowedControl(target)) return;

    if (this.isClickNotDrag(evt)) {
      if (this.tryHandleFootnoteClick(target, evt)) { evt.preventDefault(); evt.stopPropagation(); return; }
      const modPane = Keymap.isModEvent(evt);
      if ((this.getSettings().singleClickLinks || Boolean(modPane)) && this.tryOpenLinkAtEvent(target, evt, modPane)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
    }
    evt.stopPropagation();
  };

  private onChange = (evt: Event): void => {
    const target = asElement(evt.target);
    if (target && this.isInsideEditorContent(target) && this.isCheckbox(target)) evt.stopPropagation();
  };

  private onAuxClick = (evt: MouseEvent): void => {
    if (evt.button !== 1) return;
    const target = asElement(evt.target);
    if (target && this.isInsideEditorContent(target) && this.tryOpenLinkAtEvent(target, evt, "tab")) {
      evt.preventDefault();
      evt.stopPropagation();
    }
  };

  private onContextMenu = (evt: MouseEvent): void => {
    const target = asElement(evt.target);
    if (!target || !this.isInsideEditorScrollArea(target) || target.closest("audio, video, iframe, webview")) return;

    evt.preventDefault();
    evt.stopPropagation();
    this.closeActiveMenus();

    const menu = new Menu();
    this.activeMenu = menu;
    menu.onHide?.(() => { if (this.activeMenu === menu) this.activeMenu = null; });

    const selectedText = this.getSelectedTextInView();
    const resolvedLink = this.resolveTargetLink(target, evt);
    const embedSrc = target.tagName === "IMG" ? target.closest(".internal-embed")?.getAttribute("src") ?? null : null;
    const sourcePath = this.view.file?.path ?? "";

    const add = (title: string, icon: string, fn: () => void) =>
      menu.addItem((item) => item.setTitle(title).setIcon(icon).onClick(fn));

    if (selectedText.length > 0) {
      add("Copy", "copy", () => { void this.copyTextToClipboard(selectedText); });
      add("Search in vault", "search", () => this.openGlobalSearch(selectedText));
      menu.addSeparator();
    }

    if (resolvedLink?.kind === "internal" || embedSrc) {
      this.app.workspace.handleLinkContextMenu(menu, resolvedLink?.value ?? embedSrc ?? "", sourcePath, this.view.leaf);
      menu.addSeparator();
    } else if (resolvedLink?.kind === "external") {
      const url = resolvedLink.value;
      add("Open link", "external-link", () => { window.open(url, "_blank", "noopener"); });
      add("Copy URL", "link", () => { void this.copyTextToClipboard(url); });
      menu.addSeparator();
    } else if (resolvedLink?.kind === "tag") {
      const tag = resolvedLink.value;
      add("Search tag", "hash", () => this.openGlobalSearch(`tag:${tag.startsWith("#") ? tag : `#${tag}`}`));
      menu.addSeparator();
    }

    add("Select all", "text-select", () => this.selectAllNoteContent());
    if (this.onRequestEditMode) {
      const enterEdit = this.onRequestEditMode;
      const editSelection = this.captureEditSelection(evt);
      add("Edit this note", "pencil", () => enterEdit(editSelection));
    }
    menu.showAtMouseEvent(evt);
  };

  /**
   * Maps the user's current browser text selection (or right-click coordinates) to an exact
   * CM6 document `{ anchor, head }` range so clicking "Edit this note" immediately focuses
   * the editor there and unfolds Markdown source in Live Preview.
   */
  private captureEditSelection(evt: MouseEvent): { anchor: number; head: number } | undefined {
    const cm = this.getCmView();
    if (!cm) return undefined;

    const sel = this.getWindowSelection();
    if (sel && !sel.isCollapsed && this.isSelectionInsideEditor(sel) && typeof cm.posAtDOM === "function") {
      if (sel.anchorNode && sel.focusNode) {
        try {
          const anchor = cm.posAtDOM(sel.anchorNode, sel.anchorOffset);
          const head = cm.posAtDOM(sel.focusNode, sel.focusOffset);
          return { anchor, head };
        } catch {
          // Fall through to Range / coordinate lookup if selection touches a widget boundary.
        }
      }
      if (sel.rangeCount > 0) {
        try {
          const range = sel.getRangeAt(0);
          const anchor = cm.posAtDOM(range.startContainer, range.startOffset);
          const head = cm.posAtDOM(range.endContainer, range.endOffset);
          return { anchor, head };
        } catch {
          // Fall through to coordinate lookup.
        }
      }
    }

    if (typeof cm.posAtCoords === "function") {
      const pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
      if (pos !== null) return { anchor: pos, head: pos };
    }
    return undefined;
  }

  private onFocusIn = (evt: FocusEvent): void => {
    const target = evt.target;
    if (!(target instanceof HTMLElement) || target.closest(".metadata-container")) return;
    const cm = this.getCmView();
    if (!cm || !cm.contentDOM.contains(target)) return;
    if (target === cm.contentDOM || target.isContentEditable || target.getAttribute("contenteditable") === "true") {
      target.blur();
    }
  };

  private onBlockMutation = (evt: Event): void => {
    if (this.isInsideEditorContent(evt.target)) { evt.preventDefault(); evt.stopPropagation(); }
  };

  private onKeyDown = (evt: KeyboardEvent): void => {
    const target = evt.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.closest(".document-search-container, .metadata-container")) return;

    const cm = this.getCmView();
    if (!cm || (!cm.contentDOM.contains(target) && target !== cm.scrollDOM && !cm.dom.contains(target))) return;

    if (evt.ctrlKey || evt.metaKey) {
      const lower = evt.key.toLowerCase();
      if (lower === "a" && !evt.altKey && !evt.shiftKey) {
        this.selectAllNoteContent();
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
      if (lower === "v" || lower === "x" || lower === "z" || lower === "y" || lower === "b" || lower === "i") {
        evt.preventDefault();
        evt.stopPropagation();
      }
      return;
    }

    if (evt.key === "Escape") {
      if (this.activeMenu) { this.closeActiveMenus(); evt.preventDefault(); evt.stopPropagation(); return; }
      if (this.activeTableSelection) { this.clearTableRectSelection(); evt.preventDefault(); evt.stopPropagation(); return; }
      const sel = this.getWindowSelection();
      if (sel && !sel.isCollapsed && this.isSelectionInsideEditor(sel)) {
        sel.removeAllRanges();
        evt.preventDefault();
        evt.stopPropagation();
      }
      return;
    }

    if (evt.key === " ") {
      cm.scrollDOM.scrollBy({ top: cm.scrollDOM.clientHeight * (evt.shiftKey ? -0.85 : 0.85), behavior: "smooth" });
      evt.preventDefault();
      evt.stopPropagation();
      return;
    }

    if (evt.key.length === 1 || evt.key === "Enter" || evt.key === "Backspace" || evt.key === "Delete" || evt.key === "Tab") {
      evt.preventDefault();
      evt.stopPropagation();
    }
  };

  private selectAllNoteContent(): void {
    const cm = this.getCmView();
    const doc = cm?.contentDOM?.ownerDocument;
    const sel = this.getWindowSelection();
    if (!cm || !doc || !sel) return;
    const range = doc.createRange();
    range.selectNodeContents(cm.contentDOM);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  private getSelectedTextInView(): string {
    if (this.activeTableSelection) return formatTableSelectionAsTsv(this.activeTableSelection);
    const sel = this.getWindowSelection();
    return sel && !sel.isCollapsed && this.isSelectionInsideEditor(sel) ? sel.toString() : "";
  }

  private async copyTextToClipboard(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); } catch { /* restricted */ }
  }

  private isClickNotDrag(evt: MouseEvent): boolean {
    if (this.pointerDown) {
      const dx = evt.clientX - this.pointerDown.x;
      const dy = evt.clientY - this.pointerDown.y;
      if (dx * dx + dy * dy > CLICK_DRAG_THRESHOLD_SQ) return false;
    }
    const sel = this.getWindowSelection();
    return !(sel && !sel.isCollapsed && sel.toString().length > 0);
  }

  private handleCheckboxClick(checkbox: HTMLInputElement, evt: MouseEvent): string | null {
    const cm = this.getCmView();
    if (!cm) return null;

    const calloutEl = checkbox.closest(".cm-callout, .callout");
    if (calloutEl) {
      const boxes = calloutEl.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox");
      let idx = -1;
      for (let i = 0; i < boxes.length; i++) if (boxes[i] === checkbox) { idx = i; break; }
      if (idx !== -1) {
        const cmCallout = checkbox.closest(".cm-callout") ?? calloutEl;
        let pos: number | null;
        try { pos = cm.posAtDOM(cmCallout); } catch { pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY }); }
        if (pos !== null) {
          const next = toggleTaskInBlock(cm, cm.state.doc.lineAt(pos).number, idx);
          if (next !== null) return next;
        }
      }
    }

    let pos: number | null;
    try { pos = cm.posAtDOM(checkbox); } catch { pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY }); }
    return pos === null ? null : toggleTaskAtLine(cm, cm.state.doc.lineAt(pos).number);
  }

  private tryHandleFootnoteClick(target: Element, evt: MouseEvent): boolean {
    const footEl = target.closest(FOOTNOTE_SELECTOR);
    const cm = footEl ? this.getCmView() : null;
    if (!footEl || !cm) return false;

    const href = footEl.getAttribute("href") ?? "";
    if (footEl.classList.contains("footnote-backref") || href.startsWith("#fnref-")) {
      const id = href.replace(/^#fnref-/, "").replace(/-\d+$/, "");
      const refPos = id ? findFootnoteReferencePos(cm.state.doc, id) : null;
      if (refPos !== null) { scrollEditorToPos(cm, refPos); return true; }
    }

    let footnoteId = href.startsWith("#fn-")
      ? href.replace(/^#fn-/, "").replace(/-\d+$/, "")
      : (footEl.textContent?.trim() ?? "").replace(/^\[?\^?/, "").replace(/\]$/, "").trim();

    if (!footnoteId) {
      const pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
      if (pos !== null) {
        const m = FOOTNOTE_REF_RE.exec(cm.state.doc.lineAt(pos).text);
        if (m) footnoteId = m[1];
      }
    }
    const defPos = footnoteId ? findFootnoteDefinitionPos(cm.state.doc, footnoteId) : null;
    if (defPos !== null) { scrollEditorToPos(cm, defPos); return true; }
    return false;
  }

  private resolveTargetLink(target: Element, evt: MouseEvent): ResolvedTargetLink | null {
    const anchor = target.closest("a");
    if (anchor) {
      if (anchor.classList.contains("internal-link")) {
        const href = anchor.getAttribute("data-href") || anchor.getAttribute("href");
        if (href) return { kind: "internal", value: href };
      }
      if (anchor.classList.contains("tag")) {
        const tag = anchor.textContent?.trim();
        if (tag) return { kind: "tag", value: tag };
      }
      const href = anchor.getAttribute("href");
      if (href) return { kind: href.startsWith("#") ? "internal" : "external", value: href };
    }

    const cmLinkEl = target.closest(CM_LINK_SELECTOR);
    const cm = cmLinkEl ? this.getCmView() : null;
    if (!cmLinkEl || !cm) return null;

    const pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
    if (pos === null) return null;

    const isTag = cmLinkEl.classList.contains("cm-hashtag");
    if (this.view.file) {
      const cache = this.app.metadataCache.getFileCache(this.view.file);
      const linkHit = cache?.links?.length ? findEntryAtOffset(cache.links, pos) : null;
      if (linkHit) return { kind: "internal", value: linkHit.link };
      if (isTag && cache?.tags?.length) {
        const tagHit = findEntryAtOffset(cache.tags, pos);
        if (tagHit) return { kind: "tag", value: tagHit.tag };
      }
    }

    const line = cm.state.doc.lineAt(pos);
    const resolved = resolveLinkInLine(line.text, pos - line.from, isTag);
    if (!resolved) return null;
    if (resolved.kind === "internal") return { kind: "internal", value: resolved.target };
    if (resolved.kind === "external") return { kind: "external", value: resolved.url };
    return { kind: "tag", value: resolved.tag };
  }

  private tryOpenLinkAtEvent(target: Element, evt: MouseEvent, paneType: PaneType | boolean): boolean {
    const resolved = this.resolveTargetLink(target, evt);
    if (!resolved) return false;
    if (resolved.kind === "internal") {
      void this.app.workspace.openLinkText(resolved.value, this.view.file?.path ?? "", paneType);
      return true;
    }
    if (resolved.kind === "external") {
      window.open(resolved.value, "_blank", "noopener");
      return true;
    }
    const normalized = resolved.value.startsWith("#") ? resolved.value : `#${resolved.value}`;
    this.openGlobalSearch(`tag:${normalized}`);
    return true;
  }

  private openGlobalSearch(query: string): void {
    (
      this.app as unknown as {
        internalPlugins?: {
          getPluginById?: (id: string) => { instance?: { openGlobalSearch?: (q: string) => void } };
        };
      }
    ).internalPlugins?.getPluginById?.("global-search")?.instance?.openGlobalSearch?.(query);
  }
}
