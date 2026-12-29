import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, HardDrive, Share2, Shield, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { AppShell, type AppRouteKey } from "./components/layout/AppShell";
import { Badge } from "./components/ui/Badge";
import { Button } from "./components/ui/Button";
import { Skeleton } from "./components/ui/Skeleton";
import { Toaster } from "./components/ui/Toaster";
import { LoginView } from "./components/views/LoginView";
import { ApiError, api, setUnauthorizedHandler } from "./lib/api";
import { applyTheme, getInitialTheme, saveTheme, type ThemeMode } from "./lib/theme";
import { sanitizeNextPath } from "./lib/utils";
import type { AuthSession } from "./types";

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
    case "/shared-with-me":
      return "shared-with-me";
    case "/shared-by-me":
      return "shared-by-me";
    case "/trash":
      return "trash";
    case "/admin":
      return "admin";
    default:
      return null;
  }
}

function PlaceholderSection({
  title,
  description,
  icon: Icon,
  extra,
}: {
  title: string;
  description: string;
  icon: typeof HardDrive;
  extra?: ReactNode;
}) {
  return (
    <section className="mx-auto max-w-4xl view-enter">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)]">{title}</h1>
        <p className="mt-1 text-sm text-[var(--fg-muted)]">{description}</p>
      </div>
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 text-center">
        <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </div>
        <p className="text-sm font-medium text-[var(--fg)]">Segera hadir</p>
        <p className="mt-1 text-sm text-[var(--fg-muted)]">
          Halaman ini akan dilengkapi pada tahap berikutnya.
        </p>
        {extra}
      </div>
    </section>
  );
}

function PublicSharePlaceholder({
  token,
  onNavigate,
}: {
  token: string;
  onNavigate: (path: string) => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["public-share", token],
    queryFn: () => api.getPublicShare(token),
    retry: false,
  });

  if (isLoading) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-4 py-10">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-10 w-32" />
        </div>
      </main>
    );
  }

  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    const message =
      status === 404
        ? "Tautan berbagi tidak ditemukan."
        : status === 410
          ? "Tautan berbagi ini sudah tidak berlaku atau telah dicabut."
          : status === 403
            ? "Anda tidak memiliki izin untuk membuka tautan ini."
            : error instanceof Error
              ? error.message
              : "Gagal memuat tautan berbagi.";

    return (
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-4 py-10">
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger)]" aria-hidden="true" />
            <div>
              <h1 className="text-base font-semibold text-[var(--fg)]">Tidak dapat membuka tautan</h1>
              <p className="mt-1 text-sm text-[var(--fg-muted)]">{message}</p>
            </div>
          </div>
          <Button variant="secondary" onClick={() => onNavigate("/")}>
            Kembali ke beranda
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-4 py-10">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-[-0.01em] text-[var(--fg)]">
              {data?.target_name || "Item dibagikan"}
            </h1>
            {data?.label && (
              <p className="mt-1 text-sm text-[var(--fg-muted)]">{data.label}</p>
            )}
          </div>
          <Badge variant="neutral">{data?.target_kind === "dir" ? "Folder" : "File"}</Badge>
        </div>
        <p className="text-sm text-[var(--fg-muted)]">
          Tampilan penjelajah tautan berbagi akan dilengkapi pada tahap berikutnya.
        </p>
        {data?.requires_login && !data.unlocked && (
          <Button
            variant="primary"
            onClick={() => onNavigate(`/login?next=${encodeURIComponent(`/s/${token}`)}`)}
          >
            Masuk untuk membuka
          </Button>
        )}
      </div>
    </main>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [location, setLocation] = useState<LocationState>(readLocation);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [searchValue, setSearchValue] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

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
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const shareToken = parseShareToken(location.pathname);
  const isLoginRoute = location.pathname === "/login";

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
      queryClient.setQueryData(["auth", "me"], null);
      const current = readLocation();
      if (current.pathname !== "/login" && !current.pathname.startsWith("/s/")) {
        const next = encodeURIComponent(`${current.pathname}${current.search}`);
        navigate(`/login?next=${next}`, { replace: true });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate, queryClient]);

  const logoutMutation = useMutation({
    mutationFn: () => api.logout(),
    onSuccess: () => {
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
  }, [authQuery.isError, authQuery.isLoading, isLoginRoute, location.pathname, location.search, navigate, session, shareToken]);

  if (shareToken) {
    return (
      <>
        <PublicSharePlaceholder token={shareToken} onNavigate={navigate} />
        <Toaster theme={theme} />
      </>
    );
  }

  if (authQuery.isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)] px-4">
        <div className="w-full max-w-xs space-y-3" aria-busy="true" aria-label="Memuat sesi">
          <Skeleton className="h-7 w-32" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-10 w-full" />
        </div>
        <Toaster theme={theme} />
      </div>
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
    const nextParam = isLoginRoute ? new URLSearchParams(location.search).get("next") : `${location.pathname}${location.search}`;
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

  let pageContent: ReactNode;
  if (routeKey === "drive") {
    pageContent = (
      <PlaceholderSection
        title="Drive Saya"
        description="Simpan, atur, dan bagikan file pribadi Anda."
        icon={HardDrive}
        extra={
          submittedSearch ? (
            <div className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--fg-muted)]">
              <span>
                Pencarian aktif: <strong className="text-[var(--fg)]">{submittedSearch}</strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  setSearchValue("");
                  setSubmittedSearch("");
                }}
                className="font-medium text-[var(--accent)] hover:underline"
              >
                Reset
              </button>
            </div>
          ) : undefined
        }
      />
    );
  } else if (routeKey === "shared-with-me") {
    pageContent = (
      <PlaceholderSection
        title="Dibagikan kepada Saya"
        description="File dan folder yang dibagikan pengguna lain kepada akun Anda."
        icon={Users}
      />
    );
  } else if (routeKey === "shared-by-me") {
    pageContent = (
      <PlaceholderSection
        title="Dibagikan oleh Saya"
        description="Kelola tautan dan izin akses item yang Anda bagikan."
        icon={Share2}
      />
    );
  } else if (routeKey === "trash") {
    pageContent = (
      <PlaceholderSection
        title="Sampah"
        description="Item yang dihapus dapat dipulihkan sebelum masa simpan berakhir."
        icon={Trash2}
      />
    );
  } else if (routeKey === "admin") {
    pageContent =
      session.user.role === "admin" ? (
        <PlaceholderSection
          title="Admin"
          description="Kelola pengguna, kuota, pengaturan sistem, dan log audit."
          icon={Shield}
        />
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
      <AppShell
        user={session.user}
        effectiveQuotaBytes={session.effective_quota_bytes}
        activeRoute={activeRoute}
        onNavigate={navigate}
        onLogout={() => logoutMutation.mutate()}
        isLoggingOut={logoutMutation.isPending}
        theme={theme}
        onToggleTheme={toggleTheme}
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        onSearchSubmit={handleSearchSubmit}
        onNewFolder={
          routeKey === "drive"
            ? () => toast.info("Pembuatan folder akan dilengkapi di tampilan Drive.")
            : undefined
        }
        onUploadFiles={
          routeKey === "drive"
            ? () => toast.info("Unggah file akan dilengkapi di tampilan Drive.")
            : undefined
        }
      >
        {pageContent}
      </AppShell>
      <Toaster theme={theme} />
    </>
  );
}
