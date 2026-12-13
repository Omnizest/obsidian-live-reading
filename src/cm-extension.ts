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

const FENCE_RE = /^\s*(?:>\s*)*(`{3,}|~{3,})/;
const MATH_DELIM_RE = /^\s*(?:>\s*)*\$\$\s*$/;
const BLOCK_SYNTAX_START_RE =
  /^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|\||---+\s*$|\*\*\*+\s*$|___+\s*$|```|~~~|\$\$|!\[\[|!\[|<[a-zA-Z])/;
const FRONTMATTER_OPEN_RE = /^---\s*$/;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)\s*$/;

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

/**
 * Finds a cursor position in the document where Obsidian's Live Preview will NOT unfold
 * any Markdown syntax (headings, bold, links, tables, callouts, math, code blocks, embeds).
 *
 * Priority:
 * 1. Any blank line outside YAML frontmatter, fenced code blocks, and $$ math blocks.
 * 2. A plain character position on a plain paragraph line away from inline syntax delimiters.
 * 3. Fallback: end of a non-widget line (caller adds CSS fallback class to hide stray markers).
 */
export function findSafeCursorPosition(doc: Text): SafeCursorResult {
  if (doc.length === 0) {
    return { pos: 0, hasSafePosition: true };
  }

  let startLine = 1;
  const totalLines = doc.lines;

  // Skip YAML frontmatter if present at the top of the document.
  if (totalLines >= 2 && FRONTMATTER_OPEN_RE.test(doc.line(1).text)) {
    for (let i = 2; i <= totalLines; i++) {
      const text = doc.line(i).text;
      const firstCode = text.charCodeAt(0);
      if ((firstCode === 45 || firstCode === 46) && FRONTMATTER_CLOSE_RE.test(text)) {
        startLine = i + 1;
        break;
      }
    }
  }

  let fenceCharCode = 0;
  let fenceLen = 0;
  let inMathBlock = false;

  let plainTextFallback = -1;
  let nonWidgetFallback = -1;

  for (let i = startLine; i <= totalLines; i++) {
    const line = doc.line(i);
    const text = line.text;
    const firstIdx = firstNonSpaceIndex(text);

    // Fast path for blank lines: never a fence or math delimiter.
    if (firstIdx === -1) {
      if (fenceCharCode === 0 && !inMathBlock) {
        return { pos: line.from, hasSafePosition: true };
      }
      continue;
    }

    const leadCode = text.charCodeAt(firstIdx);

    // Only run fence/math regexes when the first non-space char is `, ~, >, or $.
    if (leadCode === 96 || leadCode === 126 || leadCode === 62) {
      const fenceMatch = FENCE_RE.exec(text);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const chCode = marker.charCodeAt(0);
        if (fenceCharCode === 0) {
          fenceCharCode = chCode;
          fenceLen = marker.length;
          continue;
        } else if (fenceCharCode === chCode && marker.length >= fenceLen) {
          fenceCharCode = 0;
          fenceLen = 0;
          continue;
        }
      }
    }

    if (fenceCharCode !== 0) {
      continue;
    }

    if (leadCode === 36 || leadCode === 62) {
      if (MATH_DELIM_RE.test(text)) {
        inMathBlock = !inMathBlock;
        continue;
      }
    }

    if (inMathBlock) {
      continue;
    }

    // Priority 2: Plain paragraph line with a safe interior character position.
    if (plainTextFallback === -1) {
      const mightBeBlock = leadCode < 128 && BLOCK_LEAD_LUT[leadCode] === 1;
      if (!mightBeBlock || !BLOCK_SYNTAX_START_RE.test(text)) {
        const safeIdx = findPlainCharIndex(text);
        if (safeIdx !== -1) {
          plainTextFallback = line.from + safeIdx;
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
        nonWidgetFallback = line.to;
      }
    }
  }

  if (plainTextFallback !== -1) {
    return { pos: plainTextFallback, hasSafePosition: true };
  }

  if (nonWidgetFallback !== -1) {
    return { pos: nonWidgetFallback, hasSafePosition: false };
  }

  // Document only contains frontmatter or a single block widget with no blank lines.
  const fallbackPos = startLine <= totalLines ? doc.line(startLine).to : doc.length;
  return { pos: fallbackPos, hasSafePosition: false };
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
 */
export function findFootnoteDefinitionPos(
  doc: Text,
  footnoteId: string
): number | null {
  const targetPrefix = `[^${footnoteId}]:`;
  const totalLines = doc.lines;
  for (let i = 1; i <= totalLines; i++) {
    const line = doc.line(i);
    const text = line.text;
    const idx = firstNonSpaceIndex(text);
    if (idx !== -1 && text.startsWith(targetPrefix, idx)) {
      return line.from;
    }
  }
  return null;
}

/**
 * Finds the first inline reference (`[^id]`) for a footnote (excluding its definition line).
 */
export function findFootnoteReferencePos(
  doc: Text,
  footnoteId: string
): number | null {
  const token = `[^${footnoteId}]`;
  const tokenLen = token.length;
  const defPrefix = `${token}:`;
  const totalLines = doc.lines;

  for (let i = 1; i <= totalLines; i++) {
    const line = doc.line(i);
    const text = line.text;
    const idx = firstNonSpaceIndex(text);
    if (idx !== -1 && text.startsWith(defPrefix, idx)) continue;

    let searchFrom = 0;
    while (searchFrom < text.length) {
      const found = text.indexOf(token, searchFrom);
      if (found === -1) break;
      if (text.charCodeAt(found + tokenLen) !== 58) {
        return line.from + found;
      }
      searchFrom = found + tokenLen;
    }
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
