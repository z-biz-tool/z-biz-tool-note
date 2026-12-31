// src/lib/frontmatter.ts renameTagInContent 的回归（标签重命名/合并）。
//
// Why 该测：标签改名是**批量改写用户所有笔记**的动作，误替换的代价很高：
//   - #workshop 不能被 #work 的改名误伤
//   - 代码围栏里的 #work、行首 `# work` 标题都不能动
//   - frontmatter 的其它字段、正文排版必须一个字节不动
//   - 合并到已存在的标签时要正确去重
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./helpers/hooks.ts";

installHooks();

const { renameTagInContent } = await import("../src/lib/frontmatter.ts");

test("frontmatter 块列表：精确改名，其它标签与正文不动", () => {
  const src = "---\ntags:\n  - work\n  - life\n---\n# 标题\n正文 #work 一段。\n";
  const out = renameTagInContent(src, "work", "job");
  assert.ok(out.includes("- job"));
  assert.ok(out.includes("- life"));
  assert.ok(out.includes("正文 #job 一段。"));
  assert.ok(!out.includes("#work"));
});

test("正文 token：前缀不误伤（#workshop 保持原样）", () => {
  const out = renameTagInContent("用 #work 和 #workshop 还有 #work/x，", "work", "job");
  assert.equal(out, "用 #job 和 #workshop 还有 #job/x，");
});

test("嵌套标签：子树前缀一起改名", () => {
  const src = "---\ntags:\n  - work/project-a\n  - work\n---\n";
  const out = renameTagInContent(src, "work", "job");
  assert.ok(out.includes("- job/project-a"));
  assert.ok(out.includes("- job"));
});

test("代码围栏与行首标题不动", () => {
  const src = "```\n#work\n```\n\n# work\n\n真正标签 #work\n";
  const out = renameTagInContent(src, "work", "job");
  assert.ok(out.includes("```\n#work\n```"));
  assert.ok(out.includes("# work"), "行首标题不是标签");
  assert.ok(out.includes("真正标签 #job"));
});

test("标点边界：token 两端的标点保留", () => {
  const out = renameTagInContent("(#work) 和「#work」！", "work", "job");
  // 「(#work)」中 token 以 '#' 开头吗？'(' 在前 ⇒ 按提取口径不算标签，原样保留
  assert.equal(out, "(#work) 和「#work」！");
});

test("逗号紧贴的形式保留逗号", () => {
  // 提取口径按空白切词：标点要贴着词尾、后面再有空白（`#work, 明天`）
  const out = renameTagInContent("今天 #work, 明天 #work. 完成", "work", "job");
  assert.equal(out, "今天 #job, 明天 #job. 完成");
});

test("合并到已有标签：frontmatter 去重", () => {
  const src = "---\ntags: [work, life]\n---\n";
  const out = renameTagInContent(src, "work", "life");
  // 两条都叫 life ⇒ 去重后只剩一条
  const matches = out.match(/life/g) || [];
  assert.equal(matches.length, 1);
});

test("没有命中时原样返回（调用方可跳过写盘）", () => {
  const src = "---\ntags:\n  - life\n---\n正文没有那个标签。\n";
  assert.equal(renameTagInContent(src, "work", "job"), src);
});

test("无 frontmatter 的纯正文也能改名", () => {
  const out = renameTagInContent("#work 开头的一段", "work", "job");
  assert.equal(out, "#work 开头的一段".replace("#work", "#job"));
});
