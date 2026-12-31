import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Folder, FileText, Search, Plus, ChevronRight, ChevronDown,
  Clock, Files, Hash, Settings, Sparkles, Calendar, X, ScanSearch,
  PanelLeftOpen, PanelLeftClose, MoreVertical, ChevronsDownUp, ChevronsUpDown, Star
} from 'lucide-react';
import type { FileItem, Note, RecentFile, Tag } from '../types';
import { useFileOperations } from '../hooks/useFileOperations';
import { electronAPI, errText, mustSucceed as must } from '../lib/electronAPI';
import { searchNotes } from '../lib/searchIndex';
import { confirmDialog, notify, promptDialog } from '../lib/dialogs';
import { displayName, isMarkdownPath } from '../lib/fileTypes';
import { clearRecentFiles, formatRecentTime, listRecentFiles, mutateRecentFiles, subscribeRecentFiles } from '../lib/recentFiles';
import { clearFavorites, isFavoritePath, listFavorites, mutateFavorites, removeFavorite, subscribeFavorites, toggleFavorite, type FavoriteFile } from '../lib/favorites';
import { FolderContextMenu, MoveTarget } from './FolderContextMenu';
import { TagsPanel } from './TagsPanel';
import { modKeys, MOD } from '../lib/modifier';
import { useI18n } from '../lib/i18n';
import { treeIndent } from '../lib/treeIndent';

// 渐变色主题常量

/** 递归树里挑出所有能当放置目标的目录，depth 用来在子菜单里缩进 */
function collectDirs(nodes: FileItem[], depth: number, out: MoveTarget[] = []): MoveTarget[] {
  for (const n of nodes) {
    if (!n.isDirectory || n.name.startsWith('.')) continue;
    out.push({ path: n.path, name: n.name, depth, relPath: n.path });
    collectDirs(n.children ?? [], depth + 1, out);
  }
  return out;
}

const SEARCH_HISTORY_KEY = 'searchHistory';
const SEARCH_HISTORY_MAX = 8;

/** 历史来自 localStorage，任何脏数据（非数组、非字符串项）都在这里挡掉 */
function readSearchHistory(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SEARCH_HISTORY_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, SEARCH_HISTORY_MAX);
  } catch {
    return [];
  }
}

/**
 * 清理搜索 snippet 的 HTML：Rust 侧已转义 content，但保险起见再次白名单过滤
 * 仅保留 <mark> 标签（用于高亮），移除其它可能的 HTML/脚本。
 */
function sanitizeSnippet(html: string): string {
  // 1. 转义除 <mark> / </mark> 之外的所有标签
  return html.replace(/<(?!\/?mark\b)[^>]*>/g, '');
}

interface SidebarProps {
  isOpen: boolean;
  /** 唯一的目录来源：App 打开/切换文件夹后由这里下发，Sidebar 不再自己存一份 */
  currentDir: string;
  currentNote: Note | null;
  /** 打开文件的唯一入口：App 按扩展名分发到编辑器/查看器，侧栏不再自己拼 Note */
  onOpenFile: (path: string, jump?: { line?: number; query?: string }) => void;
  onNewNote: () => void;
  onOpenFolder: (dirPath: string) => void;
  onRefresh?: () => void;
  refreshKey?: number;
  onRename?: (oldPath: string, newPath: string, newName: string, isDirectory: boolean) => void;
  /** 文件/文件夹进了废纸篓：App 要关掉指向它的标签，否则自动保存会把删掉的文件写回来 */
  onDelete?: (path: string, isDirectory: boolean) => void;
  tags?: Tag[];
  onTagClick?: (tag: string) => void;
  activeTag?: string | null;
  /** 重命名/合并标签（TagsPanel 行内铅笔按钮触发）：App 负责批量改写文件 */
  onRenameTag?: (oldTag: string, newTag: string, paths: string[]) => void;
  onOpenSettings?: () => void;
  onOpenAI?: () => void;
  /** 打开「问笔记」面板（RAG 检索问答） */
  onOpenAsk?: () => void;
  onCreateDaily?: () => void;
  width?: number;
  /** 折叠态(44px 小柱)里唯一的出路：点它恢复展开。没有它用户 Cmd+B 后就永远回不来了 */
  onToggle?: () => void;
}

type TabType = 'files' | 'favorites' | 'recent' | 'search' | 'tags';

/** 单个目录一次最多铺开的子行数；超出部分由「显示全部」按需放开。 */
const FILE_TREE_ROW_BUDGET = 400;

export const Sidebar = ({
  isOpen, currentDir, currentNote, onOpenFile, onNewNote, onOpenFolder, onRefresh, refreshKey, onRename, onDelete,
  tags = [], onTagClick, activeTag, onRenameTag, onOpenSettings, onOpenAI, onOpenAsk, onCreateDaily, width, onToggle,
}: SidebarProps) => {
  const { t: tr } = useI18n();
  const { listFiles, listFilesRecursive, showOpenDialog } = useFileOperations();
  const [activeTab, setActiveTab] = useState<TabType>('files');
  const [fileTree, setFileTree] = useState<FileItem[]>([]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  // 每个目录的渲染预算（见 renderBudgeted）：展开一个 3000 篇的目录不该一次性
  // 铺 3000 行 DOM。默认只铺 FILE_TREE_ROW_BUDGET 行，用户点「显示全部」才放开
  // —— 与标签树 MAX_VISIBLE_TAGS 同一套思路。
  const [treeBudgets, setTreeBudgets] = useState<Record<string, number>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [recentFiles, setRecentFiles] = useState<RecentFile[]>(listRecentFiles);
  const [favorites, setFavorites] = useState<FavoriteFile[]>(listFavorites);
  const [searchResults, setSearchResults] = useState<Array<{ filePath: string; fileName: string; snippet: string; line: number }>>([]);
  const [loading, setLoading] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; type: 'file' | 'folder' | 'empty'; item?: FileItem } | null>(null);

  // loadFileTree 要按"当前展开了哪些目录"补子节点，回调里读到最新展开集得靠 ref
  const expandedRef = useRef<Set<string>>(expandedFolders);
  expandedRef.current = expandedFolders;
  const treeSeqRef = useRef(0);
  // 拖拽移动的源：dataTransfer 在 dragover 阶段读不出数据（浏览器隐私限制），只能自己记
  const dragItemRef = useRef<{ path: string; isDir: boolean } | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  // 右键「移到文件夹」子菜单的候选：null 表示还没加载完
  const [moveTargets, setMoveTargets] = useState<MoveTarget[] | null>(null);
  // 递归列目录按工作区缓存；改名/移动/新建都会 bump refreshKey，缓存随之作废
  const dirsCacheRef = useRef<{ key: string; dirs: MoveTarget[] } | null>(null);
  const moveSeqRef = useRef(0);

  // 真源在 lib/recentFiles（App 记、这里读）：谁写都会广播，侧栏只要跟着刷新，
  // 不再自己读写 localStorage、自己拼显示名
  useEffect(() => subscribeRecentFiles(() => setRecentFiles(listRecentFiles())), []);
  // 收藏同理：改这里读的那份，谁 toggle 都会广播到这一行 state
  useEffect(() => subscribeFavorites(() => setFavorites(listFavorites())), []);

  // ── 子树预览浮层（2026-11-01）──────────────────────────────
  // 侧栏窄、层级一深缩进就吃掉行宽，深处的名字被挤成一条缝。
  // 点目录行尾部的「⟩」从行旁弹出该目录的子树浮层：紧凑列表、
  // 可继续逐层下钻、点文件直接打开 —— 树不必在窄栏里一路缩进。
  const [peek, setPeek] = useState<{ path: string; name: string; x: number; y: number } | null>(null);

  /** 点「⟩」：以按钮在视口中的位置锚定浮层 */
  const handlePeek = (e: React.MouseEvent, file: FileItem) => {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // 同一个按钮再点一次 = 收起
    setPeek(prev => prev && prev.path === file.path
      ? null
      : { path: file.path, name: file.name, x: rect.right + 6, y: rect.top });
  };

  // 浮层开着时点外面 / 按 Esc 收起
  useEffect(() => {
    if (!peek) return;
    const close = (ev: MouseEvent) => {
      const t = ev.target as HTMLElement;
      if (t.closest('.sidebar-peek-menu') || t.closest('.sidebar-peek-trigger')) return;
      setPeek(null);
    };
    const esc = (ev: KeyboardEvent) => { if (ev.key === 'Escape') setPeek(null); };
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', esc);
    };
  }, [peek]);

  // 相对时间的参照点：不跟着走的话"刚刚"能一直挂一小时。
  // 只在「最近打开」这一页开着时掐表，别的页不养定时器。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (activeTab !== 'recent') return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [activeTab]);

  // 一条条 X 掉太慢：列表攒到 20 篇后想清掉得点 20 次。确认框里把"不删文件"写明白，
  // 因为这批人正是怕误删笔记才不敢点清空。
  const handleClearRecent = useCallback(async () => {
    const count = listRecentFiles().length;
    if (!count) return;
    const ok = await confirmDialog({
      title: '清空「最近打开」',
      message: `${count} 条记录会从列表里划走，磁盘上的笔记一篇不碰。`,
      confirmText: '清空',
      danger: true,
    });
    if (!ok) return;
    clearRecentFiles();
    notify(tr('toast', 'clearedRecent'), 'success');
  }, []);
  
  // 快速搜索：Cmd/Ctrl+K 切到搜索页并聚焦输入框
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [focusSearch, setFocusSearch] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setActiveTab('search');
        setFocusSearch(true);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  // 输入框可能在切到搜索页后才挂载，所以放在渲染提交后聚焦（不依赖 rAF）
  useEffect(() => {
    if (!focusSearch) return;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
    setFocusSearch(false);
  }, [focusSearch, activeTab]);

  // 换目录、外部刷新（refreshKey）都要重新拉树
  useEffect(() => {
    if (currentDir) {
      loadFileTree(currentDir);
    } else {
      setFileTree([]);
    }
  }, [currentDir, refreshKey]);

  const loadFileTree = async (dir: string, extraExpand: string[] = []) => {
    setLoading(true);
    const seq = ++treeSeqRef.current;
    const expanded = new Set([...expandedRef.current, ...extraExpand]);
    const visible = (files: FileItem[]) => files.filter((f: FileItem) => !f.name.startsWith('.'));
    // list-files 只给一层。展开态还留在 expandedFolders 里，但刷新出来的目录节点没有
    // children，渲染条件 (expanded && children) 直接不成立 —— 于是每次新建/改名/删除
    // 之后整棵树"啪"地收起来，用户刚定位到的位置没了。这里把展开过的目录补齐。
    const hydrate = async (nodes: FileItem[]): Promise<FileItem[]> =>
      Promise.all(nodes.map(async (n) => {
        if (!n.isDirectory || !expanded.has(n.path)) return n;
        const r = await listFiles(n.path);
        const kids = r.success && r.files ? visible(r.files) : [];
        return { ...n, children: await hydrate(kids) } as FileItem;
      }));
    const result = await listFiles(dir);
    if (seq !== treeSeqRef.current) return;
    if (result.success && result.files) {
      const tree = await hydrate(visible(result.files));
      if (seq !== treeSeqRef.current) return;
      setFileTree(tree);
    }
    setLoading(false);
  };

  const handleFolderSelect = async () => {
    const result = await showOpenDialog();
    if (!result.canceled && result.filePath) {
      // 只上报给 App，目录状态由 App 统一持有（否则侧栏和主窗口会各说各话）
      onOpenFolder(result.filePath);
    }
  };

  // openidea 同款：文件树头部「全部折叠 / 全部展开」。
  // 展开走后端递归列目录一次拿全（list-files-recursive），不再逐层点击；
  // 目录太多时受后端排除清单保护（.git/node_modules 不进树）。
  const collapseAllFolders = () => {
    setExpandedFolders(new Set());
    setTreeBudgets({});
  };

  const expandAllFolders = async () => {
    if (!currentDir) return;
    setLoading(true);
    const seq = ++treeSeqRef.current;
    try {
      const result = await listFilesRecursive(currentDir);
      if (seq !== treeSeqRef.current) return;
      if (result.success && result.files) {
        const allDirs = new Set<string>();
        const prune = (nodes: any[]): any[] =>
          nodes
            .filter(n => !String(n.name || '').startsWith('.'))
            .map(n => {
              if (n.isDirectory) {
                allDirs.add(n.path);
                return { ...n, children: n.children ? prune(n.children) : undefined };
              }
              return n;
            });
        const tree = prune(result.files);
        setExpandedFolders(allDirs);
        setTreeBudgets({});
        setFileTree(tree);
      }
    } finally {
      if (seq === treeSeqRef.current) setLoading(false);
    }
  };

  const handleFileClick = async (file: FileItem) => {
    if (file.isDirectory) {
      const isExpanded = expandedFolders.has(file.path);
      setExpandedFolders(prev => {
        const next = new Set(prev);
        if (isExpanded) next.delete(file.path);
        else next.add(file.path);
        return next;
      });
      if (!isExpanded && !file.children) {
        const result = await listFiles(file.path);
        if (result.success && result.files) {
          const kids = result.files.filter((f: FileItem) => !f.name.startsWith('.'));
          // 不可变更新：直接改 state 里的节点再 setFileTree([...prev]) 是靠浅拷贝
          // 顶出来的渲染，谁持有旧树谁的数据就被悄悄改了
          const withChildren = (nodes: FileItem[]): FileItem[] =>
            nodes.map(n => {
              if (n.path === file.path) return { ...n, children: kids } as FileItem;
              return (n as any).children ? ({ ...n, children: withChildren((n as any).children) } as FileItem) : n;
            });
          setFileTree(prev => withChildren(prev));
        }
      }
    } else if (file.isFile) {
      // 任意文件类型都走 App 的统一打开逻辑(按 fileTypes 路由分发)；
      // 「最近打开」由 App 在笔记成为当前标签时记，这里不再自己记
      onOpenFile(file.path);
    }
  };

  const handleContextMenu = (e: React.MouseEvent, file?: FileItem) => {
    e.preventDefault();
    e.stopPropagation();
    const type: 'file' | 'folder' | 'empty' = file?.isDirectory ? 'folder' : file?.isFile ? 'file' : 'empty';
    // 每次右键都是一次新的提问：作废上一次子菜单的候选和仍在飞的列目录结果
    moveSeqRef.current++;
    setMoveTargets(null);
    // 用视口坐标而不是容器坐标：菜单是 position: fixed，按容器算会整体偏掉工具栏那段高度。
    // 键盘（Mac 上 Fn+Control+Space / Shift+F10）触发的事件 clientX/Y 都是 0，
    // 那样菜单会飞到窗口左上角，改成钉在当前行的左下角。
    const keyboard = !e.clientX && !e.clientY;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = keyboard ? rect.left : e.clientX;
    const y = keyboard ? rect.bottom : e.clientY;
    setContextMenu({ x, y, type, item: file || undefined });
  };

  // 路径工具函数（替代 Node.js path 模块）
  const pathDirname = (p: string) => p.substring(0, p.lastIndexOf('/')) || p;
  const pathJoin = (...parts: string[]) => parts.join('/').replace(/\/+/g, '/');
  const pathBasename = (p: string) => p.split('/').pop() || p;
  const pathExtname = (p: string) => { const lastDot = p.lastIndexOf('.'); const lastSlash = p.lastIndexOf('/'); return lastDot > lastSlash ? p.substring(lastDot) : ''; };

  const handleNewFile = async () => {
    const ctx = contextMenu;
    if (!ctx) return;
    const item = ctx.item;
    let parentDir = currentDir;
    if (item?.path) {
      parentDir = item.isDirectory ? item.path : pathDirname(item.path);
    }
    if (!parentDir) return;
    let fileName = '未命名.md';
    let counter = 1;
    while (await electronAPI.invoke('file-exists', pathJoin(parentDir, fileName))) {
      fileName = `未命名 ${counter++}.md`;
    }
    const filePath = pathJoin(parentDir, fileName);
    must(await electronAPI.invoke('write-text-file', filePath, '# 未命名\n\n开始写点什么…\n'));
    // 在某个文件夹里新建，就得让那个文件夹保持展开，否则刷新后新建项藏在收起的目录里，
    // 界面上等于"点了没反应"
    setExpandedFolders(prev => prev.has(parentDir!) ? prev : new Set(prev).add(parentDir!));
    loadFileTree(currentDir, [parentDir]);
    onRefresh?.();
    setContextMenu(null);
  };

  const handleNewFolder = async () => {
    const ctx = contextMenu;
    if (!ctx) return;
    const item = ctx.item;
    let parentDir = currentDir;
    if (item?.path) {
      parentDir = item.isDirectory ? item.path : pathDirname(item.path);
    }
    if (!parentDir) return;
    let folderName = '新建文件夹';
    let counter = 1;
    while (await electronAPI.invoke('file-exists', pathJoin(parentDir, folderName))) {
      folderName = `新建文件夹 ${counter++}`;
    }
    const folderPath = pathJoin(parentDir, folderName);
    must(await electronAPI.invoke('ensure-dir', folderPath));
    setExpandedFolders(prev => prev.has(parentDir!) ? prev : new Set(prev).add(parentDir!));
    loadFileTree(currentDir, [parentDir]);
    onRefresh?.();
    setContextMenu(null);
  };

  /**
   * 树里展示的是去掉扩展名的名字，用户照着输入 "Guide" 时要把原扩展名补回来，
   * 否则落盘成无扩展名文件、被笔记列表过滤掉，看起来就像数据丢了。
   * 校验和落盘都走这里，保证「查重的名字」和「真正写出去的名字」是同一个。
   */
  const normalizeName = (item: FileItem, raw: string) => {
    const ext = pathExtname(item.path);
    const name = raw.trim();
    return ext && !pathExtname(name) ? name + ext : name;
  };

  /** 返回错误文案则留在弹窗里继续改；重名要查一次磁盘，所以是异步 */
  const validateName = async (item: FileItem, raw: string): Promise<string | null> => {
    const name = raw.trim();
    if (!name) return '名称不能为空';
    if (/[/\\]/.test(name) || /^\.+$/.test(name)) return '名称不能包含 / 或 \\，也不能只有点';
    const target = pathJoin(pathDirname(item.path), normalizeName(item, name));
    // 只改大小写时不算重名：macOS 默认 APFS 大小写不敏感，原名会把自己查成"已存在"
    if (target.toLowerCase() === item.path.toLowerCase()) return null;
    if (await electronAPI.invoke('file-exists', target)) return '该名称已存在';
    return null;
  };

  const handleRename = async () => {
    const item = contextMenu?.item;
    if (!item) return;
    // 先把右键菜单收掉，弹窗叠在菜单上会两层浮层抢焦点
    setContextMenu(null);

    const input = await promptDialog({
      title: item.isDirectory ? '重命名文件夹' : '重命名',
      message: item.path,
      // 输入框预填的是树里/标签里看到的那个名字（笔记不带 .md）：
      // 预填 "Getting Started.md" 会让人以为 .md 是名字的一部分，删掉它反而像在改扩展名。
      defaultValue: displayName(item.name),
      confirmText: '重命名',
      validate: raw => validateName(item, raw),
    });
    if (input === null) return;
    const newName = normalizeName(item, input);
    if (!newName || newName === item.name) return;

    const parentDir = pathDirname(item.path);
    const newPath = pathJoin(parentDir, newName);

    try {
      must(await electronAPI.invoke('rename-file', item.path, newPath));
      remapPaths(item.path, newPath, !!item.isDirectory);
      onRename?.(item.path, newPath, newName, !!item.isDirectory);
      onRefresh?.();
      notify(tr('toast', 'renamedTo').replace('{name}', displayName(newName)), 'success');
    } catch (err) {
      console.error('重命名失败:', err);
      notify(tr('toast', 'renameFailed').replace('{err}', String(err)), 'error');
    }
  };

  /** 路径变了要一起搬的地方：最近列表、收藏、目录展开态（重命名与拖拽移动共用一套） */
  const remapPaths = (oldPath: string, newPath: string, isDirectory: boolean) => {
    const oldPrefix = oldPath + '/';
    const newPrefix = newPath + '/';
    const remap = (p: string) => {
      if (p === oldPath) return newPath;
      if (isDirectory && p.startsWith(oldPrefix)) return newPrefix + p.slice(oldPrefix.length);
      return p;
    };
    mutateRecentFiles(e => {
      const next = remap(e.path);
      return next === e.path ? e : { ...e, path: next };
    });
    mutateFavorites(e => {
      const next = remap(e.path);
      return next === e.path ? e : { ...e, path: next };
    });
    if (!isDirectory) return;
    // 展开态记的是路径：目录改了名不跟着搬，刷新时补齐子节点就会认不出来，整棵子树收起
    setExpandedFolders(prev => {
      const next = new Set<string>();
      prev.forEach(p => next.add(p === oldPath ? newPath : p.startsWith(oldPrefix) ? newPrefix + p.slice(oldPrefix.length) : p));
      return next;
    });
  };

  // 允许把笔记/文件夹拖进另一个文件夹（T3-05）。已经在目标里、或要放进自己/自己的
  // 子目录，都不算合法目标 —— 后者 fs.rename 会直接报错，不如提前拦住给句人话。
  const canDropInto = (srcPath: string, targetDir: string) =>
    !!srcPath && !!targetDir && pathDirname(srcPath) !== targetDir
    && targetDir !== srcPath && !targetDir.startsWith(srcPath + '/');

  const handleDragStart = (e: React.DragEvent, item: FileItem) => {
    // 展开的目录里，子行外面还套着目录自己的可拖拽 div；dragstart 会冒泡上去，
    // 不截住的话"把笔记从文件夹里拖出来"会变成拖那个文件夹（实测过）。
    e.stopPropagation();
    dragItemRef.current = { path: item.path, isDir: !!item.isDirectory };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.path);
    (e.currentTarget as HTMLElement).style.opacity = '0.45';
  };

  const handleDragEnd = (e: React.DragEvent) => {
    dragItemRef.current = null;
    setDropTargetDir(null);
    (e.currentTarget as HTMLElement).style.opacity = '';
  };

  const handleDirDragOver = (e: React.DragEvent, dirPath: string) => {
    // 目录行自己决定收不收；不冒泡到列表容器，否则"拖进一个不能放的目录"会被
    // 容器接过去当成"放回根目录"。
    e.stopPropagation();
    const src = dragItemRef.current;
    if (!src || !canDropInto(src.path, dirPath)) return;
    // 不 preventDefault 就是"这里不能放"，浏览器不会触发 drop
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetDir !== dirPath) setDropTargetDir(dirPath);
  };

  const handleDirDrop = async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    // 冒泡到文件列表容器会被当成"移回根目录"，必须截住
    e.stopPropagation();
    const src = dragItemRef.current;
    dragItemRef.current = null;
    setDropTargetDir(null);
    if (!src || !canDropInto(src.path, targetDir)) return;
    // 拖到同级文件的行上 = 目标目录就是自己的父目录，原地搬家是无意义的报错
    if (pathDirname(src.path) === targetDir) return;
    await moveInto(src.path, targetDir, src.isDir);
  };

  /** 拖到「文件」行上 = 移到该文件所在的文件夹（与拖到那个文件夹等效） */
  const handleFileDragOver = (e: React.DragEvent, file: FileItem) => {
    handleDirDragOver(e, pathDirname(file.path));
  };

  const handleFileDrop = (e: React.DragEvent, file: FileItem) => {
    handleDirDrop(e, pathDirname(file.path));
  };

  /** 行内 ⋮ 按钮：与右键菜单同一份动作。click 有真实坐标，直接复用定位逻辑 */
  const handleKebabMenu = (e: React.MouseEvent, file: FileItem) => {
    e.preventDefault();
    e.stopPropagation();
    handleContextMenu(e, file);
  };

  const moveInto = async (srcPath: string, targetDir: string, isDir: boolean) => {
    const name = pathBasename(srcPath);
    const newPath = pathJoin(targetDir, name);
    try {
      if (await electronAPI.invoke('file-exists', newPath)) {
        notify(tr('toast', 'targetHasFile').replace('{name}', name), 'error');
        return;
      }
      must(await electronAPI.invoke('rename-file', srcPath, newPath));
      remapPaths(srcPath, newPath, isDir);
      // 目标目录展开着才看得见移过去的东西，否则像"文件凭空消失了"
      setExpandedFolders(prev => prev.has(targetDir) ? prev : new Set(prev).add(targetDir));
      loadFileTree(currentDir, [targetDir]);
      onRename?.(srcPath, newPath, name, isDir);
      onRefresh?.();
      notify(tr('toast', 'movedTo').replace('{name}', targetDir === currentDir ? tr('toast', 'rootFolder') : pathBasename(targetDir)), 'success');
    } catch (err) {
      console.error('移动失败:', err);
      notify(tr('toast', 'moveFailed').replace('{err}', String(err)), 'error');
    }
  };

  /** 子菜单展开时才递归列目录：拖拽之外给键盘/触控板一条同样的移动路径 */
  const prepareMoveTargets = async () => {
    const item = contextMenu?.item;
    if (!item || !currentDir) return;
    setMoveTargets(null);
    const seq = ++moveSeqRef.current;
    const key = `${currentDir}#${refreshKey ?? 0}`;
    let dirs = dirsCacheRef.current?.key === key ? dirsCacheRef.current.dirs : null;
    if (!dirs) {
      const result = await listFilesRecursive(currentDir);
      if (!result.success || !result.files) {
        notify(tr('toast', 'listFolderFailed') + (result.error ? '：' + result.error : ''), 'error');
        dirs = [];
      } else {
        // 根目录也是合法目标（把东西拖回工作区根），列目录只给子节点，所以自己补上
        dirs = [{ path: currentDir, name: '根目录', depth: 0, relPath: '根目录' }, ...collectDirs(result.files as FileItem[], 1)];
      }
      dirsCacheRef.current = { key, dirs };
    }
    if (seq !== moveSeqRef.current) return;
    const prefix = currentDir + '/';
    setMoveTargets(
      dirs
        .filter(d => canDropInto(item.path, d.path))
        .map(d => ({ ...d, relPath: d.path === currentDir ? '根目录' : d.path.slice(prefix.length) })),
    );
  };

  const handleMoveTo = async (dirPath: string) => {
    const item = contextMenu?.item;
    if (!item) return;
    setContextMenu(null);
    await moveInto(item.path, dirPath, !!item.isDirectory);
  };

  const handleDelete = async (e?: React.MouseEvent) => {
    const item = contextMenu?.item;
    if (!item) return;
    e?.stopPropagation();
    setContextMenu(null);

    const isDir = item.isDirectory;
    // 树里任何类型都能右键删除：给 .txt 说"笔记"、还把 .md 摊给用户看，
    // 和树里/标签里看到的名字对不上（显示名规则统一在 fileTypes.displayName）
    const what = isDir ? '文件夹' : (isMarkdownPath(item.path) ? '笔记' : '文件');
    const ok = await confirmDialog({
      title: `删除${what}`,
      message: `确定将${what} "${displayName(item.name)}" 移到废纸篓吗？`,
      confirmText: '移到废纸篓',
      danger: true,
    });
    if (!ok) return;

    try {
      must(await electronAPI.invoke('move-to-trash', item.path));
      const gone = item.path;
      const dir = !!item.isDirectory;
      // 重命名/删除后，「最近打开」与「收藏」里指向旧路径的条目必须跟着改或清掉：
      // 否则点下去 readFile 失败、界面上没有任何反馈，看起来像应用坏了。
      mutateRecentFiles(e => (e.path === gone || (dir && e.path.startsWith(gone + '/')) ? null : e));
      mutateFavorites(e => (e.path === gone || (dir && e.path.startsWith(gone + '/')) ? null : e));
      // 交给 App 关掉对应标签：标签还活着的话，2 秒防抖自动保存会把刚进废纸篓的文件写回来
      onDelete?.(gone, dir);
      onRefresh?.();
      notify(tr('toast', isDir ? 'trashedFolder' : 'trashedNote'), 'success');
    } catch (err) {
      console.error('删除失败:', err);
      notify(tr('toast', 'deleteFailed').replace('{err}', String(err)), 'error');
    }
  };

  // 收藏/取消收藏（右键菜单或 ⋮ 菜单触发）；不改磁盘，只改本地列表
  const handleToggleFavorite = (item: FileItem) => {
    const nowFav = toggleFavorite(item.path);
    notify(nowFav ? `已收藏 ${displayName(item.path)}` : `已取消收藏 ${displayName(item.path)}`, 'success');
    setContextMenu(null);
  };

  /** 在系统文件管理器中定位文件（后端 show_in_folder；浏览器演示区明确告知不可用） */
  const handleRevealInFolder = async (item: FileItem) => {
    setContextMenu(null);
    try {
      must(await electronAPI.invoke('open-file-in-finder', item.path));
    } catch (err) {
      notify(tr('toast', 'revealFailed').replace('{err}', errText(err)), 'error');
    }
  };

  const handleCopyPath = (item: FileItem) => {
    setContextMenu(null);
    navigator.clipboard.writeText(item.path).then(
      () => notify(`已复制路径：${item.path}`, 'success'),
      (e) => {
        console.warn('[note] 复制路径失败:', e);
        notify('复制失败，请手动复制', 'error');
      },
    );
  };

  /** 复制 `[[笔记名]]` 双链文本（只对 markdown 笔记有意义：其它文件不是双链目标） */
  const handleCopyWikiLink = (item: FileItem) => {
    setContextMenu(null);
    const link = `[[${displayName(item.path)}]]`;
    navigator.clipboard.writeText(link).then(
      () => notify(`已复制双链：${link}`, 'success'),
      (e) => {
        console.warn('[note] 复制双链失败:', e);
        notify('复制失败，请手动复制', 'error');
      },
    );
  };

  /** 同目录生成副本：`xxx 副本.md`，重名则 `xxx 副本 2.md`…；写入后刷新文件树 */
  const handleDuplicate = async (item: FileItem) => {
    setContextMenu(null);
    try {
      const src = must(await electronAPI.invoke('read-file', item.path));
      const content = typeof src.content === 'string' ? src.content : '';
      const dir = pathDirname(item.path);
      const ext = pathExtname(item.path);
      const base = pathBasename(item.path).slice(0, pathBasename(item.path).length - ext.length);
      let name = `${base} 副本${ext}`;
      let n = 1;
      while (await electronAPI.invoke('file-exists', pathJoin(dir, name))) {
        name = `${base} 副本 ${++n}${ext}`;
      }
      const target = pathJoin(dir, name);
      must(await electronAPI.invoke('write-text-file', target, content));
      loadFileTree(currentDir);
      onRefresh?.();
      notify(`已生成副本「${displayName(name)}」`, 'success');
    } catch (err) {
      notify(`生成副本失败: ${errText(err)}`, 'error');
    }
  };

  const handleRecentClick = (file: RecentFile) => {
    // 也走 App 的分发：最近列表里可能有 .txt / .png，自己 readFile 拼 Note 会丢掉 fileType，
    // 于是图片、代码被当成 markdown 塞进编辑器（树里点同一个文件却是对的，两边不一致）
    onOpenFile(file.path);
  };

  // 搜索 debounce + 取消令牌（避免前次响应覆盖后次结果）
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 只认最后一次发出的搜索结果，避免慢的旧响应盖掉新结果 */
  const searchSeqRef = useRef(0);

  // 最近搜索：只在搜到结果时记录，避免历史里全是打错词或无意义的前缀
  const [searchHistory, setSearchHistory] = useState<string[]>(readSearchHistory);

  const pushSearchHistory = useCallback((q: string) => {
    const query = q.trim();
    if (!query) return;
    setSearchHistory(prev => {
      const next = [query, ...prev.filter(x => x !== query)].slice(0, SEARCH_HISTORY_MAX);
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // 存储写满时只丢历史，不影响搜索
      }
      return next;
    });
  }, []);

  const clearSearchHistory = useCallback(() => {
    setSearchHistory([]);
    localStorage.removeItem(SEARCH_HISTORY_KEY);
  }, []);

  const handleGlobalSearch = async (query: string) => {
    setSearchQuery(query);
    if (!query.trim() || !currentDir) {
      setSearchResults([]);
      return;
    }
    // 取消前次未完成的搜索
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);

    searchDebounceRef.current = setTimeout(async () => {
      const seq = ++searchSeqRef.current;
      try {
        // 优先走 FTS5 索引搜索；索引为空或不可用时降级为全盘扫描
        const indexed = await searchNotes(query, 100);

        if (indexed && indexed.length > 0) {
          if (seq !== searchSeqRef.current) return;
          setSearchResults(indexed.map(m => ({
            filePath: m.file_path,
            fileName: displayName(m.file_path) || m.file_path,
            // snippet 内已含 <mark> 高亮；前端直接渲染（注意 XSS 用 dangerouslySetInnerHTML）
            snippet: m.snippet,
            line: m.line,
          })));
          pushSearchHistory(query);
          return;
        }

        // 降级路径
        const result = await electronAPI.invoke('search-in-files', currentDir, query);
        if (seq !== searchSeqRef.current) return;
        if (result.success && result.matches) {
          setSearchResults(result.matches.map((m: any) => ({
            filePath: m.filePath,
            fileName: displayName(m.filePath) || m.filePath,
            snippet: m.preview || '',
            line: m.line || 0,
          })));
          if (result.matches.length > 0) pushSearchHistory(query);
        } else {
          setSearchResults([]);
        }
      } catch (e) {
        if ((e as any)?.name !== 'AbortError') {
          console.warn('搜索失败:', e);
        }
      }
    }, 300);
  };

  const renderBudgeted = (kids: FileItem[], depth: number, budgetKey: string): React.ReactNode => {
    const budget = treeBudgets[budgetKey] ?? FILE_TREE_ROW_BUDGET;
    if (kids.length <= budget) return renderFileTree(kids, depth);
    const rest = kids.length - budget;
    return (
      <>
        {renderFileTree(kids.slice(0, budget), depth)}
        <button
          className="sidebar-tree-more"
          style={{ paddingLeft: `${treeIndent(depth) + 20}px` }}
          onClick={() => setTreeBudgets(prev => ({ ...prev, [budgetKey]: kids.length }))}
        >
          还有 {rest} 项未显示，点击全部展开
        </button>
      </>
    );
  };

  const renderFileTree = (files: FileItem[], depth = 0): React.ReactNode => {
    return files.map(file => (
      <div
        key={file.path}
        draggable
        onDragStart={(e) => handleDragStart(e, file)}
        onDragEnd={handleDragEnd}
      >
        {file.isDirectory ? (
          <>
            <button
              className={`sidebar-folder-item ${dropTargetDir === file.path ? 'drop-target' : ''}`}
              style={{ paddingLeft: `${treeIndent(depth)}px` }}
              onClick={() => handleFileClick(file)}
              onContextMenu={(e) => handleContextMenu(e, file)}
              onDragOver={(e) => handleDirDragOver(e, file.path)}
              onDragLeave={() => setDropTargetDir(prev => (prev === file.path ? null : prev))}
              onDrop={(e) => handleDirDrop(e, file.path)}
              title={dropTargetDir === file.path ? `移动到 ${file.name}` : undefined}
            >
              {expandedFolders.has(file.path) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <Folder size={15} />
              <span>{file.name}</span>
              {/* 子树预览：不展开主树也能看这个目录里有什么（层级深时窄栏缩进不可用） */}
              <span
                className={`sidebar-peek-trigger ${peek?.path === file.path ? 'active' : ''}`}
                role="button"
                aria-label={`预览 ${file.name} 的子目录`}
                title="预览子目录"
                onClick={(e) => handlePeek(e, file)}
              >
                <ChevronRight size={12} />
              </span>
              {/* 行内 ⋮：与右键菜单同一份动作，鼠标单键用户的唯一入口 */}
              <span
                className="sidebar-node-menu"
                role="button"
                aria-label={`${file.name} 的操作菜单`}
                title="操作菜单"
                onClick={(e) => handleKebabMenu(e, file)}
                onContextMenu={(e) => handleKebabMenu(e, file)}
              >
                <MoreVertical size={14} />
              </span>
            </button>
            {expandedFolders.has(file.path) && (file as any).children && renderBudgeted((file as any).children, depth + 1, file.path)}
          </>
        ) : (
          <button
            className={`sidebar-file-item ${currentNote?.filePath === file.path ? 'active' : ''}`}
            style={{ paddingLeft: `${treeIndent(depth) + 20}px` }}
            role="treeitem"
            onClick={() => handleFileClick(file)}
            onContextMenu={(e) => handleContextMenu(e, file)}
            // 拖到「文件」行上 = 移到它所在的文件夹（与拖到那个文件夹等效）
            onDragOver={(e) => handleFileDragOver(e, file)}
            onDrop={(e) => handleFileDrop(e, file)}
          >
            <FileText size={14} />
            <span>{displayName(file.path)}</span>
            {/* 行内 ⋮：与右键菜单同一份动作，鼠标单键用户的唯一入口 */}
            <span
              className="sidebar-node-menu"
              role="button"
              aria-label={`${displayName(file.path)} 的操作菜单`}
              title="操作菜单"
              onClick={(e) => handleKebabMenu(e, file)}
              onContextMenu={(e) => handleKebabMenu(e, file)}
            >
              <MoreVertical size={14} />
            </span>
          </button>
        )}
      </div>
    ));
  };

  return (
    <div className="sidebar" role="navigation" aria-label="笔记导航">
      {/* VS Code 式活动栏：视图切换在上、工具入口沉底，面板只放内容。
          点当前激活的视图图标 = 收起面板；再点 = 展开（折叠后活动栏仍留守）。 */}
      <div className="activity-bar">
        <div className="activity-bar-group">
          {/* ☰ 应用菜单在自绘标题栏左上角（TitleBar），活动栏从视图切换开始 */}
          {([
            ['files', Files, '文件树', '文件树'],
            ['favorites', Star, '收藏', '收藏'],
            ['recent', Clock, '最近打开', '最近打开'],
            ['search', Search, modKeys('全文搜索（Cmd+K）'), '全文搜索'],
            ['tags', Hash, '标签', '标签'],
          ] as const).map(([tab, Icon, tip, label]) => (
            <button
              key={tab}
              className={`activity-bar-btn ${activeTab === tab ? 'active' : ''}`}
              aria-pressed={activeTab === tab}
              onClick={() => {
                if (activeTab === tab && isOpen) { onToggle?.(); return; }
                setActiveTab(tab);
                if (!isOpen) onToggle?.();
              }}
              title={tip}
              aria-label={label}
            >
              <Icon size={18} />
            </button>
          ))}
          <div className="activity-bar-sep" />
          <button className="activity-bar-btn" onClick={onNewNote} title={modKeys('新建笔记（Cmd+N）')} aria-label="新建笔记">
            <Plus size={18} />
          </button>
        </div>
        <div className="activity-bar-group activity-bar-bottom">
          {onCreateDaily && (
            <button className="activity-bar-btn" onClick={onCreateDaily} title={modKeys('今日日记（Cmd+Shift+D）')} aria-label="今日日记">
              <Calendar size={18} />
            </button>
          )}
          {onOpenAsk && (
            <button className="activity-bar-btn" onClick={onOpenAsk} title="问笔记：用自然语言检索并回答，带出处" aria-label="问笔记">
              <ScanSearch size={18} />
            </button>
          )}
          {onOpenAI && (
            <button className="activity-bar-btn" onClick={onOpenAI} title={modKeys('AI 助手（Cmd+J）')} aria-label="AI 助手">
              <Sparkles size={18} />
            </button>
          )}
          {onOpenSettings && (
            <button className="activity-bar-btn" onClick={onOpenSettings} title={modKeys('设置（Cmd+,）')} aria-label="设置">
              <Settings size={18} />
            </button>
          )}
          {onToggle && (
            <button
              className="activity-bar-btn"
              onClick={onToggle}
              title={modKeys(isOpen ? '收起侧栏（Cmd+B）' : '展开侧栏（Cmd+B）')}
              aria-label={isOpen ? '收起侧栏' : '展开侧栏'}
            >
              {isOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </button>
          )}
        </div>
      </div>
      {isOpen && (
      <div className="sidebar-panel" style={width ? { width: `${width}px` } : undefined}>
      {activeTab === 'files' && (
        <>
          {/* 文件夹切换在自绘标题栏（TitleBar）：这里直接从树开始，不再重复一行目录条 */}
          {currentDir && fileTree.length > 0 && (
            <div className="sidebar-tree-tools" role="toolbar" aria-label="文件树操作">
              <span className="sidebar-tree-tools-title" title={currentDir}>项目</span>
              <button
                className="sidebar-tree-tool-btn"
                onClick={collapseAllFolders}
                title="全部折叠"
                aria-label="全部折叠文件夹"
                disabled={expandedFolders.size === 0}
              >
                <ChevronsDownUp size={14} />
              </button>
              <button
                className="sidebar-tree-tool-btn"
                onClick={() => { void expandAllFolders(); }}
                title="全部展开"
                aria-label="全部展开文件夹"
              >
                <ChevronsUpDown size={14} />
              </button>
            </div>
          )}
          <div
            className={`sidebar-file-list ${dropTargetDir === currentDir ? 'drop-target' : ''}`}
            role="tree"
            onContextMenu={(e) => handleContextMenu(e)}
            onDragOver={(e) => handleDirDragOver(e, currentDir)}
            onDrop={(e) => handleDirDrop(e, currentDir)}
            onDragLeave={() => setDropTargetDir(prev => (prev === currentDir ? null : prev))}
          >
            {loading ? (
              <div className="sidebar-empty">正在读取目录…</div>
            ) : fileTree.length === 0 ? (
              <div className="sidebar-empty">
                <p>这个文件夹里还没有笔记</p>
                <button className="toolbar-btn" onClick={handleFolderSelect} style={{ marginTop: 8, padding: '4px 12px', width: 'auto', fontSize: 13 }}>
                  打开文件夹
                </button>
              </div>
            ) : (
              renderBudgeted(fileTree, 0, '')
            )}
          </div>
        </>
      )}

      {activeTab === 'favorites' && (
        <div className="sidebar-file-list">
          {favorites.length > 0 && (
            <div className="sidebar-recent-head">
              <span>收藏 {favorites.length} 条</span>
              <button
                className="sidebar-recent-clear"
                onClick={() => { clearFavorites(); notify('已清空收藏', 'info'); }}
                title="清空收藏（不删除笔记文件）"
                aria-label="清空收藏"
              >
                清空
              </button>
            </div>
          )}
          {favorites.length === 0 ? (
            <div className="sidebar-empty">
              <p>还没有收藏的笔记</p>
              <p className="hint">在文件树里右键笔记 → 「收藏」，常用笔记会固定出现在这里</p>
            </div>
          ) : (
            favorites.map(file => (
              <div key={file.path} className="sidebar-recent-row">
                <button
                  className={`sidebar-file-item ${currentNote?.filePath === file.path ? 'active' : ''}`}
                  onClick={() => onOpenFile(file.path)}
                  title={file.path}
                  style={{ padding: '8px 12px', borderRadius: 8 }}
                >
                  <Star size={14} />
                  <span>{file.name}</span>
                  <span className="sidebar-item-meta">{formatRecentTime(file.addedAt, now)}</span>
                </button>
                {/* 只是取消收藏，不动磁盘上的文件 */}
                <button
                  className="sidebar-row-action"
                  onClick={() => removeFavorite(file.path)}
                  title="取消收藏（不删除文件）"
                  aria-label={`取消收藏 ${file.name}`}
                >
                  <X size={13} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'recent' && (
        <div className="sidebar-file-list">
          {recentFiles.length > 0 && (
            <div className="sidebar-recent-head">
              {/* 条数放这儿：光是"最近打开"看不出这堆是从哪儿攒来的、有多少条要清 */}
              <span>最近打开 {recentFiles.length} 条</span>
              <button className="sidebar-recent-clear" onClick={handleClearRecent} title="清空列表（不删除笔记文件）" aria-label="清空最近打开">
                清空
              </button>
            </div>
          )}
          {recentFiles.length === 0 ? (
            <div className="sidebar-empty">还没有最近打开的文件</div>
          ) : (
            recentFiles.map(file => (
              // 打开按钮和移除按钮是兄弟，不能嵌套（HTML 里 button 不能套 button）。
              <div key={file.path} className="sidebar-recent-row">
                <button
                  className={`sidebar-file-item ${currentNote?.filePath === file.path ? 'active' : ''}`}
                  onClick={() => handleRecentClick(file)}
                  title={file.path}
                  style={{ padding: '8px 12px', borderRadius: 8 }}
                >
                  <Clock size={14} />
                  <span>{file.name}</span>
                  <span className="sidebar-item-meta">{formatRecentTime(file.lastOpened, now)}</span>
                </button>
                {/* 只是从列表里划走，不动磁盘上的文件；所以不弹确认，也不用 toast */}
                <button
                  className="sidebar-row-action"
                  onClick={() => mutateRecentFiles(e => (e.path === file.path ? null : e))}
                  title="从「最近打开」移除（不删除文件）"
                  aria-label={`从最近打开移除 ${file.name}`}
                >
                  <X size={13} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {activeTab === 'search' && (
        <>
          <div className="sidebar-search">
            <Search size={14} style={{ color: 'var(--text-muted)' }} />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="搜索全部笔记…"
              value={searchQuery}
              onChange={(e) => handleGlobalSearch(e.target.value)}
              autoFocus
              style={{
                flex: 1,
                border: 'none',
                outline: 'none',
                fontSize: 13,
                background: 'transparent',
              }}
            />
          </div>
          <div className="sidebar-file-list">
            {!searchQuery.trim() ? (
              <div className="sidebar-empty">
                <p>输入关键词搜索全部笔记</p>
                {searchHistory.length > 0 && (
                  <div className="search-history">
                    <div className="search-history-head">
                      <span>最近搜索</span>
                      <button className="search-history-clear" onClick={clearSearchHistory}>清空</button>
                    </div>
                    <div className="search-history-chips">
                      {searchHistory.map(h => (
                        <button
                          key={h}
                          className="search-history-chip"
                          onClick={() => handleGlobalSearch(h)}
                          title={`再次搜索 ${h}`}
                        >
                          {h}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <p className="sidebar-empty-hint"><kbd>{MOD}</kbd><kbd>K</kbd> 直接跳到搜索框</p>
              </div>
            ) : searchResults.length === 0 ? (
              <div className="sidebar-empty">
                <p>没有匹配「{searchQuery.trim()}」的笔记</p>
                <p className="sidebar-empty-hint">换个更短的关键词，或在 设置 → 搜索 里对齐一次索引</p>
              </div>
            ) : (
              searchResults.map((result, i) => (
                <button
                  key={`${result.filePath}-${i}`}
                  className="sidebar-file-item"
                  onClick={() => onOpenFile(result.filePath, { line: result.line, query: searchQuery.trim() })}
                  style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
                    <FileText size={14} />
                    <span style={{ fontWeight: 500 }}>{result.fileName}</span>
                    {/* FTS5 索引只给正文片段，给不出行号；这里不能装作知道。
                        行号只有全盘扫描那条路有，其余情况改成显示所在目录（同样能定位到篇）。 */}
                    <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 'auto' }}>
                      {result.line > 0
                        ? `L${result.line}`
                        : (currentDir && result.filePath.startsWith(`${currentDir}/`)
                          ? result.filePath.slice(currentDir.length + 1).split('/').slice(0, -1).join('/')
                          : '')}
                    </span>
                  </div>
                  <span
                    style={{ fontSize: 12, color: 'var(--text-muted)', paddingLeft: 20, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}
                    // snippet 内已含 <mark> 高亮；用 dangerouslySetInnerHTML 安全渲染
                    // （Rust 侧已对 content 做 HTML 转义，仅 <mark> 由我们控制注入）
                    dangerouslySetInnerHTML={{ __html: sanitizeSnippet(result.snippet) }}
                  />
                </button>
              ))
            )}
          </div>
        </>
      )}

      {activeTab === 'tags' && (
        <div className="sidebar-file-list">
          <TagsPanel
            tags={tags}
            onTagClick={(t) => onTagClick?.(t)}
            activeTag={activeTag}
            onRenameTag={onRenameTag}
          />
        </div>
      )}

      {contextMenu && (
        <FolderContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          type={contextMenu.type}
          onClose={() => setContextMenu(null)}
          onNewFile={handleNewFile}
          onNewFolder={handleNewFolder}
          onRename={handleRename}
          onDelete={handleDelete}
          moveTargets={moveTargets}
          onOpenMove={prepareMoveTargets}
          onMoveTo={handleMoveTo}
          isFavorite={contextMenu.item?.isFile ? isFavoritePath(contextMenu.item.path) : undefined}
          onToggleFavorite={contextMenu.item?.isFile ? () => handleToggleFavorite(contextMenu.item!) : undefined}
          onReveal={contextMenu.item ? () => { void handleRevealInFolder(contextMenu.item!); } : undefined}
          onCopyPath={contextMenu.item ? () => handleCopyPath(contextMenu.item!) : undefined}
          onCopyWikiLink={contextMenu.item?.isFile && isMarkdownPath(contextMenu.item.path) ? () => handleCopyWikiLink(contextMenu.item!) : undefined}
          onDuplicate={contextMenu.item?.isFile && isMarkdownPath(contextMenu.item.path) ? () => { void handleDuplicate(contextMenu.item!); } : undefined}
        />
      )}

      {/* 子树预览浮层：锚在触发行旁，紧凑列出该目录的内容，可逐层下钻 */}
      {peek && (
        <PeekTree
          dirPath={peek.path}
          dirName={peek.name}
          x={peek.x}
          y={peek.y}
          onOpenFile={onOpenFile}
          onClose={() => setPeek(null)}
          onOpenFolder={onOpenFolder}
        />
      )}

      </div>
      )}
    </div>
  );
};

// ==================== 子树预览浮层 ====================

/** 面包屑段：PeekTree 逐层下钻时用于返回上层 */
interface PeekCrumb {
  name: string;
  path: string;
}

/**
 * 点目录行的「⟩」弹出的紧凑子树。与主树不同，它按需懒加载：
 * listFiles 只给一层，浮层里下钻才请求下一层，不 hydrate 整棵。
 *
 * 下钻语义：内容整个换成子目录 + 面包屑多一节；「返回」逐级回退。
 * 浮层位置固定在锚点（触发行右侧），下钻不跳动 —— 换内容不换锚点。
 */
function PeekTree({
  dirPath, dirName, x, y, onOpenFile, onClose, onOpenFolder,
}: {
  dirPath: string;
  dirName: string;
  x: number;
  y: number;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  onOpenFolder: (dirPath: string) => void;
}) {
  // 面包屑：根是触发预览的那个目录，drill 往里追加
  const [crumbs, setCrumbs] = useState<PeekCrumb[]>([{ name: dirName, path: dirPath }]);
  const current = crumbs[crumbs.length - 1];
  const [items, setItems] = useState<FileItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { listFiles } = useFileOperations();

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    setError(null);
    void listFiles(current.path).then(r => {
      if (cancelled) return;
      if (r.success && r.files) {
        setItems(r.files.filter((f: FileItem) => !f.name.startsWith('.')));
      } else {
        setError(r.error || '读取失败');
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current.path]);

  // 视口收口：右溢出弹到锚点左侧，下溢出上移。高度按条数估算，
  // maxHeight 交给 CSS 的滚动容器兜底，这里只求别出屏。
  const style = useMemo(() => {
    const W = 272;
    const vw = window.innerWidth, vh = window.innerHeight;
    const left = x + W > vw - 8 ? Math.max(8, x - W - 44) : x;
    const top = Math.min(Math.max(8, y - 4), vh - 200);
    return { left, top, width: W };
  }, [x, y]);

  const drill = (item: FileItem) => {
    setCrumbs(prev => [...prev, { name: item.name, path: item.path }]);
  };

  return (
    <div className="sidebar-peek-menu" role="menu" aria-label={`${dirName} 的内容`} style={style}>
      <div className="sidebar-peek-head">
        {/* 面包屑：一级时不显示（头部已有目录名），两级起显示「根 / 子」 */}
        {crumbs.length > 1 ? (
          <nav className="sidebar-peek-crumbs" aria-label="预览路径">
            {crumbs.map((c, i) => (
              <span key={c.path} className="sidebar-peek-crumb">
                {i > 0 && <span className="sidebar-peek-crumb-sep">/</span>}
                {i < crumbs.length - 1 ? (
                  <button onClick={() => setCrumbs(prev => prev.slice(0, i + 1))} title={c.path}>
                    {c.name}
                  </button>
                ) : (
                  <span className="sidebar-peek-crumb-here">{c.name}</span>
                )}
              </span>
            ))}
          </nav>
        ) : (
          <>
            <Folder size={13} />
            <span className="sidebar-peek-title" title={current.path}>{current.name}</span>
          </>
        )}
        <span style={{ flex: 1 }} />
        <button
          className="sidebar-peek-open"
          title="把这个文件夹设为工作区（侧栏主树切换过去）"
          onClick={() => { onOpenFolder(current.path); onClose(); }}
        >
          在此打开
        </button>
        <button className="sidebar-peek-close" onClick={onClose} aria-label="关闭预览">
          <X size={12} />
        </button>
      </div>
      <div className="sidebar-peek-list">
        {items === null ? (
          <div className="sidebar-peek-empty">读取中…</div>
        ) : error ? (
          <div className="sidebar-peek-empty">{error}</div>
        ) : items.length === 0 ? (
          <div className="sidebar-peek-empty">空目录</div>
        ) : (
          items.map(item => (
            <div key={item.path} className="sidebar-peek-row">
              <button
                className={`sidebar-peek-item ${item.isDirectory ? 'is-dir' : ''}`}
                onClick={() => (item.isDirectory ? drill(item) : (onOpenFile(item.path), onClose()))}
                title={item.path}
              >
                {item.isDirectory ? <Folder size={13} /> : <FileText size={13} />}
                <span>{item.isDirectory ? item.name : displayName(item.path)}</span>
              </button>
              {item.isDirectory && (
                <button
                  className="sidebar-peek-drill"
                  title="预览此子目录"
                  aria-label={`预览 ${item.name}`}
                  onClick={() => drill(item)}
                >
                  <ChevronRight size={11} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
