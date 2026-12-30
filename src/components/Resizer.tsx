import { useEffect, useRef } from 'react';

interface ResizerProps {
  /** Current size in px */
  size: number;
  /** Called on every drag move with the proposed new size */
  onResize: (size: number) => void;
  /** 'left' = drag the right edge of a left-side panel (e.g. sidebar) */
  /** 'right' = drag the left edge of a right-side panel (e.g. outline) */
  side: 'left' | 'right';
  /** Min/max bounds in px */
  min?: number;
  max?: number;
}

/**
 * Thin vertical drag handle placed between two flex columns.
 * - side="left"   → dragging right increases size
 * - side="right"  → dragging left  increases size
 */
export const Resizer = ({ size, onResize, side, min = 160, max = 600 }: ResizerProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ x: number; size: number } | null>(null);
  // 每帧渲染的最新 props/回调都进 ref：监听器只挂一次，回调永远拿得到新值
  const stateRef = useRef({ size, onResize, side, min, max });
  stateRef.current = { size, onResize, side, min, max };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const down = (e: PointerEvent) => {
      e.preventDefault();
      dragStartRef.current = { x: e.clientX, size: stateRef.current.size };
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    };
    const move = (e: PointerEvent) => {
      const start = dragStartRef.current;
      if (!start) return;
      const s = stateRef.current;
      const dx = e.clientX - start.x;
      const delta = s.side === 'left' ? dx : -dx;
      s.onResize(Math.min(s.max, Math.max(s.min, start.size + delta)));
    };
    const up = () => {
      dragStartRef.current = null;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    // 原生监听器挂在元素自身：不走 React 事件委托——委托层在部分环境
    // （WebView2 实测）对 pointerdown 不可靠，分隔条会"看得见、拖不动"。
    el.addEventListener('pointerdown', down);
    return () => {
      el.removeEventListener('pointerdown', down);
      up();
    };
  }, []);

  return (
    <div
      ref={ref}
      className={`resizer resizer-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整面板宽度"
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
    />
  );
};
