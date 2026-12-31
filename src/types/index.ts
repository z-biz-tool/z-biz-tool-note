import type { FileKind } from '../lib/fileTypes';

export interface Note {
  id: string;
  title: string;
  content: string;
  created?: string;
  modified?: string;
  lastModified?: string;
  tags?: string[];
  filePath?: string;
  isDirty?: boolean;
  // 文件类型路由扩展字段
  fileType?: FileKind;        // 当前文件形态
  dataUrl?: string;           // 二进制文件的资源地址：base64 dataUrl，或大媒体直链 asset://
  fileSize?: number;          // 文件大小(byte)
  fileMtime?: string;         // 修改时间
  fileMime?: string;          // MIME 类型
  isReadonly?: boolean;       // 非 markdown 文件一律只读
}

export interface Config {
  theme: string;
  fontSize: number;
  fontFamily: string;
  autoSave: boolean;
  lastNoteId: string;
}

export type SortBy = 'modified' | 'created' | 'title';
export type ViewMode = 'list' | 'grid';
export type EditorMode = 'wysiwyg' | 'source';
export type ThemeName = 'light' | 'dark' | 'sepia' | 'dracula' | 'nord' | 'solarized';

export interface HeadingItem {
  id: string;
  level: number;
  text: string;
  pos: number;
}

export interface GraphNode {
  id: string;
  name: string;
  label?: string;
  path?: string;
  group?: number | string;
  /** note=笔记，file=被链接到的附件（图片/PDF 等），ghost=未解析链接（[[还没创建的笔记]]） */
  kind?: 'note' | 'file' | 'ghost';
}

export interface GraphLink {
  source: string;
  target: string;
  /** 指向幽灵节点的边（虚化显示） */
  ghost?: boolean;
}

export interface AIConfig {
  provider?: string;
  apiKey: string;
  model: string;
  baseURL: string;
  enabled?: boolean;
}

export interface AIMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface Template {
  id: string;
  name: string;
  description?: string;
  content: string;
  builtin?: boolean;
}

export interface Tag {
  name: string;
  count: number;
  notes: string[];
}

export interface Backlink {
  noteId: string;
  title: string;
  preview: string;
}

/** 未链接提及：正文里纯文本提到本篇标题、但还没用 [[链接]] 包起来的笔记 */
export interface UnlinkedMention {
  noteId: string;
  title: string;
  preview: string;
}

export interface Command {
  id: string;
  title: string;
  shortcut?: string;
  category?: string;
  action: () => void;
}

export interface FileItem {
  name: string;
  path: string;
  isDirectory: boolean;
  isFile: boolean;
  size?: number;
  modified?: string;
  children?: FileItem[];
}

export interface NoteStats {
  words: number;
  characters: number;
  blocks: number;
  readingTime: number;
}

// 之前缺失的类型定义
export interface RecentFile {
  path: string;
  name: string;
  lastOpened: number;
}

export interface ThemeOption {
  name: ThemeName;
  colors: {
    bgPrimary: string;
    bgSecondary: string;
    bgTertiary: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    borderColor: string;
    accentColor: string;
    accentHover: string;
    codeBg: string;
  };
}
