import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSourceModule, projectRoot } from "./test-helper.mjs";

class MiniNode {
  constructor(tag = "div", { id = "", classes = [] } = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.id = id;
    this._classes = new Set(classes);
    this.children = [];
    this.parentElement = null;
    this.classList = {
      contains: (c) => this._classes.has(c),
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
      get length() {
        return this._size();
      },
      _size: () => this._classes.size,
    };
    // Index access for `for (let i = 0; i < classes.length; i++)`
    const self = this;
    this.classList = new Proxy(this.classList, {
      get(target, prop) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) {
          return Array.from(self._classes)[Number(prop)];
        }
        return target[prop];
      },
    });
  }

  get className() {
    return Array.from(this._classes).join(" ");
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }

  get nextElementSibling() {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? this.parentElement.children[idx + 1] ?? null : null;
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  matchesSingle(sel) {
    const parts = sel.trim().split(".").filter(Boolean);
    return parts.every((c) => this._classes.has(c));
  }

  matches(selectorList) {
    return selectorList.split(",").some((s) => this.matchesSingle(s));
  }

  closest(selectorList) {
    let cur = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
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
}

describe("Editing Toolbar Detector & Zero-Shift CSS Rules", () => {
  let detector;

  before(async () => {
    detector = await loadSourceModule("src/toolbar-detector.ts");
  });

  it("detects Editing Toolbar across all modes (top, fixed, cMenu, following, second, dynamic IDs)", () => {
    const samples = [
      new MiniNode("div", { id: "editingToolbarModalBar", classes: ["editingToolbarDefaultAesthetic"] }),
      new MiniNode("div", { id: "editingToolbarPopoverBar", classes: ["popover"] }),
      new MiniNode("div", { id: "editingToolbarSecond" }),
      new MiniNode("div", { id: "editingToolbarModalBar-2" }),
      new MiniNode("div", { classes: ["editingToolbarModalBar", "editingToolbarGlassAesthetic"] }),
      new MiniNode("div", { classes: ["editing-toolbar", "editing-toolbar-top"] }),
      new MiniNode("div", { id: "cMenuToolbarModalBar" }),
      new MiniNode("div", { id: "cMenuModalBar" }),
      new MiniNode("div", { classes: ["cMenu-container"] }),
    ];

    for (const el of samples) {
      assert.equal(
        detector.isEditingToolbarElement(el),
        true,
        `Expected ${el.id || el.className} to be detected`
      );
    }
  });

  it("detects other known AND unknown/untested Markdown editing toolbar plugins", () => {
    const samples = [
      new MiniNode("div", { classes: ["selection-toolbar"] }),
      new MiniNode("div", { classes: ["selection-format-toolbar"] }),
      new MiniNode("div", { classes: ["floaty-toolbar"] }),
      new MiniNode("div", { classes: ["selection-mark-menu"] }),
      new MiniNode("div", { classes: ["awesome-format-bar"] }),
      new MiniNode("div", { classes: ["highlightr-menu"] }),
      new MiniNode("div", { classes: ["mk-editor-toolbar"] }),
      new MiniNode("div", { classes: ["mk-styler-bar"] }),
      new MiniNode("div", { classes: ["slash-commander-container"] }),
      new MiniNode("div", { classes: ["mobile-toolbar"] }),
      // Unknown / future plugins never tested explicitly:
      new MiniNode("div", { id: "myCustomFormatToolbar" }),
      new MiniNode("div", { classes: ["quick-markdown-toolbar"] }),
      new MiniNode("div", { classes: ["ai-selection-bar"] }),
      new MiniNode("div", { classes: ["hft-toolbar-main"] }),
      new MiniNode("div", { classes: ["tt-toolbar-box"] }),
      new MiniNode("div", { classes: ["wysiwyg-toolbar-container"] }),
    ];

    for (const el of samples) {
      assert.equal(
        detector.isEditingToolbarElement(el),
        true,
        `Expected ${el.id || el.className} to be detected`
      );
    }
  });

  it("never misclassifies Obsidian native chrome, search bars, hover previews, or reading tools", () => {
    const safeElements = [
      new MiniNode("div", { classes: ["status-bar"] }),
      new MiniNode("div", { classes: ["modal-container"] }),
      new MiniNode("div", { classes: ["workspace-ribbon"] }),
      new MiniNode("div", { classes: ["workspace-split", "mod-root"] }),
      new MiniNode("div", { classes: ["view-header"] }),
      new MiniNode("div", { classes: ["document-search-container"] }),
      new MiniNode("div", { classes: ["cm-panel", "cm-search"] }),
      new MiniNode("div", { classes: ["popover", "hover-popover"] }),
      new MiniNode("div", { classes: ["menu"] }),
      new MiniNode("div", { classes: ["floating-toc"] }),
      new MiniNode("div", { classes: ["cm-line"] }),
      new MiniNode("div", { classes: ["live-reading-status-bar"] }),
    ];

    for (const el of safeElements) {
      assert.equal(
        detector.isEditingToolbarElement(el),
        false,
        `Expected native/safe element "${el.className}" NOT to be classified as an editing toolbar`
      );
    }
  });

  it("scans shallow workspace/mod-root/leaf containers without tagging items inside status-bar or modal-container", () => {
    const body = new MiniNode("body");
    const appContainer = body.appendChild(new MiniNode("div", { classes: ["app-container"] }));
    const workspace = appContainer.appendChild(new MiniNode("div", { classes: ["workspace"] }));
    const modRoot = workspace.appendChild(new MiniNode("div", { classes: ["workspace-split", "mod-root"] }));
    const leaf = modRoot.appendChild(new MiniNode("div", { classes: ["workspace-leaf"] }));
    const leafContent = leaf.appendChild(new MiniNode("div", { classes: ["workspace-leaf-content"] }));
    const viewContent = leafContent.appendChild(new MiniNode("div", { classes: ["view-content"] }));

    // 1. Editing Toolbar cMenu/fixed mode mounted inside `.workspace-split.mod-root`
    const fixedBar = modRoot.appendChild(new MiniNode("div", { id: "editingToolbarModalBar" }));
    // 2. Unknown plugin top bar mounted inside `.view-content`
    const unknownTopBar = viewContent.appendChild(new MiniNode("div", { classes: ["super-markdown-toolbar"] }));
    // 3. Unknown floating bar mounted directly on `body`
    const unknownFloating = body.appendChild(new MiniNode("div", { classes: ["neo-selection-toolbar"] }));
    // 4. Status bar button belonging to editing-toolbar (MUST NOT be tagged!)
    const statusBar = body.appendChild(new MiniNode("div", { classes: ["status-bar"] }));
    const statusBtn = statusBar.appendChild(new MiniNode("div", { classes: ["editing-toolbar"] }));

    const doc = {
      body,
      querySelector: (sel) => body.querySelector(sel),
    };
    const tagged = new Set();

    detector.scanShallowToolbarContainers(doc, leafContent, tagged);

    assert.equal(fixedBar.classList.contains(detector.DETECTED_TOOLBAR_CLASS), true);
    assert.equal(unknownTopBar.classList.contains(detector.DETECTED_TOOLBAR_CLASS), true);
    assert.equal(unknownFloating.classList.contains(detector.DETECTED_TOOLBAR_CLASS), true);
    assert.equal(statusBtn.classList.contains(detector.DETECTED_TOOLBAR_CLASS), false);

    // Cleanly untags on unload.
    detector.clearDetectedToolbars(tagged);
    assert.equal(fixedBar.classList.contains(detector.DETECTED_TOOLBAR_CLASS), false);
    assert.equal(unknownTopBar.classList.contains(detector.DETECTED_TOOLBAR_CLASS), false);
    assert.equal(unknownFloating.classList.contains(detector.DETECTED_TOOLBAR_CLASS), false);
    assert.equal(tagged.size, 0);
  });

  it("styles.css uses zero universal [class*=...] rules and uses zero-shift visibility hiding", () => {
    const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/\[class\*=/.test(cssWithoutComments), false, "styles.css must not use slow universal [class*=...] rules");
    assert.equal(/\[id\*=/.test(cssWithoutComments), false, "styles.css must not use slow universal [id*=...] rules");
    assert.match(cssWithoutComments, /\.live-reading-leaf-hide-editing-tools/);
    assert.match(cssWithoutComments, /\.live-reading-detected-toolbar/);
    assert.match(cssWithoutComments, /:not\(\.workspace-leaf \*\)/);
    assert.match(cssWithoutComments, /visibility:\s*hidden\s*!important;/);
    assert.match(cssWithoutComments, /pointer-events:\s*none\s*!important;/);
    assert.equal(
      /\.metadata-add-button/.test(cssWithoutComments),
      false,
      "styles.css must never hide .metadata-add-button (causes vertical layout shift)"
    );
  });
});
