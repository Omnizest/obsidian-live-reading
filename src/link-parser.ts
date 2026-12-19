export type ResolvedLink =
  | { kind: "internal"; target: string }
  | { kind: "external"; url: string }
  | { kind: "tag"; tag: string };

const EXTERNAL_SCHEME_RE = /^(?:https?|obsidian|mailto|file|ftp|tel):/i;
const TRAILING_PUNCT_RE = /[.,;:!?'"，。；：！？、》】）]+$/;
const URL_RE = /<?((?:https?|obsidian|ftp):\/\/[^\s<>]+|mailto:[^\s<>]+)>?/gi;
const TAG_UNICODE_CHAR_RE = /[\p{L}\p{N}_/-]/u;

const TAG_PRECEDE_LUT = new Uint8Array(128);
for (const ch of " \t\r\n([{\"'") TAG_PRECEDE_LUT[ch.charCodeAt(0)] = 1;

const TAG_ASCII_LUT = new Uint8Array(128);
for (let c = 48; c <= 57; c++) TAG_ASCII_LUT[c] = 1;
for (let c = 65; c <= 90; c++) TAG_ASCII_LUT[c] = 1;
for (let c = 97; c <= 122; c++) TAG_ASCII_LUT[c] = 1;
TAG_ASCII_LUT[95] = TAG_ASCII_LUT[47] = TAG_ASCII_LUT[45] = 1;

function isTagPrecedeCode(code: number): boolean {
  return code < 128 ? TAG_PRECEDE_LUT[code] === 1 : code === 0xff08 || code === 0x3010;
}

function isTagBodyChar(text: string, idx: number): boolean {
  const code = text.charCodeAt(idx);
  return code < 128 ? TAG_ASCII_LUT[code] === 1 : TAG_UNICODE_CHAR_RE.test(text.charAt(idx));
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
    // Skip malformed unclosed `[[` when a newer `[[` opens before `]]`.
    const nestedOpen = text.indexOf("[[", start + 2);
    if (nestedOpen !== -1 && nestedOpen < close) {
      i = nestedOpen;
      continue;
    }
    const end = close + 2;
    if (col >= start - 1 && col <= end + 1) {
      const pipe = text.indexOf("|", start + 2);
      const targetEnd = pipe !== -1 && pipe < close ? pipe : close;
      const target = text.slice(start + 2, targetEnd).trim();
      if (target.length > 0 && !target.includes("]")) return target;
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
      if (code < 48 || code > 57) hasNonDigit = true;
      j++;
    }
    if (j > hash + 1 && hasNonDigit && col >= hash - 1 && col <= j + 1) {
      return text.slice(hash, j);
    }
    i = j;
  }
  return null;
}

/** Scans `[label](target)` links; returns `{ target, isImage }` if `col` falls on a link/image span. */
function findMarkdownBracketSpan(
  text: string,
  col: number
): { target: string; isImage: boolean } | null {
  const len = text.length;
  let i = 0;
  while (i < len) {
    const open = text.indexOf("[", i);
    if (open === -1 || open > col + 1) break;
    if (text.charCodeAt(open + 1) === 91) {
      i = open + 2;
      continue;
    }
    const isImage = open > 0 && text.charCodeAt(open - 1) === 33;

    let depth = 1;
    let j = open + 1;
    while (j < len && depth > 0) {
      const code = text.charCodeAt(j);
      if (code === 92) { j += 2; continue; }
      if (code === 91) depth++;
      else if (code === 93) depth--;
      j++;
    }
    if (depth !== 0) { i = open + 1; continue; }

    const closeBracket = j - 1;
    if (text.charCodeAt(closeBracket + 1) !== 40) { i = closeBracket + 1; continue; }

    let p = closeBracket + 2;
    while (p < len && text.charCodeAt(p) === 32) p++;

    let target = "";
    let closeParen = -1;
    if (text.charCodeAt(p) === 60) {
      const closeAngle = text.indexOf(">", p + 1);
      if (closeAngle !== -1) {
        target = text.slice(p + 1, closeAngle);
        closeParen = text.indexOf(")", closeAngle + 1);
      }
    } else {
      let parenDepth = 0;
      const targetStart = p;
      let targetEnd = -1;
      while (p < len) {
        const code = text.charCodeAt(p);
        if (code === 92) { p += 2; continue; }
        if (code === 40) parenDepth++;
        else if (code === 41) {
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
      if (targetEnd !== -1 && closeParen !== -1) target = text.slice(targetStart, targetEnd);
    }

    if (closeParen !== -1 && target.length > 0) {
      const spanStart = isImage ? open - 1 : open;
      if (col >= spanStart - 1 && col <= closeParen + 1) {
        return { target, isImage };
      }
      i = closeParen + 1;
    } else {
      i = closeBracket + 1;
    }
  }
  return null;
}

function countCharCode(str: string, code: number): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) === code) count++;
  return count;
}

function trimTrailingUrlPunctuation(url: string): string {
  let res = url.replace(TRAILING_PUNCT_RE, "");
  while (res.endsWith(")") && countCharCode(res, 41) > countCharCode(res, 40)) res = res.slice(0, -1);
  while (res.endsWith("]") && countCharCode(res, 93) > countCharCode(res, 91)) res = res.slice(0, -1);
  return res.replace(TRAILING_PUNCT_RE, "");
}

export function classifyLinkTarget(rawTarget: string): ResolvedLink {
  let cleaned = rawTarget.trim();
  if (cleaned.length >= 2 && cleaned.charCodeAt(0) === 60 && cleaned.charCodeAt(cleaned.length - 1) === 62) {
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.includes(":") && EXTERNAL_SCHEME_RE.test(cleaned)) {
    return { kind: "external", url: cleaned };
  }
  if (!cleaned.includes("%")) return { kind: "internal", target: cleaned };
  try {
    return { kind: "internal", target: decodeURIComponent(cleaned) };
  } catch {
    return { kind: "internal", target: cleaned };
  }
}

export function resolveLinkInLine(text: string, col: number, allowTag = false): ResolvedLink | null {
  if (text.includes("[[")) {
    const target = findWikilinkAtColumn(text, col);
    if (target !== null) return { kind: "internal", target };
  }

  if (text.includes("](")) {
    const span = findMarkdownBracketSpan(text, col);
    if (span) {
      // Never treat Markdown image URLs `![alt](https://...)` as clickable links.
      return span.isImage ? null : classifyLinkTarget(span.target);
    }
  }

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
      if (col >= start - 1 && col <= end + 1) return { kind: "external", url };
    }
  }

  if (allowTag && text.includes("#")) {
    const tag = findTagAtColumn(text, col);
    if (tag !== null) return { kind: "tag", tag };
  }

  return null;
}
