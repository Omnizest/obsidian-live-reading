# Live Reading

> **Live Preview, as your Reading Mode.**  
> **让 Obsidian 阅读模式与实时阅览 100% 样式一致 — 零排版跳动、纯净只读、点击不露源码。**

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions-blue)](#development--testing)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.5.0%2B-purple.svg)](https://obsidian.md)

---

## Why Live Reading? / 为什么需要 Live Reading？

In Obsidian, **Live Preview** (CodeMirror 6) and **Reading View** (static HTML renderer) use **two completely different rendering pipelines**. When you finish crafting a note in Live Preview and switch to Reading View, line spacing, line breaks, tables, callouts, themes, and plugin widgets often jump or look noticeably different.

Inspired by **Morz**'s unified single-pipeline design, **Live Reading** keeps Reading Mode on the **exact same CodeMirror 6 Live Preview engine**, locked into a clean, read-only browsing state:

在 Obsidian 中，**实时阅览（Live Preview）** 基于 CodeMirror 6，而 **阅读视图（Reading View）** 使用另一套独立的静态 HTML 渲染器，导致切换阅读模式后行距、换行、表格、Callout、主题样式经常发生跳变。**Live Reading** 直接复用实时阅览渲染链进入纯净只读态，实现 100% 所写即所读。

---

## Features / 核心特性

| Feature | Description |
| :--- | :--- |
| **100% Visual Consistency** | Zero layout shift, zero font/spacing change, zero scroll jump between Live Preview and Reading Mode. |
| **No Markdown Syntax Reveal** | Clicking or selecting text never unfolds `#`, `**`, `[[]]`, tables, callouts, LaTeX math, or code fences. |
| **Native UI Takeover** | Seamlessly takes over `Ctrl/Cmd+E`, the top-right Reading/Editing button, and the bottom-right status bar mode switcher & menu checkmark. |
| **Source Mode Friendly** | Enter from Source Mode and press `Ctrl/Cmd+E` again to return to Source Mode; switch directly to Source Mode anytime from the status bar menu. |
| **Task Checkbox Toggling** | Toggle `- [ ]` / `- [x]` checkboxes (including nested tasks and Callout tasks) while keeping everything else strictly read-only. |
| **Single-Click Navigation** | Left-click opens wikilinks `[[...]]`, Markdown links, external URLs, and `#tags`; `Ctrl/Cmd+Click` or middle-click opens in a new tab. |
| **Native Selection & Copy** | Drag-select any text across headings, tables, callouts, and code blocks and press `Ctrl/Cmd+C` without unfolding syntax. |
| **Outline & Search Support** | Clicking Outline headings or jumping to `Ctrl/Cmd+F` matches scrolls smoothly without revealing `#` syntax. |
| **Tab or Global Scope** | Per-tab by default (Obsidian style), or toggle all open Markdown tabs together (Morz style). |
| **Native Escape Hatch** | Run **Live Reading: Open in native reading view** (or `Alt+Click` the top-right pencil button) whenever you need Obsidian's original HTML reading view. |

---

## Installation / 安装方式

### Option 1: From GitHub Releases (Manual)
1. Download `main.js`, `manifest.json`, and `styles.css` from the latest [GitHub Release](https://github.com/Omnizest/obsidian-live-reading/releases).
2. Create a folder `<YourVault>/.obsidian/plugins/live-reading/`.
3. Copy the three files into that folder.
4. In Obsidian, go to **Settings → Community plugins**, reload plugins, and enable **Live Reading**.

### Option 2: Via BRAT (Beta Reviewers Auto-update Tester)
1. Install the **BRAT** plugin from Obsidian Community Plugins.
2. Open BRAT settings → **Add Beta plugin** → paste this repository URL.
3. Enable **Live Reading** in **Settings → Community plugins**.

### Option 3: Build from Source
```bash
git clone https://github.com/Omnizest/obsidian-live-reading.git
cd obsidian-live-reading
npm install
npm run build
```
Copy `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/live-reading/`.

---

## Usage & Shortcuts / 使用说明

- **`Ctrl/Cmd + E`** or **Top-right book/pencil icon** or **Bottom-right status bar menu**: Toggle **Live Reading** on/off.
- **`Alt + Click`** on the top-right pencil icon (or Command Palette → `Live Reading: Open in native reading view`): Open the current tab in Obsidian's native HTML reading view.
- **`Left-click` on a link**: Open in current tab.
- **`Ctrl/Cmd + Click` or `Middle-click` on a link**: Open in a new tab.
- **`Space` / `Shift + Space`**: Smooth page scroll down / up.

---

## Settings / 设置项

- **Take over native Reading Mode** *(default: ON)* — Intercept `Ctrl/Cmd+E` and native Reading View buttons.
- **Reading Mode scope** *(default: Current tab only)* — Choose between per-tab (Obsidian style) or all tabs (Morz style).
- **Allow toggling task checkboxes** *(default: ON)* — Allow checking/unchecking tasks while in Live Reading.
- **Single-click to open links** *(default: ON)* — Open links/tags on single left-click.
- **Hide edit-only controls** *(default: ON)* — Hide `</>` block edit buttons, table row/col add & drag handles, and `+ Add property`.
- **Lock inline title** *(default: ON)* — Prevent editing the inline note title while reading.
- **Show status bar indicator** *(default: ON)* — Show a clickable `Live Reading` badge in the status bar.

---

## How It Works / 实现原理

1. **Per-Editor CM6 Extension (`src/cm-extension.ts`)**: Uses a CodeMirror 6 `StateField` to provide `EditorState.readOnly`, `EditorView.editable.of(false)`, and a `transactionFilter` that blocks user mutations and pointer selection updates while converting `scrollIntoView` jumps into pure scroll effects and allowing remote sync + intentional checkbox edits.
2. **Safe Cursor Parking (`findSafeCursorPosition`)**: When entering Live Reading, parks the hidden CM6 selection on a blank line outside YAML frontmatter, code fences, and `$$` math blocks (with plain-text and CSS fallbacks for 0-blank-line notes) so every syntax node stays fully rendered.
3. **Capture-Phase DOM Controller (`src/dom-handler.ts` + `src/link-parser.ts`)**: Intercepts clicks inside `.cm-content` in capture phase to prevent widget/table/callout edit activation while preserving native browser text selection, folding, copy-code buttons, single-click link opening, and checkbox toggling.
4. **Native View & UI Sync (`src/main.ts`)**: Wraps `MarkdownView.prototype.setState` / `getState` and `markdown:toggle-preview`, and synchronizes both the top-right view action icon and bottom-right status bar switcher & popup menu.

---

## Development & Testing / 开发与测试

```bash
npm install
npm run typecheck   # TypeScript strict type checking
npm run lint        # Obsidian official ESLint review checks
npm test            # Run automated unit & regression tests (36+ cases)
npm run build       # Build production main.js bundle
npm run dev         # Watch mode for active development
```

---

## Release Workflow / 发布新版本

```bash
npm version 1.0.1
git push origin main --follow-tags
```

Pushing a version tag (e.g., `1.0.1` — note: Obsidian community plugin tags should NOT have a `v` prefix) triggers `.github/workflows/release.yml`, which automatically runs tests, builds `main.js`, and creates a GitHub Release with `main.js`, `manifest.json`, and `styles.css`.

---

## License

[MIT](LICENSE)
