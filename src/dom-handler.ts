import { App, MarkdownView } from "obsidian";
import { EditorView } from "@codemirror/view";
import type { LiveReadingSettings } from "./settings";
import { toggleTaskAtLine, toggleTaskInBlock } from "./cm-extension";
import { resolveLinkInLine } from "./link-parser";

interface PointerDownInfo {
  x: number;
  y: number;
  button: number;
}

const CLICK_DRAG_THRESHOLD_PX = 5;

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

/**
 * Attaches capture-phase DOM handlers to a MarkdownView while it is in Live Reading mode:
 * - Prevents clicks/drags from unfolding Live Preview Markdown syntax or activating table/callout editors.
 * - Preserves native browser text selection and copy (Ctrl/Cmd+C).
 * - Opens internal wikilinks, Markdown links, external URLs, and tags on single left-click
 *   (and Ctrl/Cmd+Click or middle-click in a new tab).
 * - Allows toggling task checkboxes (- [ ] / - [x]) when enabled in settings.
 * - Keeps folding, copy-code buttons, embed-open buttons, and collapsible callouts working.
 * - Locks the inline note title so it cannot be accidentally edited.
 */
export class LiveReadingDomController {
  private app: App;
  private view: MarkdownView;
  private getSettings: () => LiveReadingSettings;
  private cleanups: Array<() => void> = [];
  private pointerDown: PointerDownInfo | null = null;
  private attached = false;

  constructor(
    app: App,
    view: MarkdownView,
    getSettings: () => LiveReadingSettings
  ) {
    this.app = app;
    this.view = view;
    this.getSettings = getSettings;
  }

  attach(): void {
    if (this.attached) {
      this.syncInlineTitleLock();
      return;
    }

    const contentEl = this.view.contentEl;
    if (!contentEl) return;

    this.attached = true;
    this.syncInlineTitleLock();

    this.listen(contentEl, "mousedown", this.onMouseDown, true);
    this.listen(contentEl, "click", this.onClick, true);
    this.listen(contentEl, "change", this.onChange, true);
    this.listen(contentEl, "auxclick", this.onAuxClick, true);
    this.listen(contentEl, "dblclick", this.onDoubleClick, true);
    this.listen(contentEl, "focusin", this.onFocusIn, true);
    this.listen(contentEl, "beforeinput", this.onBlockMutation, true);
    this.listen(contentEl, "paste", this.onBlockMutation, true);
    this.listen(contentEl, "cut", this.onBlockMutation, true);
    this.listen(contentEl, "drop", this.onBlockMutation, true);
    this.listen(contentEl, "keydown", this.onKeyDown, true);
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;

    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups = [];
    this.pointerDown = null;
    this.unlockInlineTitle();
  }

  syncInlineTitleLock(): void {
    const titleEl = this.view.containerEl.querySelector<HTMLElement>(".inline-title");
    if (!titleEl) return;

    if (this.getSettings().lockInlineTitle) {
      if (titleEl.getAttribute("contenteditable") !== "false") {
        titleEl.setAttribute("contenteditable", "false");
        titleEl.dataset.liveReadingLocked = "true";
      }
    } else {
      this.unlockInlineTitle();
    }
  }

  private unlockInlineTitle(): void {
    const titleEl = this.view.containerEl.querySelector<HTMLElement>(
      '.inline-title[data-live-reading-locked="true"]'
    );
    if (titleEl) {
      titleEl.setAttribute("contenteditable", "true");
      delete titleEl.dataset.liveReadingLocked;
    }
  }

  private listen<K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    handler: (evt: HTMLElementEventMap[K]) => void,
    capture: boolean
  ): void {
    const bound = handler.bind(this) as EventListener;
    el.addEventListener(type, bound, capture);
    this.cleanups.push(() => el.removeEventListener(type, bound, capture));
  }

  private getCmView(): EditorView | null {
    const cm = (this.view.editor as unknown as { cm?: EditorView })?.cm;
    return cm && cm.state && cm.contentDOM ? cm : null;
  }

  private isInsideEditorContent(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    const cm = this.getCmView();
    return cm ? cm.contentDOM.contains(target) : false;
  }

  private isInsideMetadata(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return target.closest(".metadata-container") !== null;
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
      target instanceof HTMLInputElement &&
      target.type === "checkbox" &&
      target.classList.contains("task-list-item-checkbox")
    ) {
      return target;
    }
    return null;
  }

  private onMouseDown(evt: MouseEvent): void {
    const target = evt.target;
    if (!(target instanceof Element)) return;

    this.pointerDown = { x: evt.clientX, y: evt.clientY, button: evt.button };

    // Right-click: let browser/Obsidian context menu open without moving CM6 cursor.
    if (evt.button === 2) {
      if (this.isInsideEditorContent(target)) {
        evt.stopPropagation();
      }
      return;
    }

    // Block edit controls inside editor or properties.
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
      if (this.isInsideEditorContent(target) || this.isInsideMetadata(target)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
    }

    // Properties panel: allow folding and clicking links/tags, block property editing inputs.
    if (this.isInsideMetadata(target)) {
      if (
        target.closest("a.internal-link, a.external-link, a.tag, .multi-select-pill-content") ||
        target.closest(".metadata-properties-heading")
      ) {
        return;
      }
      if (target.closest(".metadata-property-value, .metadata-property-key")) {
        evt.preventDefault();
        evt.stopPropagation();
      }
      return;
    }

    if (!this.isInsideEditorContent(target)) return;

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

    // Everything else inside .cm-content (text, headings, links, tables, callout body, math, images):
    // Stop propagation so CM6 / Obsidian widgets do NOT focus or unfold Markdown syntax,
    // while NOT calling preventDefault() so native browser text selection works smoothly!
    evt.stopPropagation();
  }

  private onDoubleClick(evt: MouseEvent): void {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;
    if (this.isAllowedControl(target)) return;

    // Allow browser's native double-click word selection while blocking CM6/widget edit handlers.
    evt.stopPropagation();
  }

  private onClick(evt: MouseEvent): void {
    const target = evt.target;
    if (!(target instanceof Element)) return;

    // Block clicks on edit-only buttons.
    if (target.closest(BLOCKED_CONTROL_SELECTOR)) {
      if (this.isInsideEditorContent(target) || this.isInsideMetadata(target)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
    }

    if (!this.isInsideEditorContent(target)) return;

    // 1. Handle task checkboxes.
    const checkbox = this.isCheckbox(target);
    if (checkbox) {
      evt.stopPropagation();
      if (this.getSettings().allowCheckboxToggle) {
        // Do NOT call evt.preventDefault() here: canceling the default action of a checkbox
        // click causes the browser to revert `checkbox.checked` after click dispatch finishes,
        // undoing the visual checkmark even though the Markdown line changed to [x].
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

    // 2. Allow folding / copy / embed controls.
    if (this.isAllowedControl(target)) {
      return;
    }

    // 3. Handle single-click links (and Ctrl/Cmd+Click for new tab).
    if (this.isClickNotDrag(evt)) {
      const hasModifier = evt.ctrlKey || evt.metaKey;
      const shouldOpen = this.getSettings().singleClickLinks || hasModifier;
      if (shouldOpen && this.tryOpenLinkAtEvent(target, evt, hasModifier)) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
    }

    // 4. Block widget/CM6 click handlers from activating editing or unfolding syntax.
    evt.stopPropagation();
  }

  private onChange(evt: Event): void {
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;
    if (this.isCheckbox(target)) {
      // Stop Obsidian's own checkbox change listener from double-toggling or moving focus.
      evt.stopPropagation();
    }
  }

  private onAuxClick(evt: MouseEvent): void {
    if (evt.button !== 1) return;
    const target = evt.target;
    if (!(target instanceof Element)) return;
    if (!this.isInsideEditorContent(target)) return;

    if (this.tryOpenLinkAtEvent(target, evt, true)) {
      evt.preventDefault();
      evt.stopPropagation();
    }
  }

  private onFocusIn(evt: FocusEvent): void {
    const target = evt.target;
    if (!(target instanceof HTMLElement)) return;
    if (!this.isInsideEditorContent(target)) return;

    // Prevent nested contenteditable elements (e.g. Live Preview table cells) from keeping focus.
    if (
      target.isContentEditable ||
      target.getAttribute("contenteditable") === "true"
    ) {
      target.blur();
    }
  }

  private onBlockMutation(evt: Event): void {
    const target = evt.target;
    if (!this.isInsideEditorContent(target)) return;
    evt.preventDefault();
    evt.stopPropagation();
  }

  private onKeyDown(evt: KeyboardEvent): void {
    const target = evt.target;
    if (!(target instanceof HTMLElement)) return;

    // Never interfere with search input or modal inputs.
    if (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.closest(".document-search-container")
    ) {
      return;
    }

    const insideEditor = this.isInsideEditorContent(target);
    const hasMod = evt.ctrlKey || evt.metaKey;

    if (insideEditor) {
      // Allow copy, find, command palette, toggle reading mode (Ctrl+E), etc.,
      // but block editing shortcuts inside editor content.
      if (hasMod) {
        const lower = evt.key.toLowerCase();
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

      // Block printable keys, Enter, Backspace, Delete, Tab inside editor content.
      if (
        evt.key.length === 1 ||
        evt.key === "Enter" ||
        evt.key === "Backspace" ||
        evt.key === "Delete" ||
        evt.key === "Tab"
      ) {
        if (evt.key === " ") {
          // Spacebar scrolls down a page in reading mode (Shift+Space scrolls up).
          this.scrollByPage(evt.shiftKey ? -0.85 : 0.85);
        }
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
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
      const dist = Math.hypot(
        evt.clientX - this.pointerDown.x,
        evt.clientY - this.pointerDown.y
      );
      if (dist > CLICK_DRAG_THRESHOLD_PX) {
        return false;
      }
    }
    const sel = window.getSelection();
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

    // Check if the checkbox lives inside a rendered callout widget.
    const calloutEl = checkbox.closest(".cm-callout, .callout");
    if (calloutEl) {
      const checkboxes = Array.from(
        calloutEl.querySelectorAll<HTMLInputElement>("input.task-list-item-checkbox")
      );
      const indexInCallout = checkboxes.indexOf(checkbox);
      if (indexInCallout !== -1) {
        const cmCallout = checkbox.closest(".cm-callout") ?? calloutEl;
        let pos: number | null = null;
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

    // Standard Live Preview task item inside a .cm-line.
    let pos: number | null = null;
    try {
      pos = cm.posAtDOM(checkbox);
    } catch {
      pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
    }
    if (pos === null) return null;

    const lineNumber = cm.state.doc.lineAt(pos).number;
    return toggleTaskAtLine(cm, lineNumber);
  }

  private tryOpenLinkAtEvent(
    target: Element,
    evt: MouseEvent,
    newLeaf: boolean
  ): boolean {
    const file = this.view.file;
    const sourcePath = file?.path ?? "";

    // Case 1: Rendered <a> element (inside callouts, tables, footnotes, embeds, HTML).
    const anchor = target.closest("a");
    if (anchor) {
      if (anchor.classList.contains("internal-link")) {
        const href =
          anchor.getAttribute("data-href") || anchor.getAttribute("href");
        if (href) {
          void this.app.workspace.openLinkText(href, sourcePath, newLeaf);
          return true;
        }
      }

      if (anchor.classList.contains("tag")) {
        const tag = anchor.textContent?.trim();
        if (tag) {
          this.openTagSearch(tag);
          return true;
        }
      }

      const href = anchor.getAttribute("href");
      if (href) {
        if (href.startsWith("#")) {
          void this.app.workspace.openLinkText(href, sourcePath, false);
          return true;
        }
        window.open(href, "_blank", "noopener");
        return true;
      }
    }

    // Case 2: Live Preview CM6 inline link / wikilink / URL / tag span.
    const cmLinkEl = target.closest(CM_LINK_SELECTOR);
    if (!cmLinkEl) {
      return false;
    }

    const cm = this.getCmView();
    if (!cm) return false;

    const pos = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
    if (pos === null) return false;

    // 2a. Check Obsidian's MetadataCache for exact parsed links & tags at this offset.
    if (file) {
      const cache = this.app.metadataCache.getFileCache(file);
      if (cache?.links) {
        for (const link of cache.links) {
          if (
            pos >= link.position.start.offset - 1 &&
            pos <= link.position.end.offset + 1
          ) {
            void this.app.workspace.openLinkText(
              link.link,
              sourcePath,
              newLeaf
            );
            return true;
          }
        }
      }

      if (cmLinkEl.classList.contains("cm-hashtag") && cache?.tags) {
        for (const tag of cache.tags) {
          if (
            pos >= tag.position.start.offset - 1 &&
            pos <= tag.position.end.offset + 1
          ) {
            this.openTagSearch(tag.tag);
            return true;
          }
        }
      }
    }

    // 2b. Fallback line parser (handles external links, bare URLs, tags, and unsaved wikilinks).
    const line = cm.state.doc.lineAt(pos);
    const col = pos - line.from;
    const isTagToken = cmLinkEl.classList.contains("cm-hashtag");
    const resolved = resolveLinkInLine(line.text, col, isTagToken);
    if (!resolved) {
      return false;
    }

    if (resolved.kind === "internal") {
      void this.app.workspace.openLinkText(resolved.target, sourcePath, newLeaf);
      return true;
    }
    if (resolved.kind === "external") {
      window.open(resolved.url, "_blank", "noopener");
      return true;
    }
    if (resolved.kind === "tag") {
      this.openTagSearch(resolved.tag);
      return true;
    }

    return false;
  }

  private openTagSearch(tag: string): void {
    const normalized = tag.startsWith("#") ? tag : `#${tag}`;
    const internalPlugins = (
      this.app as unknown as {
        internalPlugins?: {
          getPluginById?: (id: string) => {
            instance?: { openGlobalSearch?: (query: string) => void };
          };
        };
      }
    ).internalPlugins;
    internalPlugins
      ?.getPluginById?.("global-search")
      ?.instance?.openGlobalSearch?.(`tag:${normalized}`);
  }
}
