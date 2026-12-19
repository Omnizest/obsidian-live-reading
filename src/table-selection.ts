export const TABLE_CELL_SELECTED_CLASS = "live-reading-cell-selected";
export const TABLE_OVERLAY_CLASS = "live-reading-table-selection-overlay";
export const TABLE_DRAGGING_CLASS = "live-reading-table-dragging";

export interface CellCoords {
  row: number;
  col: number;
  rowEnd: number;
  colEnd: number;
}

export interface TableGrid {
  table: HTMLTableElement;
  rows: Array<Array<HTMLTableCellElement | null>>;
  cellCoords: Map<HTMLTableCellElement, CellCoords>;
}

export interface TableRectSelection {
  table: HTMLTableElement;
  grid: TableGrid;
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
  cells: Set<HTMLTableCellElement>;
  overlayEl?: HTMLElement | null;
}

export function buildTableGrid(table: HTMLTableElement): TableGrid {
  const trList = table.querySelectorAll<HTMLTableRowElement>("tr");
  const rows: Array<Array<HTMLTableCellElement | null>> = [];
  const cellCoords = new Map<HTMLTableCellElement, CellCoords>();

  for (let r = 0; r < trList.length; r++) {
    if (!rows[r]) rows[r] = [];
    const children = trList[r].children;
    let c = 0;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.tagName !== "TD" && child.tagName !== "TH") continue;
      const cell = child as HTMLTableCellElement;
      while (rows[r][c] !== undefined) c++;

      const rowEnd = r + Math.max(1, Number(cell.rowSpan) || 1) - 1;
      const colEnd = c + Math.max(1, Number(cell.colSpan) || 1) - 1;
      cellCoords.set(cell, { row: r, col: c, rowEnd, colEnd });

      for (let rr = r; rr <= rowEnd; rr++) {
        if (!rows[rr]) rows[rr] = [];
        for (let cc = c; cc <= colEnd; cc++) rows[rr][cc] = cell;
      }
      c = colEnd + 1;
    }
  }
  return { table, rows, cellCoords };
}

/**
 * Computes the minimal closed rectangular bounding box containing `startCell` and `endCell`.
 * Runs fixed-point expansion under `colSpan`/`rowSpan` so no spanning cell ever overflows the box.
 */
export function computeTableRect(
  grid: TableGrid,
  startCell: HTMLTableCellElement,
  endCell: HTMLTableCellElement
): TableRectSelection | null {
  const start = grid.cellCoords.get(startCell);
  const end = grid.cellCoords.get(endCell);
  if (!start || !end) return null;

  let minRow = Math.min(start.row, end.row);
  let maxRow = Math.max(start.rowEnd, end.rowEnd);
  let minCol = Math.min(start.col, end.col);
  let maxCol = Math.max(start.colEnd, end.colEnd);

  // Fixed-point closure for merged cells (converges in 1 pass on standard tables).
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (let r = minRow; r <= maxRow; r++) {
      const rowArr = grid.rows[r];
      if (!rowArr) continue;
      for (let c = minCol; c <= maxCol; c++) {
        const cell = rowArr[c];
        if (!cell) continue;
        const coords = grid.cellCoords.get(cell);
        if (!coords) continue;
        if (coords.row < minRow) { minRow = coords.row; expanded = true; }
        if (coords.rowEnd > maxRow) { maxRow = coords.rowEnd; expanded = true; }
        if (coords.col < minCol) { minCol = coords.col; expanded = true; }
        if (coords.colEnd > maxCol) { maxCol = coords.colEnd; expanded = true; }
      }
    }
  }

  const cells = new Set<HTMLTableCellElement>();
  for (let r = minRow; r <= maxRow; r++) {
    const rowArr = grid.rows[r];
    if (!rowArr) continue;
    for (let c = minCol; c <= maxCol; c++) {
      const cell = rowArr[c];
      if (cell) cells.add(cell);
    }
  }

  return { table: grid.table, grid, minRow, maxRow, minCol, maxCol, cells };
}

/** O(1) overlay positioning using only the 4 corner cells (eliminates O(R*C) layout reads). */
function syncTableSelectionOverlay(
  prevSelection: TableRectSelection | null,
  nextSelection: TableRectSelection
): void {
  const { table, grid, minRow, maxRow, minCol, maxCol, cells } = nextSelection;
  const host =
    (typeof table.closest === "function" ? table.closest<HTMLElement>(".table-wrapper") : null) ??
    table.parentElement;

  let overlay = prevSelection?.overlayEl ?? null;
  if (!host || cells.size === 0 || typeof host.getBoundingClientRect !== "function") {
    overlay?.remove?.();
    nextSelection.overlayEl = null;
    return;
  }

  const corners = [
    grid.rows[minRow]?.[minCol],
    grid.rows[minRow]?.[maxCol],
    grid.rows[maxRow]?.[minCol],
    grid.rows[maxRow]?.[maxCol],
  ];

  let minTop = Infinity;
  let minLeft = Infinity;
  let maxBottom = -Infinity;
  let maxRight = -Infinity;
  let hasRect = false;

  for (let i = 0; i < 4; i++) {
    const cell = corners[i];
    if (!cell || typeof cell.getBoundingClientRect !== "function") continue;
    const r = cell.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    hasRect = true;
    if (r.top < minTop) minTop = r.top;
    if (r.left < minLeft) minLeft = r.left;
    if (r.bottom > maxBottom) maxBottom = r.bottom;
    if (r.right > maxRight) maxRight = r.right;
  }

  if (!hasRect) {
    overlay?.remove?.();
    nextSelection.overlayEl = null;
    return;
  }

  if (!overlay || overlay.parentElement !== host) {
    overlay?.remove?.();
    const doc = host.ownerDocument ?? activeDocument;
    if (!doc) return;
    overlay = doc.createElement("div");
    overlay.className = TABLE_OVERLAY_CLASS;
    host.appendChild(overlay);
  }

  const hostRect = host.getBoundingClientRect();
  const top = minTop - hostRect.top - (host.clientTop || 0) + (host.scrollTop || 0);
  const left = minLeft - hostRect.left - (host.clientLeft || 0) + (host.scrollLeft || 0);

  if (overlay.style?.setProperty) {
    overlay.style.setProperty("--lr-rect-top", `${top}px`);
    overlay.style.setProperty("--lr-rect-left", `${left}px`);
    overlay.style.setProperty("--lr-rect-width", `${maxRight - minLeft}px`);
    overlay.style.setProperty("--lr-rect-height", `${maxBottom - minTop}px`);
  }
  nextSelection.overlayEl = overlay;
}

export function applyTableSelectionHighlight(
  prevSelection: TableRectSelection | null,
  nextSelection: TableRectSelection
): void {
  const prevCells = prevSelection?.cells ?? null;
  const nextCells = nextSelection.cells;

  if (prevCells) {
    for (const cell of prevCells) {
      if (!nextCells.has(cell)) cell.classList.remove(TABLE_CELL_SELECTED_CLASS);
    }
  }
  for (const cell of nextCells) {
    if (!prevCells || !prevCells.has(cell)) cell.classList.add(TABLE_CELL_SELECTED_CLASS);
  }
  syncTableSelectionOverlay(prevSelection, nextSelection);
}

export function clearTableSelectionHighlight(selection: TableRectSelection | null): void {
  if (!selection) return;
  for (const cell of selection.cells) cell.classList.remove(TABLE_CELL_SELECTED_CLASS);
  selection.overlayEl?.remove?.();
  selection.overlayEl = null;
  selection.table.classList.remove(TABLE_DRAGGING_CLASS);
}

export function formatTableSelectionAsTsv(selection: TableRectSelection): string {
  const { grid, minRow, maxRow, minCol, maxCol } = selection;
  const lines: string[] = [];

  for (let r = minRow; r <= maxRow; r++) {
    const rowArr = grid.rows[r];
    if (!rowArr) continue;
    const cols: string[] = [];
    let lastCell: HTMLTableCellElement | null = null;
    for (let c = minCol; c <= maxCol; c++) {
      const cell = rowArr[c] ?? null;
      if (!cell) {
        cols.push("");
        lastCell = null;
      } else if (cell !== lastCell) {
        lastCell = cell;
        cols.push((cell.textContent ?? "").replace(/\r?\n+/g, " ").trim());
      }
    }
    lines.push(cols.join("\t"));
  }
  return lines.join("\n");
}
