import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { loadSourceModule, registerMock } from "./test-helper.mjs";

/**
 * Lightweight DOM tree node supporting selector queries, classList, children,
 * appendChild/remove, and capture-phase click event dispatch for menu tests.
 */
class MiniElement {
  constructor(tag, classes = [], ownerDoc = null) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.dataset = {};
    this.children = [];
    this.parentNode = null;
    this.ownerDocument = ownerDoc;
    this._classes = new Set(classes);
    this._listeners = new Map();
    this.classList = {
      contains: (c) => this._classes.has(c),
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
    };
  }

  get isConnected() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur.tagName === "BODY";
  }

  appendChild(child) {
    if (child.parentNode) {
      child.remove();
    }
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

  createDiv(opts = {}) {
    const classes = (opts.cls ?? "").split(/\s+/).filter(Boolean);
    const div = new MiniElement("div", classes, this.ownerDocument);
    this.appendChild(div);
    return div;
  }

  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }

  matchesSingle(selector) {
    const parts = selector.trim().split(".").filter(Boolean);
    return parts.every((cls) => this._classes.has(cls));
  }

  matches(selectorList) {
    return selectorList
      .split(",")
      .some((sel) => this.matchesSingle(sel));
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

  dispatchClick({ altKey = false } = {}) {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const evt = {
      altKey,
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
    for (const fn of this._listeners.get("click:true") ?? []) {
      fn(evt);
      if (immediateStopped) break;
    }
    if (!propagationStopped) {
      for (const fn of this._listeners.get("click:false") ?? []) {
        fn(evt);
        if (immediateStopped) break;
      }
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  }
}

function createFakeDoc() {
  const events = [];
  const doc = {
    body: null,
    dispatchedEvents: events,
    dispatchEvent(evt) {
      events.push(evt);
    },
  };
  doc.body = new MiniElement("body", [], doc);
  return doc;
}

function buildEditorModeMenu(doc, options = {}) {
  const {
    checkedItem = "live", // "live" | "source" | "reading" | "none"
    liveIconClass = "lucide-pen-line",
    checkStyle = "mod-checked", // "mod-checked" | "plain-lucide-check"
  } = options;

  const menu = new MiniElement("div", ["menu"], doc);
  doc.body.appendChild(menu);

  const makeItem = (iconClass, key) => {
    const item = new MiniElement("div", ["menu-item"], doc);
    const iconWrap = new MiniElement("div", ["menu-item-icon"], doc);
    iconWrap.appendChild(new MiniElement("svg", ["svg-icon", iconClass], doc));
    item.appendChild(iconWrap);
    item.appendChild(new MiniElement("div", ["menu-item-title"], doc));

    if (checkedItem === key) {
      item.classList.add("is-checked");
      const checkWrap = new MiniElement(
        "div",
        checkStyle === "mod-checked"
          ? ["menu-item-icon", "mod-checked"]
          : ["menu-item-checked"],
        doc
      );
      checkWrap.appendChild(new MiniElement("svg", ["svg-icon", "lucide-check"], doc));
      item.appendChild(checkWrap);
    }

    menu.appendChild(item);
    return item;
  };

  const readingItem = makeItem("lucide-book-open", "reading");
  const sourceItem = makeItem("lucide-code-xml", "source");
  const livePreviewItem = makeItem(liveIconClass, "live");

  return { menu, readingItem, sourceItem, livePreviewItem };
}

describe("Editor Mode Popup Menu Patcher", () => {
  let menuPatcher;

  before(async () => {
    globalThis.KeyboardEvent = class {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key;
      }
    };

    registerMock("obsidian", {
      setIcon(el, iconName) {
        el.appendChild(new MiniElement("svg", ["svg-icon", `lucide-${iconName}`], el.ownerDocument));
      },
    });

    menuPatcher = await loadSourceModule("src/menu-patcher.ts");
  });

  it("REGRESSION: moves checkmark from Live Preview to Reading view and hooks Live Preview / Source clicks", () => {
    const doc = createFakeDoc();
    const { menu, readingItem, sourceItem, livePreviewItem } =
      buildEditorModeMenu(doc, { checkedItem: "live" });

    let livePreviewClicked = 0;
    let sourceClicked = 0;
    let nativeReadingClicked = 0;

    // Simulate Obsidian's own bubbling handler that would get stuck if not stopped
    let nativeHandlerRan = 0;
    livePreviewItem.addEventListener("click", () => nativeHandlerRan++, false);

    const patched = menuPatcher.patchEditorModeMenu(menu, {
      onSelectLivePreview: () => livePreviewClicked++,
      onSelectSourceMode: () => sourceClicked++,
      onSelectNativeReading: () => nativeReadingClicked++,
    });

    assert.equal(patched, true);
    assert.ok(readingItem.querySelector(".lucide-check"), "Reading view must have the checkmark");
    assert.equal(livePreviewItem.querySelector(".lucide-check"), null, "Live Preview must no longer have checkmark");
    assert.equal(readingItem.classList.contains("is-checked"), true);
    assert.equal(livePreviewItem.classList.contains("is-checked"), false);

    // Clicking Live Preview must invoke exit callback, cancel Obsidian's handler, and close menu
    const clickRes = livePreviewItem.dispatchClick();
    assert.equal(clickRes.defaultPrevented, true);
    assert.equal(clickRes.immediateStopped, true);
    assert.equal(livePreviewClicked, 1);
    assert.equal(nativeHandlerRan, 0);
    assert.equal(menu.isConnected, false, "Menu must close after click");

    // Re-open menu and verify Source mode click also exits cleanly
    const second = buildEditorModeMenu(doc, { checkedItem: "live" });
    menuPatcher.patchEditorModeMenu(second.menu, {
      onSelectLivePreview: () => livePreviewClicked++,
      onSelectSourceMode: () => sourceClicked++,
      onSelectNativeReading: () => nativeReadingClicked++,
    });
    second.sourceItem.dispatchClick();
    assert.equal(sourceClicked, 1);
    assert.equal(second.menu.isConnected, false);

    // Re-open menu and verify Alt+Click on Reading view opens Native Reading view
    const third = buildEditorModeMenu(doc, { checkedItem: "live" });
    menuPatcher.patchEditorModeMenu(third.menu, {
      onSelectLivePreview: () => livePreviewClicked++,
      onSelectSourceMode: () => sourceClicked++,
      onSelectNativeReading: () => nativeReadingClicked++,
    });
    third.readingItem.dispatchClick({ altKey: false });
    assert.equal(nativeReadingClicked, 0);

    const fourth = buildEditorModeMenu(doc, { checkedItem: "live" });
    menuPatcher.patchEditorModeMenu(fourth.menu, {
      onSelectLivePreview: () => livePreviewClicked++,
      onSelectSourceMode: () => sourceClicked++,
      onSelectNativeReading: () => nativeReadingClicked++,
    });
    fourth.readingItem.dispatchClick({ altKey: true });
    assert.equal(nativeReadingClicked, 1);
    assert.equal(sourceItem !== null, true);
  });

  it("moves checkmark from Source mode to Reading view when entered from Source mode", () => {
    const doc = createFakeDoc();
    const { menu, readingItem, sourceItem } = buildEditorModeMenu(doc, {
      checkedItem: "source",
      checkStyle: "plain-lucide-check",
    });

    const patched = menuPatcher.patchEditorModeMenu(menu, {
      onSelectLivePreview: () => {},
      onSelectSourceMode: () => {},
      onSelectNativeReading: () => {},
    });

    assert.equal(patched, true);
    assert.ok(readingItem.querySelector(".lucide-check"));
    assert.equal(sourceItem.querySelector(".lucide-check"), null);
    assert.equal(readingItem.classList.contains("is-checked"), true);
    assert.equal(sourceItem.classList.contains("is-checked"), false);
  });

  it("infers all 3 items even when a theme replaces the Live Preview icon class", () => {
    const doc = createFakeDoc();
    const { menu, readingItem, livePreviewItem } = buildEditorModeMenu(doc, {
      checkedItem: "live",
      liveIconClass: "custom-theme-edit-icon",
    });

    let exitedToLive = false;
    const patched = menuPatcher.patchEditorModeMenu(menu, {
      onSelectLivePreview: () => {
        exitedToLive = true;
      },
      onSelectSourceMode: () => {},
      onSelectNativeReading: () => {},
    });

    assert.equal(patched, true);
    assert.ok(readingItem.querySelector(".lucide-check"));
    assert.equal(livePreviewItem.querySelector(".lucide-check"), null);

    livePreviewItem.dispatchClick();
    assert.equal(exitedToLive, true);
  });

  it("ignores unrelated context menus", () => {
    const doc = createFakeDoc();
    const menu = new MiniElement("div", ["menu"], doc);
    doc.body.appendChild(menu);
    const item1 = new MiniElement("div", ["menu-item"], doc);
    item1.appendChild(new MiniElement("svg", ["lucide-trash"], doc));
    const item2 = new MiniElement("div", ["menu-item"], doc);
    item2.appendChild(new MiniElement("svg", ["lucide-copy"], doc));
    menu.appendChild(item1);
    menu.appendChild(item2);

    const patched = menuPatcher.patchEditorModeMenu(menu, {
      onSelectLivePreview: () => {},
      onSelectSourceMode: () => {},
      onSelectNativeReading: () => {},
    });

    assert.equal(patched, false);
    assert.equal(menu.dataset.liveReadingPatched, undefined);
  });

  it("REGRESSION: ignores tab More Options (...) menu even though it contains Reading view, Source mode, and Rename (pencil)", () => {
    const doc = createFakeDoc();
    const menu = new MiniElement("div", ["menu"], doc);
    doc.body.appendChild(menu);

    const icons = [
      "lucide-book-open", // Reading view
      "lucide-code-2", // Source mode
      "lucide-pencil", // Rename...
      "lucide-folder-input", // Move file
      "lucide-bookmark", // Bookmark
      "lucide-trash", // Delete
    ];
    let renameNativeClicked = 0;
    let livePreviewCallbackCount = 0;
    let renameItem = null;

    for (const icon of icons) {
      const item = new MiniElement("div", ["menu-item"], doc);
      item.appendChild(new MiniElement("svg", ["svg-icon", icon], doc));
      if (icon === "lucide-pencil") {
        renameItem = item;
        item.addEventListener("click", () => renameNativeClicked++, false);
      }
      menu.appendChild(item);
    }

    const patched = menuPatcher.patchEditorModeMenu(menu, {
      onSelectLivePreview: () => livePreviewCallbackCount++,
      onSelectSourceMode: () => {},
      onSelectNativeReading: () => {},
    });

    assert.equal(patched, false);
    assert.equal(menu.dataset.liveReadingPatched, undefined);

    renameItem.dispatchClick();
    assert.equal(renameNativeClicked, 1, "Rename item must keep its native click handler");
    assert.equal(livePreviewCallbackCount, 0, "Must not hijack Rename as Live Preview");
  });

  it("is idempotent when called multiple times on the same menu", () => {
    const doc = createFakeDoc();
    const { menu, readingItem, livePreviewItem } = buildEditorModeMenu(doc, {
      checkedItem: "live",
    });

    let clicks = 0;
    const callbacks = {
      onSelectLivePreview: () => clicks++,
      onSelectSourceMode: () => {},
      onSelectNativeReading: () => {},
    };

    assert.equal(menuPatcher.patchEditorModeMenu(menu, callbacks), true);
    assert.equal(menuPatcher.patchEditorModeMenu(menu, callbacks), true);
    assert.ok(readingItem.querySelector(".lucide-check"));

    livePreviewItem.dispatchClick();
    assert.equal(clicks, 1, "Must not register duplicate click handlers");
  });
});
