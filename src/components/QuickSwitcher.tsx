import { useState, useEffect, useMemo, useRef } from 'react';
import { FileText, ArrowUp, ArrowDown } from 'lucide-react';

interface QuickSwitcherProps {
  files: Array<{ path: string; name: string; lastModified?: number }>;
  onSelect: (filePath: string) => void;
  onClose: () => void;
}

/** 列表渲染上限：万篇库里空查询渲染一万行 DOM 既卡也看不到底。 */
const MAX_VISIBLE = 100;

export const QuickSwitcher = ({ files, onSelect, onClose }: QuickSwitcherProps) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 阻止向下滚动到列表底部后继续滚动时触发滚动事件
  const preventScroll = useRef(false);

  // 排序 + 过滤只在 files/query 变化时算一次；不 memo 的话每次击键重渲染都全量 sort
  const filtered = useMemo(() => {
    const sorted = [...files].sort((a, b) => {
      if (a.lastModified && b.lastModified) {
        return b.lastModified - a.lastModified;
      }
      return 0;
    });
    const matched = sorted.filter(
      (f) =>
        f.name.toLowerCase().includes(query.toLowerCase()) ||
        f.path.toLowerCase().includes(query.toLowerCase()),
    );
    return matched.length > MAX_VISIBLE ? matched.slice(0, MAX_VISIBLE) : matched;
  }, [files, query]);

  useEffect(() => {
    setSelectedIndex(0);
    if (listRef.current) {
      listRef.current.scrollTop = 0;
    }
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector('.selected');
    el?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (preventScroll.current) {
        preventScroll.current = false;
        return;
      }
      setSelectedIndex((i) => Math.min(i + 1, Math.max(filtered.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (preventScroll.current) {
        preventScroll.current = false;
        return;
      }
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      if (listRef.current) {
        listRef.current.scrollTop += listRef.current.clientHeight - 40;
        preventScroll.current = true;
      }
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      if (listRef.current) {
        listRef.current.scrollTop -= listRef.current.clientHeight - 40;
        preventScroll.current = true;
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filtered[selectedIndex]) {
        onSelect(filtered[selectedIndex].path);
        onClose();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div className="modal-overlay quick-switcher-overlay" role="dialog" aria-modal="true" aria-label="快速切换" onClick={handleOverlayClick}>
      <div className="modal-box">
        <input
          ref={inputRef}
          className="modal-input"
          type="text"
          placeholder="搜索文件名…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="modal-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="modal-list-item">没有匹配的文件</div>
          ) : (
            filtered.map((file, i) => (
              <button
                key={file.path}
                className={`modal-list-item${i === selectedIndex ? ' selected' : ''}`}
                onClick={() => {
                  onSelect(file.path);
                  onClose();
                }}
              >
                <span className="modal-list-item-icon">
                  <FileText size={16} />
                </span>
                <span>{file.name}</span>
                <span className="modal-list-item-shortcut">{file.path}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
