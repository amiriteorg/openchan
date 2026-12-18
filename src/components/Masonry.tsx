import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cx } from '../lib/utils';

export function Masonry<T>({
  items,
  get,
  render,
  minColWidth = 236,
  gap = 14,
  maxCols = 6,
  className,
}: {
  items: T[];
  get: (item: T) => { key: string; aspect: number };
  render: (item: T, index: number) => ReactNode;
  minColWidth?: number;
  gap?: number;
  maxCols?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() =>
    typeof window === 'undefined' ? 1160 : Math.max(280, Math.min(1200, window.innerWidth - 32)),
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setWidth(Math.round(entry.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const compact = width > 0 && width < 640;
  const effectiveGap = compact ? Math.min(gap, 8) : gap;

  const columns = useMemo(() => {
    const w = width || 1160;
    const cols = Math.max(
      compact && w >= 280 ? 2 : 1,
      Math.min(maxCols, Math.floor((w + effectiveGap) / (minColWidth + effectiveGap))),
    );
    const colW = (w - effectiveGap * (cols - 1)) / cols;
    const heights = new Array<number>(cols).fill(0);
    const buckets: { item: T; index: number }[][] = Array.from({ length: cols }, () => []);
    items.forEach((item, index) => {
      const { aspect } = get(item);
      const a = Math.min(2.6, Math.max(0.42, aspect || 1));
      let target = 0;
      for (let c = 1; c < cols; c++) {
        if (heights[c] < heights[target] - 0.5) target = c;
      }
      buckets[target].push({ item, index });
      heights[target] += colW / a + effectiveGap;
    });
    return buckets;
  }, [compact, effectiveGap, get, items, maxCols, minColWidth, width]);

  return (
    <div ref={ref} className={cx('flex w-full items-start', className)} style={{ gap: effectiveGap }}>
      {columns.map((bucket, ci) => (
        <div key={ci} className="flex min-w-0 flex-1 flex-col" style={{ gap: effectiveGap }}>
          {bucket.map(({ item, index }) => (
            <div key={get(item).key} className="w-full">
              {render(item, index)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
