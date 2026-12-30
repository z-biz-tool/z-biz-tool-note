// src/lib/tabPins.ts 的回归（openidea 同款标签固定）。
//
// Why 该测：固定标签的三条不变量都是"看起来没 bug、其实错位"的静默错误：
//   1) 固定后必须稳定挪到最前（两组各自保序）
//   2) 改名/移动目录后钉住的 id 得跟着路径走，否则钉了个永远匹配不到的幽灵 id
//   3) 取消固定/删除文件后集合里不能留残渣
import { test } from "node:test";
import assert from "node:assert/strict";
import { installHooks } from "./helpers/hooks.ts";

installHooks();

const { toggleTabPin, orderPinnedFirst, remapTabPins } = await import("../src/lib/tabPins.ts");

test("toggleTabPin 固定/取消固定往返", () => {
  const base = new Set<string>();
  const pinned = toggleTabPin(base, "/a.md");
  assert.ok(pinned.has("/a.md"));
  assert.ok(!base.has("/a.md"), "不可变：不能改原集合");
  const unpinned = toggleTabPin(pinned, "/a.md");
  assert.ok(!unpinned.has("/a.md"));
});

test("orderPinnedFirst：固定的在前，两组各自保持原相对顺序", () => {
  const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  const out = orderPinnedFirst(tabs, new Set(["c", "b"]));
  assert.deepEqual(out.map(t => t.id), ["b", "c", "a", "d"]);
});

test("orderPinnedFirst：没有固定时原样返回副本", () => {
  const tabs = [{ id: "a" }, { id: "b" }];
  const out = orderPinnedFirst(tabs, new Set());
  assert.deepEqual(out.map(t => t.id), ["a", "b"]);
  assert.notEqual(out, tabs, "返回新数组，避免调用方误改 state");
});

test("remapTabPins：改名跟随路径，重命名目录连带子路经", () => {
  const pinned = new Set(["/dir/a.md", "/dir/sub/b.md", "/other/c.md"]);
  const next = remapTabPins(pinned, id =>
    id === "/dir" ? "/renamed"
      : id.startsWith("/dir/") ? "/renamed" + id.slice("/dir".length)
      : id,
  );
  assert.deepEqual([...next].sort(), ["/other/c.md", "/renamed/a.md", "/renamed/sub/b.md"]);
});

test("remapTabPins：映射为 null 的条目被丢弃（文件被删）", () => {
  const pinned = new Set(["/gone.md", "/keep.md"]);
  const next = remapTabPins(pinned, id => (id === "/gone.md" ? null : id));
  assert.deepEqual([...next], ["/keep.md"]);
});
