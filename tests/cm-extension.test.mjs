import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  EditorState,
  Transaction,
  StateEffect,
  scrollIntoViewEffect,
  loadSourceModule,
  projectRoot,
} from "./test-helper.mjs";

let cmExt;

function createMockCmView(docText, initialAnchor = 0) {
  let state = EditorState.create({
    doc: docText,
    selection: { anchor: initialAnchor },
    extensions: [cmExt.createLiveReadingExtension()],
  });
  let scrollTop = 120;
  let scrollLeft = 0;

  const cmView = {
    get state() {
      return state;
    },
    scrollDOM: {
      get scrollTop() {
        return scrollTop;
      },
      set scrollTop(v) {
        scrollTop = v;
      },
      get scrollLeft() {
        return scrollLeft;
      },
      set scrollLeft(v) {
        scrollLeft = v;
      },
    },
    contentDOM: {
      blur() {},
    },
    viewport: { from: 0, to: docText.length },
    lineBlockAtHeight() {
      return { from: 0 };
    },
    dispatch(spec) {
      const tr = state.update(spec);
      state = tr.state;
      return tr;
    },
  };

  // Minimal globals for restoreScroll / blur in Node
  if (typeof globalThis.window === "undefined") {
    globalThis.window = {
      requestAnimationFrame: (fn) => setTimeout(fn, 0),
    };
  }
  if (typeof globalThis.document === "undefined") {
    globalThis.document = { activeElement: null };
  }

  return cmView;
}

describe("CodeMirror 6 Live Reading Extension", () => {
  before(async () => {
    cmExt = await loadSourceModule("src/cm-extension.ts");
  });

  describe("findSafeCursorPosition across Obsidian document shapes", () => {
    it("handles empty document", () => {
      const state = EditorState.create({ doc: "" });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.deepEqual(res, { pos: 0, hasSafePosition: true });
    });

    it("skips blank lines inside YAML frontmatter, backtick/tilde/nested code fences, and $$ math blocks", () => {
      const doc = [
        "---",
        "title: Complex",
        "",
        "tags: [a]",
        "---",
        "# Heading",
        "```ts",
        "const x = 1;",
        "",
        "```",
        "~~~python",
        "x = 1",
        "",
        "~~~",
        "````markdown",
        "```js",
        "",
        "```",
        "````",
        "$$",
        "a = b",
        "",
        "c = d",
        "$$",
        "",
        "Safe paragraph below",
      ].join("\n");

      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, true);
      assert.equal(state.doc.lineAt(res.pos).number, 25);
      assert.equal(state.doc.lineAt(res.pos).text, "");
    });

    it("supports YAML frontmatter closed by `...`", () => {
      const doc = ["---", "title: Dots", "", "...", "# Heading", "", "Body"].join("\n");
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, true);
      assert.equal(state.doc.lineAt(res.pos).number, 6);
    });

    it("handles frontmatter-only document without throwing", () => {
      const doc = ["---", "title: Only YAML", "---"].join("\n");
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.pos, state.doc.length);
      assert.equal(res.hasSafePosition, false);
    });

    it("handles unclosed leading `---` (horizontal rule at top)", () => {
      const doc = ["---", "# Title", "", "Body"].join("\n");
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, true);
      assert.equal(state.doc.lineAt(res.pos).number, 3);
    });

    it("handles single-line heading with no blank lines (flags CSS fallback)", () => {
      const state = EditorState.create({ doc: "# Single Heading" });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, false);
      assert.equal(res.pos, "# Single Heading".length);
    });

    it("handles single callout-only document with no blank lines", () => {
      const doc = "> [!note] Only Callout\n> Body line";
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, false);
      assert.ok(res.pos >= 0 && res.pos <= state.doc.length);
    });

    it("handles table-only document with no blank lines", () => {
      const doc = "| A | B |\n|---|---|\n| 1 | 2 |";
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, false);
      assert.ok(res.pos >= 0 && res.pos <= state.doc.length);
    });

    it("handles math-block-only document with no blank lines", () => {
      const doc = "$$\nx^2 + y^2 = z^2\n$$";
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, false);
      assert.ok(res.pos >= 0 && res.pos <= state.doc.length);
    });

    it("finds safe plain-text position when no blank lines exist", () => {
      const doc = "# Heading\nJust a plain paragraph with no syntax\n- list item";
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, true);
      assert.equal(state.doc.lineAt(res.pos).number, 2);
    });

    it("finds safe plain interior position inside a line with inline markdown", () => {
      const doc = "# Heading\n**bold** and plain words here and *italic*";
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, true);
      assert.equal(state.doc.lineAt(res.pos).number, 2);
    });

    it("finds safe blank line on the full Obsidian syntax fixture", () => {
      const fixturePath = path.join(
        projectRoot,
        "tests",
        "fixtures",
        "obsidian-full-syntax.md"
      );
      const doc = fs.readFileSync(fixturePath, "utf8");
      const state = EditorState.create({ doc });
      const res = cmExt.findSafeCursorPosition(state.doc);
      assert.equal(res.hasSafePosition, true);
      assert.equal(state.doc.lineAt(res.pos).text.trim(), "");
      assert.ok(
        state.doc.lineAt(res.pos).number > 10,
        "Must skip YAML frontmatter blank line"
      );
    });

    it("handles real Obsidian vault Markdown files when present", () => {
      const vaultRoot = path.resolve(projectRoot, "..", "..", "..");
      const candidates = [
        "语法全览.md",
        path.join("手册", "write.md"),
        path.join("手册", "features.md"),
        path.join("开发者文档", "PLUGIN-SDK.md"),
      ];

      for (const rel of candidates) {
        const full = path.join(vaultRoot, rel);
        if (!fs.existsSync(full)) continue;
        const doc = fs.readFileSync(full, "utf8");
        const state = EditorState.create({ doc });
        const res = cmExt.findSafeCursorPosition(state.doc);
        assert.equal(
          res.hasSafePosition,
          true,
          `Expected safe position in ${rel}`
        );
        assert.equal(
          state.doc.lineAt(res.pos).text.trim(),
          "",
          `Expected blank line in ${rel}`
        );
      }
    });
  });

  describe("Read-only, selection lock, scroll jump, and sync invariants", () => {
    it("blocks typing, deletion, paste, cut, undo, redo, and pointer selection while active", () => {
      const doc = "# Heading\n\n**bold** text and [[link]]\n";
      const view = createMockCmView(doc, 3);

      cmExt.setEditorLiveReading(view, true);
      assert.equal(cmExt.isEditorInLiveReading(view), true);
      assert.equal(view.state.readOnly, true);
      const parkedPos = view.state.selection.main.head;
      assert.equal(view.state.doc.lineAt(parkedPos).number, 2);

      // Typing
      view.dispatch({
        changes: { from: 0, insert: "A" },
        annotations: [Transaction.userEvent.of("input.type")],
      });
      assert.equal(view.state.doc.toString(), doc);

      // Paste
      view.dispatch({
        changes: { from: 0, insert: "pasted" },
        annotations: [Transaction.userEvent.of("input.paste")],
      });
      assert.equal(view.state.doc.toString(), doc);

      // Deletion
      view.dispatch({
        changes: { from: 0, to: 5, insert: "" },
        annotations: [Transaction.userEvent.of("delete.backward")],
      });
      assert.equal(view.state.doc.toString(), doc);

      // Undo & Redo
      view.dispatch({
        changes: { from: 0, to: 1, insert: "" },
        annotations: [Transaction.userEvent.of("undo")],
      });
      assert.equal(view.state.doc.toString(), doc);

      view.dispatch({
        changes: { from: 0, insert: "Z" },
        annotations: [Transaction.userEvent.of("redo")],
      });
      assert.equal(view.state.doc.toString(), doc);

      // Unannotated programmatic edit (e.g. accidental Ctrl+B formatting command)
      view.dispatch({
        changes: { from: 0, insert: "**" },
      });
      assert.equal(view.state.doc.toString(), doc);

      // Pointer selection click on heading or bold text must NOT move cursor
      view.dispatch({
        selection: { anchor: 4 },
        annotations: [Transaction.userEvent.of("select.pointer")],
      });
      assert.equal(view.state.selection.main.head, parkedPos);
    });

    it("converts Outline / Search / #heading scrollIntoView jumps into scroll effects without moving cursor", () => {
      const doc = "# H1\n\nPara 1\n\n## H2 Target\n\nPara 2\n";
      const view = createMockCmView(doc, 0);
      cmExt.setEditorLiveReading(view, true);
      const parkedPos = view.state.selection.main.head;
      const h2Pos = doc.indexOf("## H2 Target");

      const tr = view.dispatch({
        selection: { anchor: h2Pos },
        scrollIntoView: true,
      });

      assert.equal(
        view.state.selection.main.head,
        parkedPos,
        "Cursor must stay parked on safe blank line"
      );
      assert.ok(
        tr.effects.some((e) => e.is(scrollIntoViewEffect) && e.value.pos === h2Pos),
        "Must emit EditorView.scrollIntoView effect to target heading"
      );
    });

    it("preserves non-doc state effects (e.g. foldEffect) cleanly", () => {
      const foldEffect = StateEffect.define();
      const doc = "# H1\n\nBody\n";
      const view = createMockCmView(doc, 0);
      cmExt.setEditorLiveReading(view, true);

      const tr = view.dispatch({ effects: foldEffect.of({ from: 0, to: 10 }) });
      assert.ok(tr.effects.some((e) => e.is(foldEffect)));
    });

    it("allows remote/external sync edits without unfolding cursor", () => {
      const doc = "# Title\n\nOriginal\n";
      const view = createMockCmView(doc, 0);
      cmExt.setEditorLiveReading(view, true);
      const parkedPos = view.state.selection.main.head;

      view.dispatch({
        changes: { from: doc.length, insert: "Remote line\n" },
        selection: { anchor: 2 },
        annotations: [Transaction.remote.of(true)],
      });

      assert.ok(view.state.doc.toString().endsWith("Remote line\n"));
      assert.equal(view.state.selection.main.head, parkedPos);
    });

    it("restores full editability when exiting Live Reading", () => {
      const doc = "# Title\n\nBody\n";
      const view = createMockCmView(doc, 2);
      cmExt.setEditorLiveReading(view, true);
      cmExt.setEditorLiveReading(view, false, { anchor: 2, head: 2 });

      assert.equal(cmExt.isEditorInLiveReading(view), false);
      assert.equal(view.state.readOnly, false);
      assert.equal(view.state.selection.main.head, 2);

      view.dispatch({
        changes: { from: 2, insert: "Edited " },
        annotations: [Transaction.userEvent.of("input.type")],
      });
      assert.equal(view.state.doc.line(1).text, "# Edited Title");
    });
  });

  describe("Task checkbox toggling in Live Reading", () => {
    it("toggles unordered, ordered, nested, and custom-status tasks without moving cursor", () => {
      const doc = [
        "# Tasks",
        "",
        "- [ ] Unordered task",
        "- [x] Done task",
        "  - [ ] Nested subtask",
        "  - [/] Custom in-progress",
        "1. [ ] Ordered dot task",
        "2) [x] Ordered paren task",
        "* [ ] Star task",
        "+ [ ] Plus task",
        "Plain non-task line",
      ].join("\n");

      const view = createMockCmView(doc, 0);
      cmExt.setEditorLiveReading(view, true);
      const parkedPos = view.state.selection.main.head;
      assert.equal(view.state.doc.lineAt(parkedPos).number, 2);

      // Line 3: [ ] -> [x] -> [ ]
      assert.equal(cmExt.toggleTaskAtLine(view, 3), "x");
      assert.equal(view.state.doc.line(3).text, "- [x] Unordered task");
      assert.equal(view.state.selection.main.head, parkedPos);

      assert.equal(cmExt.toggleTaskAtLine(view, 3), " ");
      assert.equal(view.state.doc.line(3).text, "- [ ] Unordered task");

      // Line 4: [x] -> [ ]
      assert.equal(cmExt.toggleTaskAtLine(view, 4), " ");
      assert.equal(view.state.doc.line(4).text, "- [ ] Done task");

      // Line 5: nested [ ] -> [x]
      assert.equal(cmExt.toggleTaskAtLine(view, 5), "x");
      assert.equal(view.state.doc.line(5).text, "  - [x] Nested subtask");

      // Line 6: custom [/] -> [ ] -> [x]
      assert.equal(cmExt.toggleTaskAtLine(view, 6), " ");
      assert.equal(view.state.doc.line(6).text, "  - [ ] Custom in-progress");
      assert.equal(cmExt.toggleTaskAtLine(view, 6), "x");
      assert.equal(view.state.doc.line(6).text, "  - [x] Custom in-progress");

      // Ordered & star & plus tasks
      assert.equal(cmExt.toggleTaskAtLine(view, 7), "x");
      assert.equal(view.state.doc.line(7).text, "1. [x] Ordered dot task");

      assert.equal(cmExt.toggleTaskAtLine(view, 8), " ");
      assert.equal(view.state.doc.line(8).text, "2) [ ] Ordered paren task");

      assert.equal(cmExt.toggleTaskAtLine(view, 9), "x");
      assert.equal(view.state.doc.line(9).text, "* [x] Star task");

      assert.equal(cmExt.toggleTaskAtLine(view, 10), "x");
      assert.equal(view.state.doc.line(10).text, "+ [x] Plus task");

      // Non-task line returns null
      assert.equal(cmExt.toggleTaskAtLine(view, 11), null);
      assert.equal(view.state.selection.main.head, parkedPos);
    });

    it("toggles tasks inside Callouts and nested Callouts via toggleTaskInBlock", () => {
      const doc = [
        "# Callouts",
        "",
        "> [!tip]+ Checklist",
        "> Intro text",
        "> - [ ] Callout task 0",
        "> - [x] Callout task 1",
        ">",
        "> > [!warning]- Nested",
        "> > - [ ] Nested callout task 2",
        "",
        "- [ ] Outside task (must not be touched)",
      ].join("\n");

      const view = createMockCmView(doc, 0);
      cmExt.setEditorLiveReading(view, true);

      assert.equal(cmExt.toggleTaskInBlock(view, 3, 0), "x");
      assert.equal(view.state.doc.line(5).text, "> - [x] Callout task 0");

      assert.equal(cmExt.toggleTaskInBlock(view, 3, 1), " ");
      assert.equal(view.state.doc.line(6).text, "> - [ ] Callout task 1");

      assert.equal(cmExt.toggleTaskInBlock(view, 3, 2), "x");
      assert.equal(view.state.doc.line(9).text, "> > - [x] Nested callout task 2");

      // Out-of-bounds index stops at callout boundary and does NOT touch line 11
      assert.equal(cmExt.toggleTaskInBlock(view, 3, 3), null);
      assert.equal(
        view.state.doc.line(11).text,
        "- [ ] Outside task (must not be touched)"
      );
    });
  });

  describe("Footnote navigation helpers", () => {
    it("locates footnote definitions and inline references without moving CM6 cursor", () => {
      const doc = [
        "# Footnotes",
        "",
        "Body paragraph with first[^1] and named[^my-note] references.",
        "",
        "[^1]: First footnote definition.",
        "[^my-note]: Named footnote definition.",
      ].join("\n");

      const view = createMockCmView(doc, 0);
      cmExt.setEditorLiveReading(view, true);
      const parkedPos = view.state.selection.main.head;

      const def1 = cmExt.findFootnoteDefinitionPos(view.state.doc, "1");
      assert.equal(def1, view.state.doc.line(5).from);

      const defNamed = cmExt.findFootnoteDefinitionPos(view.state.doc, "my-note");
      assert.equal(defNamed, view.state.doc.line(6).from);

      assert.equal(cmExt.findFootnoteDefinitionPos(view.state.doc, "missing"), null);

      const ref1 = cmExt.findFootnoteReferencePos(view.state.doc, "1");
      assert.ok(ref1 !== null);
      assert.equal(view.state.doc.sliceString(ref1, ref1 + 4), "[^1]");

      const refNamed = cmExt.findFootnoteReferencePos(view.state.doc, "my-note");
      assert.ok(refNamed !== null);
      assert.equal(view.state.doc.sliceString(refNamed, refNamed + 10), "[^my-note]");

      // Scrolling to definition must NOT move CM6 cursor onto syntax
      cmExt.scrollEditorToPos(view, def1);
      assert.equal(view.state.selection.main.head, parkedPos);
    });
  });
});
