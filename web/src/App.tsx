import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  CheckCheck,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Share2,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { NewFolderDialog } from "./components/features/FileContextModals";
import { InviteMemberModal } from "./components/features/InviteMemberModal";
import { UploadFilesModal } from "./components/features/UploadFilesModal";
import { UploadTray } from "./components/features/UploadTray";
import { AppShell, clearSidebarSessionCache, type AppRouteKey } from "./components/layout/AppShell";
import { Button } from "./components/ui/Button";
import { PageHeader } from "./components/ui/PageHeader";
import {
  AdminUsersSkeleton,
  DriveViewSkeleton,
  FavoritesViewSkeleton,
  FileListSkeleton,
  NotificationsSkeleton,
  PhotosGallerySkeleton,
  SessionSkeleton,
  SettingsViewSkeleton,
  SharedFilesTableSkeleton,
  Skeleton,
  StorageViewSkeleton,
  TrashSkeleton,
} from "./components/ui/Skeleton";
import { AnimatedTabs, type TabItem } from "./components/ui/Tabs";
import { Toaster } from "./components/ui/Toaster";
import { LoginView } from "./components/views/LoginView";
import { ApiError, api, bumpAuthEpoch, setUnauthorizedHandler } from "./lib/api";
import { createFoldersAndEnqueue, extractInputFolderFiles } from "./lib/folderUpload";
import {
  applyTheme,
  getInitialThemePreference,
  resolveTheme,
  saveThemePreference,
  type ThemeMode,
  type ThemePreference,
} from "./lib/theme";
import { UploadQueue, type UploadTask } from "./lib/uploader";
import { sanitizeNextPath } from "./lib/utils";
import type { AuthSession, FileEntry } from "./types";

const DriveView = lazy(() =>
  import("./components/views/DriveView").then((m) => ({ default: m.DriveView })),
);
const PhotosView = lazy(() =>
  import("./components/views/PhotosView").then((m) => ({ default: m.PhotosView })),
);
const StarredView = lazy(() =>
  import("./components/views/StarredView").then((m) => ({ default: m.StarredView })),
);
const SharedFilesView = lazy(() =>
  import("./components/views/SharedFilesView").then((m) => ({ default: m.SharedFilesView })),
);
const StorageView = lazy(() =>
  import("./components/views/StorageView").then((m) => ({ default: m.StorageView })),
);
const TrashView = lazy(() =>
  import("./components/views/TrashView").then((m) => ({ default: m.TrashView })),
);
const SettingsView = lazy(() =>
  import("./components/views/SettingsView").then((m) => ({ default: m.SettingsView })),
);
const NotificationsView = lazy(() =>
  import("./components/views/NotificationsView").then((m) => ({ default: m.NotificationsView })),
);
const AdminView = lazy(() =>
  import("./components/views/AdminView").then((m) => ({ default: m.AdminView })),
);
const PublicShareView = lazy(() =>
  import("./components/views/PublicShareView").then((m) => ({ default: m.PublicShareView })),
);
const PreviewModal = lazy(() =>
  import("./components/features/PreviewModal").then((m) => ({ default: m.PreviewModal })),
);

interface LocationState {
  pathname: string;
  search: string;
}

function readLocation(): LocationState {
  if (typeof window === "undefined") return { pathname: "/", search: "" };
  return {
    pathname: window.location.pathname || "/",
    search: window.location.search || "",
  };
}

function parseShareToken(pathname: string): string | null {
  if (!pathname.startsWith("/s/")) return null;
  const rest = pathname.slice(3).split("/")[0];
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

function routeKeyFromPathname(pathname: string): AppRouteKey | null {
  switch (pathname) {
    case "/":
    case "/recent":
      return "drive";
    case "/photos":
      return "photos";
    case "/favorites":
    case "/starred":
      return "favorites";
    case "/shared":
    case "/shared-with-me":
    case "/shared-by-me":
      return "shared";
    case "/trash":
      return "trash";
    case "/storage":
      return "storage";
    case "/settings":
    case "/profile":
      return "settings";
    case "/notifications":
      return "notifications";
    case "/admin":
      return "admin";
    default:
      return null;
  }
}

const ADMIN_FALLBACK_TABS: TabItem<"users" | "settings" | "audit">[] = [
  { value: "users", label: "Pengguna", icon: <Users className="h-4 w-4 shrink-0" aria-hidden="true" /> },
  { value: "settings", label: "Penyimpanan & Pengaturan", icon: <HardDrive className="h-4 w-4 shrink-0" aria-hidden="true" /> },
  { value: "audit", label: "Audit Log", icon: <ScrollText className="h-4 w-4 shrink-0" aria-hidden="true" /> },
];

function RouteSuspenseFallback({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="w-full space-y-5">
      <PageHeader title={title} description={description} />
      {children}
    </section>
  );
}

function renderRouteFallback(
  routeKey: AppRouteKey | null,
  driveHeading: string,
  currentDrivePath = "",
  driveFirstName?: string,
): ReactNode {
  const isFolderDetail = Boolean(currentDrivePath);

  switch (routeKey) {
    case "drive":
      return (
        <section className="w-full space-y-7">
          {isFolderDetail ? (
            <div className="space-y-4">
              <div className="flex items-center gap-2 h-[30px]">
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 w-24" />
              </div>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--folder-bg)] text-[var(--folder-fg)]">
                    <Folder className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h1 className="truncate text-2xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
                        {driveHeading}
                      </h1>
                      <Skeleton className="h-4 w-24" />
                    </div>
                    <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
                      Organized subfolders and files inside {driveHeading}.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button variant="secondary" size="md" disabled>
                    <FolderPlus className="h-4 w-4" aria-hidden="true" />
                    New Folder
                  </Button>
                  <Button variant="secondary" size="md" disabled>
                    <Share2 className="h-4 w-4" aria-hidden="true" />
                    Share Folder
                  </Button>
                  <Button variant="primary" size="md" disabled>
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    Upload Files
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0">
                {driveFirstName ? (
                  <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
                    Welcome back, {driveFirstName}!
                  </h1>
                ) : (
                  <div className="h-8 flex items-center">
                    <Skeleton className="h-7 w-52 max-w-full" />
                  </div>
                )}
                <p className="mt-1 text-sm text-[var(--fg-muted)]">
                  Manage your files and keep everything organized in one place.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button variant="secondary" size="md" disabled>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Create
                </Button>
                <Button variant="primary" size="md" disabled>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  Upload Files
                </Button>
                <Button variant="secondary" size="md" disabled>
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                  Create Folder
                </Button>
              </div>
            </div>
          )}
          <DriveViewSkeleton isFolderDetail={isFolderDetail} />
        </section>
      );
    case "photos":
      return (
        <section className="w-full space-y-6">
          <PageHeader
            title="Photos"
            description="Browse, organize, and preview your visual assets across albums."
            actions={
              <>
                <Button variant="secondary" size="md" disabled>
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                  New Album
                </Button>
                <Button variant="primary" size="md" disabled>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  Upload Photos
                </Button>
              </>
            }
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Skeleton className="h-8 w-44 rounded-lg" />
            <Skeleton className="h-9 w-full sm:w-56 rounded-lg" />
          </div>
          <PhotosGallerySkeleton count={8} />
        </section>
      );
    case "favorites":
      return (
        <section className="w-full space-y-6">
          <PageHeader
            title="Favorites"
            description="Quick access to your starred folders and priority files."
            actions={
              <Button variant="secondary" size="md" disabled>
                <FolderOpen className="h-4 w-4" aria-hidden="true" />
                Browse All Files
              </Button>
            }
          />
          <FavoritesViewSkeleton rows={4} />
        </section>
      );
    case "shared":
      return (
        <section className="w-full space-y-6">
          <PageHeader
            title="Shared Files"
            description="Manage files shared with you, items you shared with teammates, and public links."
            actions={
              <Button variant="primary" size="md" disabled>
                <Share2 className="h-4 w-4" aria-hidden="true" />
                Share File
              </Button>
            }
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Skeleton className="h-8 w-80 max-w-full rounded-lg" />
            <Skeleton className="h-9 w-full sm:w-60 rounded-lg" />
          </div>
          <SharedFilesTableSkeleton rows={5} />
        </section>
      );
    case "storage":
      return (
        <section className="w-full space-y-6">
          <PageHeader
            title="Storage"
            description="Monitor your workspace capacity and clean up large files."
            actions={
              <>
                <Button variant="secondary" size="md" disabled>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Clean Up Trash
                </Button>
                <Button variant="secondary" size="md" disabled>
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Rescan
                </Button>
              </>
            }
          />
          <StorageViewSkeleton />
        </section>
      );
    case "trash":
      return (
        <section className="w-full space-y-5">
          <PageHeader
            title="Trash"
            description="Items in Trash are automatically deleted forever after 30 days."
            actions={
              <>
                <Button variant="secondary" size="md" disabled>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Restore All
                </Button>
                <Button variant="danger" size="md" disabled>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  Empty Trash
                </Button>
              </>
            }
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Skeleton className="h-8 w-64 max-w-full rounded-lg" />
            <Skeleton className="h-9 w-full sm:w-60 rounded-lg" />
          </div>
          <TrashSkeleton rows={5} />
        </section>
      );
    case "settings":
      return (
        <section className="w-full space-y-6">
          <PageHeader
            title="Settings & Preferences"
            description="Manage your account identity, workspace behavior, notifications, and security."
            actions={
              <Button variant="primary" size="md" disabled>
                Save Changes
              </Button>
            }
          />
          <SettingsViewSkeleton />
        </section>
      );
    case "notifications":
      return (
        <section className="w-full space-y-6">
          <PageHeader
            title="Notifications & Activity"
            description="Stay updated on file comments, share activity, and workspace invites."
            actions={
              <Button variant="secondary" size="md" disabled>
                <CheckCheck className="h-4 w-4" aria-hidden="true" />
                Mark All as Read
              </Button>
            }
          />
          <Skeleton className="h-8 w-72 max-w-full rounded-lg" />
          <NotificationsSkeleton rows={4} />
        </section>
      );
    case "admin":
      return (
        <RouteSuspenseFallback
          title="Admin"
          description="Kelola pengguna, kuota penyimpanan, pengaturan sistem, dan log audit."
        >
          <AnimatedTabs
            items={ADMIN_FALLBACK_TABS}
            value="users"
            onChange={() => {}}
            variant="underline"
            ariaLabel="Menu administrator"
            idPrefix="admin"
          />
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm tabular-nums text-[var(--fg-muted)]">Memuat pengguna...</p>
              <Button variant="primary" size="sm" disabled>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Tambah Pengguna
              </Button>
            </div>
            <AdminUsersSkeleton />
          </div>
        </RouteSuspenseFallback>
      );
    default:
      return (
        <RouteSuspenseFallback title={driveHeading}>
          <FileListSkeleton rows={6} />
        </RouteSuspenseFallback>
      );
  }
}

function readDrivePath(search: string): string {
  const raw = new URLSearchParams(search).get("path") ?? "";
  return raw.replace(/^\/+|\/+$/g, "");
}

export function App() {
  const queryClient = useQueryClient();
  const [location, setLocation] = useState<LocationState>(readLocation);
  const [themePreference, setThemePreference] = useState<ThemePreference>(
    getInitialThemePreference,
  );
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches)
      : false,
  );
  const theme: ThemeMode =
    themePreference === "system" ? (systemDark ? "dark" : "light") : themePreference;

  const [searchValue, setSearchValue] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadModalDest, setUploadModalDest] = useState("");
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [quickPreviewEntry, setQuickPreviewEntry] = useState<FileEntry | null>(null);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const uploadQueueRef = useRef<UploadQueue | null>(null);

  const createUploadQueue = useCallback(
    () =>
      new UploadQueue({
        onChange: (tasks) => setUploadTasks(tasks),
        onFileComplete: () => {
          void queryClient.invalidateQueries({ queryKey: ["files"] });
          void queryClient.invalidateQueries({ queryKey: ["photos"] });
          void queryClient.invalidateQueries({ queryKey: ["storage"] });
          void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
        },
        onBatchComplete: (summary) => {
          if (summary.failed === 0) {
            if (summary.succeeded === 1 && summary.lastSucceededTask) {
              toast.success(`"${summary.lastSucceededTask.file.name}" uploaded.`);
            } else {
              toast.success(`${summary.succeeded} files uploaded.`);
            }
          } else if (summary.succeeded === 0) {
            if (summary.failed === 1 && summary.lastFailedTask) {
              toast.error(
                `Failed to upload "${summary.lastFailedTask.file.name}": ${summary.lastError}`,
              );
            } else {
              toast.error(`Failed to upload ${summary.failed} files.`);
            }
          } else {
            toast.warning(`${summary.succeeded} uploaded, ${summary.failed} failed.`);
          }
        },
      }),
    [queryClient],
  );

  if (!uploadQueueRef.current) {
    uploadQueueRef.current = createUploadQueue();
  }

  const resetUploadQueue = useCallback(() => {
    uploadQueueRef.current?.reset();
    uploadQueueRef.current = createUploadQueue();
    setUploadTasks([]);
  }, [createUploadQueue]);

  const hasActiveUploads = uploadTasks.some(
    (t) =>
      t.status === "queued" ||
      t.status === "initializing" ||
      t.status === "uploading" ||
      t.status === "completing",
  );

  useEffect(() => {
    if (!hasActiveUploads) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasActiveUploads]);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    applyTheme(theme);
    saveThemePreference(themePreference);
  }, [theme, themePreference]);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const safe = to.startsWith("/") ? to : `/${to}`;
    if (options?.replace) {
      window.history.replaceState(null, "", safe);
    } else {
      window.history.pushState(null, "", safe);
    }
    setLocation(readLocation());
  }, []);

  useEffect(() => {
    const onPopState = () => setLocation(readLocation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemePreference((prev) => (resolveTheme(prev) === "dark" ? "light" : "dark"));
  }, []);

  const shareToken = parseShareToken(location.pathname);
  const isLoginRoute = location.pathname === "/login";
  const currentDrivePath = location.pathname === "/" ? readDrivePath(location.search) : "";

  const enqueueUploads = useCallback((files: FileList | File[], destRelPath: string) => {
    if (files.length === 0) return;
    uploadQueueRef.current?.enqueue(files, { kind: "drive", destRelPath });
  }, []);

  const openUploadModal = useCallback(
    (destPath?: string) => {
      setUploadModalDest(destPath ?? currentDrivePath);
      setUploadModalOpen(true);
    },
    [currentDrivePath],
  );

  const navigateDrivePath = useCallback(
    (path: string) => {
      const clean = path.replace(/^\/+|\/+$/g, "");
      navigate(clean ? `/?path=${encodeURIComponent(clean)}` : "/");
    },
    [navigate],
  );

  const authQuery = useQuery<AuthSession | null>({
    queryKey: ["auth", "me"],
    queryFn: async ({ signal }) => {
      try {
        return await api.me(signal);
      } catch (err) {
        if (err instanceof ApiError && err.isUnauthorized) {
          clearSidebarSessionCache();
          return null;
        }
        throw err;
      }
    },
    staleTime: 60_000,
    retry: false,
    enabled: !shareToken,
  });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      bumpAuthEpoch();
      clearSidebarSessionCache();
      resetUploadQueue();
      void queryClient.cancelQueries();
      queryClient.setQueryData(["auth", "me"], null);
      const current = readLocation();
      if (current.pathname !== "/login" && !current.pathname.startsWith("/s/")) {
        const next = encodeURIComponent(`${current.pathname}${current.search}`);
        navigate(`/login?next=${next}`, { replace: true });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, queryClient, resetUploadQueue]);

  const logoutMutation = useMutation({
    mutationFn: () => api.logout(),
    onSuccess: async () => {
      bumpAuthEpoch();
      clearSidebarSessionCache();
      resetUploadQueue();
      await queryClient.cancelQueries();
      queryClient.clear();
      queryClient.setQueryData(["auth", "me"], null);
      setSearchValue("");
      setSubmittedSearch("");
      navigate("/login", { replace: true });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to sign out.");
    },
  });

  const handleLoginSuccess = useCallback(
    (session: AuthSession, redirectTo: string) => {
      bumpAuthEpoch();
      clearSidebarSessionCache();
      void queryClient.cancelQueries({ queryKey: ["auth", "me"] });
      queryClient.setQueryData(["auth", "me"], session);
      navigate(sanitizeNextPath(redirectTo), { replace: true });
    },
    [navigate, queryClient],
  );

  const session = authQuery.data ?? null;

  useEffect(() => {
    if (shareToken || authQuery.isLoading || authQuery.isError) return;
    if (!session && !isLoginRoute) {
      const next = encodeURIComponent(`${location.pathname}${location.search}`);
      navigate(`/login?next=${next}`, { replace: true });
    } else if (session && isLoginRoute) {
      const nextParam = new URLSearchParams(location.search).get("next");
      navigate(sanitizeNextPath(nextParam), { replace: true });
    }
  }, [
    authQuery.isError,
    authQuery.isLoading,
    isLoginRoute,
    location.pathname,
    location.search,
    navigate,
    session,
    shareToken,
  ]);

  if (shareToken) {
    const cachedSession = queryClient.getQueryData<AuthSession | null>(["auth", "me"]);
    return (
      <>
        <Suspense fallback={<SessionSkeleton />}>
          <PublicShareView
            token={shareToken}
            theme={theme}
            onToggleTheme={toggleTheme}
            isAuthenticated={Boolean(cachedSession)}
            onNavigate={navigate}
          />
        </Suspense>
        <Toaster />
      </>
    );
  }

  if (isLoginRoute && !session) {
    const nextParam = new URLSearchParams(location.search).get("next");
    return (
      <>
        <LoginView
          nextParam={nextParam}
          theme={theme}
          onToggleTheme={toggleTheme}
          onSuccess={handleLoginSuccess}
        />
        <Toaster />
      </>
    );
  }

  const routeKey = routeKeyFromPathname(location.pathname);
  const activeRoute: AppRouteKey = routeKey ?? "drive";
  const driveHeading = currentDrivePath
    ? currentDrivePath.split("/").filter(Boolean).pop() ?? "All Files"
    : "All Files";

  if (authQuery.isLoading) {
    return (
      <>
        <AppShell
          user={null}
          effectiveQuotaBytes={null}
          activeRoute={activeRoute}
          currentDrivePath={currentDrivePath}
          onNavigate={navigate}
          onLogout={() => {}}
          themePreference={themePreference}
          onThemePreferenceChange={setThemePreference}
          searchValue={searchValue}
          onSearchChange={setSearchValue}
          onSearchSubmit={(value) => {
            setSubmittedSearch(value);
            if (value && location.pathname !== "/") navigate("/");
          }}
          onOpenInviteMember={() => {}}
        >
          {renderRouteFallback(routeKey, driveHeading, currentDrivePath)}
        </AppShell>
        <Toaster />
      </>
    );
  }

  if (authQuery.isError) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[var(--bg)] px-4">
        <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
            <div>
              <h1 className="text-base font-semibold text-[var(--fg)]">Unable to load session</h1>
              <p className="mt-1 text-sm text-[var(--fg-muted)]">
                {authQuery.error instanceof Error
                  ? authQuery.error.message
                  : "Could not connect to the server."}
              </p>
            </div>
          </div>
          <Button variant="primary" onClick={() => void authQuery.refetch()}>
            Try again
          </Button>
        </div>
        <Toaster />
      </main>
    );
  }

  if (!session) {
    const nextParam = isLoginRoute
      ? new URLSearchParams(location.search).get("next")
      : `${location.pathname}${location.search}`;
    return (
      <>
        <LoginView
          nextParam={nextParam}
          theme={theme}
          onToggleTheme={toggleTheme}
          onSuccess={handleLoginSuccess}
        />
        <Toaster />
      </>
    );
  }

  const handleSearchSubmit = (value: string) => {
    setSubmittedSearch(value);
    if (value && location.pathname !== "/") {
      navigate("/");
    }
  };

  const clearSearch = () => {
    setSearchValue("");
    setSubmittedSearch("");
  };

  const openUploadFolderPicker = () => {
    if (folderInputRef.current) {
      folderInputRef.current.value = "";
      folderInputRef.current.click();
    }
  };

  const handleFolderSelected = async (files: FileList) => {
    const items = extractInputFolderFiles(files);
    if (items.length === 0) return;
    try {
      await createFoldersAndEnqueue(
        items,
        currentDrivePath,
        (parent, name) => api.mkdir(parent, name),
        (batch, dest) => enqueueUploads(batch, dest),
      );
      void queryClient.invalidateQueries({ queryKey: ["files"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create folder structure.");
    }
  };

  const driveFirstName =
    (session.user.display_name || session.user.username).trim().split(/\s+/)[0] ||
    session.user.username;

  let pageContent: ReactNode;
  if (routeKey === "drive") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("drive", driveHeading, currentDrivePath, driveFirstName)}>
        <DriveView
          user={session.user}
          currentPath={currentDrivePath}
          onNavigatePath={navigateDrivePath}
          searchQuery={submittedSearch}
          onClearSearch={clearSearch}
          onUploadFiles={enqueueUploads}
          onOpenNewFolder={() => setNewFolderOpen(true)}
          onOpenUploadModal={() => openUploadModal(currentDrivePath)}
          onOpenUploadFolder={openUploadFolderPicker}
          baseUrl={session.base_url}
        />
      </Suspense>
    );
  } else if (routeKey === "photos") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("photos", driveHeading)}>
        <PhotosView
          baseUrl={session.base_url}
          onOpenUploadModal={() => openUploadModal("")}
        />
      </Suspense>
    );
  } else if (routeKey === "favorites") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("favorites", driveHeading)}>
        <StarredView
          onNavigatePath={navigateDrivePath}
          onBrowseAll={() => navigate("/")}
          baseUrl={session.base_url}
        />
      </Suspense>
    );
  } else if (routeKey === "shared") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("shared", driveHeading)}>
        <SharedFilesView
          baseUrl={session.base_url}
          onNavigate={navigate}
          initialTab={
            location.pathname === "/shared-with-me"
              ? "with-me"
              : location.pathname === "/shared-by-me"
                ? "by-me"
                : "all"
          }
        />
      </Suspense>
    );
  } else if (routeKey === "storage") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("storage", driveHeading)}>
        <StorageView onNavigate={navigate} />
      </Suspense>
    );
  } else if (routeKey === "trash") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("trash", driveHeading)}>
        <TrashView />
      </Suspense>
    );
  } else if (routeKey === "settings") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("settings", driveHeading)}>
        <SettingsView session={session} onLogout={() => logoutMutation.mutate()} />
      </Suspense>
    );
  } else if (routeKey === "notifications") {
    pageContent = (
      <Suspense fallback={renderRouteFallback("notifications", driveHeading)}>
        <NotificationsView
          onNavigate={navigate}
          onOpenFile={(entry) => setQuickPreviewEntry(entry)}
        />
      </Suspense>
    );
  } else if (routeKey === "admin") {
    pageContent =
      session.user.role === "admin" ? (
        <Suspense fallback={renderRouteFallback("admin", driveHeading)}>
          <AdminView currentUserId={session.user.id} />
        </Suspense>
      ) : (
        <section className="mx-auto max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-3 view-enter">
          <h1 className="text-lg font-semibold text-[var(--fg)]">Access denied</h1>
          <p className="text-sm text-[var(--fg-muted)]">
            This page is only available to workspace administrators.
          </p>
          <Button variant="secondary" onClick={() => navigate("/")}>
            Back to All Files
          </Button>
        </section>
      );
  } else {
    pageContent = (
      <section className="mx-auto max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-3 view-enter">
        <h1 className="text-lg font-semibold text-[var(--fg)]">Page not found</h1>
        <p className="text-sm text-[var(--fg-muted)]">
          The page you are looking for does not exist.
        </p>
        <Button variant="secondary" onClick={() => navigate("/")}>
          Back to All Files
        </Button>
      </section>
    );
  }

  return (
    <>
      <AppShell
        user={session.user}
        effectiveQuotaBytes={session.effective_quota_bytes}
        activeRoute={activeRoute}
        currentDrivePath={currentDrivePath}
        onNavigate={navigate}
        onLogout={() => logoutMutation.mutate()}
        isLoggingOut={logoutMutation.isPending}
        themePreference={themePreference}
        onThemePreferenceChange={setThemePreference}
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        onSearchSubmit={handleSearchSubmit}
        onOpenInviteMember={() => setInviteModalOpen(true)}
      >
        {pageContent}
      </AppShell>

      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void handleFolderSelected(e.target.files);
          }
          e.target.value = "";
        }}
      />

      <NewFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        parentPath={currentDrivePath}
      />

      <UploadFilesModal
        open={uploadModalOpen}
        onOpenChange={setUploadModalOpen}
        defaultDestination={uploadModalDest}
        tasks={uploadTasks}
        onEnqueueFiles={enqueueUploads}
        onRetry={(taskId) => uploadQueueRef.current?.retry(taskId)}
        onCancel={(taskId) => uploadQueueRef.current?.cancel(taskId)}
        onClearFinished={() => uploadQueueRef.current?.clearCompleted()}
      />

      <InviteMemberModal
        open={inviteModalOpen}
        onOpenChange={setInviteModalOpen}
        currentUserId={session.user.id}
      />

      {quickPreviewEntry && (
        <Suspense fallback={null}>
          <PreviewModal
            entry={quickPreviewEntry}
            onClose={() => setQuickPreviewEntry(null)}
            currentUser={session.user}
          />
        </Suspense>
      )}

      {!uploadModalOpen && (
        <UploadTray
          tasks={uploadTasks}
          onRetry={(taskId) => uploadQueueRef.current?.retry(taskId)}
          onCancel={(taskId) => uploadQueueRef.current?.cancel(taskId)}
          onClearFinished={() => uploadQueueRef.current?.clearCompleted()}
        />
      )}

      <Toaster />
    </>
  );
}
