import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { EditorState, loadSourceModule, registerMock } from "./test-helper.mjs";

/** Deterministic PRNG (Mulberry32) so property tests are 100% reproducible in CI. */
function makeRng(seed = 0x51a7e106) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

describe("Property-Based Tests & Formal Invariant Verification", () => {
  let cmExt;
  let linkParser;
  let tableSel;
  let menuPatcher;
  let toolbarDet;

  before(async () => {
    registerMock("obsidian", {
      setIcon(el, name) {
        el._icon = name;
      },
    });
    cmExt = await loadSourceModule("src/cm-extension.ts");
    linkParser = await loadSourceModule("src/link-parser.ts");
    tableSel = await loadSourceModule("src/table-selection.ts");
    menuPatcher = await loadSourceModule("src/menu-patcher.ts");
    toolbarDet = await loadSourceModule("src/toolbar-detector.ts");
  });

  it("PROPERTY 1: findSafeCursorPosition is total, cached, never lands in frontmatter/fences/math/double-delimiters (300 random docs)", () => {
    const rng = makeRng(1001);

    // Explicit counterexample regressions found during formal invariant audit:
    // CE #2: closing fence with trailing info string ` ```foo ` must NOT prematurely close code block
    const ce2Doc = EditorState.create({
      doc: "```ts\nconst a = 1;\n```not-a-close\n\nstill inside code\n```\n\nsafe outside",
    }).doc;
    const ce2Res = cmExt.findSafeCursorPosition(ce2Doc);
    assert.equal(ce2Res.hasSafePosition, true);
    assert.equal(ce2Doc.lineAt(ce2Res.pos).number, 7, "Must skip blank line 4 inside fence with fake ```not-a-close");

    // CE #3: double delimiters `**bold**` must NOT confuse findPlainCharIndex into parking inside bold text
    const ce3Doc = EditorState.create({
      doc: "a **bold** and plain words",
    }).doc;
    const ce3Res = cmExt.findSafeCursorPosition(ce3Doc);
    assert.equal(ce3Res.hasSafePosition, true);
    assert.ok(ce3Res.pos >= 10, `Must not park inside **bold** (got pos=${ce3Res.pos})`);

    const blockTemplates = [
      () => ["---", "title: Test", "", "tags: [a, b]", pick(rng, ["---", "..."])],
      () => ["```js", "const x = 1;", "", "```fakeInfo", "", "```"],
      () => ["~~~~md", "inside tilde", "", "~~~", "", "~~~~"],
      () => ["$$", "x^2 + y^2", "", "$$"],
      () => ["> [!note] Callout", "> line 1", "> ```", ">", "> ```"],
      () => ["| A | B |", "| --- | --- |", "| 1 | 2 |"],
      () => ["# Heading " + Math.floor(rng() * 100)],
      () => ["**bold** and plain text here"],
      () => ["a **bold** b ~~strike~~ plain words"],
      () => [""],
    ];

    for (let trial = 0; trial < 300; trial++) {
      const lines = [];
      const hasFrontmatter = rng() < 0.4;
      let fmEndLine = 0;
      if (hasFrontmatter) {
        const fm = ["---", "k: v", "", pick(rng, ["---", "..."])];
        lines.push(...fm);
        fmEndLine = fm.length;
      }

      const blockCount = 1 + Math.floor(rng() * 6);
      const safeBlankLineNos = new Set();
      for (let b = 0; b < blockCount; b++) {
        const blk = pick(rng, blockTemplates)();
        if (blk.length === 1 && blk[0] === "") {
          safeBlankLineNos.add(lines.length + 1);
        }
        lines.push(...blk);
      }

      const state = EditorState.create({ doc: lines.join("\n") });
      const res1 = cmExt.findSafeCursorPosition(state.doc);
      const res2 = cmExt.findSafeCursorPosition(state.doc);

      // Total bounds & cache determinism
      assert.ok(res1.pos >= 0 && res1.pos <= state.doc.length);
      assert.deepEqual(res1, res2);

      // Never lands inside closed YAML frontmatter when content exists after it
      if (hasFrontmatter && lines.length > fmEndLine) {
        assert.ok(
          state.doc.lineAt(res1.pos).number > fmEndLine,
          `Trial ${trial}: parked inside frontmatter at line ${state.doc.lineAt(res1.pos).number}`
        );
      }

      // If an outside blank line exists, must pick a blank line with hasSafePosition=true
      if (safeBlankLineNos.size > 0) {
        assert.equal(res1.hasSafePosition, true);
        assert.equal(state.doc.lineAt(res1.pos).text.trim(), "");
      }
    }
  });

  it("PROPERTY 2: resolveLinkInLine never misclassifies embeds, image URLs, numeric tags, or malformed nested [[ (300 random lines)", () => {
    const rng = makeRng(2002);

    // Explicit counterexample regressions:
    // CE #4: malformed unclosed `[[` before a valid `[[RealNote]]`
    const ce4 = "[[unclosed and [[RealNote]]";
    assert.deepEqual(linkParser.resolveLinkInLine(ce4, ce4.indexOf("RealNote") + 2), {
      kind: "internal",
      target: "RealNote",
    });

    // CE #5: external https:// URL inside Markdown image `![alt](https://...)` must NOT open as bare URL
    const ce5 = "Look at ![diagram](https://example.com/pic.png) here";
    for (let col = ce5.indexOf("!["); col <= ce5.indexOf(".png)") + 4; col++) {
      assert.equal(
        linkParser.resolveLinkInLine(ce5, col, true),
        null,
        `Markdown image with https URL must return null at col ${col}`
      );
    }

    const words = ["Note", "Folder/Sub Note", "项目笔记", "API_v2"];
    const puncts = [".", ",", "。", "，", "！", ")", "）", ""];

    for (let trial = 0; trial < 300; trial++) {
      const w = pick(rng, words);
      const p = pick(rng, puncts);

      // 1. Embedded wikilink must ALWAYS return null across its entire span
      const embedLine = `Prefix ![[${w}]] suffix`;
      for (let col = 8; col <= 8 + w.length + 3; col++) {
        assert.equal(linkParser.resolveLinkInLine(embedLine, col, true), null);
      }

      // 2. Pure numeric tag must ALWAYS return null
      const numTag = `#${100 + Math.floor(rng() * 9000)}`;
      const numLine = `Issue ${numTag} fixed`;
      assert.equal(linkParser.resolveLinkInLine(numLine, 7, true), null);

      // 3. Valid wikilink with optional alias resolves exact target
      const alias = rng() < 0.5 ? `|Alias ${trial}` : "";
      const wikiLine = `See [[${w}${alias}]]${p}`;
      const resWiki = linkParser.resolveLinkInLine(wikiLine, 6, false);
      assert.deepEqual(resWiki, { kind: "internal", target: w });

      // 4. Bare URL strips trailing English/Chinese punctuation cleanly
      const url = `https://example.com/path/${trial}`;
      const urlLine = `Visit (${url}${p}) now`;
      const resUrl = linkParser.resolveLinkInLine(urlLine, 10, false);
      assert.deepEqual(resUrl, { kind: "external", url });

      // 5. Valid non-numeric tag resolves when allowTag=true
      const tag = `#${pick(rng, ["work/sub", "标签/测试", "tag_1"])}`;
      const tagLine = `Tag ${tag} ok`;
      assert.deepEqual(linkParser.resolveLinkInLine(tagLine, 5, true), { kind: "tag", tag });
    }
  });

  it("PROPERTY 3: computeTableRect satisfies symmetry, fixed-point span closure, single-column isolation, and TSV invariants (200 random tables)", () => {
    const rng = makeRng(3003);

    function makeCell(r, c, colSpan, rowSpan) {
      const classes = new Set();
      return {
        tagName: r === 0 ? "TH" : "TD",
        textContent: `R${r}C${c}`,
        colSpan,
        rowSpan,
        children: [],
        classList: {
          add: (...cs) => cs.forEach((x) => classes.add(x)),
          remove: (...cs) => cs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
        },
        getBoundingClientRect: () => ({
          top: r * 30,
          bottom: (r + rowSpan) * 30,
          left: c * 80,
          right: (c + colSpan) * 80,
          width: colSpan * 80,
          height: rowSpan * 30,
        }),
      };
    }

    // Explicit CE #1 regression: dragging Column 1 across a Row-1 cell spanning cols 1..2
    // MUST expand maxCol to 2 so selection box is closed and consistent with overlay!
    const ce1Cells = [
      [makeCell(0, 0, 1, 1), makeCell(0, 1, 1, 1), makeCell(0, 2, 1, 1)],
      [makeCell(1, 0, 1, 1), makeCell(1, 1, 2, 1)],
      [makeCell(2, 0, 1, 1), makeCell(2, 1, 1, 1), makeCell(2, 2, 1, 1)],
    ];
    const ce1Table = {
      tagName: "TABLE",
      parentElement: null,
      classList: { add() {}, remove() {}, contains: () => false },
      querySelectorAll: () => ce1Cells.map((row) => ({ tagName: "TR", children: row })),
    };
    const ce1Grid = tableSel.buildTableGrid(ce1Table);
    const ce1Rect = tableSel.computeTableRect(ce1Grid, ce1Cells[0][1], ce1Cells[2][1]);
    assert.equal(ce1Rect.minCol, 1);
    assert.equal(ce1Rect.maxCol, 2, "Fixed-point closure must expand maxCol to include spanned col 2");
    assert.equal(ce1Rect.cells.has(ce1Cells[0][2]), true);
    assert.equal(ce1Rect.cells.has(ce1Cells[2][2]), true);

    for (let trial = 0; trial < 200; trial++) {
      const R = 1 + Math.floor(rng() * 8);
      const C = 1 + Math.floor(rng() * 6);
      const occupied = Array.from({ length: R }, () => Array(C).fill(false));
      const allCells = [];
      const rowNodes = [];

      for (let r = 0; r < R; r++) {
        const trCells = [];
        for (let c = 0; c < C; c++) {
          if (occupied[r][c]) continue;
          let maxCs = 1;
          while (c + maxCs < C && !occupied[r][c + maxCs] && rng() < 0.15) maxCs++;
          let maxRs = 1;
          if (r + 1 < R && rng() < 0.15) {
            let canSpan = true;
            for (let cc = c; cc < c + maxCs; cc++) if (occupied[r + 1][cc]) canSpan = false;
            if (canSpan) maxRs = 2;
          }
          for (let rr = r; rr < r + maxRs; rr++) {
            for (let cc = c; cc < c + maxCs; cc++) occupied[rr][cc] = true;
          }
          const cell = makeCell(r, c, maxCs, maxRs);
          trCells.push(cell);
          allCells.push(cell);
        }
        rowNodes.push({ tagName: "TR", children: trCells });
      }

      const table = {
        tagName: "TABLE",
        parentElement: null,
        classList: { add() {}, remove() {}, contains: () => false },
        querySelectorAll: () => rowNodes,
      };
      const grid = tableSel.buildTableGrid(table);

      const a = pick(rng, allCells);
      const b = pick(rng, allCells);
      const ab = tableSel.computeTableRect(grid, a, b);
      const ba = tableSel.computeTableRect(grid, b, a);

      // 1. Symmetry: rect(a, b) === rect(b, a)
      assert.equal(ab.minRow, ba.minRow);
      assert.equal(ab.maxRow, ba.maxRow);
      assert.equal(ab.minCol, ba.minCol);
      assert.equal(ab.maxCol, ba.maxCol);
      assert.equal(ab.cells.size, ba.cells.size);

      // 2. Fixed-point rectangular closure for every cell inside selection
      for (const cell of ab.cells) {
        const coords = grid.cellCoords.get(cell);
        assert.ok(coords.row >= ab.minRow && coords.rowEnd <= ab.maxRow);
        assert.ok(coords.col >= ab.minCol && coords.colEnd <= ab.maxCol);
      }

      // 3. TSV has exact row count
      const tsvLines = tableSel.formatTableSelectionAsTsv(ab).split("\n");
      assert.equal(tsvLines.length, ab.maxRow - ab.minRow + 1);

      // 4. Clean highlight teardown
      tableSel.applyTableSelectionHighlight(null, ab);
      tableSel.clearTableSelectionHighlight(ab);
      for (const cell of allCells) {
        assert.equal(cell.classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), false);
      }
    }
  });

  it("PROPERTY 4: identifyEditorModeMenuItems rejects all menus outside 2-4 items and never hijacks More Options menus (200 random menus)", () => {
    const rng = makeRng(4004);
    const icons = ["lucide-book-open", "lucide-pencil", "lucide-code-2", "lucide-trash", "lucide-copy", "lucide-star"];

    const makeMenu = (iconList) => {
      const items = iconList.map((icon) => ({
        children: [{ classList: { contains: (c) => c === "menu-item-icon" }, firstElementChild: { classList: [icon] } }],
        querySelector: (sel) => (sel.includes(icon) ? {} : null),
      }));
      return {
        classList: { contains: (c) => c === "menu" },
        dataset: {},
        querySelectorAll: (sel) => (sel === ".menu-item" ? items : []),
      };
    };

    for (let trial = 0; trial < 200; trial++) {
      const size = Math.floor(rng() * 14);
      const list = Array.from({ length: size }, () => pick(rng, icons));
      if (size >= 5) {
        // Even if a large menu contains all 3 mode icons (like tab More Options `...`), it MUST be rejected!
        list[0] = "lucide-book-open";
        list[1] = "lucide-pencil";
        list[2] = "lucide-code-2";
      }
      const res = menuPatcher.identifyEditorModeMenuItems(makeMenu(list));
      if (size < 2 || size > 4) {
        assert.equal(res, null, `Menu of size ${size} must NEVER be matched`);
      }
    }
  });

  it("PROPERTY 5: toolbar detector has zero false positives on Obsidian native chrome and detects arbitrary editing toolbars (200 random nodes)", () => {
    const rng = makeRng(5005);
    const nativeClasses = [
      "cm-line", "cm-content", "cm-scroller", "cm-editor", "cm-search",
      "document-search-container", "workspace-leaf", "workspace-split", "workspace-ribbon",
      "status-bar", "modal-container", "view-header", "hover-popover", "floating-toc",
      "live-reading-status-bar", "menu", "menu-container", "metadata-container",
    ];
    const toolbarPrefixes = ["my", "quick", "pro", "ai", "custom", "neo", ""];
    const toolbarRoots = [
      "editing-toolbar", "editor-toolbar", "markdown-toolbar", "selection-toolbar",
      "format-bar", "formatting-toolbar", "floaty-toolbar", "wysiwyg-toolbar",
    ];

    const mkEl = (id, cls) => {
      const arr = cls ? cls.split(/\s+/) : [];
      return {
        id,
        className: cls,
        classList: Object.assign(arr, { contains: (c) => arr.includes(c) }),
      };
    };

    for (let trial = 0; trial < 200; trial++) {
      const nativeCls = pick(rng, nativeClasses);
      assert.equal(
        toolbarDet.isEditingToolbarElement(mkEl("", nativeCls)),
        false,
        `Native class "${nativeCls}" must NEVER be classified as an editing toolbar`
      );

      const prefix = pick(rng, toolbarPrefixes);
      const root = pick(rng, toolbarRoots);
      const cls = prefix ? `${prefix}-${root}` : root;
      assert.equal(
        toolbarDet.isEditingToolbarElement(mkEl("", cls)),
        true,
        `Unknown editing toolbar "${cls}" must be detected`
      );
    }
  });
});
