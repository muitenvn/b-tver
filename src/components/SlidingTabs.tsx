import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

export interface SlidingTabItem<T extends string> {
  value: T;
  label: ReactNode;
  ariaLabel?: string;
  title?: string;
}

interface SlidingTabsProps<T extends string> {
  items: ReadonlyArray<SlidingTabItem<T>>;
  value: T;
  onChange: (value: T, direction: 1 | -1) => void;
  ariaLabel: string;
  size?: 'sm' | 'md' | 'nav';
  className?: string;
  bgClassName?: string;
  roleType?: 'tablist' | 'group' | 'navigation';
  frosted?: boolean;
}

interface TabMetric {
  left: number;
  width: number;
  center: number;
}

interface DragState {
  pointerId: number;
  startClientX: number;
  active: boolean;
  metrics: TabMetric[];
  baseWidth: number;
  minCenter: number;
  maxCenter: number;
  hoveredIdx: number;
  containerLeft: number;
  containerWidth: number;
  lastX: number;
  lastTs: number;
  smoothVel: number;
}

const DRAG_THRESHOLD_PX = 3;

export function SlidingTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className = '',
  bgClassName = 'bg-[#0a100d]',
  roleType = 'tablist',
  frosted = false,
}: SlidingTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLSpanElement | null>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const baseWidthRef = useRef(0);
  const hasMountedRef = useRef(false);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const cleanupWinRef = useRef<(() => void) | null>(null);
  const itemsRef = useRef(items);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);

  itemsRef.current = items;
  valueRef.current = value;
  onChangeRef.current = onChange;

  const measureMetrics = useCallback((): TabMetric[] => {
    const out: TabMetric[] = [];
    for (let i = 0; i < itemsRef.current.length; i++) {
      const btn = btnRefs.current[i];
      if (!btn) {
        out.push({ left: 0, width: 0, center: 0 });
        continue;
      }
      const left = btn.offsetLeft;
      const width = btn.offsetWidth;
      out.push({ left, width, center: left + width / 2 });
    }
    return out;
  }, []);

  const setActiveTextIdx = useCallback((activeIdx: number) => {
    for (let i = 0; i < itemsRef.current.length; i++) {
      const btn = btnRefs.current[i];
      if (btn) btn.dataset.active = i === activeIdx ? 'true' : 'false';
    }
  }, []);

  // Ghi duy nhất transform, giữ gọn trong khung thanh (không lòi mép, không sọc cắt GPU)
  const applyLensTransform = useCallback(
    (x: number, w: number, baseW: number, scaleY = 1, extraScaleX = 1, containerW = 0) => {
      const lens = lensRef.current;
      if (!lens || baseW <= 0) return;
      const finalScaleX = (w / baseW) * extraScaleX;
      const scaledW = baseW * finalScaleX;
      let centeredX = x + (w - scaledW) / 2;
      if (containerW > 0) {
        const minX = 2;
        const maxX = Math.max(minX, containerW - 4 - scaledW);
        if (centeredX < minX) centeredX = minX - (minX - centeredX) * 0.15;
        else if (centeredX > maxX) centeredX = maxX + (centeredX - maxX) * 0.15;
      }
      lens.style.transform = `translate3d(${centeredX.toFixed(1)}px, 0, 0) scale(${finalScaleX.toFixed(3)}, ${scaleY.toFixed(3)})`;
      lens.style.opacity = '1';
    },
    []
  );

  const syncLens = useCallback(
    (instant = false) => {
      if (dragRef.current?.active) return;
      const lens = lensRef.current;
      const idx = itemsRef.current.findIndex((item) => item.value === valueRef.current);
      const activeBtn = idx >= 0 ? btnRefs.current[idx] : null;
      if (!lens || !activeBtn) return;

      const metrics = measureMetrics();
      const valid = metrics.filter((m) => m.width > 0);
      if (valid.length === 0) return;

      const avgW = valid.reduce((sum, m) => sum + m.width, 0) / valid.length;
      if (instant || baseWidthRef.current <= 0 || Math.abs(baseWidthRef.current - avgW) > 1) {
        baseWidthRef.current = avgW;
        lens.style.transition = 'none';
        lens.style.width = `${avgW.toFixed(1)}px`;
        applyLensTransform(activeBtn.offsetLeft, activeBtn.offsetWidth, avgW);
        void lens.offsetWidth;
        lens.style.transition = '';
      } else {
        applyLensTransform(activeBtn.offsetLeft, activeBtn.offsetWidth, baseWidthRef.current);
      }
      setActiveTextIdx(idx);
    },
    [measureMetrics, applyLensTransform, setActiveTextIdx]
  );

  useLayoutEffect(() => {
    syncLens(!hasMountedRef.current);
    hasMountedRef.current = true;
  }, [value, items.length, syncLens]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncLens(true));
    ro.observe(container);
    return () => {
      ro.disconnect();
      cleanupWinRef.current?.();
      cleanupWinRef.current = null;
    };
  }, [syncLens]);

  const findNearestIndex = (centerX: number, metrics: TabMetric[]): number => {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < metrics.length; i++) {
      if (metrics[i].width <= 0) continue;
      const d = Math.abs(metrics[i].center - centerX);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const interpolateWidth = (centerX: number, metrics: TabMetric[]): number => {
    if (metrics.length === 0) return 0;
    if (metrics.length === 1) return metrics[0].width;
    for (let i = 0; i < metrics.length - 1; i++) {
      const a = metrics[i];
      const b = metrics[i + 1];
      if (centerX >= a.center && centerX <= b.center && b.center > a.center) {
        const t = (centerX - a.center) / (b.center - a.center);
        return a.width + (b.width - a.width) * t;
      }
    }
    return centerX < metrics[0].center ? metrics[0].width : metrics[metrics.length - 1].width;
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const container = containerRef.current;
    if (!container || itemsRef.current.length < 2) return;

    cleanupWinRef.current?.();
    cleanupWinRef.current = null;

    const metrics = measureMetrics();
    const valid = metrics.filter((m) => m.width > 0);
    if (valid.length < 2) return;

    const activeIdx = Math.max(
      0,
      itemsRef.current.findIndex((item) => item.value === valueRef.current)
    );
    const baseWidth =
      baseWidthRef.current > 0
        ? baseWidthRef.current
        : valid.reduce((sum, m) => sum + m.width, 0) / valid.length;
    const rect = container.getBoundingClientRect();

    const drag: DragState = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      active: false,
      metrics,
      baseWidth,
      minCenter: valid[0].center,
      maxCenter: valid[valid.length - 1].center,
      hoveredIdx: activeIdx,
      containerLeft: rect.left,
      containerWidth: rect.width,
      lastX: e.clientX,
      lastTs: performance.now(),
      smoothVel: 0,
    };
    dragRef.current = drag;

    container.classList.add('tc-tabs-active');
    lensRef.current?.classList.add('tc-lens-pressed');
    const activeMetric = metrics[activeIdx];
    if (activeMetric && activeMetric.width > 0) {
      applyLensTransform(
        activeMetric.left,
        activeMetric.width,
        baseWidth,
        size === 'nav' ? 1.07 : 1.05,
        1.02,
        rect.width
      );
    }

    const updatePosition = (clientX: number) => {
      const now = performance.now();
      const dt = Math.max(8, now - drag.lastTs);
      const instantVel = (clientX - drag.lastX) / dt;
      drag.smoothVel = drag.smoothVel * 0.5 + instantVel * 0.5;
      drag.lastX = clientX;
      drag.lastTs = now;

      const speed = Math.min(1.2, Math.abs(drag.smoothVel));
      const swellX = 1.02 + speed * 0.04;
      const swellY = (size === 'nav' ? 1.08 : 1.06) - speed * 0.02;

      let targetCenter = clientX - drag.containerLeft;
      if (targetCenter < drag.minCenter) {
        targetCenter = drag.minCenter - (drag.minCenter - targetCenter) * 0.14;
      } else if (targetCenter > drag.maxCenter) {
        targetCenter = drag.maxCenter + (targetCenter - drag.maxCenter) * 0.14;
      }

      const w = interpolateWidth(targetCenter, drag.metrics);
      const x = targetCenter - w / 2;
      applyLensTransform(x, w, drag.baseWidth, swellY, swellX, drag.containerWidth);

      const nearest = findNearestIndex(targetCenter, drag.metrics);
      if (nearest !== drag.hoveredIdx) {
        drag.hoveredIdx = nearest;
        setActiveTextIdx(nearest);
        try {
          navigator.vibrate?.(5);
        } catch {
          // ignore
        }
      }
    };

    let rafId = 0;
    let pendingX = e.clientX;

    const flushFrame = () => {
      rafId = 0;
      if (dragRef.current !== drag || !drag.active) return;
      updatePosition(pendingX);
    };

    const onWinMove = (ev: PointerEvent) => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        if (Math.abs(ev.clientX - drag.startClientX) < DRAG_THRESHOLD_PX) return;
        drag.active = true;
        lensRef.current?.classList.add('tc-lens-dragging');
        pendingX = ev.clientX;
        updatePosition(pendingX);
        return;
      }
      pendingX = ev.clientX;
      if (!rafId) {
        rafId = requestAnimationFrame(flushFrame);
      }
    };

    const finish = (ev: PointerEvent, cancelled: boolean) => {
      if (dragRef.current !== drag || ev.pointerId !== drag.pointerId) return;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      cleanupWinRef.current?.();
      cleanupWinRef.current = null;
      dragRef.current = null;

      container.classList.remove('tc-tabs-active');
      lensRef.current?.classList.remove('tc-lens-pressed', 'tc-lens-dragging');

      const curItems = itemsRef.current;
      const currentIdx = curItems.findIndex((item) => item.value === valueRef.current);

      if (!drag.active) {
        const curMetric = drag.metrics[currentIdx];
        if (curMetric && curMetric.width > 0) {
          applyLensTransform(curMetric.left, curMetric.width, drag.baseWidth, 1, 1);
        }
        return;
      }

      if (!cancelled) {
        // Cập nhật vị trí cuối trước khi thả để không hụt mục vừa lướt qua
        updatePosition(ev.clientX);
      }

      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);

      if (cancelled) {
        syncLens(false);
        return;
      }

      const targetIdx = drag.hoveredIdx;
      const targetMetric = drag.metrics[targetIdx];
      if (targetMetric && targetMetric.width > 0) {
        applyLensTransform(targetMetric.left, targetMetric.width, drag.baseWidth, 1, 1);
        setActiveTextIdx(targetIdx);
      }

      const nextItem = curItems[targetIdx];
      if (nextItem && targetIdx !== currentIdx) {
        const direction: 1 | -1 = targetIdx >= currentIdx ? 1 : -1;
        onChangeRef.current(nextItem.value, direction);
      }
    };

    const onWinUp = (ev: PointerEvent) => finish(ev, false);
    const onWinCancel = (ev: PointerEvent) => finish(ev, true);

    window.addEventListener('pointermove', onWinMove, { passive: true });
    window.addEventListener('pointerup', onWinUp);
    window.addEventListener('pointercancel', onWinCancel);
    cleanupWinRef.current = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('pointermove', onWinMove);
      window.removeEventListener('pointerup', onWinUp);
      window.removeEventListener('pointercancel', onWinCancel);
    };
  };

  const handleSelect = (nextValue: T, nextIndex: number) => {
    if (suppressClickRef.current) return;
    if (nextValue === value) return;
    const currentIndex = items.findIndex((item) => item.value === value);
    const direction: 1 | -1 = nextIndex >= currentIndex ? 1 : -1;
    onChange(nextValue, direction);
  };

  const padClass = size === 'sm' ? 'p-[3px]' : size === 'nav' ? 'p-[5px]' : 'p-1';
  const btnHeightClass =
    size === 'sm'
      ? 'min-h-[30px] whitespace-nowrap px-3 text-[12.5px]'
      : size === 'nav'
        ? 'min-h-[48px] flex-col gap-0.5 whitespace-nowrap px-2 text-[11.5px] lg:min-h-[40px] lg:flex-row lg:gap-2 lg:text-[13px]'
        : 'min-h-[44px] px-1.5 py-1 text-center text-[12px] leading-[1.2] whitespace-normal sm:text-[13px]';

  const lensInsetClass =
    size === 'sm'
      ? 'top-[3px] bottom-[3px]'
      : size === 'nav'
        ? 'top-[5px] bottom-[5px]'
        : 'top-1 bottom-1';

  return (
    <div
      ref={containerRef}
      role={roleType === 'tablist' ? 'tablist' : roleType === 'group' ? 'group' : undefined}
      aria-label={ariaLabel}
      onPointerDown={handlePointerDown}
      onContextMenu={(e) => e.preventDefault()}
      className={`relative inline-flex w-full touch-none select-none items-stretch rounded-full border border-[#263a30] ${bgClassName} ${padClass} ${className}`}
    >
      {frosted ? <span aria-hidden="true" className="tc-nav-backdrop" /> : null}
      <span
        ref={lensRef}
        aria-hidden="true"
        className={`tc-lens pointer-events-none left-0 ${lensInsetClass} rounded-full opacity-0`}
      />
      {items.map((item, idx) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            data-active={active ? 'true' : 'false'}
            type="button"
            role={roleType === 'tablist' ? 'tab' : undefined}
            aria-selected={roleType === 'tablist' ? active : undefined}
            aria-pressed={roleType === 'group' ? active : undefined}
            aria-current={roleType === 'navigation' && active ? 'page' : undefined}
            aria-label={item.ariaLabel}
            title={item.title}
            onClick={() => handleSelect(item.value, idx)}
            className={`tc-tab-btn relative z-10 flex flex-1 cursor-pointer items-center justify-center rounded-full font-medium ${btnHeightClass}`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
