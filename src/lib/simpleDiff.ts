// 行级简单 diff（版本历史「对比当前」用）。
//
// 为什么自己写：仓库不引新依赖是硬约束，而版本对比只需要最朴素的行级 LCS：
// 旧版哪几行没了（del）、新版哪几行加了（add）、其余原样（same）。
// 不做词级高亮、不管行内移动 —— 那是 diff 库的活，对笔记版本回溯来说过重。

export type DiffLineType = 'same' | 'add' | 'del';

export interface DiffLine {
  type: DiffLineType;
  text: string;
}

/** LCS 动态规划表的上限（a.length * b.length）：超过就退化为「整段删+整段加」 */
const MAX_CELLS = 250_000;

const splitLines = (text: string): string[] => text.replace(/\r\n/g, '\n').split('\n');

/**
 * 计算 oldText → newText 的行级差异。
 *
 * 算法：先剥掉公共前缀与公共后缀（最常见的情况：只改了几行，中间大片不变），
 * 只对中间段做 LCS。中间段太大（两边都是几万字且毫无公共部分）时放弃对齐，
 * 直接 old 全 del + new 全 add —— 结果依然正确，只是不够精细。
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  // 公共前缀
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  // 公共后缀（不能与前缀重叠）
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) suffix++;

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) out.push({ type: 'same', text: a[i] });

  if (aMid.length === 0 && bMid.length === 0) {
    // 完全一致
  } else if (aMid.length === 0) {
    for (const t of bMid) out.push({ type: 'add', text: t });
  } else if (bMid.length === 0) {
    for (const t of aMid) out.push({ type: 'del', text: t });
  } else if (aMid.length * bMid.length > MAX_CELLS) {
    for (const t of aMid) out.push({ type: 'del', text: t });
    for (const t of bMid) out.push({ type: 'add', text: t });
  } else {
    out.push(...lcsDiff(aMid, bMid));
  }

  for (let i = a.length - suffix; i < a.length; i++) out.push({ type: 'same', text: a[i] });
  return out;
}

/** 中间的 LCS 对齐：标准的自底向上 DP + 正序回溯 */
function lcsDiff(a: string[], b: string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  // dp[i][j] = a[i..] 与 b[j..] 的 LCS 长度
  const dp = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[at(i, j)] = a[i] === b[j]
        ? dp[at(i + 1, j + 1)] + 1
        : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) {
      out.push({ type: 'del', text: a[i] });
      i++;
    } else {
      out.push({ type: 'add', text: b[j] });
      j++;
    }
  }
  while (i < n) out.push({ type: 'del', text: a[i++] });
  while (j < m) out.push({ type: 'add', text: b[j++] });
  return out;
}

/** 差异统计：给「+N 行 / −M 行」摘要用 */
export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.type === 'add') added++;
    else if (l.type === 'del') removed++;
  }
  return { added, removed };
}
