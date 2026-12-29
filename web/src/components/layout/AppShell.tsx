import { useQuery } from "@tanstack/react-query";
import {
  Clock,
  FolderUp,
  FolderPlus,
  HardDrive,
  Menu,
  Plus,
  Search,
  Share2,
  Shield,
  Star,
  Trash2,
  Upload,
  UserCog,
  Users,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { formatBytes } from "../../lib/format";
import type { ThemePreference } from "../../lib/theme";
import { cn } from "../../lib/utils";
import type { FileEntry, User } from "../../types";
import { ActionMenu, type ActionMenuItem } from "../ui/ActionMenu";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { SatchelLogo } from "../ui/SatchelLogo";
import { UserMenu, type UserMenuItem } from "../ui/UserMenu";

export type AppRouteKey =
  | "drive"
  | "recent"
  | "starred"
  | "storage"
  | "shared-with-me"
  | "shared-by-me"
  | "trash"
  | "admin"
  | "profile";

interface NavItem {
  key: AppRouteKey;
  href: string;
  label: string;
  icon: typeof HardDrive;
  adminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { key: "drive", href: "/", label: "Drive Saya", icon: HardDrive },
  { key: "recent", href: "/recent", label: "Terbaru", icon: Clock },
  { key: "starred", href: "/starred", label: "Berbintang", icon: Star },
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

const SIDEBAR_STARRED_LIMIT = 4;
const SIDEBAR_RECENT_LIMIT = 4;

export interface AppShellProps {
  user: User;
  effectiveQuotaBytes: number;
  activeRoute: AppRouteKey;
  onNavigate: (path: string) => void;
  onQuickOpenFile?: (entry: FileEntry) => void;
  onLogout: () => void;
  isLoggingOut?: boolean;
  themePreference: ThemePreference;
  onThemePreferenceChange: (theme: ThemePreference) => void;
  searchValue: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: (value: string) => void;
  onNewFolder?: () => void;
  onUploadFiles?: () => void;
  onUploadFolder?: () => void;
  children: ReactNode;
}

export function AppShell({
  user,
  effectiveQuotaBytes,
  activeRoute,
  onNavigate,
  onQuickOpenFile,
  onLogout,
  isLoggingOut = false,
  themePreference,
  onThemePreferenceChange,
  searchValue,
  onSearchChange,
  onSearchSubmit,
  onNewFolder,
  onUploadFiles,
  onUploadFolder,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);

  const newMenuBtnRef = useRef<HTMLButtonElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement>(null);
  const drawerPanelRef = useRef<HTMLElement>(null);

  const visibleNavItems = NAV_ITEMS.filter((item) => !item.adminOnly || user.role === "admin");
  const hasNewActions = Boolean(onNewFolder || onUploadFiles || onUploadFolder);

  const starredQuery = useQuery({
    queryKey: ["files", "starred"],
    queryFn: () => api.listStarred(),
    staleTime: 30_000,
  });

  const recentQuery = useQuery({
    queryKey: ["files", "recent"],
    queryFn: () => api.listRecent(),
    staleTime: 30_000,
  });

  const starredAll = starredQuery.data?.entries ?? [];
  const starredItems = starredAll.slice(0, SIDEBAR_STARRED_LIMIT);
  const recentAll = recentQuery.data?.entries ?? [];
  const recentItems = recentAll.slice(0, SIDEBAR_RECENT_LIMIT);

  const handleQuickItemClick = (entry: FileEntry) => {
    setDrawerOpen(false);
    if (entry.kind === "dir") {
      onNavigate(`/?path=${encodeURIComponent(entry.rel_path)}`);
      return;
    }
    if (onQuickOpenFile) {
      onQuickOpenFile(entry);
      return;
    }
    const slash = entry.rel_path.lastIndexOf("/");
    const parent = slash === -1 ? "" : entry.rel_path.slice(0, slash);
    onNavigate(parent ? `/?path=${encodeURIComponent(parent)}` : "/");
  };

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

  const newMenuItems: ActionMenuItem[] = [
    ...(onNewFolder
      ? [
          {
            key: "new-folder",
            label: "Folder baru",
            Icon: FolderPlus,
            onSelect: onNewFolder,
          },
        ]
      : []),
    ...(onUploadFiles
      ? [
          {
            key: "upload-files",
            label: "Unggah file",
            Icon: Upload,
            onSelect: onUploadFiles,
          },
        ]
      : []),
    ...(onUploadFolder
      ? [
          {
            key: "upload-folder",
            label: "Unggah folder",
            Icon: FolderUp,
            onSelect: onUploadFolder,
          },
        ]
      : []),
  ];

  const userMenuItems: UserMenuItem[] = [
    {
      label: "Kelola Profil",
      icon: <UserCog className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => onNavigate("/profile"),
    },
    ...(user.role === "admin"
      ? [
          {
            label: "Panel Admin",
            icon: <Shield className="h-4 w-4" aria-hidden="true" />,
            onSelect: () => onNavigate("/admin"),
          },
        ]
      : []),
  ];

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

        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          <nav aria-label="Navigasi utama" className="space-y-1">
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

          {starredItems.length > 0 && (
            <section aria-label="Pintasan Berbintang" className="space-y-1">
              <div className="flex items-center justify-between px-3 pb-0.5">
                <span className="text-xs font-medium text-[var(--fg-muted)]">Berbintang</span>
                {starredAll.length > SIDEBAR_STARRED_LIMIT && (
                  <a
                    href="/starred"
                    onClick={(e) => handleLinkClick(e, "/starred")}
                    className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                  >
                    Semua
                  </a>
                )}
              </div>
              <ul className="space-y-0.5">
                {starredItems.map((entry) => {
                  const { Icon, colorClass } = getEntryIcon(entry);
                  return (
                    <li key={entry.rel_path}>
                      <button
                        type="button"
                        onClick={() => handleQuickItemClick(entry)}
                        title={entry.rel_path}
                        className="flex w-full min-h-[40px] sm:min-h-[32px] items-center gap-2.5 rounded-lg px-3 text-left text-xs font-medium text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)] transition-colors"
                      >
                        <Icon className={cn("h-3.5 w-3.5 shrink-0", colorClass)} aria-hidden="true" />
                        <span className="truncate flex-1">{entry.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {recentItems.length > 0 && (
            <section aria-label="Pintasan Terbaru" className="space-y-1">
              <div className="flex items-center justify-between px-3 pb-0.5">
                <span className="text-xs font-medium text-[var(--fg-muted)]">Terbaru</span>
                {recentAll.length > SIDEBAR_RECENT_LIMIT && (
                  <a
                    href="/recent"
                    onClick={(e) => handleLinkClick(e, "/recent")}
                    className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                  >
                    Semua
                  </a>
                )}
              </div>
              <ul className="space-y-0.5">
                {recentItems.map((entry) => {
                  const { Icon, colorClass } = getEntryIcon(entry);
                  return (
                    <li key={entry.rel_path}>
                      <button
                        type="button"
                        onClick={() => handleQuickItemClick(entry)}
                        title={entry.rel_path}
                        className="flex w-full min-h-[40px] sm:min-h-[32px] items-center gap-2.5 rounded-lg px-3 text-left text-xs font-medium text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)] transition-colors"
                      >
                        <Icon className={cn("h-3.5 w-3.5 shrink-0", colorClass)} aria-hidden="true" />
                        <span className="truncate flex-1">{entry.name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>

        <div className="shrink-0 px-3 pb-4 pt-2">
          <a
            href="/storage"
            aria-current={activeRoute === "storage" ? "page" : undefined}
            onClick={(e) => handleLinkClick(e, "/storage")}
            className={cn(
              "block rounded-xl px-3 py-2.5 transition-colors",
              activeRoute === "storage"
                ? "bg-[var(--accent-soft)]"
                : "hover:bg-[var(--surface-elevated)]",
            )}
          >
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
          </a>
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
              <>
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
                <ActionMenu
                  open={newMenuOpen}
                  anchorEl={newMenuBtnRef.current}
                  ariaLabel="Menu tambah baru"
                  items={newMenuItems}
                  className="w-48"
                  onClose={(restore) => {
                    setNewMenuOpen(false);
                    if (restore) window.requestAnimationFrame(() => newMenuBtnRef.current?.focus());
                  }}
                />
              </>
            )}

            <UserMenu
              user={{
                name: user.display_name || user.username,
                username: user.username,
                email: user.email,
                roleLabel: user.role === "admin" ? "Admin" : "Pengguna",
                roleVariant: user.role === "admin" ? "accent" : "neutral",
              }}
              theme={themePreference}
              onThemeChange={onThemePreferenceChange}
              showTheme
              showName
              items={userMenuItems}
              onSignOut={onLogout}
              isSigningOut={isLoggingOut}
            />
          </div>
        </header>

        <main id="main-content" className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
