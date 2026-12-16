export type ResolvedLink =
  | { kind: "internal"; target: string }
  | { kind: "external"; url: string }
  | { kind: "tag"; tag: string };

const EXTERNAL_SCHEME_RE = /^(?:https?|obsidian|mailto|file|ftp|tel):/i;
const TRAILING_PUNCT_RE = /[.,;:!?'"，。；：！？、》】）]+$/;
const URL_RE = /<?((?:https?|obsidian|ftp):\/\/[^\s<>]+|mailto:[^\s<>]+)>?/gi;
const TAG_UNICODE_CHAR_RE = /[\p{L}\p{N}_/-]/u;

// ASCII lookup tables for O(1) tag boundary & character checks (zero RegExp for ASCII tags).
const TAG_PRECEDE_LUT = new Uint8Array(128);
for (const ch of " \t\r\n([{\"'") {
  TAG_PRECEDE_LUT[ch.charCodeAt(0)] = 1;
}
const TAG_ASCII_CHAR_LUT = new Uint8Array(128);
for (let c = 48; c <= 57; c++) TAG_ASCII_CHAR_LUT[c] = 1; // 0-9
for (let c = 65; c <= 90; c++) TAG_ASCII_CHAR_LUT[c] = 1; // A-Z
for (let c = 97; c <= 122; c++) TAG_ASCII_CHAR_LUT[c] = 1; // a-z
TAG_ASCII_CHAR_LUT[95] = 1; // _
TAG_ASCII_CHAR_LUT[47] = 1; // /
TAG_ASCII_CHAR_LUT[45] = 1; // -

function isTagPrecedeCode(code: number): boolean {
  if (code < 128) return TAG_PRECEDE_LUT[code] === 1;
  return code === 0xff08 || code === 0x3010; // '（' or '【'
}

function isTagBodyChar(text: string, idx: number): boolean {
  const code = text.charCodeAt(idx);
  if (code < 128) return TAG_ASCII_CHAR_LUT[code] === 1;
  return TAG_UNICODE_CHAR_RE.test(text.charAt(idx));
}

function findWikilinkAtColumn(text: string, col: number): string | null {
  const len = text.length;
  let i = 0;
  while (i < len) {
    const start = text.indexOf("[[", i);
    if (start === -1 || start > col + 1) return null;
    if (start > 0 && text.charCodeAt(start - 1) === 33) {
      i = start + 2;
      continue;
    }
    const close = text.indexOf("]]", start + 2);
    if (close === -1) return null;
    const end = close + 2;
    if (col >= start - 1 && col <= end + 1) {
      // Reject stray `]` inside target before `|` or `]]`.
      const pipe = text.indexOf("|", start + 2);
      const targetEnd = pipe !== -1 && pipe < close ? pipe : close;
      const target = text.slice(start + 2, targetEnd).trim();
      if (target.length > 0 && !target.includes("]")) {
        return target;
      }
    }
    i = end;
  }
  return null;
}

function findTagAtColumn(text: string, col: number): string | null {
  const len = text.length;
  let i = 0;
  while (i < len) {
    const hash = text.indexOf("#", i);
    if (hash === -1 || hash > col + 1) return null;
    if (hash > 0 && !isTagPrecedeCode(text.charCodeAt(hash - 1))) {
      i = hash + 1;
      continue;
    }
    let j = hash + 1;
    let hasNonDigit = false;
    while (j < len && isTagBodyChar(text, j)) {
      const code = text.charCodeAt(j);
      if (code < 48 || code > 57) {
        hasNonDigit = true;
      }
      j++;
    }
    if (j > hash + 1 && hasNonDigit) {
      if (col >= hash - 1 && col <= j + 1) {
        return text.slice(hash, j);
      }
    }
    i = j;
  }
  return null;
}

/**
 * Classifies a URL/target string from a Markdown link `[label](target)` as external or internal.
 */
export function classifyLinkTarget(rawTarget: string): ResolvedLink {
  let cleaned = rawTarget.trim();
  if (
    cleaned.length >= 2 &&
    cleaned.charCodeAt(0) === 60 &&
    cleaned.charCodeAt(cleaned.length - 1) === 62
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.includes(":") && EXTERNAL_SCHEME_RE.test(cleaned)) {
    return { kind: "external", url: cleaned };
  }
  if (!cleaned.includes("%")) {
    return { kind: "internal", target: cleaned };
  }
  try {
    return { kind: "internal", target: decodeURIComponent(cleaned) };
  } catch {
    return { kind: "internal", target: cleaned };
  }
}

/**
 * Resolves a Markdown link, wikilink, bare URL, autolink, or hashtag at column `col`
 * within a single line of Markdown text.
 */
export function resolveLinkInLine(
  text: string,
  col: number,
  allowTag = false
): ResolvedLink | null {
  // 1. Wikilinks: [[target|alias]] (skip embeds starting with ![[)
  if (text.includes("[[")) {
    const wikiTarget = findWikilinkAtColumn(text, col);
    if (wikiTarget !== null) {
      return { kind: "internal", target: wikiTarget };
    }
  }

  // 2. Markdown links: [label](target) with balanced parentheses or <angle brackets>
  if (text.includes("](")) {
    const mdLink = findMarkdownLinkAtColumn(text, col);
    if (mdLink) {
      return classifyLinkTarget(mdLink);
    }
  }

  // 3. Bare URLs or autolinks <https://...> / mailto:...
  if (text.includes(":")) {
    URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = URL_RE.exec(text)) !== null) {
      const start = m.index;
      if (start > col + 1) break;
      const full = m[0];
      const url = trimTrailingUrlPunctuation(m[1]);
      const end =
        start +
        (full.charCodeAt(0) === 60 ? 1 : 0) +
        url.length +
        (full.charCodeAt(full.length - 1) === 62 ? 1 : 0);
      if (col >= start - 1 && col <= end + 1) {
        return { kind: "external", url };
      }
    }
  }

  // 4. Hashtags (only when user clicked a `.cm-hashtag` token)
  if (allowTag && text.includes("#")) {
    const tag = findTagAtColumn(text, col);
    if (tag !== null) {
      return { kind: "tag", tag };
    }
  }

  return null;
}

function findMarkdownLinkAtColumn(text: string, col: number): string | null {
  const len = text.length;
  let i = 0;
  while (i < len) {
    const openBracket = text.indexOf("[", i);
    if (openBracket === -1 || openBracket > col + 1) break;

    // Skip images `![alt](url)` and wikilinks `[[...]]`.
    if (
      (openBracket > 0 && text.charCodeAt(openBracket - 1) === 33) ||
      text.charCodeAt(openBracket + 1) === 91
    ) {
      i = openBracket + 1;
      continue;
    }

    // Find matching closing `]` allowing escaped chars and nested `[...]`.
    let depth = 1;
    let j = openBracket + 1;
    while (j < len && depth > 0) {
      const code = text.charCodeAt(j);
      if (code === 92) {
        j += 2;
        continue;
      }
      if (code === 91) depth++;
      else if (code === 93) depth--;
      j++;
    }
    if (depth !== 0) {
      i = openBracket + 1;
      continue;
    }

    const closeBracket = j - 1;
    if (text.charCodeAt(closeBracket + 1) !== 40) {
      i = closeBracket + 1;
      continue;
    }

    // Parse destination inside `(...)`.
    const openParen = closeBracket + 1;
    let p = openParen + 1;
    while (p < len && text.charCodeAt(p) === 32) p++;

    let target = "";
    let closeParen = -1;

    if (text.charCodeAt(p) === 60) {
      // Angle-bracketed destination: `(<My Note (1).md>)`
      const closeAngle = text.indexOf(">", p + 1);
      if (closeAngle !== -1) {
        target = text.slice(p + 1, closeAngle);
        closeParen = text.indexOf(")", closeAngle + 1);
      }
    } else {
      // Standard destination supporting balanced parentheses inside URLs (e.g. Wikipedia).
      let parenDepth = 0;
      const targetStart = p;
      let targetEnd = -1;

      while (p < len) {
        const code = text.charCodeAt(p);
        if (code === 92) {
          p += 2;
          continue;
        }
        if (code === 40) {
          parenDepth++;
        } else if (code === 41) {
          if (parenDepth === 0) {
            if (targetEnd === -1) targetEnd = p;
            closeParen = p;
            break;
          }
          parenDepth--;
        } else if ((code === 32 || code === 9) && targetEnd === -1) {
          targetEnd = p;
        }
        p++;
      }

      if (targetEnd !== -1 && closeParen !== -1) {
        target = text.slice(targetStart, targetEnd);
      }
    }

    if (closeParen !== -1 && target.length > 0) {
      if (col >= openBracket - 1 && col <= closeParen + 1) {
        return target;
      }
      i = closeParen + 1;
    } else {
      i = closeBracket + 1;
    }
  }

  return null;
}

function countCharCode(str: string, targetCode: number): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === targetCode) count++;
  }
  return count;
}

function trimTrailingUrlPunctuation(url: string): string {
  let result = url.replace(TRAILING_PUNCT_RE, "");

  // Trim unbalanced trailing closing parentheses/brackets (e.g. `(https://example.com)`).
  while (result.endsWith(")")) {
    if (countCharCode(result, 41) > countCharCode(result, 40)) {
      result = result.slice(0, -1);
    } else {
      break;
    }
  }
  while (result.endsWith("]")) {
    if (countCharCode(result, 93) > countCharCode(result, 91)) {
      result = result.slice(0, -1);
    } else {
      break;
    }
  }

  return result.replace(TRAILING_PUNCT_RE, "");
}
