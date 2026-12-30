// 标签固定（openidea / JetBrains 同款）：被固定的标签排在前面、不显示关闭按钮，
// 「关闭其他 / 关闭右侧 / 关闭全部」都跳过它们。纯函数集中在这里，App / TabsBar 只做接线。

/** 固定/取消固定：返回新集合（不可变，调用方直接换 state） */
export function toggleTabPin(pinned: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(pinned);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** 稳定分区：固定的在前、未固定的在后，两组各自保持原相对顺序 */
export function orderPinnedFirst<T extends { id: string }>(tabs: readonly T[], pinned: ReadonlySet<string>): T[] {
  if (pinned.size === 0) return [...tabs];
  const head: T[] = [];
  const tail: T[] = [];
  for (const t of tabs) (pinned.has(t.id) ? head : tail).push(t);
  return [...head, ...tail];
}

/** 改名/移动后让固定集合里的 id 跟着路径走（reroot 返回 null 表示丢弃这条） */
export function remapTabPins(pinned: ReadonlySet<string>, reroot: (id: string) => string | null): Set<string> {
  const next = new Set<string>();
  for (const id of pinned) {
    const mapped = reroot(id);
    if (mapped) next.add(mapped);
  }
  return next;
}
