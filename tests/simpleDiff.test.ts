// src/lib/simpleDiff.ts 的回归（版本历史「对比当前」）。
//
// Why 该测：diff 的错误不抛异常，只是红绿标错行 —— 只有真对比过才知道。
// 这里钉死三条不变量：
//   1) diff 的每一行拼回去必须能还原出 old/new 各自的全文
//   2) 完全相同的两段文本不产生任何 add/del
//   3) 大段无公共部分的兜底路径也不丢行
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./helpers/hooks.ts";

installHooks();

const { diffLines, diffStats } = await import("../src/lib/simpleDiff.ts");

const rebuild = (lines: { type: string; text: string }[], keep: "old" | "new") => {
  const picked = lines
    .filter((l) => (keep === "old" ? l.type !== "add" : l.type !== "del"))
    .map((l) => l.text);
  return picked.join("\n");
};

test("相同文本：全 same、无增删", () => {
  const text = "a\nb\nc";
  const d = diffLines(text, text);
  assert.ok(d.every((l) => l.type === "same"));
  assert.deepEqual(diffStats(d), { added: 0, removed: 0 });
});

test("只加了一行：中间出现 add", () => {
  const d = diffLines("a\nb", "a\nb\nc");
  assert.deepEqual(d.map((l) => l.type), ["same", "same", "add"]);
  assert.equal(rebuild(d, "old"), "a\nb");
  assert.equal(rebuild(d, "new"), "a\nb\nc");
});

test("改一行：旧行 del、新行 add，且能分别还原原文", () => {
  const oldT = "# 标题\n第一段\n第三段";
  const newT = "# 标题\n第二段\n第三段";
  const d = diffLines(oldT, newT);
  assert.equal(rebuild(d, "old"), oldT);
  assert.equal(rebuild(d, "new"), newT);
  assert.ok(d.some((l) => l.type === "del" && l.text === "第一段"));
  assert.ok(d.some((l) => l.type === "add" && l.text === "第二段"));
  assert.deepEqual(diffStats(d), { added: 1, removed: 1 });
});

test("删除开头整段也能正确还原旧文", () => {
  const oldT = "x\ny\nz\nw";
  const newT = "z\nw";
  const d = diffLines(oldT, newT);
  assert.equal(rebuild(d, "old"), oldT);
  assert.equal(rebuild(d, "new"), newT);
});

test("CRLF 与 LF 应当等价（只差换行符不算改内容）", () => {
  const d = diffLines("a\r\nb\r\n", "a\nb");
  // "a\nb\n" vs "a\nb"：去掉尾空行差异以外没有内容行增删
  assert.ok(!d.some((l) => l.type === "del" && l.text.includes("\r")));
});

test("超大且毫无公共部分：兜底路径保留全部旧行与新行", () => {
  const n = 600; // 600*600 = 360000 > MAX_CELLS
  const oldLines = Array.from({ length: n }, (_, i) => `old-${i}`);
  const newLines = Array.from({ length: n }, (_, i) => `new-${i}`);
  const oldT = oldLines.join("\n");
  const newT = newLines.join("\n");
  const d = diffLines(oldT, newT);
  assert.equal(rebuild(d, "old"), oldT);
  assert.equal(rebuild(d, "new"), newT);
  assert.deepEqual(diffStats(d), { added: n, removed: n });
});
