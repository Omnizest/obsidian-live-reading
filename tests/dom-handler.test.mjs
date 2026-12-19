import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { EditorState, loadSourceModule, registerMock } from "./test-helper.mjs";

class FakeNode {
  constructor(tag, classes = [], ownerDoc = null) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.ownerDocument = ownerDoc;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.cssProps = {};
    this.textContent = "";
    this.isContentEditable = false;
    this._classes = new Set(classes);
    this._listeners = new Map();
    this.classList = {
      contains: (c) => this._classes.has(c),
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
      toggle: (c, force) => {
        if (force) this._classes.add(c);
        else this._classes.delete(c);
      },
    };
  }
  get className() {
    return Array.from(this._classes).join(" ");
  }
  set className(val) {
    this._classes.clear();
    for (const c of String(val ?? "").split(/\s+/).filter(Boolean)) {
      this._classes.add(c);
    }
  }
  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur.tagName === "ROOT" || cur.tagName === "BODY";
  }
  get lastElementChild() {
    return this.children.length > 0 ? this.children[this.children.length - 1] : null;
  }
  get previousElementSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx > 0 ? this.parentNode.children[idx - 1] : null;
  }
  appendChild(child) {
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx !== -1) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === "contenteditable") {
      this.isContentEditable = String(v) === "true";
    }
  }
  getAttribute(k) {
    if (this.attrs.has(k)) return this.attrs.get(k);
    if (k.startsWith("data-")) {
      const camel = k
        .slice(5)
        .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (camel in this.dataset) return String(this.dataset[camel]);
    }
    return null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
  }
  setCssProps(props) {
    Object.assign(this.cssProps, props);
  }
  addClass(...cs) {
    cs.forEach((c) => this._classes.add(c));
  }
  blur() {
    this.blurred = true;
  }
  focus() {
    this.focused = true;
  }
  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  matchesSingle(selector) {
    const trimmed = selector.trim();
    if (trimmed.includes(">")) {
      const parts = trimmed.split(">").map((p) => p.trim());
      if (parts.length === 2) {
        return (
          this.matchesSingle(parts[1]) &&
          this.parentNode !== null &&
          this.parentNode.matchesSingle(parts[0])
        );
      }
    }
    if (trimmed.includes(" ")) {
      const parts = trimmed.split(/\s+/);
      if (!this.matchesSingle(parts[parts.length - 1])) return false;
      let cur = this.parentNode;
      let idx = parts.length - 2;
      while (cur && idx >= 0) {
        if (cur.matchesSingle(parts[idx])) idx--;
        cur = cur.parentNode;
      }
      return idx < 0;
    }

    let rest = trimmed;
    const attrMatches = [...rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    rest = rest.replace(/\[[^\]]+\]/g, "");
    for (const m of attrMatches) {
      const val = this.getAttribute(m[1]);
      if (m[2] !== undefined) {
        if (val !== m[2]) return false;
      } else if (val === null) {
        return false;
      }
    }

    const parts = rest.split(".");
    const tagPart = parts[0];
    if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
    for (let i = 1; i < parts.length; i++) {
      if (parts[i] && !this._classes.has(parts[i])) return false;
    }
    return true;
  }
  matches(selectorList) {
    return selectorList.split(",").some((s) => this.matchesSingle(s));
  }
  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (typeof cur.matches === "function" && cur.matches(selectorList)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selectorList) {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.matches(selectorList)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selectorList) {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }
  addEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    if (!this._listeners.has(key)) this._listeners.set(key, []);
    this._listeners.get(key).push(fn);
  }
  removeEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`;
    const arr = this._listeners.get(key);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx !== -1) arr.splice(idx, 1);
  }
  dispatch(type, init = {}) {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const evt = {
      type,
      target: this,
      button: 0,
      buttons: 0,
      clientX: 0,
      clientY: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      key: "",
      ...init,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        immediateStopped = true;
        propagationStopped = true;
      },
    };
    // Build ancestor chain from top-most node down to target
    const chain = [];
    let cur = this;
    while (cur) {
      chain.unshift(cur);
      cur = cur.parentNode;
    }
    for (const node of chain) {
      for (const fn of [...(node._listeners.get(`${type}:true`) ?? [])]) {
        fn(evt);
        if (immediateStopped) break;
      }
      if (propagationStopped) break;
    }
    if (!propagationStopped) {
      for (let i = chain.length - 1; i >= 0; i--) {
        const node = chain[i];
        for (const fn of [...(node._listeners.get(`${type}:false`) ?? [])]) {
          fn(evt);
          if (immediateStopped) break;
        }
        if (propagationStopped) break;
      }
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  }
}

class FakeElement extends FakeNode {}
class FakeHTMLElement extends FakeElement {}
class FakeHTMLInputElement extends FakeHTMLElement {
  constructor(classes = [], ownerDoc = null) {
    super("input", classes, ownerDoc);
    this.type = "checkbox";
    this.checked = false;
  }
}

function createFakeSelection() {
  return {
    isCollapsed: true,
    rangeCount: 0,
    anchorNode: null,
    anchorOffset: 0,
    focusNode: null,
    focusOffset: 0,
    _text: "",
    _range: null,
    toString() {
      return this._text;
    },
    getRangeAt() {
      return this._range;
    },
    removeAllRanges() {
      this.isCollapsed = true;
      this.rangeCount = 0;
      this.anchorNode = null;
      this.focusNode = null;
      this._text = "";
      this._range = null;
    },
    addRange(range) {
      this._range = range;
      this.rangeCount = 1;
      this.isCollapsed = false;
      this.anchorNode = range.node;
      this.focusNode = range.node;
      this._text = "Selected note content";
    },
    setBaseAndExtent(an, ao, fn, fo) {
      this.anchorNode = an;
      this.anchorOffset = ao;
      this.focusNode = fn;
      this.focusOffset = fo;
      this.isCollapsed = an === fn && ao === fo;
      this.rangeCount = this.isCollapsed ? 0 : 1;
    },
  };
}

describe("LiveReadingDomController — Full Reading View Parity", () => {
  let LiveReadingDomController;
  let cmExt;
  let lastMenuItems;
  let createdMenus;

  before(async () => {
    globalThis.Node = FakeNode;
    globalThis.Element = FakeElement;
    globalThis.HTMLElement = FakeHTMLElement;
    globalThis.HTMLInputElement = FakeHTMLInputElement;
    globalThis.KeyboardEvent = class {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key;
      }
    };
    createdMenus = [];

    class MockMenu {
      constructor() {
        this.items = [];
        this.hidden = false;
        this._onHideCbs = [];
        lastMenuItems = this.items;
        createdMenus.push(this);
      }
      addItem(cb) {
        const entry = { title: "", icon: "", onClickFn: null };
        const builder = {
          setTitle(t) {
            entry.title = t;
            return builder;
          },
          setIcon(i) {
            entry.icon = i;
            return builder;
          },
          onClick(fn) {
            entry.onClickFn = fn;
            return builder;
          },
        };
        cb(builder);
        this.items.push(entry);
        return this;
      }
      addSeparator() {
        this.items.push({ separator: true });
        return this;
      }
      onHide(cb) {
        this._onHideCbs.push(cb);
        return this;
      }
      hide() {
        this.hidden = true;
        for (const cb of this._onHideCbs) cb();
      }
      showAtMouseEvent() {}
    }

    registerMock("obsidian", {
      App: class {},
      MarkdownView: class {},
      Menu: MockMenu,
      Keymap: {
        isModEvent(evt) {
          if (!evt) return false;
          const mod = evt.ctrlKey || evt.metaKey;
          if (!mod) return false;
          if (evt.altKey && evt.shiftKey) return "window";
          if (evt.altKey) return "split";
          return "tab";
        },
      },
    });

    cmExt = await loadSourceModule("src/cm-extension.ts");
    const domMod = await loadSourceModule("src/dom-handler.ts");
    LiveReadingDomController = domMod.LiveReadingDomController;
  });

  function setupHarness(options = {}) {
    const selection = createFakeSelection();
    const docListeners = new Map();
    const winListeners = new Map();
    const win = {
      getSelection: () => selection,
      addEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        if (!winListeners.has(key)) winListeners.set(key, []);
        winListeners.get(key).push(fn);
      },
      removeEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        const arr = winListeners.get(key);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
      },
      dispatchWinEvent(type, init = {}) {
        const evt = {
          type,
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {},
          ...init,
        };
        for (const fn of [...(winListeners.get(`${type}:true`) ?? [])]) {
          fn(evt);
        }
        for (const fn of [...(winListeners.get(`${type}:false`) ?? [])]) {
          fn(evt);
        }
        return evt;
      },
      requestAnimationFrame: (fn) => {
        fn();
        return 1;
      },
      cancelAnimationFrame() {},
      open: (url) => openedExternal.push(url),
    };
    const openedExternal = [];
    const openedInternal = [];
    const linkContextMenus = [];
    const globalSearches = [];
    const activatedLeaves = [];
    let activeView = null;

    const doc = {
      defaultView: win,
      body: null,
      createElement(tag) {
        return new FakeHTMLElement(tag, [], doc);
      },
      createRange() {
        return {
          node: null,
          selectNodeContents(n) {
            this.node = n;
          },
          getClientRects() {
            return [{ left: 20, right: 120, top: 30, bottom: 50, width: 100, height: 20 }];
          },
        };
      },
      addEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        if (!docListeners.has(key)) docListeners.set(key, []);
        docListeners.get(key).push(fn);
      },
      removeEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        const arr = docListeners.get(key);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
      },
      dispatchSelectionChange() {
        let immediateStopped = false;
        const evt = {
          type: "selectionchange",
          stopImmediatePropagation() {
            immediateStopped = true;
          },
        };
        for (const fn of [...(docListeners.get("selectionchange:true") ?? [])]) {
          fn(evt);
          if (immediateStopped) break;
        }
        if (!immediateStopped) {
          for (const fn of [...(docListeners.get("selectionchange:false") ?? [])]) {
            fn(evt);
            if (immediateStopped) break;
          }
        }
        return { immediateStopped };
      },
      dispatchDocEvent(type, init = {}) {
        let defaultPrevented = false;
        let propagationStopped = false;
        const evt = {
          type,
          preventDefault() {
            defaultPrevented = true;
          },
          stopPropagation() {
            propagationStopped = true;
          },
          ...init,
        };
        for (const fn of [...(docListeners.get(`${type}:true`) ?? [])]) {
          fn(evt);
        }
        if (!propagationStopped) {
          for (const fn of [...(docListeners.get(`${type}:false`) ?? [])]) {
            fn(evt);
          }
        }
        return { defaultPrevented, propagationStopped };
      },
    };
    doc.body = new FakeHTMLElement("body", [], doc);
    globalThis.window = win;
    globalThis.activeDocument = doc;

    const root = new FakeHTMLElement("root", [], doc);
    const containerEl = new FakeHTMLElement("div", ["workspace-leaf-content"], doc);
    const contentEl = new FakeHTMLElement("div", ["view-content"], doc);
    const cmDom = new FakeHTMLElement("div", ["cm-editor"], doc);
    const scroller = new FakeHTMLElement("div", ["cm-scroller"], doc);
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    scroller.clientHeight = 500;
    scroller.getBoundingClientRect = () => ({ left: 0, top: 0 });
    scroller.scrollBy = (opts) => {
      scroller.scrollTop += opts.top ?? 0;
    };
    const cmContent = new FakeHTMLElement("div", ["cm-content"], doc);
    const line = new FakeHTMLElement("div", ["cm-line"], doc);
    const textSpan = new FakeHTMLElement("span", [], doc);
    textSpan.textContent = "Hello world";
    line.appendChild(textSpan);
    cmContent.appendChild(line);
    scroller.appendChild(cmContent);
    cmDom.appendChild(scroller);
    contentEl.appendChild(cmDom);
    containerEl.appendChild(contentEl);
    root.appendChild(containerEl);

    let cmState = EditorState.create({
      doc: "# Title\n\nHello world with [[TargetNote]]\n",
      extensions: cmExt.createLiveReadingExtension(),
    });
    let cmFocusCalls = 0;
    const cmView = {
      get state() {
        return cmState;
      },
      dom: cmDom,
      scrollDOM: scroller,
      contentDOM: cmContent,
      viewport: { from: 0, to: cmState.doc.length },
      posAtDOM: (_node, offset) => 9 + (offset ?? 0),
      posAtCoords: () => 28,
      focus() {
        cmFocusCalls++;
      },
      dispatch(spec) {
        const tr = cmState.update(spec);
        cmState = tr.state;
        return tr;
      },
    };
    cmExt.setEditorLiveReading(cmView, true);

    const app = {
      workspace: {
        getActiveViewOfType: () => activeView,
        setActiveLeaf(leaf, opts) {
          activatedLeaves.push({ leaf, opts });
          activeView = view;
        },
        openLinkText(target, sourcePath, newLeaf) {
          openedInternal.push({ target, sourcePath, newLeaf });
          return Promise.resolve();
        },
        handleLinkContextMenu(menu, linktext, sourcePath) {
          linkContextMenus.push({ linktext, sourcePath });
          menu.addItem((item) => item.setTitle(`Link: ${linktext}`));
          return true;
        },
      },
      metadataCache: {
        getFileCache: () => null,
      },
      internalPlugins: {
        getPluginById: () => ({
          instance: {
            openGlobalSearch: (q) => globalSearches.push(q),
          },
        }),
      },
    };

    const view = {
      leaf: {},
      file: { path: "Note.md" },
      containerEl,
      contentEl,
      editor: { cm: cmView },
    };

    const settings = {
      takeOverNativeToggle: true,
      scope: "tab",
      allowCheckboxToggle: true,
      singleClickLinks: true,
      hideEditControls: true,
      showLineNumbers: true,
      hideEditingTools: true,
      lockInlineTitle: true,
      showStatusBadge: true,
      ...options,
    };

    let editRequested = 0;
    let lastEditSelection = undefined;
    const controller = new LiveReadingDomController(
      app,
      view,
      () => settings,
      (sel) => {
        editRequested++;
        lastEditSelection = sel;
      }
    );
    controller.attach();

    return {
      doc,
      win,
      selection,
      containerEl,
      contentEl,
      scroller,
      cmContent,
      line,
      textSpan,
      cmView,
      controller,
      settings,
      openedInternal,
      openedExternal,
      linkContextMenus,
      globalSearches,
      activatedLeaves,
      getEditRequested: () => editRequested,
      getLastEditSelection: () => lastEditSelection,
      getCmFocusCalls: () => cmFocusCalls,
    };
  }

  it("REGRESSION: attaches zero global selectionchange/pointermove listeners for zero drag-selection overhead", () => {
    const h = setupHarness();

    // No document-level selectionchange listener should be registered (CM6 stays idle natively
    // because editable facet remains true while contenteditable="false" keeps .cm-content unfocused).
    let cmObserverRan = 0;
    h.doc.addEventListener("selectionchange", () => cmObserverRan++, false);
    h.selection.setBaseAndExtent(h.textSpan, 0, h.textSpan, 5);
    h.selection._text = "Hello";
    const res = h.doc.dispatchSelectionChange();
    assert.equal(res.immediateStopped, false);
    assert.equal(cmObserverRan, 1);

    // No underline overlay should exist
    assert.equal(h.scroller.querySelector(".live-reading-underline-layer"), null);

    h.controller.detach();
  });

  it("REGRESSION: intercepts copy without preventDefault so CM6 cannot overwrite clipboard", () => {
    const h = setupHarness();

    let cmCopyHandlerRan = 0;
    h.cmContent.addEventListener("copy", () => cmCopyHandlerRan++, false);

    h.selection.setBaseAndExtent(h.textSpan, 0, h.textSpan, 5);
    const res = h.textSpan.dispatch("copy");

    assert.equal(res.propagationStopped, true, "Must stop propagation before CM6 handlers.copy");
    assert.equal(res.defaultPrevented, false, "Must NOT preventDefault so browser natively copies DOM selection");
    assert.equal(cmCopyHandlerRan, 0);

    h.controller.detach();
  });

  it("REGRESSION: supports Ctrl/Cmd+A select-all note content and Escape clear-selection", () => {
    const h = setupHarness();
    assert.equal(h.scroller.getAttribute("tabindex"), "-1");

    const selectAllRes = h.scroller.dispatch("keydown", { ctrlKey: true, key: "a" });
    assert.equal(selectAllRes.defaultPrevented, true);
    assert.equal(h.selection.isCollapsed, false);
    assert.equal(h.selection.anchorNode, h.cmContent);

    // Spacebar scrolls down cleanly while scroller is focused
    const spaceRes = h.scroller.dispatch("keydown", { key: " " });
    assert.equal(spaceRes.defaultPrevented, true);
    assert.ok(h.scroller.scrollTop > 0);

    // Escape clears selection & underline
    const escRes = h.scroller.dispatch("keydown", { key: "Escape" });
    assert.equal(escRes.defaultPrevented, true);
    assert.equal(h.selection.isCollapsed, true);

    h.controller.detach();
    assert.equal(h.scroller.getAttribute("tabindex"), null, "Must restore scroller tabindex on detach");
  });

  it("REGRESSION: supports all Obsidian link open modifiers (tab, split, window, middle-click) and ignores drags", () => {
    const h = setupHarness();
    const linkEl = new FakeHTMLElement("a", ["internal-link"], h.doc);
    linkEl.setAttribute("data-href", "TargetNote");
    h.line.appendChild(linkEl);

    // 1. Plain left-click -> false (current tab)
    linkEl.dispatch("mousedown", { clientX: 10, clientY: 10 });
    linkEl.dispatch("click", { clientX: 10, clientY: 10 });
    assert.deepEqual(h.openedInternal[0], {
      target: "TargetNote",
      sourcePath: "Note.md",
      newLeaf: false,
    });

    // 2. Ctrl+Click -> "tab"
    linkEl.dispatch("mousedown", { clientX: 10, clientY: 10 });
    linkEl.dispatch("click", { clientX: 10, clientY: 10, ctrlKey: true });
    assert.equal(h.openedInternal[1].newLeaf, "tab");

    // 3. Ctrl+Alt+Click -> "split"
    linkEl.dispatch("mousedown", { clientX: 10, clientY: 10 });
    linkEl.dispatch("click", { clientX: 10, clientY: 10, ctrlKey: true, altKey: true });
    assert.equal(h.openedInternal[2].newLeaf, "split");

    // 4. Ctrl+Alt+Shift+Click -> "window"
    linkEl.dispatch("mousedown", { clientX: 10, clientY: 10 });
    linkEl.dispatch("click", {
      clientX: 10,
      clientY: 10,
      ctrlKey: true,
      altKey: true,
      shiftKey: true,
    });
    assert.equal(h.openedInternal[3].newLeaf, "window");

    // 5. Middle-click -> "tab"
    linkEl.dispatch("auxclick", { button: 1 });
    assert.equal(h.openedInternal[4].newLeaf, "tab");

    // 6. Dragging >5px across link must NOT open link
    linkEl.dispatch("mousedown", { clientX: 10, clientY: 10 });
    linkEl.dispatch("click", { clientX: 40, clientY: 10 });
    assert.equal(h.openedInternal.length, 5, "Dragging across a link must not trigger navigation");

    h.controller.detach();
  });

  it("REGRESSION: keeps Properties (including + Add property) fully native like Reading View and locks/restores table cells", () => {
    const h = setupHarness();

    // Properties panel value & "+ Add property" button stay 100% interactive (zero layout shift & native parity)
    const meta = new FakeHTMLElement("div", ["metadata-container"], h.doc);
    const propVal = new FakeHTMLElement("div", ["metadata-property-value"], h.doc);
    const addBtn = new FakeHTMLElement("button", ["metadata-add-button"], h.doc);
    const keyInput = new FakeHTMLElement("input", ["metadata-property-key-input"], h.doc);
    meta.appendChild(propVal);
    meta.appendChild(addBtn);
    meta.appendChild(keyInput);
    h.contentEl.appendChild(meta);

    const mdRes = propVal.dispatch("mousedown", { clientX: 5, clientY: 5 });
    assert.equal(mdRes.defaultPrevented, false);
    assert.equal(mdRes.propagationStopped, false);

    const addBtnDown = addBtn.dispatch("mousedown", { clientX: 5, clientY: 5 });
    const addBtnClick = addBtn.dispatch("click", { clientX: 5, clientY: 5 });
    assert.equal(addBtnDown.defaultPrevented, false, "+ Add property mousedown must not be blocked");
    assert.equal(addBtnDown.propagationStopped, false);
    assert.equal(addBtnClick.defaultPrevented, false, "+ Add property click must not be blocked");
    assert.equal(addBtnClick.propagationStopped, false);

    const beforeInputRes = keyInput.dispatch("beforeinput");
    assert.equal(beforeInputRes.defaultPrevented, false, "Typing a new property inside Properties must be allowed");

    // Table widget nested cell sub-editor
    const tableWidget = new FakeHTMLElement("div", ["cm-table-widget"], h.doc);
    const cellContent = new FakeHTMLElement("div", ["cm-content"], h.doc);
    cellContent.setAttribute("contenteditable", "true");
    tableWidget.appendChild(cellContent);
    h.cmContent.appendChild(tableWidget);

    h.controller.refresh();
    assert.equal(cellContent.getAttribute("contenteditable"), "false");
    assert.equal(cellContent.dataset.liveReadingCellLocked, "true");

    h.controller.detach();
    assert.equal(cellContent.getAttribute("contenteditable"), "true");
    assert.equal(cellContent.dataset.liveReadingCellLocked, undefined);
  });

  it("REGRESSION: prevents drag-selecting a collapsible Callout title from folding it", () => {
    const h = setupHarness();
    const callout = new FakeHTMLElement("div", ["callout", "is-collapsible"], h.doc);
    const title = new FakeHTMLElement("div", ["callout-title"], h.doc);
    callout.appendChild(title);
    h.cmContent.appendChild(callout);

    // Drag across title -> click must be blocked
    title.dispatch("mousedown", { clientX: 10, clientY: 10 });
    const dragClick = title.dispatch("click", { clientX: 60, clientY: 10 });
    assert.equal(dragClick.defaultPrevented, true);
    assert.equal(dragClick.propagationStopped, true);

    // Normal click -> allowed to reach Obsidian's fold handler
    title.dispatch("mousedown", { clientX: 10, clientY: 10 });
    const normalClick = title.dispatch("click", { clientX: 10, clientY: 10 });
    assert.equal(normalClick.defaultPrevented, false);
    assert.equal(normalClick.propagationStopped, false);

    h.controller.detach();
  });

  it("REGRESSION: builds clean Reading View context menu for selected text and internal links", () => {
    const h = setupHarness();

    // 1. Selected text context menu
    h.selection.setBaseAndExtent(h.textSpan, 0, h.textSpan, 5);
    h.selection._text = "Hello";
    const ctxRes = h.textSpan.dispatch("contextmenu", { button: 2 });
    assert.equal(ctxRes.defaultPrevented, true);
    const titles = lastMenuItems.filter((x) => !x.separator).map((x) => x.title);
    assert.deepEqual(titles, ["Copy", "Search in vault", "Select all", "Edit this note"]);

    // Clicking "Search in vault" invokes global search with selected text
    lastMenuItems.find((x) => x.title === "Search in vault").onClickFn();
    assert.deepEqual(h.globalSearches, ["Hello"]);

    // Clicking "Edit this note" captures exact selected CM6 range and focuses editor on exit
    const editItem = lastMenuItems.find((x) => x.title === "Edit this note");
    // Even if browser clears selection when clicking the menu item, captured range is preserved!
    h.selection.removeAllRanges();
    editItem.onClickFn();
    assert.equal(h.getEditRequested(), 1);
    assert.deepEqual(h.getLastEditSelection(), { anchor: 9, head: 14 });

    cmExt.setEditorLiveReading(h.cmView, false, h.getLastEditSelection(), true);
    assert.equal(h.cmView.state.selection.main.anchor, 9);
    assert.equal(h.cmView.state.selection.main.head, 14);
    assert.ok(h.getCmFocusCalls() >= 1, "Exiting via Edit this note must focus CM6 editor");
    cmExt.setEditorLiveReading(h.cmView, true);

    // 2. Internal link context menu delegates to workspace.handleLinkContextMenu
    h.selection.removeAllRanges();
    const linkEl = new FakeHTMLElement("a", ["internal-link"], h.doc);
    linkEl.setAttribute("data-href", "TargetNote");
    h.line.appendChild(linkEl);
    linkEl.dispatch("contextmenu", { button: 2 });
    assert.deepEqual(h.linkContextMenus, [
      { linktext: "TargetNote", sourcePath: "Note.md" },
    ]);

    h.controller.detach();
  });

  it("REGRESSION: never stacks context menus — hides previous menu on next right-click, left-click, or scroll", () => {
    createdMenus.length = 0;
    const h = setupHarness();

    // First right-click opens menu #1
    h.textSpan.dispatch("contextmenu", { button: 2 });
    assert.equal(createdMenus.length, 1);
    const menu1 = createdMenus[0];
    assert.equal(menu1.hidden, false);

    // Second right-click must hide menu #1 before opening menu #2
    h.textSpan.dispatch("contextmenu", { button: 2 });
    assert.equal(createdMenus.length, 2);
    const menu2 = createdMenus[1];
    assert.equal(menu1.hidden, true, "Previous menu must be hidden before opening a new one");
    assert.equal(menu2.hidden, false);

    // Left-click inside editor must immediately hide menu #2
    h.textSpan.dispatch("mousedown", { button: 0, clientX: 5, clientY: 5 });
    assert.equal(menu2.hidden, true, "Left-click inside editor must close open context menu");

    // Scrolling scroller must also hide an open menu
    h.textSpan.dispatch("contextmenu", { button: 2 });
    const menu3 = createdMenus[2];
    assert.equal(menu3.hidden, false);
    h.scroller.dispatch("scroll");
    assert.equal(menu3.hidden, true, "Scrolling must dismiss open context menu");

    h.controller.detach();
  });

  it("REGRESSION: handles margin drag-selection inside .cm-scroller and activates inactive split panes", () => {
    const h = setupHarness();

    // Clicking inside .cm-scroller margin (outside .cm-content) activates leaf & stops CM6 focus without preventDefault
    const mdRes = h.scroller.dispatch("mousedown", { button: 0, clientX: 2, clientY: 50 });
    assert.equal(mdRes.defaultPrevented, false, "Margin mousedown must NOT preventDefault so drag selection can start from margins");
    assert.equal(mdRes.propagationStopped, true);
    assert.equal(h.activatedLeaves.length, 1);
    assert.deepEqual(h.activatedLeaves[0].opts, { focus: false });

    h.controller.detach();
  });

  it("REGRESSION: suppresses mouseup propagation inside prose when hideEditingTools is on, while never blocking pointerup", () => {
    const h = setupHarness({ hideEditingTools: true });

    let unknownSelectionPluginMouseUp = 0;
    let pointerUpReachedWindow = 0;
    h.containerEl.addEventListener("mouseup", () => unknownSelectionPluginMouseUp++, false);
    h.containerEl.addEventListener("pointerup", () => pointerUpReachedWindow++, false);

    // Dragging text inside .cm-content: mouseup stops propagation WITHOUT preventDefault;
    // pointerup must ALWAYS propagate so Obsidian's pointer-drag systems never get stuck.
    h.textSpan.dispatch("pointerdown", { button: 0, clientX: 5, clientY: 5 });
    h.textSpan.dispatch("mousedown", { button: 0, clientX: 5, clientY: 5 });
    const puRes = h.textSpan.dispatch("pointerup", { button: 0, clientX: 50, clientY: 5 });
    const muRes = h.textSpan.dispatch("mouseup", { button: 0, clientX: 50, clientY: 5 });

    assert.equal(puRes.propagationStopped, false, "pointerup must never be blocked");
    assert.equal(pointerUpReachedWindow, 1);
    assert.equal(muRes.propagationStopped, true);
    assert.equal(muRes.defaultPrevented, false);
    assert.equal(unknownSelectionPluginMouseUp, 0);

    // When hideEditingTools is turned off, mouseup propagates normally
    h.settings.hideEditingTools = false;
    const muAllowed = h.textSpan.dispatch("mouseup", { button: 0, clientX: 50, clientY: 5 });
    assert.equal(muAllowed.propagationStopped, false);
    assert.equal(unknownSelectionPluginMouseUp, 1);

    h.controller.detach();
  });

  it("REGRESSION: blocks TableEditor pointerdown (without preventDefault) so text inside tables is freely drag-selectable and never triggers sticky box-selection", () => {
    const h = setupHarness({ hideEditingTools: true });

    const tableWidget = new FakeHTMLElement("div", ["cm-table-widget"], h.doc);
    const cellA = new FakeHTMLElement("td", ["is-selected"], h.doc);
    const cellContent = new FakeHTMLElement("div", ["cm-content"], h.doc);
    cellContent.setAttribute("contenteditable", "true");
    const cellLine = new FakeHTMLElement("div", ["cm-line"], h.doc);
    cellContent.appendChild(cellLine);
    cellA.appendChild(cellContent);
    tableWidget.appendChild(cellA);
    h.cmContent.appendChild(tableWidget);

    // Entering Live Reading locks cell editing AND clears any stale Live Preview cell box-selection.
    h.controller.refresh();
    assert.equal(cellContent.getAttribute("contenteditable"), "false");
    assert.equal(cellA.classList.contains("is-selected"), false);

    // Obsidian's TableEditor listener on .cm-table-widget must NEVER receive pointerdown or mousedown.
    let tableEditorPointerDown = 0;
    let tableEditorMouseDown = 0;
    tableWidget.addEventListener("pointerdown", () => tableEditorPointerDown++, false);
    tableWidget.addEventListener("mousedown", () => tableEditorMouseDown++, false);

    const pdRes = cellLine.dispatch("pointerdown", { button: 0, clientX: 20, clientY: 20 });
    const mdRes = cellLine.dispatch("mousedown", { button: 0, clientX: 20, clientY: 20 });

    assert.equal(pdRes.propagationStopped, true, "Must stop pointerdown before TableEditor hijacks drag into cell box-selection");
    assert.equal(pdRes.defaultPrevented, false, "Must NOT preventDefault so browser starts native text selection inside table cell");
    assert.equal(mdRes.propagationStopped, true);
    assert.equal(mdRes.defaultPrevented, false);
    assert.equal(tableEditorPointerDown, 0);
    assert.equal(tableEditorMouseDown, 0);

    // Releasing mouse inside table cell: pointerup propagates normally, mouseup suppresses unknown selection toolbars.
    const puRes = cellLine.dispatch("pointerup", { button: 0, clientX: 80, clientY: 20 });
    assert.equal(puRes.propagationStopped, false, "pointerup must never be blocked");

    // Copying selected table text stops before CM6 handlers.copy without preventing native copy.
    const copyRes = cellLine.dispatch("copy");
    assert.equal(copyRes.propagationStopped, true);
    assert.equal(copyRes.defaultPrevented, false);

    h.controller.detach();
  });

  it("REGRESSION: supports hybrid table selection (single-cell native text select + multi-column rectangular drag, TSV copy, zero sticky hover, outside click dismissal)", () => {
    const h = setupHarness({ hideEditingTools: true });

    const tableWidget = new FakeHTMLElement("div", ["cm-table-widget"], h.doc);
    const table = new FakeHTMLElement("table", [], h.doc);
    const r0 = new FakeHTMLElement("tr", [], h.doc);
    const r1 = new FakeHTMLElement("tr", [], h.doc);
    const r2 = new FakeHTMLElement("tr", [], h.doc);

    const mkCell = (tag, text) => {
      const cell = new FakeHTMLElement(tag, [], h.doc);
      cell.textContent = text;
      cell.colSpan = 1;
      cell.rowSpan = 1;
      return cell;
    };

    const h1 = mkCell("th", "Col1");
    const h2 = mkCell("th", "Col2");
    const h3 = mkCell("th", "Col3");
    const a1 = mkCell("td", "A1");
    const b1 = mkCell("td", "B1");
    const c1 = mkCell("td", "C1");
    const a2 = mkCell("td", "A2");
    const b2 = mkCell("td", "B2");
    const c2 = mkCell("td", "C2");

    r0.appendChild(h1); r0.appendChild(h2); r0.appendChild(h3);
    r1.appendChild(a1); r1.appendChild(b1); r1.appendChild(c1);
    r2.appendChild(a2); r2.appendChild(b2); r2.appendChild(c2);
    table.appendChild(r0); table.appendChild(r1); table.appendChild(r2);
    tableWidget.appendChild(table);
    h.cmContent.appendChild(tableWidget);

    // 1. Dragging WITHIN a single cell (b1 -> b1) must NOT trigger rectangular cell selection
    b1.dispatch("pointerdown", { button: 0, clientX: 20, clientY: 20 });
    h.win.dispatchWinEvent("pointermove", { target: b1, buttons: 1, clientX: 35, clientY: 20 });
    h.win.dispatchWinEvent("pointerup", { target: b1, buttons: 0 });
    assert.equal(b1.classList.contains("live-reading-cell-selected"), false);

    // 2. Dragging vertically down Column 2 (h2 -> b2) enters rectangular column selection
    h2.dispatch("pointerdown", { button: 0, clientX: 50, clientY: 10 });
    h.win.dispatchWinEvent("pointermove", { target: b1, buttons: 1, clientX: 50, clientY: 40 });
    h.win.dispatchWinEvent("pointermove", { target: b2, buttons: 1, clientX: 50, clientY: 70 });
    h.win.dispatchWinEvent("pointerup", { target: b2, buttons: 0 });

    assert.equal(h2.classList.contains("live-reading-cell-selected"), true);
    assert.equal(b1.classList.contains("live-reading-cell-selected"), true);
    assert.equal(b2.classList.contains("live-reading-cell-selected"), true);
    assert.equal(a1.classList.contains("live-reading-cell-selected"), false, "Neighboring Col1 must not be selected");
    assert.equal(c1.classList.contains("live-reading-cell-selected"), false, "Neighboring Col3 must not be selected");

    // 3. Moving mouse over another cell AFTER release must NEVER change or auto-extend selection
    h.win.dispatchWinEvent("pointermove", { target: c2, buttons: 0, clientX: 90, clientY: 70 });
    assert.equal(c2.classList.contains("live-reading-cell-selected"), false);

    // 4. Ctrl/Cmd+C copies exact column TSV
    let copiedText = "";
    const copyRes = h.doc.dispatchDocEvent("copy", {
      clipboardData: {
        setData(type, val) {
          if (type === "text/plain") copiedText = val;
        },
      },
    });
    assert.equal(copyRes.defaultPrevented, true);
    assert.equal(copiedText, "Col2\nB1\nB2");

    // 5. Right-clicking inside selected cell preserves selection and exposes Copy in context menu
    b1.dispatch("pointerdown", { button: 2, clientX: 50, clientY: 40 });
    b1.dispatch("contextmenu", { button: 2 });
    const menuTitles = lastMenuItems.filter((x) => !x.separator).map((x) => x.title);
    assert.equal(menuTitles[0], "Copy");
    assert.equal(b1.classList.contains("live-reading-cell-selected"), true);

    // 6. Clicking outside the table immediately clears rectangular selection
    h.doc.dispatchDocEvent("pointerdown", { target: h.textSpan, button: 0 });
    assert.equal(h2.classList.contains("live-reading-cell-selected"), false);
    assert.equal(b1.classList.contains("live-reading-cell-selected"), false);
    assert.equal(b2.classList.contains("live-reading-cell-selected"), false);

    h.controller.detach();
  });
});
