export interface TextRange { from: number; to: number }
export interface TextSearchOptions { caseSensitive: boolean; wholeWord: boolean }

const wordChar = /[\p{L}\p{N}\p{M}_-]/u;

/** UTF-16 offsets, like textarea.selectionStart/End. Search and replacement are literal. */
export function findSourceMatches(text: string, query: string, options: TextSearchOptions): TextRange[] {
  if (!query) return [];
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(escaped, options.caseSensitive ? 'gu' : 'giu');
  const matches: TextRange[] = [];
  for (const hit of text.matchAll(regex)) {
    const from = hit.index;
    const to = from + hit[0].length;
    if (options.wholeWord) {
      const before = Array.from(text.slice(Math.max(0, from - 2), from)).pop() ?? '';
      const after = Array.from(text.slice(to, to + 2))[0] ?? '';
      if (wordChar.test(before) || wordChar.test(after)) continue;
    }
    matches.push({ from, to });
  }
  return matches;
}

/** Current selection is authoritative, including a cursor moved by the user. */
export function sourceMatchIndex(matches: TextRange[], selection: TextRange, direction: -1 | 0 | 1 = 0): number {
  if (!matches.length) return -1;
  const exact = matches.findIndex(m => m.from === selection.from && m.to === selection.to);
  if (exact >= 0) return (exact + direction + matches.length) % matches.length;
  if (direction === -1) {
    for (let i = matches.length - 1; i >= 0; i--) {
      if (matches[i].to <= selection.from) return i;
    }
    return matches.length - 1;
  }
  const after = matches.findIndex(m => m.from >= (direction === 1 ? selection.to : selection.from));
  return after < 0 ? 0 : after;
}

export function replaceSourceMatches(
  text: string, query: string, replacement: string, options: TextSearchOptions,
  selection: TextRange, all = false,
): { text: string; selection: TextRange } {
  const matches = findSourceMatches(text, query, options);
  const index = sourceMatchIndex(matches, selection);
  if (index < 0) return { text, selection };
  const targets = all ? matches : [matches[index]];
  let next = text;
  for (const { from, to } of [...targets].reverse()) {
    // String.replace would interpret $&, $1 etc. User replacement text is literal.
    next = next.slice(0, from) + replacement + next.slice(to);
  }
  const end = targets[0].from + replacement.length;
  const remaining = findSourceMatches(next, query, options);
  const nextIndex = sourceMatchIndex(remaining, { from: end, to: end });
  return { text: next, selection: remaining[nextIndex] ?? { from: end, to: end } };
}
