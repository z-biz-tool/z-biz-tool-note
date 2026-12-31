/**
 * 笔记摘要的归一化：Rust `read_all_notes` 返回的是 snake_case（`file_path`），
 * 而 App 的 `refreshKnowledgeIndex` 读的是 `filePath`。桥层原先原样透传，
 * 于是桌面端每条摘要都被 `if (!n.filePath) return;` 静默丢掉（图谱为空、标签 notes 是 undefined）。
 * 这里收口成唯一一份「Rust 摘要 → 前端摘要」的映射，两种拼写都认，缺省字段补空。
 */

export interface NoteSummary {
  filePath: string;
  title: string;
  tags: string[];
  links: string[];
  aliases: string[];
}

export function normalizeNoteSummaries(raw: unknown): NoteSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((n): n is Record<string, unknown> => !!n && typeof n === 'object')
    .map((n) => ({
      filePath: String(n.filePath ?? n.file_path ?? ''),
      title: String(n.title ?? ''),
      tags: Array.isArray(n.tags) ? (n.tags as unknown[]).map(String) : [],
      links: Array.isArray(n.links) ? (n.links as unknown[]).map(String) : [],
      aliases: Array.isArray(n.aliases) ? (n.aliases as unknown[]).map(String) : [],
    }))
    .filter((n) => !!n.filePath);
}
