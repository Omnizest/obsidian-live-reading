import { MarkdownView, Menu, MenuItem, Notice, Plugin, ViewStateResult, WorkspaceLeaf, setIcon } from "obsidian";
import { EditorView } from "@codemirror/view";
import { createLiveReadingExtension, isEditorInLiveReading, setEditorLiveReading } from "./cm-extension";
import { LiveReadingDomController } from "./dom-handler";
import { DEFAULT_SETTINGS, LiveReadingSettingTab, LiveReadingSettings } from "./settings";
import {
  EDIT_ICON_SELECTOR,
  READING_ICON_SELECTOR,
  SOURCE_ICON_SELECTOR,
  TOGGLE_BTN_ICON_SELECTOR,
  patchEditorModeMenu,
} from "./menu-patcher";
import { clearDetectedToolbars, scanShallowToolbarContainers, tagEditingToolbarIfMatched } from "./toolbar-detector";

interface LeafReadingRecord {
  active: boolean;
  previousSourceMode: boolean;
  savedSelection?: { anchor: number; head: number };
  domController?: LiveReadingDomController;
  headerBtnCleanup?: () => void;
  headerBtnEl?: HTMLElement;
  originalHeaderIconNode?: Node;
  originalHeaderLabel?: string;
  appliedClassMask: number;
  appliedContainerEl?: HTMLElement;
  appliedLeafEl?: HTMLElement;
}

interface MarkdownViewState extends Record<string, unknown> {
  file?: string;
  mode?: "source" | "preview";
  source?: boolean;
  liveReading?: boolean;
}

interface ObsidianCommand {
  id: string;
  name: string;
  checkCallback?: (checking: boolean) => boolean | void;
}

const BIT_ACTIVE = 1 << 0;
const BIT_HIDE_CONTROLS = 1 << 1;
const BIT_HIDE_LINE_NUMBERS = 1 << 2;
const BIT_HIDE_EDITING_TOOLS = 1 << 3;
const BIT_SINGLE_CLICK_LINKS = 1 << 4;
const BIT_ALLOW_CHECKBOX = 1 << 5;
const BIT_NO_SAFE_LINE = 1 << 6;

const VIEW_CLASS_BITS: ReadonlyArray<readonly [number, string]> = [
  [BIT_ACTIVE, "is-live-reading"],
  [BIT_HIDE_CONTROLS, "live-reading-hide-controls"],
  [BIT_HIDE_LINE_NUMBERS, "live-reading-hide-line-numbers"],
  [BIT_HIDE_EDITING_TOOLS, "live-reading-hide-editing-tools"],
  [BIT_SINGLE_CLICK_LINKS, "live-reading-single-click-links"],
  [BIT_ALLOW_CHECKBOX, "live-reading-allow-checkbox"],
  [BIT_NO_SAFE_LINE, "live-reading-no-safe-line"],
];

const READING_MENU_ICON_NAMES = new Set([
  "book-open",
  "lucide-book-open",
  "book-open-check",
  "lucide-book-open-check",
]);

const EYE_MENU_ICON_NAMES = new Set(["eye", "lucide-eye"]);

const SOURCE_MENU_ICON_NAMES = new Set([
  "code-2",
  "lucide-code-2",
  "code",
  "lucide-code",
  "code-xml",
  "lucide-code-xml",
]);

const EDIT_MENU_ICON_NAMES = new Set([
  "edit-3",
  "lucide-edit-3",
  "edit",
  "lucide-edit",
  "pencil",
  "lucide-pencil",
  "pencil-line",
  "lucide-pencil-line",
  "pen-line",
  "lucide-pen-line",
  "pen",
  "lucide-pen",
  "square-pen",
  "lucide-square-pen",
  "file-edit",
  "lucide-file-edit",
  "file-pen",
  "lucide-file-pen",
  "file-pen-line",
  "lucide-file-pen-line",
]);

function getPrototypeMethod(proto: object, key: string): unknown {
  let cur: object | null = proto;
  while (cur) {
    const desc = Object.getOwnPropertyDescriptor(cur, key);
    if (desc && typeof desc.value === "function") return desc.value;
    cur = Object.getPrototypeOf(cur) as object | null;
  }
  return undefined;
}

function restorePatchedMethod(obj: object, key: string, hadOwn: boolean, orig: unknown): void {
  const rec = obj as Record<string, unknown>;
  if (hadOwn) rec[key] = orig;
  else delete rec[key];
}

export default class LiveReadingPlugin extends Plugin {
  settings: LiveReadingSettings = { ...DEFAULT_SETTINGS };

  private leafRecords = new WeakMap<WorkspaceLeaf, LeafReadingRecord>();
  private activeLeaves = new Set<WorkspaceLeaf>();
  private nativeBypassLeaves = new WeakSet<WorkspaceLeaf>();
  private internalStateUpdateLeaves = new WeakSet<WorkspaceLeaf>();
  private globalReadingActive = false;

  private origSetState: ((this: MarkdownView, state: unknown, result: ViewStateResult) => Promise<void>) | null = null;
  private origGetState: ((this: MarkdownView) => Record<string, unknown>) | null = null;
  private origOnPaneMenu: ((this: MarkdownView, menu: Menu, source: string) => void) | null = null;
  private origTogglePreviewCheck: ((this: ObsidianCommand, checking: boolean) => boolean | void) | null = null;
  private patchedTogglePreviewCmd: ObsidianCommand | null = null;

  private statusBarEl: HTMLElement | null = null;
  private statusBadgeVisible = false;
  private cachedNativeStatusItem: HTMLElement | null = null;
  private cachedNativeStatusIconHost: HTMLElement | null = null;
  private nativeStatusSyncedToReading = false;
  private lastStatusActiveView: MarkdownView | null = null;
  private lastStatusIsReading = false;
  private lastStatusHideTools = false;
  private lastStatusShowBadge = false;
  private savedNativeStatusIconNode: Node | null = null;
  private updatingNativeStatus = false;

  private observers: MutationObserver[] = [];
  private observedMenuDocs = new WeakSet<Document>();
  private observedToolbarRoots = new WeakSet<Element>();
  private detectedToolbars = new Set<HTMLElement>();
  private bodyHideToolsDocs = new Set<Document>();

  async onload(): Promise<void> {
    await this.loadSettings();
    this.registerEditorExtension(createLiveReadingExtension());
    this.patchMarkdownViewState();
    this.addSettingTab(new LiveReadingSettingTab(this.app, this));

    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("live-reading-status-bar", "is-hidden");
    this.statusBarEl.setAttribute("aria-label", "Toggle reading mode");
    setIcon(this.statusBarEl.createSpan({ cls: "live-reading-status-icon" }), "book-open");
    this.statusBarEl.createSpan({ text: "Live Reading", cls: "live-reading-status-text" });
    this.registerDomEvent(this.statusBarEl, "click", () => {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (view) void this.toggleLiveReading(view);
    });

    this.addCommand({
      id: "toggle",
      name: "Toggle reading mode",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return false;
        if (!checking) void this.toggleLiveReading(view);
        return true;
      },
    });
    this.addCommand({
      id: "open-native-reading-view",
      name: "Open in native reading view",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return false;
        if (!checking) void this.openInNativeReadingView(view);
        return true;
      },
    });

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf?.view instanceof MarkdownView) this.ensureLeafSync(leaf.view);
        this.updateStatusBar();
      })
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view) this.ensureLeafSync(view);
        this.updateStatusBar();
      })
    );
    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        if (this.globalReadingActive) {
          this.app.workspace.iterateAllLeaves((leaf) => {
            if (leaf.view instanceof MarkdownView) this.ensureLeafSync(leaf.view);
          });
        } else if (this.activeLeaves.size > 0) {
          // O(active Live Reading tabs) sync + prune detached/closed leaves.
          for (const leaf of Array.from(this.activeLeaves)) {
            if (!(leaf.view instanceof MarkdownView) || leaf.view.containerEl?.isConnected === false) {
              this.activeLeaves.delete(leaf);
              continue;
            }
            this.ensureLeafSync(leaf.view);
          }
        }
        this.updateStatusBar();
      })
    );
    this.registerEvent(
      this.app.workspace.on("window-open", (_wsWin, win) => {
        if (!win?.document) return;
        this.observeMenusInDocument(win.document);
        if (this.activeLeaves.size > 0 && this.settings.hideEditingTools) {
          this.observeToolbarsInDocument(win.document);
          scanShallowToolbarContainers(win.document, null, this.detectedToolbars);
        }
      })
    );

    this.app.workspace.onLayoutReady(() => {
      this.patchTogglePreviewCommand();
      this.restoreExistingLeaves();
      this.setupNativeStatusBarSync();
      this.updateStatusBar();
    });
  }

  onunload(): void {
    for (const obs of this.observers) obs.disconnect();
    this.observers = [];
    this.observedMenuDocs = new WeakSet<Document>();
    this.observedToolbarRoots = new WeakSet<Element>();
    clearDetectedToolbars(this.detectedToolbars);
    this.restoreNativeEditorStatusBar();
    this.cachedNativeStatusItem = null;
    this.cachedNativeStatusIconHost = null;
    this.nativeStatusSyncedToReading = false;
    this.clearBodyEditingToolsClasses();

    if (this.origSetState) { MarkdownView.prototype.setState = this.origSetState; this.origSetState = null; }
    if (this.origGetState) { MarkdownView.prototype.getState = this.origGetState; this.origGetState = null; }
    if (this.origOnPaneMenu) { MarkdownView.prototype.onPaneMenu = this.origOnPaneMenu; this.origOnPaneMenu = null; }
    if (this.patchedTogglePreviewCmd && this.origTogglePreviewCheck) {
      this.patchedTogglePreviewCmd.checkCallback = this.origTogglePreviewCheck;
      this.patchedTogglePreviewCmd = null;
      this.origTogglePreviewCheck = null;
    }

    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) this.deactivateLiveReadingOnView(leaf.view, false);
    });
    this.activeLeaves.clear();
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<LiveReadingSettings> | null);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  refreshAllViews(): void {
    const hideTools = this.settings.hideEditingTools;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!(leaf.view instanceof MarkdownView) || !this.isLeafActive(leaf)) return;
      const rec = this.leafRecords.get(leaf);
      this.applyViewClasses(leaf.view, true, Boolean(rec && (rec.appliedClassMask & BIT_NO_SAFE_LINE)));
      rec?.domController?.refresh();
      if (hideTools) {
        const doc = leaf.view.containerEl?.ownerDocument ?? activeDocument;
        this.observeToolbarsInDocument(doc);
        scanShallowToolbarContainers(doc, leaf.view.containerEl, this.detectedToolbars);
      }
    });
    this.updateStatusBar(true);
  }

  updateStatusBar(force = false): void {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const isReading = activeView !== null && this.isLeafActive(activeView.leaf);
    const { hideEditingTools: hideTools, showStatusBadge: showBadge } = this.settings;

    if (
      !force &&
      activeView === this.lastStatusActiveView &&
      isReading === this.lastStatusIsReading &&
      hideTools === this.lastStatusHideTools &&
      showBadge === this.lastStatusShowBadge &&
      (!isReading || this.nativeStatusSyncedToReading)
    ) {
      return;
    }

    this.lastStatusActiveView = activeView;
    this.lastStatusIsReading = isReading;
    this.lastStatusHideTools = hideTools;
    this.lastStatusShowBadge = showBadge;

    this.syncBodyEditingToolsClass(activeView, isReading);
    this.syncNativeEditorStatusBar(activeView, isReading);

    if (!this.statusBarEl) return;
    const shouldShow = showBadge && isReading;
    if (shouldShow === this.statusBadgeVisible) return;
    this.statusBadgeVisible = shouldShow;
    this.statusBarEl.toggleClass("is-hidden", !shouldShow);
  }

  private getRawState(view: MarkdownView): MarkdownViewState {
    return this.origGetState ? this.origGetState.call(view) : view.getState();
  }

  private getCmView(view: MarkdownView): EditorView | null {
    const cm = (view.editor as unknown as { cm?: EditorView })?.cm;
    return cm && cm.state && cm.contentDOM ? cm : null;
  }

  private isLeafActive(leaf: WorkspaceLeaf): boolean {
    return this.leafRecords.get(leaf)?.active === true;
  }

  private getOrCreateRecord(leaf: WorkspaceLeaf): LeafReadingRecord {
    let rec = this.leafRecords.get(leaf);
    if (!rec) {
      rec = { active: false, previousSourceMode: false, appliedClassMask: 0 };
      this.leafRecords.set(leaf, rec);
    }
    return rec;
  }

  private setLeafActive(leaf: WorkspaceLeaf, active: boolean): LeafReadingRecord {
    const rec = this.getOrCreateRecord(leaf);
    rec.active = active;
    if (active) this.activeLeaves.add(leaf);
    else this.activeLeaves.delete(leaf);
    return rec;
  }

  private getNativeEditorStatusItem(): HTMLElement | null {
    const doc = activeDocument;
    if (this.cachedNativeStatusItem?.isConnected && this.cachedNativeStatusItem.ownerDocument === doc) {
      return this.cachedNativeStatusItem;
    }
    const found =
      doc.querySelector<HTMLElement>(".status-bar .status-bar-item.plugin-editor-status") ??
      doc.querySelector<HTMLElement>('.status-bar .status-bar-item[data-live-reading-native-status="true"]');
    if (found) { this.cachedNativeStatusItem = found; return found; }

    const items = doc.querySelectorAll<HTMLElement>(".status-bar .status-bar-item.mod-clickable");
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item.classList.contains("live-reading-status-bar") && item.querySelector(`${TOGGLE_BTN_ICON_SELECTOR}, ${SOURCE_ICON_SELECTOR}`)) {
        item.dataset.liveReadingNativeStatus = "true";
        this.cachedNativeStatusItem = item;
        return item;
      }
    }
    this.cachedNativeStatusItem = null;
    return null;
  }

  private getNativeEditorStatusIconHost(statusItem: HTMLElement): HTMLElement {
    if (this.cachedNativeStatusIconHost?.isConnected && statusItem.contains(this.cachedNativeStatusIconHost)) {
      return this.cachedNativeStatusIconHost;
    }
    this.cachedNativeStatusIconHost = statusItem.querySelector<HTMLElement>(".status-bar-item-icon") ?? statusItem;
    return this.cachedNativeStatusIconHost;
  }

  private setupNativeStatusBarSync(): void {
    const doc = activeDocument;
    const target = this.getNativeEditorStatusItem() ?? doc.querySelector<HTMLElement>(".status-bar");
    if (target && typeof MutationObserver !== "undefined") {
      const obs = new MutationObserver(() => {
        if (this.updatingNativeStatus || this.activeLeaves.size === 0) return;
        this.nativeStatusSyncedToReading = false;
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (activeView && this.isLeafActive(activeView.leaf)) this.syncNativeEditorStatusBar(activeView, true);
      });
      obs.observe(target, { childList: true, subtree: true });
      this.observers.push(obs);
    }
    this.observeMenusInDocument(doc);
  }

  private observeMenusInDocument(doc: Document): void {
    if (!doc?.body || this.observedMenuDocs.has(doc) || typeof MutationObserver === "undefined") return;
    this.observedMenuDocs.add(doc);

    const obs = new MutationObserver((mutations) => {
      if (this.activeLeaves.size === 0) return;
      const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
      const activeInReading = activeView !== null && this.isLeafActive(activeView.leaf);
      const checkToolbars = this.settings.hideEditingTools;

      for (let i = 0; i < mutations.length; i++) {
        const added = mutations[i].addedNodes;
        for (let j = 0; j < added.length; j++) {
          const node = added[j];
          if (node.nodeType !== 1) continue;
          const el = node as HTMLElement;
          if (activeInReading && activeView) {
            if (el.classList.contains("menu")) { this.patchMenuWithRetries(el, activeView); continue; }
            if (el.classList.contains("menu-container")) {
              const nested = el.querySelector<HTMLElement>(".menu");
              if (nested) this.patchMenuWithRetries(nested, activeView);
              continue;
            }
          }
          if (checkToolbars) tagEditingToolbarIfMatched(el, this.detectedToolbars);
        }
      }
    });
    obs.observe(doc.body, { childList: true });
    this.observers.push(obs);
  }

  private observeToolbarsInDocument(doc: Document | null): void {
    if (!doc || typeof MutationObserver === "undefined") return;
    for (const root of [doc.querySelector(".workspace-split.mod-root"), doc.querySelector(".workspace")]) {
      if (!root || this.observedToolbarRoots.has(root)) continue;
      this.observedToolbarRoots.add(root);
      const obs = new MutationObserver((mutations) => {
        if (this.activeLeaves.size === 0 || !this.settings.hideEditingTools) return;
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j++) {
            if (added[j].nodeType === 1) tagEditingToolbarIfMatched(added[j] as HTMLElement, this.detectedToolbars);
          }
        }
      });
      obs.observe(root, { childList: true });
      this.observers.push(obs);
    }
  }

  private patchMenuWithRetries(menu: HTMLElement, activeView: MarkdownView): void {
    const callbacks = {
      onSelectLivePreview: () => { void this.exitToLivePreview(activeView); },
      onSelectSourceMode: () => { void this.exitToSourceMode(activeView); },
      onSelectNativeReading: () => { void this.openInNativeReadingView(activeView); },
    };
    if (patchEditorModeMenu(menu, callbacks)) return;
    queueMicrotask(() => {
      if (!menu.isConnected || !this.isLeafActive(activeView.leaf) || patchEditorModeMenu(menu, callbacks)) return;
      (menu.ownerDocument?.defaultView ?? window).requestAnimationFrame(() => {
        if (menu.isConnected && this.isLeafActive(activeView.leaf)) patchEditorModeMenu(menu, callbacks);
      });
    });
  }

  private syncNativeEditorStatusBar(activeView: MarkdownView | null, isReading: boolean): void {
    if (isReading && this.nativeStatusSyncedToReading) return;
    const statusItem = this.getNativeEditorStatusItem();
    if (!statusItem) return;

    const iconHost = this.getNativeEditorStatusIconHost(statusItem);
    this.updatingNativeStatus = true;
    try {
      if (isReading) {
        if (!iconHost.querySelector(READING_ICON_SELECTOR)) {
          const existingSvg = iconHost.querySelector(EDIT_ICON_SELECTOR);
          if (existingSvg) this.savedNativeStatusIconNode = existingSvg.cloneNode(true);
          setIcon(iconHost, "book-open");
        }
        statusItem.addClass("is-live-reading-native-status");
        this.nativeStatusSyncedToReading = true;
      } else {
        this.nativeStatusSyncedToReading = false;
        if (statusItem.classList.contains("is-live-reading-native-status")) {
          statusItem.removeClass("is-live-reading-native-status");
          this.restoreNativeStatusIconForView(iconHost, activeView);
        }
      }
    } finally {
      this.updatingNativeStatus = false;
    }
  }

  private restoreNativeEditorStatusBar(): void {
    const statusItem = this.getNativeEditorStatusItem();
    if (!statusItem?.classList.contains("is-live-reading-native-status")) return;
    this.updatingNativeStatus = true;
    try {
      statusItem.removeClass("is-live-reading-native-status");
      this.restoreNativeStatusIconForView(
        this.getNativeEditorStatusIconHost(statusItem),
        this.app.workspace.getActiveViewOfType(MarkdownView)
      );
    } finally {
      this.updatingNativeStatus = false;
    }
  }

  private restoreNativeStatusIconForView(iconHost: HTMLElement, activeView: MarkdownView | null): void {
    if (activeView) {
      if (activeView.getMode() === "preview") { setIcon(iconHost, "book-open"); return; }
      if (this.getRawState(activeView).source === true) {
        if (!iconHost.querySelector(SOURCE_ICON_SELECTOR)) setIcon(iconHost, "code-2");
        return;
      }
    }
    if (this.savedNativeStatusIconNode) {
      iconHost.empty();
      iconHost.appendChild(this.savedNativeStatusIconNode.cloneNode(true));
    } else {
      setIcon(iconHost, "edit-3");
    }
  }

  private syncBodyEditingToolsClass(activeView: MarkdownView | null, isReading: boolean): void {
    const shouldHide = isReading && this.settings.hideEditingTools;
    const targetDoc = activeView?.containerEl?.ownerDocument ?? activeDocument;

    for (const prevDoc of Array.from(this.bodyHideToolsDocs)) {
      if (prevDoc !== targetDoc || !shouldHide) {
        prevDoc.body?.classList?.remove("live-reading-active-hide-editing-tools");
        this.bodyHideToolsDocs.delete(prevDoc);
      }
    }
    if (shouldHide && targetDoc?.body?.classList && !this.bodyHideToolsDocs.has(targetDoc)) {
      targetDoc.body.classList.add("live-reading-active-hide-editing-tools");
      this.bodyHideToolsDocs.add(targetDoc);
    }
  }

  private clearBodyEditingToolsClasses(): void {
    for (const doc of this.bodyHideToolsDocs) doc.body?.classList?.remove("live-reading-active-hide-editing-tools");
    this.bodyHideToolsDocs.clear();
  }

  private patchTogglePreviewCommand(): void {
    if (this.patchedTogglePreviewCmd) return;
    const cmd = (this.app as unknown as { commands?: { commands?: Record<string, ObsidianCommand> } }).commands
      ?.commands?.["markdown:toggle-preview"];
    if (!cmd?.checkCallback) return;

    const origCheck = cmd.checkCallback;
    this.patchedTogglePreviewCmd = cmd;
    this.origTogglePreviewCheck = origCheck;
    const handleCheck = this.handleTogglePreviewCommand.bind(this, origCheck);
    cmd.checkCallback = function (this: ObsidianCommand, checking: boolean): boolean | void {
      return handleCheck(this, checking);
    };
  }

  private handleTogglePreviewCommand(
    origCheck: (this: ObsidianCommand, checking: boolean) => boolean | void,
    cmdThis: ObsidianCommand,
    checking: boolean
  ): boolean | void {
    if (!this.settings.takeOverNativeToggle) return origCheck.call(cmdThis, checking);
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) return origCheck.call(cmdThis, checking);
    if (view.getMode() === "preview") {
      if (!checking) this.nativeBypassLeaves.delete(view.leaf);
      return origCheck.call(cmdThis, checking);
    }
    if (!checking) void this.toggleLiveReading(view);
    return true;
  }

  private patchMarkdownViewState(): void {
    const origSetState = getPrototypeMethod(MarkdownView.prototype, "setState") as typeof this.origSetState;
    const origGetState = getPrototypeMethod(MarkdownView.prototype, "getState") as typeof this.origGetState;
    const origOnPaneMenu = getPrototypeMethod(MarkdownView.prototype, "onPaneMenu") as typeof this.origOnPaneMenu;
    if (!origSetState || !origGetState) return;
    this.origSetState = origSetState;
    this.origGetState = origGetState;

    const handleGetState = this.handleInterceptedGetState.bind(this, origGetState);
    const handleSetState = this.handleInterceptedSetState.bind(this, origSetState, origGetState);
    MarkdownView.prototype.getState = function (this: MarkdownView): Record<string, unknown> {
      return handleGetState(this);
    };
    MarkdownView.prototype.setState = async function (
      this: MarkdownView,
      state: unknown,
      result: ViewStateResult
    ): Promise<void> {
      return handleSetState(this, state, result);
    };

    if (origOnPaneMenu) {
      this.origOnPaneMenu = origOnPaneMenu;
      const handleOnPaneMenu = this.handleInterceptedOnPaneMenu.bind(this, origOnPaneMenu);
      MarkdownView.prototype.onPaneMenu = function (this: MarkdownView, menu: Menu, source: string): void {
        handleOnPaneMenu(this, menu, source);
      };
    }
  }

  /**
   * Patches Obsidian's pane/more-options menu (including Obsidian 1.16+ Mobile Native Interface
   * iOS/Android menus that do not render HTML `.menu` DOM nodes) while in Live Reading:
   * - Marks the Reading ("阅读" / "Read") toggle item with a native checkmark (`setChecked(true)`).
   * - Hooks its click handler to exit Live Reading cleanly back to Editing mode (Alt+Click on
   *   desktop still opens Native Reading View).
   * - Ensures Source mode ("源码模式") exits Live Reading cleanly into Source mode.
   */
  private handleInterceptedOnPaneMenu(
    origOnPaneMenu: (this: MarkdownView, menu: Menu, source: string) => void,
    view: MarkdownView,
    menu: Menu,
    source: string
  ): void {
    if (!this.isLeafActive(view.leaf) || !menu || typeof menu.addItem !== "function") {
      origOnPaneMenu.call(view, menu, source);
      return;
    }

    const restoreMenu = this.wrapPaneMenuAddItem(menu, view);
    try {
      origOnPaneMenu.call(view, menu, source);
    } finally {
      restoreMenu();
    }
  }

  private wrapPaneMenuAddItem(menu: Menu, view: MarkdownView): () => void {
    const origAddItem = getPrototypeMethod(menu, "addItem") as
      | ((this: Menu, cb: (item: MenuItem) => unknown) => Menu)
      | undefined;
    if (!origAddItem) return () => {};
    const hadOwnAddItem = Object.prototype.hasOwnProperty.call(menu, "addItem");
    const subRestores: Array<() => void> = [];
    let matchedReading = false;
    let matchedSource = false;
    let matchedEdit = false;

    menu.addItem = (cb: (item: MenuItem) => unknown): Menu => {
      return origAddItem.call(menu, (item: MenuItem) => {
        let iconName = "";
        let sectionName = "";
        let wasChecked = false;
        let origClickCb: ((evt: MouseEvent | KeyboardEvent) => unknown) | null = null;

        const origSetIcon = getPrototypeMethod(item, "setIcon") as
          | ((this: MenuItem, icon: string | null) => MenuItem)
          | undefined;
        const origSetSection = getPrototypeMethod(item, "setSection") as
          | ((this: MenuItem, section: string) => MenuItem)
          | undefined;
        const origSetChecked = getPrototypeMethod(item, "setChecked") as
          | ((this: MenuItem, checked: boolean | null) => MenuItem)
          | undefined;
        const origOnClick = getPrototypeMethod(item, "onClick") as
          | ((this: MenuItem, clickCb: (evt: MouseEvent | KeyboardEvent) => unknown) => MenuItem)
          | undefined;
        const origSetSubmenu = getPrototypeMethod(item, "setSubmenu") as
          | ((this: MenuItem) => Menu)
          | undefined;

        const ownSetIcon = Object.prototype.hasOwnProperty.call(item, "setIcon");
        const ownSetSection = Object.prototype.hasOwnProperty.call(item, "setSection");
        const ownSetChecked = Object.prototype.hasOwnProperty.call(item, "setChecked");
        const ownOnClick = Object.prototype.hasOwnProperty.call(item, "onClick");
        const ownSetSubmenu = Object.prototype.hasOwnProperty.call(item, "setSubmenu");

        if (origSetIcon) {
          item.setIcon = (icon: string | null): MenuItem => {
            if (typeof icon === "string") iconName = icon;
            return origSetIcon.call(item, icon);
          };
        }
        if (origSetSection) {
          item.setSection = (section: string): MenuItem => {
            sectionName = section;
            return origSetSection.call(item, section);
          };
        }
        if (origSetChecked) {
          item.setChecked = (checked: boolean | null): MenuItem => {
            wasChecked = Boolean(checked);
            return origSetChecked.call(item, checked);
          };
        }
        if (origOnClick) {
          item.onClick = (clickCb: (evt: MouseEvent | KeyboardEvent) => unknown): MenuItem => {
            origClickCb = clickCb;
            return item;
          };
        }
        if (origSetSubmenu) {
          (item as unknown as { setSubmenu: () => Menu }).setSubmenu = (): Menu => {
            const sub = origSetSubmenu.call(item);
            if (sub && typeof sub.addItem === "function") {
              subRestores.push(this.wrapPaneMenuAddItem(sub, view));
            }
            return sub;
          };
        }

        try {
          cb(item);
        } finally {
          if (origSetIcon) restorePatchedMethod(item, "setIcon", ownSetIcon, origSetIcon);
          if (origSetSection) restorePatchedMethod(item, "setSection", ownSetSection, origSetSection);
          if (origSetChecked) restorePatchedMethod(item, "setChecked", ownSetChecked, origSetChecked);
          if (origOnClick) restorePatchedMethod(item, "onClick", ownOnClick, origOnClick);
          if (origSetSubmenu) restorePatchedMethod(item, "setSubmenu", ownSetSubmenu, origSetSubmenu);
        }

        const isReadingIcon =
          READING_MENU_ICON_NAMES.has(iconName) ||
          (EYE_MENU_ICON_NAMES.has(iconName) && (sectionName === "" || sectionName === "view" || sectionName === "pane"));

        if (!matchedReading && isReadingIcon) {
          matchedReading = true;
          origSetChecked?.call(item, true);
          origOnClick?.call(item, (evt) => {
            if (evt && "altKey" in evt && evt.altKey) {
              void this.openInNativeReadingView(view);
            } else {
              void this.toggleLiveReading(view);
            }
          });
        } else if (!matchedSource && SOURCE_MENU_ICON_NAMES.has(iconName)) {
          matchedSource = true;
          if (wasChecked) origSetChecked?.call(item, false);
          origOnClick?.call(item, () => {
            void this.exitToSourceMode(view);
          });
        } else if (!matchedEdit && wasChecked && EDIT_MENU_ICON_NAMES.has(iconName)) {
          matchedEdit = true;
          origSetChecked?.call(item, false);
          origOnClick?.call(item, () => {
            void this.exitToLivePreview(view);
          });
        } else if (origClickCb) {
          origOnClick?.call(item, origClickCb);
        }
      });
    };

    return () => {
      restorePatchedMethod(menu, "addItem", hadOwnAddItem, origAddItem);
      for (let i = 0; i < subRestores.length; i++) subRestores[i]();
    };
  }

  private handleInterceptedGetState(
    origGetState: (this: MarkdownView) => Record<string, unknown>,
    view: MarkdownView
  ): Record<string, unknown> {
    const state = origGetState.call(view) as MarkdownViewState;
    if (this.isLeafActive(view.leaf)) state.liveReading = true;
    else if ("liveReading" in state) delete state.liveReading;
    return state;
  }

  private async handleInterceptedSetState(
    origSetState: (this: MarkdownView, state: unknown, result: ViewStateResult) => Promise<void>,
    origGetState: (this: MarkdownView) => Record<string, unknown>,
    view: MarkdownView,
    state: unknown,
    result: ViewStateResult
  ): Promise<void> {
    const nextState = (state ?? {}) as MarkdownViewState;
    const leaf = view.leaf;
    if (this.internalStateUpdateLeaves.has(leaf)) return origSetState.call(view, state, result);

    const prevFile = view.file?.path;
    const isSameFile = !nextState.file || !prevFile || nextState.file === prevFile;
    const wasActive = this.isLeafActive(leaf);

    // 1. Intercept Reading Mode (`mode === "preview"`).
    if (nextState.mode === "preview") {
      if (!this.settings.takeOverNativeToggle || this.nativeBypassLeaves.has(leaf)) {
        if (wasActive) this.deactivateLiveReadingOnView(view, false);
        await origSetState.call(view, state, result);
        this.updateStatusBar();
        return;
      }

      // If ALREADY in Live Reading on the same note, a repeat `mode: "preview"` request
      // (e.g. Obsidian 1.16+ Mobile tapping the native "阅读 / Read" toggle button while
      // underlying getMode() is "source") toggles cleanly back to Editing mode.
      if (wasActive && isSameFile) {
        const shouldRestoreSource = this.getOrCreateRecord(leaf).previousSourceMode;
        if (this.settings.scope === "global") {
          this.globalReadingActive = false;
          this.syncGlobalMode(false, leaf);
        }
        this.deactivateLiveReadingOnView(view, true);
        const exitState: MarkdownViewState = {
          ...nextState,
          mode: "source",
          source: shouldRestoreSource,
        };
        delete exitState.liveReading;
        await origSetState.call(view, exitState, result);
        this.updateStatusBar();
        return;
      }

      const raw = origGetState.call(view) as MarkdownViewState;
      const cmBefore = this.getCmView(view);
      const rec = this.setLeafActive(leaf, true);
      if (!wasActive) {
        rec.previousSourceMode = raw.mode === "source" && raw.source === true;
        if (cmBefore) {
          const { anchor, head } = cmBefore.state.selection.main;
          rec.savedSelection = { anchor, head };
        }
      }

      const redirected: MarkdownViewState = { ...nextState, mode: "source", source: false };
      delete redirected.liveReading;
      await origSetState.call(view, redirected, result);
      this.activateLiveReadingOnView(view);

      if (this.settings.scope === "global" && !this.globalReadingActive) {
        this.globalReadingActive = true;
        this.syncGlobalMode(true, leaf);
      }
      this.updateStatusBar();
      return;
    }

    if (nextState.mode === "source") this.nativeBypassLeaves.delete(leaf);

    // 2. Explicit switch to Source Mode (must precede `liveReading: true` restore).
    if (wasActive && nextState.mode === "source" && nextState.source === true) {
      if (this.settings.scope === "global") {
        this.globalReadingActive = false;
        this.syncGlobalMode(false, leaf);
      }
      this.deactivateLiveReadingOnView(view, true);
      const editState: MarkdownViewState = { ...nextState };
      delete editState.liveReading;
      await origSetState.call(view, editState, result);
      this.updateStatusBar();
      return;
    }

    // 3. Restoring a saved Live Reading leaf across Obsidian restarts.
    if (!wasActive && nextState.liveReading === true && nextState.source !== true) {
      const rec = this.setLeafActive(leaf, true);
      rec.previousSourceMode = false;
      const clean: MarkdownViewState = { ...nextState, mode: "source", source: false };
      delete clean.liveReading;
      await origSetState.call(view, clean, result);
      this.activateLiveReadingOnView(view);
      this.updateStatusBar();
      return;
    }

    // 4. Normal state update (including navigating to another file in an active Live Reading tab).
    const forwarded: MarkdownViewState = { ...nextState };
    delete forwarded.liveReading;
    await origSetState.call(view, forwarded, result);

    if (this.isLeafActive(leaf) || (this.settings.scope === "global" && this.globalReadingActive)) {
      const rec = this.setLeafActive(leaf, true);
      if (nextState.file && prevFile && nextState.file !== prevFile) rec.savedSelection = undefined;
      this.activateLiveReadingOnView(view);
    }
    this.updateStatusBar();
  }

  private restoreExistingLeaves(): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!(leaf.view instanceof MarkdownView)) return;
      if ((leaf.view.getState() as MarkdownViewState).liveReading === true) {
        this.setLeafActive(leaf, true);
        this.activateLiveReadingOnView(leaf.view);
      }
    });
  }

  private ensureLeafSync(view: MarkdownView): void {
    const leaf = view.leaf;
    if (this.nativeBypassLeaves.has(leaf)) return;

    if (this.settings.scope === "global" && this.globalReadingActive && !this.isLeafActive(leaf) && view.getMode() === "source") {
      this.setLeafActive(leaf, true);
      this.activateLiveReadingOnView(view);
      return;
    }
    if (!this.isLeafActive(leaf)) return;

    const cm = this.getCmView(view);
    if (cm && !isEditorInLiveReading(cm)) {
      this.activateLiveReadingOnView(view);
    } else {
      this.syncHeaderToggleButton(view, true);
      this.leafRecords.get(leaf)?.domController?.syncInlineTitleLock();
    }
  }

  async toggleLiveReading(view: MarkdownView): Promise<void> {
    const nextActive = !this.isLeafActive(view.leaf);
    if (this.settings.scope === "global") {
      this.globalReadingActive = nextActive;
      await this.setLeafLiveReading(view, nextActive);
      this.syncGlobalMode(nextActive, view.leaf);
    } else {
      await this.setLeafLiveReading(view, nextActive);
    }
    this.updateStatusBar();
  }

  async exitToLivePreview(
    view: MarkdownView,
    targetSelection?: { anchor: number; head: number }
  ): Promise<void> {
    await this.exitToMode(view, false, targetSelection);
  }

  async exitToSourceMode(view: MarkdownView): Promise<void> {
    await this.exitToMode(view, true);
  }

  private async exitToMode(
    view: MarkdownView,
    sourceMode: boolean,
    targetSelection?: { anchor: number; head: number }
  ): Promise<void> {
    const leaf = view.leaf;
    this.getOrCreateRecord(leaf).previousSourceMode = false;
    if (this.settings.scope === "global") {
      this.globalReadingActive = false;
      this.syncGlobalMode(false, leaf);
    }
    this.deactivateLiveReadingOnView(view, true, targetSelection);
    const raw = this.getRawState(view);
    if (sourceMode || raw.mode !== "source" || raw.source === true) {
      await this.runInternalSetState(view, { ...raw, mode: "source", source: sourceMode });
    }
    this.updateStatusBar();
  }

  private syncGlobalMode(enabled: boolean, skipLeaf?: WorkspaceLeaf): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf !== skipLeaf && leaf.view instanceof MarkdownView && !this.nativeBypassLeaves.has(leaf)) {
        void this.setLeafLiveReading(leaf.view, enabled);
      }
    });
  }

  private async setLeafLiveReading(view: MarkdownView, enabled: boolean): Promise<void> {
    const leaf = view.leaf;
    if (enabled) {
      const raw = this.getRawState(view);
      const rec = this.setLeafActive(leaf, true);
      rec.previousSourceMode = raw.mode === "source" && raw.source === true;
      const cmBefore = this.getCmView(view);
      if (cmBefore) {
        const { anchor, head } = cmBefore.state.selection.main;
        rec.savedSelection = { anchor, head };
      }
      if (raw.mode !== "source" || raw.source === true) {
        await this.runInternalSetState(view, { ...raw, mode: "source", source: false });
      }
      this.activateLiveReadingOnView(view);
    } else {
      const shouldRestoreSource = this.getOrCreateRecord(leaf).previousSourceMode;
      this.deactivateLiveReadingOnView(view, true);
      if (shouldRestoreSource) {
        await this.runInternalSetState(view, { ...this.getRawState(view), mode: "source", source: true });
      }
    }
  }

  async openInNativeReadingView(view: MarkdownView): Promise<void> {
    const leaf = view.leaf;
    if (this.isLeafActive(leaf)) this.deactivateLiveReadingOnView(view, false);
    this.nativeBypassLeaves.add(leaf);
    await this.runInternalSetState(view, { ...this.getRawState(view), mode: "preview" });
    new Notice("Switched to native reading view for this tab.");
    this.updateStatusBar();
  }

  private async runInternalSetState(view: MarkdownView, state: MarkdownViewState): Promise<void> {
    const leaf = view.leaf;
    this.internalStateUpdateLeaves.add(leaf);
    try {
      const clean = { ...state };
      delete clean.liveReading;
      await view.setState(clean, { history: false });
    } finally {
      this.internalStateUpdateLeaves.delete(leaf);
    }
  }

  private activateLiveReadingOnView(view: MarkdownView): void {
    const leaf = view.leaf;
    const rec = this.setLeafActive(leaf, true);
    const cm = this.getCmView(view);
    const hasSafePosition = cm ? setEditorLiveReading(cm, true).hasSafePosition : true;

    if (!rec.domController) {
      rec.domController = new LiveReadingDomController(
        this.app,
        view,
        () => this.settings,
        (targetSelection) => { void this.exitToLivePreview(view, targetSelection); }
      );
    }
    rec.domController.attach();
    this.applyViewClasses(view, true, !hasSafePosition);
    this.syncHeaderToggleButton(view, true);
    if (this.app.workspace.getActiveViewOfType(MarkdownView) === view) rec.domController.focusScroller();

    const ownerDoc = view.containerEl?.ownerDocument;
    if (ownerDoc) {
      this.observeMenusInDocument(ownerDoc);
      if (this.settings.hideEditingTools) {
        this.observeToolbarsInDocument(ownerDoc);
        scanShallowToolbarContainers(ownerDoc, view.containerEl, this.detectedToolbars);
      }
    }

    if (!cm || !rec.headerBtnEl) {
      window.setTimeout(() => {
        if (!this.isLeafActive(leaf)) return;
        const lateCm = this.getCmView(view);
        if (lateCm && !isEditorInLiveReading(lateCm)) {
          this.applyViewClasses(view, true, !setEditorLiveReading(lateCm, true).hasSafePosition);
          rec.domController?.refresh();
        }
        if (!rec.headerBtnEl) this.syncHeaderToggleButton(view, true);
        this.updateStatusBar();
      }, 50);
    }
  }

  private deactivateLiveReadingOnView(
    view: MarkdownView,
    restoreSelection: boolean,
    overrideSelection?: { anchor: number; head: number }
  ): void {
    const leaf = view.leaf;
    const rec = this.leafRecords.get(leaf);
    if (rec) {
      this.setLeafActive(leaf, false);
      rec.domController?.detach();
      rec.domController = undefined;
    }
    const cm = this.getCmView(view);
    if (cm && isEditorInLiveReading(cm)) {
      const targetSel = overrideSelection ?? (restoreSelection ? rec?.savedSelection : undefined);
      setEditorLiveReading(cm, false, targetSel, overrideSelection !== undefined);
    }
    if (rec) { rec.savedSelection = undefined; rec.previousSourceMode = false; }
    this.applyViewClasses(view, false, false);
    this.syncHeaderToggleButton(view, false);
  }

  private applyViewClasses(view: MarkdownView, active: boolean, noSafeLine = false): void {
    const el = view.containerEl;
    if (!el) return;
    const leafEl =
      (view.leaf as unknown as { containerEl?: HTMLElement })?.containerEl ??
      el.closest?.<HTMLElement>(".workspace-leaf") ??
      null;
    const rec = this.getOrCreateRecord(view.leaf);

    const nextMask = active
      ? BIT_ACTIVE |
        (this.settings.hideEditControls ? BIT_HIDE_CONTROLS : 0) |
        (!this.settings.showLineNumbers ? BIT_HIDE_LINE_NUMBERS : 0) |
        (this.settings.hideEditingTools ? BIT_HIDE_EDITING_TOOLS : 0) |
        (this.settings.singleClickLinks ? BIT_SINGLE_CLICK_LINKS : 0) |
        (this.settings.allowCheckboxToggle ? BIT_ALLOW_CHECKBOX : 0) |
        (noSafeLine ? BIT_NO_SAFE_LINE : 0)
      : 0;

    if (rec.appliedContainerEl === el && rec.appliedLeafEl === (leafEl ?? undefined) && rec.appliedClassMask === nextMask) {
      return;
    }
    if (rec.appliedLeafEl && rec.appliedLeafEl !== leafEl) {
      rec.appliedLeafEl.classList.remove("live-reading-leaf-hide-editing-tools");
    }

    const diff = rec.appliedContainerEl === el ? rec.appliedClassMask ^ nextMask : 0x7f;
    for (let i = 0; i < VIEW_CLASS_BITS.length; i++) {
      const [bit, cls] = VIEW_CLASS_BITS[i];
      if (diff & bit) el.toggleClass(cls, (nextMask & bit) !== 0);
    }
    if (leafEl) leafEl.classList.toggle("live-reading-leaf-hide-editing-tools", (nextMask & BIT_HIDE_EDITING_TOOLS) !== 0);

    rec.appliedClassMask = nextMask;
    rec.appliedContainerEl = el;
    rec.appliedLeafEl = leafEl ?? undefined;
  }

  private findHeaderToggleButton(view: MarkdownView): HTMLElement | null {
    const cached = view.containerEl.querySelector<HTMLElement>('.view-actions .view-action[data-live-reading-toggle="true"]');
    if (cached) return cached;
    const actions = view.containerEl.querySelectorAll<HTMLElement>(".view-actions .view-action");
    for (let i = 0; i < actions.length; i++) {
      if (actions[i].querySelector(TOGGLE_BTN_ICON_SELECTOR)) {
        actions[i].dataset.liveReadingToggle = "true";
        return actions[i];
      }
    }
    return null;
  }

  private syncHeaderToggleButton(view: MarkdownView, active: boolean): void {
    const leaf = view.leaf;
    const rec = this.getOrCreateRecord(leaf);
    const btn = rec.headerBtnEl ?? this.findHeaderToggleButton(view);
    if (!btn) return;

    if (active) {
      if (!rec.headerBtnEl) {
        rec.headerBtnEl = btn;
        rec.originalHeaderIconNode = btn.firstElementChild?.cloneNode(true);
        rec.originalHeaderLabel = btn.getAttribute("aria-label") ?? "";
      }
      if (!btn.classList.contains("is-live-reading-action") || !btn.querySelector(".lucide-pencil")) {
        setIcon(btn, "pencil");
        btn.setAttribute("aria-label", "Current view: reading\nClick to edit (Alt+Click for native reading view)");
        btn.addClass("is-live-reading-action");
      }
      if (!rec.headerBtnCleanup) {
        const handler = (evt: MouseEvent) => {
          if (!this.isLeafActive(leaf)) return;
          evt.preventDefault();
          evt.stopPropagation();
          evt.stopImmediatePropagation();
          if (evt.altKey) void this.openInNativeReadingView(view);
          else void this.toggleLiveReading(view);
        };
        btn.addEventListener("click", handler, true);
        rec.headerBtnCleanup = () => btn.removeEventListener("click", handler, true);
      }
      return;
    }

    rec.headerBtnCleanup?.();
    rec.headerBtnCleanup = undefined;
    btn.removeClass("is-live-reading-action");
    if (rec.originalHeaderIconNode) {
      btn.empty();
      btn.appendChild(rec.originalHeaderIconNode.cloneNode(true));
      rec.originalHeaderIconNode = undefined;
    } else if (rec.headerBtnEl) {
      setIcon(btn, "book-open");
    }
    if (rec.originalHeaderLabel !== undefined) {
      if (rec.originalHeaderLabel) btn.setAttribute("aria-label", rec.originalHeaderLabel);
      else btn.removeAttribute("aria-label");
      rec.originalHeaderLabel = undefined;
    }
    rec.headerBtnEl = undefined;
  }
}
