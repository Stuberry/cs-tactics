import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import './VirtualList.css';

export interface VirtualListHandle { scrollToIndex: (i: number, align?: 'start' | 'nearest') => void }

export interface VirtualListProps {
  count: number;
  rowHeight: number;
  height: number | string;
  renderRow: (index: number) => ReactNode;
  ref?: Ref<VirtualListHandle> | undefined;
  label?: string | undefined;
  rowKey?: ((index: number) => string) | undefined;
  role?: 'list' | 'listbox' | undefined;
  /** A sheet can unmount its list while showing a card. Keep this outside the sheet. */
  scrollMemory?: { current: number } | undefined;
}

const OVERSCAN = 5, BLOCK = 4;

export function VirtualList({ count, rowHeight, height, renderRow, ref, label, rowKey, role = 'list', scrollMemory }: VirtualListProps) {
  const box = useRef<HTMLDivElement>(null);
  const stride = rowHeight * BLOCK;
  const [block, setBlock] = useState(() => Math.floor((scrollMemory?.current ?? 0) / stride));
  const [viewH, setViewH] = useState(typeof height === 'number' ? height : 480);
  const current = useRef(block);
  function readScroll(el: HTMLDivElement) {
    if (scrollMemory) scrollMemory.current = el.scrollTop;
    const next = Math.floor(el.scrollTop / stride);
    if (current.current !== next) {
      current.current = next;
      setBlock(next);
    }
  }
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (scrollMemory) el.scrollTop = scrollMemory.current;
    const measure = () => {
      setViewH(el.clientHeight);
      readScroll(el);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [height, rowHeight, scrollMemory]); // eslint-disable-line react-hooks/exhaustive-deps
  useImperativeHandle(ref, () => ({
    scrollToIndex(i, align = 'nearest') {
      const el = box.current;
      if (!el) return;
      const y = i * rowHeight;
      if (align === 'start' || y < el.scrollTop) el.scrollTop = y;
      else if (y + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + rowHeight - el.clientHeight;
      readScroll(el);
    },
  }), [rowHeight, scrollMemory]);
  // Scroll natively within a block. The extra block ahead keeps a fast swipe covered.
  const visible = Math.ceil(viewH / rowHeight);
  const start = Math.min(block * BLOCK, Math.max(0, count - visible));
  const first = Math.max(0, start - OVERSCAN);
  const last = Math.min(count, start + visible + OVERSCAN + BLOCK);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) {
    rows.push(<div key={rowKey?.(i) ?? i} className="virtual-list-row" style={{ height: rowHeight, top: i * rowHeight }}>{renderRow(i)}</div>);
  }
  return (
    <div ref={box} className="virtual-list" role={role} aria-label={label} style={{ height }} onScroll={e => readScroll(e.currentTarget)}>
      <div className="virtual-list-inner" style={{ height: count * rowHeight }}>{rows}</div>
    </div>
  );
}
