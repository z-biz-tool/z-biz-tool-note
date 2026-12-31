import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { electronAPI } from '../lib/electronAPI';

type WatchHandler = (path: string) => void;

interface UseFileWatcherOptions {
  /** 当前监听的目录；切换目录时自动重启监听 */
  dir: string | null;
  /** 文件变更（创建/修改）时回调 */
  onChanged?: WatchHandler;
  /** 文件删除时回调 */
  onRemoved?: WatchHandler;
  /** 文件创建时回调 */
  onCreated?: WatchHandler;
  /** 是否启用（默认 true） */
  enabled?: boolean;
}

/**
 * 文件系统监听钩子（替代 5 秒 mtime 轮询）。
 *
 * 行为：
 *   0. 非 Tauri 环境（浏览器演示区）直接跳过，不发 invoke/listen
 *   1. dir 变化时 → start_watch（新目录，旧监听自动 drop）
 *   2. 接收 Rust emit 的 zennote://files-changed 批量事件：
 *      Rust 每 500ms 至多发一条 { changed, created, removed }，把同周期
 *      积压的全部路径合成一条（git checkout 千文件 ≈ 一条 IPC，而不是
 *      千条逐个把前端打成索引风暴）
 *   3. 组件卸载时自动解除订阅
 *
 * 性能特性：
 *   - Rust 端做 500ms debounce + 批量合并，前端无需额外节流
 *   - 仅 .md 等已知扩展名的事件会被推送（Rust 已过滤）
 */
export function useFileWatcher(opts: UseFileWatcherOptions): void {
  const { dir, onChanged, onRemoved, onCreated, enabled = true } = opts;

  const dirRef = useRef(dir);
  dirRef.current = dir;
  const callbacksRef = useRef({ onChanged, onRemoved, onCreated });
  callbacksRef.current = { onChanged, onRemoved, onCreated };

  useEffect(() => {
    // 浏览器演示区没有 Tauri 后端，listen/invoke 都会在里面抛错，
    // 之前每开一次目录就在控制台留一坨 setup 失败的堆栈
    if (!enabled || !dir || !electronAPI.isTauri) return;

    let cancelled = false;
    let unlisten: UnlistenFn | null = null;

    const setup = async () => {
      try {
        const u = await listen<{
          changed: string[];
          created: string[];
          removed: string[];
        }>('zennote://files-changed', e => {
          const { changed, created, removed } = e.payload;
          for (const path of removed) callbacksRef.current.onRemoved?.(path);
          for (const path of created) callbacksRef.current.onCreated?.(path);
          for (const path of changed) callbacksRef.current.onChanged?.(path);
        });
        if (cancelled) {
          u();
          return;
        }
        unlisten = u;

        // 启动 Rust 端 watcher（替代旧 watcher）
        try {
          await invoke('start_watch', { dir });
        } catch (e) {
          console.warn('[useFileWatcher] start_watch 失败:', e);
        }
      } catch (e) {
        console.warn('[useFileWatcher] setup 失败:', e);
      }
    };

    setup();

    return () => {
      cancelled = true;
      unlisten?.();
      // 不在卸载时强制 stop_watch（其他组件可能依赖），
      // 让 start_watch 的新调用自然覆盖
    };
  }, [dir, enabled]);
}

/**
 * 笔记更新事件钩子（用于知识图谱增量更新）。
 * Rust 在 write_file 成功后 emit `note-updated`，这里把单条更新传给回调。
 */
export function useNoteUpdated(onUpdate: (summary: {
  file_path: string;
  title: string;
  tags: string[];
  links: string[];
  aliases: string[];
}) => void): void {
  const cbRef = useRef(onUpdate);
  cbRef.current = onUpdate;

  useEffect(() => {
    // 浏览器演示区没有 Tauri 后端；这里也必须先挡住，否则 listen 返回的
    // rejected promise 没人接，控制台每次挂载都留一坨 transformCallback 堆栈
    if (!electronAPI.isTauri) return;
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;
    listen<{
      file_path: string;
      title: string;
      tags: string;
      links: string;
      aliases?: string;
    }>('note-updated', e => {
      cbRef.current({
        file_path: e.payload.file_path,
        title: e.payload.title,
        tags: e.payload.tags ? e.payload.tags.split(',').filter(Boolean) : [],
        links: e.payload.links ? e.payload.links.split(',').filter(Boolean) : [],
        aliases: e.payload.aliases ? e.payload.aliases.split(',').filter(Boolean) : [],
      });
    }).then(u => {
      // 防止组件已卸载但 listen() 才返回导致 listener 泄漏
      if (cancelled) {
        u();
      } else {
        unlisten = u;
      }
    }).catch((e) => {
      console.warn('[useNoteUpdated] 订阅 note-updated 失败，知识图谱不会随保存增量更新:', e);
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);
}