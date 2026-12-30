import { useEffect, useMemo, useState } from 'react';
import { baseName, codeLangOf } from '../../lib/fileTypes';
import { createLowlight } from 'lowlight';
import type { ThemeName } from '../../types';
import html from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import java from 'highlight.js/lib/languages/java';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import yamlLang from 'highlight.js/lib/languages/yaml';
import markdownLang from 'highlight.js/lib/languages/markdown';
import { Copy, Check, WrapText } from 'lucide-react';

// hljs 只负责「自动感知」（语言检测），渲染交给 shiki（VS Code 同款 TextMate 引擎）
const lowlight = createLowlight({
  html, css, javascript, typescript, python, java, go, rust, json, bash, sql,
  yaml: yamlLang, markdown: markdownLang,
  tsx: typescript, jsx: javascript,
  cpp: javascript, // fallback
  xml: html,
});

/** hljs → shiki 语言 id 对齐（少数名字不一致的） */
const SHIKI_LANG_ALIAS: Record<string, string> = {
  bash: 'shellscript', shell: 'shellscript', zsh: 'shellscript', fish: 'shellscript',
  dos: 'batch', bat: 'batch', cmd: 'batch',
  cs: 'csharp',
  plaintext: 'text', txt: 'text',
};

// 行数上限:大文件截断,显示"加载全部"
const LINE_CAP = 5000;

/** 扩展名表 → shiki 语言 id；认不出返回 undefined 交给自动检测 */
function shikiLangOf(filename: string): string | undefined {
  const hl = codeLangOf(filename);
  if (hl === 'plaintext') return undefined;
  return SHIKI_LANG_ALIAS[hl] ?? hl;
}

/** 应用主题 → shiki 主题（token 颜色内联在 HTML 里，不依赖 CSS 主题表） */
function shikiThemeOf(theme: ThemeName): string {
  switch (theme) {
    case 'dark': return 'github-dark';
    case 'nord': return 'nord';
    case 'dracula': return 'dracula';
    case 'solarized': return 'solarized-light';
    case 'sepia': return 'vitesse-light';
    default: return 'github-light';
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** hast → HTML：文本转义，元素保留 class/style（shiki 的颜色就在这两个属性里） */
const hastToHtml = (node: any): string => {
  if (!node) return '';
  if (node.type === 'text') return esc(node.value);
  if (node.type === 'element') {
    const cls = Array.isArray(node.properties?.className) ? node.properties.className.join(' ') : '';
    const style = typeof node.properties?.style === 'string' ? node.properties.style : '';
    const attrs = (cls ? ` class="${cls}"` : '') + (style ? ` style="${style.replace(/"/g, '&quot;')}"` : '');
    const inner = (node.children || []).map(hastToHtml).join('');
    return `<${node.tagName}${attrs}>${inner}</${node.tagName}>`;
  }
  return '';
};

/** shiki 输出：root > pre > code > span.line* —— 取出每行的 HTML */
function linesFromHast(hast: any): string[] | null {
  const pre = (hast?.children || []).find((n: any) => n.type === 'element' && n.tagName === 'pre');
  const code = pre ? (pre.children || []).find((n: any) => n.type === 'element' && n.tagName === 'code') : null;
  if (!code) return null;
  const lineNodes = (code.children || []).filter((n: any) => n.type === 'element');
  if (!lineNodes.length) return null;
  return lineNodes.map((n: any) => hastToHtml(n));
}

interface Props {
  filePath: string;
  content: string;
  /** 当前应用主题：决定 shiki 用哪套 token 配色 */
  theme?: ThemeName;
}

export const CodeViewer = ({ filePath, content, theme = 'light' }: Props) => {
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  // 软换行（openidea 同款）：长行折行而不是横向滚动；记在 localStorage 跨文件生效
  const [wrap, setWrap] = useState(() => localStorage.getItem('codeWrap') === '1');
  const toggleWrap = () => {
    setWrap(prev => {
      localStorage.setItem('codeWrap', prev ? '0' : '1');
      return !prev;
    });
  };
  const name = baseName(filePath);

  const { lines, truncated } = useMemo(() => {
    const all = content.split(/\r?\n/);
    if (showAll || all.length <= LINE_CAP) return { lines: all, truncated: false };
    return { lines: all.slice(0, LINE_CAP), truncated: true };
  }, [content, showAll]);
  const plainSource = useMemo(() => lines.join('\n'), [lines]);

  // 高亮是异步的（shiki 语法包按需加载）：先渲染纯文本，就绪后原地换成带色版本，
  // 中途不闪加载动画。同一份内容/语言/主题只算一次。
  const [highlighted, setHighlighted] = useState<string[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    setHighlighted(null);
    const run = async () => {
      try {
        const { codeToHast } = await import('shiki');
        if (cancelled) return;
        // 语言感知：扩展名表 → 否则 hljs 自动检测（截前 64KB 做样本，够判型）
        let lang = shikiLangOf(filePath);
        if (!lang) {
          try {
            const det = lowlight.highlightAuto(plainSource.slice(0, 64_000)) as { language?: string };
            if (det.language) lang = SHIKI_LANG_ALIAS[det.language] ?? det.language;
          } catch {
            // 检测失败就按纯文本
          }
        }
        const opts = { lang: (lang || 'text') as any, theme: shikiThemeOf(theme) };
        let hast: any;
        try {
          hast = await codeToHast(plainSource, opts);
        } catch {
          // shiki 不认识这个语言 id（检测结果冷门）→ 降级纯文本着色
          hast = await codeToHast(plainSource, { lang: 'text', theme: shikiThemeOf(theme) } as any);
        }
        if (cancelled) return;
        const lineHtml = linesFromHast(hast);
        if (lineHtml) setHighlighted(lineHtml);
      } catch (e) {
        console.warn('[CodeViewer] 高亮失败，保持纯文本:', e);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [plainSource, filePath, theme]);

  const copy = async () => {
    await navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const lang = codeLangOf(filePath);

  return (
    <div className="viewer code-viewer">
      <div className="viewer-toolbar">
        <span className="viewer-title" title={filePath}>📄 {name}</span>
        <span className="toolbar-label">{lang} · {lines.length} 行{truncated ? ' (已截断)' : ''}</span>
        <div className="viewer-toolbar-right">
          <button
            className={`toolbar-btn ${wrap ? 'active' : ''}`}
            onClick={toggleWrap}
            title={wrap ? '关闭自动换行' : '开启自动换行'}
            aria-pressed={wrap}
          >
            <WrapText size={16} />
          </button>
          <button className="toolbar-btn" onClick={copy} title="复制全文">
            {copied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
      </div>
      <div className="viewer-body code-viewer-body">
        <pre className={`code-viewer-pre ${wrap ? 'wrap' : ''}`}>
          <code>
            {(highlighted ?? plainSource.split('\n')).map((lineHtml, i) => (
              <div key={i} className="code-viewer-line">
                <span className="code-viewer-lineno">{i + 1}</span>
                <span
                  className="code-viewer-code"
                  {...(highlighted
                    ? { dangerouslySetInnerHTML: { __html: lineHtml || '&nbsp;' } }
                    : {})}
                >
                  {highlighted ? undefined : lineHtml || ' '}
                </span>
              </div>
            ))}
          </code>
        </pre>
        {truncated && (
          <div className="code-viewer-truncated">
            文件过大,已截断到 {LINE_CAP} 行。
            <button className="text-btn" onClick={() => setShowAll(true)}>加载全部 ({lines.length === LINE_CAP ? '可能卡顿' : ''})</button>
          </div>
        )}
      </div>
    </div>
  );
};
