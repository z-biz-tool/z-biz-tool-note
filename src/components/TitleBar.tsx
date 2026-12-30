import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ChevronDown, Copy, Folder, Menu as MenuIcon, Minus, Square, X } from 'lucide-react';
import { useFileOperations } from '../hooks/useFileOperations';
import { clearRecentFolders, folderDisplayName, listRecentFolders, subscribeRecentFolders } from '../lib/recentFolders';
import { AppMenu, type AppMenuGroup } from './AppMenu';

/** 浏览器演示区没有 Tauri 运行时：窗口三键/监听一律 no-op，别让标题栏把整个应用炸进 ErrorBoundary */
const tauriWindow = () => {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
};

interface TitleBarProps {
  currentDir: string;
  /** 切换/打开文件夹：目录状态由 App 统一持有，这里只上报 */
  onOpenFolder: (dirPath: string) => void;
  /** ☰ 应用菜单条目（与命令面板同源，App 组装） */
  appMenuGroups: AppMenuGroup[];
}

/**
 * 自绘标题栏（窗口 decorations:false）：☰ 菜单 + 文件夹切换 + 右侧窗口三键。
 * 替代系统标题栏（那行"刘海"），整个窗口顶部的唯一一条。
 * 中段是 data-tauri-drag-region：拖动移窗、双击最大化由 Tauri 接管。
 * 文件夹名可点：JetBrains 项目切换器同款——最近文件夹列表 + 打开对话框。
 * ☰ 弹自绘平铺菜单（openidea 风格）；原生菜单只负责快捷键驱动。
 */
export function TitleBar({ currentDir, onOpenFolder, appMenuGroups }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);
  const [recentFolders, setRecentFolders] = useState(listRecentFolders);
  const [showFolderMenu, setShowFolderMenu] = useState(false);
  const [showAppMenu, setShowAppMenu] = useState(false);
  // 下拉用 fixed 定位：标题栏没有任何 overflow 裁剪，坐标从锚点矩形算一次
  const [folderMenuPos, setFolderMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [appMenuPos, setAppMenuPos] = useState<{ top: number; left: number } | null>(null);
  const folderBtnRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const { showOpenDialog } = useFileOperations();

  useEffect(() => {
    const win = tauriWindow();
    if (!win) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void win.isMaximized().then(setMaximized);
    void win
      .onResized(async () => setMaximized(await win.isMaximized()))
      .then(fn => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => subscribeRecentFolders(() => setRecentFolders(listRecentFolders())), []);

  // 两个下拉互斥：弹一个先收另一个
  const toggleFolderMenu = () => {
    setShowAppMenu(false);
    if (!showFolderMenu && folderBtnRef.current) {
      const r = folderBtnRef.current.getBoundingClientRect();
      setFolderMenuPos({
        top: r.bottom + 6,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 350)),
      });
    }
    setShowFolderMenu(v => !v);
  };

  const toggleAppMenu = () => {
    setShowFolderMenu(false);
    if (!showAppMenu && menuBtnRef.current) {
      const r = menuBtnRef.current.getBoundingClientRect();
      setAppMenuPos({
        top: r.bottom + 6,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 360)),
      });
    }
    setShowAppMenu(v => !v);
  };

  const openFolderDialog = async () => {
    const result = await showOpenDialog();
    if (!result.canceled && result.filePath) onOpenFolder(result.filePath);
  };

  // Windows 反斜杠路径：取最后一段做文件夹名
  const folderName = currentDir ? currentDir.split(/[\\/]/).pop() : '';

  return (
    <div className="titlebar">
      <button
        ref={menuBtnRef}
        className={`titlebar-menu-btn ${showAppMenu ? 'active' : ''}`}
        onClick={toggleAppMenu}
        title="应用菜单"
        aria-label="打开应用菜单"
        aria-expanded={showAppMenu}
      >
        <MenuIcon size={16} />
      </button>
      <div className="titlebar-drag" data-tauri-drag-region>
        <button
          ref={folderBtnRef}
          className={`titlebar-folder-btn ${showFolderMenu ? 'active' : ''}`}
          onClick={toggleFolderMenu}
          title={currentDir || '打开文件夹'}
        >
          <Folder size={13} />
          <span>{folderName || '打开文件夹'}</span>
          <ChevronDown size={12} />
        </button>
      </div>
      <button
        className="titlebar-btn"
        onClick={() => void tauriWindow()?.minimize()}
        title="最小化"
        aria-label="最小化"
      >
        <Minus size={15} />
      </button>
      <button
        className="titlebar-btn"
        onClick={() => void tauriWindow()?.toggleMaximize()}
        title={maximized ? '向下还原' : '最大化'}
        aria-label={maximized ? '向下还原' : '最大化'}
      >
        {maximized ? <Copy size={12} /> : <Square size={11} />}
      </button>
      <button
        className="titlebar-btn titlebar-close"
        onClick={() => void tauriWindow()?.close()}
        title="关闭"
        aria-label="关闭"
      >
        <X size={15} />
      </button>

      {showAppMenu && appMenuPos && (
        <AppMenu
          groups={appMenuGroups}
          anchor={appMenuPos}
          onClose={() => setShowAppMenu(false)}
        />
      )}

      {showFolderMenu && folderMenuPos && (
        <div className="sidebar-folder-menu" role="menu" style={{ top: folderMenuPos.top, left: folderMenuPos.left }}>
          <div className="sidebar-folder-menu-head">
            <span>文件夹</span>
            {recentFolders.length > 0 && (
              <button
                className="sidebar-folder-menu-clear"
                onClick={() => {
                  clearRecentFolders();
                }}
                title="清空列表（不删除文件夹）"
              >
                清空
              </button>
            )}
          </div>
          {recentFolders.length === 0 ? (
            <div className="sidebar-folder-menu-empty">还没有记录</div>
          ) : (
            recentFolders.map(f => (
              <button
                key={f.path}
                className={`sidebar-folder-menu-item ${f.path === currentDir ? 'active' : ''}`}
                onClick={() => {
                  setShowFolderMenu(false);
                  onOpenFolder(f.path);
                }}
                title={f.path}
              >
                <Folder size={13} />
                <span className="sidebar-folder-menu-name">{folderDisplayName(f.path)}</span>
                <span className="sidebar-folder-menu-path">{f.path}</span>
              </button>
            ))
          )}
          <div className="sidebar-folder-menu-sep" />
          <button
            className="sidebar-folder-menu-item"
            onClick={() => {
              setShowFolderMenu(false);
              void openFolderDialog();
            }}
          >
            <Folder size={13} />
            <span>打开其它文件夹…</span>
          </button>
        </div>
      )}
    </div>
  );
}
