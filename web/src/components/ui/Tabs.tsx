import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";

export interface TabItem<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface AnimatedTabsProps<T extends string> {
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: "underline" | "pill";
  size?: "sm" | "md";
  ariaLabel?: string;
  idPrefix?: string;
  className?: string;
}

export function AnimatedTabs<T extends string>({
  items,
  value,
  onChange,
  variant = "pill",
  size = "sm",
  ariaLabel,
  idPrefix,
  className,
}: AnimatedTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState({
    left: 0,
    width: 0,
    ready: false,
    animate: false,
  });

  const updateIndicator = useCallback(
    (shouldAnimate = true) => {
      const el = itemRefs.current[value];
      if (!el) return;
      const nextLeft = variant === "underline" ? el.offsetLeft + 8 : el.offsetLeft;
      const nextWidth =
        variant === "underline" ? Math.max(el.offsetWidth - 16, 16) : el.offsetWidth;
      setIndicator((prev) => ({
        left: nextLeft,
        width: nextWidth,
        ready: true,
        animate: prev.ready && shouldAnimate,
      }));
    },
    [value, variant],
  );

  useLayoutEffect(() => {
    updateIndicator(true);
  }, [updateIndicator, items.length]);

  useEffect(() => {
    const container = containerRef.current;
    const onResize = () => updateIndicator(false);
    if (!container || typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }
    const ro = new ResizeObserver(onResize);
    ro.observe(container);
    window.addEventListener("resize", onResize);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [updateIndicator]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = items.findIndex((item) => item.value === value);
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % items.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + items.length) % items.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = items.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextItem = items[nextIdx];
      onChange(nextItem.value);
      itemRefs.current[nextItem.value]?.focus();
    }
  };

  if (variant === "underline") {
    return (
      <div
        ref={containerRef}
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        className={cn(
          "no-scrollbar relative flex items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-[var(--border)]",
          className,
        )}
      >
        {items.map((item) => {
          const active = item.value === value;
          return (
            <button
              key={item.value}
              ref={(el) => {
                itemRefs.current[item.value] = el;
              }}
              id={idPrefix ? `${idPrefix}-tab-${item.value}` : undefined}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={idPrefix ? `${idPrefix}-panel-${item.value}` : undefined}
              tabIndex={active ? 0 : -1}
              onClick={() => onChange(item.value)}
              className={cn(
                "inline-flex shrink-0 items-center gap-2 px-3.5 text-sm font-medium whitespace-nowrap transition-colors duration-150",
                size === "md" ? "min-h-[44px]" : "min-h-[44px] sm:min-h-[40px]",
                active
                  ? "text-[var(--fg)]"
                  : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
              )}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
        {indicator.ready && (
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute bottom-0 left-0 h-[2px] rounded-full bg-[var(--accent)]",
              indicator.animate && "tab-indicator",
            )}
            style={{
              width: `${indicator.width}px`,
              transform: `translateX(${indicator.left}px)`,
            }}
          />
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        "relative inline-flex items-center gap-0.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-1 text-xs dark:bg-[var(--bg)]",
        className,
      )}
    >
      {indicator.ready && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute bottom-1 top-1 left-0 rounded-md bg-[var(--surface)] shadow-sm ring-1 ring-[var(--border-strong)]/40 dark:bg-[var(--surface-elevated)] dark:ring-[var(--border)]",
            indicator.animate && "tab-indicator",
          )}
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
        />
      )}
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              itemRefs.current[item.value] = el;
            }}
            id={idPrefix ? `${idPrefix}-tab-${item.value}` : undefined}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={idPrefix ? `${idPrefix}-panel-${item.value}` : undefined}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.value)}
            className={cn(
              "relative z-10 inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 font-medium whitespace-nowrap transition-colors duration-150",
              size === "md" ? "min-h-[36px] text-sm" : "min-h-[30px] text-xs",
              active
                ? "text-[var(--fg)]"
                : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
            )}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
