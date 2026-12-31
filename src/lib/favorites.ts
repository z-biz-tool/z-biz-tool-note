// 收藏（置顶常用笔记）：与 recentFiles 同一套模式 —— localStorage + 订阅广播。
// 只存路径与收藏时间；显示名一律由 displayName 现推导，改名后不用迁移显示。
import { displayName } from './fileTypes';

const STORAGE_KEY = 'favorites';

/** 落盘形态：路径 + 收藏时间 */
interface FavoriteEntry {
  path: string;
  addedAt: number;
}

export interface FavoriteFile extends FavoriteEntry {
  name: string;
}

type Listener = () => void;
const listeners = new Set<Listener>();

function writeEntries(entries: FavoriteEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 存储写满/隐私模式：收藏是锦上添花，不能因为它把打开笔记的流程卡住
  }
  listeners.forEach(l => l());
}

function readEntries(): FavoriteEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    if (!Array.isArray(raw)) throw new Error('shape changed');
    return raw
      .filter((e: any) => e && typeof e.path === 'string')
      .map((e: any) => ({ path: e.path, addedAt: Number(e.addedAt) || 0 }));
  } catch {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* 读不了大概率也删不了，忽略 */ }
    return [];
  }
}

export function subscribeFavorites(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** 渲染用：name 现推导（与文件树、最近列表同一个 displayName 口径） */
export function listFavorites(): FavoriteFile[] {
  return readEntries().map(e => ({ ...e, name: displayName(e.path) || e.path }));
}

export function isFavoritePath(path: string): boolean {
  return readEntries().some(e => e.path === path);
}

/** 收藏/取消收藏；返回切换后的状态（true = 已收藏） */
export function toggleFavorite(path: string): boolean {
  if (!path) return false;
  const entries = readEntries();
  const exists = entries.some(e => e.path === path);
  if (exists) {
    writeEntries(entries.filter(e => e.path !== path));
    return false;
  }
  writeEntries([{ path, addedAt: Date.now() }, ...entries]);
  return true;
}

export function removeFavorite(path: string): void {
  writeEntries(readEntries().filter(e => e.path !== path));
}

export function clearFavorites(): void {
  writeEntries([]);
}

/** 改名/移动/删除后让路径跟着走；change 返回 null 表示丢弃这条 */
export function mutateFavorites(change: (entry: FavoriteEntry) => FavoriteEntry | null): void {
  writeEntries(readEntries().map(change).filter((e): e is FavoriteEntry => e !== null));
}
