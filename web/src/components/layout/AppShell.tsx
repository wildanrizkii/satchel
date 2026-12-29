import {
  FolderUp,
  FolderPlus,
  HardDrive,
  LogOut,
  Menu,
  Moon,
  Plus,
  Search,
  Share2,
  Shield,
  Sun,
  Trash2,
  Users,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { formatBytes } from "../../lib/format";
import type { ThemeMode } from "../../lib/theme";
import { cn } from "../../lib/utils";
import type { User } from "../../types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { SatchelLogo } from "../ui/SatchelLogo";

export type AppRouteKey = "drive" | "shared-with-me" | "shared-by-me" | "trash" | "admin";

interface NavItem {
  key: AppRouteKey;
  href: string;
  label: string;
  icon: typeof HardDrive;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { key: "drive", href: "/", label: "Drive Saya", icon: HardDrive },
  {
    key: "shared-with-me",
    href: "/shared-with-me",
    label: "Dibagikan kepada Saya",
    icon: Users,
  },
  {
    key: "shared-by-me",
    href: "/shared-by-me",
    label: "Dibagikan oleh Saya",
    icon: Share2,
  },
  { key: "trash", href: "/trash", label: "Sampah", icon: Trash2 },
  { key: "admin", href: "/admin", label: "Admin", icon: Shield, adminOnly: true },
];

export interface AppShellProps {
  user: User;
  effectiveQuotaBytes: number;
  activeRoute: AppRouteKey;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  isLoggingOut?: boolean;
  theme: ThemeMode;
  onToggleTheme: () => void;
  searchValue: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: (value: string) => void;
  onNewFolder?: () => void;
  onUploadFiles?: () => void;
  children: ReactNode;
}

function getInitials(displayName: string, username: string): string {
  const source = (displayName || username || "?").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function AppShell({
  user,
  effectiveQuotaBytes,
  activeRoute,
  onNavigate,
  onLogout,
  isLoggingOut = false,
  theme,
  onToggleTheme,
  searchValue,
  onSearchChange,
  onSearchSubmit,
  onNewFolder,
  onUploadFiles,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const newMenuRef = useRef<HTMLDivElement>(null);
  const newMenuBtnRef = useRef<HTMLButtonElement>(null);
  const newMenuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userMenuRef = useRef<HTMLDivElement>(null);
  const userMenuBtnRef = useRef<HTMLButtonElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement>(null);
  const drawerPanelRef = useRef<HTMLElement>(null);

  const visibleNavItems = NAV_ITEMS.filter((item) => !item.adminOnly || user.role === "admin");
  const hasNewActions = Boolean(onNewFolder || onUploadFiles);

  useEffect(() => {
    if (!drawerOpen) return;
    const trigger = menuTriggerRef.current;
    window.requestAnimationFrame(() => {
      drawerCloseBtnRef.current?.focus();
    });
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setDrawerOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const panel = drawerPanelRef.current;
      if (!panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (!active || active === first || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      trigger?.focus();
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!newMenuOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!newMenuRef.current?.contains(event.target as Node)) {
        setNewMenuOpen(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setNewMenuOpen(false);
        newMenuBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [newMenuOpen]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!userMenuRef.current?.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setUserMenuOpen(false);
        userMenuBtnRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [userMenuOpen]);

  useEffect(() => {
    if (newMenuOpen) {
      window.requestAnimationFrame(() => {
        newMenuItemRefs.current[0]?.focus();
      });
    }
  }, [newMenuOpen]);

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    setDrawerOpen(false);
    onNavigate(href);
  };

  const handleSearchFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSearchSubmit(searchValue.trim());
  };

  const handleNewMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = newMenuItemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1) % items.length].focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length].focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1].focus();
    }
  };

  const renderSidebarContent = (isMobile: boolean) => {
    const isUnlimited = effectiveQuotaBytes < 0;
    const isReadOnly = effectiveQuotaBytes === 0;
    const pct =
      effectiveQuotaBytes > 0
        ? Math.min(100, Math.round((user.used_bytes / effectiveQuotaBytes) * 100))
        : 0;
    const isNearFull = effectiveQuotaBytes > 0 && pct >= 90;

    return (
      <div className="flex h-full flex-col">
        <div className="flex h-16 shrink-0 items-center justify-between gap-2 px-4 border-b border-[var(--border)]">
          <a
            href="/"
            onClick={(e) => handleLinkClick(e, "/")}
            className="inline-flex items-center gap-2.5 rounded-lg py-1 pr-2 text-[var(--fg)] hover:opacity-90 transition-opacity"
          >
            <SatchelLogo size={28} />
            <span className="text-lg font-semibold tracking-[-0.02em]">satchel</span>
          </a>
          {isMobile && (
            <Button
              ref={drawerCloseBtnRef}
              variant="ghost"
              size="icon"
              aria-label="Tutup navigasi"
              onClick={() => setDrawerOpen(false)}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </Button>
          )}
        </div>

        <nav aria-label="Navigasi utama" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeRoute === item.key;
            return (
              <a
                key={item.key}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                onClick={(e) => handleLinkClick(e, item.href)}
                className={cn(
                  "flex min-h-[44px] sm:min-h-[38px] items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors",
                  isActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]"
                    : "text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </a>
            );
          })}
        </nav>

        <div className="shrink-0 border-t border-[var(--border)] p-4">
          <div className="flex items-center justify-between gap-2 mb-2">
            <span className="text-xs font-medium text-[var(--fg)]">Penyimpanan</span>
            {isReadOnly && <Badge variant="warning">Hanya baca</Badge>}
            {isUnlimited && <span className="text-xs text-[var(--fg-muted)]">Tanpa batas</span>}
            {effectiveQuotaBytes > 0 && (
              <span className="text-xs font-medium tabular-nums text-[var(--fg-muted)]">
                {pct}%
              </span>
            )}
          </div>

          {effectiveQuotaBytes > 0 && (
            <div
              role="progressbar"
              aria-label="Penggunaan penyimpanan"
              aria-valuenow={pct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)] mb-2"
            >
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-300",
                  isNearFull ? "bg-[var(--danger)]" : "bg-[var(--accent)]",
                )}
                style={{ width: `${Math.max(pct, user.used_bytes > 0 ? 2 : 0)}%` }}
              />
            </div>
          )}

          <p className="text-xs tabular-nums text-[var(--fg-muted)]">
            {effectiveQuotaBytes > 0
              ? `${formatBytes(user.used_bytes)} dari ${formatBytes(effectiveQuotaBytes)} terpakai`
              : `${formatBytes(user.used_bytes)} terpakai`}
          </p>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-h-dvh w-full bg-[var(--bg)] text-[var(--fg)]">
      <a
        href="#main-content"
        inert={drawerOpen}
        aria-hidden={drawerOpen || undefined}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-lg focus:bg-[var(--accent)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--accent-fg)]"
      >
        Lewati ke konten utama
      </a>

      <aside
        inert={drawerOpen}
        aria-hidden={drawerOpen || undefined}
        className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col border-r border-[var(--border)] bg-[var(--surface)] sticky top-0 h-dvh"
      >
        {renderSidebarContent(false)}
      </aside>

      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu navigasi">
          <button
            type="button"
            aria-label="Tutup navigasi"
            className="fixed inset-0 bg-black/45 cursor-pointer"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            ref={drawerPanelRef}
            className="fixed inset-y-0 left-0 z-10 w-[280px] max-w-[85vw] border-r border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-dialog)]"
          >
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      <div
        inert={drawerOpen}
        aria-hidden={drawerOpen || undefined}
        className="flex min-w-0 flex-1 flex-col"
      >
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-2 sm:gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-5">
          <Button
            ref={menuTriggerRef}
            variant="ghost"
            size="icon"
            className="lg:hidden shrink-0"
            aria-label="Buka navigasi"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </Button>

          <form
            role="search"
            onSubmit={handleSearchFormSubmit}
            className="relative flex min-w-0 flex-1 max-w-md items-center"
          >
            <label htmlFor="satchel-search-input" className="sr-only">
              Cari file
            </label>
            <Search
              className="pointer-events-none absolute left-3 h-4 w-4 text-[var(--fg-muted)]"
              aria-hidden="true"
            />
            <input
              id="satchel-search-input"
              type="search"
              value={searchValue}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Cari file..."
              className="w-full min-h-[44px] sm:min-h-[38px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg)] pl-9 pr-11 sm:pr-9 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] transition-colors hover:border-[var(--fg-muted)]"
            />
            {searchValue && (
              <button
                type="button"
                aria-label="Hapus pencarian"
                onClick={() => {
                  onSearchChange("");
                  onSearchSubmit("");
                }}
                className="absolute right-0 inline-flex h-11 w-11 sm:right-1 sm:h-8 sm:w-8 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </form>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {hasNewActions && (
              <div ref={newMenuRef} className="relative">
                <Button
                  ref={newMenuBtnRef}
                  variant="primary"
                  size="md"
                  aria-haspopup="menu"
                  aria-expanded={newMenuOpen}
                  aria-label="Tambah baru"
                  onClick={() => setNewMenuOpen((open) => !open)}
                  className="min-w-[44px] px-3 sm:min-w-0 sm:px-3.5"
                >
                  <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline">Baru</span>
                </Button>
                {newMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Menu tambah baru"
                    onKeyDown={handleNewMenuKeyDown}
                    className="absolute right-0 mt-1.5 w-48 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-popover)] z-40"
                  >
                    {onNewFolder && (
                      <button
                        ref={(el) => {
                          newMenuItemRefs.current[0] = el;
                        }}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setNewMenuOpen(false);
                          onNewFolder();
                        }}
                        className="flex w-full min-h-[44px] sm:min-h-[36px] items-center gap-2.5 rounded-md px-3 text-left text-sm text-[var(--fg)] hover:bg-[var(--surface-elevated)] focus:bg-[var(--surface-elevated)] focus:outline-none"
                      >
                        <FolderPlus className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                        <span>Folder baru</span>
                      </button>
                    )}
                    {onUploadFiles && (
                      <button
                        ref={(el) => {
                          newMenuItemRefs.current[onNewFolder ? 1 : 0] = el;
                        }}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setNewMenuOpen(false);
                          onUploadFiles();
                        }}
                        className="flex w-full min-h-[44px] sm:min-h-[36px] items-center gap-2.5 rounded-md px-3 text-left text-sm text-[var(--fg)] hover:bg-[var(--surface-elevated)] focus:bg-[var(--surface-elevated)] focus:outline-none"
                      >
                        <FolderUp className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                        <span>Unggah file</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <Button
              variant="ghost"
              size="icon"
              aria-label={theme === "dark" ? "Ganti ke mode terang" : "Ganti ke mode gelap"}
              title={theme === "dark" ? "Mode terang" : "Mode gelap"}
              onClick={onToggleTheme}
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>

            <div ref={userMenuRef} className="relative">
              <button
                ref={userMenuBtnRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={userMenuOpen}
                aria-label={`Menu akun ${user.display_name || user.username}`}
                onClick={() => setUserMenuOpen((open) => !open)}
                className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] text-xs font-semibold text-[var(--fg)] transition-colors hover:bg-[var(--surface-muted)]"
              >
                {getInitials(user.display_name, user.username)}
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  aria-label="Menu akun"
                  className="absolute right-0 mt-1.5 w-60 rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-popover)] z-40"
                >
                  <div className="px-3.5 py-3 border-b border-[var(--border)]">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-sm font-semibold text-[var(--fg)]">
                        {user.display_name || user.username}
                      </p>
                      <Badge variant={user.role === "admin" ? "accent" : "neutral"}>
                        {user.role === "admin" ? "Admin" : "Pengguna"}
                      </Badge>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-xs text-[var(--fg-muted)]">
                      @{user.username}
                    </p>
                  </div>
                  <div className="p-1">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isLoggingOut}
                      onClick={() => {
                        setUserMenuOpen(false);
                        onLogout();
                      }}
                      className="flex w-full min-h-[44px] sm:min-h-[36px] items-center gap-2.5 rounded-md px-3 text-left text-sm text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)] disabled:opacity-50"
                    >
                      <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main id="main-content" className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
