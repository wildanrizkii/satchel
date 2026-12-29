import { ChevronDown, Loader2, LogOut, Monitor, Moon, Sun, SunMoon } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import type { ThemePreference } from "../../lib/theme";
import { Avatar } from "./Avatar";
import { Badge } from "./Badge";
import styles from "./user-menu.module.css";

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: ReactNode }> = [
  { value: "light", label: "Light", icon: <Sun className="h-3.5 w-3.5" aria-hidden="true" /> },
  { value: "dark", label: "Dark", icon: <Moon className="h-3.5 w-3.5" aria-hidden="true" /> },
  { value: "system", label: "System", icon: <Monitor className="h-3.5 w-3.5" aria-hidden="true" /> },
];

export interface UserMenuUser {
  name: string;
  username: string;
  email?: string | null;
  roleLabel?: string;
  roleVariant?: "accent" | "neutral";
}

export interface UserMenuItem {
  label: string;
  icon?: ReactNode;
  onSelect?: () => void;
}

export interface UserMenuProps {
  user: UserMenuUser;
  theme?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
  showTheme?: boolean;
  items?: UserMenuItem[];
  onSignOut?: () => void | Promise<unknown>;
  isSigningOut?: boolean;
  align?: "start" | "center" | "end";
  showName?: boolean;
  ref?: Ref<HTMLButtonElement>;
  className?: string;
}

type Highlight = { top: number; height: number; tone?: string; glide: boolean };
type OpenReason = "first" | "last" | "pointer" | null;

const COMPACT_QUERY = "(max-width: 639px)";
const subscribeCompact = (change: () => void) => {
  const query = window.matchMedia(COMPACT_QUERY);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};
const compactSnapshot = () => window.matchMedia(COMPACT_QUERY).matches;
const subscribeNothing = () => () => {};

function getStops(root: HTMLElement | null) {
  return Array.from(root?.querySelectorAll<HTMLElement>("[data-stop]") ?? []);
}

function focusStop(stop: HTMLElement | undefined) {
  if (!stop) return;
  const target =
    stop.dataset.stop === "group"
      ? (stop.querySelector<HTMLElement>('[aria-checked="true"]') ??
        stop.querySelector<HTMLElement>("button"))
      : stop;
  target?.focus({ preventScroll: true });
}

function SegmentedTheme({
  value,
  onChange,
}: {
  value: ThemePreference;
  onChange: (value: ThemePreference) => void;
}) {
  const index = Math.max(
    0,
    THEME_OPTIONS.findIndex((option) => option.value === value),
  );
  return (
    <div className={styles.row} data-stop="group" data-label="Theme">
      <span className={styles.icon} aria-hidden="true">
        <SunMoon className="h-4 w-4" aria-hidden="true" />
      </span>
      <span className={styles.rowLabel} aria-hidden="true">
        Theme
      </span>
      <div
        className={styles.segments}
        role="group"
        aria-label="Theme"
        style={{ "--index": index, "--count": THEME_OPTIONS.length } as CSSProperties}
      >
        <span className={styles.thumb} aria-hidden="true" />
        {THEME_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="menuitemradio"
            tabIndex={-1}
            aria-checked={option.value === value}
            aria-label={option.label}
            title={option.label}
            className={styles.segment}
            onClick={() => onChange(option.value)}
          >
            {option.icon}
          </button>
        ))}
      </div>
    </div>
  );
}

export function UserMenu({
  user,
  theme = "system",
  onThemeChange,
  showTheme = true,
  items = [],
  onSignOut,
  isSigningOut = false,
  align = "end",
  showName = false,
  ref,
  className,
}: UserMenuProps) {
  const id = useId();
  const menuId = `${id}-menu`;
  const triggerId = `${id}-trigger`;
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const sheet = useSyncExternalStore(subscribeCompact, compactSnapshot, () => false) && hydrated;

  const [open, setOpenState] = useState(false);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const pointerMove = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const reason = useRef<OpenReason>(null);
  const typed = useRef({ text: "", timer: 0 });

  useEffect(() => {
    const current = typed.current;
    return () => window.clearTimeout(current.timer);
  }, []);

  function setTriggerRef(node: HTMLButtonElement | null) {
    triggerRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) (ref as { current: HTMLButtonElement | null }).current = node;
  }

  function setOpen(next: boolean, why: OpenReason = null) {
    reason.current = next ? why : null;
    setHighlight(null);
    setOpenState(next);
  }

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    const why = reason.current;
    reason.current = null;
    if (!why) return;
    const frame = requestAnimationFrame(() => {
      const stops = getStops(listRef.current);
      if (why === "first") focusStop(stops[0]);
      else if (why === "last") focusStop(stops.at(-1));
      else surfaceRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, sheet]);

  useLayoutEffect(() => {
    if (!open || sheet) return;
    const place = () => {
      const panel = surfaceRef.current;
      const trigger = triggerRef.current;
      if (!panel || !trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const wanted =
        align === "start"
          ? rect.left
          : align === "center"
            ? rect.left + rect.width / 2 - width / 2
            : rect.right - width;
      const left = Math.min(Math.max(12, wanted), window.innerWidth - width - 12);
      const below = rect.bottom + 8;
      const top =
        below + height > window.innerHeight - 12 && rect.top - 8 - height > 12
          ? rect.top - 8 - height
          : below;
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      const faceCenter = rect.left + Math.min(rect.width, 40) / 2;
      const originX = align === "end" && rect.width > 40 ? rect.right - 20 - left : faceCenter - left;
      panel.style.setProperty("--origin-x", `${Math.min(Math.max(0, originX), width)}px`);
      panel.style.setProperty("--origin-y", top < rect.top ? `${height}px` : "0px");
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, sheet, align]);

  useEffect(() => {
    if (!open || sheet) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (surfaceRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, sheet]);

  useEffect(() => {
    if (!open || !sheet) return;
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = previous;
    };
  }, [open, sheet]);

  function onListFocus(event: FocusEvent<HTMLDivElement>) {
    const stop =
      event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-stop]") : null;
    if (!stop) {
      setHighlight(null);
      return;
    }
    setHighlight((current) => ({
      top: stop.offsetTop,
      height: stop.offsetHeight,
      tone: stop.dataset.tone,
      glide: current !== null && pointerMove.current,
    }));
  }

  function onItemPointerMove(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === "touch") return;
    pointerMove.current = true;
    if (document.activeElement !== event.currentTarget) {
      event.currentTarget.focus({ preventScroll: true });
    }
  }

  function onListPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch" || !highlight) return;
    const group =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-stop="group"]')
        : null;
    if (!group || group.contains(document.activeElement)) return;
    setHighlight(null);
    surfaceRef.current?.focus({ preventScroll: true });
  }

  function onListPointerLeave(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") return;
    setHighlight(null);
    surfaceRef.current?.focus({ preventScroll: true });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    pointerMove.current = false;
    const stops = getStops(listRef.current);
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const current = active?.closest<HTMLElement>("[data-stop]") ?? null;
    const index = current ? stops.indexOf(current) : -1;
    const step = (to: HTMLElement | undefined) => {
      event.preventDefault();
      focusStop(to);
    };
    switch (event.key) {
      case "ArrowDown":
        return step(stops[(index + 1) % stops.length]);
      case "ArrowUp":
        return step(stops[index <= 0 ? stops.length - 1 : index - 1]);
      case "Home":
        return step(stops[0]);
      case "End":
        return step(stops.at(-1));
      case "Escape":
      case "Tab":
        event.preventDefault();
        return close(true);
      case "ArrowLeft":
      case "ArrowRight": {
        if (current?.dataset.stop !== "group") return;
        event.preventDefault();
        const segments = Array.from(
          current.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
        );
        const at = Math.max(
          0,
          segments.findIndex((segment) => segment.getAttribute("aria-checked") === "true"),
        );
        const next =
          segments[(at + (event.key === "ArrowRight" ? 1 : -1) + segments.length) % segments.length];
        next?.focus({ preventScroll: true });
        next?.click();
        return;
      }
    }
    if (
      event.key.length !== 1 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.key === " "
    ) {
      return;
    }
    const memory = typed.current;
    window.clearTimeout(memory.timer);
    memory.text += event.key.toLowerCase();
    memory.timer = window.setTimeout(() => {
      memory.text = "";
    }, 500);
    const ordered = [...stops.slice(index + 1), ...stops.slice(0, index + 1)];
    const search =
      memory.text.length > 1 && current?.dataset.label?.toLowerCase().startsWith(memory.text)
        ? [current]
        : ordered;
    const match = search.find((stop) => stop.dataset.label?.toLowerCase().startsWith(memory.text));
    if (match) step(match);
  }

  function onTriggerClick(event: MouseEvent<HTMLButtonElement>) {
    if (open) {
      close(false);
      return;
    }
    setOpen(true, event.detail === 0 ? "first" : "pointer");
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true, event.key === "ArrowDown" ? "first" : "last");
  }

  const secondaryLine = user.email ? user.email : `@${user.username}`;
  const menuProps = { id: menuId, role: "menu" as const, "aria-labelledby": triggerId, tabIndex: -1, onKeyDown };

  const content = (
    <>
      <div className={styles.header}>
        <Avatar displayName={user.name} username={user.username} size="md" />
        <div className={styles.identity}>
          <div className={styles.nameRow}>
            <span className={styles.name}>{user.name}</span>
            {user.roleLabel && (
              <Badge variant={user.roleVariant ?? "neutral"}>{user.roleLabel}</Badge>
            )}
          </div>
          <span className={styles.sub} title={secondaryLine}>
            {secondaryLine}
          </span>
        </div>
      </div>

      <div
        ref={listRef}
        className={styles.list}
        onFocus={onListFocus}
        onPointerMove={onListPointerMove}
        onPointerLeave={onListPointerLeave}
      >
        <span
          className={styles.highlight}
          data-tone={highlight?.tone}
          data-glide={highlight?.glide || undefined}
          aria-hidden="true"
          style={
            highlight
              ? {
                  transform: `translateY(${highlight.top}px)`,
                  height: `${highlight.height}px`,
                  opacity: 1,
                }
              : { opacity: 0 }
          }
        />

        {items.length > 0 && (
          <>
            <div className={styles.separator} role="separator" />
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={styles.item}
                data-stop="item"
                data-label={item.label}
                onPointerMove={onItemPointerMove}
                onClick={() => {
                  close(true);
                  item.onSelect?.();
                }}
              >
                {item.icon && (
                  <span className={styles.icon} aria-hidden="true">
                    {item.icon}
                  </span>
                )}
                <span className={styles.itemLabel}>{item.label}</span>
              </button>
            ))}
          </>
        )}

        {showTheme && onThemeChange && (
          <>
            <div className={styles.separator} role="separator" />
            <SegmentedTheme value={theme} onChange={onThemeChange} />
          </>
        )}

        <div className={styles.separator} role="separator" />
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          disabled={isSigningOut}
          aria-busy={isSigningOut || undefined}
          className={styles.item}
          data-stop="item"
          data-tone="danger"
          data-label="Sign out"
          onPointerMove={onItemPointerMove}
          onClick={() => {
            if (!isSigningOut) {
              close(false);
              void onSignOut?.();
            }
          }}
        >
          <span className={styles.icon} aria-hidden="true">
            {isSigningOut ? (
              <Loader2 className={`h-4 w-4 ${styles.spinner}`} aria-hidden="true" />
            ) : (
              <LogOut className="h-4 w-4" aria-hidden="true" />
            )}
          </span>
          <span className={styles.itemLabel}>{isSigningOut ? "Signing out..." : "Sign out"}</span>
        </button>
      </div>
    </>
  );

  const overlay = open ? (
    sheet ? (
      <>
        <div className={styles.scrim} aria-hidden="true" onClick={() => close(true)} />
        <div
          ref={surfaceRef}
          {...menuProps}
          aria-modal="true"
          className={`${styles.panel} ${styles.sheet}`}
        >
          <span className={styles.handle} aria-hidden="true" />
          {content}
        </div>
      </>
    ) : (
      <div
        ref={surfaceRef}
        {...menuProps}
        data-align={align}
        className={styles.panel}
      >
        {content}
      </div>
    )
  ) : null;

  return (
    <span className={styles.root}>
      <button
        ref={setTriggerRef}
        id={triggerId}
        type="button"
        className={[styles.trigger, className].filter(Boolean).join(" ")}
        data-state={open ? "open" : "closed"}
        data-name={showName || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Account menu for ${user.name}`}
        onClick={onTriggerClick}
        onKeyDown={onTriggerKeyDown}
      >
        <Avatar displayName={user.name} username={user.username} size="sm" />
        {showName && (
          <>
            <span className={styles.triggerName}>{user.name}</span>
            <ChevronDown className={`h-4 w-4 ${styles.chevron}`} aria-hidden="true" />
          </>
        )}
      </button>
      {hydrated ? createPortal(overlay, document.body) : null}
    </span>
  );
}

export default UserMenu;
