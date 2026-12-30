import { useEffect, useRef } from 'react';
import type { LucideIcon } from 'lucide-react';

export interface AppMenuItem {
  id: string;
  label: string;
  /** 已经过 modKeys 平台化格式化的快捷键文案 */
  shortcut?: string;
  icon?: LucideIcon;
  action: () => void;
  /** 分隔行：只有 id，不渲染按钮 */
  sep?: boolean;
  disabled?: boolean;
}

export interface AppMenuGroup {
  label?: string;
  items: AppMenuItem[];
}

interface AppMenuProps {
  groups: AppMenuGroup[];
  /** 锚点坐标（视口系），菜单位于锚点右下方 */
  anchor: { top: number; left: number };
  onClose: () => void;
}

/**
 * 应用菜单（☰）：一屏平铺 + 图标 + 快捷键（openidea 风格）。
 * 原生菜单仍挂在窗口上只为驱动快捷键（Cmd+S…），可见入口全在这份 HTML 菜单。
 */
export function AppMenu({ groups, anchor, onClose }: AppMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', close, true);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close, true);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);

  return (
    <div className="app-menu" ref={ref} role="menu" style={{ top: anchor.top, left: anchor.left }}>
      {groups.map((group, gi) => (
        <div key={group.label || gi} className="app-menu-group">
          {group.label && <div className="app-menu-group-label">{group.label}</div>}
          {group.items.map(item =>
            item.sep ? (
              <div key={`${gi}-${item.id}`} className="app-menu-sep" />
            ) : (
              <button
                key={item.id}
                className="app-menu-item"
                disabled={item.disabled}
                role="menuitem"
                onClick={() => {
                  if (item.disabled) return;
                  item.action();
                  onClose();
                }}
              >
                {item.icon && <item.icon size={14} className="app-menu-item-icon" />}
                <span className="app-menu-item-label">{item.label}</span>
                {item.shortcut && <span className="app-menu-item-shortcut">{item.shortcut}</span>}
              </button>
            )
          )}
        </div>
      ))}
    </div>
  );
}
