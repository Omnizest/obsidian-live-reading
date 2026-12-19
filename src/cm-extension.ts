import {
  Annotation,
  EditorState,
  Extension,
  Prec,
  StateEffect,
  StateField,
  Text,
  Transaction,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export const setLiveReadingEffect = StateEffect.define<boolean>();
export const allowLiveReadingChange = Annotation.define<boolean>();
export const allowLiveReadingSelection = Annotation.define<boolean>();

const CONTENT_ATTR_READONLY: Record<string, string> = { contenteditable: "false" };
const EDITOR_ATTR_ACTIVE: Record<string, string> = { class: "live-reading-cm" };
const EMPTY_ATTRS: Record<string, string> = {};

export const liveReadingField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (let i = 0; i < tr.effects.length; i++) {
      const effect = tr.effects[i];
      if (effect.is(setLiveReadingEffect)) return effect.value;
    }
    return value;
  },
  provide: (field) => [
    EditorState.readOnly.from(field),
    // Keep CM6 editable=true while setting contenteditable="false" so CM6 DOMObserver stays idle
    // and never fights native browser drag selection.
    Prec.highest(EditorView.contentAttributes.from(field, (a) => (a ? CONTENT_ATTR_READONLY : EMPTY_ATTRS))),
    EditorView.editorAttributes.from(field, (a) => (a ? EDITOR_ATTR_ACTIVE : EMPTY_ATTRS)),
  ],
});

const liveReadingTransactionFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.startState.field(liveReadingField, false)) return tr;

  const effects = tr.effects;
  for (let i = 0; i < effects.length; i++) {
    if (effects[i].is(setLiveReadingEffect)) return tr;
  }

  if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) return [];

  if (tr.docChanged) {
    const isAllowed =
      tr.annotation(allowLiveReadingChange) === true ||
      tr.annotation(Transaction.remote) === true ||
      (tr.annotation(Transaction.addToHistory) === false && !tr.annotation(Transaction.userEvent));
    if (!isAllowed) return [];

    if (tr.selection && !tr.annotation(allowLiveReadingSelection)) {
      const annotations = [];
      if (tr.annotation(allowLiveReadingChange)) annotations.push(allowLiveReadingChange.of(true));
      if (tr.annotation(Transaction.remote)) annotations.push(Transaction.remote.of(true));
      if (tr.annotation(Transaction.addToHistory) === false) annotations.push(Transaction.addToHistory.of(false));
      return { changes: tr.changes, effects, annotations, scrollIntoView: false };
    }
    return tr;
  }

  if (tr.selection && !tr.annotation(allowLiveReadingSelection)) {
    if (tr.scrollIntoView) {
      const targetPos = Math.min(tr.selection.main.head, tr.newDoc.length);
      return { effects: [...effects, EditorView.scrollIntoView(targetPos, { y: "center" })], scrollIntoView: false };
    }
    return effects.length === 0 ? [] : { effects, scrollIntoView: false };
  }

  return tr;
});

export function createLiveReadingExtension(): Extension {
  return [liveReadingField, liveReadingTransactionFilter];
}

export interface SafeCursorResult {
  pos: number;
  hasSafePosition: boolean;
}

const SAFE_CURSOR_CACHE = new WeakMap<Text, SafeCursorResult>();
const INLINE_SYNTAX_LUT = new Uint8Array(128);
for (const ch of "*_`~=[]$<>#|\\") INLINE_SYNTAX_LUT[ch.charCodeAt(0)] = 1;
const BLOCK_LEAD_LUT = new Uint8Array(128);
for (const ch of "#>-*+|_`~$!<0123456789") BLOCK_LEAD_LUT[ch.charCodeAt(0)] = 1;

function firstNonSpaceIndex(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 13) return i;
  }
  return -1;
}

function isRestWhitespace(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 32 && c !== 9 && c !== 13) return false;
  }
  return true;
}

function isDelimLine(text: string, allowDots: boolean): boolean {
  if (text.length < 3) return false;
  const c0 = text.charCodeAt(0);
  return (
    (c0 === 45 || (allowDots && c0 === 46)) &&
    text.charCodeAt(1) === c0 &&
    text.charCodeAt(2) === c0 &&
    isRestWhitespace(text, 3)
  );
}

function skipQuotePrefix(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13 || c === 62) i++;
    else return i;
  }
  return -1;
}

function matchFenceAt(
  text: string,
  firstIdx: number
): { charCode: number; len: number; isPureClose: boolean } | null {
  const idx = text.charCodeAt(firstIdx) === 62 ? skipQuotePrefix(text, firstIdx) : firstIdx;
  if (idx === -1) return null;
  const ch = text.charCodeAt(idx);
  if (ch !== 96 && ch !== 126) return null;
  let count = 1;
  while (idx + count < text.length && text.charCodeAt(idx + count) === ch) count++;
  return count >= 3
    ? { charCode: ch, len: count, isPureClose: isRestWhitespace(text, idx + count) }
    : null;
}

function isMathDelimAt(text: string, firstIdx: number): boolean {
  const idx = text.charCodeAt(firstIdx) === 62 ? skipQuotePrefix(text, firstIdx) : firstIdx;
  return (
    idx !== -1 &&
    idx + 1 < text.length &&
    text.charCodeAt(idx) === 36 &&
    text.charCodeAt(idx + 1) === 36 &&
    isRestWhitespace(text, idx + 2)
  );
}

function isBlockSyntaxStart(text: string, idx: number): boolean {
  const len = text.length;
  const c0 = text.charCodeAt(idx);
  if (c0 === 35) {
    let k = idx + 1;
    while (k < len && k - idx < 6 && text.charCodeAt(k) === 35) k++;
    return k < len && (text.charCodeAt(k) === 32 || text.charCodeAt(k) === 9);
  }
  if (c0 === 62 || c0 === 124) return true;
  if (c0 === 45 || c0 === 42 || c0 === 43) {
    if (idx + 1 < len && (text.charCodeAt(idx + 1) === 32 || text.charCodeAt(idx + 1) === 9)) return true;
    if (c0 === 45 || c0 === 42) {
      let k = idx + 1;
      while (k < len && text.charCodeAt(k) === c0) k++;
      return k - idx >= 3 && isRestWhitespace(text, k);
    }
    return false;
  }
  if (c0 === 95) {
    let k = idx + 1;
    while (k < len && text.charCodeAt(k) === 95) k++;
    return k - idx >= 3 && isRestWhitespace(text, k);
  }
  if (c0 >= 48 && c0 <= 57) {
    let k = idx + 1;
    while (k < len && text.charCodeAt(k) >= 48 && text.charCodeAt(k) <= 57) k++;
    return (
      k + 1 < len &&
      (text.charCodeAt(k) === 46 || text.charCodeAt(k) === 41) &&
      (text.charCodeAt(k + 1) === 32 || text.charCodeAt(k + 1) === 9)
    );
  }
  if (c0 === 96 || c0 === 126) return idx + 2 < len && text.charCodeAt(idx + 1) === c0 && text.charCodeAt(idx + 2) === c0;
  if (c0 === 36) return idx + 1 < len && text.charCodeAt(idx + 1) === 36;
  if (c0 === 33) return idx + 1 < len && text.charCodeAt(idx + 1) === 91;
  if (c0 === 60 && idx + 1 < len) {
    const c1 = text.charCodeAt(idx + 1);
    return (c1 >= 65 && c1 <= 90) || (c1 >= 97 && c1 <= 122);
  }
  return false;
}

function findPlainCharIndex(text: string): number {
  const len = text.length;
  let firstSyntax = -1;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c < 128 && INLINE_SYNTAX_LUT[c] === 1) { firstSyntax = i; break; }
  }
  if (firstSyntax === -1) return len;
  if (firstSyntax >= 3) return 1;

  // Treat contiguous delimiter runs (e.g. `**`, `~~`, `==`, `[[`) as a single toggle so
  // positions inside `**bold**` are never mistaken for plain text.
  let insideInline = false;
  let plainRun = 0;
  for (let i = 0; i < len; i++) {
    const c = text.charCodeAt(i);
    if (c < 128 && INLINE_SYNTAX_LUT[c] === 1) {
      while (i + 1 < len) {
        const next = text.charCodeAt(i + 1);
        if (next < 128 && INLINE_SYNTAX_LUT[next] === 1) i++;
        else break;
      }
      insideInline = !insideInline;
      plainRun = 0;
      continue;
    }
    if (!insideInline && ++plainRun >= 3) return i - 1;
  }
  return -1;
}

export function findSafeCursorPosition(doc: Text): SafeCursorResult {
  const cached = SAFE_CURSOR_CACHE.get(doc);
  if (cached !== undefined) return cached;

  if (doc.length === 0) {
    const res: SafeCursorResult = { pos: 0, hasSafePosition: true };
    SAFE_CURSOR_CACHE.set(doc, res);
    return res;
  }

  let startLine = 1;
  let lineFrom = 0;
  const totalLines = doc.lines;

  if (totalLines >= 2) {
    const first = doc.line(1);
    if (isDelimLine(first.text, false)) {
      const fmIter = doc.iterLines(2);
      let fmLineNo = 2;
      let fmOffset = first.to + 1;
      while (!fmIter.next().done) {
        const text = fmIter.value;
        if (isDelimLine(text, true)) {
          startLine = fmLineNo + 1;
          lineFrom = fmOffset + text.length + 1;
          break;
        }
        fmOffset += text.length + 1;
        fmLineNo++;
      }
    }
  }

  let fenceCharCode = 0;
  let fenceLen = 0;
  let inMath = false;
  let plainFallback = -1;
  let nonWidgetFallback = -1;
  let startLineEnd = -1;

  if (startLine <= totalLines) {
    const iter = doc.iterLines(startLine);
    while (!iter.next().done) {
      const text = iter.value;
      const lineTo = lineFrom + text.length;
      if (startLineEnd === -1) startLineEnd = lineTo;

      const firstIdx = firstNonSpaceIndex(text);
      if (firstIdx === -1) {
        if (fenceCharCode === 0 && !inMath) {
          const res: SafeCursorResult = { pos: lineFrom, hasSafePosition: true };
          SAFE_CURSOR_CACHE.set(doc, res);
          return res;
        }
        lineFrom = lineTo + 1;
        continue;
      }

      const lead = text.charCodeAt(firstIdx);
      if (lead === 96 || lead === 126 || lead === 62) {
        const fence = matchFenceAt(text, firstIdx);
        if (fence) {
          if (fenceCharCode === 0) {
            fenceCharCode = fence.charCode;
            fenceLen = fence.len;
            lineFrom = lineTo + 1;
            continue;
          }
          // CommonMark: closing fence must not have trailing non-whitespace info characters.
          if (fenceCharCode === fence.charCode && fence.len >= fenceLen && fence.isPureClose) {
            fenceCharCode = 0;
            fenceLen = 0;
            lineFrom = lineTo + 1;
            continue;
          }
        }
      }
      if (fenceCharCode !== 0) { lineFrom = lineTo + 1; continue; }

      if ((lead === 36 || lead === 62) && isMathDelimAt(text, firstIdx)) {
        inMath = !inMath;
        lineFrom = lineTo + 1;
        continue;
      }
      if (inMath) { lineFrom = lineTo + 1; continue; }

      if (plainFallback === -1) {
        if (!(lead < 128 && BLOCK_LEAD_LUT[lead] === 1) || !isBlockSyntaxStart(text, firstIdx)) {
          const safeIdx = findPlainCharIndex(text);
          if (safeIdx !== -1) plainFallback = lineFrom + safeIdx;
        }
      }

      if (nonWidgetFallback === -1) {
        const isWidget =
          lead === 62 ||
          lead === 124 ||
          (lead === 33 && text.charCodeAt(firstIdx + 1) === 91) ||
          (lead === 36 && text.charCodeAt(firstIdx + 1) === 36);
        if (!isWidget) nonWidgetFallback = lineTo;
      }

      lineFrom = lineTo + 1;
    }
  }

  const res: SafeCursorResult =
    plainFallback !== -1
      ? { pos: plainFallback, hasSafePosition: true }
      : nonWidgetFallback !== -1
        ? { pos: nonWidgetFallback, hasSafePosition: false }
        : { pos: startLineEnd !== -1 ? startLineEnd : doc.length, hasSafePosition: false };

  SAFE_CURSOR_CACHE.set(doc, res);
  return res;
}

export function isEditorInLiveReading(cmView: EditorView): boolean {
  return cmView.state.field(liveReadingField, false) === true;
}

function restoreScroll(el: HTMLElement, top: number, left: number): void {
  el.scrollTop = top;
  el.scrollLeft = left;
  (el.ownerDocument?.defaultView ?? window).requestAnimationFrame(() => {
    if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
    if (Math.abs(el.scrollLeft - left) > 1) el.scrollLeft = left;
  });
}

export function setEditorLiveReading(
  cmView: EditorView,
  enabled: boolean,
  restoreSelection?: { anchor: number; head: number },
  focusEditor = false
): { hasSafePosition: boolean } {
  const { scrollDOM } = cmView;
  const savedTop = scrollDOM.scrollTop;
  const savedLeft = scrollDOM.scrollLeft;

  if (enabled) {
    const { pos, hasSafePosition } = findSafeCursorPosition(cmView.state.doc);
    cmView.dispatch({
      effects: setLiveReadingEffect.of(true),
      selection: { anchor: pos, head: pos },
      annotations: [allowLiveReadingSelection.of(true)],
      scrollIntoView: false,
    });
    if (cmView.contentDOM.ownerDocument?.activeElement === cmView.contentDOM) {
      cmView.contentDOM.blur();
    }
    restoreScroll(scrollDOM, savedTop, savedLeft);
    return { hasSafePosition };
  }

  const docLen = cmView.state.doc.length;
  let targetSel: { anchor: number; head: number } | undefined;
  if (restoreSelection) {
    const anchor = Math.max(0, Math.min(restoreSelection.anchor, docLen));
    const head = Math.max(0, Math.min(restoreSelection.head, docLen));
    const { from, to } = cmView.viewport;
    if (focusEditor || (head >= from && head <= to)) {
      targetSel = { anchor, head };
    } else {
      const safePos = Math.min(cmView.lineBlockAtHeight(savedTop + 24).from, docLen);
      targetSel = { anchor: safePos, head: safePos };
    }
  }

  cmView.dispatch({
    effects: setLiveReadingEffect.of(false),
    ...(targetSel ? { selection: targetSel } : {}),
    annotations: [allowLiveReadingSelection.of(true)],
    scrollIntoView: false,
  });

  if (focusEditor && typeof cmView.focus === "function") {
    cmView.focus();
    const win = cmView.contentDOM.ownerDocument?.defaultView ?? window;
    win.requestAnimationFrame(() => {
      if (cmView.contentDOM.isConnected && !isEditorInLiveReading(cmView)) {
        cmView.focus();
        if (Math.abs(scrollDOM.scrollTop - savedTop) > 1) scrollDOM.scrollTop = savedTop;
        if (Math.abs(scrollDOM.scrollLeft - savedLeft) > 1) scrollDOM.scrollLeft = savedLeft;
      }
    });
  }

  restoreScroll(scrollDOM, savedTop, savedLeft);
  return { hasSafePosition: true };
}

const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([^\]]?)(\])/;

export function toggleTaskAtLine(cmView: EditorView, lineNumber: number): string | null {
  if (lineNumber < 1 || lineNumber > cmView.state.doc.lines) return null;
  const line = cmView.state.doc.line(lineNumber);
  const match = TASK_LINE_RE.exec(line.text);
  if (!match) return null;

  const from = line.from + match[1].length;
  const current = match[2];
  const next = current === " " || current === "" ? "x" : " ";
  const { scrollDOM } = cmView;
  const savedTop = scrollDOM.scrollTop;
  const savedLeft = scrollDOM.scrollLeft;

  cmView.dispatch({
    changes: { from, to: from + current.length, insert: next },
    annotations: [allowLiveReadingChange.of(true)],
    scrollIntoView: false,
  });
  restoreScroll(scrollDOM, savedTop, savedLeft);
  return next;
}

export function toggleTaskInBlock(
  cmView: EditorView,
  startLineNumber: number,
  checkboxIndexInBlock: number
): string | null {
  const doc = cmView.state.doc;
  let seen = 0;
  for (let lineNo = Math.max(1, startLineNumber); lineNo <= doc.lines; lineNo++) {
    const text = doc.line(lineNo).text;
    if (lineNo > startLineNumber) {
      const idx = firstNonSpaceIndex(text);
      if (idx === -1 || text.charCodeAt(idx) !== 62) break;
    }
    if (TASK_LINE_RE.test(text)) {
      if (seen === checkboxIndexInBlock) return toggleTaskAtLine(cmView, lineNo);
      seen++;
    }
  }
  return null;
}

export function findFootnoteDefinitionPos(doc: Text, footnoteId: string): number | null {
  const prefix = `[^${footnoteId}]:`;
  const iter = doc.iterLines();
  let lineFrom = 0;
  while (!iter.next().done) {
    const text = iter.value;
    if (text.length >= prefix.length) {
      const idx = firstNonSpaceIndex(text);
      if (idx !== -1 && text.charCodeAt(idx) === 91 && text.startsWith(prefix, idx)) return lineFrom;
    }
    lineFrom += text.length + 1;
  }
  return null;
}

export function findFootnoteReferencePos(doc: Text, footnoteId: string): number | null {
  const token = `[^${footnoteId}]`;
  const tokenLen = token.length;
  const defPrefix = `${token}:`;
  const iter = doc.iterLines();
  let lineFrom = 0;
  while (!iter.next().done) {
    const text = iter.value;
    if (text.length >= tokenLen) {
      const firstHit = text.indexOf(token);
      if (firstHit !== -1) {
        const idx = firstNonSpaceIndex(text);
        if (idx === -1 || !text.startsWith(defPrefix, idx)) {
          let searchFrom = firstHit;
          while (searchFrom < text.length) {
            const found = searchFrom === firstHit ? firstHit : text.indexOf(token, searchFrom);
            if (found === -1) break;
            if (text.charCodeAt(found + tokenLen) !== 58) return lineFrom + found;
            searchFrom = found + tokenLen;
          }
        }
      }
    }
    lineFrom += text.length + 1;
  }
  return null;
}

export function scrollEditorToPos(cmView: EditorView, pos: number): void {
  const clamped = Math.max(0, Math.min(pos, cmView.state.doc.length));
  cmView.dispatch({ effects: EditorView.scrollIntoView(clamped, { y: "center" }), scrollIntoView: false });
}
