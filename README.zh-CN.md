# Live Reading

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/Omnizest/obsidian-live-reading/actions/workflows/ci.yml/badge.svg)](https://github.com/Omnizest/obsidian-live-reading/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Omnizest/obsidian-live-reading)](https://github.com/Omnizest/obsidian-live-reading/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.5.0%2B-purple.svg)](https://obsidian.md)

> **Live Reading** 让 Obsidian 的阅读视图直接复用实时阅览（Live Preview）的 CodeMirror 6 渲染引擎，实现 100% 样式一致、零排版跳动、纯净只读且点击不露 Markdown 源码。

---

## 为什么需要 Live Reading？

在 Obsidian 中，**实时阅览（Live Preview）** 基于 CodeMirror 6，而**阅读视图（Reading view）** 使用另一套独立的静态 HTML 渲染器。当你刚在实时阅览里排好版，一点阅读视图，行距、换行、表格、Callout、主题样式和插件组件就经常发生跳动或明显差异。

参考 **Morz** 的单渲染链思路，**Live Reading** 在切换阅读模式时不切到另一套 HTML 渲染器，而是留在同一套实时阅览渲染引擎中进入纯净只读态，真正做到「所写即所读」。

---

## 核心特性

| 特性 | 说明 |
| :--- | :--- |
| **100% 样式一致** | 实时阅览与阅读模式共享同一套渲染，字体、段距、表格、Callout、主题和滚动位置零变化。 |
| **点击不露源码** | 无论点击还是拖选文字，都不会展开 `#`、`**`、`[[]]`、表格、Callout、LaTeX 公式或代码块源码。 |
| **原生界面无缝接管** | 直接接管 `Ctrl/Cmd+E`、右上角阅读/编辑切换按钮以及右下角状态栏模式图标和弹出菜单对勾。 |
| **友好兼容源码模式** | 从源码模式按 `Ctrl/Cmd+E` 进入阅读，再按一次自动回到源码模式；阅读态也可随时从状态栏切回源码模式。 |
| **支持勾选任务清单** | 阅读模式下可直接点击勾选/取消 `- [ ]` / `- [x]`（含嵌套任务和 Callout 内任务），其余内容严格只读。 |
| **单击直接打开链接** | 左键单击打开双链 `[[...]]`、Markdown 链接、外链和 `#标签`；`Ctrl/Cmd+点击` 或鼠标中键在新标签页打开。 |
| **原生划词复制** | 支持跨标题、表格、Callout 和代码块流畅拖选文字并 `Ctrl/Cmd+C` 复制，全程不触发源码展开。 |
| **大纲与搜索兼容** | 点击大纲标题或 `Ctrl/Cmd+F` 搜索跳转时会平滑滚动到目标位置，不会展开标题源码。 |
| **单标签 / 全局作用域** | 默认按当前标签页独立切换（Obsidian 习惯），也可在设置中改为所有 Markdown 标签页同步切换（Morz 习惯）。 |
| **保留原生阅读视图入口** | 如需使用 Obsidian 原生 HTML 阅读视图，执行命令 **Live Reading: Open in native reading view** 或 `Alt+点击` 右上角铅笔图标即可。 |

---

## 安装方式

### 方式一：Obsidian 社区插件市场（上架后推荐）
1. 打开 **设置 → 第三方插件**。
2. 搜索 **Live Reading**，点击安装并启用。

### 方式二：通过 GitHub Releases 手动安装
1. 前往最新 [GitHub Release](https://github.com/Omnizest/obsidian-live-reading/releases) 下载 `live-reading-<版本号>.zip` 压缩包。
2. 直接解压到 `<你的库>/.obsidian/plugins/` 目录下（解压后会得到 `live-reading/` 文件夹，内含 `main.js`、`manifest.json` 和 `styles.css`）。
3. 在 Obsidian 中打开 **设置 → 第三方插件**，刷新后开启 **Live Reading**。

### 方式三：通过 BRAT 安装
1. 在 Obsidian 社区插件市场安装 **BRAT** 插件。
2. 打开 BRAT 设置 → **Add Beta plugin** → 填入 `https://github.com/Omnizest/obsidian-live-reading`。
3. 在 **设置 → 第三方插件** 中开启 **Live Reading**。

### 方式四：从源码构建
```bash
git clone https://github.com/Omnizest/obsidian-live-reading.git
cd obsidian-live-reading
npm install
npm run build
```
将生成的 `main.js`、`manifest.json`、`styles.css` 复制到 `<你的库>/.obsidian/plugins/live-reading/`。

---

## 使用说明与快捷键

- **`Ctrl/Cmd + E`**、**右上角书本/铅笔图标** 或 **右下角状态栏模式菜单**：开启/退出 Live Reading。
- **`Alt + 点击`** 右上角铅笔图标（或命令面板执行 `Live Reading: Open in native reading view`）：在当前标签页切到 Obsidian 原生 HTML 阅读视图。
- **左键单击链接**：在当前标签页打开。
- **`Ctrl/Cmd + 点击` 或鼠标中键点击链接**：在新标签页打开。
- **`Space` / `Shift + Space`**：向下/向上平滑翻页。

---

## 设置项说明

- **Take over native reading view**（默认开启）：接管原生阅读视图按钮与 `Ctrl/Cmd+E` 快捷键。
- **Reading mode scope**（默认仅当前标签页）：可选仅当前标签页（Obsidian 风格）或所有 Markdown 标签页同步切换（Morz 风格）。
- **Allow toggling task checkboxes**（默认开启）：允许在阅读模式下勾选任务复选框。
- **Single-click to open links**（默认开启）：左键单击打开链接和标签。
- **Hide edit-only controls**（默认开启）：隐藏代码块/Callout 右上角 `</>` 编辑按钮、表格增删/拖拽手柄及 `+ 添加属性` 按钮。
- **Lock inline title**（默认开启）：阅读模式下锁定顶部行内文件名标题防误改。
- **Show status bar indicator**（默认开启）：在底部状态栏显示可点击的 `Live Reading` 指示徽章。

---

## 实现原理

1. **按编辑器实例隔离的 CM6 扩展（`src/cm-extension.ts`）**：通过 CodeMirror 6 `StateField` 为每个编辑器独立提供 `EditorState.readOnly`、`EditorView.editable.of(false)` 和 `transactionFilter`，拦截用户输入和选区跳转，把大纲/搜索的 `scrollIntoView` 转为纯滚动效果，同时放行外部文件同步和任务勾选修改。
2. **安全光标停靠（`findSafeCursorPosition`）**：进入阅读模式时自动把隐藏的 CM6 光标停靠到 YAML Frontmatter、代码块、块级公式之外的安全空行（无空行文档自动降级到纯文本位点或 CSS 兜底），保证全文所有元素维持完整渲染态。
3. **捕获阶段 DOM 交互层（`src/dom-handler.ts` & `src/link-parser.ts`）**：在捕获阶段拦截 `.cm-content` 内会触发编辑或源码展开的点击事件，同时保留浏览器原生划词复制、标题/Callout 折叠、复制代码按钮、单击链接跳转与任务勾选。
4. **原生视图与界面同步（`src/main.ts`）**：接管 `MarkdownView.prototype.setState` / `getState` 与 `markdown:toggle-preview`，并同步顶部切换按钮和底部状态栏图标及弹出菜单的对勾状态。

---

## 开发与测试

```bash
npm install
npm run typecheck   # TypeScript 严格类型检查
npm run lint        # Obsidian 官方 eslint-plugin-obsidianmd 审核检查
npm test            # 运行全部自动化单元测试与回归测试（36 项）
npm run build       # 构建生产版 main.js
npm run dev         # 开发监听模式
```

---

## 发布新版本流程

```bash
npm version 1.0.1
git push origin main --follow-tags
```

推送不带 `v` 前缀的版本标签（如 `1.0.1`）后，`.github/workflows/release.yml` 会自动运行类型检查、Lint、测试、打包 `main.js`，并发布附带 `main.js`、`manifest.json`、`styles.css` 的 GitHub Release。

---

## 开源协议

[MIT](LICENSE)
