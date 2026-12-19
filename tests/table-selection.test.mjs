import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { loadSourceModule } from "./test-helper.mjs";

class MiniOverlay {
  constructor() {
    this.className = "";
    this.parentElement = null;
    this.removed = false;
    this._props = new Map();
    this.style = {
      setProperty: (k, v) => this._props.set(k, v),
      getPropertyValue: (k) => this._props.get(k) ?? "",
    };
  }
  remove() {
    this.removed = true;
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }
}

class MiniCell {
  constructor(tag, text = "", { colSpan = 1, rowSpan = 1, rect = null } = {}) {
    this.tagName = tag.toUpperCase();
    this.textContent = text;
    this.colSpan = colSpan;
    this.rowSpan = rowSpan;
    this._rect = rect;
    this.children = [];
    this._classes = new Set();
    this.classList = {
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
      contains: (c) => this._classes.has(c),
    };
  }
  getBoundingClientRect() {
    return this._rect ?? { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

class MiniRow {
  constructor(cells) {
    this.tagName = "TR";
    this.children = cells;
  }
}

class MiniWrapper {
  constructor({ rect, scrollLeft = 0, scrollTop = 0 } = {}) {
    this.children = [];
    this.scrollLeft = scrollLeft;
    this.scrollTop = scrollTop;
    this.clientLeft = 0;
    this.clientTop = 0;
    this._rect = rect ?? { top: 100, left: 50, right: 350, bottom: 220, width: 300, height: 120 };
    this.ownerDocument = {
      createElement: () => new MiniOverlay(),
    };
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  getBoundingClientRect() {
    return this._rect;
  }
}

class MiniTable {
  constructor(rows, wrapper = null) {
    this.tagName = "TABLE";
    this._rows = rows;
    this.parentElement = wrapper;
    this._classes = new Set();
    this.classList = {
      add: (...cs) => cs.forEach((c) => this._classes.add(c)),
      remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
      contains: (c) => this._classes.has(c),
    };
  }
  closest(sel) {
    return sel === ".table-wrapper" ? this.parentElement : null;
  }
  querySelectorAll(sel) {
    return sel === "tr" ? this._rows : [];
  }
}

describe("Rectangular Table Column & Multi-Column Selection", () => {
  let tableSel;

  before(async () => {
    tableSel = await loadSourceModule("src/table-selection.ts");
  });

  function make3x3Table() {
    const wrapper = new MiniWrapper({
      rect: { top: 100, left: 50, right: 350, bottom: 220, width: 300, height: 120 },
      scrollLeft: 10,
      scrollTop: 0,
    });
    const mk = (tag, text, r, c) =>
      new MiniCell(tag, text, {
        rect: {
          top: 100 + r * 40,
          bottom: 140 + r * 40,
          left: 50 + c * 100,
          right: 150 + c * 100,
          width: 100,
          height: 40,
        },
      });
    const r0 = [mk("th", "H1", 0, 0), mk("th", "H2", 0, 1), mk("th", "H3", 0, 2)];
    const r1 = [mk("td", "A1", 1, 0), mk("td", "B1", 1, 1), mk("td", "C1", 1, 2)];
    const r2 = [mk("td", "A2", 2, 0), mk("td", "B2", 2, 1), mk("td", "C2", 2, 2)];
    const table = new MiniTable([new MiniRow(r0), new MiniRow(r1), new MiniRow(r2)], wrapper);
    return { wrapper, table, cells: [r0, r1, r2] };
  }

  it("selects a single vertical column with one continuous unbroken outer overlay", () => {
    const { wrapper, table, cells } = make3x3Table();
    const grid = tableSel.buildTableGrid(table);

    // Drag down Column 2: H2 -> B2
    const rect = tableSel.computeTableRect(grid, cells[0][1], cells[2][1]);
    assert.ok(rect);
    assert.equal(rect.minCol, 1);
    assert.equal(rect.maxCol, 1);
    assert.equal(rect.minRow, 0);
    assert.equal(rect.maxRow, 2);

    tableSel.applyTableSelectionHighlight(null, rect);

    assert.equal(cells[0][1].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), true);
    assert.equal(cells[1][1].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), true);
    assert.equal(cells[2][1].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), true);
    assert.equal(cells[0][0].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), false);
    assert.equal(cells[1][2].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), false);

    // Single continuous overlay spans all 3 rows of Column 2 (with wrapper scrollLeft accounted for)
    assert.ok(rect.overlayEl);
    assert.equal(rect.overlayEl.className, tableSel.TABLE_OVERLAY_CLASS);
    assert.equal(rect.overlayEl.style.getPropertyValue("--lr-rect-top"), "0px");
    assert.equal(rect.overlayEl.style.getPropertyValue("--lr-rect-left"), "110px");
    assert.equal(rect.overlayEl.style.getPropertyValue("--lr-rect-width"), "100px");
    assert.equal(rect.overlayEl.style.getPropertyValue("--lr-rect-height"), "120px");
    assert.equal(wrapper.children.length, 1);

    assert.equal(tableSel.formatTableSelectionAsTsv(rect), "H2\nB1\nB2");
  });

  it("reuses and updates the continuous overlay on drag resize and removes it cleanly on clear", () => {
    const { wrapper, table, cells } = make3x3Table();
    const grid = tableSel.buildTableGrid(table);

    // Drag from C2 up-left to B1 -> selects columns 1..2, rows 1..2
    const rect = tableSel.computeTableRect(grid, cells[2][2], cells[1][1]);
    assert.ok(rect);
    assert.equal(rect.cells.size, 4);
    assert.equal(tableSel.formatTableSelectionAsTsv(rect), "B1\tC1\nB2\tC2");

    tableSel.applyTableSelectionHighlight(null, rect);
    const firstOverlay = rect.overlayEl;
    assert.equal(firstOverlay.style.getPropertyValue("--lr-rect-top"), "40px");
    assert.equal(firstOverlay.style.getPropertyValue("--lr-rect-width"), "200px");
    assert.equal(firstOverlay.style.getPropertyValue("--lr-rect-height"), "80px");

    // Shrink to Column 3 only -> reuses same overlay DOM node and updates geometry
    const smaller = tableSel.computeTableRect(grid, cells[2][2], cells[1][2]);
    tableSel.applyTableSelectionHighlight(rect, smaller);
    assert.equal(smaller.overlayEl, firstOverlay);
    assert.equal(firstOverlay.style.getPropertyValue("--lr-rect-width"), "100px");
    assert.equal(cells[1][1].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), false);
    assert.equal(cells[1][2].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), true);

    tableSel.clearTableSelectionHighlight(smaller);
    assert.equal(cells[1][2].classList.contains(tableSel.TABLE_CELL_SELECTED_CLASS), false);
    assert.equal(firstOverlay.removed, true);
    assert.equal(wrapper.children.length, 0);
  });

  it("handles colSpan/rowSpan cells cleanly when computing visual column ranges and TSV", () => {
    const wide = new MiniCell("th", "Wide Header", { colSpan: 2 });
    const h3 = new MiniCell("th", "H3");
    const a1 = new MiniCell("td", "A1");
    const b1 = new MiniCell("td", "B1");
    const c1 = new MiniCell("td", "C1");
    const table = new MiniTable([new MiniRow([wide, h3]), new MiniRow([a1, b1, c1])]);

    const grid = tableSel.buildTableGrid(table);
    const rect = tableSel.computeTableRect(grid, wide, b1);
    assert.ok(rect);
    assert.equal(rect.minCol, 0);
    assert.equal(rect.maxCol, 1);
    assert.equal(tableSel.formatTableSelectionAsTsv(rect), "Wide Header\nA1\tB1");
  });
});
