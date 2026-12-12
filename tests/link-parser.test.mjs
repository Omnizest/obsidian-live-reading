import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { loadSourceModule } from "./test-helper.mjs";

let linkParser;

describe("Obsidian Link & Tag Parser", () => {
  before(async () => {
    linkParser = await loadSourceModule("src/link-parser.ts");
  });

  describe("Wikilinks", () => {
    it("resolves plain, aliased, heading, block-ref, and local wikilinks", () => {
      const line =
        "See [[Note A]], [[Note B|Alias]], [[Note C#Heading|H]], [[Note D#^blk1]], and [[#Local]].";

      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("Note A")),
        { kind: "internal", target: "Note A" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("Alias")),
        { kind: "internal", target: "Note B" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("|H")),
        { kind: "internal", target: "Note C#Heading" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("^blk1")),
        { kind: "internal", target: "Note D#^blk1" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("#Local")),
        { kind: "internal", target: "#Local" }
      );
    });

    it("ignores embedded wikilinks `![[...]]`", () => {
      const line = "Image ![[assets/hero.png|400]] and ![[Note#Section]]";
      assert.equal(
        linkParser.resolveLinkInLine(line, line.indexOf("hero.png")),
        null
      );
      assert.equal(
        linkParser.resolveLinkInLine(line, line.indexOf("Section")),
        null
      );
    });
  });

  describe("Markdown links", () => {
    it("resolves external URLs, Wikipedia balanced parens, tooltips, and nested brackets", () => {
      const line1 = "Read [Obsidian](https://obsidian.md/plugins)";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line1, line1.indexOf("Obsidian")),
        { kind: "external", url: "https://obsidian.md/plugins" }
      );

      const line2 =
        "Wiki [Markdown](https://en.wikipedia.org/wiki/Markdown_(markup)) here";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line2, line2.indexOf("Markdown")),
        {
          kind: "external",
          url: "https://en.wikipedia.org/wiki/Markdown_(markup)",
        }
      );

      const line3 = 'Check [Example](https://example.com "Hover Title")';
      assert.deepEqual(
        linkParser.resolveLinkInLine(line3, line3.indexOf("Example")),
        { kind: "external", url: "https://example.com" }
      );

      const line4 = "Ref [Paper [1]](https://arxiv.org/abs/1234.5678)";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line4, line4.indexOf("Paper")),
        { kind: "external", url: "https://arxiv.org/abs/1234.5678" }
      );
    });

    it("resolves internal Markdown links with angle brackets, spaces, URL encoding, and anchors", () => {
      const line1 = "Open [Space Note](<Folder/My Note (2026).md>)";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line1, line1.indexOf("Space Note")),
        { kind: "internal", target: "Folder/My Note (2026).md" }
      );

      const line2 = "Open [Encoded](docs/sub%20note.md)";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line2, line2.indexOf("Encoded")),
        { kind: "internal", target: "docs/sub note.md" }
      );

      const line3 = "Jump [To Section](#section-2)";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line3, line3.indexOf("To Section")),
        { kind: "internal", target: "#section-2" }
      );
    });

    it("ignores Markdown images `![alt](url)`", () => {
      const line = "Logo ![Obsidian Logo](assets/logo.png)";
      assert.equal(
        linkParser.resolveLinkInLine(line, line.indexOf("Logo")),
        null
      );
    });
  });

  describe("Bare URLs, autolinks, and URI schemes", () => {
    it("resolves bare URLs and strips trailing English/Chinese punctuation and unbalanced parens", () => {
      const line1 = "Visit https://example.org/docs。";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line1, line1.indexOf("example.org")),
        { kind: "external", url: "https://example.org/docs" }
      );

      const line2 = "See (https://example.com/a(b)).";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line2, line2.indexOf("example.com")),
        { kind: "external", url: "https://example.com/a(b)" }
      );

      const line3 = "Auto <https://github.com/obsidianmd> and mailto:hi@example.com,";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line3, line3.indexOf("github.com")),
        { kind: "external", url: "https://github.com/obsidianmd" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line3, line3.indexOf("hi@example.com")),
        { kind: "external", url: "mailto:hi@example.com" }
      );

      const line4 = "Deep link obsidian://open?vault=Demo&file=Home";
      assert.deepEqual(
        linkParser.resolveLinkInLine(line4, line4.indexOf("obsidian://")),
        { kind: "external", url: "obsidian://open?vault=Demo&file=Home" }
      );
    });
  });

  describe("Obsidian hashtags", () => {
    it("resolves nested and CJK tags when allowTag=true, and rejects pure-numeric tags", () => {
      const line = "Tags: #obsidian #pkm/live-reading #中文_标签 #2026/计划 #12345";

      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("#obsidian") + 2, true),
        { kind: "tag", tag: "#obsidian" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("live-reading"), true),
        { kind: "tag", tag: "#pkm/live-reading" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("中文"), true),
        { kind: "tag", tag: "#中文_标签" }
      );
      assert.deepEqual(
        linkParser.resolveLinkInLine(line, line.indexOf("计划"), true),
        { kind: "tag", tag: "#2026/计划" }
      );
      assert.equal(
        linkParser.resolveLinkInLine(line, line.indexOf("#12345") + 2, true),
        null
      );
      assert.equal(
        linkParser.resolveLinkInLine(line, line.indexOf("#obsidian") + 2, false),
        null
      );
    });
  });
});
