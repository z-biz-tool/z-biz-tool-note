import React, { useState, useEffect, useRef, useCallback } from 'react';
import { X, SplitSquareHorizontal, FileText, MoreHorizontal, Pin, PinOff } from 'lucide-react';
import type { Note } from '../types';
import { modKeys } from '../lib/modifier';
import { useClampedMenuPos } from '../lib/useClampedMenuPos';
import { disambiguateTabTitles } from '../lib/tabTitles';
import { notify } from '../lib/dialogs';

// 渐变色主题常量

interface TabsBarProps {
  tabs: Note[];
  activeId: string | null;
  splitId?: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onOpenInSplit: (id: string) => void;
  onToggleSplit: () => void;
  isSplit: boolean;
  onCloseOthers?: (keepId: string) => void;
  onCloseToRight?: (tabId: string) => void;
  onCloseAll?: () => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  onReopenClosed?: () => void;
  /** 固定标签集合（openidea 同款）：固定后钉在最前、无关闭按钮 */
  pinnedIds?: ReadonlySet<string>;
  onTogglePin?: (id: string) => void;
}

// 顶部标签栏：展示所有打开的笔记；点击切换、中键或右键在分屏中打开、× 关闭
export const TabsBar = React.memo(({
  tabs,
  activeId,
  splitId,
  onSelect,
  onClose,
  onOpenInSplit,
  onToggleSplit,
  isSplit,
  onCloseOthers,
  onCloseToRight,
  onCloseAll,
  onReorder,
  onReopenClosed,
  pinnedIds,
  onTogglePin,
}: TabsBarProps) => {
  // 右键菜单状态
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  // 靠右的标签右键时菜单会掉出窗口右边，收进视口再显示
  const { ref: menuRef, pos: menuPos } = useClampedMenuPos<HTMLDivElement>(
    contextMenu?.x ?? 0, contextMenu?.y ?? 0, contextMenu?.tabId ?? ''
  );
  const [hoveredTab, setHoveredTab] = useState<string | null>(null);
  const tabListRef = useRef<HTMLDivElement>(null);

  // 显示名：同名标签补目录后缀区分（只影响这一行文字，tab.title 不动，双链匹配还要用它）
  const displayTitles = React.useMemo(
    () => disambiguateTabTitles(tabs.map(t => ({ title: t.title, filePath: t.filePath }))),
    [tabs],
  );

  // 键盘导航：左右箭头切换标签
  const handleTabKeyDown = useCallback((e: React.KeyboardEvent, tabIndex: number) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const direction = e.key === 'ArrowLeft' ? -1 : 1;
      const nextIndex = (tabIndex + direction + tabs.length) % tabs.length;
      const nextTab = tabListRef.current?.children[nextIndex] as HTMLElement;
      nextTab?.focus();
      onSelect(tabs[nextIndex].id);
    }
  }, [tabs, onSelect]);

  const copyTabPath = useCallback((tabId: string) => {
    const tab = tabs.find(t => t.id === tabId);
    navigator.clipboard.writeText(tab?.filePath || tabId).then(
      () => notify('文件路径已复制', 'success'),
      (e) => {
        console.warn('[note] 复制文件路径失败:', e);
        notify('复制失败，请手动复制', 'error');
      },
    );
  }, [tabs]);
  
  // 鼠标滚轮切换标签
  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const direction = e.deltaY > 0 ? 1 : -1;
      const idx = tabs.findIndex(t => t.id === activeId);
      const newIdx = (idx + direction + tabs.length) % tabs.length;
      onSelect(tabs[newIdx].id);
    }
  }, [tabs, activeId, onSelect]);
  // 拖拽排序状态
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // 拖拽排序处理
  const handleDragStart = (e: React.DragEvent, index: number) => {
    setDragIndex(index);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverIndex(index);
  };

  const handleDrop = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (dragIndex !== null && dragIndex !== index) {
      onReorder?.(dragIndex, index);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const handleDragEnd = () => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  // 右键菜单处理
  const handleContextMenu = (e: React.MouseEvent, tabId: string) => {
    e.preventDefault();
    // 键盘唤起的 contextmenu 坐标是 0,0，直接钉在屏幕上会把菜单甩到左上角；落到当前标签下方
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const keyboard = !e.clientX && !e.clientY;
    setContextMenu({ x: keyboard ? rect.left : e.clientX, y: keyboard ? rect.bottom : e.clientY, tabId });
  };

  // 点击外部关闭右键菜单
  useEffect(() => {
    if (!contextMenu) return;
    const handler = () => setContextMenu(null);
    window.addEventListener('click', handler);
    return () => window.removeEventListener('click', handler);
  }, [contextMenu]);

  if (tabs.length === 0) return null;

  return (
    <div className="tabs-bar" onWheel={handleWheel}>
      <div className="tabs-list" role="tablist" ref={tabListRef}>
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeId;
          const isSplitTab = tab.id === splitId;
          const isHovered = hoveredTab === tab.id;
          const isPinned = !!pinnedIds?.has(tab.id);
          return (
            <div
              key={tab.id}
              className={`tab-item ${isActive ? 'active' : ''} ${isSplitTab ? 'split' : ''} ${isPinned ? 'pinned' : ''} ${dragIndex === index ? 'dragging' : ''} ${dragOverIndex === index && dragIndex !== null && dragIndex < index ? 'drag-over-right' : ''} ${dragOverIndex === index && dragIndex !== null && dragIndex > index ? 'drag-over-left' : ''} ${isHovered ? 'hovered' : ''}`}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
              onContextMenu={(e) => handleContextMenu(e, tab.id)}
              onMouseEnter={() => setHoveredTab(tab.id)}
              onMouseLeave={() => setHoveredTab(null)}
              onAuxClick={(e) => {
                // 中键点击：在分屏中打开
                if (e.button === 1) {
                  e.preventDefault();
                  onOpenInSplit(tab.id);
                }
              }}
              title={tab.filePath || tab.title}
              draggable={!isPinned}
              onDragStart={(e) => handleDragStart(e, index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDrop={(e) => handleDrop(e, index)}
              onDragEnd={handleDragEnd}
            >
              {isPinned ? <Pin size={11} className="tab-icon tab-pin-icon" /> : <FileText size={12} className="tab-icon" />}
              <span className="tab-title">{displayTitles[index] || '未命名'}</span>
              {tab.isDirty && <span className="tab-dirty" title="未保存">●</span>}
              {!isPinned && (
                <button
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClose(tab.id);
                  }}
                  title={modKeys('关闭 (Cmd+W)')}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        className={`tab-split-btn ${isSplit ? 'active' : ''}`}
        onClick={onToggleSplit}
        title={modKeys(isSplit ? '关闭分屏 (Cmd+\\)' : '水平分屏 (Cmd+\\)')}
      >
        <SplitSquareHorizontal size={14} />
      </button>

      {/* 右键菜单 */}
      {contextMenu && (
        <div ref={menuRef} className="tab-context-menu" role="menu" style={{ left: menuPos.left, top: menuPos.top }}>
          <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onClose(contextMenu.tabId); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onClose(contextMenu.tabId); setContextMenu(null); } }}>关闭标签</div>
          <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onCloseOthers?.(contextMenu.tabId); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onCloseOthers?.(contextMenu.tabId); setContextMenu(null); } }}>关闭其他标签</div>
          <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onCloseToRight?.(contextMenu.tabId); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onCloseToRight?.(contextMenu.tabId); setContextMenu(null); } }}>关闭右侧标签</div>
          <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onCloseAll?.(); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onCloseAll?.(); setContextMenu(null); } }}>关闭全部标签</div>
          <div className="tab-context-separator" />
          {pinnedIds?.has(contextMenu.tabId) ? (
            <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onTogglePin?.(contextMenu.tabId); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onTogglePin?.(contextMenu.tabId); setContextMenu(null); } }}><PinOff size={12} /> 取消固定</div>
          ) : (
            <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onTogglePin?.(contextMenu.tabId); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onTogglePin?.(contextMenu.tabId); setContextMenu(null); } }}><Pin size={12} /> 固定标签页</div>
          )}
          <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { onReopenClosed?.(); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { onReopenClosed?.(); setContextMenu(null); } }}>重新打开已关闭的标签页</div>
          <div className="tab-context-separator" />
          <div className="tab-context-item" role="menuitem" tabIndex={0} onClick={() => { copyTabPath(contextMenu.tabId); setContextMenu(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { copyTabPath(contextMenu.tabId); setContextMenu(null); } }}>复制文件路径</div>
        </div>
      )}
    </div>
  );
});