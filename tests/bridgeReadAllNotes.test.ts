// src/lib/noteSummary.ts normalizeNoteSummaries 的回归 + 桥层接线的静态核对。
//
// Why 该测（本轮发现并修复的真 bug）：
//   Rust NoteSummary 序列化出来是 snake_case（file_path），而 App 的 refreshKnowledgeIndex
//   读的是 n.filePath —— 桥层原先原样透传，桌面端每条摘要都被 `if (!n.filePath) return;`
//   静默丢掉：图谱为空、标签挂的 notes 列表是 undefined。
//   这里把「Tauri 侧返回 snake_case」的形状喂给归一化函数，钉住字段名与默认值；
//   再静态核对桥层 read-all-notes 真的调了它（纯函数测盯不住调用点）。
//
// 跑法：node --experimental-strip-types --test tests/bridgeReadAllNotes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { normalizeNoteSummaries } from "../src/lib/noteSummary.ts";

test("Rust 的 file_path 归一化成 filePath，缺省字段补空", () => {
  const out = normalizeNoteSummaries([
    { file_path: "/vault/Home.md", title: "Home", tags: ["a"], links: ["B"], aliases: ["首页"] },
    // 老形状/缺字段：aliases 缺失、tags 非数组都不该让前端炸
    { file_path: "/vault/Legacy.md", title: "Legacy", tags: null },
  ]);
  assert.deepEqual(out[0], {
    filePath: "/vault/Home.md",
    title: "Home",
    tags: ["a"],
    links: ["B"],
    aliases: ["首页"],
  });
  assert.equal(out[1].filePath, "/vault/Legacy.md");
  assert.deepEqual(out[1].tags, []);
  assert.deepEqual(out[1].links, []);
  assert.deepEqual(out[1].aliases, []);
});

test("已经 camelCase 的摘要（浏览器演示区形状）原样通过", () => {
  const out = normalizeNoteSummaries([
    { filePath: "demo/Welcome.md", title: "Welcome", tags: ["demo"], links: [], aliases: [] },
  ]);
  assert.equal(out[0].filePath, "demo/Welcome.md");
  assert.equal(out[0].title, "Welcome");
});

test("null / 空 / 没有路径的垃圾项都安全降级", () => {
  assert.deepEqual(normalizeNoteSummaries(null), []);
  assert.deepEqual(normalizeNoteSummaries(undefined), []);
  assert.deepEqual(normalizeNoteSummaries("oops"), []);
  assert.deepEqual(normalizeNoteSummaries([null, 42, { title: "无路径" }]), []);
});

test("桥层 read-all-notes 必须调用归一化（否则桌面端图谱为空的老 bug 回来）", () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const bridge = readFileSync(path.resolve(here, "../src/lib/electronAPI.ts"), "utf8");
  const start = bridge.indexOf("case 'read-all-notes': {");
  assert.ok(start >= 0, "桥层找不到 read-all-notes 的 Tauri 分支");
  const body = bridge.slice(start, start + 600);
  assert.ok(
    body.includes("normalizeNoteSummaries("),
    "read-all-notes 的 Tauri 分支必须过 normalizeNoteSummaries（file_path → filePath）",
  );
});
