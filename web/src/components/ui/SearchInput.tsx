import { Clock, LoaderCircle, Search, X } from "lucide-react";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import { cn } from "../../lib/utils";
import styles from "./search-input.module.css";

const noSubscribe = () => () => {};

function useIsMac() {
  return useSyncExternalStore(
    noSubscribe,
    () => /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent),
    () => false,
  );
}

function useOnePress(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let last = { on: null as Element | null, here: false, at: 0, x: 0, y: 0 };
    const press = (e: globalThis.MouseEvent) => {
      if (!e.detail || !e.isTrusted) return;
      const el = e.target as Element;
      const here = Boolean(root.current?.contains(el));
      const { on, at, x, y } = last;
      const quick = e.timeStamp - at < 500 && Math.hypot(e.clientX - x, e.clientY - y) < 20;
      if (
        on &&
        (here || last.here) &&
        quick &&
        !on.contains(el) &&
        !on.contains(document.elementFromPoint(x, y))
      ) {
        e.preventDefault();
        e.stopPropagation();
      } else if (e.type === "click") {
        last = {
          on: el.closest("a, button, input, label, [role]") ?? el,
          here,
          at: e.timeStamp,
          x: e.clientX,
          y: e.clientY,
        };
      }
    };
    let enter = { on: null as Element | null, here: false };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const el = e.target as Element;
      const here = Boolean(root.current?.contains(el));
      if (!e.repeat) enter = { on: el, here };
      else if ((here || enter.here) && !(el === enter.on && el.tagName === "TEXTAREA")) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const off = new AbortController();
    const opts = { capture: true, signal: off.signal };
    window.addEventListener("mousedown", press, opts);
    window.addEventListener("click", press, opts);
    window.addEventListener("keydown", key, opts);
    return () => {
      window.setTimeout(() => off.abort(), 500);
    };
  }, [root]);
}

export type SearchInputSize = "sm" | "md" | "lg";

export interface SearchInputHandle {
  focus: () => void;
  setOpen: (open: boolean) => void;
  setActive: (index: number) => void;
}

export interface SearchInputProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onSearch?: (query: string) => void;
  onClear?: () => void;
  recent?: string[];
  defaultRecent?: string[];
  onRecentChange?: (recent: string[]) => void;
  maxRecent?: number;
  controls?: string;
  loading?: boolean;
  shortcut?: string | false;
  placeholder?: string;
  size?: SearchInputSize;
  disabled?: boolean;
  recentLabel?: string;
  ref?: Ref<SearchInputHandle>;
  name?: string;
  id?: string;
  "aria-label"?: string;
  className?: string;
}

const SIZES: Record<SearchInputSize, { field: string; text: string; icon: number; kbd: string }> = {
  sm: {
    field: "h-10 sm:h-[34px] sm:min-h-[34px] gap-2 rounded-[10px] pl-3 pr-2 sm:pl-2.5 sm:pr-1.5",
    text: "text-[13px] leading-5",
    icon: 15,
    kbd: "h-5 text-[11px]",
  },
  md: {
    field: "min-h-[44px] sm:min-h-[36px] sm:h-9 gap-2 rounded-[12px] pl-3 pr-2",
    text: "text-sm leading-5",
    icon: 16,
    kbd: "h-5 text-[11px]",
  },
  lg: {
    field: "min-h-[44px] sm:h-10 gap-2 rounded-[12px] pl-3 pr-2",
    text: "text-[15px] leading-[22px]",
    icon: 18,
    kbd: "h-6 text-[12px]",
  },
};

function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-medium text-[var(--fg)]">
        {text.slice(at, at + query.length)}
      </mark>
      {text.slice(at + query.length)}
    </>
  );
}

export function SearchInput({
  value,
  defaultValue = "",
  onValueChange,
  onSearch,
  onClear,
  recent,
  defaultRecent = [],
  onRecentChange,
  maxRecent = 5,
  controls,
  loading = false,
  shortcut = "k",
  placeholder = "Search files...",
  size = "sm",
  disabled = false,
  recentLabel = "Recent searches",
  ref,
  name,
  id,
  "aria-label": ariaLabel = "Search files",
  className,
}: SearchInputProps) {
  const uid = useId();
  const inputId = id ?? `${uid}-input`;
  const listId = `${uid}-list`;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useOnePress(rootRef);
  const isMac = useIsMac();
  const s = SIZES[size];

  const [ownQuery, setOwnQuery] = useState(defaultValue);
  const query = value ?? ownQuery;
  const [ownRecent, setOwnRecent] = useState(defaultRecent);
  const list = recent ?? ownRecent;
  const [open, setOpenRaw] = useState(false);
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const q = query.trim().toLowerCase();
  const rows =
    maxRecent > 0
      ? list
          .filter((r) => !q || (r.toLowerCase().includes(q) && r.toLowerCase() !== q))
          .slice(0, maxRecent)
      : [];
  const showList = open && rows.length > 0 && !disabled;
  const hot = active >= 0 && active < rows.length ? active : -1;

  const setOpen = (next: boolean) => {
    setOpenRaw(next);
    if (!next) setActive(-1);
  };

  const setQuery = (next: string) => {
    if (value === undefined) setOwnQuery(next);
    onValueChange?.(next);
  };

  const setRecent = (next: string[]) => {
    if (recent === undefined) setOwnRecent(next);
    onRecentChange?.(next);
  };

  const submit = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) {
      onSearch?.("");
      setOpen(false);
      return;
    }
    if (trimmed !== query) setQuery(trimmed);
    if (maxRecent > 0) {
      const deduped = [
        trimmed,
        ...list.filter((r) => r.toLowerCase() !== trimmed.toLowerCase()),
      ].slice(0, Math.max(maxRecent, 1));
      setRecent(deduped);
    }
    onSearch?.(trimmed);
    setOpen(false);
  };

  const remove = (item: string) => {
    const idx = rows.indexOf(item);
    setRecent(list.filter((x) => x !== item));
    setAnnouncement(`${item} removed from ${recentLabel.toLowerCase()}`);
    if (hot >= 0) setActive(Math.min(idx, rows.length - 2));
    inputRef.current?.focus();
  };

  const clear = () => {
    setQuery("");
    setActive(-1);
    setOpenRaw(true);
    onClear?.();
    inputRef.current?.focus();
  };

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    setOpen,
    setActive: (i: number) => {
      setOpenRaw(true);
      setActive(i);
    },
  }));

  useEffect(() => {
    if (!shortcut || disabled) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === shortcut.toLowerCase()) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpenRaw(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shortcut, disabled]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const k = e.key;
    if (k === "ArrowDown" || k === "ArrowUp") {
      if (maxRecent <= 0 || rows.length === 0) return;
      e.preventDefault();
      if (!showList) {
        setOpenRaw(true);
        setActive(k === "ArrowUp" ? rows.length - 1 : 0);
        return;
      }
      const n = rows.length;
      setActive(
        hot < 0
          ? k === "ArrowDown"
            ? 0
            : n - 1
          : (hot + (k === "ArrowDown" ? 1 : -1) + n) % n,
      );
    } else if (k === "Enter") {
      e.preventDefault();
      submit(hot >= 0 ? rows[hot] : query);
    } else if (k === "Escape") {
      if (showList) {
        e.preventDefault();
        setOpen(false);
      } else if (query) {
        e.preventDefault();
        setQuery("");
        onClear?.();
      } else {
        inputRef.current?.blur();
      }
    } else if (
      k === "Delete" &&
      hot >= 0 &&
      (e.shiftKey || inputRef.current?.selectionStart === query.length)
    ) {
      e.preventDefault();
      remove(rows[hot]);
    } else if (k === "Tab") {
      setOpen(false);
    }
  };

  const showKbd = Boolean(shortcut) && !query && !focused && !disabled;
  const keyName = shortcut ? shortcut.toUpperCase() : "";

  return (
    <div ref={rootRef} role="search" className={cn(styles.root, "w-full", className)}>
      <div
        onMouseDown={(e) => {
          if (disabled || e.target === inputRef.current || (e.target as HTMLElement).closest("button")) {
            return;
          }
          e.preventDefault();
          inputRef.current?.focus();
        }}
        className={cn(styles.field, s.field, disabled && styles.disabled)}
      >
        <span aria-hidden="true" className={styles.iconSlot}>
          {loading ? (
            <span key="loading" className={styles.iconPop}>
              <LoaderCircle size={s.icon} strokeWidth={1.75} className="motion-safe:animate-spin" />
            </span>
          ) : (
            <span key="search" className={styles.iconPop}>
              <Search size={s.icon} strokeWidth={1.6} />
            </span>
          )}
        </span>

        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type="text"
          role={maxRecent > 0 ? "combobox" : "searchbox"}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          aria-label={ariaLabel}
          aria-autocomplete={maxRecent > 0 ? "list" : undefined}
          aria-expanded={maxRecent > 0 ? showList : undefined}
          aria-controls={maxRecent > 0 ? listId : controls}
          aria-activedescendant={showList && hot >= 0 ? `${uid}-option-${hot}` : undefined}
          aria-keyshortcuts={shortcut ? `${isMac ? "Meta" : "Control"}+${keyName}` : undefined}
          aria-busy={loading || undefined}
          disabled={disabled}
          placeholder={placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
            setOpenRaw(true);
          }}
          onFocus={() => {
            setFocused(true);
            setOpenRaw(true);
          }}
          onBlur={() => {
            setFocused(false);
            setOpen(false);
          }}
          onClick={() => setOpenRaw(true)}
          onKeyDown={onKeyDown}
          className={cn(
            "h-full w-full min-w-0 flex-1 bg-transparent text-[var(--fg)] outline-none focus:outline-none focus-visible:outline-none placeholder:text-[var(--fg-muted)] disabled:cursor-not-allowed",
            s.text,
          )}
        />

        {query && !disabled ? (
          <button
            key="clear"
            type="button"
            tabIndex={-1}
            aria-label="Clear search"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clear}
            className={cn(styles.clearBtn, "size-8 sm:size-6")}
          >
            <X size={15} strokeWidth={1.6} aria-hidden="true" />
          </button>
        ) : showKbd ? (
          <kbd key="kbd" aria-hidden="true" className={cn(styles.kbd, s.kbd)}>
            {isMac ? <span className="text-[12px]">⌘</span> : <span>Ctrl</span>}
            <span>{keyName}</span>
          </kbd>
        ) : null}
      </div>

      {showList && (
        <div
          onMouseDown={(e) => e.preventDefault()}
          className={styles.panel}
        >
          <div id={`${uid}-heading`} className={styles.heading}>
            {recentLabel}
          </div>
          <ul
            role="listbox"
            id={listId}
            aria-labelledby={`${uid}-heading`}
            className="flex flex-col gap-0.5"
          >
            {rows.map((item, i) => (
              <li
                key={item}
                id={`${uid}-option-${i}`}
                role="option"
                aria-selected={i === hot}
                onPointerMove={() => i !== hot && setActive(i)}
                onClick={() => submit(item)}
                className={styles.row}
              >
                <Clock
                  aria-hidden="true"
                  size={15}
                  strokeWidth={1.5}
                  className="shrink-0 text-[var(--fg-muted)]"
                />
                <span className="min-w-0 flex-1 truncate text-sm leading-5 text-[var(--fg-muted)]">
                  <Highlight text={item} query={q} />
                </span>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Remove ${item}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(item);
                  }}
                  className={styles.removeBtn}
                >
                  <X size={15} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <p className="sr-only">
            Use arrow keys to navigate, Enter to search, and Delete to remove.
          </p>
        </div>
      )}

      <span aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </div>
  );
}
