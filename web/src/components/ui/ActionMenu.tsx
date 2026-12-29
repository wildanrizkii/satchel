import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/utils";

export interface ActionMenuItem {
  key: string;
  label: string;
  Icon?: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ActionMenuProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  ariaLabel: string;
  items: ActionMenuItem[];
  onClose: (restoreFocus?: boolean) => void;
  align?: "end" | "start";
  className?: string;
}

const VIEWPORT_PADDING = 8;
const TRIGGER_GAP = 4;

export function ActionMenu({
  open,
  anchorEl,
  ariaLabel,
  items,
  onClose,
  align = "end",
  className,
}: ActionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: -9999,
    left: -9999,
    ready: false,
  });

  const reposition = useCallback(() => {
    if (!anchorEl || !menuRef.current) return;
    const triggerRect = anchorEl.getBoundingClientRect();
    const menuRect = menuRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = align === "end" ? triggerRect.right - menuRect.width : triggerRect.left;
    left = Math.max(VIEWPORT_PADDING, Math.min(left, vw - menuRect.width - VIEWPORT_PADDING));

    const spaceBelow = vh - triggerRect.bottom - VIEWPORT_PADDING - TRIGGER_GAP;
    const spaceAbove = triggerRect.top - VIEWPORT_PADDING - TRIGGER_GAP;
    let top: number;
    if (spaceBelow >= menuRect.height || spaceBelow >= spaceAbove) {
      top = Math.min(triggerRect.bottom + TRIGGER_GAP, vh - menuRect.height - VIEWPORT_PADDING);
    } else {
      top = Math.max(VIEWPORT_PADDING, triggerRect.top - menuRect.height - TRIGGER_GAP);
    }
    top = Math.max(VIEWPORT_PADDING, top);

    setCoords({ top, left, ready: true });
  }, [anchorEl, align]);

  useLayoutEffect(() => {
    if (!open || !anchorEl) {
      setCoords({ top: -9999, left: -9999, ready: false });
      return;
    }
    reposition();
  }, [open, anchorEl, items.length, reposition]);

  useEffect(() => {
    if (!open || !anchorEl) return;

    const rafId = window.requestAnimationFrame(() => {
      const firstEnabled = itemRefs.current.find((el) => el && !el.disabled);
      firstEnabled?.focus();
    });

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !anchorEl.contains(target)) {
        onClose(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose(true);
      }
    };
    const onScrollOrResize = () => onClose(false);

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, anchorEl, onClose]);

  if (!open || !anchorEl || typeof document === "undefined") {
    return null;
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const enabled = itemRefs.current.filter(
      (el): el is HTMLButtonElement => el !== null && !el.disabled,
    );
    if (enabled.length === 0) return;
    const idx = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      enabled[(idx + 1) % enabled.length].focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      enabled[(idx - 1 + enabled.length) % enabled.length].focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      enabled[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      enabled[enabled.length - 1].focus();
    } else if (event.key === "Tab") {
      onClose(false);
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      style={{
        position: "fixed",
        top: coords.top,
        left: coords.left,
        visibility: coords.ready ? "visible" : "hidden",
      }}
      className={cn(
        "z-[70] w-52 max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-popover)]",
        className,
      )}
    >
      {items.map((item, idx) => {
        const Icon = item.Icon;
        return (
          <button
            key={item.key}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onClose(false);
              item.onSelect();
            }}
            className={cn(
              "flex w-full min-h-[44px] sm:min-h-[34px] items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors focus:outline-none disabled:opacity-50",
              item.danger
                ? "text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)] focus:bg-[var(--danger-soft)]"
                : "text-[var(--fg)] hover:bg-[var(--surface-elevated)] focus:bg-[var(--surface-elevated)]",
            )}
          >
            {Icon && <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <span className="truncate">{item.label}</span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
