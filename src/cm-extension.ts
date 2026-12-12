import {
  Annotation,
  EditorState,
  Extension,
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

/** Per-editor state tracking whether Live Reading is active. */
export const liveReadingField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setLiveReadingEffect)) {
        return effect.value;
      }
    }
    return value;
  },
  provide: (field) => [
    EditorState.readOnly.from(field),
    EditorView.editable.from(field, (active) => !active),
    EditorView.editorAttributes.from(
      field,
      (active): Record<string, string> =>
        active ? { class: "live-reading-cm" } : {}
    ),
  ],
});

/**
 * Transaction filter that:
 * 1. Prevents user-initiated document edits, undo/redo, and unintended mutations while in Live Reading.
 * 2. Allows remote/file-sync edits and explicit checkbox toggles (`allowLiveReadingChange`).
 * 3. Blocks cursor/selection jumps from revealing Markdown syntax while preserving fold/search effects.
 */
const liveReadingTransactionFilter = EditorState.transactionFilter.of((tr) => {
  // Always allow transitions toggling Live Reading on or off.
  for (const effect of tr.effects) {
    if (effect.is(setLiveReadingEffect)) {
      return tr;
    }
  }

  const isLiveReading = tr.startState.field(liveReadingField, false);
  if (!isLiveReading) {
    return tr;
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
        effects: tr.effects,
        annotations,
        scrollIntoView: false,
      };
    }

    return tr;
  }

  // Handle pure selection / cursor movement transactions.
  if (tr.selection && !tr.annotation(allowLiveReadingSelection)) {
    // If the caller intended to scroll to the target position (e.g. Outline jump, #heading link,
    // or Ctrl+F search match), scroll there via an effect WITHOUT moving CM6's cursor onto syntax.
    if (tr.scrollIntoView) {
      const targetPos = Math.min(tr.selection.main.head, tr.newDoc.length);
      return {
        effects: [
          ...tr.effects,
          EditorView.scrollIntoView(targetPos, { y: "center" }),
        ],
        scrollIntoView: false,
      };
    }

    if (tr.effects.length === 0) {
      // Drop pure selection transactions completely so native DOM text selection stays untouched
      // and Live Preview never unfolds syntax on clicked/dragged lines.
      return [];
    }

    // Preserve effects (such as folding or search highlights) without moving CM6 cursor onto syntax.
    return {
      effects: tr.effects,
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
const INLINE_SYNTAX_CHARS = new Set([
  "*",
  "_",
  "`",
  "~",
  "=",
  "[",
  "]",
  "$",
  "<",
  ">",
  "#",
  "|",
  "\\",
]);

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

  // Skip YAML frontmatter if present at the top of the document.
  if (doc.lines >= 2 && /^---\s*$/.test(doc.line(1).text)) {
    for (let i = 2; i <= doc.lines; i++) {
      const text = doc.line(i).text;
      if (/^(?:---|\.\.\.)\s*$/.test(text)) {
        startLine = i + 1;
        break;
      }
    }
  }

  let fenceChar: string | null = null;
  let fenceLen = 0;
  let inMathBlock = false;

  let plainTextFallback: number | null = null;
  let nonWidgetFallback: number | null = null;

  for (let i = startLine; i <= doc.lines; i++) {
    const line = doc.line(i);
    const text = line.text;
    const trimmed = text.trim();

    // Track fenced code blocks (``` or ~~~).
    const fenceMatch = text.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0];
      if (fenceChar === null) {
        fenceChar = ch;
        fenceLen = marker.length;
        continue;
      } else if (fenceChar === ch && marker.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }

    if (fenceChar !== null) {
      continue;
    }

    // Track standalone $$ math blocks.
    if (MATH_DELIM_RE.test(text)) {
      inMathBlock = !inMathBlock;
      continue;
    }

    if (inMathBlock) {
      continue;
    }

    // Priority 1: Blank line outside frontmatter / code fence / math block.
    if (trimmed.length === 0) {
      return { pos: line.from, hasSafePosition: true };
    }

    // Priority 2: Plain paragraph line with a safe interior character position.
    if (plainTextFallback === null && !BLOCK_SYNTAX_START_RE.test(text)) {
      const safeIdx = findPlainCharIndex(text);
      if (safeIdx !== -1) {
        plainTextFallback = line.from + safeIdx;
      }
    }

    // Priority 3: Track a heading or plain line (avoiding tables/callouts/embeds/math) as last resort.
    if (
      nonWidgetFallback === null &&
      !trimmed.startsWith(">") &&
      !trimmed.startsWith("|") &&
      !trimmed.startsWith("![[") &&
      !trimmed.startsWith("![") &&
      !trimmed.startsWith("$$")
    ) {
      nonWidgetFallback = line.to;
    }
  }

  if (plainTextFallback !== null) {
    return { pos: plainTextFallback, hasSafePosition: true };
  }

  if (nonWidgetFallback !== null) {
    return { pos: nonWidgetFallback, hasSafePosition: false };
  }

  // Document only contains frontmatter or a single block widget with no blank lines.
  const fallbackPos = startLine <= doc.lines ? doc.line(startLine).to : doc.length;
  return { pos: fallbackPos, hasSafePosition: false };
}

function findPlainCharIndex(text: string): number {
  // Walk text looking for a position that isn't inside or adjacent to inline markdown markers.
  // Quick check: if the line contains no markdown delimiters at all, end of line is completely safe.
  let hasAnySyntax = false;
  for (let i = 0; i < text.length; i++) {
    if (INLINE_SYNTAX_CHARS.has(text[i])) {
      hasAnySyntax = true;
      break;
    }
  }
  if (!hasAnySyntax) {
    return text.length;
  }

  // Otherwise look for a run of 3+ plain characters outside brackets/backticks/asterisks.
  let insideInline = false;
  let plainRun = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (INLINE_SYNTAX_CHARS.has(ch)) {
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
  const match = line.text.match(TASK_LINE_RE);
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
  let seen = 0;

  for (let lineNo = Math.max(1, startLineNumber); lineNo <= doc.lines; lineNo++) {
    const text = doc.line(lineNo).text;
    // Stop when leaving the blockquote/callout block.
    if (lineNo > startLineNumber && !/^\s*>/.test(text)) {
      break;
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
