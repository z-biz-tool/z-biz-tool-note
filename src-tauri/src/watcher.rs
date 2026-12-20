//! 文件系统监听（替代 App.tsx 中的 5 秒 mtime 轮询）
//!
//! 依赖：notify crate
//!   - macOS: FSEvents
//!   - Linux: inotify
//!   - Windows: ReadDirectoryChangesW
//!
//! 工作模式：每个被打开的目录启动一个后台 watcher。
//! 事件经 500ms debounce 后**每周期一条批量事件**推送给前端：
//!   - zennote://files-changed { changed: [], created: [], removed: [] }
//!
//! 设计要点：
//!   - 事件风暴防护：相邻 500ms 内同 path 的事件只保留最后一个；
//!     每个.flush 周期只发**一条**批量事件（git checkout 千文件 ≈ 千条
//!     独立 IPC 的老做法会把前端打成的索引风暴）
//!   - 不在前端做合并，事件源头合并一次更省 IPC 流量
//!   - 监听目录跟随用户切换笔记库自动重建
//!   - flush 线程靠**世代号**退出：watch/unwatch 把世代 +1，旧线程下个
//!     周期看到世代不符就走人。旧实现用「置 shutdown 标志 + 主线程睡
//!     550ms 再复位」——旧线程若恰好在复位之后才醒来检查，就永远退不
//!     出，从此双线程双份事件
//!
//! 局限：
//!   - macOS 沙箱模式下可能需要授权；Tauri 2 默认 fs scope 已涵盖主目录

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

/// 事件防抖窗口
const DEBOUNCE_MS: u64 = 500;

/// 批量事件名（每 500ms 至多一条）
const BATCH_EVENT: &str = "zennote://files-changed";

/// 全局 watcher 句柄（tauri::State 注入）
pub struct WatcherState {
    /// 当前正在监听的目录（None = 未启动）
    current_dir: Arc<Mutex<Option<PathBuf>>>,
    /// notify watcher（持有它才能持续监听）
    watcher: Arc<Mutex<Option<RecommendedWatcher>>>,
    /// 待推送事件缓冲：path -> 事件类型 + 上次时间
    pending: Arc<Mutex<HashMap<PathBuf, PendingEvent>>>,
    /// flush 线程世代号：每次 watch/unwatch +1，旧线程见世代不符即退出
    generation: Arc<AtomicU64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum EventKindLabel {
    Created,
    Modified,
    Removed,
}

struct PendingEvent {
    kind: EventKindLabel,
    last_seen: Instant,
}

impl WatcherState {
    pub fn new() -> Self {
        Self {
            current_dir: Arc::new(Mutex::new(None)),
            watcher: Arc::new(Mutex::new(None)),
            pending: Arc::new(Mutex::new(HashMap::new())),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    /// 启动对指定目录的监听（旧 watcher 自动 drop 取消监听）
    pub fn watch(&self, dir: PathBuf, app: AppHandle) -> Result<(), String> {
        if !dir.exists() {
            return Err(format!("监听目录不存在: {}", dir.display()));
        }

        // 1. 世代 +1：旧 flush 线程在下个周期看到世代不符自动退出。
        //    不需要睡一个防抖周期等它 —— 世代号随时可查，竞态从根上不存在。
        let my_generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;

        // 2. 取出 pending 缓冲，移入回调
        let pending = Arc::clone(&self.pending);

        // 3. 创建 notify watcher
        let mut watcher = RecommendedWatcher::new(
            move |res: notify::Result<Event>| {
                let event = match res {
                    Ok(e) => e,
                    Err(_) => return,
                };

                let label = match event.kind {
                    EventKind::Create(_) => EventKindLabel::Created,
                    EventKind::Remove(_) => EventKindLabel::Removed,
                    EventKind::Modify(_) => EventKindLabel::Modified,
                    _ => return,
                };

                for path in event.paths {
                    let name = match path.file_name().and_then(|n| n.to_str()) {
                        Some(n) => n,
                        None => continue,
                    };
                    if name.starts_with('.') || name.ends_with(".tmp") || name.ends_with(".swp") {
                        continue;
                    }
                    let mut map = pending.lock();
                    map.insert(
                        path.clone(),
                        PendingEvent {
                            kind: label.clone(),
                            last_seen: Instant::now(),
                        },
                    );
                }
            },
            Config::default().with_poll_interval(Duration::from_secs(2)),
        )
        .map_err(|e| format!("创建 watcher 失败: {}", e))?;

        // 4. 启动监听
        watcher
            .watch(&dir, RecursiveMode::Recursive)
            .map_err(|e| format!("启动监听失败: {}", e))?;

        // 5. 替换旧 watcher（drop 旧的）
        let mut watcher_guard = self.watcher.lock();
        *watcher_guard = Some(watcher);
        drop(watcher_guard);
        *self.current_dir.lock() = Some(dir);

        // 6. 清空 pending（避免旧事件污染新会话）
        self.pending.lock().clear();

        // 7. 启动本世代的 flush 线程：每 500ms 检查 pending，debounce 后批量推送
        spawn_flush_thread(
            Arc::clone(&self.pending),
            app,
            Arc::clone(&self.generation),
            my_generation,
        );

        Ok(())
    }

    /// 停止当前监听
    pub fn unwatch(&self) {
        // 世代 +1 让 flush 线程退出；notify watcher drop 即取消全部监听
        self.generation.fetch_add(1, Ordering::SeqCst);
        *self.watcher.lock() = None;
        *self.current_dir.lock() = None;
        self.pending.lock().clear();
    }

    /// 当前监听目录
    #[allow(dead_code)]
    pub fn current_dir(&self) -> Option<PathBuf> {
        self.current_dir.lock().clone()
    }
}

impl Drop for WatcherState {
    fn drop(&mut self) {
        // 应用退出时让所有后台线程退出
        self.generation.fetch_add(1, Ordering::SeqCst);
    }
}

/// 后台线程：每 500ms 检查 pending 表，debounce 后把积压事件合成**一条**
/// 批量事件推给前端。世代号与当前不符时退出（防切换目录时线程泄漏/重复发事件）。
fn spawn_flush_thread(
    pending: Arc<Mutex<HashMap<PathBuf, PendingEvent>>>,
    app: AppHandle,
    generation: Arc<AtomicU64>,
    my_generation: u64,
) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(DEBOUNCE_MS));
        if generation.load(Ordering::SeqCst) != my_generation {
            break;
        }

        let now = Instant::now();
        let to_emit: Vec<(PathBuf, EventKindLabel)> = {
            let mut map = pending.lock();
            let mut out = Vec::new();
            let stale_paths: Vec<PathBuf> = map
                .iter()
                .filter(|(_, p)| {
                    now.duration_since(p.last_seen) >= Duration::from_millis(DEBOUNCE_MS)
                })
                .map(|(k, _)| k.clone())
                .collect();
            for path in stale_paths {
                if let Some(p) = map.remove(&path) {
                    out.push((path, p.kind));
                }
            }
            out
        };

        if to_emit.is_empty() {
            continue;
        }

        // 每周期只发一条批量事件：千文件变更加千条 IPC 是老实现的索引风暴源头
        let mut changed = Vec::new();
        let mut created = Vec::new();
        let mut removed = Vec::new();
        for (path, kind) in to_emit {
            let path_str = path.to_string_lossy().to_string();
            match kind {
                EventKindLabel::Created => created.push(path_str),
                EventKindLabel::Removed => removed.push(path_str),
                EventKindLabel::Modified => changed.push(path_str),
            }
        }
        let _ = app.emit(
            BATCH_EVENT,
            serde_json::json!({ "changed": changed, "created": created, "removed": removed }),
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_kind_label_eq() {
        assert_eq!(EventKindLabel::Created, EventKindLabel::Created);
        assert_ne!(EventKindLabel::Created, EventKindLabel::Modified);
    }

    #[test]
    fn state_default_unwatched() {
        let s = WatcherState::new();
        assert!(s.current_dir().is_none());
        assert_eq!(s.generation.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn unwatch_bumps_generation() {
        let s = WatcherState::new();
        s.unwatch();
        assert_eq!(
            s.generation.load(Ordering::SeqCst),
            1,
            "unwatch 必须踢掉旧 flush 线程"
        );
    }
}
