import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { NewFolderDialog } from "./components/features/FileContextModals";
import { UploadTray } from "./components/features/UploadTray";
import { AppShell, type AppRouteKey } from "./components/layout/AppShell";
import { Button } from "./components/ui/Button";
import {
  AdminUsersSkeleton,
  FileListSkeleton,
  SessionSkeleton,
  SharedByMeSkeleton,
  SharedWithMeSkeleton,
  TrashSkeleton,
} from "./components/ui/Skeleton";
import { Toaster } from "./components/ui/Toaster";
import { LoginView } from "./components/views/LoginView";
import { ApiError, api, setUnauthorizedHandler } from "./lib/api";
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
const RecentView = lazy(() =>
  import("./components/views/RecentView").then((m) => ({ default: m.RecentView })),
);
const StarredView = lazy(() =>
  import("./components/views/StarredView").then((m) => ({ default: m.StarredView })),
);
const StorageView = lazy(() =>
  import("./components/views/StorageView").then((m) => ({ default: m.StorageView })),
);
const SharedWithMeView = lazy(() =>
  import("./components/views/SharedWithMeView").then((m) => ({ default: m.SharedWithMeView })),
);
const SharedByMeView = lazy(() =>
  import("./components/views/SharedByMeView").then((m) => ({ default: m.SharedByMeView })),
);
const TrashView = lazy(() =>
  import("./components/views/TrashView").then((m) => ({ default: m.TrashView })),
);
const ProfileView = lazy(() =>
  import("./components/views/ProfileView").then((m) => ({ default: m.ProfileView })),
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
      return "drive";
    case "/recent":
      return "recent";
    case "/starred":
      return "starred";
    case "/storage":
      return "storage";
    case "/shared-with-me":
      return "shared-with-me";
    case "/shared-by-me":
      return "shared-by-me";
    case "/trash":
      return "trash";
    case "/admin":
      return "admin";
    case "/profile":
      return "profile";
    default:
      return null;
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
  const [quickPreviewEntry, setQuickPreviewEntry] = useState<FileEntry | null>(null);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const uploadQueueRef = useRef<UploadQueue | null>(null);

  const createUploadQueue = useCallback(
    () =>
      new UploadQueue({
        onChange: (tasks) => setUploadTasks(tasks),
        onFileComplete: (task) => {
          void queryClient.invalidateQueries({ queryKey: ["files"] });
          void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
          toast.success(`"${task.file.name}" berhasil diunggah.`);
        },
        onFileError: (task, error) => {
          toast.error(`Gagal mengunggah "${task.file.name}": ${error}`);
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
    applyTheme(resolveTheme(themePreference));
    saveThemePreference(themePreference);
  }, [themePreference]);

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

  const navigateDrivePath = useCallback(
    (path: string) => {
      const clean = path.replace(/^\/+|\/+$/g, "");
      navigate(clean ? `/?path=${encodeURIComponent(clean)}` : "/");
    },
    [navigate],
  );

  const authQuery = useQuery<AuthSession | null>({
    queryKey: ["auth", "me"],
    queryFn: async () => {
      try {
        return await api.me();
      } catch (err) {
        if (err instanceof ApiError && err.isUnauthorized) {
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
      resetUploadQueue();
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
    onSuccess: () => {
      resetUploadQueue();
      queryClient.clear();
      queryClient.setQueryData(["auth", "me"], null);
      setSearchValue("");
      setSubmittedSearch("");
      navigate("/login", { replace: true });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal keluar dari akun.");
    },
  });

  const handleLoginSuccess = useCallback(
    (session: AuthSession, redirectTo: string) => {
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
        <Toaster theme={theme} />
      </>
    );
  }

  if (authQuery.isLoading) {
    return (
      <>
        <SessionSkeleton />
        <Toaster theme={theme} />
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
              <h1 className="text-base font-semibold text-[var(--fg)]">Gagal memuat sesi</h1>
              <p className="mt-1 text-sm text-[var(--fg-muted)]">
                {authQuery.error instanceof Error
                  ? authQuery.error.message
                  : "Tidak dapat terhubung ke server."}
              </p>
            </div>
          </div>
          <Button variant="primary" onClick={() => void authQuery.refetch()}>
            Coba lagi
          </Button>
        </div>
        <Toaster theme={theme} />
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
        <Toaster theme={theme} />
      </>
    );
  }

  const routeKey = routeKeyFromPathname(location.pathname);
  const activeRoute: AppRouteKey = routeKey ?? "drive";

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

  const openUploadPicker = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
      fileInputRef.current.click();
    }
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
      toast.error(err instanceof Error ? err.message : "Gagal membuat struktur folder unggahan.");
    }
  };

  let pageContent: ReactNode;
  if (routeKey === "drive") {
    pageContent = (
      <Suspense fallback={<FileListSkeleton rows={6} />}>
        <DriveView
          currentPath={currentDrivePath}
          onNavigatePath={navigateDrivePath}
          searchQuery={submittedSearch}
          onClearSearch={clearSearch}
          onUploadFiles={enqueueUploads}
          onOpenNewFolder={() => setNewFolderOpen(true)}
          onOpenUploadPicker={openUploadPicker}
          onOpenUploadFolder={openUploadFolderPicker}
          baseUrl={session.base_url}
        />
      </Suspense>
    );
  } else if (routeKey === "recent") {
    pageContent = (
      <Suspense fallback={<FileListSkeleton rows={5} />}>
        <RecentView onNavigatePath={navigateDrivePath} />
      </Suspense>
    );
  } else if (routeKey === "starred") {
    pageContent = (
      <Suspense fallback={<FileListSkeleton rows={4} />}>
        <StarredView onNavigatePath={navigateDrivePath} />
      </Suspense>
    );
  } else if (routeKey === "storage") {
    pageContent = (
      <Suspense fallback={<FileListSkeleton rows={6} />}>
        <StorageView onNavigate={navigate} />
      </Suspense>
    );
  } else if (routeKey === "shared-with-me") {
    pageContent = (
      <Suspense fallback={<SharedWithMeSkeleton />}>
        <SharedWithMeView onNavigate={navigate} />
      </Suspense>
    );
  } else if (routeKey === "shared-by-me") {
    pageContent = (
      <Suspense fallback={<SharedByMeSkeleton />}>
        <SharedByMeView baseUrl={session.base_url} />
      </Suspense>
    );
  } else if (routeKey === "trash") {
    pageContent = (
      <Suspense fallback={<TrashSkeleton />}>
        <TrashView />
      </Suspense>
    );
  } else if (routeKey === "profile") {
    pageContent = (
      <Suspense fallback={<FileListSkeleton rows={4} />}>
        <ProfileView session={session} onNavigate={navigate} />
      </Suspense>
    );
  } else if (routeKey === "admin") {
    pageContent =
      session.user.role === "admin" ? (
        <Suspense fallback={<AdminUsersSkeleton />}>
          <AdminView currentUserId={session.user.id} />
        </Suspense>
      ) : (
        <section className="mx-auto max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-3 view-enter">
          <h1 className="text-lg font-semibold text-[var(--fg)]">Akses ditolak</h1>
          <p className="text-sm text-[var(--fg-muted)]">
            Halaman ini hanya dapat diakses oleh administrator.
          </p>
          <Button variant="secondary" onClick={() => navigate("/")}>
            Kembali ke Drive Saya
          </Button>
        </section>
      );
  } else {
    pageContent = (
      <section className="mx-auto max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center space-y-3 view-enter">
        <h1 className="text-lg font-semibold text-[var(--fg)]">Halaman tidak ditemukan</h1>
        <p className="text-sm text-[var(--fg-muted)]">
          Alamat yang Anda tuju tidak tersedia.
        </p>
        <Button variant="secondary" onClick={() => navigate("/")}>
          Kembali ke Drive Saya
        </Button>
      </section>
    );
  }

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            enqueueUploads(e.target.files, currentDrivePath);
          }
          e.target.value = "";
        }}
      />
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
      <AppShell
        user={session.user}
        effectiveQuotaBytes={session.effective_quota_bytes}
        activeRoute={activeRoute}
        onNavigate={navigate}
        onQuickOpenFile={setQuickPreviewEntry}
        onLogout={() => logoutMutation.mutate()}
        isLoggingOut={logoutMutation.isPending}
        themePreference={themePreference}
        onThemePreferenceChange={setThemePreference}
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        onSearchSubmit={handleSearchSubmit}
        onNewFolder={routeKey === "drive" ? () => setNewFolderOpen(true) : undefined}
        onUploadFiles={routeKey === "drive" ? openUploadPicker : undefined}
        onUploadFolder={routeKey === "drive" ? openUploadFolderPicker : undefined}
      >
        {pageContent}
      </AppShell>

      <NewFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        parentPath={currentDrivePath}
      />

      {quickPreviewEntry && (
        <Suspense fallback={null}>
          <PreviewModal
            entry={quickPreviewEntry}
            onClose={() => setQuickPreviewEntry(null)}
          />
        </Suspense>
      )}

      <UploadTray
        tasks={uploadTasks}
        onRetry={(taskId) => uploadQueueRef.current?.retry(taskId)}
        onCancel={(taskId) => uploadQueueRef.current?.cancel(taskId)}
        onClearFinished={() => uploadQueueRef.current?.clearCompleted()}
      />

      <Toaster theme={theme} />
    </>
  );
}
