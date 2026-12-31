/**
 * 笔记内容派生的小工具：双链悬停预览卡片与「出链」分区共用。
 *
 * 与 Rust `extract::extract_links` 保持同一条口径（`[[目标#锚点|别名]]` 取 `目标`，
 * `![[嵌入]]` 也算一条链接）——预览、出链与图谱/反链对同一篇笔记应该认出一样的链接。
 */

export interface WikiLinkRef {
  /** 目标笔记名（已去掉 #锚点 与 |别名） */
  target: string;
  /** `[[目标#锚点]]` 里 `#` 之后的部分（没有则为空串）；`^block-id` 也在这里 */
  anchor: string;
  /** 是否是嵌入形式 `![[...]]` */
  embed: boolean;
}

/** 双链目标解析结果：给悬停预览卡 / 出链列表用 */
export interface WikiPreview {
  exists: boolean;
  path: string | null;
  title: string;
  excerpt: string;
}

function normalizeTarget(inner: string): string {
  return inner.split('|')[0].split('#')[0].trim();
}

/** `目标#锚点` 的锚点部分（`|` 之后是别名，不要）；没有 `#` 返回空串 */
export function wikiLinkAnchor(inner: string): string {
  const beforeAlias = inner.split('|')[0];
  const hash = beforeAlias.indexOf('#');
  return hash < 0 ? '' : beforeAlias.slice(hash + 1).trim();
}

function fenceMarkerOf(trimmed: string): string | null {
  const m = /^(`+|~+)/.exec(trimmed);
  return m ? m[1] : null;
}

function stripFrontmatterBlock(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

/**
 * 正文里的全部 wiki 双链（按出现顺序、按目标去重保留首次出现）。
 * 跳过 frontmatter、代码围栏与行内代码：那些是示例，不是链接。
 */
export function extractWikiLinks(markdown: string): WikiLinkRef[] {
  const out: WikiLinkRef[] = [];
  const seen = new Set<string>();
  let fence: string | null = null;
  for (const line of stripFrontmatterBlock(markdown).split(/\r?\n/)) {
    const trimmed = line.trimStart();
    const marker = fenceMarkerOf(trimmed);
    if (fence) {
      if (marker === fence && trimmed.slice(marker.length).trim() === '') fence = null;
      continue;
    }
    if (marker) { fence = marker; continue; }
    const noCode = line.replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
    const re = /(!?)\[\[([^\[\]\n]+?)\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(noCode))) {
      const target = normalizeTarget(m[2]);
      if (!target || seen.has(target)) continue;
      seen.add(target);
      out.push({ target, anchor: wikiLinkAnchor(m[2]), embed: m[1] === '!' });
    }
  }
  return out;
}

/**
 * 预览摘要：去掉 frontmatter、ATX 标题行与代码围栏，拍平空白，取前 `max` 个字符。
 * 正文为空（只有标题）时返回空串，让调用方决定显示什么。
 */
export function excerptMarkdown(markdown: string, max = 160): string {
  const lines: string[] = [];
  let fence: string | null = null;
  for (const line of stripFrontmatterBlock(markdown).split(/\r?\n/)) {
    const trimmed = line.trimStart();
    const marker = fenceMarkerOf(trimmed);
    if (fence) {
      if (marker === fence && trimmed.slice(marker.length).trim() === '') fence = null;
      continue;
    }
    if (marker) { fence = marker; continue; }
    if (/^#{1,6}(\s|$)/.test(trimmed)) continue;
    if (!line.trim()) continue;
    lines.push(line.trim());
  }
  const flat = lines.join(' ').replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : flat;
}
