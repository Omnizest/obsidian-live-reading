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

/** Toggle Live Reading mode on a specific CodeMirror 6 EditorView. */
export const setLiveReadingEffect = StateEffect.define<boolean>();

/** Marks an intentional programmatic document edit allowed during Live Reading (e.g., checkbox toggle). */
export const allowLiveReadingChange = Annotation.define<boolean>();

/** Marks an intentional selection move performed by Live Reading itself (parking or restoring cursor). */
export const allowLiveReadingSelection = Annotation.define<boolean>();

const CONTENT_ATTR_READONLY: Record<string, string> = {
  contenteditable: "false",
};
const EDITOR_ATTR_ACTIVE: Record<string, string> = {
  class: "live-reading-cm",
};
const EMPTY_ATTRS: Record<string, string> = {};

/** Per-editor state tracking whether Live Reading is active. */
export const liveReadingField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    const effects = tr.effects;
    for (let i = 0; i < effects.length; i++) {
      const effect = effects[i];
      if (effect.is(setLiveReadingEffect)) {
        return effect.value;
      }
    }
    return value;
  },
  provide: (field) => [
    EditorState.readOnly.from(field),
    // Keep CM6's `editable` facet `true` while setting `contenteditable="false"` on `.cm-content`
    // via `contentAttributes`. This keeps `.cm-content` strictly non-editable/unfocused while
    // ensuring CM6's DOMObserver & DocView.updateSelection never fight native browser text selection.
    Prec.highest(
      EditorView.contentAttributes.from(field, (active) =>
        active ? CONTENT_ATTR_READONLY : EMPTY_ATTRS
      )
    ),
    EditorView.editorAttributes.from(field, (active) =>
      active ? EDITOR_ATTR_ACTIVE : EMPTY_ATTRS
    ),
  ],
});

/**
 * Transaction filter that:
 * 1. Fast-paths out in O(1) when Live Reading is not active (zero overhead in Editing Mode).
 * 2. Prevents user-initiated document edits, undo/redo, and unintended mutations while active.
 * 3. Allows remote/file-sync edits and explicit checkbox toggles (`allowLiveReadingChange`).
 * 4. Blocks cursor/selection jumps from revealing Markdown syntax while preserving fold/search effects.
 */
const liveReadingTransactionFilter = EditorState.transactionFilter.of((tr) => {
  // O(1) fast path: when not in Live Reading, allow everything (including entering Live Reading).
  if (!tr.startState.field(liveReadingField, false)) {
    return tr;
  }

  // Always allow transitions toggling Live Reading on or off.
  const effects = tr.effects;
  for (let i = 0; i < effects.length; i++) {
    if (effects[i].is(setLiveReadingEffect)) {
      return tr;
    }
  }

  // Block undo/redo while in Live Reading.
  if (tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
    return [];
  }

  // Handle document mutations.
  if (tr.docChanged) {
    const isAllowed =
      tr.annotation(allowLiveReadingChange) === true ||
      tr.annotation(Transaction.remote) === true ||
      (tr.annotation(Transaction.addToHistory) === false &&
        !tr.annotation(Transaction.userEvent));

    if (!isAllowed) {
      return [];
    }

    // If an allowed remote/sync edit also tries to move selection without our permission,
    // strip the selection override so Markdown syntax does not suddenly unfold.
    if (tr.selection && !tr.annotation(allowLiveReadingSelection)) {
      const annotations = [];
      if (tr.annotation(allowLiveReadingChange)) {
        annotations.push(allowLiveReadingChange.of(true));
      }
      if (tr.annotation(Transaction.remote)) {
        annotations.push(Transaction.remote.of(true));
      }
      if (tr.annotation(Transaction.addToHistory) === false) {
        annotations.push(Transaction.addToHistory.of(false));
      }
      return {
        changes: tr.changes,
        effects,
        annotations,
        scrollIntoView: false,
      };
    }

    return tr;
  }

  // Handle pure selection / cursor movement transactions.
  if (tr.selection && !tr.annotation(allowLiveReadingSelection)) {
    // Convert Outline / Search / #heading scrollIntoView jumps into pure scroll effects
    // WITHOUT moving CM6's cursor onto syntax.
    if (tr.scrollIntoView) {
      const targetPos = Math.min(tr.selection.main.head, tr.newDoc.length);
      return {
        effects: [
          ...effects,
          EditorView.scrollIntoView(targetPos, { y: "center" }),
        ],
        scrollIntoView: false,
      };
    }

    if (effects.length === 0) {
      return [];
    }

    // Preserve effects (such as folding or search highlights) without moving CM6 cursor onto syntax.
    return {
      effects,
      scrollIntoView: false,
    };
  }

  return tr;
});

/**
 * Combined CodeMirror 6 extension registered with Obsidian via `registerEditorExtension`.
 */
export function createLiveReadingExtension(): Extension {
  return [liveReadingField, liveReadingTransactionFilter];
}

export interface SafeCursorResult {
  pos: number;
  hasSafePosition: boolean;
}

// Cache safe cursor results per immutable CM6 `Text` instance (O(1) ~50ns on repeated calls).
const SAFE_CURSOR_CACHE = new WeakMap<Text, SafeCursorResult>();

// 128-byte ASCII lookup table for inline syntax characters (avoids Set hashing & string allocations).
const INLINE_SYNTAX_LUT = new Uint8Array(128);
for (const ch of "*_`~=[]$<>#|\\") {
  INLINE_SYNTAX_LUT[ch.charCodeAt(0)] = 1;
}

// Fast-check table for characters that can begin a Markdown block/fence/math construct.
const BLOCK_LEAD_LUT = new Uint8Array(128);
for (const ch of "#>-*+|_`~$!<0123456789") {
  BLOCK_LEAD_LUT[ch.charCodeAt(0)] = 1;
}

function firstNonSpaceIndex(text: string): number {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 13) {
      return i;
    }
  }
  return -1;
}

function isRestWhitespace(text: string, from: number): boolean {
  const len = text.length;
  for (let i = from; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 13) {
      return false;
    }
  }
  return true;
}

function isFrontmatterOpen(text: string): boolean {
  return (
    text.length >= 3 &&
    text.charCodeAt(0) === 45 &&
    text.charCodeAt(1) === 45 &&
    text.charCodeAt(2) === 45 &&
    isRestWhitespace(text, 3)
  );
}

function isFrontmatterClose(text: string): boolean {
  if (text.length < 3) return false;
  const c0 = text.charCodeAt(0);
  return (
    (c0 === 45 || c0 === 46) &&
    text.charCodeAt(1) === c0 &&
    text.charCodeAt(2) === c0 &&
    isRestWhitespace(text, 3)
  );
}

/** Skips leading whitespace and optional blockquote prefixes (`> `). Returns index or -1 if blank. */
function skipQuotePrefix(text: string, start: number): number {
  const len = text.length;
  let i = start;
  while (i < len) {
    const code = text.charCodeAt(i);
    if (code === 32 || code === 9 || code === 13) {
      i++;
    } else if (code === 62) {
      i++;
    } else {
      return i;
    }
  }
  return -1;
}

/** Returns fence marker length (>= 3) if `text` starts a ``` or ~~~ fence after optional `> `, else 0. */
function matchFenceAt(text: string, firstIdx: number): { charCode: number; len: number } | null {
  const idx = text.charCodeAt(firstIdx) === 62 ? skipQuotePrefix(text, firstIdx) : firstIdx;
  if (idx === -1) return null;
  const ch = text.charCodeAt(idx);
  if (ch !== 96 && ch !== 126) return null;
  let count = 1;
  const n = text.length;
  while (idx + count < n && text.charCodeAt(idx + count) === ch) {
    count++;
  }
  return count >= 3 ? { charCode: ch, len: count } : null;
}

/** Returns true if `text` is a standalone `$$` math delimiter (optionally inside blockquotes). */
function isMathDelimAt(text: string, firstIdx: number): boolean {
  const idx = text.charCodeAt(firstIdx) === 62 ? skipQuotePrefix(text, firstIdx) : firstIdx;
  if (idx === -1) return false;
  return (
    idx + 1 < text.length &&
    text.charCodeAt(idx) === 36 &&
    text.charCodeAt(idx + 1) === 36 &&
    isRestWhitespace(text, idx + 2)
  );
}

/** Pure charCode check equivalent to BLOCK_SYNTAX_START_RE (zero RegExp execution). */
function isBlockSyntaxStart(text: string, idx: number): boolean {
  const len = text.length;
  const c0 = text.charCodeAt(idx);

  // Heading: #{1,6}\s
  if (c0 === 35) {
    let k = idx + 1;
    while (k < len && k - idx < 6 && text.charCodeAt(k) === 35) k++;
    if (k < len) {
      const next = text.charCodeAt(k);
      return next === 32 || next === 9;
    }
    return false;
  }
  // Blockquote `>` or Table `|`
  if (c0 === 62 || c0 === 124) return true;
  // Unordered list `[-*+]\s` or horizontal rules `---`, `***`, `___`
  if (c0 === 45 || c0 === 42 || c0 === 43) {
    if (idx + 1 < len) {
      const c1 = text.charCodeAt(idx + 1);
      if (c1 === 32 || c1 === 9) return true;
    }
    if (c0 === 45 || c0 === 42) {
      let k = idx + 1;
      while (k < len && text.charCodeAt(k) === c0) k++;
      if (k - idx >= 3 && isRestWhitespace(text, k)) return true;
    }
    return false;
  }
  // Horizontal rule `___+`
  if (c0 === 95) {
    let k = idx + 1;
    while (k < len && text.charCodeAt(k) === 95) k++;
    return k - idx >= 3 && isRestWhitespace(text, k);
  }
  // Ordered list `\d+[.)]\s`
  if (c0 >= 48 && c0 <= 57) {
    let k = idx + 1;
    while (k < len) {
      const ck = text.charCodeAt(k);
      if (ck >= 48 && ck <= 57) {
        k++;
      } else {
        if ((ck === 46 || ck === 41) && k + 1 < len) {
          const after = text.charCodeAt(k + 1);
          return after === 32 || after === 9;
        }
        return false;
      }
    }
    return false;
  }
  // Code fences ``` / ~~~
  if (c0 === 96 || c0 === 126) {
    return (
      idx + 2 < len &&
      text.charCodeAt(idx + 1) === c0 &&
      text.charCodeAt(idx + 2) === c0
    );
  }
  // Math block `$$`
  if (c0 === 36) {
    return idx + 1 < len && text.charCodeAt(idx + 1) === 36;
  }
  // Embed `![[` or image `![`
  if (c0 === 33) {
    return idx + 1 < len && text.charCodeAt(idx + 1) === 91;
  }
  // HTML block `<[a-zA-Z]`
  if (c0 === 60 && idx + 1 < len) {
    const c1 = text.charCodeAt(idx + 1);
    return (c1 >= 65 && c1 <= 90) || (c1 >= 97 && c1 <= 122);
  }
  return false;
}

/**
 * Finds a cursor position in the document where Obsidian's Live Preview will NOT unfold
 * any Markdown syntax (headings, bold, links, tables, callouts, math, code blocks, embeds).
 *
 * Uses O(1) WeakMap caching per immutable CM6 `Text` and zero-allocation `doc.iterLines()`
 * streaming with pure charCode parsing on cache miss.
 *
 * Priority:
 * 1. Any blank line outside YAML frontmatter, fenced code blocks, and $$ math blocks.
 * 2. A plain character position on a plain paragraph line away from inline syntax delimiters.
 * 3. Fallback: end of a non-widget line (caller adds CSS fallback class to hide stray markers).
 */
export function findSafeCursorPosition(doc: Text): SafeCursorResult {
  const cached = SAFE_CURSOR_CACHE.get(doc);
  if (cached !== undefined) {
    return cached;
  }

  if (doc.length === 0) {
    const res: SafeCursorResult = { pos: 0, hasSafePosition: true };
    SAFE_CURSOR_CACHE.set(doc, res);
    return res;
  }

  let startLine = 1;
  let lineFrom = 0;
  const totalLines = doc.lines;

  // Skip YAML frontmatter if present at the top of the document.
  if (totalLines >= 2) {
    const firstLine = doc.line(1);
    if (isFrontmatterOpen(firstLine.text)) {
      const fmIter = doc.iterLines(2);
      let fmLineNo = 2;
      let fmOffset = firstLine.to + 1;
      while (!fmIter.next().done) {
        const text = fmIter.value;
        if (isFrontmatterClose(text)) {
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
  let inMathBlock = false;

  let plainTextFallback = -1;
  let nonWidgetFallback = -1;
  let startLineEnd = -1;

  if (startLine <= totalLines) {
    const iter = doc.iterLines(startLine);
    while (!iter.next().done) {
      const text = iter.value;
      const lineTo = lineFrom + text.length;
      if (startLineEnd === -1) {
        startLineEnd = lineTo;
      }

      const firstIdx = firstNonSpaceIndex(text);

      // Fast path for blank lines: never a fence or math delimiter.
      if (firstIdx === -1) {
        if (fenceCharCode === 0 && !inMathBlock) {
          const res: SafeCursorResult = { pos: lineFrom, hasSafePosition: true };
          SAFE_CURSOR_CACHE.set(doc, res);
          return res;
        }
        lineFrom = lineTo + 1;
        continue;
      }

      const leadCode = text.charCodeAt(firstIdx);

      // Only check fences when the first non-space char is `, ~, or >.
      if (leadCode === 96 || leadCode === 126 || leadCode === 62) {
        const fence = matchFenceAt(text, firstIdx);
        if (fence) {
          if (fenceCharCode === 0) {
            fenceCharCode = fence.charCode;
            fenceLen = fence.len;
            lineFrom = lineTo + 1;
            continue;
          } else if (fenceCharCode === fence.charCode && fence.len >= fenceLen) {
            fenceCharCode = 0;
            fenceLen = 0;
            lineFrom = lineTo + 1;
            continue;
          }
        }
      }

      if (fenceCharCode !== 0) {
        lineFrom = lineTo + 1;
        continue;
      }

      if ((leadCode === 36 || leadCode === 62) && isMathDelimAt(text, firstIdx)) {
        inMathBlock = !inMathBlock;
        lineFrom = lineTo + 1;
        continue;
      }

      if (inMathBlock) {
        lineFrom = lineTo + 1;
        continue;
      }

      // Priority 2: Plain paragraph line with a safe interior character position.
      if (plainTextFallback === -1) {
        const mightBeBlock = leadCode < 128 && BLOCK_LEAD_LUT[leadCode] === 1;
        if (!mightBeBlock || !isBlockSyntaxStart(text, firstIdx)) {
          const safeIdx = findPlainCharIndex(text);
          if (safeIdx !== -1) {
            plainTextFallback = lineFrom + safeIdx;
          }
        }
      }

      // Priority 3: Track a heading or plain line (avoiding tables/callouts/embeds/math) as last resort.
      if (nonWidgetFallback === -1) {
        const isWidgetLine =
          leadCode === 62 || // '>'
          leadCode === 124 || // '|'
          (leadCode === 33 && text.charCodeAt(firstIdx + 1) === 91) || // '![[' or '!['
          (leadCode === 36 && text.charCodeAt(firstIdx + 1) === 36); // '$$'
        if (!isWidgetLine) {
          nonWidgetFallback = lineTo;
        }
      }

      lineFrom = lineTo + 1;
    }
  }

  let res: SafeCursorResult;
  if (plainTextFallback !== -1) {
    res = { pos: plainTextFallback, hasSafePosition: true };
  } else if (nonWidgetFallback !== -1) {
    res = { pos: nonWidgetFallback, hasSafePosition: false };
  } else {
    // Document only contains frontmatter or a single block widget with no blank lines.
    const fallbackPos = startLineEnd !== -1 ? startLineEnd : doc.length;
    res = { pos: fallbackPos, hasSafePosition: false };
  }

  SAFE_CURSOR_CACHE.set(doc, res);
  return res;
}

function findPlainCharIndex(text: string): number {
  const len = text.length;
  let firstSyntax = -1;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code < 128 && INLINE_SYNTAX_LUT[code] === 1) {
      firstSyntax = i;
      break;
    }
  }
  if (firstSyntax === -1) {
    return len;
  }

  // Fast path: if at least 3 plain chars precede the first syntax delimiter, pick inside them.
  if (firstSyntax >= 3) {
    return 1;
  }

  // Otherwise look for a run of 3+ plain characters outside brackets/backticks/asterisks.
  let insideInline = false;
  let plainRun = 0;
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (code < 128 && INLINE_SYNTAX_LUT[code] === 1) {
      insideInline = !insideInline;
      plainRun = 0;
      continue;
    }
    if (!insideInline) {
      plainRun++;
      if (plainRun >= 3) {
        return i - 1;
      }
    }
  }

  return -1;
}

/**
 * Checks whether a given CodeMirror EditorView is currently in Live Reading mode.
 */
export function isEditorInLiveReading(cmView: EditorView): boolean {
  return cmView.state.field(liveReadingField, false) === true;
}

/**
 * Activates or deactivates Live Reading on a CodeMirror 6 EditorView while preserving scrollTop.
 * Returns whether a completely safe (syntax-free) cursor position was available.
 */
export function setEditorLiveReading(
  cmView: EditorView,
  enabled: boolean,
  restoreSelection?: { anchor: number; head: number }
): { hasSafePosition: boolean } {
  const scrollDOM = cmView.scrollDOM;
  const savedScrollTop = scrollDOM.scrollTop;
  const savedScrollLeft = scrollDOM.scrollLeft;

  if (enabled) {
    const { pos, hasSafePosition } = findSafeCursorPosition(cmView.state.doc);

    cmView.dispatch({
      effects: setLiveReadingEffect.of(true),
      selection: { anchor: pos, head: pos },
      annotations: [allowLiveReadingSelection.of(true)],
      scrollIntoView: false,
    });

    // Blur contentDOM so CM6 hasFocus becomes false and never fights native browser selection.
    const doc = cmView.contentDOM.ownerDocument;
    if (doc && cmView.contentDOM === doc.activeElement) {
      cmView.contentDOM.blur();
    }

    restoreScroll(scrollDOM, savedScrollTop, savedScrollLeft);
    return { hasSafePosition };
  } else {
    const docLen = cmView.state.doc.length;
    let targetSel: { anchor: number; head: number } | undefined;

    if (restoreSelection) {
      const clampedAnchor = Math.min(restoreSelection.anchor, docLen);
      const clampedHead = Math.min(restoreSelection.head, docLen);
      // Only restore the saved selection if it is still within or near the visible viewport;
      // otherwise place cursor on the top visible line so exiting Live Reading never jumps scroll!
      const { from, to } = cmView.viewport;
      if (clampedHead >= from && clampedHead <= to) {
        targetSel = { anchor: clampedAnchor, head: clampedHead };
      } else {
        const visibleBlock = cmView.lineBlockAtHeight(savedScrollTop + 24);
        const safePos = Math.min(visibleBlock.from, docLen);
        targetSel = { anchor: safePos, head: safePos };
      }
    }

    cmView.dispatch({
      effects: setLiveReadingEffect.of(false),
      ...(targetSel ? { selection: targetSel } : {}),
      annotations: [allowLiveReadingSelection.of(true)],
      scrollIntoView: false,
    });

    restoreScroll(scrollDOM, savedScrollTop, savedScrollLeft);
    return { hasSafePosition: true };
  }
}

function restoreScroll(el: HTMLElement, top: number, left: number): void {
  el.scrollTop = top;
  el.scrollLeft = left;
  const win = el.ownerDocument?.defaultView ?? window;
  win.requestAnimationFrame(() => {
    if (Math.abs(el.scrollTop - top) > 1) {
      el.scrollTop = top;
    }
    if (Math.abs(el.scrollLeft - left) > 1) {
      el.scrollLeft = left;
    }
  });
}

const TASK_LINE_RE = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([^\]]?)(\])/;

/**
 * Toggles a Markdown task checkbox on the given 1-based line number without moving the cursor
 * or revealing Markdown syntax. Returns the new task character ("x" or " "), or null if not a task line.
 */
export function toggleTaskAtLine(
  cmView: EditorView,
  lineNumber: number
): string | null {
  if (lineNumber < 1 || lineNumber > cmView.state.doc.lines) {
    return null;
  }

  const line = cmView.state.doc.line(lineNumber);
  const match = TASK_LINE_RE.exec(line.text);
  if (!match) {
    return null;
  }

  const from = line.from + match[1].length;
  const current = match[2];
  const to = from + current.length;
  const next = current === " " || current === "" ? "x" : " ";

  const scrollDOM = cmView.scrollDOM;
  const savedScrollTop = scrollDOM.scrollTop;
  const savedScrollLeft = scrollDOM.scrollLeft;

  cmView.dispatch({
    changes: { from, to, insert: next },
    annotations: [allowLiveReadingChange.of(true)],
    scrollIntoView: false,
  });

  restoreScroll(scrollDOM, savedScrollTop, savedScrollLeft);
  return next;
}

/**
 * Toggles the N-th task checkbox inside a blockquote/callout starting near `startLineNumber`.
 * Returns the new task character ("x" or " "), or null if not found.
 */
export function toggleTaskInBlock(
  cmView: EditorView,
  startLineNumber: number,
  checkboxIndexInBlock: number
): string | null {
  const doc = cmView.state.doc;
  const totalLines = doc.lines;
  let seen = 0;

  for (let lineNo = Math.max(1, startLineNumber); lineNo <= totalLines; lineNo++) {
    const text = doc.line(lineNo).text;
    // Stop when leaving the blockquote/callout block.
    if (lineNo > startLineNumber) {
      const idx = firstNonSpaceIndex(text);
      if (idx === -1 || text.charCodeAt(idx) !== 62) {
        break;
      }
    }
    if (TASK_LINE_RE.test(text)) {
      if (seen === checkboxIndexInBlock) {
        return toggleTaskAtLine(cmView, lineNo);
      }
      seen++;
    }
  }

  return null;
}

/**
 * Finds the document offset of a Markdown footnote definition (`[^id]: ...`), or null if absent.
 * Streams lines via `doc.iterLines()` to avoid per-line B-tree lookups and Line allocations.
 */
export function findFootnoteDefinitionPos(
  doc: Text,
  footnoteId: string
): number | null {
  const targetPrefix = `[^${footnoteId}]:`;
  const iter = doc.iterLines();
  let lineFrom = 0;
  while (!iter.next().done) {
    const text = iter.value;
    if (text.length >= targetPrefix.length) {
      const idx = firstNonSpaceIndex(text);
      if (idx !== -1 && text.charCodeAt(idx) === 91 && text.startsWith(targetPrefix, idx)) {
        return lineFrom;
      }
    }
    lineFrom += text.length + 1;
  }
  return null;
}

/**
 * Finds the first inline reference (`[^id]`) for a footnote (excluding its definition line).
 * Streams lines via `doc.iterLines()` with zero per-line Line allocations.
 */
export function findFootnoteReferencePos(
  doc: Text,
  footnoteId: string
): number | null {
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
            if (text.charCodeAt(found + tokenLen) !== 58) {
              return lineFrom + found;
            }
            searchFrom = found + tokenLen;
          }
        }
      }
    }
    lineFrom += text.length + 1;
  }
  return null;
}

/**
 * Smoothly scrolls the editor to a target offset without moving the CM6 cursor onto syntax.
 */
export function scrollEditorToPos(cmView: EditorView, pos: number): void {
  const clamped = Math.max(0, Math.min(pos, cmView.state.doc.length));
  cmView.dispatch({
    effects: EditorView.scrollIntoView(clamped, { y: "center" }),
    scrollIntoView: false,
  });
}
