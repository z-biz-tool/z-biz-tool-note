// src/lib/notePreview.ts 的回归（双链悬停预览 + 反向链接面板「出链」分区共用的派生函数）。
//
// Why 该测：出链/预览认出来的链接必须与 Rust extract_links 同口径
// （`[[目标#锚点|别名]]` 取目标、`![[嵌入]]` 也算），否则同一篇笔记在图谱里有 3 条链接、
// 在出链里只有 1 条，用户分不清哪边是对的。代码围栏/行内代码里的 [[x]] 是示例，不能被认成链接。
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractWikiLinks, excerptMarkdown } from "../src/lib/notePreview.ts";

test("出链：锚点与别名都剥掉，按目标去重保序", () => {
  const md = "看 [[Welcome|首页]] 和 [[Note B#sec]]，还有 [[Welcome#其他]]。";
  assert.deepEqual(
    extractWikiLinks(md).map(l => l.target),
    ["Welcome", "Note B"],
  );
});

test("出链：嵌入 ![[x]] 也算一条链接，embed 标记为 true", () => {
  const links = extractWikiLinks("![[图片.png]] 与 [[正文]]");
  assert.deepEqual(links, [
    { target: "图片.png", embed: true },
    { target: "正文", embed: false },
  ]);
  // 同一目标既有嵌入又有普通链接时只保留首次出现
  const dedup = extractWikiLinks("![[A]] 以及 [[A]]");
  assert.equal(dedup.length, 1);
});

test("出链：代码围栏、行内代码与 frontmatter 里的 [[x]] 不算", () => {
  const md = [
    "---",
    "title: x [[Front]]",
    "---",
    "```",
    "[[Fenced]]",
    "```",
    "行内 `[[Inline]]` 示例，真正链接 [[Real]]。",
  ].join("\n");
  assert.deepEqual(extractWikiLinks(md).map(l => l.target), ["Real"]);
});

test("摘要：跳过 frontmatter、标题行与代码围栏，拍平空白并截断", () => {
  const md = [
    "---",
    "tags: [a]",
    "---",
    "# 标题行",
    "",
    "第一段  正文",
    "第二行。",
    "```",
    "code line",
    "```",
    "收尾。",
  ].join("\n");
  const out = excerptMarkdown(md, 100);
  assert.equal(out.startsWith("第一段 正文"), true);
  assert.ok(out.includes("收尾。"));
  assert.ok(!out.includes("标题行"));
  assert.ok(!out.includes("code line"));
  const short = excerptMarkdown(md, 4);
  assert.equal(short, "第一段 …");
});

test("摘要：空正文返回空串", () => {
  assert.equal(excerptMarkdown("# 只有标题\n"), "");
});
