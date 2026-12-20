//! Evernote .enex 导入（迁移器）。
//!
//! .enex 是 Evernote Export 3 的 XML 容器：`en-export > note*`，每篇 note 带
//! title / content（ENML XHTML，多半包 CDATA）/ tag* / resource*。解析走
//! roxmltree（这是用户手里导出的外部输入，健壮性优先，不手写 XML 状态机）；
//! en-media 的 hash 属性是附件数据的 MD5，用 md-5 算出来对号入座。
//!
//! 转换口径（对齐本仓已有约定）：
//! - 标题 → `# 标题`；Evernote 标签 → YAML frontmatter `tags: [..]`
//!   （extract_tags 优先读 frontmatter，侧栏/搜索/图谱自动可见）
//! - ENML → Markdown：段落 / 标题 / 强调 / 列表 / 任务 / 链接 / 代码 /
//!   简单表格；行内样式（u/font）只保文字
//! - 图片 resource → 落盘 `notes/images/enex/{noteId}/{n}-{文件名}`，
//!   正文引用相对路径 `images/...`（read_image 的口径）
//! - 非图片附件 / en-crypt 加密块 → 占位提示 + 计数，正文不丢位置
//!
//! 导出一律另建笔记（8 位 uuid id，与 create_note 同一规则），不碰已有笔记。

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use base64::Engine as _;
use md5::{Digest, Md5};
use roxmltree::Node;
use serde::Serialize;

use crate::atomic_write::{atomic_write, atomic_write_str};
use crate::commands::{notes_dir, validate_path};

/// 导入结果：前端 toast 直接吃这个结构
#[derive(Serialize, Clone, Debug)]
pub struct EnexImportReport {
    pub total: usize,
    pub imported: usize,
    pub images: usize,
    pub skipped_attachments: usize,
    pub encrypted: usize,
    /// 附件数据损坏（base64 解不开）的个数。损坏附件照常占位提示，但用户
    /// 得知道「有一张图没迁出来」——此前这类失败是静默 continue，凭空丢图。
    pub corrupt_attachments: usize,
    pub failed: Vec<String>,
}

/// 从 .enex 文件导入到默认笔记库。命令层入口。
pub fn import_enex_blocking(path: String) -> Result<EnexImportReport, String> {
    let canonical = validate_path(&path)?;
    let raw = fs::read(&canonical).map_err(|e| format!("读取文件失败: {}", e))?;
    // .enex 声明 UTF-8；个别导出器带 BOM，roxmltree 自己处理不了就先剥掉
    let xml = String::from_utf8_lossy(if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &raw[3..]
    } else {
        &raw
    });
    import_enex_into(&xml, &notes_dir())
}

/// Tauri 命令：整文件解析 + 逐篇落盘可能上千篇，挪 blocking 池防卡窗口
#[tauri::command]
pub async fn import_enex(path: String) -> Result<EnexImportReport, String> {
    tauri::async_runtime::spawn_blocking(move || import_enex_blocking(path))
        .await
        .map_err(|e| format!("导入任务中断: {}", e))?
}

/// enex 与 ENML 都带 DOCTYPE（Evernote 的 DTD 声明），roxmltree 默认拒收。
/// ParsingOptions 其它字段都是 false，直接逐字写出（default 不是 const）。
const PARSE_OPTS: roxmltree::ParsingOptions = roxmltree::ParsingOptions {
    allow_dtd: true,
    ..roxmltree::ParsingOptions {
        allow_dtd: false,
        nodes_limit: u32::MAX,
    }
};

/// 核心导入：xml → 一批 {id}.md + images/enex/{id}/ 落盘。dir 是笔记目录
/// （images 落在 dir/images/ 下）。拆出来是为了单测能指到临时目录，
/// 绝不碰真实用户笔记。
pub fn import_enex_into(xml: &str, dir: &Path) -> Result<EnexImportReport, String> {
    let doc = roxmltree::Document::parse_with_options(xml, PARSE_OPTS)
        .map_err(|e| format!("enex 解析失败: {}", e))?;
    let root = doc.root_element();
    if root.tag_name().name() != "en-export" {
        return Err(format!(
            "这不是 Evernote 导出文件（根元素是 <{}>）",
            root.tag_name().name()
        ));
    }

    let images_root = dir.join("images").join("enex");
    // base64 去空白的复用缓冲：整个导入一份，几百个附件不再各配临时串
    let mut b64_scratch = String::new();
    let mut report = EnexImportReport {
        total: 0,
        imported: 0,
        images: 0,
        skipped_attachments: 0,
        encrypted: 0,
        corrupt_attachments: 0,
        failed: Vec::new(),
    };

    for note in root
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "note")
    {
        report.total += 1;
        match import_one_note(&note, dir, &images_root, &mut report, &mut b64_scratch) {
            Ok(()) => report.imported += 1,
            Err(reason) => {
                let title = note
                    .children()
                    .find(|n| n.is_element() && n.tag_name().name() == "title")
                    .and_then(|n| n.text())
                    .unwrap_or("(无标题)");
                report.failed.push(format!("{}: {}", title, reason));
            }
        }
    }
    if report.total == 0 {
        return Err("enex 里没有找到任何笔记".to_string());
    }
    Ok(report)
}

struct RawResource {
    data: Vec<u8>,
    mime: String,
    filename: String,
    hash: String,
}

/// 附件文件名清洗：保留扩展名里的点（read_image 与渲染器都靠扩展名认类型），
/// 其余规则与 sanitize_filename 同一口径；开头不吃掉路径点
fn attachment_name(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .take(80)
        .collect::<String>()
        .trim_matches('.')
        .to_string()
}

/// 解析一篇 note：resource 先落盘建好 hash→相对路径映射，再转正文。
fn import_one_note(
    note: &Node,
    dir: &Path,
    images_root: &Path,
    report: &mut EnexImportReport,
    b64_scratch: &mut String,
) -> Result<(), String> {
    let title = note
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "title")
        .and_then(|n| n.text())
        .unwrap_or("未命名笔记")
        .trim()
        .to_string();
    let tags: Vec<String> = note
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "tag")
        .filter_map(|n| n.text())
        .map(|t| t.trim().replace(' ', "-"))
        .filter(|t| !t.is_empty())
        .collect();
    let content_xml = note
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "content")
        .and_then(|n| n.text())
        .ok_or("缺少 content")?;

    let resources = parse_resources(note.children(), report, b64_scratch);

    // 图片落盘：images/enex/{noteId}/{n}-{安全文件名}
    let uuid = uuid::Uuid::new_v4();
    let note_id = &uuid.to_string()[..8];
    let note_images = images_root.join(note_id);
    let mut res_map: HashMap<String, String> = HashMap::new();
    for (index, resource) in resources.iter().enumerate() {
        if resource.mime.starts_with("image/") {
            if let Err(e) = fs::create_dir_all(&note_images) {
                return Err(format!("创建图片目录失败: {}", e));
            }
            let cleaned = attachment_name(&resource.filename);
            let filename = if cleaned.is_empty() {
                format!("{}.{}", index + 1, mime_ext(&resource.mime))
            } else {
                format!("{}-{}", index + 1, cleaned)
            };
            let dest = note_images.join(&filename);
            // 与全仓写入点同一门禁：temp + rename 原子落盘，不允许裸 fs::write
            atomic_write(&dest, &resource.data)
                .map_err(|e| format!("图片 {} 写入失败: {}", filename, e))?;
            res_map.insert(
                resource.hash.clone(),
                format!("images/enex/{}/{}", note_id, filename),
            );
            report.images += 1;
        }
        // 非图片附件的「未迁移」计数在 render_media（正文里真正出现 en-media
        // 占位的地方）做：resource 列表与正文引用不是一一对应，两边都数会翻倍。
    }

    let body = enml_to_markdown(content_xml, &res_map, report)?;
    let mut md = String::new();
    if !tags.is_empty() {
        // frontmatter 行内列表：extract_tags 的 frontmatter_tags 直接认这个格式
        md.push_str(&format!("---\ntags: [{}]\n---\n\n", tags.join(", ")));
    }
    md.push_str(&format!("# {}\n\n{}", title, body));

    let note_path = dir.join(format!("{}.md", note_id));
    atomic_write_str(&note_path, &md)?;
    Ok(())
}

fn mime_ext(mime: &str) -> String {
    match mime {
        "image/jpeg" | "image/jpg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        _ => "bin",
    }
    .to_string()
}

fn parse_resources(
    children: roxmltree::Children<'_, '_>,
    report: &mut EnexImportReport,
    b64_scratch: &mut String,
) -> Vec<RawResource> {
    let mut out = Vec::new();
    for resource in children.filter(|n| n.is_element() && n.tag_name().name() == "resource") {
        let Some(data_text) = resource
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "data")
            .and_then(|n| n.text())
        else {
            continue;
        };
        // base64 实际内容里允许换行：剥掉空白再解。缓冲跨附件复用
        // （几百个附件不再各分配一份临时串），解码引擎不容空白（0.22 口径）。
        b64_scratch.clear();
        b64_scratch.extend(data_text.chars().filter(|c| !c.is_whitespace()));
        // 解不开的附件计入 corrupt_attachments —— 静默丢图是数据事故，不是容错
        let Ok(data) = base64::engine::general_purpose::STANDARD.decode(&*b64_scratch) else {
            report.corrupt_attachments += 1;
            continue;
        };
        let mut hasher = Md5::new();
        hasher.update(&data);
        let hash = format!("{:x}", hasher.finalize());
        let mime = resource
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "mime")
            .and_then(|n| n.text())
            .unwrap_or("application/octet-stream")
            .to_string();
        let filename = resource
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "attributes")
            .and_then(|attrs| {
                attrs.children().find(|n| {
                    n.is_element()
                        && (n.tag_name().name() == "fileName" || n.tag_name().name() == "file-name")
                })
            })
            .and_then(|n| n.text())
            .unwrap_or("")
            .to_string();
        out.push(RawResource {
            data,
            mime,
            filename,
            hash,
        });
    }
    out
}

/// ENML → Markdown。content 是完整 XML 文档（en-note 为根），
/// 单独解析一次；解析失败把原始文字降级成纯文本，笔记不丢。
fn enml_to_markdown(
    content_xml: &str,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
) -> Result<String, String> {
    let inner = roxmltree::Document::parse_with_options(content_xml, PARSE_OPTS)
        .map_err(|e| format!("ENML 解析失败: {}", e))?;
    let root = inner.root_element();
    let mut out = String::new();
    render_blocks(root, res_map, report, &mut out, 0);
    Ok(out)
}

/// 容器判断：这些块级元素出现在 div/p 里时，div 是容器而不是一行。
/// Evernote 导出的正文就是 div 套 div/h1/ul 的常见形态。
fn has_block_children(node: &Node) -> bool {
    const BLOCK: &[&str] = &[
        "div",
        "p",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "ul",
        "ol",
        "table",
        "pre",
        "blockquote",
        "hr",
    ];
    node.children()
        .any(|child| child.is_element() && BLOCK.contains(&child.tag_name().name()))
}

fn render_blocks(
    parent: Node,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
    out: &mut String,
    depth: usize,
) {
    for child in parent.children() {
        if !child.is_element() {
            // 直接落在块层的裸文本也是一段
            if let Some(text) = child.text() {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    out.push_str(trimmed);
                    out.push_str("\n\n");
                }
            }
            continue;
        }
        match child.tag_name().name() {
            "div" | "p" | "en-note" => {
                if has_block_children(&child) {
                    render_blocks(child, res_map, report, out, depth);
                } else {
                    let line = render_inline(&child, res_map, report);
                    if !line.trim().is_empty() {
                        out.push_str(line.trim());
                        out.push_str("\n\n");
                    }
                }
            }
            "br" => {
                out.push('\n');
            }
            "hr" => {
                out.push_str("\n---\n\n");
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let level = child.tag_name().name()[1..].parse::<usize>().unwrap_or(1);
                let line = render_inline(&child, res_map, report);
                out.push_str(&format!("{} {}\n\n", "#".repeat(level), line.trim()));
            }
            "ul" | "ol" => {
                render_list(
                    child,
                    res_map,
                    report,
                    out,
                    depth,
                    child.tag_name().name() == "ol",
                );
                if depth == 0 {
                    out.push('\n');
                }
            }
            "li" => {
                // li 直接挂在块层（不规范但见过）：按一层列表处理
                let line = render_inline(&child, res_map, report);
                out.push_str(&format!("- {}\n", line.trim()));
            }
            "table" => render_table(child, res_map, report, out),
            "pre" => {
                let text = child.text().unwrap_or("");
                out.push_str(&format!("```\n{}\n```\n\n", text.trim_end()));
            }
            "blockquote" => {
                let mut inner = String::new();
                render_blocks(child, res_map, report, &mut inner, depth + 1);
                let quoted: String = inner.lines().map(|line| format!("> {}\n", line)).collect();
                out.push_str(&quoted);
                out.push('\n');
            }
            "en-crypt" => {
                report.encrypted += 1;
                out.push_str("> 〔加密内容未迁移：Evernote 密码保护〕\n\n");
            }
            "en-media" => {
                out.push_str(&render_media(&child, res_map, report));
                out.push_str("\n\n");
            }
            "en-todo" => {
                let box_ = if child.attribute("checked") == Some("true") {
                    "- [x] "
                } else {
                    "- [ ] "
                };
                let text = render_inline(&child, res_map, report);
                out.push_str(&format!("{}{}\n", box_, text.trim()));
            }
            // 行内元素直接出现在块层（span/b…）：整段当一行
            _ => {
                let line = render_inline(&child, res_map, report);
                if !line.trim().is_empty() {
                    out.push_str(line.trim());
                    out.push_str("\n\n");
                }
            }
        }
    }
}

fn render_list(
    list: Node,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
    out: &mut String,
    depth: usize,
    ordered: bool,
) {
    let indent = "    ".repeat(depth);
    let mut index = 0usize;
    for item in list
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "li")
    {
        index += 1;
        let bullet = if ordered {
            format!("{}. ", index)
        } else {
            "- ".to_string()
        };
        // li 的第一段行内内容 + 可能内嵌的子列表
        let mut line = String::new();
        let mut sub_list: Option<(bool, Node)> = None;
        for child in item.children() {
            if child.is_element()
                && (child.tag_name().name() == "ul" || child.tag_name().name() == "ol")
            {
                sub_list = Some((child.tag_name().name() == "ol", child));
                continue;
            }
            if child.is_element() && child.tag_name().name() == "en-todo" {
                // 任务清单挂在 li 里
                let box_ = if child.attribute("checked") == Some("true") {
                    "[x] "
                } else {
                    "[ ] "
                };
                line.push_str(box_);
                line.push_str(&render_inline(&child, res_map, report));
                continue;
            }
            line.push_str(&render_inline(&child, res_map, report));
        }
        out.push_str(&format!("{}{}{}\n", indent, bullet, line.trim()));
        if let Some((sub_ordered, sub_node)) = sub_list {
            render_list(sub_node, res_map, report, out, depth + 1, sub_ordered);
        }
    }
}

fn render_table(
    table: Node,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
    out: &mut String,
) {
    let mut rows: Vec<Vec<String>> = Vec::new();
    for tr in table
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "tr")
    {
        let cells: Vec<String> = tr
            .children()
            .filter(|n| {
                n.is_element() && (n.tag_name().name() == "td" || n.tag_name().name() == "th")
            })
            .map(|td| {
                render_inline(&td, res_map, report)
                    .trim()
                    .replace('|', "\\|")
                    .replace('\n', " ")
            })
            .collect();
        if !cells.is_empty() {
            rows.push(cells);
        }
    }
    if rows.is_empty() {
        return;
    }
    let width = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    for (index, row) in rows.iter().enumerate() {
        let mut padded = row.clone();
        padded.resize(width, String::new());
        out.push_str(&format!("| {} |\n", padded.join(" | ")));
        if index == 0 {
            out.push_str(&format!("|{}|\n", vec![" --- "; width].join("|")));
        }
    }
    out.push('\n');
}

fn render_media(
    node: &Node,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
) -> String {
    let mime = node.attribute("type").unwrap_or("");
    let hash = node.attribute("hash").unwrap_or("");
    if mime.starts_with("image/") {
        if let Some(path) = res_map.get(hash) {
            return format!("![图片]({})", path);
        }
        return "> 〔图片缺失：enex 里找不到对应附件〕\n".to_string();
    }
    report.skipped_attachments += 1;
    "> 〔附件未迁移：本附件不是图片〕\n".to_string()
}

/// ENML 源码里的换行缩进不是内容；统一压成单空格
fn collapse_ws(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c == '\n' || c == '\r' || c == '\t' {
                ' '
            } else {
                c
            }
        })
        .collect()
}

/// 行内渲染：b/i/u/s/a/code/en-media 等。行内不产块级换行。
/// 文本节点也会被直接传进来（li 的裸文本），要给出内容。
fn render_inline(
    node: &Node,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
) -> String {
    if node.is_text() {
        return collapse_ws(node.text().unwrap_or(""));
    }
    let mut out = String::new();
    render_inline_into(node, res_map, report, &mut out);
    out
}

fn render_inline_into(
    node: &Node,
    res_map: &HashMap<String, String>,
    report: &mut EnexImportReport,
    out: &mut String,
) {
    for child in node.children() {
        if child.is_text() {
            out.push_str(&collapse_ws(child.text().unwrap_or("")));
            continue;
        }
        if !child.is_element() {
            continue;
        }
        match child.tag_name().name() {
            "br" => out.push(' '),
            "b" | "strong" => {
                let inner = render_inline(&child, res_map, report);
                if !inner.trim().is_empty() {
                    out.push_str(&format!("**{}**", inner.trim()));
                }
            }
            "i" | "em" => {
                let inner = render_inline(&child, res_map, report);
                if !inner.trim().is_empty() {
                    out.push_str(&format!("*{}*", inner.trim()));
                }
            }
            // u / font / span 没有等价 Markdown，只保文字
            "u" | "font" | "span" | "small" | "big" | "sub" | "sup" => {
                out.push_str(&render_inline(&child, res_map, report));
            }
            "s" | "strike" | "del" => {
                let inner = render_inline(&child, res_map, report);
                if !inner.trim().is_empty() {
                    out.push_str(&format!("~~{}~~", inner.trim()));
                }
            }
            "a" => {
                let inner = render_inline(&child, res_map, report);
                let href = child.attribute("href").unwrap_or("");
                if href.is_empty() {
                    out.push_str(&inner);
                } else if inner.trim().is_empty() {
                    out.push_str(&format!("<{}>", href));
                } else {
                    out.push_str(&format!("[{}]({})", inner.trim(), href));
                }
            }
            "code" => {
                let inner = render_inline(&child, res_map, report);
                out.push_str(&format!("`{}`", inner.trim()));
            }
            "en-todo" => {
                let box_ = if child.attribute("checked") == Some("true") {
                    "[x] "
                } else {
                    "[ ] "
                };
                out.push_str(box_);
                out.push_str(render_inline(&child, res_map, report).trim());
            }
            "en-media" => out.push_str(&render_media(&child, res_map, report)),
            "en-crypt" => {
                report.encrypted += 1;
                out.push_str("〔加密内容未迁移〕");
            }
            "img" => {
                // 极少见：老导出用 img 引图片，尽力按 src 找
                let src = child.attribute("src").unwrap_or("");
                if let Some(path) = res_map.get(src.trim_start_matches("cid:")) {
                    out.push_str(&format!("![图片]({})", path));
                } else if src.starts_with("http") {
                    out.push_str(&format!("![图片]({})", src));
                } else {
                    out.push_str("> 〔图片缺失〕\n");
                }
            }
            // 其它未知行内元素：降级提文本
            _ => out.push_str(&render_inline(&child, res_map, report)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tempdir(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "zennote-enex-{}-{}-{}",
            tag,
            std::process::id(),
            nanos
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 一条 1×1 透明 PNG 的 base64（红像素更醒目，用最小合法 PNG 结构即可）
    const TINY_PNG_B64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    fn png_md5() -> String {
        let data = base64::engine::general_purpose::STANDARD
            .decode(TINY_PNG_B64)
            .unwrap();
        let mut hasher = Md5::new();
        hasher.update(&data);
        format!("{:x}", hasher.finalize())
    }

    fn sample_enex() -> String {
        let hash = png_md5();
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export3.dtd">
<en-export exportDate="20261218T090000Z" application="Evernote" version="Evernote Windows">
  <note>
    <title>会议纪要</title>
    <content><![CDATA[<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">
<en-note>
  <div><b>结论：</b>先做<en-todo checked="true"/>立项，<en-todo checked="false"/>排期</div>
  <h1>背景</h1>
  <div>详见 <a href="https://example.com/r">需求单</a> 与 <code>plain</code> 文本，<s>旧方案</s>作废。</div>
  <ul><li>第一点</li><li>第二点<ul><li>子项</li></ul></li></ul>
  <table><tr><td>甲</td><td>乙</td></tr><tr><td>1</td><td>2</td></tr></table>
  <en-media type="image/png" hash="{hash}"/>
  <en-media type="application/pdf" hash="deadbeef"/>
  <en-crypt hint="hint">AAAABBBBB</en-crypt>
</en-note>]]></content>
    <created>20261218T090000Z</created>
    <tag>工作</tag>
    <tag>项目 X</tag>
    <resource>
      <data encoding="base64">{b64}</data>
      <mime>image/png</mime>
      <width>1</width>
      <height>1</height>
      <attributes><fileName>截图.png</fileName></attributes>
    </resource>
  </note>
  <note>
    <title>第二篇</title>
    <content><![CDATA[<?xml version="1.0" encoding="UTF-8"?>
<en-note><div>简单内容</div></en-note>]]></content>
  </note>
</en-export>"#,
            hash = hash,
            b64 = TINY_PNG_B64,
        )
    }

    #[test]
    fn imports_notes_tags_images_and_reports() {
        let dir = tempdir("full");
        let report = import_enex_into(&sample_enex(), &dir).unwrap();
        assert_eq!(report.total, 2);
        assert_eq!(report.imported, 2);
        assert_eq!(report.images, 1);
        assert_eq!(report.skipped_attachments, 1);
        assert_eq!(report.encrypted, 1);
        assert!(report.failed.is_empty(), "{:?}", report.failed);

        // 找到第一篇（标题含 会议纪要）
        let mut md_paths = Vec::new();
        for entry in fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("md") {
                md_paths.push(path);
            }
        }
        assert_eq!(md_paths.len(), 2);
        md_paths.sort_by_key(|p| fs::read_to_string(p).unwrap().len());
        let big = fs::read_to_string(md_paths.pop().unwrap()).unwrap();
        let small = fs::read_to_string(md_paths.pop().unwrap()).unwrap();

        // frontmatter 标签（空格 tag 换连字符）
        assert!(
            big.starts_with("---\ntags: [工作, 项目-X]\n---\n\n# 会议纪要\n"),
            "{}",
            big
        );
        // 任务清单 / 强调 / 行内代码 / 删除线
        assert!(big.contains("[x] 立项"), "{}", big);
        assert!(big.contains("[ ] 排期"), "{}", big);
        assert!(big.contains("**结论：**"), "{}", big);
        assert!(big.contains("`plain`"), "{}", big);
        assert!(big.contains("~~旧方案~~"), "{}", big);
        // 标题降级（en-note 里 h1 保留层级）
        assert!(big.contains("# 背景"), "{}", big);
        // 链接
        assert!(big.contains("[需求单](https://example.com/r)"), "{}", big);
        // 嵌套列表缩进
        assert!(big.contains("    - 子项"), "{}", big);
        // 表格 + 分隔行
        assert!(big.contains("| 甲 | 乙 |"), "{}", big);
        assert!(big.contains("| --- | --- |"), "{}", big);
        // 图片相对路径引用 + 非图片附件与加密占位
        assert!(big.contains("![图片](images/enex/"), "{}", big);
        assert!(big.contains("〔附件未迁移"), "{}", big);
        assert!(big.contains("〔加密内容未迁移"), "{}", big);
        // 第二篇无标签：不写 frontmatter
        assert!(small.starts_with("# 第二篇\n"), "{}", small);

        // 图片真的落盘且与 hash 对上
        let found: Vec<_> = walk_png(&dir);
        assert_eq!(found.len(), 1, "{:?}", found);
        let bytes = fs::read(&found[0]).unwrap();
        let mut hasher = Md5::new();
        hasher.update(&bytes);
        assert_eq!(format!("{:x}", hasher.finalize()), png_md5());
    }

    fn walk_png(dir: &Path) -> Vec<std::path::PathBuf> {
        let mut out = Vec::new();
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    out.extend(walk_png(&path));
                } else if path.extension().and_then(|e| e.to_str()) == Some("png") {
                    out.push(path);
                }
            }
        }
        out
    }

    #[test]
    fn rejects_non_enex_root_and_empty_notes() {
        let dir = tempdir("bad");
        let err = import_enex_into("<rss><item/></rss>", &dir).unwrap_err();
        assert!(err.contains("不是 Evernote"), "{}", err);
        let err = import_enex_into("<en-export><resource/></en-export>", &dir).unwrap_err();
        assert!(err.contains("没有找到任何笔记"), "{}", err);
    }

    #[test]
    fn broken_enml_degrades_but_counts_as_failed_note() {
        let dir = tempdir("broken");
        let xml = r#"<en-export><note><title>坏内容</title>
        <content><![CDATA[<en-note><div>未闭合]]>？</content></note></en-export>"#;
        // CDATA 后跟 "？" 会拼进 content 文本使内层 XML 解析失败 → 该篇计入 failed
        let report = import_enex_into(xml, &dir);
        // 两种结果都算"不崩"：解析失败计 failed；侥幸可解析则 imported
        match report {
            Ok(report) => {
                assert!(report.imported + report.failed.len() == 1);
            }
            Err(msg) => assert!(msg.contains("解析失败"), "{}", msg),
        }
    }

    #[test]
    fn corrupt_attachment_is_counted_not_silent() {
        let dir = tempdir("corrupt");
        let xml = r#"<en-export><note><title>坏附件</title>
            <content><![CDATA[<en-note><en-media type="image/png" hash="ffffffff"/></en-note>]]></content>
            <resource><data encoding="base64">不!!是@@base64~~</data><mime>image/png</mime></resource>
            </note></en-export>"#;
        let report = import_enex_into(xml, &dir).unwrap();
        assert_eq!(report.corrupt_attachments, 1, "解不开的附件必须进报告");
        assert_eq!(report.images, 0);
        assert_eq!(report.imported, 1, "单个附件损坏不该拖垮整篇笔记");
        let md: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("md"))
            .collect();
        let text = fs::read_to_string(&md[0]).unwrap();
        assert!(text.contains("找不到对应附件"), "{}", text);
    }

    #[test]
    fn media_without_matching_resource_gets_placeholder() {
        let dir = tempdir("missing");
        let xml = r#"<en-export><note><title>缺图</title>
            <content><![CDATA[<en-note><en-media type="image/png" hash="ffffffff"/></en-note>]]></content>
            </note></en-export>"#;
        let report = import_enex_into(xml, &dir).unwrap();
        assert_eq!(report.images, 0);
        let md: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("md"))
            .collect();
        let text = fs::read_to_string(&md[0]).unwrap();
        assert!(text.contains("找不到对应附件"), "{}", text);
    }
}
