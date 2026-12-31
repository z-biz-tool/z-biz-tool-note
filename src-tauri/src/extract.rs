//! 笔记元数据提取（标题、标签、链接），用于索引与图谱。
//!
//! 这里是全仓唯一一份实现：commands.rs 侧栏摘要、FTS 索引、增量更新都调用本模块，
//! 曾经 commands.rs 自己复制过三个同名私有函数，改一处漏一处。

/// 找到 YAML frontmatter：返回（块内文本, 正文）。
///
/// 只有"首行独占 `---`、后面还有独占的 `---` 闭合行"才算，正文里画的分割线不受影响。
fn split_frontmatter(content: &str) -> Option<(&str, &str)> {
    let body = content.strip_prefix('\u{feff}').unwrap_or(content);
    let first_line_end = body.find('\n').map(|i| i + 1).unwrap_or(body.len());
    if body[..first_line_end].trim_end() != "---" {
        return None;
    }
    let rest = &body[first_line_end..];
    let mut off = 0usize;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return Some((&rest[..off], &rest[off + line.len()..]));
        }
        off += line.len();
    }
    None
}

/// 去掉 frontmatter，只留正文（没有 frontmatter 时原样返回）
pub fn strip_frontmatter(content: &str) -> &str {
    split_frontmatter(content)
        .map(|(_, body)| body)
        .unwrap_or(content)
}

/// 去掉 ATX 标题前缀：`#` 到 `######` 后紧跟空白才算。
///
/// 原来只认 `# `（一级标题），于是 `## 会议纪要` 开头的笔记标题就成了
/// "## 会议纪要"，搜索结果、图谱节点、反链面板上都带着两个井号。
/// `#标签` 这种没有空格的不能当标题剥，否则 #work 会变成 work。
fn strip_heading_prefix(line: &str) -> &str {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return line;
    }
    let rest = &line[hashes..];
    match rest.chars().next() {
        Some(c) if c.is_whitespace() => rest.trim_start(),
        None => "",
        _ => line,
    }
}

/// 提取标题：第一条"有内容"的行（空行和只写了井号的行都跳过）
///
/// frontmatter 要先剥掉：否则一篇以 `---` 开头的笔记，标题就被提成了 `---`，
/// 搜索结果、图谱节点、反链面板上显示的全是 `---`。
pub fn extract_title(content: &str) -> String {
    let first = strip_frontmatter(content)
        .lines()
        .filter_map(|line| {
            let title = strip_heading_prefix(line.trim()).trim();
            (!title.is_empty()).then(|| title.to_string())
        })
        .next();
    match first {
        Some(title) if title.chars().count() > 50 => {
            let truncated: String = title.chars().take(50).collect();
            format!("{}...", truncated)
        }
        Some(title) => title,
        None => "无标题笔记".to_string(),
    }
}

/// 提取标签：先看 frontmatter 的 `tags:`，没有再退回正文的 `#tag`。
///
/// 口径跟前端 `lib/frontmatter.ts` 的 extractTagsSmart 一致（编辑器里的 FrontmatterMeta
/// 面板显示的就是那套）。原先这里只认 `#tag`，于是写了 `tags: [reading, work]` 的笔记
/// 在编辑器面板里有标签、侧栏「标签」列表和图谱里却一个都没有。
///
/// 2026-11-01 收紧正文 `#tag` 的判定（此前标签面板被代码碎片淹没）：
/// - 代码围栏（``` / ~~~）内的 `#` 一律不算 —— 技术笔记里色号 `#0000ff`、
///   shell 注释 `#0`、`#include` 全在围栏里，以前全被当成标签收进库；
/// - `#` 后第一个字符必须是字母 / 汉字 / 下划线（Obsidian 同款）——
///   `#0`、`#0000ff`、`#0（main` 这类纯数字/标点开头的一律排除；
/// - 行首标题（`# 标题`，# 后有空格）不算标签。
///
/// 结果排序：HashSet 的迭代顺序每次运行都不一样，侧栏标签会来回跳，所以固定排一次序。
pub fn extract_tags(content: &str) -> Vec<String> {
    let (block, body) = split_frontmatter(content).unwrap_or(("", content));
    let from_front = frontmatter_tags(block);
    if !from_front.is_empty() {
        return from_front;
    }
    let mut tags = std::collections::HashSet::new();
    let mut fence_open: Option<String> = None; // 开栏标记（``` 或 ~~~，等长闭合才算关）
    for line in body.lines() {
        let trimmed = line.trim_start();
        let marker: String = trimmed
            .chars()
            .take_while(|c| *c == '`' || *c == '~')
            .collect();
        match &fence_open {
            Some(open) => {
                // 栏内：只认等长同标记、后面没有别的内容的行作闭合
                if marker == *open && trimmed[marker.len()..].trim().is_empty() {
                    fence_open = None;
                }
                continue; // 栏内其余行一律不做标签提取
            }
            None => {
                if !marker.is_empty() {
                    fence_open = Some(marker);
                    continue;
                }
            }
        }
        for word in line.split_whitespace() {
            if !word.starts_with('#') || word.len() < 2 {
                continue;
            }
            let rest = &word[1..];
            // 标题前缀（# 后有空格）与纯数字/标点开头（色号、代码注释）都不算
            let first = rest.chars().next().unwrap_or(' ');
            if first.is_whitespace()
                || !(first.is_alphabetic()
                    || ('\u{4e00}'..='\u{9fff}').contains(&first)
                    || first == '_')
            {
                continue;
            }
            let tag = rest
                .trim_matches(|c: char| {
                    !c.is_alphanumeric() && !('\u{4e00}'..='\u{9fff}').contains(&c) && c != '_'
                })
                .to_string();
            if !tag.is_empty() && tag.chars().count() < 20 {
                tags.insert(tag);
            }
        }
    }
    let mut out: Vec<String> = tags.into_iter().collect();
    out.sort();
    out
}

/// frontmatter 里 `tags:` 的三种写法：`tags: [a, b]`、`tags: a`、`tags:` + 后续 `- a` 列表
///
/// 空行一律跳过：所见即所得编辑器把这篇笔记存一次，YAML 会被重排成
/// `tags:` + 空行 + `- reading`（合法 YAML，只是中间多了空行），
/// 之前这里把空行当列表结束，于是编辑一次标签就全丢了。
fn frontmatter_tags(block: &str) -> Vec<String> {
    frontmatter_list(block, "tags:")
}

/// 读 frontmatter 里某个列表字段（`tags:` / `aliases:`），三种写法都认：
/// `key: [a, b]`、`key: a`、`key:` + 后续 `- a` 列表；空行跳过（编辑器存一次会重排出空行）。
fn frontmatter_list(block: &str, key: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut in_list = false;
    for line in block.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if in_list {
            match trimmed.strip_prefix("- ") {
                Some(item) => {
                    push_tag(&mut out, item);
                    continue;
                }
                None => in_list = false,
            }
        }
        let Some(raw) = trimmed.strip_prefix(key) else {
            continue;
        };
        let raw = raw.trim();
        if raw.is_empty() {
            in_list = true;
            continue;
        }
        let inner = raw.trim_start_matches('[').trim_end_matches(']');
        for item in inner.split(',') {
            push_tag(&mut out, item);
        }
    }
    out
}

/// 提取别名：只认 frontmatter 的 `aliases:`（与前端 `extractAliasesSmart` 同口径）。
///
/// 别名用来让 `[[别名]]` 解析到笔记本身（对齐 Obsidian）：正文里没有别名语法，
/// 所以不像标签那样有正文兜底。值的形状（内联列表/块列表/单值/引号）与 tags 共用一套解析。
pub fn extract_aliases(content: &str) -> Vec<String> {
    let (block, _) = split_frontmatter(content).unwrap_or(("", content));
    frontmatter_list(block, "aliases:")
}

fn push_tag(out: &mut Vec<String>, raw: &str) {
    let v = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_string();
    if !v.is_empty() && !out.contains(&v) {
        out.push(v);
    }
}

/// 提取 `[[link]]` 格式的双向链接
///
/// 目标取「第一个 `|` 之前」再「第一个 `#` 之前」的部分：
/// `[[目标#锚点|别名]]` → `目标`。此前只剥锚点不剥别名，
/// `[[Welcome|首页]]` 会被整条提为 `Welcome|首页`，反链与图谱静默丢链。
/// `![[嵌入]]` 与普通链接同等对待（Obsidian 图谱也是把嵌入算作链接）。
pub fn extract_links(content: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut i = 0;
    let bytes = content.as_bytes();
    while i < content.len() {
        if bytes[i] == b'[' && i + 1 < content.len() && bytes[i + 1] == b'[' {
            let start = i + 2;
            if let Some(end) = content[start..].find("]]") {
                let raw_link = &content[start..start + end];
                let link = raw_link
                    .split('|')
                    .next()
                    .unwrap_or(raw_link)
                    .split('#')
                    .next()
                    .unwrap_or(raw_link)
                    .trim()
                    .to_string();
                if !link.is_empty() && seen.insert(link.clone()) {
                    links.push(link);
                }
                i = start + end + 2;
                continue;
            }
        }
        i += 1;
    }
    links
}

/// 在正文里找「标题作为**纯文本**出现、但没有被 `[[双链]]` 包住」的行（未链接提及）。
///
/// 判定口径：
/// - 跳过 frontmatter 与代码围栏（``` / ~~~ 内不认，行内代码不管）
/// - 出现位置必须落在词边界：前后不能是字母/数字/下划线（`Codex` 不算 `Code` 的提及，
///   中文标题夹在句子中间时，两侧通常是被断为标点的冒号/逗号，照常命中）
/// - 落在任意 `[[...]]` 区间里的不算（那已经是链接了）
///
/// 返回每行一条截断到 100 字的预览；没有命中返回空 vec。
pub fn find_unlinked_mentions(content: &str, title: &str) -> Vec<String> {
    let title = title.trim();
    if title.is_empty() {
        return Vec::new();
    }
    let body = strip_frontmatter(content);
    let mut out: Vec<String> = Vec::new();
    let mut fence_open: Option<String> = None;
    let is_word_char = |c: char| c.is_alphanumeric() || c == '_';

    for line in body.lines() {
        let trimmed = line.trim_start();
        let marker: String = trimmed
            .chars()
            .take_while(|c| *c == '`' || *c == '~')
            .collect();
        match &fence_open {
            Some(open) => {
                if marker == *open && trimmed[marker.len()..].trim().is_empty() {
                    fence_open = None;
                }
                continue;
            }
            None => {
                if !marker.is_empty() {
                    fence_open = Some(marker);
                    continue;
                }
            }
        }
        if !line.contains(title) {
            continue;
        }
        // 本行所有 [[...]] 的区间（字节范围，起点含 '['、终点指向 ']]' 的起点）
        let mut link_spans: Vec<(usize, usize)> = Vec::new();
        let mut from = 0usize;
        while let Some(rel) = line[from..].find("[[") {
            let start = from + rel;
            if let Some(end_rel) = line[start + 2..].find("]]") {
                let end = start + 2 + end_rel;
                link_spans.push((start, end));
                from = end + 2;
            } else {
                break;
            }
        }
        let mut hit = false;
        for (idx, _) in line.match_indices(title) {
            let before = line[..idx].chars().next_back();
            let after = line[idx + title.len()..].chars().next();
            let boundary_ok = |c: Option<char>| c.is_none_or(|c| !is_word_char(c));
            if !boundary_ok(before) || !boundary_ok(after) {
                continue;
            }
            let in_link = link_spans.iter().any(|(s, e)| idx > *s && idx < *e);
            if in_link {
                continue;
            }
            hit = true;
            break;
        }
        if hit {
            out.push(if line.chars().count() > 100 {
                let truncated: String = line.chars().take(100).collect();
                format!("{}…", truncated)
            } else {
                line.to_string()
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_from_h1() {
        assert_eq!(extract_title("# Hello"), "Hello");
    }

    #[test]
    fn title_from_first_text() {
        assert_eq!(extract_title("Just a note"), "Just a note");
    }

    #[test]
    fn title_empty() {
        assert_eq!(extract_title(""), "无标题笔记");
    }

    #[test]
    fn title_truncates_long() {
        let long = "a".repeat(80);
        let t = extract_title(&long);
        assert!(t.len() <= 53); // 50 chars + "..."
    }

    #[test]
    fn tags_basic() {
        let v = extract_tags("hello #work and #life");
        assert!(v.contains(&"work".to_string()));
        assert!(v.contains(&"life".to_string()));
    }

    #[test]
    fn tags_dedup() {
        let v = extract_tags("#work #work");
        assert_eq!(v.len(), 1);
    }

    #[test]
    fn tags_inline_order_is_stable() {
        // HashSet 迭代顺序不保证稳定，侧栏标签会来回跳；固定排序后两次调用必须一致
        assert_eq!(extract_tags("#b #a #c"), extract_tags("#c #b #a"));
        assert_eq!(extract_tags("#b #a #c"), vec!["a", "b", "c"]);
    }

    #[test]
    fn tags_from_frontmatter_inline_list() {
        assert_eq!(
            extract_tags("---\ntags: [alpha, beta]\n---\n# 标题\n"),
            vec!["alpha", "beta"]
        );
        // 带引号的 YAML 流式写法
        assert_eq!(
            extract_tags("---\ntags: [\"a b\", 'c']\n---\n"),
            vec!["a b", "c"]
        );
    }

    #[test]
    fn tags_from_frontmatter_block_list() {
        let src = "---\ntitle: 年度\naliases: [x, y]\ntags:\n  - reading\n  - work\n---\n正文\n";
        assert_eq!(extract_tags(src), vec!["reading", "work"]);
    }

    #[test]
    fn tags_from_frontmatter_scalar() {
        assert_eq!(extract_tags("---\ntags: reading\n---\n"), vec!["reading"]);
    }

    #[test]
    fn frontmatter_tags_win_over_inline() {
        let v = extract_tags("---\ntags: [only]\n---\n# 正文里的 #tag 不算\n");
        assert_eq!(v, vec!["only"]);
    }

    #[test]
    fn inline_fallback_ignores_frontmatter_comments() {
        // frontmatter 里的 `# …` 是 YAML 注释，不能当标签
        let src = "---\ntitle: x   # 这不是标签\n---\n正文 #work\n";
        assert_eq!(extract_tags(src), vec!["work"]);
    }

    #[test]
    fn aliases_from_frontmatter_all_shapes() {
        // 内联列表 / 块列表（编辑器重排后会多空行）/ 单值 / 引号 / 去重
        assert_eq!(
            extract_aliases("---\naliases: [首页, home]\n---\n正文\n"),
            vec!["首页", "home"]
        );
        assert_eq!(
            extract_aliases("---\naliases:\n\n  - 首页\n  - \"home\"\n---\n"),
            vec!["首页", "home"]
        );
        assert_eq!(extract_aliases("---\naliases: home\n---\n"), vec!["home"]);
        assert_eq!(
            extract_aliases("---\naliases: [a, 'a', a]\n---\n"),
            vec!["a"]
        );
    }

    #[test]
    fn aliases_only_from_frontmatter() {
        // 正文里的 `aliases:` 不是元数据；没有 frontmatter 就是空
        assert!(extract_aliases("aliases: [x]\n正文\n").is_empty());
        assert!(extract_aliases("---\ntags: [a]\n---\n").is_empty());
    }

    #[test]
    fn title_skips_frontmatter() {
        // 修复前：第一行 `---` 被提成标题，搜索结果和图谱节点上显示的都是 `---`
        assert_eq!(extract_title("---\ntags: [a]\n---\n# 真标题\n"), "真标题");
        assert_eq!(
            extract_title("---\ntitle: x\n---\n\n正文开头\n"),
            "正文开头"
        );
    }

    #[test]
    fn title_keeps_plain_and_hr_content() {
        // 正文中间的 `---`（分割线）不该被当成 frontmatter 开头
        assert_eq!(extract_title("# T\n\n---\n\n分隔线之后\n"), "T");
        // 没有闭合的 --- 就还是普通正文
        assert_eq!(extract_title("---\n没有闭合\n"), "---");
    }

    #[test]
    fn strip_frontmatter_passthrough() {
        assert_eq!(
            strip_frontmatter("# 无 frontmatter\n"),
            "# 无 frontmatter\n"
        );
        assert_eq!(strip_frontmatter("---\na: 1\n---\n正文\n"), "正文\n");
    }

    #[test]
    fn title_strips_any_heading_level() {
        // 修复前只认 "# "，二到六级标题带着井号进搜索结果和图谱节点
        assert_eq!(extract_title("## 二级标题"), "二级标题");
        assert_eq!(extract_title("###### 六级"), "六级");
        // 七个井号不是 ATX 标题，原样留着
        assert_eq!(extract_title("####### 不是标题"), "####### 不是标题");
    }

    #[test]
    fn title_keeps_hashtag_that_is_not_a_heading() {
        // `#work` 没有空格，是标签不是标题，井号不能被剥掉
        assert_eq!(extract_title("#work 开头的一行"), "#work 开头的一行");
    }

    #[test]
    fn title_skips_empty_heading_lines() {
        // 敲完 `# ` 还没写字的空标题行，不该把标题吞成空串
        assert_eq!(extract_title("# \n# \n真正的开头\n"), "真正的开头");
        assert_eq!(extract_title("###\n\n"), "无标题笔记");
    }

    #[test]
    fn title_truncates_long_heading_too() {
        // 修复前 `# ` 那一支直接返回，长标题不截断，只有纯文本首行才截
        let long = format!("# {}", "标".repeat(80));
        let t = extract_title(&long);
        assert_eq!(t.chars().count(), 53); // 50 字 + "..."
        assert!(t.ends_with("..."));
    }

    #[test]
    fn tags_survive_editor_round_trip() {
        // 这就是 Tiptap 把上面那篇笔记存一次之后落盘的字节（实测从演示区读出来的）：
        // 每行之间插了空行、列表缩进没了 —— 合法 YAML，但旧解析器把空行当列表结束
        let mangled = "---\n\ntags:\n\n- reading\n- 长期计划\n\n---\n\n正文\n";
        assert_eq!(
            extract_tags(mangled),
            vec!["reading".to_string(), "长期计划".to_string()]
        );
    }

    #[test]
    fn tags_allow_long_cjk_tag() {
        // 长度上限原先按字节算（tag.len()）：7 个汉字就 21 字节，整条标签被静默丢掉
        let v = extract_tags("#一个很长的中文标签名称");
        assert_eq!(v, vec!["一个很长的中文标签名称".to_string()]);
    }

    #[test]
    fn tags_drop_overlong_ascii_tag() {
        // 超过 20 个字符仍然丢掉：那是句子里被误当标签的 #词
        assert!(extract_tags("#aaaaaaaaaaaaaaaaaaaaaaaaa").is_empty());
    }

    #[test]
    fn links_basic() {
        let v = extract_links("see [[Note A]] and [[Note B#section]]");
        assert_eq!(v, vec!["Note A".to_string(), "Note B".to_string()]);
    }

    #[test]
    fn links_alias_stripped() {
        // `[[目标|别名]]` / `[[目标#锚点|别名]]` 的目标都不该带别名尾巴
        let v = extract_links("[[Welcome|首页]] and [[Note B#sec|别名]]");
        assert_eq!(v, vec!["Welcome".to_string(), "Note B".to_string()]);
    }

    #[test]
    fn links_embed_counted() {
        // ![[嵌入]] 与 Obsidian 一致算作链接（图谱里会出现嵌入目标）
        let v = extract_links("![[Embedded Note]]");
        assert_eq!(v, vec!["Embedded Note".to_string()]);
    }

    #[test]
    fn links_unclosed_ignored() {
        let v = extract_links("oops [[broken");
        assert!(v.is_empty());
    }

    #[test]
    fn unlinked_mention_plain_text_found() {
        let v = find_unlinked_mentions("参考了 Welcome 的结构，后面再补。", "Welcome");
        assert_eq!(v.len(), 1);
        assert!(v[0].contains("Welcome"));
    }

    #[test]
    fn unlinked_mention_inside_wikilink_excluded() {
        let v = find_unlinked_mentions("看 [[Welcome]] 和 [[Welcome#小节|别名]]", "Welcome");
        assert!(v.is_empty(), "已链接的不算未链接提及: {:?}", v);
    }

    #[test]
    fn unlinked_mention_word_boundary_respected() {
        // Codex 不是 Code 的提及
        let v = find_unlinked_mentions("这里只提到 Codex", "Code");
        assert!(v.is_empty());
        // 两侧是空白/标点则算
        let v2 = find_unlinked_mentions("这里提到 Code。", "Code");
        assert_eq!(v2.len(), 1);
    }

    #[test]
    fn unlinked_mention_code_fence_skipped() {
        let src = "```\nWelcome\n```\n正文。";
        assert!(find_unlinked_mentions(src, "Welcome").is_empty());
    }

    #[test]
    fn unlinked_mention_frontmatter_skipped() {
        let src = "---\ntitle: Welcome\n---\n正文没有归属。";
        assert!(find_unlinked_mentions(src, "Welcome").is_empty());
    }

    #[test]
    fn unlinked_mention_cjk_mid_sentence() {
        let v = find_unlinked_mentions("读书笔记：这篇带 YAML 头，标题取正文第一行。", "读书笔记");
        assert_eq!(v.len(), 1);
    }

    #[test]
    fn unlinked_mention_mixed_linked_and_plain_lines() {
        let src = "[[Welcome]] 已链接。\n另一行纯文本提到 Welcome 一下。";
        let v = find_unlinked_mentions(src, "Welcome");
        assert_eq!(v.len(), 1);
        assert!(v[0].contains("纯文本"));
    }
}
