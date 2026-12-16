import {
  MarkdownView,
  MarkdownViewModeType,
  Notice,
  Plugin,
  ViewStateResult,
  WorkspaceLeaf,
  setIcon,
} from "obsidian";
import { EditorView } from "@codemirror/view";
import {
  createLiveReadingExtension,
  isEditorInLiveReading,
  setEditorLiveReading,
} from "./cm-extension";
import { LiveReadingDomController } from "./dom-handler";
import {
  DEFAULT_SETTINGS,
  LiveReadingSettingTab,
  LiveReadingSettings,
} from "./settings";
import {
  EDIT_ICON_SELECTOR,
  READING_ICON_SELECTOR,
  SOURCE_ICON_SELECTOR,
  TOGGLE_BTN_ICON_SELECTOR,
  patchEditorModeMenu,
} from "./menu-patcher";

interface LeafReadingRecord {
  active: boolean;
  previousSourceMode: boolean;
  savedSelection?: { anchor: number; head: number };
  domController?: LiveReadingDomController;
  headerBtnCleanup?: () => void;
  headerBtnEl?: HTMLElement;
  originalHeaderIconNode?: Node;
  originalHeaderLabel?: string;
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

interface InternalApp {
  commands?: {
    commands?: Record<string, ObsidianCommand>;
  };
}

function getPrototypeMethod(
  proto: object,
  key: string
): unknown {
  let cur: object | null = proto;
  while (cur) {
    const desc = Object.getOwnPropertyDescriptor(cur, key);
    if (desc && typeof desc.value === "function") {
      return desc.value;
    }
    cur = Object.getPrototypeOf(cur) as object | null;
  }
  return undefined;
}

export default class LiveReadingPlugin extends Plugin {
  settings: LiveReadingSettings = { ...DEFAULT_SETTINGS };

  private leafRecords = new WeakMap<WorkspaceLeaf, LeafReadingRecord>();
  private nativeBypassLeaves = new WeakSet<WorkspaceLeaf>();
  private internalStateUpdateLeaves = new WeakSet<WorkspaceLeaf>();
  private globalReadingActive = false;

  private origSetState:
    | ((this: MarkdownView, state: unknown, result: ViewStateResult) => Promise<void>)
    | null = null;
  private origGetState: ((this: MarkdownView) => Record<string, unknown>) | null = null;
  private origGetMode: ((this: MarkdownView) => MarkdownViewModeType) | null = null;
  private origTogglePreviewCheck:
    | ((this: ObsidianCommand, checking: boolean) => boolean | void)
    | null = null;
  private patchedTogglePreviewCmd: ObsidianCommand | null = null;

  private statusBarEl: HTMLElement | null = null;
  private statusBadgeVisible = false;
  private cachedNativeStatusItem: HTMLElement | null = null;
  private nativeStatusObserver: MutationObserver | null = null;
  private menuObservers: MutationObserver[] = [];
  private observedMenuDocs = new WeakSet<Document>();
  private bodyHideToolsDocs = new Set<Document>();
  private savedNativeStatusIconNode: Node | null = null;
  private updatingNativeStatus = false;
  private dispatchingLayoutChange = false;

  async onload(): Promise<void> {
    await this.loadSettings();

    // Register CodeMirror 6 extension globally (state is tracked per-EditorView via StateField).
    this.registerEditorExtension(createLiveReadingExtension());

    // Patch MarkdownView state lifecycle so Reading Mode requests enter Live Reading seamlessly.
    this.patchMarkdownViewState();

    // Register settings tab.
    this.addSettingTab(new LiveReadingSettingTab(this.app, this));

    // Register status bar indicator (build inner DOM once; toggle only `.is-hidden` at runtime).
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("live-reading-status-bar", "is-hidden");
    this.statusBarEl.setAttribute("aria-label", "Toggle reading mode");
    const iconSpan = this.statusBarEl.createSpan({
      cls: "live-reading-status-icon",
    });
    setIcon(iconSpan, "book-open");
    this.statusBarEl.createSpan({
      text: "Live Reading",
      cls: "live-reading-status-text",
    });
    this.statusBadgeVisible = false;
    this.registerDomEvent(this.statusBarEl, "click", () => {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (view) {
        void this.toggleLiveReading(view);
      }
    });

    // Register plugin commands.
    this.addCommand({
      id: "toggle",
      name: "Toggle reading mode",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return false;
        if (!checking) {
          void this.toggleLiveReading(view);
        }
        return true;
      },
    });

    this.addCommand({
      id: "open-native-reading-view",
      name: "Open in native reading view",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view) return false;
        if (!checking) {
          void this.openInNativeReadingView(view);
        }
        return true;
      },
    });

    // Workspace event hooks to keep state synchronized across tab switches, file loads, and splits.
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf && leaf.view instanceof MarkdownView) {
          this.ensureLeafSync(leaf.view);
        }
        this.updateStatusBar();
      })
    );

    this.registerEvent(
      this.app.workspace.on("file-open", () => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view) {
          this.ensureLeafSync(view);
        }
        this.updateStatusBar();
      })
    );

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        if (this.dispatchingLayoutChange) return;
        this.app.workspace.iterateAllLeaves((leaf) => {
          if (leaf.view instanceof MarkdownView) {
            this.ensureLeafSync(leaf.view);
          }
        });
        this.updateStatusBar();
      })
    );

    // Observe newly opened popout windows so editor mode menus work there too.
    this.registerEvent(
      this.app.workspace.on("window-open", (_workspaceWindow, win) => {
        if (win?.document) {
          this.observeMenusInDocument(win.document);
        }
      })
    );

    // Patch native `markdown:toggle-preview` command once layout is ready.
    this.app.workspace.onLayoutReady(() => {
      this.patchTogglePreviewCommand();
      this.restoreExistingLeaves();
      this.setupNativeStatusBarSync();
      this.updateStatusBar();
    });
  }

  onunload(): void {
    // 0. Disconnect native status bar & menu observers and restore original icon.
    if (this.nativeStatusObserver) {
      this.nativeStatusObserver.disconnect();
      this.nativeStatusObserver = null;
    }
    for (const observer of this.menuObservers) {
      observer.disconnect();
    }
    this.menuObservers = [];
    this.observedMenuDocs = new WeakSet<Document>();
    this.restoreNativeEditorStatusBar();
    this.cachedNativeStatusItem = null;
    this.clearBodyEditingToolsClasses();

    // 1. Restore MarkdownView prototype patches.
    if (this.origSetState) {
      MarkdownView.prototype.setState = this.origSetState;
      this.origSetState = null;
    }
    if (this.origGetState) {
      MarkdownView.prototype.getState = this.origGetState;
      this.origGetState = null;
    }
    if (this.origGetMode) {
      MarkdownView.prototype.getMode = this.origGetMode;
      this.origGetMode = null;
    }

    // 2. Restore native toggle-preview command.
    if (this.patchedTogglePreviewCmd && this.origTogglePreviewCheck) {
      this.patchedTogglePreviewCmd.checkCallback = this.origTogglePreviewCheck;
      this.patchedTogglePreviewCmd = null;
      this.origTogglePreviewCheck = null;
    }

    // 3. Cleanly exit Live Reading on all open Markdown views.
    let deactivatedAny = false;
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) {
        if (this.isLeafActive(leaf)) deactivatedAny = true;
        this.deactivateLiveReadingOnView(leaf.view, false, false);
      }
    });
    if (deactivatedAny) {
      this.notifyModeChangeToPlugins();
    }
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<LiveReadingSettings> | null;
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  refreshAllViews(notifyPlugins = false): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView && this.isLeafActive(leaf)) {
        this.applyViewClasses(leaf.view, true);
        this.leafRecords.get(leaf)?.domController?.refresh();
      }
    });
    this.updateStatusBar();
    if (notifyPlugins) {
      this.notifyModeChangeToPlugins();
    }
  }

  updateStatusBar(): void {
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    const isReading =
      activeView !== null && this.isLeafActive(activeView.leaf);

    // Sync body class for globally mounted third-party editing toolbars.
    this.syncBodyEditingToolsClass(activeView, isReading);

    // Keep Obsidian's native bottom-right editor mode icon in sync (book-open in Live Reading).
    this.syncNativeEditorStatusBar(activeView, isReading);

    if (!this.statusBarEl) return;

    const shouldShow = this.settings.showStatusBadge && isReading;
    if (shouldShow === this.statusBadgeVisible) return;

    this.statusBadgeVisible = shouldShow;
    this.statusBarEl.toggleClass("is-hidden", !shouldShow);
  }

  private getNativeEditorStatusItem(): HTMLElement | null {
    const doc = activeDocument;
    if (
      this.cachedNativeStatusItem &&
      this.cachedNativeStatusItem.isConnected &&
      this.cachedNativeStatusItem.ownerDocument === doc
    ) {
      return this.cachedNativeStatusItem;
    }

    const direct = doc.querySelector<HTMLElement>(
      ".status-bar .status-bar-item.plugin-editor-status"
    );
    if (direct) {
      this.cachedNativeStatusItem = direct;
      return direct;
    }

    const marked = doc.querySelector<HTMLElement>(
      '.status-bar .status-bar-item[data-live-reading-native-status="true"]'
    );
    if (marked) {
      this.cachedNativeStatusItem = marked;
      return marked;
    }

    const items = doc.querySelectorAll<HTMLElement>(
      ".status-bar .status-bar-item.mod-clickable"
    );
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.classList.contains("live-reading-status-bar")) continue;
      if (
        item.querySelector(
          `${TOGGLE_BTN_ICON_SELECTOR}, ${SOURCE_ICON_SELECTOR}`
        )
      ) {
        item.dataset.liveReadingNativeStatus = "true";
        this.cachedNativeStatusItem = item;
        return item;
      }
    }
    this.cachedNativeStatusItem = null;
    return null;
  }

  private getNativeEditorStatusIconHost(statusItem: HTMLElement): HTMLElement {
    return (
      statusItem.querySelector<HTMLElement>(".status-bar-item-icon") ??
      statusItem
    );
  }

  private setupNativeStatusBarSync(): void {
    const doc = activeDocument;

    // Observe only the native editor status item when already mounted (avoids firing on
    // unrelated status bar updates like word count/sync); fall back to `.status-bar` if absent.
    const observeTarget =
      this.getNativeEditorStatusItem() ??
      doc.querySelector<HTMLElement>(".status-bar");
    if (observeTarget && !this.nativeStatusObserver) {
      this.nativeStatusObserver = new MutationObserver(() => {
        if (this.updatingNativeStatus) return;
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const isReading =
          activeView !== null && this.isLeafActive(activeView.leaf);
        if (isReading) {
          this.syncNativeEditorStatusBar(activeView, true);
        }
      });
      this.nativeStatusObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
      });
    }

    // Persistently watch `body` for newly mounted `.menu` elements so the editor mode popup menu
    // ALWAYS has its checkmark moved to Reading view and its items hooked, regardless of whether
    // it was opened via mousedown, click, keyboard, or a custom theme/status bar button.
    this.observeMenusInDocument(doc);
  }

  private observeMenusInDocument(doc: Document): void {
    if (!doc?.body || this.observedMenuDocs.has(doc)) return;
    this.observedMenuDocs.add(doc);

    if (typeof MutationObserver === "undefined") return;

    const observer = new MutationObserver((mutations) => {
      const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!activeView || !this.isLeafActive(activeView.leaf)) return;

      for (let i = 0; i < mutations.length; i++) {
        const added = mutations[i].addedNodes;
        for (let j = 0; j < added.length; j++) {
          const node = added[j];
          if (node.nodeType !== 1) continue;
          const el = node as HTMLElement;
          if (el.classList.contains("menu")) {
            this.patchMenuWithRetries(el, activeView);
          } else if (el.classList.contains("menu-container")) {
            const nested = el.querySelector<HTMLElement>(".menu");
            if (nested) {
              this.patchMenuWithRetries(nested, activeView);
            }
          }
        }
      }
    });

    observer.observe(doc.body, { childList: true });
    this.menuObservers.push(observer);
  }

  private patchMenuWithRetries(
    menu: HTMLElement,
    activeView: MarkdownView
  ): void {
    const callbacks = {
      onSelectLivePreview: () => {
        void this.exitToLivePreview(activeView);
      },
      onSelectSourceMode: () => {
        void this.exitToSourceMode(activeView);
      },
      onSelectNativeReading: () => {
        void this.openInNativeReadingView(activeView);
      },
    };

    if (patchEditorModeMenu(menu, callbacks)) {
      return;
    }

    // If Obsidian appended an empty `.menu` shell and populates `.menu-item` children right after,
    // retry on the next microtask and animation frame.
    queueMicrotask(() => {
      if (!menu.isConnected || !this.isLeafActive(activeView.leaf)) return;
      if (patchEditorModeMenu(menu, callbacks)) return;

      const win = menu.ownerDocument?.defaultView ?? window;
      win.requestAnimationFrame(() => {
        if (!menu.isConnected || !this.isLeafActive(activeView.leaf)) return;
        patchEditorModeMenu(menu, callbacks);
      });
    });
  }

  private syncNativeEditorStatusBar(
    activeView: MarkdownView | null,
    isReading: boolean
  ): void {
    const statusItem = this.getNativeEditorStatusItem();
    if (!statusItem) return;

    const iconHost = this.getNativeEditorStatusIconHost(statusItem);
    this.updatingNativeStatus = true;
    try {
      if (isReading) {
        const alreadyBook = iconHost.querySelector(READING_ICON_SELECTOR) !== null;
        if (!alreadyBook) {
          // Save Obsidian's exact native Live Preview SVG node before replacing it.
          const existingSvg = iconHost.querySelector(EDIT_ICON_SELECTOR);
          if (existingSvg) {
            this.savedNativeStatusIconNode = existingSvg.cloneNode(true);
          }
          setIcon(iconHost, "book-open");
        }
        statusItem.addClass("is-live-reading-native-status");
      } else if (statusItem.classList.contains("is-live-reading-native-status")) {
        statusItem.removeClass("is-live-reading-native-status");
        this.restoreNativeStatusIconForView(iconHost, activeView);
      }
    } finally {
      this.updatingNativeStatus = false;
    }
  }

  private restoreNativeEditorStatusBar(): void {
    const statusItem = this.getNativeEditorStatusItem();
    if (!statusItem || !statusItem.classList.contains("is-live-reading-native-status")) {
      return;
    }
    const iconHost = this.getNativeEditorStatusIconHost(statusItem);
    const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
    this.updatingNativeStatus = true;
    try {
      statusItem.removeClass("is-live-reading-native-status");
      this.restoreNativeStatusIconForView(iconHost, activeView);
    } finally {
      this.updatingNativeStatus = false;
    }
  }

  private syncBodyEditingToolsClass(
    activeView: MarkdownView | null,
    isReading: boolean
  ): void {
    const shouldHide = isReading && this.settings.hideEditingTools;
    const targetDoc =
      activeView?.containerEl?.ownerDocument ?? activeDocument;

    for (const prevDoc of Array.from(this.bodyHideToolsDocs)) {
      if (prevDoc !== targetDoc || !shouldHide) {
        prevDoc.body?.classList?.remove("live-reading-active-hide-editing-tools");
        this.bodyHideToolsDocs.delete(prevDoc);
      }
    }

    if (shouldHide && targetDoc?.body?.classList) {
      if (!this.bodyHideToolsDocs.has(targetDoc)) {
        targetDoc.body.classList.add("live-reading-active-hide-editing-tools");
        this.bodyHideToolsDocs.add(targetDoc);
      }
    }
  }

  private clearBodyEditingToolsClasses(): void {
    for (const doc of Array.from(this.bodyHideToolsDocs)) {
      doc.body?.classList?.remove("live-reading-active-hide-editing-tools");
    }
    this.bodyHideToolsDocs.clear();
  }

  private notifyModeChangeToPlugins(): void {
    if (this.dispatchingLayoutChange) return;
    const ws = this.app.workspace as unknown as {
      trigger?: (name: string, ...data: unknown[]) => void;
    };
    if (typeof ws?.trigger !== "function") return;

    this.dispatchingLayoutChange = true;
    try {
      ws.trigger("layout-change");
    } finally {
      this.dispatchingLayoutChange = false;
    }
  }

  private getRawMode(view: MarkdownView): MarkdownViewModeType {
    return this.origGetMode ? this.origGetMode.call(view) : view.getMode();
  }

  private restoreNativeStatusIconForView(
    iconHost: HTMLElement,
    activeView: MarkdownView | null
  ): void {
    if (activeView) {
      if (this.getRawMode(activeView) === "preview") {
        setIcon(iconHost, "book-open");
        return;
      }
      const rawState = this.origGetState
        ? (this.origGetState.call(activeView) as MarkdownViewState)
        : (activeView.getState() as MarkdownViewState);
      if (rawState.source === true) {
        if (!iconHost.querySelector(SOURCE_ICON_SELECTOR)) {
          setIcon(iconHost, "code-2");
        }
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

  private isLeafActive(leaf: WorkspaceLeaf): boolean {
    return this.leafRecords.get(leaf)?.active === true;
  }

  private getOrCreateRecord(leaf: WorkspaceLeaf): LeafReadingRecord {
    let rec = this.leafRecords.get(leaf);
    if (!rec) {
      rec = { active: false, previousSourceMode: false };
      this.leafRecords.set(leaf, rec);
    }
    return rec;
  }

  private getCmView(view: MarkdownView): EditorView | null {
    const cm = (view.editor as unknown as { cm?: EditorView })?.cm;
    return cm && cm.state && cm.contentDOM ? cm : null;
  }

  private patchTogglePreviewCommand(): void {
    if (this.patchedTogglePreviewCmd) return;

    const commands = (this.app as unknown as InternalApp).commands?.commands;
    const cmd = commands?.["markdown:toggle-preview"];
    if (!cmd || !cmd.checkCallback) return;

    const origCheck: (this: ObsidianCommand, checking: boolean) => boolean | void =
      cmd.checkCallback;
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
    if (!this.settings.takeOverNativeToggle) {
      return origCheck.call(cmdThis, checking);
    }

    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      return origCheck.call(cmdThis, checking);
    }

    // If the user explicitly opened Native Reading View, let Obsidian toggle it back to editing.
    if (this.getRawMode(view) === "preview") {
      if (!checking) {
        this.nativeBypassLeaves.delete(view.leaf);
      }
      return origCheck.call(cmdThis, checking);
    }

    if (!checking) {
      void this.toggleLiveReading(view);
    }
    return true;
  }

  private patchMarkdownViewState(): void {
    const origSetState = getPrototypeMethod(
      MarkdownView.prototype,
      "setState"
    ) as
      | ((this: MarkdownView, state: unknown, result: ViewStateResult) => Promise<void>)
      | undefined;
    const origGetState = getPrototypeMethod(
      MarkdownView.prototype,
      "getState"
    ) as ((this: MarkdownView) => Record<string, unknown>) | undefined;
    const origGetMode = getPrototypeMethod(
      MarkdownView.prototype,
      "getMode"
    ) as ((this: MarkdownView) => MarkdownViewModeType) | undefined;

    if (!origSetState || !origGetState) return;

    this.origSetState = origSetState;
    this.origGetState = origGetState;

    const handleGetState = this.handleInterceptedGetState.bind(this, origGetState);
    const handleSetState = this.handleInterceptedSetState.bind(
      this,
      origSetState,
      origGetState
    );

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

    if (origGetMode) {
      this.origGetMode = origGetMode;
      const handleGetMode = this.handleInterceptedGetMode.bind(this, origGetMode);
      MarkdownView.prototype.getMode = function (this: MarkdownView): MarkdownViewModeType {
        return handleGetMode(this);
      };
    }
  }

  private handleInterceptedGetMode(
    origGetMode: (this: MarkdownView) => MarkdownViewModeType,
    view: MarkdownView
  ): MarkdownViewModeType {
    if (
      this.settings.hideEditingTools &&
      view.leaf &&
      this.isLeafActive(view.leaf)
    ) {
      return "preview";
    }
    return origGetMode.call(view);
  }

  private handleInterceptedGetState(
    origGetState: (this: MarkdownView) => Record<string, unknown>,
    view: MarkdownView
  ): Record<string, unknown> {
    const state = origGetState.call(view) as MarkdownViewState;
    if (this.isLeafActive(view.leaf)) {
      state.liveReading = true;
    } else if ("liveReading" in state) {
      delete state.liveReading;
    }
    return state;
  }

  private async handleInterceptedSetState(
    origSetState: (
      this: MarkdownView,
      state: unknown,
      result: ViewStateResult
    ) => Promise<void>,
    origGetState: (this: MarkdownView) => Record<string, unknown>,
    view: MarkdownView,
    state: unknown,
    result: ViewStateResult
  ): Promise<void> {
    const nextState = (state ?? {}) as MarkdownViewState;
    const leaf = view.leaf;

    // Pass through internal transitions dispatched by this plugin itself.
    if (this.internalStateUpdateLeaves.has(leaf)) {
      return origSetState.call(view, state, result);
    }

    const prevFile = view.file?.path;
    const wasActive = this.isLeafActive(leaf);

    // 1. Intercept requests to enter Reading Mode (`mode === "preview"`).
    if (nextState.mode === "preview") {
      if (
        !this.settings.takeOverNativeToggle ||
        this.nativeBypassLeaves.has(leaf)
      ) {
        if (wasActive) {
          this.deactivateLiveReadingOnView(view, false);
        }
        await origSetState.call(view, state, result);
        this.updateStatusBar();
        return;
      }

      const currentRawState = origGetState.call(view) as MarkdownViewState;
      const wasSourceMode =
        !wasActive &&
        currentRawState.mode === "source" &&
        currentRawState.source === true;

      const cmBefore = this.getCmView(view);
      const rec = this.getOrCreateRecord(leaf);
      if (!wasActive) {
        rec.previousSourceMode = wasSourceMode;
        if (cmBefore) {
          const main = cmBefore.state.selection.main;
          rec.savedSelection = { anchor: main.anchor, head: main.head };
        }
      }
      rec.active = true;

      const redirectedState: MarkdownViewState = {
        ...nextState,
        mode: "source",
        source: false,
      };
      delete redirectedState.liveReading;

      await origSetState.call(view, redirectedState, result);
      this.activateLiveReadingOnView(view);

      if (this.settings.scope === "global" && !this.globalReadingActive) {
        this.globalReadingActive = true;
        this.syncGlobalMode(true, leaf);
      }

      this.updateStatusBar();
      return;
    }

    // 2. Exiting Native Reading View clears any bypass flag.
    if (nextState.mode === "source") {
      this.nativeBypassLeaves.delete(leaf);
    }

    // 3. Explicit switch to Source Mode while in Live Reading -> exit Live Reading cleanly.
    // Must run BEFORE the `liveReading === true` restore branch because Obsidian copies
    // existing state from `getState()` (which includes `liveReading: true`) when toggling Source Mode!
    if (wasActive && nextState.mode === "source" && nextState.source === true) {
      if (this.settings.scope === "global") {
        this.globalReadingActive = false;
      }
      this.deactivateLiveReadingOnView(view, true);

      const sourceState: MarkdownViewState = { ...nextState };
      delete sourceState.liveReading;

      await origSetState.call(view, sourceState, result);
      this.updateStatusBar();
      return;
    }

    // 4. Restoring a saved Live Reading leaf across Obsidian restarts.
    if (!wasActive && nextState.liveReading === true && nextState.source !== true) {
      const rec = this.getOrCreateRecord(leaf);
      rec.active = true;
      rec.previousSourceMode = false;

      const cleanState: MarkdownViewState = {
        ...nextState,
        mode: "source",
        source: false,
      };
      delete cleanState.liveReading;

      await origSetState.call(view, cleanState, result);
      this.activateLiveReadingOnView(view);
      this.updateStatusBar();
      return;
    }

    // 5. Normal state update (including opening another note inside an active Live Reading tab).
    const forwardedState: MarkdownViewState = { ...nextState };
    delete forwardedState.liveReading;
    await origSetState.call(view, forwardedState, result);

    if (this.isLeafActive(leaf) || (this.settings.scope === "global" && this.globalReadingActive)) {
      const rec = this.getOrCreateRecord(leaf);
      rec.active = true;
      if (nextState.file && prevFile && nextState.file !== prevFile) {
        rec.savedSelection = undefined;
      }
      this.activateLiveReadingOnView(view);
    }

    this.updateStatusBar();
  }

  private restoreExistingLeaves(): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!(leaf.view instanceof MarkdownView)) return;
      const view = leaf.view;
      const state = view.getState() as MarkdownViewState;
      if (state.liveReading === true) {
        const rec = this.getOrCreateRecord(leaf);
        rec.active = true;
        this.activateLiveReadingOnView(view);
      } else if (
        this.settings.takeOverNativeToggle &&
        this.getRawMode(view) === "preview"
      ) {
        // Convert already-open Reading View tabs only if user explicitly toggles,
        // so we don't disrupt an existing session unexpectedly on first install.
      }
    });
  }

  private ensureLeafSync(view: MarkdownView): void {
    const leaf = view.leaf;
    if (this.nativeBypassLeaves.has(leaf)) {
      return;
    }

    if (
      this.settings.scope === "global" &&
      this.globalReadingActive &&
      !this.isLeafActive(leaf) &&
      this.getRawMode(view) === "source"
    ) {
      const rec = this.getOrCreateRecord(leaf);
      rec.active = true;
      this.activateLiveReadingOnView(view);
      return;
    }

    if (!this.isLeafActive(leaf)) {
      return;
    }

    const cm = this.getCmView(view);
    if (cm && !isEditorInLiveReading(cm)) {
      this.activateLiveReadingOnView(view);
    } else {
      this.syncHeaderToggleButton(view, true);
      this.leafRecords.get(leaf)?.domController?.syncInlineTitleLock();
    }
  }

  async toggleLiveReading(view: MarkdownView): Promise<void> {
    const leaf = view.leaf;
    const currentlyActive = this.isLeafActive(leaf);
    const nextActive = !currentlyActive;

    if (this.settings.scope === "global") {
      this.globalReadingActive = nextActive;
      await this.setLeafLiveReading(view, nextActive);
      this.syncGlobalMode(nextActive, leaf);
    } else {
      await this.setLeafLiveReading(view, nextActive);
    }

    this.updateStatusBar();
  }

  async exitToLivePreview(view: MarkdownView): Promise<void> {
    const leaf = view.leaf;
    const rec = this.getOrCreateRecord(leaf);
    rec.previousSourceMode = false;

    if (this.settings.scope === "global") {
      this.globalReadingActive = false;
      this.syncGlobalMode(false, leaf);
    }

    this.deactivateLiveReadingOnView(view, true);

    const rawState = this.origGetState
      ? (this.origGetState.call(view) as MarkdownViewState)
      : (view.getState() as MarkdownViewState);
    if (rawState.mode !== "source" || rawState.source === true) {
      await this.runInternalSetState(view, {
        ...rawState,
        mode: "source",
        source: false,
      });
    }

    this.updateStatusBar();
  }

  async exitToSourceMode(view: MarkdownView): Promise<void> {
    const leaf = view.leaf;
    const rec = this.getOrCreateRecord(leaf);
    rec.previousSourceMode = false;

    if (this.settings.scope === "global") {
      this.globalReadingActive = false;
      this.syncGlobalMode(false, leaf);
    }

    this.deactivateLiveReadingOnView(view, true);

    const rawState = this.origGetState
      ? (this.origGetState.call(view) as MarkdownViewState)
      : (view.getState() as MarkdownViewState);
    await this.runInternalSetState(view, {
      ...rawState,
      mode: "source",
      source: true,
    });

    this.updateStatusBar();
  }

  private syncGlobalMode(enabled: boolean, skipLeaf?: WorkspaceLeaf): void {
    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf === skipLeaf) return;
      if (!(leaf.view instanceof MarkdownView)) return;
      if (this.nativeBypassLeaves.has(leaf)) return;
      void this.setLeafLiveReading(leaf.view, enabled);
    });
  }

  private async setLeafLiveReading(
    view: MarkdownView,
    enabled: boolean
  ): Promise<void> {
    const leaf = view.leaf;
    const rec = this.getOrCreateRecord(leaf);

    if (enabled) {
      const rawState = this.origGetState
        ? (this.origGetState.call(view) as MarkdownViewState)
        : (view.getState() as MarkdownViewState);

      const wasSourceMode =
        rawState.mode === "source" && rawState.source === true;
      rec.previousSourceMode = wasSourceMode;

      const cmBefore = this.getCmView(view);
      if (cmBefore) {
        const main = cmBefore.state.selection.main;
        rec.savedSelection = { anchor: main.anchor, head: main.head };
      }

      rec.active = true;

      // Ensure the view is in Live Preview (`mode: "source", source: false`).
      if (rawState.mode !== "source" || rawState.source === true) {
        await this.runInternalSetState(view, {
          ...rawState,
          mode: "source",
          source: false,
        });
      }

      this.activateLiveReadingOnView(view);
    } else {
      const shouldRestoreSource = rec.previousSourceMode;
      this.deactivateLiveReadingOnView(view, true);

      if (shouldRestoreSource) {
        const rawState = this.origGetState
          ? (this.origGetState.call(view) as MarkdownViewState)
          : (view.getState() as MarkdownViewState);
        await this.runInternalSetState(view, {
          ...rawState,
          mode: "source",
          source: true,
        });
      }
    }
  }

  async openInNativeReadingView(view: MarkdownView): Promise<void> {
    const leaf = view.leaf;
    if (this.isLeafActive(leaf)) {
      this.deactivateLiveReadingOnView(view, false);
    }

    this.nativeBypassLeaves.add(leaf);
    const rawState = this.origGetState
      ? (this.origGetState.call(view) as MarkdownViewState)
      : (view.getState() as MarkdownViewState);

    await this.runInternalSetState(view, {
      ...rawState,
      mode: "preview",
    });

    new Notice("Switched to native reading view for this tab.");
    this.updateStatusBar();
  }

  private async runInternalSetState(
    view: MarkdownView,
    state: MarkdownViewState
  ): Promise<void> {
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
    const rec = this.getOrCreateRecord(leaf);
    const wasAlreadyAttached = rec.domController !== undefined;
    rec.active = true;

    const cm = this.getCmView(view);
    let hasSafePosition = true;
    if (cm) {
      const res = setEditorLiveReading(cm, true);
      hasSafePosition = res.hasSafePosition;
    }

    if (!rec.domController) {
      rec.domController = new LiveReadingDomController(
        this.app,
        view,
        () => this.settings,
        () => {
          void this.exitToLivePreview(view);
        }
      );
    }
    rec.domController.attach();

    this.applyViewClasses(view, true, !hasSafePosition);
    this.syncHeaderToggleButton(view, true);
    if (this.app.workspace.getActiveViewOfType(MarkdownView) === view) {
      rec.domController.focusScroller();
    }
    const ownerDoc = view.containerEl?.ownerDocument;
    if (ownerDoc) {
      this.observeMenusInDocument(ownerDoc);
    }
    if (!wasAlreadyAttached && this.settings.hideEditingTools) {
      this.notifyModeChangeToPlugins();
    }

    // Re-sync after a tick in case Obsidian asynchronously finishes mounting CM6/header buttons.
    window.setTimeout(() => {
      if (!this.isLeafActive(leaf)) return;
      const lateCm = this.getCmView(view);
      if (lateCm && !isEditorInLiveReading(lateCm)) {
        const res = setEditorLiveReading(lateCm, true);
        this.applyViewClasses(view, true, !res.hasSafePosition);
      }
      rec.domController?.refresh();
      this.syncHeaderToggleButton(view, true);
      this.updateStatusBar();
    }, 50);
  }

  private deactivateLiveReadingOnView(
    view: MarkdownView,
    restoreSelection: boolean,
    notify = true
  ): void {
    const leaf = view.leaf;
    const rec = this.leafRecords.get(leaf);
    const wasActive = rec?.active === true;

    if (rec) {
      rec.active = false;
      rec.domController?.detach();
      rec.domController = undefined;
    }

    const cm = this.getCmView(view);
    if (cm && isEditorInLiveReading(cm)) {
      setEditorLiveReading(
        cm,
        false,
        restoreSelection ? rec?.savedSelection : undefined
      );
    }

    if (rec) {
      rec.savedSelection = undefined;
      rec.previousSourceMode = false;
    }

    this.applyViewClasses(view, false, false);
    this.syncHeaderToggleButton(view, false);
    if (notify && wasActive && this.settings.hideEditingTools) {
      this.notifyModeChangeToPlugins();
    }
  }

  private applyViewClasses(
    view: MarkdownView,
    active: boolean,
    noSafeLine = false
  ): void {
    const el = view.containerEl;
    if (!el) return;

    el.toggleClass("is-live-reading", active);
    el.toggleClass(
      "live-reading-hide-controls",
      active && this.settings.hideEditControls
    );
    el.toggleClass(
      "live-reading-hide-line-numbers",
      active && !this.settings.showLineNumbers
    );
    el.toggleClass(
      "live-reading-hide-editing-tools",
      active && this.settings.hideEditingTools
    );
    el.toggleClass(
      "live-reading-single-click-links",
      active && this.settings.singleClickLinks
    );
    el.toggleClass(
      "live-reading-allow-checkbox",
      active && this.settings.allowCheckboxToggle
    );
    el.toggleClass("live-reading-no-safe-line", active && noSafeLine);
  }

  /**
   * Finds Obsidian's top-right Reading/Editing view-action button in a locale-independent way
   * (by Lucide SVG icon class) and updates its icon/tooltip + click behavior while in Live Reading.
   */
  private findHeaderToggleButton(view: MarkdownView): HTMLElement | null {
    const cached = view.containerEl.querySelector<HTMLElement>(
      '.view-actions .view-action[data-live-reading-toggle="true"]'
    );
    if (cached) return cached;

    const actions = Array.from(
      view.containerEl.querySelectorAll<HTMLElement>(".view-actions .view-action")
    );
    for (const btn of actions) {
      if (btn.querySelector(TOGGLE_BTN_ICON_SELECTOR)) {
        btn.dataset.liveReadingToggle = "true";
        return btn;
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
        const svgEl = btn.firstElementChild;
        rec.originalHeaderIconNode = svgEl ? svgEl.cloneNode(true) : undefined;
        rec.originalHeaderLabel = btn.getAttribute("aria-label") ?? "";
      }

      // Skip rebuilding SVG DOM when the button is already synced to Live Reading.
      if (
        !btn.classList.contains("is-live-reading-action") ||
        btn.querySelector(".lucide-pencil") === null
      ) {
        setIcon(btn, "pencil");
        btn.setAttribute(
          "aria-label",
          "Current view: reading\nClick to edit (Alt+Click for native reading view)"
        );
        btn.addClass("is-live-reading-action");
      }

      if (!rec.headerBtnCleanup) {
        const handler = (evt: MouseEvent) => {
          if (!this.isLeafActive(leaf)) return;
          evt.preventDefault();
          evt.stopPropagation();
          evt.stopImmediatePropagation();

          if (evt.altKey) {
            void this.openInNativeReadingView(view);
          } else {
            void this.toggleLiveReading(view);
          }
        };
        btn.addEventListener("click", handler, true);
        rec.headerBtnCleanup = () =>
          btn.removeEventListener("click", handler, true);
      }
    } else {
      if (rec.headerBtnCleanup) {
        rec.headerBtnCleanup();
        rec.headerBtnCleanup = undefined;
      }
      btn.removeClass("is-live-reading-action");

      if (rec.originalHeaderIconNode) {
        btn.empty();
        btn.appendChild(rec.originalHeaderIconNode.cloneNode(true));
        rec.originalHeaderIconNode = undefined;
      } else if (rec.headerBtnEl) {
        setIcon(btn, "book-open");
      }
      if (rec.originalHeaderLabel !== undefined) {
        if (rec.originalHeaderLabel) {
          btn.setAttribute("aria-label", rec.originalHeaderLabel);
        } else {
          btn.removeAttribute("aria-label");
        }
        rec.originalHeaderLabel = undefined;
      }
      rec.headerBtnEl = undefined;
    }
  }
}
