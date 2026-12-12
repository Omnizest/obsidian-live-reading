---
title: Obsidian Full Syntax Test
aliases:
  - 全语法测试
  - Live Reading Fixture

tags:
  - obsidian
  - test/syntax
created: 2026-12-12
---

# 一级标题 **粗体** 与 `行内代码` #标题标签

## 二级标题 [[内部链接|别名]] & [External](https://example.com)

### 三级标题 $E = mc^2$

这是一段包含各种行内语法的正文：**加粗**、*斜体*、***粗斜体***、~~删除线~~、==高亮文本==、`inline code`、<u>下划线HTML</u>、行内公式 $\sum_{i=1}^n i = \frac{n(n+1)}{2}$、脚注引用[^1]，以及 Obsidian 注释 %%这是隐藏注释%%。 ^para-block-id

## 链接、双链、嵌入与标签

- 双链：[[目标笔记]]、[[目标笔记|显示别名]]、[[目标笔记#子标题|带标题别名]]、[[目标笔记#^abc123]]、[[#二级标题]]
- Markdown 链接：[Obsidian](https://obsidian.md)、[Wikipedia](https://en.wikipedia.org/wiki/Markdown_(markup))、[空格路径](<Folder/My Note (2026).md>)、[编码路径](docs/sub%20note.md)、[带提示](https://example.com "Tooltip")
- 裸链接与自动链接：https://example.org、(<https://github.com/obsidianmd>)、obsidian://open?vault=Demo&file=Home、mailto:test@example.com，以及句末标点 https://example.com/path。
- 嵌入：![[assets/demo.png|400]]、![[其他笔记#摘要]]、![普通图片](assets/pic.png)
- 标签：#obsidian #pkm/live-reading #中文_标签 #2026/计划（非标签纯数字 #12345）

## 列表与任务清单

- 无序列表 1
  - 嵌套子项 1.1
- [ ] 待办任务一
- [x] 已完成任务二
  - [ ] 嵌套子任务 2.1
  - [/] 进行中自定义任务 2.2
  - [-] 已取消自定义任务 2.3
1. [ ] 有序任务一
2) [x] 括号有序任务二

## 引用与 Callout

> 普通引用块
> 第二行引用

> [!note] 普通提示卡片
> 卡片内正文，带 [[双链]] 与 **加粗**。

> [!tip]+ 可折叠展开卡片
> - [ ] Callout 里的待办任务 1
> - [x] Callout 里的已完成任务 2
>
> > [!warning]- 嵌套折叠警告
> > - [ ] 嵌套 Callout 里的任务 3

## 代码块（含空行与嵌套围栏）

```typescript
function greet(name: string): string {
  // 代码块内包含空行

  return `Hello, ${name}!`;
}
```

~~~python
def add(a, b):

    return a + b
~~~

````markdown
```js
console.log("nested fence");
```
````

```mermaid
graph LR
  A[Live Preview] --> B[Live Reading]
```

## 块级公式（含空行）

$$
f(x) = \int_{-\infty}^{\infty} \hat{f}(\xi)\,e^{2 \pi i \xi x}\,d\xi

g(x) = x^2 + 1
$$

## 表格

| 功能 | 实时阅览 | Live Reading | 备注 |
| :--- | :---: | :---: | ---: |
| **样式一致** | ✅ | ✅ | 零跳动 |
| `表格渲染` | ✅ | ✅ | [[表格说明]] |
| 外链 | ✅ | ✅ | [文档](https://obsidian.md) |

---

***

___

[^1]: 这是文末脚注内容。
