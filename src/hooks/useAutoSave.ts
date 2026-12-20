import { useEffect, useRef } from 'react';

const WAL_KEY = 'zennote-wal-v1';
/** 单篇 WAL 条目大小上限：超过此值不写入（localStorage 配额 5MB 兜底） */
const MAX_WAL_ENTRY_BYTES = 2 * 1024 * 1024; // 2MB
/**
 * WAL 落盘节流窗口（毫秒）。
 *
 * 此前每次击键都同步做一次「读出整个 WAL 字符串 → JSON.parse → 改一条 →
 * JSON.stringify 整个 map → 写回」。2MB 的大笔记一击键就是数 MB 的解析加
 * 序列化压在主线程上，输入直接掉帧。现在写入只更新内存镜像，300ms 尾部
 * 合并刷一次 localStorage：崩溃恢复的粒度从「逐击键」变成「最近 300ms」，
 * 仍远小于自动保存 2s 的去抖窗口，数据安全口径（≤2s）不变。
 */
const WAL_FLUSH_DEBOUNCE_MS = 300;

export interface WalEntry {
  filePath: string;
  content: string;
  ts: number;
}

type WalMap = Record<string, WalEntry>;

/** localStorage 的内存镜像：会话内它是唯一事实源，localStorage 只是落盘副本。 */
let walMirror: WalMap | null = null;
let walFlushTimer: number | null = null;

function ensureMirror(): WalMap {
  if (walMirror) return walMirror;
  try {
    const raw = localStorage.getItem(WAL_KEY);
    walMirror = raw ? (JSON.parse(raw) as WalMap) : {};
  } catch (e) {
    console.warn('[WAL] 解析失败:', e);
    walMirror = {};
  }
  return walMirror;
}

/** 把镜像同步写进 localStorage（beforeunload / 页面隐藏时的兜底路径）。 */
function flushWalNow(): void {
  if (walFlushTimer !== null) {
    clearTimeout(walFlushTimer);
    walFlushTimer = null;
  }
  if (!walMirror) return;
  try {
    localStorage.setItem(WAL_KEY, JSON.stringify(walMirror));
  } catch (e) {
    // localStorage 满 / 隐私模式禁用：降级为 console 提示，不阻塞保存流程
    console.warn('[WAL] 写入失败:', e);
  }
}

function scheduleWalFlush(): void {
  if (walFlushTimer !== null) return;
  // Node 测试环境没有 window：不挂定时器，读取路径走内存镜像，clear() 即时落盘
  if (typeof window === 'undefined') return;
  walFlushTimer = window.setTimeout(flushWalNow, WAL_FLUSH_DEBOUNCE_MS);
}

// 标签页被切到后台/最小化时把没落盘的镜像补写一次：移动端 WebView 在后台
// 可能直接被杀，只挂 beforeunload 接不住这条路径。Node 测试环境没有 document。
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushWalNow();
  });
}

/**
 * Write-Ahead Log 兜底机制。
 *
 * 目标：自动保存去抖窗口（默认 2s）内崩溃/断电 → 重启后从 localStorage 恢复未落盘内容。
 *
 * 设计取舍：
 * - 用 localStorage 而非 IndexedDB：同步 API + 简单无异步依赖
 * - 单篇 > 2MB 时跳过（避免把 5MB 配额填满）
 * - 写入是幂等的：同一 filePath 反复写覆盖旧条目（去抖时反复调用 → 只留最新）
 * - 写入按 300ms 尾部节流合并落盘（见 WAL_FLUSH_DEBOUNCE_MS），镜像常驻内存
 * - 恢复时一次清空，避免下次启动又重复弹窗
 *
 * 局限性：
 * - localStorage 总配额 ~5MB；超出会抛 QuotaExceededError → 静默降级为仅内存
 * - 跨标签页冲突：不同标签页同时编辑同一文件时，后写者覆盖前者（debounce 由 handleSave 统一管控）
 */
export const walStore = {
  write(filePath: string, content: string): void {
    // 单篇大小限制：超过 2MB 不写 WAL（避免占满 localStorage）
    if (content.length > MAX_WAL_ENTRY_BYTES) {
      console.warn(
        `[WAL] 单篇笔记 ${(content.length / 1024 / 1024).toFixed(1)}MB 超过 ${MAX_WAL_ENTRY_BYTES / 1024 / 1024}MB 限制，跳过 WAL 写入`,
      );
      return;
    }
    const map = ensureMirror();
    map[filePath] = { filePath, content, ts: Date.now() };
    scheduleWalFlush();
  },

  flush(): void {
    flushWalNow();
  },

  clear(filePath: string): void {
    const map = ensureMirror();
    delete map[filePath];
    // 清理通常发生在保存成功/放弃恢复的收尾处，立即落盘，别让 300ms 窗口
    // 里一次崩溃把「该删的条目」又带回来（重启弹出早已保存的内容）。
    flushWalNow();
  },

  clearIfContent(filePath: string, content: string): void {
    // A completed save may only remove its own snapshot, never newer edits.
    if (ensureMirror()[filePath]?.content === content) this.clear(filePath);
  },

  readAll(): WalMap {
    return ensureMirror();
  },
};

/**
 * 启动节流：同一笔记短时间内多次触发 create_backup 时，仅保留最长一次间隔
 */
export const BACKUP_DEBOUNCE_MS = 5 * 60 * 1000; // 5 分钟
// 存的是 [...entries()] 这种数组（见下面 persist），读回来必须重新包成 Map：
// 以前这里直接把 JSON.parse 的结果当 Map 用，第二次会话起 lastBackupTs.get() 就抛
// `TypeError: lastBackupTs.get is not a function`，而它是在 handleSave 里被调的，
// 于是盘已经写成功、脏标记却永远不清、也不弹「已保存」（实测 unhandledrejection 抓到）。
const lastBackupTs: Map<string, number> = (() => {
  const empty = new Map<string, number>();
  try {
    const raw = sessionStorage.getItem('zennote-last-backup-ts');
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Map<string, number>(parsed as [string, number][]);
    if (parsed && typeof parsed === 'object') return new Map<string, number>(Object.entries(parsed));
    return empty;
  } catch {
    return empty;
  }
})();

function persistLastBackupTs(): void {
  try {
    sessionStorage.setItem('zennote-last-backup-ts', JSON.stringify([...lastBackupTs.entries()]));
  } catch {
    // sessionStorage 不可用不影响备份逻辑
  }
}

/**
 * 应否触发备份？
 *
 * @param filePath 笔记文件路径
 * @returns true → 调用方应触发 create_backup；false → 跳过（间隔未到）
 */
export function shouldCreateBackup(filePath: string): boolean {
  const last = lastBackupTs.get(filePath) ?? 0;
  return Date.now() - last >= BACKUP_DEBOUNCE_MS;
}

/** 标记本次已备份，避免节流窗口内重复 */
export function markBackedUp(filePath: string): void {
  lastBackupTs.set(filePath, Date.now());
  persistLastBackupTs();
}

/**
 * 保存状态机的类型化状态
 *   idle    —— 无脏内容（用户没改 或 已保存成功）
 *   dirty   —— 用户改了但还没到 debounce 时间
 *   saving  —— 已触发 writeFile 但尚未返回
 *   saved   —— 保存成功
 *   error   —— 保存失败（保留脏状态 + WAL 兜底）
 */
export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

interface UseSaveStateOptions {
  /** 状态变更回调（用于联动 StatusBar / Toast 等） */
  onChange?: (state: SaveState, filePath: string | null) => void;
}

/**
 * 通用"保存中..."状态钩子。
 *
 * 提供 setSaving / setSaved / setError 三个动作，
 * 调用方在 writeFile 的 try/catch 分支调用对应 setter。
 */
export function useSaveState(opts: UseSaveStateOptions = {}): {
  state: SaveState;
  setSaving: (filePath: string) => void;
  setSaved: (filePath: string) => void;
  setError: (filePath: string, err: string) => void;
  reset: () => void;
} {
  const stateRef = useRef<SaveState>('idle');
  const lastPathRef = useRef<string | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // 卸载时清理（避免 React StrictMode 重复挂载时的回调闭包问题）
  useEffect(() => {
    return () => {
      optsRef.current = undefined;
    };
  }, []);

  return {
    get state() {
      return stateRef.current;
    },
    setSaving: (filePath) => {
      stateRef.current = 'saving';
      lastPathRef.current = filePath;
      optsRef.current.onChange?.('saving', filePath);
    },
    setSaved: (filePath) => {
      stateRef.current = 'saved';
      lastPathRef.current = filePath;
      optsRef.current.onChange?.('saved', filePath);
    },
    setError: (filePath) => {
      stateRef.current = 'error';
      lastPathRef.current = filePath;
      optsRef.current.onChange?.('error', filePath);
    },
    reset: () => {
      stateRef.current = 'idle';
      lastPathRef.current = null;
      optsRef.current.onChange?.('idle', null);
    },
  };
}