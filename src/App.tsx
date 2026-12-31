import { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from 'react';
import { listen } from '@tauri-apps/api/event';
import { startDeepLinkReceiver } from 'z-biz-tool-shared/protocol';
import { resolveNoteDeepLink, type HandoffItem } from './_shared/deepLink';
import { electronAPI, mustSucceed, formatMtime, errText } from './lib/electronAPI';
import { DialogHost, ToastHost, confirmDialog, notify, type ToastKind } from './lib/dialogs';
import { applyTheme, storedThemeName, THEMES } from './lib/themes';
import { Sidebar } from './components/Sidebar';
import { Editor } from './components/Editor';
import { ImageViewer } from './components/Viewers/ImageViewer';
import { VideoPlayer } from './components/Viewers/VideoPlayer';
import { AudioPlayer } from './components/Viewers/AudioPlayer';
import { CodeViewer } from './components/Viewers/CodeViewer';
import { CsvViewer } from './components/Viewers/CsvViewer';
import { PdfViewer } from './components/Viewers/PdfViewer';
import { DocxViewer } from './components/Viewers/DocxViewer';
import { XlsxViewer } from './components/Viewers/XlsxViewer';
import { BinaryViewer } from './components/Viewers/BinaryViewer';
import type { FileKind } from './lib/fileTypes';
import { isMarkdownPath, displayName } from './lib/fileTypes';
import { disambiguateTabTitles } from './lib/tabTitles';
import { orderPinnedFirst, remapTabPins } from './lib/tabPins';
import { recordRecentFile } from './lib/recentFiles';
import { recordRecentFolder } from './lib/recentFolders';
import { parseWikiLinkTarget } from './lib/WikiLinkExtension';
import { buildAliasMap, resolveNotePath } from './lib/noteResolve';
import { excerptMarkdown, extractWikiLinks, wikiLinkAnchor, type WikiPreview } from './lib/notePreview';
import { runAiStream } from './lib/aiStream';
import { rebuildIndex, indexNote, unindexNote } from './lib/searchIndex';
import { loadAiConfigFromStores, saveAiConfigToStores, DEFAULT_AI_CONFIG } from './lib/aiSecrets';
import { StatusBar } from './components/StatusBar';
import { QuickSwitcher } from './components/QuickSwitcher';
import { CommandPalette } from './components/CommandPalette';
import { QuickInsert } from './components/QuickInsert';
import { MeetingMinutesDialog } from './components/MeetingMinutesDialog';
import { TabsBar } from './components/TabsBar';
import { Welcome } from './components/Welcome';
import ErrorBoundary from './components/ErrorBoundary';
import { useI18n } from './lib/i18n';
import { Resizer } from './components/Resizer';
import { TitleBar } from './components/TitleBar';
import { RightRail } from './components/RightRail';
import { type AppMenuGroup, type AppMenuItem } from './components/AppMenu';
import { modKeys } from './lib/modifier';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { PanelHeader } from './components/PanelHeader';
import { ListTree, Link2, Sparkles, Network, FileText, ScanSearch, FilePlus, FolderOpen, Save, SaveAll, FileDown, FileCode, Calendar, Mic, History, Undo2, Redo2, Scissors, Copy, ClipboardPaste, Frame, PanelLeft, Code, Palette, Command as CommandIcon, BookOpen, HelpCircle, Settings2, ChevronLeft, ChevronRight, Minus, X, Search, Eye, AlignCenter, Maximize2, Shuffle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Note, ThemeName, EditorMode, HeadingItem, Command, GraphNode, GraphLink, AIConfig, AIMessage, Template, Tag, Backlink, UnlinkedMention, Config } from './types';
import type { AIAction } from './components/AIPanel';

// 懒加载重型组件
const KnowledgeGraph = lazy(() => import('./components/KnowledgeGraph').then(m => ({ default: m.KnowledgeGraph })));
const VersionHistory = lazy(() => import('./components/VersionHistory'));
const SettingsDialog = lazy(() => import('./components/SettingsDialog').then(m => ({ default: m.SettingsDialog })));
const AIPanel = lazy(() => import('./components/AIPanel').then(m => ({ default: m.AIPanel })));
const AskPanel = lazy(() => import('./components/AskPanel').then(m => ({ default: m.AskPanel })));
import { useFileOperations } from './hooks/useFileOperations';
import { BUILTIN_TEMPLATES, applyTemplate, dailyNotePath, todayTitle } from './lib/templates';
import { walStore, shouldCreateBackup, markBackedUp, type WalEntry } from './hooks/useAutoSave';
import { RecoveryBanner } from './components/RecoveryBanner';
import { useFileWatcher, useNoteUpdated } from './hooks/useFileWatcher';
import { parseFrontmatter, renameTagInContent, setFrontmatterAliases, setFrontmatterTags, stripFrontmatter, withFrontmatter } from './lib/frontmatter';
import { normalizeEmptyTaskItems } from './lib/markdownWrite';
import { decideExternalChange, selfWriteOf } from './lib/selfWrites';
import { applySavedSnapshot, createNoteSaver, sameNote } from './lib/noteSave';
import { useKeyboard } from './hooks/useKeyboard';
import { useWindowWidth, sidebarMaxWidth } from './hooks/useWindowSize';
import type { KeyboardShortcut } from './lib/keyboardShortcuts';
import { createAppShortcuts } from './lib/appShortcuts';
import { FrontmatterMeta } from './components/FrontmatterMeta';
import './index.css';

const DEMO_CONTENT = `# 使用指南

ZenNote 是本地 Markdown 笔记应用，思路来自 Typora / Obsidian / Notion：写下来就是最终样子，链接把笔记连成网，落到磁盘上的始终是普通 .md 文件，没有私有格式。

> 下面写 ⌘ 的地方，Windows / Linux 换成 Ctrl。记不住键位就按 ⌘⇧P 打开命令面板，用中文搜「导出」「分屏」都找得到。

## 一篇笔记四种看法

- 富文本：默认状态，工具栏或敲 / 唤出块菜单。
- 源码：⌘/ 切成 Markdown 原文，再按一次切回来。
- 专注：只点亮光标所在的那一段，其余压暗。
- 打字机：光标始终停在屏幕中间，不用手动挪视野。

底部状态栏能切换这四种，最右侧还能循环 6 个主题：浅色 / 深色 / 米黄 / 暖阳 / 暗夜 / 极地。

## / 菜单能插入什么

标题 1–3、无序 / 有序 / 任务列表、引用、分割线、代码块、3×3 表格、数学公式、Mermaid 图、图片、嵌入另一篇笔记、高亮，以及 6 种提示框：信息、警告、成功、危险、小贴士、引用。

行内公式 $E=mc^2$；独立公式用两个美元符号包住：

$$
\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}
$$

\`\`\`typescript
interface Note {
  id: string;
  title: string;
  tags?: string[];
}
\`\`\`

代码块内置 12 种语言高亮：html、css、javascript、typescript、python、java、go、rust、json、bash、sql、cpp。

- [x] 任务列表勾上就不会掉
- [ ] 回车自动续下一条

## 把笔记连起来

- 输入两个左方括号 [[ 就能引用别的笔记，比如 [[某篇笔记]]。
- 右侧「反向链接」面板会列出谁引用了本篇。
- ![[笔记名]] 把另一篇就地嵌进来。
- 正文里写 #标签 会归进侧边栏标签树，「一级/二级」这种嵌套也认。
- ⌘⇧G 打开知识图谱看笔记之间的连线。

## 改块的姿势

- 段落左侧的 ⠿ 手柄：按住拖动可以整块挪位置，点手柄上的折叠箭头收起这一节。
- 选中一个词后 ⌘D 逐个加选下一处，⌘⇧L 一次选中所有匹配，⌘U 撤掉上一个选区，Esc 退出多光标。
- ⌘F 在当前笔记里查找替换；⌘K 跳到侧边栏搜索，整个文件夹的正文都能搜。
- 大纲面板按标题定位（默认开着，收起了就在命令面板里搜「大纲」）。

## 日常动作

| 想做的事 | 键 |
| --- | --- |
| 新建 / 保存 / 另存为 | ⌘N、⌘S、⌘⇧S |
| 今日日记（存成 Daily/年-月-日.md） | ⌘⇧D |
| 快捷插入日记或模板 | ⌘⇧I |
| 打开文件夹 / 在笔记间快速切换 | ⌘⇧O、⌘P |
| 左右分屏对照两篇 | ⌘ 加反斜杠 |
| 关闭标签 / 上一个 / 下一个 / 恢复刚关的 | ⌘W、⌘⇧[、⌘⇧]、⌘⇧T |
| 侧边栏 / AI 助手 / 设置 | ⌘B、⌘J、⌘, |
| 版本历史 | ⌘⇧H |

## 内容放在哪

- 保存就是写进你打开的那个文件夹，路径显示在编辑器上方的面包屑里。
- 写入失败或异常退出时，内容先暂存到本机 WAL，下次打开顶部会有横幅让你恢复。
- 保存时会留一份快照（同一个文件 5 分钟内不重复），⌘⇧H 里可以对比、回滚。
- 命令面板搜「导出」可以出 HTML 或 PDF。

## 还没有的

- [ ] 云同步、多设备
- [ ] 插件系统

> 最淡的墨水，也胜过最好的记忆。

这篇指南本身是内存态笔记，要留档得按 ⌘⇧S 存成文件。`;

const App = () => {
  const { t: tr } = useI18n();
  const { writeFile, showSaveDialog, exportHtml, exportPdf, createNewNote, readFile, readFileBinary, getFileMeta } = useFileOperations();

  // 多标签 + 分屏：openTabs 为所有打开的笔记，activeTabId 为左窗格当前笔记，
  // splitNote 为右窗格笔记（null 表示无分屏）。currentNote 由 activeTabId 派生，
  // 保留为派生值以兼容既有 save/AI/graph 逻辑。
  const [openTabs, setOpenTabs] = useState<Note[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [splitNote, setSplitNote] = useState<Note | null>(null);
  // 固定标签（openidea 同款）：固定后钉在最前、藏掉关闭按钮，
  // 关闭其他/关闭右侧/关闭全部都绕开它们。按 id（=路径）存，改名跟着走。
  const [pinnedTabs, setPinnedTabs] = useState<Set<string>>(new Set());
  const currentNote = openTabs.find(t => t.id === activeTabId) || null;

  // 标题跟随当前笔记：多标签应用里"窗口标题永远是仓库名"等于没有信息。
  // 未保存是这里唯一需要抢眼的状态，所以它进标题而不是只靠标签页上的小圆点。
  // 显示名与标签栏同一套（撞名补目录后缀），否则三篇 Code 时标签写着「Code · Sub」、
  // 窗口标题却只说「Code」，切换窗口时又分不清了。
  const displayTabTitles = useMemo(() => disambiguateTabTitles(openTabs), [openTabs]);
  const activeTabIndex = openTabs.findIndex(t => t.id === activeTabId);
  const windowTitle = activeTabIndex >= 0
    ? `${displayTabTitles[activeTabIndex] || '未命名'}${openTabs[activeTabIndex].isDirty ? ' · 未保存' : ''} — ZenNote`
    : 'ZenNote';
  useEffect(() => { document.title = windowTitle; }, [windowTitle]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  // TOC（Outline）默认打开：notes app 的大纲是核心导航体验
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [theme, setTheme] = useState<ThemeName>(storedThemeName);
  const [editorMode, setEditorMode] = useState<EditorMode>('wysiwyg');
  const [focusMode, setFocusMode] = useState(false);
  const [typewriterMode, setTypewriterMode] = useState(false);
  const [showFindReplace, setShowFindReplace] = useState(false);

  // 从侧栏搜索结果点进来时待定位的那一处（{query, line}），编辑器消费完清掉
  const [searchJump, setSearchJump] = useState<{ path: string; query: string; line: number } | null>(null);
  const [showQuickSwitcher, setShowQuickSwitcher] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [stats, setStats] = useState({ words: 0, characters: 0, blocks: 0, readingTime: 0 });
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  // 分屏右窗格独立的标题/统计状态
  const [splitHeadings, setSplitHeadings] = useState<HeadingItem[]>([]);
  const [splitActiveHeading, setSplitActiveHeading] = useState<string | null>(null);
  const [splitStats, setSplitStats] = useState({ words: 0, characters: 0, blocks: 0, readingTime: 0 });
  const [lastSaved, setLastSaved] = useState<string | null>(null);
  const [lastSavedSplit, setLastSavedSplit] = useState<string | null>(null);
  // 保存状态机：驱动 StatusBar 的 saving/saved/error 微标
  const [mainSaveState, setMainSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
  const [splitSaveState, setSplitSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
  const [allFiles, setAllFiles] = useState<Array<{ path: string; name: string; lastModified: number }>>([]);
  // 侧栏文件树的刷新信号：新建/重命名/删除后 bump，Sidebar 只认它、不自己存目录
  const [treeVersion, setTreeVersion] = useState(0);
  // 本地暂存（WAL）里待恢复的条目；保存失败或异常退出后在此露出恢复入口
  const [walEntries, setWalEntries] = useState<WalEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // 加载覆盖层延迟出现：白底全遮罩只要闪现一帧就是肉眼可见的"闪一下"，
  // 而本地盘读一篇笔记通常 <100ms。只有真等了 250ms 还没读完才值得转圈。
  const [loadingOverlayVisible, setLoadingOverlayVisible] = useState(false);
  useEffect(() => {
    if (!isLoading) {
      setLoadingOverlayVisible(false);
      return;
    }
    const t = window.setTimeout(() => setLoadingOverlayVisible(true), 250);
    return () => window.clearTimeout(t);
  }, [isLoading]);
  // 知识图谱索引：路径 -> { 标题, 首标签, [[双链]] 原始目标, 别名 }。
  // 全量重建（refreshKnowledgeIndex）与单篇增量（note-updated 事件）都只写这份索引，
  // 图谱的节点/边由下方 useMemo 派生（解析标题 → 路径，未解析目标变幽灵节点），
  // 不再平行维护 nodes/links 两份状态（旧增量路径把原始标题当节点 id 写进去，图会悄悄错）。
  const [graphIndex, setGraphIndex] = useState<Record<string, { title: string; tag?: string; links: string[]; aliases: string[] }>>({});
  const [showKnowledgeGraph, setShowKnowledgeGraph] = useState(false);

  // Knowledge management state
  const [tags, setTags] = useState<Tag[]>([]);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [unlinkedMentions, setUnlinkedMentions] = useState<UnlinkedMention[]>([]);
  const [showBacklinks, setShowBacklinks] = useState(false);
  // 元数据行（标签/别名）：默认收起 —— 头部四行压成三行的空间就是它换的；
  // 右缘工具栏 # 按钮随时展开（记忆住上次选择，不跟主题/面板状态走）
  const [metaOpen, setMetaOpen] = useState(() => localStorage.getItem('metaOpen') === '1');
  const toggleMetaOpen = useCallback(() => {
    setMetaOpen(prev => {
      localStorage.setItem('metaOpen', prev ? '0' : '1');
      return !prev;
    });
  }, []);
  const [currentDir, setCurrentDir] = useState<string>('');

  // AI state
  // 密钥不在 state 里持久化：它只存在于本次会话内存 + OS 密钥库，
  // localStorage 的 aiConfig 只留非敏感项（见 lib/aiSecrets.ts）
  const [aiConfig, setAIConfig] = useState<AIConfig>(DEFAULT_AI_CONFIG);
  const [showAIPanel, setShowAIPanel] = useState(false);
  // 问笔记（RAG）：原 kb 仓的能力并入后的入口
  const [showAskPanel, setShowAskPanel] = useState(false);
  const [ragStatus, setRagStatus] = useState<{ notes: number; chunks: number } | null>(null);
  // 引用回跳：先开文件，等目标笔记真正加载后再让编辑器滚到锚点
  const pendingAnchorRef = useRef<{ path: string; anchor: string; quiet?: boolean } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  // 会议纪要弹窗（选音频 → 转写 + 结构化 → 预览/存笔记）
  const [showMeetingMinutes, setShowMeetingMinutes] = useState(false);

  // 字体配置
  const [config, setConfig] = useState<Config>({
    theme: 'light',
    fontSize: 16,
    fontFamily: 'system-ui',
    autoSave: true,
    lastNoteId: '',
  });

  // Templates state
  const [templates, setTemplates] = useState<Template[]>(BUILTIN_TEMPLATES);
  const [showQuickInsert, setShowQuickInsert] = useState(false);
  const [showVersionHistory, setShowVersionHistory] = useState(false);

  // Resizable side panels (persisted in localStorage)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const v = parseInt(localStorage.getItem('sidebarWidth') || '', 10);
    return Number.isFinite(v) && v >= 160 && v <= 900 ? v : 280;
  });
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(() => {
    const v = parseInt(localStorage.getItem('rightPanelWidth') || '', 10);
    return Number.isFinite(v) && v >= 200 && v <= 900 ? v : 300;
  });
  // 右侧面板"窄/宽"两种展示形态（类似语雀）：
  //   窄 = 当前固定宽度（300px），可拖拽 Resizer 微调
  //   宽 = 占满除侧边栏外的全部右侧空间，编辑器隐藏
  // 默认 wide，README/H1 那种"打开就看大纲"是 notes app 的主场景
  const [rightPanelWide, setRightPanelWide] = useState<boolean>(() => {
    const v = localStorage.getItem('rightPanelWide');
    return v === null ? true : v === '1';
  });
  const RIGHT_PANEL_NARROW = 300;

  // 侧边栏宽度上限跟着窗口走（2026-11-04 修）：
  // 原先 max 写死 480px，而窗口默认只有 900px —— 480 已接近「最多占一半」，
  // 用户往右拖想看深层目录时怎么拖都顶到天花板，看起来就像"拖不动"。
  // 现在上限 = 窗口宽 70%（封顶 900），窗口越大能拖得越宽。
  const windowWidth = useWindowWidth();
  const sidebarMax = useMemo(() => sidebarMaxWidth(windowWidth), [windowWidth]);
  // 右侧面板同理：上限跟着窗口走，不再写死 520/600/640
  const rightPanelMax = useMemo(
    () => Math.max(320, Math.min(900, Math.round(windowWidth * 0.7))),
    [windowWidth]
  );
  // 已经拖到过旧上限（480）的话，窗口变宽后自动放开 —— 否则上限提高了但宽度还卡在 480
  useEffect(() => {
    if (sidebarWidth > sidebarMax) {
      setSidebarWidth(sidebarMax);
      localStorage.setItem('sidebarWidth', String(sidebarMax));
    }
  }, [sidebarMax]); // eslint-disable-line react-hooks/exhaustive-deps

  const editorRef = useRef<any>(null);
  const editorRefSplit = useRef<any>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 滚动同步引用
  const mainScrollRef = useRef<HTMLElement>(null);
  const splitScrollRef = useRef<HTMLElement>(null);

  // 用于避免防抖回调中的过期闭包问题（声明，在对应函数定义后赋值）
  const handleSaveRef = useRef<(opts?: { auto?: boolean }) => void>(() => {});
  const handleSaveSplitRef = useRef<() => void>(() => {});
  // 失焦/定时扫的"全量 flush"入口：监听器只挂一次，靠这两个 ref 拿到最新的保存函数
  const flushAllDirtyRef = useRef<(() => Promise<void>) | null>(null);
  const flushingRef = useRef(false);
  const openTabsRef = useRef(openTabs);
  openTabsRef.current = openTabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const splitNoteRef = useRef(splitNote);
  splitNoteRef.current = splitNote;
  const pinnedTabsRef = useRef(pinnedTabs);
  pinnedTabsRef.current = pinnedTabs;
  const currentDirRef = useRef(currentDir);
  currentDirRef.current = currentDir;

  // 「最近打开」只有一个记录点：谁成为当前标签，谁就被记一笔。
  // 挂在侧栏各个点击处会漏掉双链 Cmd+点、快速切换、图谱节点、恢复暂存这几条入口。
  useEffect(() => {
    const note = openTabsRef.current.find(t => t.id === activeTabId);
    if (note?.filePath) recordRecentFile(note.filePath);
  }, [activeTabId]);

  // ---------- 多标签 / 分屏 辅助函数 ----------
  // 打开（或聚焦）一篇笔记到左窗格
  const openNote = useCallback((note: Note) => {
    setOpenTabs(prev => {
      const idx = prev.findIndex(t => t.id === note.id);
      if (idx >= 0) {
        // 已打开：仅聚焦，不覆盖（避免丢失未保存编辑）
        return prev;
      }
      return [...prev, note];
    });
    setActiveTabId(note.id);
  }, []);

  const noteSaverRef = useRef<ReturnType<typeof createNoteSaver> | null>(null);
  if (!noteSaverRef.current) {
    noteSaverRef.current = createNoteSaver({
      writeFile,
      wal: walStore,
      getNote: identity => openTabsRef.current.find(t => sameNote(t, identity))
        ?? (sameNote(splitNoteRef.current, identity) ? splitNoteRef.current : null),
      commit: (snapshot, path) => {
        const apply = (note: Note) => applySavedSnapshot(note, snapshot, path);
        openTabsRef.current = openTabsRef.current.map(apply);
        if (splitNoteRef.current) splitNoteRef.current = apply(splitNoteRef.current);
        setOpenTabs(prev => prev.map(apply));
        setSplitNote(prev => prev ? apply(prev) : prev);
      },
    });
  }

  // 两个窗格共享同一笔记；同步 ref/WAL 后再排 React 更新，异步保存不会读到旧输入。
  const updateNote = useCallback((id: string, patch: Partial<Note>) => {
    const apply = (note: Note) => note.id === id ? { ...note, ...patch } : note;
    openTabsRef.current = openTabsRef.current.map(apply);
    if (splitNoteRef.current) splitNoteRef.current = apply(splitNoteRef.current);
    const live = openTabsRef.current.find(t => t.id === id) ?? splitNoteRef.current;
    if (live?.id === id && live.isDirty) noteSaverRef.current!.stage(live);
    setOpenTabs(prev => prev.map(apply));
    setSplitNote(prev => prev ? apply(prev) : prev);
  }, []);

  const updateActiveTab = useCallback((patch: Partial<Note>) => {
    if (activeTabId) updateNote(activeTabId, patch);
  }, [activeTabId, updateNote]);

  // Also stage edits made through restoration/frontmatter and other state setters.
  useEffect(() => {
    for (const note of openTabsRef.current) if (note.isDirty) noteSaverRef.current!.stage(note);
  }, [openTabs]);

  // 关闭标签（含未保存提示）
  // 给用户看的标签名：与标签栏、窗口标题同一套（撞名带目录后缀）。
  // 从 openTabsRef 现算，closeTab 才能待在 [] 依赖里而不出 stale 闭包。
  const shownTabTitle = (id: string, fallback: string) => {
    const tabs = openTabsRef.current;
    const i = tabs.findIndex(t => t.id === id);
    return (i >= 0 ? disambiguateTabTitles(tabs)[i] : '') || fallback;
  };

  // 最近关掉的标签（⌘⇧T 恢复）。只记有落盘路径的；因为文件被删/进废纸篓而关掉的标签不记，
  // 那种恢复必然失败。
  const closedTabsRef = useRef<{ path: string; title: string }[]>([]);
  const rememberClosedTabs = useCallback((tabs: (Note | undefined)[]) => {
    let list = closedTabsRef.current;
    for (const tab of tabs) {
      if (!tab?.filePath) continue;
      list = list.filter(t => t.path !== tab.filePath);
      list.push({ path: tab.filePath, title: tab.title });
    }
    // 只兜最近 10 个：再深就没人指望它了，栈本身也没必要一直长
    closedTabsRef.current = list.slice(-10);
  }, []);

  const closeTab = useCallback(async (id: string) => {
    const tab = openTabsRef.current.find(t => t.id === id);
    if (pinnedTabsRef.current.has(id)) return; // 固定的标签关不掉，得先取消固定
    if (tab?.isDirty) {
      const ok = await confirmDialog({
        title: '关闭未保存的标签',
        // 用标签栏那套显示名：三篇 Code 时，"Code 有未保存的更改" 说不清是哪一篇
        message: `"${shownTabTitle(id, tab.title)}" 有未保存的更改，关闭后这些改动会丢失。`,
        confirmText: '丢弃并关闭',
        danger: true,
      });
      if (!ok) return;
    }
    rememberClosedTabs([tab]);
    setOpenTabs(prev => {
      const idx = prev.findIndex(t => t.id === id);
      if (idx < 0) return prev;
      const next = prev.filter(t => t.id !== id);
      // 若关闭的是当前激活标签，则切换到相邻标签
      if (activeTabIdRef.current === id) {
        const newActive = next[Math.min(idx, next.length - 1)];
        setActiveTabId(newActive ? newActive.id : null);
      }
      return next;
    });
    // 若关闭的是分屏笔记，清空分屏
    setSplitNote(prev => (prev && prev.id === id ? null : prev));
  }, [rememberClosedTabs]);

  // 关闭其他标签（保留指定标签；固定标签不关）
  const closeOtherTabs = useCallback(async (keepId: string) => {
    const pinned = pinnedTabsRef.current;
    const dirtyTabs = openTabsRef.current.filter(t => t.id !== keepId && !pinned.has(t.id) && t.isDirty);
    if (dirtyTabs.length > 0) {
      const ok = await confirmDialog({
        title: '关闭其他标签',
        message: `其余 ${dirtyTabs.length} 个标签有未保存的更改，关闭后这些改动会丢失。`,
        confirmText: '丢弃并关闭',
        danger: true,
      });
      if (!ok) return;
    }
    const closing = openTabsRef.current.filter(t => t.id !== keepId && !pinned.has(t.id));
    rememberClosedTabs(closing);
    setOpenTabs(prev => prev.filter(t => t.id === keepId || pinned.has(t.id)));
    setActiveTabId(keepId);
    setSplitNote(prev => (prev && (prev.id === keepId || pinned.has(prev.id)) ? prev : null));
  }, []);

  // 关闭右侧标签（固定标签不关，关掉的从右侧算起）
  const closeTabsToRight = useCallback(async (tabId: string) => {
    // 确认必须在 setState 之外做：更新函数在 StrictMode 下会跑两遍，
    // 原先把 confirm 写在里面，关一次右侧标签要弹两次
    const tabs = openTabsRef.current;
    const pinned = pinnedTabsRef.current;
    const idx = tabs.findIndex(t => t.id === tabId);
    if (idx < 0) return;
    const closing = tabs.slice(idx + 1).filter(t => !pinned.has(t.id));
    if (closing.length === 0) return;
    const dirtyCount = closing.filter(t => t.isDirty).length;
    if (dirtyCount > 0) {
      const ok = await confirmDialog({
        title: '关闭右侧标签',
        message: `右侧 ${dirtyCount} 个标签有未保存的更改，关闭后这些改动会丢失。`,
        confirmText: '丢弃并关闭',
        danger: true,
      });
      if (!ok) return;
    }
    rememberClosedTabs(closing);
    const closingIds = new Set(closing.map(t => t.id));
    setOpenTabs(prev => {
      const kept = prev.filter(t => !closingIds.has(t.id));
      // 如果活跃标签在关闭范围内，切换到最后一个保留的标签
      const currentActiveId = activeTabIdRef.current;
      if (!kept.some(t => t.id === currentActiveId)) {
        setActiveTabId(kept[kept.length - 1]?.id || '');
      }
      // 如果分屏笔记在关闭范围内，关闭分屏
      const currentSplit = splitNoteRef.current;
      if (currentSplit && !kept.some(t => t.id === currentSplit.id)) {
        setSplitNote(null);
      }
      return kept;
    });
  }, []);

  // 关闭全部标签（固定标签保留）
  const closeAllTabs = useCallback(async () => {
    const pinned = pinnedTabsRef.current;
    const closing = openTabsRef.current.filter(t => !pinned.has(t.id));
    if (closing.length === 0) return;
    const dirtyCount = closing.filter(t => t.isDirty).length;
    if (dirtyCount > 0) {
      const ok = await confirmDialog({
        title: '关闭全部标签',
        message: `${dirtyCount} 个标签有未保存的更改，关闭后这些改动会丢失。`,
        confirmText: '丢弃并关闭',
        danger: true,
      });
      if (!ok) return;
    }
    rememberClosedTabs(closing);
    const kept = openTabsRef.current.filter(t => pinned.has(t.id));
    setOpenTabs(kept);
    const active = activeTabIdRef.current;
    if (!kept.some(t => t.id === active)) {
      setActiveTabId(kept.length ? kept[kept.length - 1].id : null);
    }
    setSplitNote(prev => (prev && pinned.has(prev.id) ? prev : null));
  }, [rememberClosedTabs]);

  // 固定/取消固定：fixed = true 时钉住，false 解除；固定后立即挪到最前
  const togglePinTab = useCallback((id: string, fixed: boolean) => {
    const next = new Set(pinnedTabsRef.current);
    if (fixed) next.add(id); else next.delete(id);
    pinnedTabsRef.current = next;
    setPinnedTabs(next);
    // 固定后立即挪到最前（保持其余相对顺序）
    if (fixed) setOpenTabs(prev => orderPinnedFirst(prev, next));
  }, []);

  // 切换标签（方向 -1 = 上一个，1 = 下一个）
  const switchTab = useCallback((direction: 1 | -1) => {
    setOpenTabs(prev => {
      if (prev.length === 0) return prev;
      const idx = prev.findIndex(t => t.id === activeTabIdRef.current);
      const newIdx = (idx + direction + prev.length) % prev.length;
      setActiveTabId(prev[newIdx].id);
      return prev;
    });
  }, []);

  // 切换分屏：开 → 关；关 → 开（右窗格初始展示当前笔记）
  const toggleSplit = useCallback(() => {
    setSplitNote(prev => {
      if (prev) return null;
      // 获取当前笔记
      const note = openTabsRef.current.find(t => t.id === activeTabIdRef.current);
      return note || null;
    });
  }, []);

  // 在分屏中打开指定标签
  const openInSplit = useCallback((id: string) => {
    const note = openTabs.find(t => t.id === id);
    if (note) setSplitNote(note);
  }, [openTabs]);

  // 拖拽排序标签（固定区不重排：固定标签只会在前面自成一段）
  const reorderTabs = useCallback((fromIndex: number, toIndex: number) => {
    setOpenTabs(prev => {
      const pinned = pinnedTabsRef.current;
      if (pinned.has(prev[fromIndex]?.id) || pinned.has(prev[toIndex]?.id)) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }, []);

  // Initialize
  useEffect(() => {
    // 主题已由 main.tsx 在首帧前应用，这里不再重复 apply（否则又是一次"先浅色后深色"的闪）

    // Load AI config（非敏感项在 localStorage，密钥从 OS 密钥库读回；
    // 旧版明文密钥由 loadAiConfigFromStores 内部做一次性迁移并擦除旧位置）
    void loadAiConfigFromStores().then(setAIConfig);

    // 加载字体配置
    const savedConfig = localStorage.getItem('appConfig');
    if (savedConfig) {
      try {
        const parsed = JSON.parse(savedConfig);
        setConfig(parsed);
        if (parsed.fontSize) {
          document.documentElement.style.setProperty('--font-size-base', parsed.fontSize + 'px');
        }
        if (parsed.fontFamily) {
          document.documentElement.style.setProperty('--font-family', parsed.fontFamily);
        }
      } catch (e) { console.warn('加载配置失败:', e); }
    }

    // Load templates
    const savedTpls = localStorage.getItem('templates');
    if (savedTpls) {
      try { setTemplates(JSON.parse(savedTpls)); } catch (e) { console.warn('加载模板失败:', e); }
    }

    // Load current dir
    const savedDir = localStorage.getItem('currentDir');
    if (savedDir) {
      // 冷启动兜底登记：根目录清单落盘在 ~/.z-note/workspace-roots.json，
      // 但用户可能换机器/手动清过。只要前端还在用这个目录，就补登记一次，
      // 否则重启后树又会静默收空（与 2026-10-31 的「打开文件夹不展开」同源）。
      void electronAPI.invoke('register-workspace-root', savedDir);
      recordRecentFolder(savedDir);
      setCurrentDir(savedDir);
      refreshFileList(savedDir);
      refreshKnowledgeIndex(savedDir);
    }
    // VS Code 风格：启动时不自动打开 demo 笔记，显示 Welcome 首屏（可通过 Recent/Welcome Guide 快速进入）
  }, []);

  // Load files for quick switcher when a directory is opened
  const refreshFileList = useCallback(async (dirPath: string) => {
    if (!dirPath) return;
    const result = await electronAPI.invoke('list-files-recursive', dirPath);
    if (result.success && result.files) {
      const flatten = (items: any[]): Array<{ path: string; name: string; lastModified: number }> => {
        let result: Array<{ path: string; name: string; lastModified: number }> = [];
        for (const item of items) {
          if (item.isFile) {
            result.push({ path: item.path, name: item.name.replace(/\.md$|\.markdown$/, ''), lastModified: Date.now() });
          }
          if (item.children) {
            result = result.concat(flatten(item.children));
          }
        }
        return result;
      };
      setAllFiles(flatten(result.files));
    }
  }, []);

  // Build global knowledge index: tags + graph nodes/links (from all notes in dir)
  const refreshKnowledgeIndex = useCallback(async (dirPath: string) => {
    if (!dirPath) return;
    const result = await electronAPI.invoke('read-all-notes', dirPath);
    if (!result.success || !result.notes) return;

    const notes: any[] = result.notes;

    // Tags aggregation
    const tagMap = new Map<string, string[]>();
    notes.forEach(n => {
      (n.tags || []).forEach((t: string) => {
        if (!tagMap.has(t)) tagMap.set(t, []);
        tagMap.get(t)!.push(n.filePath);
      });
    });
    const tagList: Tag[] = Array.from(tagMap.entries())
      .map(([name, paths]) => ({ name, count: paths.length, notes: paths }))
      .sort((a, b) => b.count - a.count);
    setTags(tagList);

    // Graph 索引：路径 → 标题/首标签/原始双链目标/别名。节点/边在 useMemo 里派生。
    const nextGraphIndex: Record<string, { title: string; tag?: string; links: string[]; aliases: string[] }> = {};
    notes.forEach(n => {
      if (!n.filePath) return;
      nextGraphIndex[n.filePath] = {
        title: n.title,
        tag: (n.tags?.[0] as string) || undefined,
        links: n.links || [],
        aliases: n.aliases || [],
      };
    });
    setGraphIndex(nextGraphIndex);
  }, []);

  // 图谱数据派生：标题→路径 解析 + 附件节点 + 幽灵节点（对齐 Obsidian 的 unresolved link）。
  // 解析顺序：笔记标题 → 文件名（附件/同名文件）→ 都不中则落为 ghost。
  const { graphNodes, graphLinks } = useMemo(() => {
    const titleToPath = new Map<string, string>();
    Object.entries(graphIndex).forEach(([p, e]) => titleToPath.set(e.title.toLowerCase(), p));
    const fileToPath = new Map<string, string>();
    allFiles.forEach(f => fileToPath.set(f.name.toLowerCase(), f.path));

    const nodes: GraphNode[] = Object.entries(graphIndex).map(([p, e]) => ({
      id: p,
      name: e.title,
      label: e.title,
      path: p,
      group: e.tag,
      kind: 'note' as const,
    }));
    const extras = new Map<string, GraphNode>();
    const links: GraphLink[] = [];
    const seen = new Set<string>();
    const pushLink = (source: string, node: GraphNode, ghost: boolean) => {
      const key = `${source}->${node.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      links.push(ghost ? { source, target: node.id, ghost: true } : { source, target: node.id });
    };
    Object.entries(graphIndex).forEach(([p, e]) => {
      for (const raw of e.links) {
        const target = raw.trim();
        if (!target) continue;
        const tp = titleToPath.get(target.toLowerCase());
        if (tp) {
          if (tp !== p) pushLink(p, { id: tp } as GraphNode, false);
          continue;
        }
        const fp = fileToPath.get(target.toLowerCase());
        if (fp && fp !== p) {
          // 附件（图片/PDF 等）或按文件名引用的文件：小号实心节点
          if (!extras.has(fp)) extras.set(fp, { id: fp, name: target, label: target, path: fp, kind: 'file' });
          pushLink(p, extras.get(fp)!, false);
          continue;
        }
        // 未解析链接 → 幽灵节点（多个来源指向同一个目标时共用一个节点）
        const gid = `ghost:${target.toLowerCase()}`;
        if (!extras.has(gid)) extras.set(gid, { id: gid, name: target, label: target, path: gid, kind: 'ghost' });
        pushLink(p, extras.get(gid)!, true);
      }
    });
    return { graphNodes: [...nodes, ...extras.values()], graphLinks: links };
  }, [graphIndex, allFiles]);

  // 侧栏树 + allFiles（双链解析靠它）对齐。read-all-notes 要读全部笔记，只在
  // 路径真的变了（改名/删除）时才跟着刷，新建文件不必。
  const refreshFileTree = useCallback(() => {
    setTreeVersion(v => v + 1);
    const dir = currentDirRef.current;
    if (dir) void refreshFileList(dir);
    // 「刷新」不能只重扫目录树：开着的标签也得跟磁盘对账，否则用户按了刷新还以为看的是新内容
    for (const t of openTabsRef.current) {
      if (t.filePath) void handleExternalChangeRef.current?.(t.filePath);
    }
  }, [refreshFileList]);

  const refreshNoteIndex = useCallback(() => {
    const dir = currentDirRef.current;
    if (dir) void refreshKnowledgeIndex(dir);
  }, [refreshKnowledgeIndex]);

  // 重命名后要把所有指向旧路径的状态一起搬走：标签、分屏、激活标签。
  // 目录改名必须连带里面的文件（含正在编辑的那篇）——否则自动保存按老路径写盘，
  // 会把刚改掉的目录和文件重新造出来，磁盘上变成"改名没生效 + 多出一份副本"。
  const handleFileRenamed = useCallback((oldPath: string, newPath: string, newName: string, isDirectory: boolean) => {
    const reroot = (p?: string) => {
      if (!p) return p;
      if (p === oldPath) return newPath;
      return isDirectory && p.startsWith(`${oldPath}/`) ? newPath + p.slice(oldPath.length) : p;
    };
    // 标签标题与文件树、双链目标同一套形态：笔记不带 .md/.markdown，其它类型留扩展名
    // （fileTypes.displayName 定的规则，改名/移动后要按同样的规则重算，不能各写一份）
    const titleOf = (p: string, fallback: string) => displayName(p) || fallback;
    setOpenTabs(prev => prev.map(tab => {
      const filePath = reroot(tab.filePath);
      if (!filePath || filePath === tab.filePath) return tab;
      return { ...tab, id: filePath, filePath, title: titleOf(filePath, filePath === newPath ? newName : tab.title) };
    }));
    setSplitNote(prev => {
      const filePath = reroot(prev?.filePath);
      if (!prev || !filePath || filePath === prev.filePath) return prev;
      return { ...prev, id: filePath, filePath, title: titleOf(filePath, filePath === newPath ? newName : prev.title) };
    });
    // 标签 id 就是路径：改名后 activeTabId 若还指旧路径，currentNote 查不到 → 编辑区直接空白
    const active = activeTabIdRef.current;
    const nextActive = reroot(active ?? undefined);
    if (nextActive && active && nextActive !== active) setActiveTabId(nextActive);
    // 固定集合按路径存：改名/移动目录后钉住的 id 也得跟着走
    setPinnedTabs(prev => {
      const next = remapTabPins(prev, id => reroot(id) ?? null);
      pinnedTabsRef.current = next;
      return next;
    });
    refreshFileTree();
    refreshNoteIndex();
  }, [refreshFileTree, refreshNoteIndex]);

  // Find backlinks for the current note
  const refreshBacklinks = useCallback(async () => {
    if (!currentNote || !currentDir) {
      setBacklinks([]);
      setUnlinkedMentions([]);
      return;
    }
    const result = await electronAPI.invoke('find-backlinks', currentDir, currentNote.title, currentNote.filePath || '');
    if (result.success && result.backlinks) {
      setBacklinks(result.backlinks);
    } else {
      setBacklinks([]);
    }
    // 未链接提及：标题以纯文本出现、还没 [[链接]] 的笔记（尽力而为，失败不影响反链）
    try {
      const unlinked = await electronAPI.invoke('find-unlinked-mentions', currentDir, currentNote.title, currentNote.filePath || '');
      setUnlinkedMentions(unlinked?.success && unlinked.mentions ? unlinked.mentions : []);
    } catch {
      setUnlinkedMentions([]);
    }
  }, [currentNote, currentDir]);

  useEffect(() => {
    refreshBacklinks();
  }, [refreshBacklinks]);

  // Run an AI action against the current note
  const runAIAction = useCallback(async (action: AIAction, context?: string, history?: AIMessage[]): Promise<string> => {
    if (!aiConfig.enabled) {
      throw new Error('AI 功能未启用，请先在 设置 → AI 服务商 中配置。');
    }

    const noteContent = currentNote?.content || '';
    const noteTitle = currentNote?.title || '';
    const truncated = noteContent.length > 8000 ? noteContent.slice(0, 8000) + '\n...[truncated]' : noteContent;

    const systemPrompt = action === 'chat'
      ? '你是一个智能笔记助手，帮助用户整理和分析笔记内容。'
      : `你是一个笔记分析助手。请根据用户的内容执行以下操作：${action}`;

    const messages: AIMessage[] = [
      { role: 'system', content: systemPrompt },
      ...(history || []),
      { role: 'user', content: action === 'chat' ? (context || `Note: ${noteTitle}\n\n${truncated}`) : context || '' },
    ];

    const result = await electronAPI.invoke('ai-chat', aiConfig, messages);
    if (!result.success) {
      throw new Error(result.error || 'AI 请求失败');
    }
    return result.content || '（模型没有返回内容）';
  }, [aiConfig, currentNote, allFiles]);

  /**
   * 把一段 markdown 插进当前笔记。
   *
   * Why: 之前 QuickInsert 的「从模板插入」和 AI 面板的插入都是 `insertContent(text)`，
   * 没声明 contentType —— 实测模板整段变成一个段落里的**字面文本**
   * （"当前正文# 会议记录\n\n**日期：**…"），存一次盘还被转义成 `\*\*日期`。
   * 空任务项在这里也顺手补上尾空格，否则模板里的裸 `- [ ]` 会退化成普通列表并吞掉下一条。
   */
  /**
   * AI 流式对话。
   *
   * Why（2026-10-25 实测出来的真缺口）：Rust 侧 `ai_chat_stream` 的 SSE 实现是完整的，
   * 三个事件都 emit 了，而**前端一次都没调、一次都没 listen** ⇒ 整条流式链路是死的 ⇒
   * 用户只能等整段生成完，中间只有一个「思考中…」。
   *
   * 现在：订阅 token/done/error 三个事件 → 触发后端流式命令 → 逐 token 回调。
   * 浏览器演示区没有 Tauri 事件通道 ⇒ 退回整段模式（`runAIAction`）。
   */
  const runAIStreamChat = useCallback(async (
    userMsg: string,
    history: AIMessage[],
    onDelta: (delta: string) => void,
  ): Promise<string> => {
    if (!aiConfig.enabled) {
      throw new Error('AI 功能未启用，请先在 设置 → AI 服务商 中配置。');
    }
    if (!electronAPI.isTauri) {
      // 演示区没有事件通道 ⇒ 整段返回（行为与从前一致）
      return runAIAction('chat', userMsg, history);
    }
    const noteContent = currentNote?.content || '';
    const noteTitle = currentNote?.title || '';
    const truncated = noteContent.length > 8000 ? noteContent.slice(0, 8000) + '\n...[truncated]' : noteContent;
    const messages: AIMessage[] = [
      { role: 'system', content: '你是一个智能笔记助手，帮助用户整理和分析笔记内容。' },
      ...(history || []),
      { role: 'user', content: userMsg || `Note: ${noteTitle}\n\n${truncated}` },
    ];
    return runAiStream(
      {
        listen: (event, cb) => listen(event, cb),
        start: async () => {
          const r = await electronAPI.invoke('ai-chat-stream', aiConfig, messages);
          if (!r.success) throw new Error(r.error || 'AI 流式请求失败');
        },
      },
      onDelta,
    );
  }, [aiConfig, currentNote, runAIAction]);

  const insertMarkdown = useCallback((text: string) => {
    const editor = editorRef.current;
    if (!editor || !text) return;
    editor.chain().focus().insertContent('\n\n' + normalizeEmptyTaskItems(text) + '\n', { contentType: 'markdown' }).run();
  }, []);

  const handleInsertText = useCallback((text: string) => {
    insertMarkdown(text);
    setShowAIPanel(false);
  }, [insertMarkdown]);

  // 给 refreshFileTree 转接 handleExternalChange（它定义得更晚，直接引用会踩 TDZ）
  const handleExternalChangeRef = useRef<((path: string) => void) | null>(null);

  // Toast helper：实现已挪到 lib/dialogs.tsx 的全局 store，这里保留同名薄封装，
  // 让 App 内 20 多处 showToast 调用和它们的 useCallback 依赖表不用动
  const showToast = useCallback((message: string, kind?: ToastKind) => notify(message, kind), []);

  // 文件/文件夹被删掉（侧栏移到废纸篓，或外部删除）：关掉指向它的标签与分屏。
  // 不关的话标签里的内容还在，2 秒防抖自动保存会按原路径重新写盘，把刚删的文件"复活"回来。
  const closeTabsForDeletedPath = useCallback((path: string, isDirectory: boolean) => {
    const hit = (p?: string) => !!p && (p === path || (isDirectory && p.startsWith(`${path}/`)));
    const gone = new Set(openTabsRef.current.filter(t => hit(t.filePath)).map(t => t.id));
    if (gone.size === 0) return false;
    const remaining = openTabsRef.current.filter(t => !gone.has(t.id));
    setOpenTabs(remaining);
    // 被删的标签若钉过，钉也一起摘掉（否则固定集合里留着永远匹配不到的幽灵 id）
    setPinnedTabs(prev => {
      if (![...gone].some(id => prev.has(id))) return prev;
      const next = new Set(prev);
      gone.forEach(id => next.delete(id));
      pinnedTabsRef.current = next;
      return next;
    });
    const active = activeTabIdRef.current;
    if (active && gone.has(active)) {
      setActiveTabId(remaining.length ? remaining[remaining.length - 1].id : null);
    }
    setSplitNote(prev => (prev && hit(prev.filePath) ? null : prev));
    return true;
  }, []);

  const handleFileDeleted = useCallback((path: string, isDirectory: boolean) => {
    if (closeTabsForDeletedPath(path, isDirectory)) showToast(tr('toast', 'closedDeletedTabs'));
    // 图谱索引同步清掉（目录删除按前缀过滤），否则图谱里留着指向已删文件的死节点
    setGraphIndex(prev => {
      const next: typeof prev = {};
      for (const [p, e] of Object.entries(prev)) {
        if (p === path || p.startsWith(path + '/')) continue;
        next[p] = e;
      }
      return next;
    });
    refreshFileTree();
    refreshNoteIndex();
  }, [closeTabsForDeletedPath, showToast, refreshFileTree, refreshNoteIndex]);

  // 文件监听：替换旧的 5s 轮询，notify crate 推送事件
  // 状态栏那句「已保存 HH:MM」读的是 lastSaved，处理完事件顺手把 mtime 对上，
  // 免得同一次修改被重复处理时又弹一遍
  /**
   * 把盘上 mtime 对进状态栏要读的那份 state。afterSave 只给"刚刚保存成功"的场合：
   * lastSaved 是「已保存 HH:MM」唯一的数据来源，读不到盘上时间时也要把这一笔记下来，
   * 否则会一直挂着上一次保存（甚至打开）的那一刻（实测 13:57 保存后仍显示 13:47）。
   */
  const syncMtime = useCallback(async (filePath: string, opts: {
    isCurrent?: boolean; isSplit?: boolean; afterSave?: boolean; noteId?: string;
  } = {}) => {
    const { isCurrent = true, isSplit = false, afterSave = false } = opts;
    let mtime: string | null = null;
    try {
      mtime = mustSucceed(await electronAPI.invoke('get-file-modified', filePath)) as string;
    } catch (e) {
      console.warn('[note] 读取盘上修改时间失败，状态栏可能沿用上次时间:', filePath, e);
    }
    if (!mtime && !afterSave) return;
    const stamp = mtime || formatMtime();
    // 顺手把标签自己的"已知盘上时间"更新掉：切回这个标签时靠它判断盘有没有又被人动过
    const matches = (note: Note | null | undefined) => note?.filePath === filePath
      && (!opts.noteId || note.id === opts.noteId);
    const apply = (note: Note) => matches(note) ? { ...note, lastModified: stamp } : note;
    openTabsRef.current = openTabsRef.current.map(apply);
    if (splitNoteRef.current) splitNoteRef.current = apply(splitNoteRef.current);
    setOpenTabs(prev => prev.map(apply));
    setSplitNote(prev => prev ? apply(prev) : prev);
    if (isCurrent && matches(openTabsRef.current.find(x => x.id === activeTabIdRef.current))) setLastSaved(stamp);
    if (isSplit && matches(splitNoteRef.current)) setLastSavedSplit(stamp);
  }, []);

  const handleExternalChange = useCallback(async (filePath: string) => {
    const cur = openTabsRef.current.find(t => t.id === activeTabIdRef.current);
    const isCurrent = cur?.filePath === filePath;
    const isSplit = splitNoteRef.current?.filePath === filePath;
    if (!isCurrent && !isSplit) {
      // 后台标签页不在这里处理：侧栏没有"刷新"按钮、watcher 又是原生才有的，
      // 真正兜住它的是下面"切回该标签时按 mtime 对账"那个 effect
      return;
    }

    // 先读盘对账：watcher 不认人，我们自己 write_file 的那一笔半秒后也会广播回来。
    // 对得上就是回声 —— 不重载、不弹框、不打扰（决策口径见 lib/selfWrites.ts）
    let disk: string;
    try {
      const result = await readFile(filePath);
      if (!result.success || result.content === undefined) {
        showToast(tr('toast', 'reloadFailed').replace('{err}', result.error || tr('toast', 'unknownError')), 'error');
        return;
      }
      disk = result.content;
    } catch (e) {
      console.warn('重新加载失败:', e);
      showToast(tr('toast', 'reloadFailed').replace('{err}', errText(e)), 'error');
      return;
    }
    const tab = isCurrent ? cur : splitNoteRef.current;
    const action = decideExternalChange({
      disk,
      local: tab?.content ?? null,
      recorded: selfWriteOf(filePath) ?? null,
      isDirty: tab?.isDirty === true,
    });
    if (action === 'ignore') return;

    // 本地没改动时重新加载不会丢东西，直接刷并提示一句；有未保存改动才需要问，
    // 而且要说清楚"会被替换"，原来的文案只写"是否重新加载"，看不出会丢工作
    if (action === 'confirm') {
      const ok = await confirmDialog({
        title: '文件已被外部修改',
        message: `"${filePath.split('/').pop()}" 在磁盘上被改过了，而标签里有未保存的修改。重新加载会丢弃本地改动。`,
        confirmText: '丢弃本地并重新加载',
        danger: true,
      });
      if (!ok) {
        // 用户选择保留本地内容：仍要同步 mtime，否则下一次改动又会再弹一遍
        await syncMtime(filePath, { isCurrent, isSplit });
        showToast(tr('toast', 'keptLocal'), 'info');
        return;
      }
    }
    if (isCurrent) {
      updateActiveTab({ content: disk, isDirty: false });
    } else {
      setSplitNote(prev => prev ? { ...prev, content: disk, isDirty: false } : null);
    }
    showToast(tr('toast', 'loadedExternal'), 'success');
    await syncMtime(filePath, { isCurrent, isSplit });
  }, [updateActiveTab, readFile, showToast, syncMtime]);

  handleExternalChangeRef.current = handleExternalChange;

  // 切到一个"有未保存改动"的标签时先看盘上的 mtime：只有它比标签记着的更新才读盘对账。
  // 不能只比内容 —— 落盘走 prepareMarkdownForWrite（双链的 \\[\\[ 还原等），
  // 存一次盘之后"盘上内容 ≠ 标签内容"是常态，比内容会自己弹自己（实测误弹过一次）。
  // 依赖只放 activeTabId：否则每敲一个字都要 stat 一次。
  useEffect(() => {
    const cur = openTabsRef.current.find(t => t.id === activeTabId);
    const path = cur?.filePath;
    if (!path || !cur.isDirty) return;
    let cancelled = false;
    void (async () => {
      let m = '';
      try {
        m = String(mustSucceed(await electronAPI.invoke('get-file-modified', path)) || '');
      } catch {
        return; // 读不到时间戳就当没变，不打扰
      }
      if (!m || cancelled) return;
      const known = Date.parse(cur.lastModified || '') || 0;
      const now = Date.parse(m) || 0;
      // 标签记的时间就是它上次见盘上的样子；盘没更新就不打扰
      if (now && known && now <= known) return;
      await handleExternalChange(path);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId]);

  // 启动 notify watcher（监听 currentDir 整个目录树）
  useFileWatcher({
    dir: currentDir || null,
    onChanged: (filePath: string) => {
      handleExternalChange(filePath);
      // 外部改过的文件内容变了，索引也得跟着重读（后端自己读盘拿 mtime）
      if (isMarkdownPath(filePath)) void indexNote(filePath);
    },
    onRemoved: (filePath: string) => {
      const wasOpen = openTabsRef.current.some(t => t.filePath === filePath);
      closeTabsForDeletedPath(filePath, false);
      if (wasOpen) showToast(tr('toast', 'externalDeleted'));
      if (isMarkdownPath(filePath)) void unindexNote(filePath);
    },
    onCreated: (filePath: string) => {
      // 文件创建：触发一次文件树刷新（轻量）
      // 用 currentDirRef 避免闭包旧值（用户切换目录后回调里拿到的应是当前目录）
      refreshFileList(currentDirRef.current);
      if (isMarkdownPath(filePath)) void indexNote(filePath);
    },
  });

  // 打开目录时对齐 FTS 索引：外部编辑器/云同步写进来的文件不走 write_file，
  // 不主动扫一遍的话搜索会一直漏掉它们（rebuild 按 mtime 增量，重复调用几乎零成本）
  useEffect(() => {
    const dir = currentDir;
    if (!dir) return;
    let cancelled = false;
    void rebuildIndex(dir).then(status => {
      if (!cancelled && status) console.log(`[index] ${dir}: ${status.indexed}/${status.total} 篇已索引`);
    });
    return () => { cancelled = true; };
  }, [currentDir]);

  // 笔记更新事件：增量更新知识图谱 + 标签（取代每次保存后全量 read-all-notes）
  useNoteUpdated(useCallback((summary) => {
    // 只更新图谱索引，节点/边由 useMemo 派生（summary.links 是原始标题，由派生层解析）
    setGraphIndex(prev => ({
      ...prev,
      [summary.file_path]: {
        title: summary.title,
        tag: summary.tags[0] || undefined,
        links: summary.links,
        aliases: summary.aliases || [],
      },
    }));
    // 标签也按单篇重算：口径与 refreshKnowledgeIndex 一致（count = 挂了这篇的笔记数）
    setTags(prev => {
      const detached = prev
        .map(t => (t.notes.includes(summary.file_path)
          ? { ...t, notes: t.notes.filter(p => p !== summary.file_path), count: t.notes.length - 1 }
          : t))
        .filter(t => t.count > 0);
      const byName = new Map(detached.map(t => [t.name, t]));
      for (const name of summary.tags) {
        const hit = byName.get(name);
        if (hit) {
          hit.notes = [...hit.notes, summary.file_path];
          hit.count = hit.notes.length;
        } else {
          byName.set(name, { name, count: 1, notes: [summary.file_path] });
        }
      }
      return [...byName.values()].sort((a, b) => b.count - a.count);
    });
  }, []));

  /**
   * 落盘一篇模板/日记并打开。两条入口（命令面板的"今日日记"、QuickInsert 面板）原来各写一份，
   * 而且都裸调 invoke：浏览器模式下 ensure_dir/write_text_file 抛 TypeError 只留一条 console.warn
   * 就继续往下走，于是要么凭空开出一篇空白笔记、要么整条链路静默失败。合并成走桥层的一份，
   * 并把失败说给用户听。
   */
  // title 可选：日记等按日期命名的场景默认用 todayTitle()；会议纪要这类
  // 「文件名是主题、不是日期」的场景要传自己的标题，否则 tab 会显示成今天的日期。
  const createAndOpenNote = useCallback(async (filePath: string, content: string, okToast: string, title?: string) => {
    const dir = filePath.substring(0, filePath.lastIndexOf('/'));
    try {
      mustSucceed(await electronAPI.invoke('ensure-dir', dir));
      mustSucceed(await electronAPI.invoke('write-text-file', filePath, content));
    } catch (e) {
      showToast(tr('toast', 'createFailed').replace('{err}', errText(e)), 'error');
      return;
    }
    const result = await readFile(filePath);
    if (!result.success || result.content === undefined) {
      showToast(tr('toast', 'createFailed').replace('{err}', result.error || tr('toast', 'createFailedRead')), 'error');
      return;
    }
    openNote({
      id: filePath,
      title: title?.trim() || todayTitle(),
      content: result.content,
      filePath,
      lastModified: new Date().toISOString(),
      isDirty: false,
    });
    await syncMtime(filePath, { isCurrent: true, afterSave: true });
    showToast(okToast, 'success');
  }, [readFile, openNote, showToast, syncMtime]);

  // Create today's daily note
  const handleCreateDaily = useCallback(async () => {
    if (!currentDir) {
      showToast(tr('toast', 'needFolder'));
      return;
    }
    const filePath = dailyNotePath(currentDir);
    const tpl = templates.find(t => t.id === 'tpl-daily') || templates.find(t => /daily|日记|日志/i.test(t.name));
    const content = applyTemplate(tpl?.content || `# ${todayTitle()}\n\n## 今日计划\n- [ ]\n`, todayTitle());
    await createAndOpenNote(filePath, content, tr('toast', 'dailyOpened'));
    refreshFileList(currentDir);
    refreshKnowledgeIndex(currentDir);
  }, [currentDir, templates, createAndOpenNote, refreshFileList, refreshKnowledgeIndex, showToast]);

  // Electron IPC listeners 已随 Electron 迁移删除：electronAPI.isElectron 恒为
  // false，这段 effect 从未执行过；快捷键统一由 useKeyboard（T4-05）处理。

  // 键盘快捷键已抽到 useKeyboard hook（T4-05）。
  // 快捷键表定义在下方 menuActionsRef 之后 —— 表里的 handler 要用
  // menuActionsRef / reopenTabRef / handleSaveRef 这些 ref，而 useMemo 的工厂函数
  // 是在渲染期就执行的，放在这些 ref 声明之前会踩 TDZ（ReferenceError）。
  // 规则与实现见 src/lib/keyboardShortcuts.ts。

  // 关闭窗口前检查未保存的更改
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      const hasDirty = openTabsRef.current.some(t => t.isDirty);
      // 先把脏正文同步写进 WAL：beforeunload 里 await 不了写盘，而 localStorage 是同步的。
      // WKWebView 不会把 preventDefault 变成系统确认框，用户真的说走就走 ——
      // 这一笔就是"关掉应用丢掉当前缓冲区"唯一的兜底（下次启动由恢复横幅接手）。
      for (const t of openTabsRef.current) {
        if (t.isDirty && t.filePath) walStore.write(t.filePath, t.content);
      }
      // write() 只进内存镜像、按 300ms 节流落盘；关窗没有下一帧可等，
      // 这里必须同步补一次刷盘，兜底才真的在 localStorage 里。
      walStore.flush();
      void flushAllDirtyRef.current?.();
      if (hasDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  // 组件卸载时清理自动保存定时器
  useEffect(() => {
    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
      if (splitDebounce.current) {
        clearTimeout(splitDebounce.current);
      }
    };
  }, []);

  const cycleTheme = useCallback(() => {
    setTheme(prev => {
      const idx = THEMES.findIndex(t => t.name === prev);
      const next = THEMES[(idx + 1) % THEMES.length];
      applyTheme(next.name);
      return next.name;
    });
  }, []);

  const handleNewNote = useCallback(async () => {
    if (!currentDir) {
      showToast(tr('toast', 'needFolder'));
      return;
    }
    try {
      // 注意：这里只是内存态便签（filePath 为空），并没有落盘。
      // ⌘S 会走"另存为"拿到真实路径；崩溃恢复 WAL 也只在有路径时才写。
      const created = createNewNote();
      openNote(created);
      setLastSaved(null);
    } catch (e) {
      showToast(tr('toast', 'createFailed').replace('{err}', String(e)), 'error');
    }
  }, [openNote, currentDir, createNewNote, showToast]);

  const handleOpenFile = useCallback(async (filePath: string) => {
    // 若标签已打开，仅聚焦，避免覆盖未保存编辑
    if (openTabsRef.current.some(t => t.id === filePath)) {
      setActiveTabId(filePath);
      await syncMtime(filePath, { isCurrent: true });
      return;
    }
    setIsLoading(true);
    // 读不到文件只默默 return 的话：转圈停了、界面回到原样、一句提示都没有，
    // 从「最近打开」/图谱/双链点进来时看着就跟"鼠标没点上"一样，用户只会再点一次。
    const fail = (reason: string) => showToast(tr('toast', 'openFailed').replace('{name}', displayName(filePath)).replace('{reason}', reason), 'error');
    try {
      // 通用打开:按文件类型路由,生成对应 Note
      const { kindOf, mimeOf, isEditable } = await import('./lib/fileTypes');
      let kind = kindOf(filePath);
      const title = displayName(filePath);
      const mime = mimeOf(filePath);

      // 拿文件元信息
      let size = 0;
      let mtime = '';
      try {
        const meta = await getFileMeta(filePath);
        if (meta.success) { size = meta.size; mtime = meta.modified; }
      } catch (e) {
        console.warn('[note] 读取文件元信息失败，大小/时间按未知处理:', filePath, e);
      }

      // 根据类型决定读取方式
      let content = '';
      let dataUrl: string | undefined;

      if (kind === 'markdown' || kind === 'code' || kind === 'csv') {
        const result = await readFile(filePath);
        if (result.success && result.content !== undefined) {
          content = result.content;
        } else {
          fail(result.error || '文件读取失败');
          return;
        }
      } else {
        // 未识别类型先按文本试：read_to_string 遇到真二进制会直接失败 ——
        // "所有文件点开都有下文"：文本型未知文件（Makefile/.gitignore/脚本…）
        // 落进代码查看器，真二进制才走二进制查看器。
        const text = await readFile(filePath);
        if (text.success && typeof text.content === 'string') {
          content = text.content;
          kind = 'code';
        } else {
          // 二进制：小文件拿 base64 拼 dataUrl，超过 5MB 的媒体类桥层改吐 asset:// 直链（streamed）。
          // 只认 base64 的话，大视频/大图点开就是「无法打开 xxx：文件读取失败」——而那批恰恰最需要预览。
          const result = await readFileBinary(filePath);
          if (result.streamed && result.assetUrl) {
            dataUrl = result.assetUrl;
          } else if (result.success && result.base64) {
            dataUrl = `data:${mime};base64,${result.base64}`;
          } else {
            fail(text.error || result.error || '文件读取失败');
            return;
          }
        }
      }

      openNote({
        id: filePath,
        title,
        content,
        filePath,
        lastModified: new Date().toISOString(),
        isDirty: false,
        fileType: kind,
        dataUrl,
        fileSize: size,
        fileMtime: mtime,
        fileMime: mime,
        isReadonly: !isEditable(kind),
      });

      if (mtime) setLastSaved(mtime);
    } catch (e: any) {
      // invoke 在 Rust 侧返回 Err 时是 reject（路径越权、无读权限都走这里），
      // 不接住就是一条 unhandled rejection，用户那边依旧"点了没反应"
      fail(e?.message || String(e));
    } finally {
      setIsLoading(false);
    }
  }, [readFile, readFileBinary, getFileMeta, openNote, showToast, syncMtime]);

  // 图谱里点幽灵节点（[[还没创建的笔记]]）的「创建笔记」动作：
  // 按标题在当前目录落一篇空笔记并打开。先探测文件是否已在盘上——
  // 存在（比如按文件名引用、图谱索引没认出来的）就直接打开，绝不覆盖。
  const createNoteFromGhost = useCallback(async (title: string) => {
    if (!currentDir) {
      showToast(tr('toast', 'needFolder'));
      return;
    }
    const safe = title.replace(/[\\/:*?"<>|]/g, '-').trim();
    if (!safe) return;
    const filePath = `${currentDir}/${safe}.md`;
    const existing = await readFile(filePath);
    if (existing.success && existing.content !== undefined) {
      await handleOpenFile(filePath);
      setShowKnowledgeGraph(false);
      return;
    }
    await createAndOpenNote(filePath, `# ${title}\n\n`, tr('toast', 'ghostCreated').replace('{title}', title));
    refreshFileList(currentDir);
  }, [currentDir, readFile, handleOpenFile, createAndOpenNote, refreshFileList, showToast]);
  const createNoteFromGhostRef = useRef(createNoteFromGhost);
  createNoteFromGhostRef.current = createNoteFromGhost;

  // ⌘⇧T 恢复最近关掉的标签。快捷键那个 effect 只在挂载时注册一次，闭包里拿不到后面这份
  // useCallback，所以同时留一个 ref 给它调（menuActionsRef 是同一个套路）。
  const handleReopenTab = useCallback(async () => {
    const last = closedTabsRef.current.pop();
    if (!last) {
      showToast(tr('toast', 'nothingToRestore'));
      return;
    }
    await handleOpenFile(last.path);
  }, [closedTabsRef, handleOpenFile, showToast]);
  const reopenTabRef = useRef(handleReopenTab);
  reopenTabRef.current = handleReopenTab;

  // 编辑器里 Cmd+点击 [[链接]] → 按标题/文件名解析并打开（主窗格与分屏共用同一份逻辑）
  /**
   * 侧栏搜索结果点进来：除了打开文件，还要把用户看见的那个行号兑现成"光标落在匹配处"。
   * 只带查询词不带路径的话，同一条搜索结果点第二次（笔记已经开着）就再也不会重新定位了。
   */
  const handleSearchResultOpen = useCallback((filePath: string, jump?: { line?: number; query?: string }) => {
    if (jump?.query) {
      setSearchJump({ path: filePath, query: jump.query, line: jump.line || 0 });
    }
    handleOpenFile(filePath);
  }, [handleOpenFile]);

  // ===== 问笔记（RAG）=====
  // 语料规模：打开文件夹后拉一次。状态条不是关键路径，保存后的实时刷新
  // 交给下次打开面板时的懒取（ragStatus 为 null 就不显示那一行）。
  useEffect(() => {
    let alive = true;
    electronAPI.invoke('rag-status').then((r: any) => {
      if (alive && r?.success && typeof r.notes === 'number') {
        setRagStatus({ notes: r.notes, chunks: r.chunks });
      }
    }).catch(() => { /* 浏览器演示区没有索引，静默 */ });
    return () => { alive = false; };
  }, [currentDir]);

  // 引用回跳：先打开（或聚焦）目标笔记，锚点存进 ref 等内容加载后兑现
  const handleAskReveal = useCallback((path: string, anchor: string) => {
    pendingAnchorRef.current = { path, anchor, quiet: true };
    handleSearchResultOpen(path);
  }, [handleSearchResultOpen]);

  // 锚点兑现：等目标笔记成为当前笔记、Tiptap 完成首帧渲染后再定位。
  // 不能只等一个固定 120ms：大文档刚 setContent 时编辑器还没挂完（editorRef 还没暴露
  // revealText），定时器一过就跳过 ⇒ 既没跳转也没提示。改成每 100ms 重试，最多 ~1.5s；
  // 编辑器就绪后 revealText 返回是否找到，找不到（非 quiet）给一句提示。
  useEffect(() => {
    const pending = pendingAnchorRef.current;
    if (!pending || !currentNote) return;
    if (currentNote.filePath !== pending.path) return;
    let attempts = 0;
    let timer: number;
    const tryReveal = () => {
      if (pendingAnchorRef.current !== pending) return; // 已被新的锚点请求替换
      const fn = editorRef.current?.revealText;
      if (typeof fn !== 'function') {
        if (++attempts <= 15) timer = window.setTimeout(tryReveal, 100);
        else pendingAnchorRef.current = null;
        return;
      }
      const ok = fn(pending.anchor) as boolean;
      if (ok === false && !pending.quiet) {
        showToast(tr('toast', 'anchorNotFound').replace('{anchor}', pending.anchor), 'info');
      }
      pendingAnchorRef.current = null;
    };
    timer = window.setTimeout(tryReveal, 120);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentNote]);

  // 别名表：小写别名 → 文件路径（来自图谱索引里各篇的 frontmatter aliases）
  const aliasMap = useMemo(() => buildAliasMap(
    Object.entries(graphIndex).map(([filePath, e]) => ({ filePath, aliases: e.aliases })),
  ), [graphIndex]);

  // 目标标签已经激活时（currentNote 不会变 → 兑现 effect 不重跑）直接定位当前编辑器
  const handleRevealOnCurrent = useCallback((anchor: string) => {
    window.setTimeout(() => {
      const ok = editorRef.current?.revealText?.(anchor);
      if (ok === false) showToast(tr('toast', 'anchorNotFound').replace('{anchor}', anchor), 'info');
    }, 60);
  }, [showToast]);

  const handleWikiLinkNavigate = useCallback((href: string) => {
    const t = parseWikiLinkTarget(href);
    if (!t) return;
    const anchor = wikiLinkAnchor(href);
    // 「笔记名 → 文件路径」走唯一真源（noteResolve）：双链与嵌入共用；
    // 第三参别名表让 `[[别名]]` 也能解析到声明了 aliases 的笔记。
    const path = resolveNotePath(allFiles, t, aliasMap);
    const existing = path
      ? openTabsRef.current.find(x => x.filePath === path)
      : openTabsRef.current.find(x => x.title === t);
    if (existing) {
      if (anchor && existing.filePath) {
        // 目标就是当前标签：currentNote 不变，effect 不会重跑，直接定位；
        // 不写 pendingAnchorRef —— 否则之后切走再切回来，effect 会拿旧锚点再跳一次
        if (activeTabIdRef.current === existing.id) void handleRevealOnCurrent(anchor);
        else pendingAnchorRef.current = { path: existing.filePath, anchor };
      }
      setActiveTabId(existing.id);
      return;
    }
    if (path) {
      if (anchor) pendingAnchorRef.current = { path, anchor };
      void handleOpenFile(path);
    } else {
      showToast(tr('toast', 'noteNotFound').replace('{name}', t), 'error');
    }
  }, [allFiles, aliasMap, handleOpenFile, handleRevealOnCurrent, showToast]);

  // 随机打开一篇笔记（灵感/回顾）：排除当前这篇，避免「随机」点了等于没点
  const handleRandomNote = useCallback(() => {
    const notes = allFiles.filter(f => /\.(md|markdown)$/i.test(f.path || '') && f.path !== currentNote?.filePath);
    if (notes.length === 0) {
      showToast(tr('toast', 'noOtherNotes'), 'info');
      return;
    }
    const pick = notes[Math.floor(Math.random() * notes.length)];
    void handleOpenFile(pick.path);
  }, [allFiles, currentNote?.filePath, handleOpenFile, showToast]);

  // `[[` 补全的候选：目录里的 markdown 笔记名 + frontmatter 里的别名（现在都能被双链解析到）。
  // allFiles 的 name 在 refreshFileList 里就已经去掉了 .md/.markdown（它同时也是
  // handleWikiLinkNavigate 的比对键），所以"是不是 markdown"只能看 path——
  // 用 name 判扩展名会一条都筛不出来。排掉当前这篇：给自己建双链没意义。
  const wikiTargets = useMemo(() => {
    const cur = currentNote?.filePath || '';
    const seen = new Set<string>();
    for (const f of allFiles) {
      if (!/\.(md|markdown)$/i.test(f.path || '')) continue;
      if (f.path === cur) continue;
      if (f.name) seen.add(f.name);
      for (const a of graphIndex[f.path]?.aliases || []) seen.add(a);
    }
    return [...seen];
  }, [allFiles, currentNote?.filePath, graphIndex]);

  // 嵌入块 `![[名字]]` 解析用的函数 —— **与双链 `[[名字]]` 同一条真源**
  // （noteResolve.resolveNotePath）。原来嵌入走的是上一代架构的
  // `~/.z-note/notes/{id}.md` ⇒ 界面永远显示「找不到这篇笔记」。
  const resolveNote = useCallback(
    (target: string) => resolveNotePath(allFiles, target, aliasMap),
    [allFiles, aliasMap],
  );

  // 双链悬停预览：目标存在 → 读标题 + 摘要（打开着的标签优先取内存正文，未保存的编辑也算数）；
  // 解析不到路径 → null，由卡片显示「还没创建」。读盘失败不冒充幽灵。
  const loadWikiPreview = useCallback(async (target: string): Promise<WikiPreview | null> => {
    const path = resolveNotePath(allFiles, target, aliasMap);
    if (!path) return null;
    const open = openTabsRef.current.find(t => t.filePath === path);
    const title = open?.title || displayName(path);
    if (open) return { exists: true, path, title, excerpt: excerptMarkdown(open.content) };
    try {
      const res = await readFile(path);
      return { exists: true, path, title, excerpt: res?.success && typeof res.content === 'string' ? excerptMarkdown(res.content) : '' };
    } catch {
      return { exists: true, path, title, excerpt: '' };
    }
  }, [allFiles, aliasMap, readFile]);

  // 出链：当前笔记正文里的全部 [[双链]]（口径同 Rust extract_links），带解析结果。
  // 只在反链面板打开时才扫全文：每敲一个字都全量正则一遍大文档不划算
  const outgoingLinks = useMemo(() => {
    if (!currentNote || !showBacklinks) return [];
    return extractWikiLinks(currentNote.content).map(l => {
      const path = resolveNotePath(allFiles, l.target, aliasMap);
      const title = path ? (displayName(path) || l.target) : l.target;
      return { target: l.target, anchor: l.anchor, embed: l.embed, path, title };
    });
  }, [currentNote, allFiles, aliasMap, showBacklinks]);

  const handleOpenFolder = useCallback((dirPath: string) => {
    if (dirPath) {
      // 登记「授权工作区根」：后端白名单只放行用户显式打开的目录及其子树
      void electronAPI.invoke('register-workspace-root', dirPath);
      recordRecentFolder(dirPath);
      setCurrentDir(dirPath);
      localStorage.setItem('currentDir', dirPath);
      refreshFileList(dirPath);
      refreshKnowledgeIndex(dirPath);
    }
  }, [refreshFileList, refreshKnowledgeIndex]);

  const handleOpenFolderDialog = useCallback(async () => {
    const result = await electronAPI.invoke('show-open-dialog');
    if (!result.canceled && result.filePath) {
      void electronAPI.invoke('register-workspace-root', result.filePath);
      recordRecentFolder(result.filePath);
      setCurrentDir(result.filePath);
      localStorage.setItem('currentDir', result.filePath);
      refreshFileList(result.filePath);
      refreshKnowledgeIndex(result.filePath);
    }
  }, [refreshFileList, refreshKnowledgeIndex]);

  const renderFileContent = (note: Note, isSplit = false) => {
    const kind = note.fileType || 'markdown';
    const fp = note.filePath || '';
    const mime = note.fileMime || 'application/octet-stream';
    const dataUrl = note.dataUrl;
    // 所见即所得只编辑正文：Tiptap 会把 YAML 头当普通段落重排（`tags:` 和 `- 条目`
    // 之间插空行、缩进消失），存一次元数据就走形。回写时再把原块一字不动贴回去，
    // 顶部的元数据卡片显示的还是同一份 frontmatter。
    const editableBody = normalizeEmptyTaskItems(stripFrontmatter(note.content));
    const writeBack = (body: string) => withFrontmatter(note.content, body);
    // 元数据卡片读的是**这一格里那篇笔记**：早前它复用一份只跟 currentNote 走的 state，
    // 分屏右窗顶着的其实是左边那篇的标签卡。
    // 标签写回只换 `tags:` 那几行，正文一字节不动，所以编辑器不会因为改标签被重载（光标不丢）。
    const fmElement = kind === 'markdown' && metaOpen ? (
      <FrontmatterMeta
        meta={parseFrontmatter(note.content).data}
        editable
        onTagsChange={(tags) => (isSplit ? handleSplitContentChange : handleContentChange)(
          setFrontmatterTags(note.content, tags),
        )}
        onAliasesChange={(aliases) => (isSplit ? handleSplitContentChange : handleContentChange)(
          setFrontmatterAliases(note.content, aliases),
        )}
      />
    ) : null;

    // markdown 走原 tiptap 编辑器(主/分屏参数不同)
    if (kind === 'markdown') {
      if (isSplit) {
        return (
          <>
            {fmElement}
            <Editor
            noteId={note.id}
            content={editableBody}
            onChange={body => handleSplitContentChange(writeBack(body))}
            title={note.title}
            onTitleChange={handleSplitTitleChange}
            editorMode={editorMode}
            focusMode={focusMode}
            typewriterMode={typewriterMode}
            showFindReplace={false}
            onToggleFindReplace={() => {}}
            onStatsChange={setSplitStats}
            onHeadingsChange={setSplitHeadings}
            currentFilePath={fp}
            editorRef={editorRefSplit}
            onActiveHeadingChange={handleSplitActiveHeadingChange}
            scrollSyncTarget={mainScrollRef}
            onWikiLinkClick={handleWikiLinkNavigate}
            loadWikiPreview={loadWikiPreview}
            onTagClick={(tag: string) => handleTagClick(tag)}
            documentWide={rightPanelWide}
            wikiTargets={wikiTargets}
            resolveNote={resolveNote}
          />
          </>
        );
      }
      return (
        <>
          {fmElement}
          <Editor
            noteId={note.id}
            content={editableBody}
            onChange={body => handleContentChange(writeBack(body))}
            title={note.title}
            onTitleChange={handleTitleChange}
            editorMode={editorMode}
            focusMode={focusMode}
            typewriterMode={typewriterMode}
            showFindReplace={showFindReplace}
            searchJump={searchJump && currentNote?.filePath === searchJump.path
              ? { query: searchJump.query, line: searchJump.line }
              : null}
            onSearchJumpDone={() => setSearchJump(null)}
            onToggleFindReplace={() => setShowFindReplace(false)}
            onStatsChange={setStats}
            onHeadingsChange={setHeadings}
            documentWide={rightPanelWide}
            currentFilePath={fp}
            editorRef={editorRef}
            onActiveHeadingChange={handleActiveHeadingChange}
            scrollSyncTarget={splitScrollRef}
            onWikiLinkClick={handleWikiLinkNavigate}
            loadWikiPreview={loadWikiPreview}
            onTagClick={(tag: string) => handleTagClick(tag)}
            wikiTargets={wikiTargets}
            resolveNote={resolveNote}
          />
        </>
      );
    }

    // 其他类型 viewer
    switch (kind) {
      case 'image':
        return <ImageViewer filePath={fp} dataUrl={dataUrl || ''} mime={mime} />;
      case 'video':
        return <VideoPlayer filePath={fp} dataUrl={dataUrl || ''} mime={mime} />;
      case 'audio':
        return <AudioPlayer filePath={fp} dataUrl={dataUrl || ''} mime={mime} />;
      case 'code':
        return <CodeViewer filePath={fp} content={note.content} theme={theme} />;
      case 'csv':
        return <CsvViewer filePath={fp} content={note.content} />;
      case 'pdf':
        return <PdfViewer filePath={fp} dataUrl={dataUrl || ''} mime={mime} />;
      case 'docx':
        return <DocxViewer filePath={fp} dataUrl={dataUrl || ''} mime={mime} />;
      case 'xlsx':
        return <XlsxViewer filePath={fp} dataUrl={dataUrl || ''} mime={mime} />;
      case 'binary':
      default:
        return (
          <BinaryViewer
            filePath={fp}
            size={note.fileSize || 0}
            modified={note.fileMtime || ''}
            mime={mime}
          />
        );
    }
  };

  // ---------- WAL 暂存内容的恢复入口 ----------
  const refreshWal = useCallback(() => {
    setWalEntries(Object.values(walStore.readAll()).sort((a, b) => b.ts - a.ts));
  }, []);

  useEffect(() => {
    refreshWal();
  }, [refreshWal]);

  // 把暂存内容塞回标签：已打开的原地覆盖并标脏；未打开的直接用暂存内容建标签
  // （不从磁盘读，避免"读盘失败却已经把 WAL 清掉"造成二次丢失）
  const restoreWalEntry = useCallback(async (entry: WalEntry) => {
    if (openTabsRef.current.some(t => t.id === entry.filePath)) {
      setOpenTabs(prev => prev.map(t =>
        t.id === entry.filePath ? { ...t, content: entry.content, isDirty: true } : t
      ));
    } else {
      const { kindOf, isEditable } = await import('./lib/fileTypes');
      const kind = kindOf(entry.filePath);
      openNote({
        id: entry.filePath,
        filePath: entry.filePath,
        title: displayName(entry.filePath),
        content: entry.content,
        fileType: kind,
        isReadonly: !isEditable(kind),
        isDirty: true,
      });
    }
    setActiveTabId(entry.filePath);
    walStore.clear(entry.filePath);
    refreshWal();
    showToast(tr('toast', 'restoredStaged'));
  }, [openNote, refreshWal]);

  const restoreAllWal = useCallback(async () => {
    const pending = Object.values(walStore.readAll());
    for (const entry of pending) {
      await restoreWalEntry(entry);
    }
  }, [restoreWalEntry]);

  const discardWalEntry = useCallback((filePath: string) => {
    walStore.clear(filePath);
    refreshWal();
  }, [refreshWal]);

  const discardAllWal = useCallback(() => {
    for (const filePath of Object.keys(walStore.readAll())) {
      walStore.clear(filePath);
    }
    refreshWal();
    showToast(tr('toast', 'discardedStaged'));
  }, [refreshWal, showToast]);

  const saveFeedback = useCallback((note: Note, state: 'saving' | 'saved' | 'error') => {
    const main = openTabsRef.current.find(t => t.id === activeTabIdRef.current);
    const feedback = (live: Note) => state === 'saved' && live.isDirty ? 'dirty' : state;
    if (sameNote(main, note)) setMainSaveState(feedback(main));
    if (sameNote(splitNoteRef.current, note)) setSplitSaveState(feedback(splitNoteRef.current));
  }, []);

  useEffect(() => {
    setMainSaveState(currentNote?.isDirty ? 'dirty' : 'idle');
  }, [currentNote?.id, currentNote?.content, currentNote?.title]);
  useEffect(() => {
    setSplitSaveState(splitNote?.isDirty ? 'dirty' : 'idle');
  }, [splitNote?.id, splitNote?.content, splitNote?.title]);

  const handleSaveAs = useCallback(async () => {
    const note = openTabsRef.current.find(t => t.id === activeTabIdRef.current);
    if (!note) return;
    const title = note.title || '未命名';
    const result = await showSaveDialog(`~/Documents/${title}.md`);
    if (result.canceled || !result.filePath) return;
    saveFeedback(note, 'saving');
    try {
      // The dialog may outlive a tab switch; resolve the original identity, not activeTabId.
      const saved = await noteSaverRef.current!.save(note, result.filePath);
      if (!saved) return;
      saveFeedback({ ...saved, filePath: result.filePath }, 'saved');
      await syncMtime(result.filePath, { isCurrent: true, isSplit: true, afterSave: true, noteId: saved.id });
      showToast(tr('toast', 'saved'), 'success');
    } catch (e) {
      saveFeedback(note, 'error');
      showToast(tr('toast', 'saveAsFailed').replace('{err}', errText(e)), 'error');
    } finally {
      refreshWal();
    }
  }, [showSaveDialog, showToast, syncMtime, saveFeedback, refreshWal]);

  const handleSave = useCallback(async (opts?: { auto?: boolean }) => {
    const note = openTabsRef.current.find(t => t.id === activeTabIdRef.current);
    if (!note?.isDirty) return;
    if (!note.filePath) {
      // 自动保存（2s 防抖 / 5s 兜底扫描 / 失焦 / 切后台）绝不弹对话框：
      // 未命名笔记是内存态便签，自动路径对它无事可做，静默跳过。
      // 只有显式保存（⌘S / 菜单 / 工具栏）才走「另存为」问路径——
      // 否则碰一个字 2 秒后就蹦一个模态框，用户完全不知道自己做了什么。
      if (opts?.auto) return;
      return handleSaveAs();
    }
    saveFeedback(note, 'saving');
    let saved: Note | null;
    try {
      saved = await noteSaverRef.current!.save(note);
    } catch (e) {
      saveFeedback(note, 'error');
      refreshWal();
      showToast(tr('toast', 'saveFailedStaged').replace('{err}', errText(e)), 'error');
      return;
    }
    if (!saved) return;
    refreshWal();
    saveFeedback(saved, 'saved');
    // Backup/mtime are metadata only: never clear dirty after awaiting either one.
    try {
      if (shouldCreateBackup(note.filePath)) {
        mustSucceed(await electronAPI.invoke('create-backup', note.filePath, saved.content));
        markBackedUp(note.filePath);
      }
    } catch (e) {
      console.warn('创建备份失败:', errText(e));
    }
    await syncMtime(note.filePath, { isCurrent: true, isSplit: true, afterSave: true, noteId: saved.id });
    showToast(tr('toast', 'saved'), 'success');
    if (!electronAPI.isTauri && currentDir) void refreshKnowledgeIndex(currentDir);
    if (currentDir) refreshBacklinks();
  }, [handleSaveAs, currentDir, refreshKnowledgeIndex, refreshBacklinks, showToast, syncMtime, saveFeedback, refreshWal]);
  handleSaveRef.current = handleSave;

  const handleExportHtml = useCallback(async () => {
    if (!currentNote) return;
    const filePath = currentNote.filePath || `~/Documents/${currentNote.title}.md`;
    const result = await exportHtml(currentNote.content, filePath);
    if (result.success) {
      showToast(tr('toast', 'exportedHtml').replace('{path}', String(result.filePath)), 'success');
    } else {
      showToast(tr('toast', 'exportFailed').replace('{err}', result.error || tr('toast', 'unknownError')), 'error');
    }
  }, [currentNote, exportHtml, showToast]);

  const handleExportPdf = useCallback(async () => {
    if (!currentNote) return;
    const filePath = currentNote.filePath || `~/Documents/${currentNote.title}.md`;
    const result = await exportPdf(currentNote.content, filePath);
    if (result.success) {
      showToast(tr('toast', 'exportedPdf').replace('{path}', String(result.filePath)), 'success');
    } else {
      showToast(tr('toast', 'exportFailed').replace('{err}', result.error || tr('toast', 'unknownError')), 'error');
    }
  }, [currentNote, exportPdf, showToast]);

  const handleContentChange = useCallback((content: string) => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    updateActiveTab({ content, isDirty: true });
    debounceTimer.current = setTimeout(() => handleSaveRef.current({ auto: true }), 2000);
  }, [updateActiveTab]);

  const handleTitleChange = useCallback((title: string) => {
    updateActiveTab({ title, isDirty: true });
  }, [updateActiveTab]);

  // 分屏右窗格的保存（独立防抖）
  const splitDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleSaveSplit = useCallback(async () => {
    const note = splitNoteRef.current;
    if (!note?.isDirty || !note.filePath) return;
    saveFeedback(note, 'saving');
    let saved: Note | null;
    try {
      saved = await noteSaverRef.current!.save(note);
    } catch (e) {
      saveFeedback(note, 'error');
      refreshWal();
      showToast(tr('toast', 'splitSaveFailed').replace('{err}', errText(e)), 'error');
      return;
    }
    if (!saved) return;
    refreshWal();
    saveFeedback(saved, 'saved');
    try {
      if (shouldCreateBackup(note.filePath)) {
        mustSucceed(await electronAPI.invoke('create-backup', note.filePath, saved.content));
        markBackedUp(note.filePath);
      }
    } catch (e) {
      console.warn('分屏创建备份失败:', errText(e));
    }
    await syncMtime(note.filePath, { isCurrent: true, isSplit: true, afterSave: true, noteId: saved.id });
    if (!electronAPI.isTauri && currentDir) void refreshKnowledgeIndex(currentDir);
    if (currentDir) refreshBacklinks();
  }, [currentDir, refreshKnowledgeIndex, refreshBacklinks, showToast, syncMtime, saveFeedback, refreshWal]);
  handleSaveSplitRef.current = handleSaveSplit;

  // ===== 后台标签的落盘兜底 =====
  // 只有当前标签和分屏有 2 秒防抖自动保存：其它标签的正文只活在内存里，而 WAL 又只在
  // "写盘失败"那一刻才记。失败模式：改了三篇、切去别的软件、应用被强退/崩溃 →
  // 后台那两篇整篇丢，重启连恢复横幅的素材都没有（beforeunload 在 WKWebView 里弹不出确认框）。
  // 所以：窗口失焦 / 切标签 / 每 5 秒各扫一次，把仍带脏标记的标签真正写盘；
  // 每一次写盘都先暂存 WAL，成功后才清掉 —— 恢复横幅由此只呈现"真没落盘"的内容。
  const flushAllDirty = useCallback(async () => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      // 当前标签与分屏交给各自的保存函数：状态栏、备份节流、toast 都在那边
      await handleSaveRef.current?.({ auto: true });
      await handleSaveSplitRef.current?.();
      const activeId = activeTabIdRef.current;
      const pending = openTabsRef.current.filter(t => t.isDirty && t.filePath && t.id !== activeId);
      for (const t of pending) {
        const path = t.filePath as string;
        // 盘上比标签记着的还新 = 外部编辑器动过：这一篇不覆盖，留给切回去时的对账流程问用户
        try {
          const disk = String(mustSucceed(await electronAPI.invoke('get-file-modified', path)) || '');
          const known = Date.parse(t.lastModified || '') || 0;
          const nowMs = Date.parse(disk) || 0;
          if (known && nowMs && nowMs > known) continue;
        } catch (e) {
          // 读不到盘上时间就不能断定"没被外部改过"；至少留痕，不要让覆盖发生得无声无息
          console.warn('[note] 关闭前对账时读不到盘上修改时间，仍按本标签内容保存:', path, e);
        }
        try {
          const saved = await noteSaverRef.current!.save(t);
          if (saved) await syncMtime(path, { isCurrent: false, afterSave: true, noteId: saved.id });
        } catch (e) {
          showToast(tr('toast', 'bgSaveFailed').replace('{name}', displayName(path) || path).replace('{err}', errText(e)), 'error');
        }
      }
      if (pending.length) refreshWal();
    } finally {
      flushingRef.current = false;
    }
  }, [syncMtime, showToast, refreshWal]);
  flushAllDirtyRef.current = flushAllDirty;

  useEffect(() => {
    // 失焦/隐藏/切标签立刻 flush：这三处都是"用户已经离开这篇"的时刻，写盘不会打断输入
    const flush = () => void flushAllDirtyRef.current?.();
    const onVisibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener('blur', flush);
    document.addEventListener('visibilitychange', onVisibility);
    const sweep = window.setInterval(flush, 5000);
    return () => {
      window.removeEventListener('blur', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(sweep);
      // 卸载前最后一次机会：定时器还要被 clearTimeout 掉，先把脏正文 flush/WAL 出去
      flush();
    };
  }, []);

  const handleSplitContentChange = useCallback((content: string) => {
    if (!splitNote) return;
    updateNote(splitNote.id, { content, isDirty: true });
    if (splitDebounce.current) clearTimeout(splitDebounce.current);
    splitDebounce.current = setTimeout(() => handleSaveSplitRef.current(), 2000);
  }, [splitNote, updateNote]);

  const handleSplitTitleChange = useCallback((title: string) => {
    if (!splitNote) return;
    updateNote(splitNote.id, { title, isDirty: true });
  }, [splitNote, updateNote]);

  // Wiki links are now tracked globally via refreshKnowledgeIndex (reads all notes).
  // This handler is kept for the Editor's prop interface but does not mutate graph state
  // (the previous implementation duplicated links on every keystroke).
  const handleJumpToHeading = useCallback((pos: number) => {
    editorRef.current?.jumpToHeading?.(pos);
  }, []);

  // 分屏右窗格标题跳转（使用 editorRefSplit）
  const handleJumpToHeadingSplit = useCallback((pos: number) => {
    editorRefSplit.current?.jumpToHeading?.(pos);
  }, []);

  // Track active heading based on cursor position（由 Editor 通过 onActiveHeadingChange 上报）
  const handleActiveHeadingChange = useCallback((id: string | null) => {
    setActiveHeading(id);
  }, []);

  // 分屏右窗格的活跃标题变化
  const handleSplitActiveHeadingChange = useCallback((id: string | null) => {
    setSplitActiveHeading(id);
  }, []);

  // ===== 原生菜单栏事件分发（Rust 侧 emit 的 "zennote-menu"）=====
  // 动作表每次渲染刷新到 ref，确保菜单触发时调用的是最新闭包（依赖 currentNote 等状态）。
  // 注意：必须位于所有被引用 handler 声明之后（useMemo factory 在渲染时立即执行，避免 TDZ）。
  const openWelcomeGuide = useCallback(() => {
    openNote({
      id: 'demo-welcome',
      title: '使用指南',
      content: DEMO_CONTENT,
      filePath: '',
      fileType: 'markdown',
      lastModified: new Date().toISOString(),
      isDirty: false,
    });
  }, [openNote]);
  const menuActions: Record<string, () => void> = useMemo(() => ({
    'new-note': handleNewNote,
    'open-folder': handleOpenFolderDialog,
    'save': () => handleSaveRef.current(),
    'save-as': handleSaveAs,
    'export-html': handleExportHtml,
    'export-pdf': handleExportPdf,
    'create-daily': handleCreateDaily,
    'meeting-minutes': () => setShowMeetingMinutes(true),
    'version-history': () => setShowVersionHistory(true),
    'close-tab': () => { if (activeTabIdRef.current) closeTab(activeTabIdRef.current); },
    'find': () => setShowFindReplace(true),
    'toggle-sidebar': () => setSidebarOpen(prev => !prev),
    'toggle-outline': () => setOutlineOpen(prev => !prev),
    'toggle-backlinks': () => setShowBacklinks(prev => !prev),
    'toggle-graph': () => setShowKnowledgeGraph(prev => !prev),
    'toggle-ai': () => setShowAIPanel(prev => !prev),
    'toggle-ask': () => setShowAskPanel(prev => !prev),
    'toggle-source': () => setEditorMode(prev => prev === 'wysiwyg' ? 'source' : 'wysiwyg'),
    'toggle-focus': () => setFocusMode(prev => !prev),
    'toggle-typewriter': () => setTypewriterMode(prev => !prev),
    'cycle-theme': cycleTheme,
    'quick-switch': () => setShowQuickSwitcher(true),
    'command-palette': () => setShowCommandPalette(true),
    'command-palette-help': () => setShowCommandPalette(true),
    'prev-tab': () => switchTab(-1),
    'next-tab': () => switchTab(1),
    'open-settings': () => setShowSettings(true),
    'welcome-guide': openWelcomeGuide,
  }), [handleNewNote, handleOpenFolderDialog, handleSaveAs, handleExportHtml, handleExportPdf, handleCreateDaily, cycleTheme, closeTab, switchTab, openWelcomeGuide]);
  const menuActionsRef = useRef(menuActions);
  menuActionsRef.current = menuActions;

  // Keyboard shortcuts —— 集中成一张表（T4-05）
  //
  // 表本身在 lib/appShortcuts.ts（纯数据 + 纯函数，可单测）；这里只把动作接进来。
  // 顺序即优先级：第一条命中的生效（与改造前那条 else-if 链的短路顺序一致）。
  // handler 里要读最新 state 的一律走 ref：闭包里直接调的 handler 永远是首帧那一份 ——
  // 凡读 state 的（create-daily 要 currentDir）都会因此拿到过期值，实测 Cmd+Shift+D
  // 在已经打开 demo 目录的情况下弹「请先打开一个文件夹」。统一走 menuActionsRef，
  // 它每次渲染都重新指向当前闭包（菜单事件通道本来就是这么接的）。
  const keyboardShortcuts = useMemo<KeyboardShortcut[]>(
    () =>
      createAppShortcuts({
        // 分屏时保存分屏那篇，否则保存当前笔记
        save: () => {
          if (document.activeElement?.closest('.editor-pane-split')) {
            handleSaveSplitRef.current();
          } else {
            handleSaveRef.current();
          }
        },
        openQuickSwitcher: () => setShowQuickSwitcher(true),
        openCommandPalette: () => setShowCommandPalette(true),
        newNote: () => menuActionsRef.current['new-note']?.(),
        saveAs: () => menuActionsRef.current['save-as']?.(),
        toggleSidebar: () => menuActionsRef.current['toggle-sidebar']?.(),
        openTemplate: () => setShowQuickInsert(true),
        openFindReplace: () => setShowFindReplace(true),
        toggleEditorMode: () => setEditorMode(prev => (prev === 'wysiwyg' ? 'source' : 'wysiwyg')),
        openFolder: () => menuActionsRef.current['open-folder']?.(),
        toggleAiPanel: () => setShowAIPanel(prev => !prev),
        toggleAskPanel: () => setShowAskPanel(prev => !prev),
        openSettings: () => setShowSettings(true),
        createDailyNote: () => menuActionsRef.current['create-daily']?.(),
        toggleKnowledgeGraph: () => setShowKnowledgeGraph(prev => !prev),
        reopenClosedTab: () => { void reopenTabRef.current(); },
        openVersionHistory: () => setShowVersionHistory(true),
        closeTab: () => {
          if (activeTabIdRef.current) closeTab(activeTabIdRef.current);
        },
        prevTab: () => switchTab(-1),
        nextTab: () => switchTab(1),
        toggleSplit: () => toggleSplit(),
        closeOverlays: () => {
          setShowQuickSwitcher(false);
          setShowCommandPalette(false);
          setShowFindReplace(false);
          setShowQuickInsert(false);
          setShowVersionHistory(false);
        },
      }),
    [closeTab, switchTab, toggleSplit],
  );
  useKeyboard(keyboardShortcuts);

  useEffect(() => {
    if (!electronAPI.isTauri) return;
    let unlisten: (() => void) | undefined;
    listen<string>('zennote-menu', (event) => {
      menuActionsRef.current[event.payload]?.();
    }).then(fn => { unlisten = fn; }).catch(console.warn);
    return () => { unlisten?.(); };
  }, []);

  // 家族深链（zbiz://note/open?file=…）：box 等产品递过来的文件直接在这里打开。
  //
  // 机制（冷启动补取 + zbiz-open 监听 + 不静默吞掉）在共享层 startDeepLinkReceiver，
  // 本仓只提供语义：resolveNoteDeepLink 决定「打开哪个文件、定位到哪」。
  //
  // handleOpenFile 依赖较多、重注册监听会漏事件，用 ref 取最新一份。
  const openFileRef = useRef(handleOpenFile);
  useEffect(() => { openFileRef.current = handleOpenFile; }, [handleOpenFile]);

  useEffect(() => {
    if (!electronAPI.isTauri) return;
    const stop = startDeepLinkReceiver({
      productId: "note",
      invoke: () => electronAPI.invoke('zbiz-take-pending') as Promise<HandoffItem[]>,
      listen: (event, handler) => listen(event, handler),
      translate: (item) => {
        const out = resolveNoteDeepLink(item);
        if (!out.file) {
          return { ok: false, problem: out.problem ?? '深链里没有可打开的文件' };
        }
        return {
          ok: true,
          effect: { file: out.file, query: out.query, line: out.line },
        };
      },
      onProblem: (msg) => {
        console.warn('[note] 深链:', msg);
        showToast(msg, 'error');
      },
      onEffect: (effect) => {
        const file = String(effect.file ?? '');
        if (!file) return;
        void openFileRef.current(file).then(() => {
          // 打开之后再定位：定位依赖编辑器已挂载并拿到正文，
          // 先定位再打开的话定位指令会落在一个还没加载的编辑器上。
          const query = effect.query ? String(effect.query) : null;
          const line = typeof effect.line === 'number' ? effect.line : null;
          if (query) {
            setSearchJump({ path: file, query, line: line ?? 1 });
          }
        });
      },
      log: (msg, item) => console.debug('[note] 深链', msg, item),
    });
    return stop;
  }, [showToast]);

  // Build command palette commands
  // 标题/分类统一中文（与应用其余 UI 一致），id 保留英文以支持英文前缀检索
  const commands: Command[] = useMemo(() => [
    { id: 'new-note', title: '新建笔记', shortcut: 'Cmd+N', category: '文件', action: handleNewNote },
    { id: 'save', title: '保存', shortcut: 'Cmd+S', category: '文件', action: handleSave },
    { id: 'save-as', title: '另存为', shortcut: 'Cmd+Shift+S', category: '文件', action: handleSaveAs },
    { id: 'daily-note', title: '今日日记', shortcut: 'Cmd+Shift+D', category: '文件', action: handleCreateDaily },
    { id: 'meeting-minutes', title: '从音频生成会议纪要', category: 'AI', action: () => setShowMeetingMinutes(true) },
    { id: 'open-folder', title: '打开文件夹', shortcut: 'Cmd+Shift+O', category: '文件', action: handleOpenFolderDialog },
    { id: 'version-history', title: '版本历史', shortcut: 'Cmd+Shift+H', category: '文件', action: () => setShowVersionHistory(true) },
    { id: 'insert-template', title: '从模板插入', shortcut: 'Cmd+Shift+I', category: '插入', action: () => setShowQuickInsert(true) },
    { id: 'export-html', title: '导出为 HTML', category: '导出', action: handleExportHtml },
    { id: 'export-pdf', title: '导出为 PDF', category: '导出', action: handleExportPdf },
    { id: 'toggle-source', title: '切换源码模式', shortcut: 'Cmd+/', category: '视图', action: () => setEditorMode(prev => prev === 'wysiwyg' ? 'source' : 'wysiwyg') },
    { id: 'toggle-focus', title: '切换专注模式', category: '视图', action: () => setFocusMode(prev => !prev) },
    { id: 'toggle-typewriter', title: '切换打字机模式', category: '视图', action: () => setTypewriterMode(prev => !prev) },
    { id: 'toggle-sidebar', title: '切换侧边栏', shortcut: 'Cmd+B', category: '视图', action: () => setSidebarOpen(prev => !prev) },
    { id: 'toggle-outline', title: '切换大纲', category: '视图', action: () => setOutlineOpen(prev => !prev) },
    { id: 'toggle-graph', title: '切换知识图谱', shortcut: 'Cmd+Shift+G', category: '视图', action: () => setShowKnowledgeGraph(prev => !prev) },
    { id: 'toggle-backlinks', title: '切换反向链接', category: '视图', action: () => setShowBacklinks(prev => !prev) },
    { id: 'toggle-split', title: '切换分屏', shortcut: 'Cmd+\\', category: '视图', action: toggleSplit },
    { id: 'cycle-theme', title: '切换主题', category: '视图', action: cycleTheme },
    { id: 'close-tab', title: '关闭标签页', shortcut: 'Cmd+W', category: '视图', action: () => { if (activeTabIdRef.current) closeTab(activeTabIdRef.current); } },
    { id: 'close-all-tabs', title: '关闭全部标签页', category: '标签', action: () => { void closeAllTabs(); } },
    { id: 'reopen-tab', title: '恢复最近关闭的标签', shortcut: 'Cmd+Shift+T', category: '标签', action: () => { void handleReopenTab(); } },
    { id: 'toggle-pin-tab', title: '固定 / 取消固定当前标签页', category: '标签', action: () => { if (activeTabIdRef.current) togglePinTab(activeTabIdRef.current, !pinnedTabsRef.current.has(activeTabIdRef.current)); } },
    { id: 'next-tab', title: '下一个标签页', shortcut: 'Cmd+Shift+]', category: '视图', action: () => switchTab(1) },
    { id: 'prev-tab', title: '上一个标签页', shortcut: 'Cmd+Shift+[', category: '视图', action: () => switchTab(-1) },
    { id: 'toggle-ai', title: '切换 AI 助手', shortcut: 'Cmd+J', category: 'AI', action: () => setShowAIPanel(prev => !prev) },
    { id: 'toggle-ask', title: '问我的笔记（带出处检索问答）', shortcut: 'Cmd+Shift+A', category: 'AI', action: () => setShowAskPanel(prev => !prev) },
    { id: 'toggle-find', title: '查找与替换', shortcut: 'Cmd+F', category: '编辑', action: () => setShowFindReplace(true) },
    { id: 'quick-switch', title: '快速切换文件', shortcut: 'Cmd+P', category: '跳转', action: () => setShowQuickSwitcher(true) },
    { id: 'random-note', title: '随机打开一篇笔记', category: '跳转', action: handleRandomNote },
    { id: 'open-settings', title: '打开设置', shortcut: 'Cmd+,', category: '设置', action: () => setShowSettings(true) },
    { id: 'welcome-guide', title: '打开新手引导', category: '设置', action: openWelcomeGuide },
  ], [handleNewNote, handleSave, handleSaveAs, handleCreateDaily, handleOpenFolderDialog, handleExportHtml, handleExportPdf, cycleTheme, closeTab, switchTab, toggleSplit, openWelcomeGuide, closeAllTabs, togglePinTab, handleReopenTab, handleRandomNote]);

  // ☰ 应用菜单（openidea 风格一屏平铺）：条目与命令面板同源（commands），
  // 编辑预定义/窗口/关于等系统项单独补。原生菜单仍挂在窗口上只为驱动快捷键。
  const appMenuGroups = useMemo<AppMenuGroup[]>(() => {
    const byId = new Map(commands.map(c => [c.id, c]));
    const cmd = (id: string, icon: LucideIcon): AppMenuItem => {
      const c = byId.get(id);
      return {
        id,
        label: c?.title ?? id,
        shortcut: c?.shortcut ? modKeys(c.shortcut) : undefined,
        icon,
        action: c?.action ?? (() => {}),
      };
    };
    const sep = (id: string): AppMenuItem => ({ id, label: '', sep: true, action: () => {} });
    // 编辑预定义项：WebView 原生撤销/剪贴板（内容可编辑时生效，只读查看器里自然无操作）
    const exec = (id: string, execId: string, label: string, icon: LucideIcon): AppMenuItem => ({
      id,
      label,
      icon,
      action: () => {
        document.execCommand(execId);
      },
    });
    const sys = (id: string, label: string, icon: LucideIcon | undefined, action: () => void): AppMenuItem => ({ id, label, icon, action });

    return [
      {
        label: '文件',
        items: [
          cmd('new-note', FilePlus),
          cmd('open-folder', FolderOpen),
          sep('f1'),
          cmd('save', Save),
          cmd('save-as', SaveAll),
          sep('f2'),
          cmd('export-html', FileCode),
          cmd('export-pdf', FileDown),
          sep('f3'),
          cmd('daily-note', Calendar),
          cmd('meeting-minutes', Mic),
          cmd('version-history', History),
          sep('f4'),
          cmd('close-tab', X),
        ],
      },
      {
        label: '编辑',
        items: [
          exec('undo', 'undo', '撤销', Undo2),
          exec('redo', 'redo', '重做', Redo2),
          sep('e1'),
          exec('cut', 'cut', '剪切', Scissors),
          exec('copy', 'copy', '拷贝', Copy),
          exec('paste', 'paste', '粘贴', ClipboardPaste),
          exec('select-all', 'selectAll', '全选', Frame),
          sep('e2'),
          cmd('toggle-find', Search),
        ],
      },
      {
        label: '视图',
        items: [
          cmd('toggle-sidebar', PanelLeft),
          cmd('toggle-outline', ListTree),
          cmd('toggle-backlinks', Link2),
          cmd('toggle-graph', Network),
          cmd('toggle-ai', Sparkles),
          cmd('toggle-ask', ScanSearch),
          sep('v1'),
          cmd('toggle-source', Code),
          cmd('toggle-focus', Eye),
          cmd('toggle-typewriter', AlignCenter),
          sep('v2'),
          cmd('cycle-theme', Palette),
        ],
      },
      {
        label: '前往',
        items: [
          cmd('quick-switch', FileText),
          cmd('random-note', Shuffle),
          sys('command-palette', '命令面板', CommandIcon, () => setShowCommandPalette(true)),
          sep('g1'),
          cmd('prev-tab', ChevronLeft),
          cmd('next-tab', ChevronRight),
        ],
      },
      {
        label: '窗口',
        items: [
          sys('minimize', '最小化', Minus, () => { void getCurrentWindow().minimize(); }),
          sys('maximize', '缩放', Maximize2, () => { void getCurrentWindow().toggleMaximize(); }),
        ],
      },
      {
        label: '帮助',
        items: [
          cmd('welcome-guide', BookOpen),
          sys('command-palette-help', '全部命令（命令面板）', CommandIcon, () => setShowCommandPalette(true)),
          sep('h1'),
          cmd('open-settings', Settings2),
          sys('about', `关于 ZenNote ${__APP_VERSION__}`, HelpCircle, () => showToast(`ZenNote ${__APP_VERSION__}`)),
          sys('quit', '退出', X, () => { void getCurrentWindow().close(); }),
        ],
      },
    ];
  }, [commands]);

  const handleTagClick = useCallback((tag: string) => {
    setActiveTag(prev => prev === tag ? null : tag);
  }, []);

  // 重命名/合并标签：对每一篇受影响笔记做「读 → 纯函数改写 → 原子写」，
  // 并同步打开着的标签内容（不然后续自动保存会把旧标签写回去）。
  // 先 flush 未保存改动：否则随后的读-改-写会覆盖掉用户刚打的字。
  const handleRenameTag = useCallback(async (oldTag: string, newTag: string, paths: string[]) => {
    if (!oldTag || !newTag || oldTag === newTag || paths.length === 0) return;
    await flushAllDirtyRef.current?.();
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    for (const p of paths) {
      try {
        const res = mustSucceed(await readFile(p));
        const before = typeof res.content === 'string' ? res.content : '';
        const after = renameTagInContent(before, oldTag, newTag);
        if (after === before) { skipped++; continue; }
        await writeFile(p, after);
        // 内存里的标签内容跟着换（标签页开着时别让它记住旧内容，否则下次保存又写回去了）
        setOpenTabs(prev => prev.map(t => (t.filePath === p ? { ...t, content: after, isDirty: false } : t)));
        setSplitNote(prev => (prev && prev.filePath === p ? { ...prev, content: after, isDirty: false } : prev));
        if (isMarkdownPath(p)) void indexNote(p);
        updated++;
      } catch (e) {
        console.warn('[note] 重命名标签改写文件失败:', p, e);
        failed++;
      }
    }
    // 当前筛选着的标签跟着改名，否则筛选会突然空掉
    setActiveTag(prev => {
      if (!prev) return prev;
      if (prev === oldTag) return newTag;
      if (prev.startsWith(oldTag + '/')) return newTag + prev.slice(oldTag.length);
      return prev;
    });
    refreshNoteIndex();
    refreshFileTree();
    if (failed > 0) {
      showToast(`标签已改名：更新 ${updated} 篇，失败 ${failed} 篇`, 'error');
    } else {
      showToast(`已把 #${oldTag} 改名为 #${newTag}（更新 ${updated} 篇${skipped ? `，${skipped} 篇无需改动` : ''}）`, 'success');
    }
  }, [readFile, writeFile, refreshNoteIndex, refreshFileTree, showToast]);

  // 右侧面板"宽/窄"切换：窄 = 300px(可拖拽微调)；宽 = 占满除侧边栏外的剩余宽度(隐藏编辑器)
  const toggleRightPanelWide = useCallback(() => {
    setRightPanelWide(prev => {
      const next = !prev;
      localStorage.setItem('rightPanelWide', next ? '1' : '0');
      return next;
    });
  }, []);

  // 当前打开的右侧面板（按优先级：KnowledgeGraph > AskPanel > AIPanel > Backlinks > Outline）
  const activeRightPanel: 'graph' | 'ask' | 'ai' | 'backlinks' | 'outline' | null =
    showKnowledgeGraph && currentNote ? 'graph'
    : showAskPanel ? 'ask'
    : showAIPanel ? 'ai'
    : showBacklinks && currentNote ? 'backlinks'
    : outlineOpen && currentNote ? 'outline'
    : null;

  // 右缘工具栏的开关语义：点已激活的 = 收起；点其它 = 一次只开一个（互斥在这里统一做，
  // 否则按上面的优先级，开着 AI 时点大纲会被优先级静默吞掉）
  const toggleRightPanel = useCallback((p: 'graph' | 'ask' | 'ai' | 'backlinks' | 'outline') => {
    if (activeRightPanel === p) {
      if (p === 'graph') setShowKnowledgeGraph(false);
      else if (p === 'ask') setShowAskPanel(false);
      else if (p === 'ai') setShowAIPanel(false);
      else if (p === 'backlinks') setShowBacklinks(false);
      else setOutlineOpen(false);
      return;
    }
    setShowKnowledgeGraph(p === 'graph');
    setShowAskPanel(p === 'ask');
    setShowAIPanel(p === 'ai');
    setShowBacklinks(p === 'backlinks');
    setOutlineOpen(p === 'outline');
  }, [activeRightPanel]);

  // When a tag is active, filter the quick switcher-style file list to that tag's notes
  // 嵌套标签：选中父标签时包含所有后代标签的笔记（前缀匹配 "tag/" 或完全相等）
  //
  // Why 用反向索引而不是遍历 tags：
  // 标签上万时，「遍历全部标签 + flatMap 全部笔记路径」= 百万级字符串操作，
  // 点一次标签就要几秒 —— 这是"点标签右侧白屏"的**直接**触发点。
  // 反向索引把「标签名 → 笔记路径集合」预计算好，查询退化成
  // 「只遍历与 activeTag 相关的标签」⇒ 与标签总量无关。
  const taggedFiles = useMemo(() => {
    if (!activeTag) return allFiles;
    const paths = new Set<string>();
    for (const t of tags) {
      if (t.name === activeTag || t.name.startsWith(activeTag + '/')) {
        for (const p of t.notes) paths.add(p);
      }
    }
    return Array.from(paths).map(p => ({
      path: p,
      name: displayName(p) || p,
      lastModified: Date.now(),
    }));
  }, [activeTag, tags, allFiles]);

  return (
    <ErrorBoundary>
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100%', overflow: 'hidden' }}>
      <TitleBar currentDir={currentDir} onOpenFolder={handleOpenFolder} appMenuGroups={appMenuGroups} />
      <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      <Sidebar
        isOpen={sidebarOpen}
        currentDir={currentDir}
        currentNote={currentNote}
        onOpenFile={handleSearchResultOpen}
        onNewNote={handleNewNote}
        onOpenFolder={handleOpenFolder}
        refreshKey={treeVersion}
        onRefresh={refreshFileTree}
        onRename={handleFileRenamed}
        onDelete={handleFileDeleted}
        tags={tags}
        onTagClick={handleTagClick}
        activeTag={activeTag}
        onRenameTag={(oldTag, newTag, paths) => { void handleRenameTag(oldTag, newTag, paths); }}
        onOpenSettings={() => setShowSettings(true)}
        onOpenAI={() => setShowAIPanel(true)}
        onOpenAsk={() => setShowAskPanel(true)}
        onCreateDaily={handleCreateDaily}
        width={sidebarWidth}
        onToggle={() => setSidebarOpen(prev => !prev)}
      />
      {sidebarOpen && (
        <Resizer
          side="left"
          size={sidebarWidth}
          min={110}
          max={sidebarMax}
          onResize={(w) => {
            // 拖过吸附阈值直接收起侧栏：「往左合并」此前没有鼠标路径——
            // 分隔条只能缩到 180 就到底，想收起只能按 ⌘B，拖到底也合不上
            if (w <= 150) {
              setSidebarOpen(false);
              return;
            }
            setSidebarWidth(w);
            localStorage.setItem('sidebarWidth', String(w));
          }}
        />
      )}

      <div style={{ flex: 1, flexDirection: 'column', overflow: 'hidden', display: 'flex' }}>
        <RecoveryBanner
          entries={walEntries}
          onRestore={entry => { void restoreWalEntry(entry); }}
          onRestoreAll={() => { void restoreAllWal(); }}
          onDiscard={discardWalEntry}
          onDiscardAll={discardAllWal}
        />
        <TabsBar
          tabs={openTabs}
          activeId={activeTabId}
          splitId={splitNote?.id || null}
          onSelect={(id) => {
            setActiveTabId(id);
            // 切换标签时把这篇的 mtime 对进状态栏（拿不到就留着上一份，别报个假时间）
            const tab = openTabs.find(t => t.id === id);
            if (tab?.filePath) void syncMtime(tab.filePath, { isCurrent: true });
            else setLastSaved(null);
          }}
          onClose={closeTab}
          onOpenInSplit={openInSplit}
          onToggleSplit={toggleSplit}
          isSplit={!!splitNote}
          onCloseOthers={closeOtherTabs}
          onCloseToRight={closeTabsToRight}
          onCloseAll={() => { void closeAllTabs(); }}
          onReorder={reorderTabs}
          onReopenClosed={() => { void handleReopenTab(); }}
          pinnedIds={pinnedTabs}
          onTogglePin={(id) => togglePinTab(id, !pinnedTabs.has(id))}
        />
        {openTabs.length === 0 ? (
          <Welcome
            onNewNote={handleNewNote}
            onOpenFolder={handleOpenFolderDialog}
            onCreateDaily={handleCreateDaily}
            onOpenGuide={openWelcomeGuide}
            onOpenAsk={() => setShowAskPanel(true)}
            onOpenFile={handleSearchResultOpen}
            currentDir={currentDir}
          />
        ) : (
          <div className={`editor-area ${splitNote ? 'split' : ''}`}>
            <div className="editor-pane editor-pane-main">
              {loadingOverlayVisible && (
                <div className="editor-loading">
                  <div className="loading-spinner" />
                </div>
              )}
              {currentNote && (
                <>
                  {/* 面包屑已挪进底部状态栏左段（StatusBar），头部不再单独占一行 */}
                  {renderFileContent(currentNote)}
                  {currentNote.fileType === 'markdown' && (
                    <StatusBar
                      theme={theme}
                      onCycleTheme={cycleTheme}
                      isDirty={currentNote.isDirty}
                      lastSaved={lastSaved}
                      saveState={mainSaveState}
                      stats={stats}
                      editorMode={editorMode}
                      focusMode={focusMode}
                      typewriterMode={typewriterMode}
                      documentWide={rightPanelWide}
                      onToggleEditorMode={() => setEditorMode((prev: EditorMode) => prev === 'wysiwyg' ? 'source' : 'wysiwyg')}
                      onToggleFocusMode={() => setFocusMode((prev: boolean) => !prev)}
                      onToggleTypewriterMode={() => setTypewriterMode((prev: boolean) => !prev)}
                      onToggleDocumentWide={toggleRightPanelWide}
                      filePath={currentNote.filePath}
                      noteTitle={currentNote.title}
                      headings={headings}
                      activeHeadingId={activeHeading}
                      onHeadingClick={handleJumpToHeading}
                    />
                  )}
                </>
              )}
            </div>
            {splitNote && (
              <div className="editor-pane editor-pane-split">
                {renderFileContent(splitNote, /* split */ true)}
                {splitNote.fileType === 'markdown' && (
                  <StatusBar
                    theme={theme}
                    onCycleTheme={cycleTheme}
                    isDirty={splitNote.isDirty}
                    lastSaved={lastSavedSplit}
                    saveState={splitSaveState}
                    stats={splitStats}
                    editorMode={editorMode}
                    focusMode={focusMode}
                    typewriterMode={typewriterMode}
                    documentWide={rightPanelWide}
                    onToggleEditorMode={() => setEditorMode((prev: EditorMode) => prev === 'wysiwyg' ? 'source' : 'wysiwyg')}
                    onToggleFocusMode={() => setFocusMode((prev: boolean) => !prev)}
                    onToggleTypewriterMode={() => setTypewriterMode((prev: boolean) => !prev)}
                    onToggleDocumentWide={toggleRightPanelWide}
                    filePath={splitNote.filePath}
                    noteTitle={splitNote.title}
                    headings={splitHeadings}
                    activeHeadingId={splitActiveHeading}
                    onHeadingClick={handleJumpToHeadingSplit}
                  />
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {showQuickSwitcher && (
        <QuickSwitcher
          files={taggedFiles}
          onSelect={(filePath) => {
            handleOpenFile(filePath);
            setShowQuickSwitcher(false);
          }}
          onClose={() => setShowQuickSwitcher(false)}
        />
      )}

      {showCommandPalette && (
        <CommandPalette
          commands={commands}
          onClose={() => setShowCommandPalette(false)}
        />
      )}

      {/* 右侧同一时刻只放一个面板，互斥规则就是上面 activeRightPanel 的优先级 */}
      {!rightPanelWide && activeRightPanel === 'outline' && (
        <>
          {!rightPanelWide && (
            <Resizer
              side="right"
              size={rightPanelWidth}
              min={200}
              max={rightPanelMax}
              onResize={(w) => {
                setRightPanelWidth(w);
                localStorage.setItem('rightPanelWidth', String(w));
              }}
            />
          )}
          <div
            className="outline-panel panel-animate"
            style={rightPanelWide ? { flex: 1, minWidth: 0 } : { width: rightPanelWidth, flexShrink: 0 }}
          >
            <PanelHeader
              icon={<ListTree size={14} />}
              title={tr('panel', 'outline')}
              wide={rightPanelWide}
              onToggleWide={toggleRightPanelWide}
              onClose={() => setOutlineOpen(false)}
            />
            <div className="outline-list">
              {headings.length === 0 ? (
                <div className="outline-item">{tr('panel', 'noHeadings')}</div>
              ) : (
                headings.map((heading) => (
                  <button
                    key={heading.id}
                    className={`outline-item${activeHeading === heading.id ? ' active' : ''}`}
                    style={{ paddingLeft: `${12 + (heading.level - 1) * 16}px` }}
                    onClick={() => handleJumpToHeading(heading.pos)}
                    title={heading.text}
                  >
                    {heading.text}
                  </button>
                ))
              )}
            </div>
          </div>
        </>
      )}

      {activeRightPanel === 'backlinks' && (
        <>
          {!rightPanelWide && (
            <Resizer
              side="right"
              size={rightPanelWidth}
              min={200}
              max={rightPanelMax}
              onResize={(w) => {
                setRightPanelWidth(w);
                localStorage.setItem('rightPanelWidth', String(w));
              }}
            />
          )}
          <div
            className="backlinks-panel panel-animate"
            style={rightPanelWide ? { flex: 1, minWidth: 0 } : { width: rightPanelWidth, flexShrink: 0 }}
          >
            <PanelHeader
              icon={<Link2 size={14} />}
              title={tr('panel', 'backlinks')}
              badge={<span className="count-badge">{backlinks.length}</span>}
              wide={rightPanelWide}
              onToggleWide={toggleRightPanelWide}
              onClose={() => setShowBacklinks(false)}
            />
            <div className="backlinks-list">
              {backlinks.length === 0 ? (
                <div className="sidebar-empty">
                  <p>还没有反向链接</p>
                  <p className="hint">其他笔记中用 [[双向链接]] 指向本篇时，会出现在这里</p>
                </div>
              ) : (
                backlinks.map(b => (
                  <button
                    key={b.noteId}
                    className="backlink-item"
                    onClick={() => {
                      handleOpenFile(b.noteId);
                      setShowBacklinks(false);
                    }}
                    title={b.noteId}
                  >
                    <div className="backlink-title">
                      <FileText size={13} />
                      <span>{b.title}</span>
                    </div>
                    {/* preview 是后端按命中行算出来的那一条，只留标题的话等于把结果丢掉：
                        三篇笔记都能反链到 Welcome 时，光看标题根本分不出哪条是自己刚写的。 */}
                    <div className="backlink-snippet">{b.preview}</div>
                  </button>
                ))
              )}
            </div>
            {unlinkedMentions.length > 0 && (
              <div className="unlinked-mentions">
                <div className="unlinked-head">
                  <span>未链接提及 {unlinkedMentions.length}</span>
                  <span className="unlinked-head-hint">提到了标题但还没链接</span>
                </div>
                {unlinkedMentions.map(m => (
                  <button
                    key={m.noteId}
                    className="backlink-item"
                    onClick={() => {
                      handleOpenFile(m.noteId);
                      setShowBacklinks(false);
                    }}
                    title={m.noteId}
                  >
                    <div className="backlink-title">
                      <FileText size={13} />
                      <span>{m.title}</span>
                    </div>
                    <div className="backlink-snippet">{m.preview}</div>
                  </button>
                ))}
              </div>
            )}
            {outgoingLinks.length > 0 && (
              <div className="outgoing-links">
                <div className="outgoing-head">
                  <span>出链 {outgoingLinks.length}</span>
                  <span className="outgoing-head-hint">本篇链接到的笔记</span>
                </div>
                {outgoingLinks.map(l => (
                  <button
                    key={l.target}
                    className={`outgoing-item${l.path ? '' : ' ghost'}`}
                    onClick={() => {
                      // 走双链导航：别名解析 + `#锚点` 跳标题与编辑器里点击同一条路径
                      if (l.path) handleWikiLinkNavigate(l.anchor ? `${l.target}#${l.anchor}` : l.target);
                      else showToast(tr('toast', 'noteNotFound').replace('{name}', l.target), 'error');
                    }}
                    title={l.path ? (l.anchor ? `${l.path}#${l.anchor}` : l.path) : `${l.target}（还没创建）`}
                  >
                    <FileText size={13} />
                    <span className="outgoing-item-title">{l.path ? l.title : l.target}</span>
                    {l.anchor && <span className="outgoing-badge">#{l.anchor}</span>}
                    {l.embed && <span className="outgoing-badge">嵌入</span>}
                    {!l.path && <span className="outgoing-badge">未创建</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {activeRightPanel === 'ai' && (
        <>
          {!rightPanelWide && (
            <Resizer
              side="right"
              size={rightPanelWidth}
              min={280}
              max={rightPanelMax}
              onResize={(w) => {
                setRightPanelWidth(w);
                localStorage.setItem('rightPanelWidth', String(w));
              }}
            />
          )}
          <div
            className="ai-panel panel-animate"
            style={rightPanelWide ? { flex: 1, minWidth: 0 } : { width: rightPanelWidth, flexShrink: 0 }}
          >
            <PanelHeader
              icon={<Sparkles size={14} />}
              title={tr('panel', 'ai')}
              wide={rightPanelWide}
              onToggleWide={toggleRightPanelWide}
              onClose={() => setShowAIPanel(false)}
            />
            <ErrorBoundary>
              <Suspense fallback={<div className="panel-loading">加载中...</div>}>
                <AIPanel
                  onAction={runAIAction}
                  onStreamChat={runAIStreamChat}
                  onInsert={handleInsertText}
                  onClose={() => setShowAIPanel(false)}
                  enabled={aiConfig.enabled}
                  onOpenSettings={() => { setShowAIPanel(false); setShowSettings(true); }}
                  width={rightPanelWide ? undefined : rightPanelWidth}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        </>
      )}

      {activeRightPanel === 'ask' && (
        <>
          {!rightPanelWide && (
            <Resizer
              side="right"
              size={rightPanelWidth}
              min={300}
              max={rightPanelMax}
              onResize={(w) => {
                setRightPanelWidth(w);
                localStorage.setItem('rightPanelWidth', String(w));
              }}
            />
          )}
          <div
            className="ask-panel-shell panel-animate"
            style={rightPanelWide ? { flex: 1, minWidth: 0 } : { width: rightPanelWidth, flexShrink: 0 }}
          >
            <PanelHeader
              icon={<ScanSearch size={14} />}
              title="问笔记"
              wide={rightPanelWide}
              onToggleWide={toggleRightPanelWide}
              onClose={() => setShowAskPanel(false)}
            />
            <ErrorBoundary>
              <Suspense fallback={<div className="panel-loading">加载中...</div>}>
                <AskPanel
                  aiConfig={aiConfig}
                  currentNote={currentNote?.filePath ? { filePath: currentNote.filePath, title: currentNote.title } : null}
                  enabled={aiConfig.enabled}
                  ragStatus={ragStatus}
                  onOpenSettings={() => { setShowAskPanel(false); setShowSettings(true); }}
                  onReveal={handleAskReveal}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        </>
      )}

      {activeRightPanel === 'graph' && (
        <>
          {!rightPanelWide && (
            <Resizer
              side="right"
              size={rightPanelWidth}
              min={260}
              max={rightPanelMax}
              onResize={(w) => {
                setRightPanelWidth(w);
                localStorage.setItem('rightPanelWidth', String(w));
              }}
            />
          )}
          <div
            className="knowledge-graph-panel panel-animate"
            style={rightPanelWide ? { flex: 1, minWidth: 0 } : { width: rightPanelWidth, flexShrink: 0 }}
          >
            <PanelHeader
              icon={<Network size={14} />}
              title={tr('panel', 'graph')}
              wide={rightPanelWide}
              onToggleWide={toggleRightPanelWide}
              onClose={() => setShowKnowledgeGraph(false)}
            />
            <ErrorBoundary>
              <Suspense fallback={<div className="panel-loading">加载中...</div>}>
                <KnowledgeGraph
                nodes={graphNodes}
                links={graphLinks}
                theme={theme}
                currentFilePath={currentNote.filePath}
                tags={tags}
                onCreateGhost={(title) => { void createNoteFromGhostRef.current(title); }}
                onNodeClick={(node) => {
                  // 幽灵节点留在面板里走「创建笔记」动作，不关面板
                  if (node.kind === 'ghost') return;
                  if (node.path) handleOpenFile(node.path);
                  setShowKnowledgeGraph(false);
                }}
              />
              </Suspense>
            </ErrorBoundary>
          </div>
        </>
      )}

      {/* 右缘工具栏：面板/元数据行的一按钮开关 */}
      <RightRail
        activePanel={activeRightPanel}
        onTogglePanel={toggleRightPanel}
        metaOpen={metaOpen}
        onToggleMeta={toggleMetaOpen}
      />

      <ErrorBoundary>
        <Suspense fallback={null}>
          <SettingsDialog
          open={showSettings}
          aiConfig={aiConfig}
          templates={templates}
          config={config}
          currentDir={currentDir}
          onSaveAI={async (cfg) => {
            setAIConfig(cfg);
            // 密钥只进 OS 密钥库；localStorage 只留剥掉 apiKey 的非敏感配置。
            // 落库失败时 localStorage 保持原样，用户的密钥不会因这次保存丢失。
            const ok = await saveAiConfigToStores(cfg);
            if (!ok) {
              showToast(tr('toast', 'aiKeySaveFailed'), 'error');
              return;
            }
            showToast(tr('toast', cfg.enabled ? 'aiEnabled' : 'aiDisabled'));
          }}
          onSaveTemplates={(tpls) => {
            setTemplates(tpls);
            localStorage.setItem('templates', JSON.stringify(tpls));
          }}
          onSaveConfig={(cfg) => {
            setConfig(cfg);
            localStorage.setItem('appConfig', JSON.stringify(cfg));
          }}
          onClose={() => setShowSettings(false)}
        />
        </Suspense>
      </ErrorBoundary>

      <QuickInsert
        open={showQuickInsert}
        templates={templates}
        currentDir={currentDir}
        onInsert={insertMarkdown}
        onCreateDaily={async (filePath, content) => {
          if (!filePath) {
            showToast(tr('toast', 'needFolder'));
            return;
          }
          await createAndOpenNote(filePath, content, tr('toast', 'dailyCreated'));
          refreshFileList(currentDir);
          refreshKnowledgeIndex(currentDir);
        }}
        onClose={() => setShowQuickInsert(false)}
      />

      <MeetingMinutesDialog
        open={showMeetingMinutes}
        aiConfig={aiConfig}
        currentDir={currentDir}
        onSaveNote={createAndOpenNote}
        onSaved={() => {
          if (currentDir) {
            refreshFileList(currentDir);
            refreshKnowledgeIndex(currentDir);
          }
        }}
        onClose={() => setShowMeetingMinutes(false)}
      />

      {showVersionHistory && currentNote?.filePath && (
        <ErrorBoundary>
          <Suspense fallback={<div className="panel-loading">加载中...</div>}>
            <VersionHistory
            notePath={currentNote.filePath}
            onRestore={(content) => {
              updateActiveTab({ content, isDirty: true });
              setShowVersionHistory(false);
            }}
            onClose={() => setShowVersionHistory(false)}
          />
          </Suspense>
        </ErrorBoundary>
      )}

      <ToastHost />
      <DialogHost />
      </div>
    </div>
    </ErrorBoundary>
  );
};

export default App;
