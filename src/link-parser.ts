export type ResolvedLink =
  | { kind: "internal"; target: string }
  | { kind: "external"; url: string }
  | { kind: "tag"; tag: string };

const EXTERNAL_SCHEME_RE = /^(?:https?|obsidian|mailto|file|ftp|tel):/i;
const TRAILING_PUNCT_RE = /[.,;:!?'"，。；：！？、》】）]+$/;

/**
 * Classifies a URL/target string from a Markdown link `[label](target)` as external or internal.
 */
export function classifyLinkTarget(rawTarget: string): ResolvedLink {
  const cleaned = rawTarget.trim().replace(/^<|>$/g, "");
  if (EXTERNAL_SCHEME_RE.test(cleaned)) {
    return { kind: "external", url: cleaned };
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
 *
 * Handles:
 * - Wikilinks: `[[Note]]`, `[[Note|Alias]]`, `[[Note#Heading|Alias]]`, `[[Note#^block]]`
 *   (ignores embeds `![[...]]`)
 * - Markdown links: `[label](url)`, `[label](https://en.wikipedia.org/wiki/Foo_(bar))`,
 *   `[label](<file with spaces.md>)`, `[label](url "title")`
 *   (ignores images `![alt](url)`)
 * - Bare URLs & autolinks: `https://...`, `<https://...>`, `obsidian://...`, `mailto:...`
 *   (strips trailing sentence punctuation and unbalanced closing parens)
 * - Tags (when `allowTag` is true): `#tag`, `#nested/tag`, `#中文标签` (ignores pure-numeric `#123`)
 */
export function resolveLinkInLine(
  text: string,
  col: number,
  allowTag = false
): ResolvedLink | null {
  // 1. Wikilinks: [[target|alias]] (skip embeds starting with ![[)
  const wikiRe = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g;
  for (const m of text.matchAll(wikiRe)) {
    const start = m.index ?? 0;
    if (start > 0 && text[start - 1] === "!") {
      continue;
    }
    const end = start + m[0].length;
    if (col >= start - 1 && col <= end + 1) {
      return { kind: "internal", target: m[1].trim() };
    }
  }

  // 2. Markdown links: [label](target) with balanced parentheses or <angle brackets>
  const mdLink = findMarkdownLinkAtColumn(text, col);
  if (mdLink) {
    return classifyLinkTarget(mdLink);
  }

  // 3. Bare URLs or autolinks <https://...> / mailto:...
  const urlRe = /<?((?:https?|obsidian|ftp):\/\/[^\s<>]+|mailto:[^\s<>]+)>?/gi;
  for (const m of text.matchAll(urlRe)) {
    const start = m.index ?? 0;
    let url = m[1];
    url = trimTrailingUrlPunctuation(url);
    const end = start + (m[0].startsWith("<") ? 1 : 0) + url.length + (m[0].endsWith(">") ? 1 : 0);
    if (col >= start - 1 && col <= end + 1) {
      return { kind: "external", url };
    }
  }

  // 4. Hashtags (only when user clicked a `.cm-hashtag` token)
  if (allowTag) {
    const tagRe = /(?:^|[\s([{"'（【])(#[\p{L}\p{N}_/-]+)/gu;
    for (const m of text.matchAll(tagRe)) {
      const fullStart = m.index ?? 0;
      const tag = m[1];
      const tagStart = fullStart + (m[0].length - tag.length);
      const tagEnd = tagStart + tag.length;
      // Obsidian tags must contain at least one non-digit character after '#'.
      if (/^#\d+$/.test(tag)) {
        continue;
      }
      if (col >= tagStart - 1 && col <= tagEnd + 1) {
        return { kind: "tag", tag };
      }
    }
  }

  return null;
}

function findMarkdownLinkAtColumn(text: string, col: number): string | null {
  let i = 0;
  while (i < text.length) {
    const openBracket = text.indexOf("[", i);
    if (openBracket === -1) break;

    // Skip images `![alt](url)` and wikilinks `[[...]]`.
    if (
      (openBracket > 0 && text[openBracket - 1] === "!") ||
      text[openBracket + 1] === "["
    ) {
      i = openBracket + 1;
      continue;
    }

    // Find matching closing `]` allowing escaped chars and nested `[...]`.
    let depth = 1;
    let j = openBracket + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === "\\") {
        j += 2;
        continue;
      }
      if (text[j] === "[") depth++;
      else if (text[j] === "]") depth--;
      j++;
    }
    if (depth !== 0) {
      i = openBracket + 1;
      continue;
    }

    const closeBracket = j - 1;
    if (text[closeBracket + 1] !== "(") {
      i = closeBracket + 1;
      continue;
    }

    // Parse destination inside `(...)`.
    const openParen = closeBracket + 1;
    let p = openParen + 1;
    while (p < text.length && text[p] === " ") p++;

    let target = "";
    let closeParen = -1;

    if (text[p] === "<") {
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

      while (p < text.length) {
        const ch = text[p];
        if (ch === "\\") {
          p += 2;
          continue;
        }
        if (ch === "(") {
          parenDepth++;
        } else if (ch === ")") {
          if (parenDepth === 0) {
            if (targetEnd === -1) targetEnd = p;
            closeParen = p;
            break;
          }
          parenDepth--;
        } else if ((ch === " " || ch === "\t") && targetEnd === -1) {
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

function trimTrailingUrlPunctuation(url: string): string {
  let result = url.replace(TRAILING_PUNCT_RE, "");

  // Trim unbalanced trailing closing parentheses/brackets (e.g. `(https://example.com)`).
  while (result.endsWith(")")) {
    const opens = (result.match(/\(/g) ?? []).length;
    const closes = (result.match(/\)/g) ?? []).length;
    if (closes > opens) {
      result = result.slice(0, -1);
    } else {
      break;
    }
  }
  while (result.endsWith("]")) {
    const opens = (result.match(/\[/g) ?? []).length;
    const closes = (result.match(/\]/g) ?? []).length;
    if (closes > opens) {
      result = result.slice(0, -1);
    } else {
      break;
    }
  }

  return result.replace(TRAILING_PUNCT_RE, "");
}
