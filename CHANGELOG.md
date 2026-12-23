# Changelog

All notable changes to **Live Reading** will be documented in this file.

## [1.0.7] - 2026-12-23

### Fixed
- **Obsidian 1.16.2+ mobile reading toggle & checkmark sync**: Fixed an issue on Obsidian Mobile 1.16.2 where tapping the **Read** button while in reading mode did not switch back to editing mode and did not display the active checkmark (`✓`). Tapping **Read** now smoothly toggles between reading and editing modes (restoring Source mode if you entered from Source mode) with the checkmark accurately appearing in reading mode and clearing upon returning to editing mode.
- **Direct mode switching from mobile & pane menus**: Selecting **Source mode** or **Live Preview** from the note options menu while in reading mode now exits reading mode directly into the chosen mode without affecting other menu actions (such as Rename) or causing any desktop toolbar shift.

## [1.0.6] - 2026-12-19

### Added
- **Smart table selection (in-cell text & multi-column box selection)**:
  - Dragging, double-clicking, or triple-clicking inside a single table cell selects exact text within that cell.
  - Dragging across cells automatically switches to rectangular cell selection—supporting single-column vertical selection, multi-column blocks, and multi-row ranges with a single continuous outer border matching Live Preview.
  - Pressing `Ctrl/Cmd+C` (or right-clicking **Copy**) copies the selected cells in tab-separated format ready to paste into Excel, spreadsheets, or notes; clicking outside the table or pressing `Escape` immediately clears the selection.

### Fixed
- **Selection & cursor handoff on "Edit this note"**: Selecting text in reading mode and clicking **Edit this note** in the right-click menu now immediately switches to Live Preview with the selected text revealed in Markdown source and the editor cursor focused right where you selected (or right-clicked), ready to edit without losing your place.
- **Sticky table selection on hover**: Releasing the mouse after dragging across a table always ends selection immediately—moving the pointer over the table afterward never auto-selects or extends cells.
- **Markdown edge cases**:
  - Clicking an external Markdown image (`![alt](https://...)`) no longer opens the image URL in the browser.
  - A stray unclosed `[[` earlier on a line no longer prevents clicking a valid `[[wikilink]]` later on the same line.
  - Notes with code blocks containing text after triple backticks or notes without blank lines containing `**bold**` / `~~strikethrough~~` now stay cleanly rendered without revealing syntax.
  - Closing a reading tab directly no longer leaves stale state behind.

### Improved
- **Faster, lighter, and more reliable**: Streamlined the plugin and its styles for noticeably snappier table selection, scrolling, and mode switching across large notes and tables.

## [1.0.5] - 2026-12-19

### Fixed
- **Zero layout shift on note Properties**: Stopped hiding the **"+ Add property"** button at the bottom of the Properties panel when switching to reading mode, eliminating the vertical jump where note content shifted upward.
- **Native Properties interaction**: Note Properties (including adding or editing properties, clicking links/tags, and folding) now behave consistently with Obsidian's native reading view while keeping the note body strictly read-only.

## [1.0.4] - 2026-12-17

### Fixed
- **Zero layout shift when hiding top editing toolbars**: Switching into reading mode now visually hides top-docked Markdown editing toolbars while preserving their row space, completely eliminating the vertical jump where note content previously shifted upward.
- **All Editing Toolbar display modes hidden reliably**: Fixed an issue where floating, fixed, cMenu, and cursor-following toolbars remained visible after entering reading mode. All display modes now hide cleanly while reading and reappear immediately when returning to editing mode or switching to an editing tab (without affecting side-by-side editing panes or `Ctrl/Cmd+F` search).

### Improved
- **Broader editing plugin compatibility**: Automatically recognizes and hides a wide range of third-party Markdown formatting and selection toolbar plugins (including Editing Toolbar, cMenu, Highlightr, Selection Toolbar, Floaty Toolbar, Awesome Format Bar, Make.md formatting bars, and other floating formatting toolbars) and prevents selection-triggered toolbars from popping up while dragging text in reading mode.
- **Major runtime & scrolling performance boost**: Significantly reduced background work while scrolling long notes, switching tabs, clicking links, and toggling reading mode—making repeated mode switches, long-note browsing, and link lookups noticeably faster and smoother.

## [1.0.3] - 2026-12-16

### Added
- **Show line numbers setting** *(enabled by default)*: Added a **Show line numbers** toggle in settings. Keep it on to preserve line numbers from Live Preview, or turn it off to hide line numbers in reading mode while keeping heading and list fold arrows intact.
- **Hide Markdown editing tools setting** *(enabled by default)*: Added a **Hide Markdown editing tools** toggle in settings so third-party Markdown editing toolbars (such as Editing Toolbar and cMenu, including fixed and selection-following bars) automatically hide in reading mode and reappear when returning to editing mode or switching to an editing tab.

## [1.0.2] - 2026-12-13

### Fixed
- **Text selection & copy**: You can now drag-select text smoothly across paragraphs, headings, lists, tables, callouts, properties, and page margins—with visible selection highlights and reliable `Ctrl/Cmd+C` copying (double-click, triple-click, and `Shift+Click` also work as expected).
- **Right-click context menu**: Right-clicking in reading mode now shows a clean, single reading menu (Copy, Search in vault, Select all, Edit this note, plus Obsidian's native link and image menus) and closes properly when clicking elsewhere, scrolling, or pressing `Escape`.
- **Accidental callout folding**: Dragging to select text inside a collapsible callout title no longer folds or unfolds the callout.

### Improved
- **Full link & footnote navigation**: Supports all native Obsidian link shortcuts—single-click (current tab), `Ctrl/Cmd+Click` or middle-click (new tab), `Ctrl/Cmd+Alt+Click` (split right), and `Ctrl/Cmd+Alt+Shift+Click` (new window)—plus clicking footnotes to jump smoothly between references and definitions.
- **Keyboard reading & split panes**: Supports `↑/↓`, `PageUp/PageDown`, `Home/End`, `Space/Shift+Space` scrolling, `Ctrl/Cmd+A` to select only the current note's body, `Escape` to clear selection, and clicking an inactive split pane to focus it without entering edit mode.
- **Faster & lighter**: Removed unnecessary background work and UI redraws for snappier dragging, clicking, tab switching, and opening long notes.

## [1.0.1] - 2026-12-12

### Fixed
- **Status bar editor mode popup menu**: Reliably detects and patches Obsidian's status bar mode menu (including popout windows and theme-customized icons) so the checkmark (`✓`) stays on **Reading view** while Live Reading is active.
- **Mode switching lock-up prevention**: Clicking **Live Preview** or **Source mode** in the status bar menu now cleanly exits Live Reading into the chosen mode without getting stuck, while `Alt+Click` on **Reading view** opens Obsidian's native Reading View.
- **Menu isolation**: Prevents touching unrelated larger menus such as the tab **More options (`...`)** menu.

## [1.0.0] - 2026-12-12

### Added
- **Unified Reading Mode powered by Live Preview**: Keeps Reading Mode on the exact same CodeMirror 6 Live Preview renderer for 100% visual consistency and zero layout shift.
- **Native Toggle Takeover**: Intercepts Obsidian's top-right Reading/Editing button, `Ctrl/Cmd+E` (`markdown:toggle-preview`), bottom-right status bar mode switcher, and default Reading View tabs.
- **Native UI Sync**: Automatically updates both the top-right header button and bottom-right status bar icon/popup menu checkmark while in Live Reading.
- **Source Mode Memory & Direct Switching**: Remembers when Reading Mode was entered from Source Mode (`Ctrl/Cmd+E` returns to Source Mode), and supports switching directly from Live Reading to Source Mode anytime.
- **Zero Syntax Reveal & Strict Read-Only**: Parks the CM6 cursor safely away from syntax nodes and blocks pointer selection/editing transactions while preserving native browser text selection & `Ctrl/Cmd+C` copy.
- **Reading-Friendly Interactions**:
  - Single left-click opens wikilinks, Markdown links (including balanced parentheses and `<angle brackets>`), external URLs, and tags (`Ctrl/Cmd+Click` or middle-click for new tab).
  - Task list checkboxes (`- [ ]` / `- [x]` and custom statuses, including inside Callouts) remain clickable without moving the cursor or revealing syntax.
  - Heading/list/Callout folding, copy-code buttons, Outline jumps, and `Ctrl/Cmd+F` search all work seamlessly.
  - Edit-only controls (`</>` block edit buttons, table row/col add & drag handles, cursor, active-line highlight) are hidden, and the inline note title is locked.
- **Flexible Scope & Escape Hatch**: Per-tab or global toggle scope, plus `Live Reading: Open in native reading view` (or `Alt+Click` on the toggle button) whenever Obsidian's original HTML reading view is needed.
