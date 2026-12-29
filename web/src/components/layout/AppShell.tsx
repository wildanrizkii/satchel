import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Bell,
  Folder,
  Image as ImageIcon,
  LayoutGrid,
  Menu,
  Settings,
  Shield,
  Star,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { api } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import type { ThemePreference } from "../../lib/theme";
import { cn } from "../../lib/utils";
import type { User } from "../../types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { SatchelLogo } from "../ui/SatchelLogo";
import { SearchInput } from "../ui/SearchInput";
import { Skeleton } from "../ui/Skeleton";
import { UserMenu, type UserMenuItem } from "../ui/UserMenu";

export type AppRouteKey =
  | "drive"
  | "photos"
  | "favorites"
  | "shared"
  | "trash"
  | "storage"
  | "settings"
  | "notifications"
  | "admin";

interface NavItem {
  key: AppRouteKey;
  href: string;
  label: string;
  icon: typeof LayoutGrid;
  adminOnly?: boolean;
}

interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    id: "library",
    label: "Library",
    items: [
      { key: "drive", href: "/", label: "All Files", icon: LayoutGrid },
      { key: "photos", href: "/photos", label: "Photos", icon: ImageIcon },
      { key: "favorites", href: "/favorites", label: "Favorites", icon: Star },
      { key: "trash", href: "/trash", label: "Trash", icon: Trash2 },
    ],
  },
  {
    id: "collaboration",
    label: "Collaboration",
    items: [
      { key: "shared", href: "/shared", label: "Shared Files", icon: Users },
      { key: "notifications", href: "/notifications", label: "Activity", icon: Activity },
    ],
  },
  {
    id: "system",
    label: "System",
    items: [
      { key: "settings", href: "/settings", label: "Settings", icon: Settings },
      { key: "admin", href: "/admin", label: "Admin", icon: Shield, adminOnly: true },
    ],
  },
];

const SIDEBAR_FOLDER_LIMIT = 5;
const RECENT_SEARCHES_KEY = "satchel_recent_searches";
const LAST_IS_ADMIN_KEY = "satchel_last_is_admin";
const SIDEBAR_FOLDERS_KEY = "satchel_sidebar_folders";

interface SidebarFolderShortcut {
  name: string;
  rel_path: string;
}

export function clearSidebarSessionCache() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(SIDEBAR_FOLDERS_KEY);
    window.localStorage.removeItem(LAST_IS_ADMIN_KEY);
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

function readCachedFolders(): SidebarFolderShortcut[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SIDEBAR_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SidebarFolderShortcut =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof item.name === "string" &&
          typeof item.rel_path === "string" &&
          item.name.length > 0 &&
          item.rel_path.length > 0,
      )
      .slice(0, SIDEBAR_FOLDER_LIMIT);
  } catch {
    return [];
  }
}

function writeCachedFolders(items: SidebarFolderShortcut[]) {
  try {
    window.localStorage.setItem(
      SIDEBAR_FOLDERS_KEY,
      JSON.stringify(items.slice(0, SIDEBAR_FOLDER_LIMIT)),
    );
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

function readRecentSearches(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, 5);
  } catch {
    return [];
  }
}

function writeRecentSearches(items: string[]) {
  try {
    window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(items.slice(0, 5)));
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

function readLastIsAdmin(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(LAST_IS_ADMIN_KEY) === "1";
  } catch {
    return false;
  }
}

export interface AppShellProps {
  user: User | null;
  effectiveQuotaBytes: number | null;
  activeRoute: AppRouteKey;
  currentDrivePath?: string;
  onNavigate: (path: string) => void;
  onLogout: () => void;
  isLoggingOut?: boolean;
  themePreference: ThemePreference;
  onThemePreferenceChange: (theme: ThemePreference) => void;
  searchValue: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: (value: string) => void;
  onOpenInviteMember: () => void;
  children: ReactNode;
}

export function AppShell({
  user,
  effectiveQuotaBytes,
  activeRoute,
  currentDrivePath = "",
  onNavigate,
  onLogout,
  isLoggingOut = false,
  themePreference,
  onThemePreferenceChange,
  searchValue,
  onSearchChange,
  onSearchSubmit,
  onOpenInviteMember,
  children,
}: AppShellProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(readRecentSearches);
  const [cachedIsAdmin, setCachedIsAdmin] = useState<boolean>(readLastIsAdmin);
  const [cachedFolders, setCachedFolders] = useState<SidebarFolderShortcut[]>(readCachedFolders);

  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const drawerCloseBtnRef = useRef<HTMLButtonElement>(null);
  const drawerPanelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!user) return;
    const isAdmin = user.role === "admin";
    setCachedIsAdmin(isAdmin);
    try {
      window.localStorage.setItem(LAST_IS_ADMIN_KEY, isAdmin ? "1" : "0");
    } catch {
      // Ignore storage errors.
    }
  }, [user]);

  const handleRecentSearchesChange = (next: string[]) => {
    setRecentSearches(next);
    writeRecentSearches(next);
  };

  const showAdminNav = user ? user.role === "admin" : cachedIsAdmin;

  const rootFilesQuery = useQuery({
    queryKey: ["files", "list", "", "name", "asc"],
    queryFn: ({ signal }) => api.listFiles("", "name", "asc", signal),
    staleTime: 30_000,
    enabled: Boolean(user),
  });

  const notificationsQuery = useQuery({
    queryKey: ["notifications"],
    queryFn: ({ signal }) => api.listNotifications(signal),
    staleTime: 30_000,
    enabled: Boolean(user),
  });

  const unreadCount = notificationsQuery.data?.unread_count ?? 0;
  const liveFolders: SidebarFolderShortcut[] | null = rootFilesQuery.data
    ? rootFilesQuery.data.entries
        .filter((entry) => entry.kind === "dir")
        .slice(0, SIDEBAR_FOLDER_LIMIT)
        .map((entry) => ({ name: entry.name, rel_path: entry.rel_path }))
    : null;

  useEffect(() => {
    if (!user || liveFolders === null) return;
    const serializedNext = JSON.stringify(liveFolders);
    setCachedFolders((prev) =>
      JSON.stringify(prev) === serializedNext ? prev : liveFolders,
    );
    writeCachedFolders(liveFolders);
  }, [user, liveFolders]);

  const folderShortcuts = liveFolders ?? cachedFolders;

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

  const userMenuItems: UserMenuItem[] = [
    {
      label: "Settings & Preferences",
      icon: <Settings className="h-4 w-4" aria-hidden="true" />,
      onSelect: () => onNavigate("/settings"),
    },
    ...(user?.role === "admin"
      ? [
          {
            label: "Admin Console",
            icon: <Shield className="h-4 w-4" aria-hidden="true" />,
            onSelect: () => onNavigate("/admin"),
          },
        ]
      : []),
  ];

  const renderSidebarContent = (isMobile: boolean) => {
    const quotaLoaded = user !== null && effectiveQuotaBytes !== null;
    const isUnlimited = quotaLoaded && effectiveQuotaBytes < 0;
    const isReadOnly = quotaLoaded && effectiveQuotaBytes === 0;
    const pct =
      quotaLoaded && effectiveQuotaBytes > 0
        ? Math.min(100, Math.round((user.used_bytes / effectiveQuotaBytes) * 100))
        : 0;
    const isNearFull = quotaLoaded && effectiveQuotaBytes > 0 && pct >= 90;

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
              aria-label="Close navigation"
              onClick={() => setDrawerOpen(false)}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </Button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          <nav aria-label="Main navigation" className="space-y-5">
            {NAV_GROUPS.map((group) => {
              const items = group.items.filter((item) => !item.adminOnly || showAdminNav);
              return (
                <div key={group.id} className="space-y-1">
                  <div className="px-3 pb-0.5">
                    <span className="text-[11px] font-medium text-[var(--fg-muted)]">
                      {group.label}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {items.map((item) => {
                      const Icon = item.icon;
                      const isActive = activeRoute === item.key;
                      const showUnreadBadge = item.key === "notifications" && unreadCount > 0;
                      return (
                        <a
                          key={item.key}
                          href={item.href}
                          aria-current={isActive ? "page" : undefined}
                          onClick={(e) => handleLinkClick(e, item.href)}
                          className={cn(
                            "flex h-[44px] sm:h-[36px] items-center gap-3 rounded-lg px-3 text-[13px] font-medium transition-colors duration-120",
                            isActive
                              ? "bg-[var(--nav-active)] text-[var(--nav-active-fg)]"
                              : "text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]",
                          )}
                        >
                          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="truncate flex-1">{item.label}</span>
                          {showUnreadBadge && (
                            <span
                              className={cn(
                                "rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums",
                                isActive
                                  ? "bg-[var(--nav-active-fg)]/15 text-[var(--nav-active-fg)]"
                                  : "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]",
                              )}
                            >
                              {unreadCount > 99 ? "99+" : unreadCount}
                            </span>
                          )}
                        </a>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>

          {folderShortcuts.length > 0 && (
            <section aria-label="Folder shortcuts" className="space-y-1">
              <div className="px-3 pb-0.5">
                <span className="text-[11px] font-medium text-[var(--fg-muted)]">Folders</span>
              </div>
              <ul className="space-y-0.5">
                {folderShortcuts.map((folder) => {
                  const isCurrentFolder =
                    activeRoute === "drive" &&
                    (currentDrivePath === folder.rel_path ||
                      currentDrivePath.startsWith(`${folder.rel_path}/`));
                  return (
                    <li key={folder.rel_path}>
                      <a
                        href={`/?path=${encodeURIComponent(folder.rel_path)}`}
                        onClick={(e) =>
                          handleLinkClick(e, `/?path=${encodeURIComponent(folder.rel_path)}`)
                        }
                        className={cn(
                          "flex w-full h-[40px] sm:h-[34px] items-center gap-2.5 rounded-lg px-3 text-left text-[13px] font-medium transition-colors duration-120",
                          isCurrentFolder
                            ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]"
                            : "text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]",
                        )}
                      >
                        <Folder className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span className="truncate flex-1">{folder.name}</span>
                      </a>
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
              "block min-h-[74px] rounded-xl px-3 py-2.5 transition-colors",
              activeRoute === "storage"
                ? "bg-[var(--accent-soft)]"
                : "hover:bg-[var(--surface-elevated)]",
            )}
          >
            <div className="flex h-4 items-center justify-between gap-2 mb-2">
              <span className="text-xs font-medium leading-4 text-[var(--fg)]">Storage</span>
              {!quotaLoaded && <Skeleton className="h-3.5 w-8" />}
              {isReadOnly && <Badge variant="warning">Read only</Badge>}
              {isUnlimited && (
                <span className="text-xs leading-4 text-[var(--fg-muted)]">Unlimited</span>
              )}
              {quotaLoaded && effectiveQuotaBytes > 0 && (
                <span className="text-xs font-medium leading-4 tabular-nums text-[var(--fg-muted)]">
                  {pct}%
                </span>
              )}
            </div>

            {!quotaLoaded ? (
              <>
                <Skeleton className="h-1.5 w-full rounded-full mb-2" />
                <Skeleton className="h-4 w-36 max-w-full" />
              </>
            ) : (
              <>
                {effectiveQuotaBytes > 0 && (
                  <div
                    role="progressbar"
                    aria-label="Storage usage"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)] mb-2"
                  >
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width] duration-200",
                        isNearFull ? "bg-[var(--danger)]" : "bg-[var(--accent)]",
                      )}
                      style={{ width: `${Math.max(pct, user.used_bytes > 0 ? 2 : 0)}%` }}
                    />
                  </div>
                )}

                <p className="text-xs leading-4 tabular-nums text-[var(--fg-muted)]">
                  {effectiveQuotaBytes > 0
                    ? `${formatBytes(user.used_bytes)} of ${formatBytes(effectiveQuotaBytes)} used`
                    : `${formatBytes(user.used_bytes)} used`}
                </p>
              </>
            )}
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
        Skip to main content
      </a>

      <aside
        inert={drawerOpen}
        aria-hidden={drawerOpen || undefined}
        className="hidden lg:flex lg:w-[240px] lg:shrink-0 lg:flex-col border-r border-[var(--border)] bg-[var(--surface)] sticky top-0 h-dvh"
      >
        {renderSidebarContent(false)}
      </aside>

      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <button
            type="button"
            aria-label="Close navigation"
            className="fixed inset-0 bg-black/45 cursor-pointer"
            onClick={() => setDrawerOpen(false)}
          />
          <aside
            ref={drawerPanelRef}
            className="fixed inset-y-0 left-0 z-10 w-[264px] max-w-[85vw] border-r border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-dialog)]"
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
        <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-2 sm:gap-4 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <Button
              ref={menuTriggerRef}
              variant="ghost"
              size="icon"
              className="lg:hidden shrink-0"
              aria-label="Open navigation"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>

            <SearchInput
              id="satchel-search-input"
              size="sm"
              shortcut="k"
              value={searchValue}
              onValueChange={onSearchChange}
              onSearch={(query) => onSearchSubmit(query)}
              onClear={() => onSearchSubmit("")}
              recent={recentSearches}
              onRecentChange={handleRecentSearchesChange}
              placeholder="Search files, folders, or people..."
              aria-label="Search files, folders, or people"
              className="min-w-0 flex-1 max-w-[400px]"
            />
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            <Button
              variant="ghost"
              size="icon"
              aria-label={
                unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications"
              }
              onClick={() => onNavigate("/notifications")}
              className={cn(
                "relative border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-elevated)]",
                activeRoute === "notifications" && "border-[var(--accent)] text-[var(--accent)]",
              )}
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              {unreadCount > 0 && (
                <span
                  aria-hidden="true"
                  className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[var(--danger)] ring-2 ring-[var(--surface)]"
                />
              )}
            </Button>

            <Button
              variant="primary"
              size="md"
              disabled={!user}
              onClick={onOpenInviteMember}
              className="shrink-0"
            >
              <UserPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Invite Member</span>
            </Button>

            {user ? (
              <UserMenu
                user={{
                  name: user.display_name || user.username,
                  username: user.username,
                  email: user.email,
                  roleLabel: user.role === "admin" ? "Admin" : "Member",
                  roleVariant: user.role === "admin" ? "accent" : "neutral",
                }}
                theme={themePreference}
                onThemeChange={onThemePreferenceChange}
                showTheme
                showName={false}
                items={userMenuItems}
                onSignOut={onLogout}
                isSigningOut={isLoggingOut}
              />
            ) : (
              <div
                aria-busy="true"
                aria-label="Loading account"
                className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center rounded-full border border-transparent px-1 py-[3px] shrink-0"
              >
                <Skeleton className="h-7 w-7 rounded-full shrink-0" />
              </div>
            )}
          </div>
        </header>

        <main id="main-content" className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6">
          {children}
        </main>
      </div>
    </div>
  );
}
