# Live Reading

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/Omnizest/obsidian-live-reading/actions/workflows/ci.yml/badge.svg)](https://github.com/Omnizest/obsidian-live-reading/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Omnizest/obsidian-live-reading)](https://github.com/Omnizest/obsidian-live-reading/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.5.0%2B-purple.svg)](https://obsidian.md)

> Live Reading renders Obsidian's reading view using the exact same CodeMirror 6 Live Preview engine, giving you 100% visual consistency, zero layout shift, and read-only browsing without revealing Markdown syntax.

---

## Why Live Reading?

In Obsidian, **Live Preview** (CodeMirror 6) and **Reading view** (static HTML renderer) use two completely separate rendering pipelines. After you finish formatting a note in Live Preview and switch to Reading view, line spacing, line breaks, tables, callouts, themes, and plugin widgets often jump or look noticeably different.

Inspired by **Morz**'s unified single-pipeline architecture, **Live Reading** keeps you inside the exact same Live Preview renderer when switching to reading mode, locked into a clean, distraction-free, read-only browsing state.

---

## Features

| Feature | Description |
| :--- | :--- |
| **100% visual consistency** | Zero layout shift, zero font or spacing change, and zero scroll jump between Live Preview and reading mode. |
| **No Markdown syntax reveal** | Clicking or selecting text never unfolds `#`, `**`, `[[]]`, tables, callouts, LaTeX math, or code fences. |
| **Native UI takeover** | Seamlessly takes over `Ctrl/Cmd+E`, the top-right reading/editing button, and the bottom-right status bar mode switcher and menu checkmark. |
| **Source mode friendly** | Enter from Source mode and press `Ctrl/Cmd+E` again to return to Source mode; switch directly to Source mode anytime from the status bar menu. |
| **Task checkbox toggling** | Check or uncheck `- [ ]` / `- [x]` tasks (including nested tasks and Callout tasks) while keeping everything else strictly read-only. |
| **Single-click navigation** | Left-click opens wikilinks `[[...]]`, Markdown links, external URLs, and `#tags`; `Ctrl/Cmd+Click` or middle-click opens in a new tab. |
| **Native text selection & copy** | Drag-select any text across headings, tables, callouts, and code blocks and press `Ctrl/Cmd+C` without unfolding syntax. |
| **Outline & search support** | Clicking Outline headings or jumping to `Ctrl/Cmd+F` matches scrolls smoothly without revealing `#` syntax. |
| **Tab or global scope** | Per-tab by default (Obsidian style), or switch all open Markdown tabs together (Morz style). |
| **Native escape hatch** | Run **Live Reading: Open in native reading view** (or `Alt+Click` the top-right pencil button) whenever you need Obsidian's original HTML reading view. |

---

## Installation

### From Obsidian Community Plugins (recommended once listed)
1. Open **Settings → Community plugins**.
2. Search for **Live Reading**, then click **Install** and **Enable**.

### From GitHub Releases (manual)
1. Download `live-reading-<version>.zip` from the latest [GitHub Release](https://github.com/Omnizest/obsidian-live-reading/releases).
2. Extract the archive directly into `<YourVault>/.obsidian/plugins/` (so it creates `<YourVault>/.obsidian/plugins/live-reading/`).
3. Reload plugins in **Settings → Community plugins** and enable **Live Reading**.

### Via BRAT
1. Install the **BRAT** plugin from Obsidian Community Plugins.
2. Open BRAT settings → **Add Beta plugin** → paste `https://github.com/Omnizest/obsidian-live-reading`.
3. Enable **Live Reading** in **Settings → Community plugins**.

### Build from source
```bash
git clone https://github.com/Omnizest/obsidian-live-reading.git
cd obsidian-live-reading
npm install
npm run build
```
Copy `main.js`, `manifest.json`, and `styles.css` into `<YourVault>/.obsidian/plugins/live-reading/`.

---

## Usage & Shortcuts

- **`Ctrl/Cmd + E`**, **top-right book/pencil icon**, or **bottom-right status bar switcher**: Toggle Live Reading on or off.
- **`Alt + Click`** on the top-right pencil icon (or Command Palette → `Live Reading: Open in native reading view`): Open the current tab in Obsidian's native HTML reading view.
- **Left-click a link**: Open in the current tab.
- **`Ctrl/Cmd + Click` or middle-click a link**: Open in a new tab.
- **`Space` / `Shift + Space`**: Smooth page scroll down or up.

---

## Settings

- **Take over native reading view** *(default: ON)* — Intercept `Ctrl/Cmd+E` and native reading view buttons.
- **Reading mode scope** *(default: Current tab only)* — Choose between per-tab (Obsidian style) or all open Markdown tabs (Morz style).
- **Allow toggling task checkboxes** *(default: ON)* — Allow checking or unchecking tasks while in reading mode.
- **Single-click to open links** *(default: ON)* — Open links and tags on a single left-click.
- **Hide edit-only controls** *(default: ON)* — Hide `</>` block edit buttons, table row/column add and drag handles, and `+ Add property`.
- **Lock inline title** *(default: ON)* — Make the inline note title non-editable while reading.
- **Show status bar indicator** *(default: ON)* — Display a clickable `Live Reading` badge in the status bar.

---

## How It Works

1. **Per-editor CodeMirror 6 extension (`src/cm-extension.ts`)**: Uses a CM6 `StateField` to provide `EditorState.readOnly`, `EditorView.editable.of(false)`, and a `transactionFilter` that blocks user mutations and pointer selection updates while converting `scrollIntoView` jumps into pure scroll effects and allowing remote sync and intentional checkbox edits.
2. **Safe cursor parking (`findSafeCursorPosition`)**: Parks the hidden CM6 selection on a blank line outside YAML frontmatter, code fences, and `$$` math blocks (with plain-text and CSS fallbacks for notes without blank lines) so every syntax element stays fully rendered.
3. **Capture-phase DOM controller (`src/dom-handler.ts` & `src/link-parser.ts`)**: Intercepts clicks inside `.cm-content` in capture phase to prevent widget, table, or callout edit activation while preserving native browser text selection, folding, copy-code buttons, single-click link opening, and checkbox toggling.
4. **Native view & UI synchronization (`src/main.ts`)**: Wraps `MarkdownView.prototype.setState` / `getState` and `markdown:toggle-preview`, keeping both the top-right view toggle button and the bottom-right status bar switcher and popup menu in sync.

---

## Development & Testing

```bash
npm install
npm run typecheck   # TypeScript strict type checking
npm run lint        # Obsidian official ESLint review checks
npm test            # Run automated unit & regression tests (36 cases)
npm run build       # Build production main.js bundle
npm run dev         # Watch mode for active development
```

---

## Release Workflow

```bash
npm version 1.0.1
git push origin main --follow-tags
```

Pushing a version tag (e.g., `1.0.1`, without a `v` prefix) triggers `.github/workflows/release.yml`, which automatically runs typecheck, lint, tests, builds `main.js`, and creates a GitHub Release with `main.js`, `manifest.json`, and `styles.css`.

---

## License

[MIT](LICENSE)
