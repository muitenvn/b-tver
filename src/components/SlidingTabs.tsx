import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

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
}

export function SlidingTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className = '',
  bgClassName = 'bg-[#0a100d]',
  roleType = 'tablist',
}: SlidingTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lensRef = useRef<HTMLSpanElement | null>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasMountedRef = useRef(false);

  const syncLens = useCallback(
    (instant = false) => {
      const container = containerRef.current;
      const lens = lensRef.current;
      const idx = items.findIndex((item) => item.value === value);
      const activeBtn = idx >= 0 ? btnRefs.current[idx] : null;
      if (!container || !lens || !activeBtn) return;

      const x = activeBtn.offsetLeft;
      const w = activeBtn.offsetWidth;
      if (w <= 0) return;

      if (instant) {
        lens.style.transition = 'none';
      } else {
        lens.style.transition = '';
      }
      lens.style.width = `${w}px`;
      lens.style.transform = `translate3d(${x}px, 0, 0)`;
      lens.style.opacity = '1';

      if (instant) {
        // Force reflow once so subsequent changes animate smoothly
        void lens.offsetWidth;
        lens.style.transition = '';
      }
    },
    [items, value]
  );

  useLayoutEffect(() => {
    syncLens(!hasMountedRef.current);
    hasMountedRef.current = true;
  }, [syncLens]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncLens(true));
    ro.observe(container);
    return () => ro.disconnect();
  }, [syncLens]);

  const handleSelect = (nextValue: T, nextIndex: number) => {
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

  const lensInsetClass = size === 'sm' ? 'top-[3px] bottom-[3px]' : size === 'nav' ? 'top-[5px] bottom-[5px]' : 'top-1 bottom-1';

  return (
    <div
      ref={containerRef}
      role={roleType === 'tablist' ? 'tablist' : roleType === 'group' ? 'group' : undefined}
      aria-label={ariaLabel}
      className={`relative inline-flex w-full items-stretch rounded-full border border-[#263a30] ${bgClassName} ${padClass} ${className}`}
    >
      <span
        ref={lensRef}
        aria-hidden="true"
        className={`tc-lens pointer-events-none absolute left-0 ${lensInsetClass} rounded-full opacity-0`}
      />
      {items.map((item, idx) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              btnRefs.current[idx] = el;
            }}
            type="button"
            role={roleType === 'tablist' ? 'tab' : undefined}
            aria-selected={roleType === 'tablist' ? active : undefined}
            aria-pressed={roleType === 'group' ? active : undefined}
            aria-current={roleType === 'navigation' && active ? 'page' : undefined}
            aria-label={item.ariaLabel}
            title={item.title}
            onClick={() => handleSelect(item.value, idx)}
            className={`relative z-10 flex flex-1 cursor-pointer items-center justify-center rounded-full font-medium transition-colors duration-200 active:scale-[0.97] ${btnHeightClass} ${
              active ? 'font-semibold text-[#8fe388]' : 'text-[#93ac9f] hover:text-[#edf6f0]'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
