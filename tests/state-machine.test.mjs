import { describe, it, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  EditorState,
  loadSourceModule,
  registerMock,
} from "./test-helper.mjs";

// Minimal DOM & Obsidian stubs to test LiveReadingPlugin's view-state machine & interception.
function makeEl() {
  const classes = new Set();
  const attrs = new Map();
  return {
    style: {},
    dataset: {},
    innerHTML: "",
    classList: {
      contains: (c) => classes.has(c),
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
    },
    toggleClass(c, force) {
      if (force) classes.add(c);
      else classes.delete(c);
    },
    addClass(...cs) {
      for (const c of cs) classes.add(c);
    },
    removeClass(...cs) {
      for (const c of cs) classes.delete(c);
    },
    appendChild() {},
    cloneNode() {
      return makeEl();
    },
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    empty() {},
    createSpan() {
      return makeEl();
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
    contains() {
      return false;
    },
  };
}

class MockMarkdownView {
  constructor(leaf, initialState, extensions = []) {
    this.leaf = leaf;
    this._state = { ...initialState };
    this.file = initialState.file ? { path: initialState.file } : null;
    this.containerEl = makeEl();
    this.contentEl = makeEl();

    let cmState = EditorState.create({
      doc: "# Heading\n\nBody paragraph\n",
      selection: { anchor: 2 },
      extensions,
    });
    const scrollDOM = { ...makeEl(), scrollTop: 0, scrollLeft: 0, focus() {} };
    const cmView = {
      get state() {
        return cmState;
      },
      dom: makeEl(),
      scrollDOM,
      contentDOM: {
        ...makeEl(),
        blur() {},
        contains() {
          return false;
        },
      },
      viewport: { from: 0, to: cmState.doc.length },
      lineBlockAtHeight() {
        return { from: 0 };
      },
      dispatch(spec) {
        const tr = cmState.update(spec);
        cmState = tr.state;
        return tr;
      },
    };
    this.editor = { cm: cmView };
  }

  getMode() {
    return this._state.mode ?? "source";
  }

  getState() {
    return { ...this._state };
  }

  async setState(state) {
    this._state = { ...this._state, ...state };
    if (state?.file) {
      this.file = { path: state.file };
    }
  }
}

class MockPlugin {
  constructor(app) {
    this.app = app;
    this._extensions = [];
    this._data = {};
    this._commands = [];
  }
  registerEditorExtension(ext) {
    this._extensions.push(ext);
  }
  addSettingTab() {}
  addStatusBarItem() {
    return makeEl();
  }
  registerDomEvent() {}
  registerEvent() {}
  addCommand(cmd) {
    this._commands.push(cmd);
  }
  async loadData() {
    return this._data;
  }
  async saveData(d) {
    this._data = d;
  }
}

class MockPluginSettingTab {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
  }
}

describe("LiveReadingPlugin State Machine & Interception", () => {
  let LiveReadingPlugin;
  let plugin;
  let leaves;
  let activeLeaf;
  let workspaceEvents;
  let triggeredEvents;

  const isLiveReadingActive = (view) =>
    view.editor.cm.state.readOnly === true &&
    view.containerEl.classList.contains("is-live-reading");

  before(async () => {
    globalThis.window = {
      setTimeout: () => 0,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      getSelection: () => null,
    };
    globalThis.requestAnimationFrame = () => 0;
    globalThis.document = {
      activeElement: null,
      querySelector: () => null,
      querySelectorAll: () => [],
      body: makeEl(),
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };
    globalThis.activeDocument = globalThis.document;

    registerMock("obsidian", {
      MarkdownView: MockMarkdownView,
      Plugin: MockPlugin,
      PluginSettingTab: MockPluginSettingTab,
      Setting: class {},
      Notice: class {},
      Keymap: { isModEvent: () => false },
      Menu: class {},
      setIcon() {},
    });

    const mod = await loadSourceModule("src/main.ts");
    LiveReadingPlugin = mod.default;
  });

  afterEach(() => {
    plugin?.onunload();
  });

  beforeEach(async () => {
    leaves = [];
    activeLeaf = null;
    workspaceEvents = new Map();
    triggeredEvents = [];

    const app = {
      commands: {
        commands: {
          "markdown:toggle-preview": {
            id: "markdown:toggle-preview",
            name: "Toggle reading view",
            checkCallback(checking) {
              if (!activeLeaf?.view) return false;
              if (!checking) {
                const v = activeLeaf.view;
                const cur = v.getState();
                void v.setState(
                  { ...cur, mode: cur.mode === "preview" ? "source" : "preview" },
                  { history: false }
                );
              }
              return true;
            },
          },
        },
      },
      workspace: {
        on: (name, cb) => {
          if (!workspaceEvents.has(name)) workspaceEvents.set(name, []);
          workspaceEvents.get(name).push(cb);
          return {};
        },
        trigger: (name, ...args) => {
          triggeredEvents.push(name);
          for (const cb of workspaceEvents.get(name) ?? []) {
            cb(...args);
          }
        },
        onLayoutReady: (cb) => cb(),
        getActiveViewOfType: () => activeLeaf?.view ?? null,
        iterateAllLeaves: (cb) => {
          for (const l of leaves) cb(l);
        },
      },
    };

    plugin = new LiveReadingPlugin(app);
    await plugin.onload();
  });

  function createTab(initialState) {
    const leaf = { view: null };
    leaf.view = new MockMarkdownView(leaf, initialState, plugin._extensions);
    leaves.push(leaf);
    activeLeaf = leaf;
    return leaf;
  }

  it("intercepts mode='preview' into Live Preview + Live Reading and toggles back cleanly", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    const view = leaf.view;

    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(view.getState().mode, "source", "Underlying mode stays CM6 Live Preview");
    assert.equal(view.getMode(), "source", "getMode() stays source so top toolbars are not unmounted");
    assert.equal(view.getState().source, false);
    assert.equal(view.getState().liveReading, true);
    assert.equal(isLiveReadingActive(view), true);

    await plugin.toggleLiveReading(view);
    assert.equal(view.getMode(), "source");
    assert.equal(view.getState().liveReading, undefined);
    assert.equal(isLiveReadingActive(view), false);
  });

  it("remembers Source Mode when entering via Ctrl+E and returns to Source Mode on exit", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: true });
    const view = leaf.view;

    await plugin.toggleLiveReading(view);
    assert.equal(view.getState().source, false, "Temporarily switches to Live Preview for reading");
    assert.equal(view.getState().liveReading, true);
    assert.equal(isLiveReadingActive(view), true);

    await plugin.toggleLiveReading(view);
    assert.equal(view.getState().source, true, "Returns back to Source Mode");
    assert.equal(view.getState().liveReading, undefined);
    assert.equal(isLiveReadingActive(view), false);
  });

  it("REGRESSION: allows switching directly from Live Reading to Source Mode even when getState() includes liveReading:true", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    const view = leaf.view;

    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(isLiveReadingActive(view), true);

    // Exact flow Obsidian performs when clicking "源码模式" in the status bar menu:
    const copied = view.getState();
    assert.equal(copied.liveReading, true);
    await view.setState({ ...copied, mode: "source", source: true }, { history: false });

    assert.equal(view.getState().source, true, "Must enter Source Mode");
    assert.equal(view.getState().liveReading, undefined, "Must exit Live Reading");
    assert.equal(isLiveReadingActive(view), false);
  });

  it("keeps Live Reading active when navigating to another file in the same tab", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    const view = leaf.view;

    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(isLiveReadingActive(view), true);

    await view.setState({ file: "B.md", mode: "source", source: false }, { history: false });
    assert.equal(view.file.path, "B.md");
    assert.equal(isLiveReadingActive(view), true);
    assert.equal(view.getState().liveReading, true);
  });

  it("supports Native Reading View escape hatch and resets bypass on exit", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    const view = leaf.view;

    await plugin.toggleLiveReading(view);
    assert.equal(isLiveReadingActive(view), true);

    await plugin.openInNativeReadingView(view);
    assert.equal(view.getMode(), "preview", "Must switch to Obsidian native Reading View");
    assert.equal(isLiveReadingActive(view), false);

    // Exiting native Reading View back to editing
    await view.setState({ file: "A.md", mode: "source", source: false }, { history: false });
    // Next Reading toggle should take over again
    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(view.getState().mode, "source");
    assert.equal(view.getMode(), "source");
    assert.equal(isLiveReadingActive(view), true);
  });

  it("restores saved Live Reading state across restarts", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    const view = leaf.view;

    await view.setState(
      { file: "A.md", mode: "source", source: false, liveReading: true },
      { history: false }
    );
    assert.equal(isLiveReadingActive(view), true);
    assert.equal(view.getState().liveReading, true);
  });

  it("respects scope='tab' vs scope='global'", async () => {
    const leaf1 = createTab({ file: "1.md", mode: "source", source: false });
    const leaf2 = createTab({ file: "2.md", mode: "source", source: false });

    // Default scope is "tab"
    plugin.settings.scope = "tab";
    await plugin.toggleLiveReading(leaf1.view);
    assert.equal(isLiveReadingActive(leaf1.view), true);
    assert.equal(isLiveReadingActive(leaf2.view), false);

    // Turn off leaf1, switch to global scope
    await plugin.toggleLiveReading(leaf1.view);
    plugin.settings.scope = "global";
    await plugin.toggleLiveReading(leaf1.view);
    assert.equal(isLiveReadingActive(leaf1.view), true);
    assert.equal(isLiveReadingActive(leaf2.view), true);
  });

  it("does not intercept when takeOverNativeToggle is disabled", async () => {
    plugin.settings.takeOverNativeToggle = false;
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    await leaf.view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(leaf.view.getMode(), "preview");
    assert.equal(isLiveReadingActive(leaf.view), false);
  });

  it("REGRESSION: full mode-switching cycle (Source -> Reading -> Live Preview -> Reading -> Source) never locks up", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: true });
    const view = leaf.view;

    // 1. From Source mode, click Reading view in status bar menu
    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(isLiveReadingActive(view), true);
    assert.equal(view.getState().source, false);

    // 2. From Reading view, select Live Preview in status bar menu
    await plugin.exitToLivePreview(view);
    assert.equal(isLiveReadingActive(view), false);
    assert.equal(view.getState().source, false);
    assert.equal(view.getState().liveReading, undefined);

    // 3. From Live Preview, click Reading view again
    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(isLiveReadingActive(view), true);

    // 4. From Reading view, select Source mode in status bar menu
    await plugin.exitToSourceMode(view);
    assert.equal(isLiveReadingActive(view), false);
    assert.equal(view.getState().source, true);
    assert.equal(view.getState().liveReading, undefined);

    // 5. From Source mode, click Reading view one more time
    await view.setState({ file: "A.md", mode: "preview" }, { history: false });
    assert.equal(isLiveReadingActive(view), true);
  });

  it("controls line numbers visibility via showLineNumbers setting (default true)", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    const view = leaf.view;

    assert.equal(plugin.settings.showLineNumbers, true);
    await plugin.toggleLiveReading(view);
    assert.equal(
      view.containerEl.classList.contains("live-reading-hide-line-numbers"),
      false,
      "Line numbers stay visible by default"
    );

    plugin.settings.showLineNumbers = false;
    plugin.refreshAllViews();
    assert.equal(
      view.containerEl.classList.contains("live-reading-hide-line-numbers"),
      true,
      "Turning off showLineNumbers hides line numbers in Live Reading"
    );

    plugin.settings.showLineNumbers = true;
    plugin.refreshAllViews();
    assert.equal(
      view.containerEl.classList.contains("live-reading-hide-line-numbers"),
      false
    );

    // Exiting Live Reading always removes hide-line-numbers class
    plugin.settings.showLineNumbers = false;
    plugin.refreshAllViews();
    await plugin.toggleLiveReading(view);
    assert.equal(
      view.containerEl.classList.contains("live-reading-hide-line-numbers"),
      false
    );
  });

  it("visually hides Markdown editing tools without unmounting toolbars or causing layout shift (default true)", async () => {
    const leafA = createTab({ file: "A.md", mode: "source", source: false });
    const leafB = createTab({ file: "B.md", mode: "source", source: false });
    activeLeaf = leafA;

    assert.equal(plugin.settings.hideEditingTools, true);
    await plugin.toggleLiveReading(leafA.view);

    // Must NOT spoof getMode()='preview' or trigger layout-change (otherwise top toolbars unmount and shift note up)
    assert.equal(leafA.view.getMode(), "source");
    assert.equal(leafB.view.getMode(), "source");
    assert.equal(triggeredEvents.includes("layout-change"), false);
    assert.equal(
      leafA.view.containerEl.classList.contains("live-reading-hide-editing-tools"),
      true
    );
    assert.equal(
      leafB.view.containerEl.classList.contains("live-reading-hide-editing-tools"),
      false
    );
    assert.equal(
      globalThis.document.body.classList.contains("live-reading-active-hide-editing-tools"),
      true
    );

    // Switching active leaf to Live Preview tab B immediately clears body hiding class
    activeLeaf = leafB;
    plugin.updateStatusBar();
    assert.equal(
      globalThis.document.body.classList.contains("live-reading-active-hide-editing-tools"),
      false,
      "Switching to an editing tab must immediately restore global body-mounted editing toolbars"
    );

    // Switch back to tab A and turn off hideEditingTools setting
    activeLeaf = leafA;
    plugin.updateStatusBar();
    assert.equal(
      globalThis.document.body.classList.contains("live-reading-active-hide-editing-tools"),
      true
    );
    plugin.settings.hideEditingTools = false;
    plugin.refreshAllViews();
    assert.equal(
      leafA.view.containerEl.classList.contains("live-reading-hide-editing-tools"),
      false
    );
    assert.equal(
      globalThis.document.body.classList.contains("live-reading-active-hide-editing-tools"),
      false
    );
  });

  it("cleans up all active views and prototype patches on unload()", async () => {
    const leaf = createTab({ file: "A.md", mode: "source", source: false });
    await plugin.toggleLiveReading(leaf.view);
    assert.equal(isLiveReadingActive(leaf.view), true);

    plugin.onunload();
    assert.equal(isLiveReadingActive(leaf.view), false);
    assert.equal(leaf.view.getMode(), "source");
    assert.equal(leaf.view.containerEl.classList.contains("is-live-reading"), false);
    assert.equal(
      globalThis.document.body.classList.contains("live-reading-active-hide-editing-tools"),
      false
    );
  });

  it("PROPERTY 6: randomized 100-step mode-switching & tab-lifecycle walk never locks up, never unmounts toolbars, and prunes closed tabs", async () => {
    const leafA = createTab({ file: "A.md", mode: "source", source: false });
    const leafB = createTab({ file: "B.md", mode: "source", source: true });
    activeLeaf = leafA;

    let seed = 0x1060cafe;
    const rng = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const tabs = [leafA, leafB];
    for (let step = 0; step < 100; step++) {
      const leaf = tabs[Math.floor(rng() * tabs.length)];
      activeLeaf = leaf;
      const op = Math.floor(rng() * 7);

      if (op === 0) {
        await plugin.toggleLiveReading(leaf.view);
      } else if (op === 1) {
        await leaf.view.setState({ ...leaf.view.getState(), mode: "preview" }, { history: false });
      } else if (op === 2) {
        await leaf.view.setState({ ...leaf.view.getState(), mode: "source", source: true }, { history: false });
        assert.equal(isLiveReadingActive(leaf.view), false, "Explicit Source mode must always exit Live Reading");
      } else if (op === 3) {
        await plugin.exitToLivePreview(leaf.view);
        assert.equal(isLiveReadingActive(leaf.view), false, "exitToLivePreview must never lock up");
      } else if (op === 4) {
        await plugin.exitToSourceMode(leaf.view);
        assert.equal(isLiveReadingActive(leaf.view), false, "exitToSourceMode must never lock up");
      } else if (op === 5) {
        await plugin.openInNativeReadingView(leaf.view);
        assert.equal(leaf.view.getMode(), "preview");
        assert.equal(isLiveReadingActive(leaf.view), false);
      } else {
        await leaf.view.setState({ ...leaf.view.getState(), file: `Note_${step}.md` }, { history: false });
      }

      // Global invariant: Live Reading NEVER spoofs getMode()='preview' (would unmount top toolbars & cause shift)
      if (isLiveReadingActive(leaf.view)) {
        assert.equal(leaf.view.getMode(), "source");
      }
    }

    // CE #6 regression: closing a Live Reading tab without toggling off must be pruned on layout-change
    await plugin.exitToLivePreview(leafA.view);
    await plugin.exitToLivePreview(leafB.view);
    await plugin.toggleLiveReading(leafA.view);
    assert.equal(isLiveReadingActive(leafA.view), true);
    leafA.view.containerEl.isConnected = false;
    activeLeaf = leafB;
    for (const cb of workspaceEvents.get("layout-change") ?? []) cb();
    assert.equal(
      globalThis.document.body.classList.contains("live-reading-active-hide-editing-tools"),
      false
    );
  });
});
