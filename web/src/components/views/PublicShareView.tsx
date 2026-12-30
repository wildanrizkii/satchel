import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowLeft,
  Check,
  ChevronRight,
  Clock,
  Download,
  Eye,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  Loader2,
  Lock,
  LogIn,
  Moon,
  MoreVertical,
  Pencil,
  ShieldAlert,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { createFoldersAndEnqueue, extractDroppedTree } from "../../lib/folderUpload";
import { formatBytes, formatDate, formatDateTime } from "../../lib/format";
import type { ThemeMode } from "../../lib/theme";
import { UploadQueue, type UploadTask } from "../../lib/uploader";
import { cn } from "../../lib/utils";
import type { FileEntry, PublicShareInfo, SortDirection, SortField } from "../../types";
import { FolderPickerPanel } from "../features/FileContextModals";
import { PreviewModal } from "../features/PreviewModal";
import { SHARE_PERMISSION_LABELS } from "../features/ShareDialog";
import { UploadTray } from "../features/UploadTray";
import { ActionMenu, type ActionMenuItem } from "../ui/ActionMenu";
import { Badge } from "../ui/Badge";
import { Breadcrumb } from "../ui/Breadcrumb";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { SatchelLogo } from "../ui/SatchelLogo";
import { Select, type SelectOption } from "../ui/Select";
import { FileGridSkeleton, FileListSkeleton, Skeleton } from "../ui/Skeleton";
import { ErrorState } from "../ui/StateBlock";
import {
  TreeTable,
  type TreeTableColumn,
  type TreeTableRow,
  type TreeTableSort,
} from "../ui/TreeTable";
import { ViewModeToggle, type ViewMode } from "../ui/ViewModeToggle";

const SHARE_VIEW_MODE_KEY = "satchel:share-view-mode";

const SORT_OPTIONS: SelectOption[] = [
  { value: "name", label: "Nama" },
  { value: "size", label: "Ukuran" },
  { value: "modtime", label: "Diubah" },
];

function getInitialViewMode(): ViewMode {
  if (typeof window === "undefined") return "list";
  try {
    const saved = window.localStorage.getItem(SHARE_VIEW_MODE_KEY);
    return saved === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

function validateEntryName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "Nama tidak boleh kosong.";
  if (name === "." || name === "..") return "Nama tidak valid.";
  if (name.includes("/") || name.includes("\\")) {
    return "Nama tidak boleh mengandung garis miring (/ atau \\).";
  }
  return null;
}

function splitShareBreadcrumbs(
  rootLabel: string,
  relPath: string,
): Array<{ label: string; path: string }> {
  const clean = relPath.replace(/^\/+|\/+$/g, "");
  const crumbs: Array<{ label: string; path: string }> = [
    { label: rootLabel || "Folder dibagikan", path: "" },
  ];
  if (!clean) return crumbs;
  let acc = "";
  for (const part of clean.split("/").filter(Boolean)) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function isDescendantOrSelf(candidateDir: string, sourcePaths: string[]): boolean {
  const normCandidate = candidateDir.replace(/^\/+|\/+$/g, "");
  return sourcePaths.some((raw) => {
    const src = raw.replace(/^\/+|\/+$/g, "");
    if (!src) return false;
    return normCandidate === src || normCandidate.startsWith(`${src}/`);
  });
}

function triggerDownload(url: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function ShareShell({
  theme,
  onToggleTheme,
  isAuthenticated,
  onNavigate,
  children,
}: {
  theme: ThemeMode;
  onToggleTheme: () => void;
  isAuthenticated: boolean;
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg)] text-[var(--fg)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-sm">
        <div className="flex h-14 w-full items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <SatchelLogo size={26} />
            <span className="text-base font-semibold tracking-[-0.02em] text-[var(--fg)]">
              satchel
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isAuthenticated && (
              <a
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate("/");
                }}
                className="inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs sm:text-sm font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition-colors"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Drive Saya</span>
              </a>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={theme === "dark" ? "Ganti ke tema terang" : "Ganti ke tema gelap"}
              title={theme === "dark" ? "Tema terang" : "Tema gelap"}
              onClick={onToggleTheme}
            >
              {theme === "dark" ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>
      </header>
      <main className="flex w-full flex-1 flex-col px-4 py-6 sm:px-6 sm:py-8">
        {children}
      </main>
    </div>
  );
}

function StatusCard({
  icon,
  title,
  message,
  action,
}: {
  icon: ReactNode;
  title: string;
  message: string;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto my-auto w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 text-center space-y-4">
      <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)]">
        {icon}
      </div>
      <div className="space-y-1.5">
        <h1 className="text-lg font-semibold tracking-[-0.01em] text-[var(--fg)]">{title}</h1>
        <p className="text-sm text-[var(--fg-muted)]">{message}</p>
      </div>
      {action && <div className="flex flex-wrap justify-center gap-2 pt-1">{action}</div>}
    </div>
  );
}

function PasscodeUnlockForm({
  token,
  targetName,
  label,
  onUnlocked,
}: {
  token: string;
  targetName: string;
  label: string;
  onUnlocked: () => void;
}) {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const unlockMutation = useMutation({
    mutationFn: (code: string) => api.unlockPublicShare(token, code),
    onSuccess: () => {
      setError(null);
      onUnlocked();
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setError("Kode sandi salah. Silakan coba lagi.");
          return;
        }
        if (err.status === 429) {
          setError("Terlalu banyak percobaan. Tunggu beberapa saat sebelum mencoba lagi.");
          return;
        }
        if (err.status === 410 || err.status === 404) {
          onUnlocked();
          return;
        }
      }
      setError(err instanceof Error ? err.message : "Gagal membuka link berbagi.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!passcode.trim()) {
      setError("Masukkan kode sandi terlebih dahulu.");
      return;
    }
    setError(null);
    unlockMutation.mutate(passcode);
  };

  return (
    <div className="mx-auto my-auto w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7 space-y-5">
      <div className="flex flex-col items-center text-center space-y-2">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-lg font-semibold tracking-[-0.01em] text-[var(--fg)]">
            Link dilindungi kode sandi
          </h1>
          <p className="mt-1 text-sm text-[var(--fg-muted)] break-words">
            {targetName || "Item dibagikan"}
          </p>
          {label && <p className="mt-0.5 text-xs text-[var(--fg-muted)]">{label}</p>}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="share-passcode-input">Kode sandi</Label>
          <Input
            ref={inputRef}
            id="share-passcode-input"
            type="password"
            value={passcode}
            onChange={(e) => {
              setPasscode(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Masukkan kode sandi"
            autoComplete="off"
            hasError={Boolean(error)}
            disabled={unlockMutation.isPending}
          />
          {error && (
            <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
              {error}
            </p>
          )}
        </div>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          disabled={unlockMutation.isPending}
        >
          {unlockMutation.isPending && (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          )}
          Buka Link
        </Button>
      </form>
    </div>
  );
}

interface SessionUploadItem {
  id: string;
  name: string;
  size: number;
  uploadedAt: string;
}

function DropBoxView({
  share,
  onUploadedRefresh,
  onAuthLost,
}: {
  share: PublicShareInfo;
  onUploadedRefresh: () => void;
  onAuthLost: () => void;
}) {
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [sessionUploads, setSessionUploads] = useState<SessionUploadItem[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<UploadQueue | null>(null);
  const onUploadedRefreshRef = useRef(onUploadedRefresh);
  const onAuthLostRef = useRef(onAuthLost);
  onUploadedRefreshRef.current = onUploadedRefresh;
  onAuthLostRef.current = onAuthLost;

  useEffect(() => {
    const queue = new UploadQueue({
      onChange: (next) => setTasks(next),
      onFileComplete: (task) => {
        setSessionUploads((prev) => [
          {
            id: task.id,
            name: task.file.name,
            size: task.totalBytes,
            uploadedAt: new Date().toISOString(),
          },
          ...prev,
        ]);
        onUploadedRefreshRef.current();
      },
      onFileError: (_task, errMsg) => {
        if (errMsg.toLowerCase().includes("auth") || errMsg.toLowerCase().includes("passcode")) {
          onAuthLostRef.current();
        }
      },
      onBatchComplete: (summary) => {
        if (summary.failed === 0) {
          if (summary.succeeded === 1 && summary.lastSucceededTask) {
            toast.success(`"${summary.lastSucceededTask.file.name}" berhasil diunggah.`);
          } else {
            toast.success(`${summary.succeeded} file berhasil diunggah.`);
          }
        } else if (summary.succeeded === 0) {
          if (summary.failed === 1 && summary.lastFailedTask) {
            toast.error(
              `Gagal mengunggah "${summary.lastFailedTask.file.name}": ${summary.lastError}`,
            );
          } else {
            toast.error(`Gagal mengunggah ${summary.failed} file.`);
          }
        } else {
          toast.warning(`${summary.succeeded} berhasil diunggah, ${summary.failed} gagal.`);
        }
      },
    });
    queueRef.current = queue;
    setSessionUploads([]);
    setTasks([]);
    return () => {
      queue.reset();
      queueRef.current = null;
    };
  }, [share.token]);

  const hasActiveUploads = tasks.some(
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

  const enqueueFiles = (files: FileList | File[], destRelPath = "") => {
    if (files.length === 0) return;
    queueRef.current?.enqueue(files, {
      kind: "share",
      token: share.token,
      destRelPath,
    });
  };

  if (share.target_kind !== "dir") {
    return (
      <StatusCard
        icon={<AlertCircle className="h-6 w-6 text-[var(--warning)]" aria-hidden="true" />}
        title="Folder unggahan tidak tersedia"
        message="Tautan mode unggah hanya dapat digunakan untuk target berupa folder."
      />
    );
  }

  const hasShareCap = share.max_upload_bytes !== null && share.max_upload_bytes >= 0;
  const uploadCapBytes = share.max_upload_bytes ?? 0;
  const hasEffectiveRemaining =
    share.effective_remaining_upload_bytes !== null &&
    share.effective_remaining_upload_bytes !== undefined;
  const effectiveRemaining = share.effective_remaining_upload_bytes ?? 0;
  const hasUploadCap = hasShareCap || hasEffectiveRemaining;
  const capPct =
    hasShareCap && uploadCapBytes > 0
      ? Math.min(100, Math.round((share.uploaded_bytes / uploadCapBytes) * 100))
      : hasShareCap && uploadCapBytes === 0
        ? 100
        : hasEffectiveRemaining && effectiveRemaining === 0
          ? 100
          : 0;
  const capReached =
    (hasShareCap && share.uploaded_bytes >= uploadCapBytes) ||
    (hasEffectiveRemaining && effectiveRemaining <= 0);

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (capReached) return;
    void extractDroppedTree(event.dataTransfer)
      .then((tree) => {
        if (tree.files.length === 0 && tree.dirs.length === 0) return;
        const hasDirs = tree.dirs.length > 0 || tree.files.some((i) => i.relDir.length > 0);
        if (!hasDirs) {
          enqueueFiles(
            tree.files.map((i) => i.file),
            "",
          );
          return;
        }
        return createFoldersAndEnqueue(
          tree.files,
          "",
          (parent, name) => api.shareMkdir(share.token, parent, name),
          (batch, dest) => enqueueFiles(batch, dest),
          tree.dirs,
        );
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Gagal mengunggah folder.");
      });
  };

  return (
    <div className="w-full space-y-6 view-enter">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)] break-words">
            {share.target_name || "Folder Unggahan"}
          </h1>
          <Badge variant="warning">Khusus Unggah</Badge>
          {share.expires_at && (
            <Badge variant="neutral">
              <Clock className="mr-1 h-3 w-3" aria-hidden="true" />
              s/d {formatDate(share.expires_at)}
            </Badge>
          )}
        </div>
        <p className="text-sm text-[var(--fg-muted)]">
          {share.label ||
            "Kirim file langsung ke folder ini. Isi folder tidak ditampilkan demi privasi."}
        </p>
      </div>

      {hasUploadCap && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--fg)]">Kapasitas unggahan tautan</span>
            <span className="tabular-nums text-[var(--fg-muted)]">
              {hasShareCap
                ? `${formatBytes(share.uploaded_bytes)} / ${formatBytes(uploadCapBytes)}`
                : `Sisa ${formatBytes(effectiveRemaining)}`}
            </span>
          </div>
          {hasShareCap && (
            <div
              role="progressbar"
              aria-label="Kapasitas unggahan terpakai"
              aria-valuenow={capPct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]"
            >
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-200",
                  capReached ? "bg-[var(--danger)]" : "bg-[var(--accent)]",
                )}
                style={{ width: `${capPct}%` }}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--fg-muted)]">
            <span>
              {capReached
                ? "Batas unggahan atau sisa penyimpanan pemilik sudah penuh."
                : hasEffectiveRemaining
                  ? `Sisa tersedia: ${formatBytes(effectiveRemaining)} (dibatasi sisa penyimpanan pemilik)`
                  : `${capPct}% terpakai`}
            </span>
            {share.max_file_size_bytes !== null && share.max_file_size_bytes > 0 && (
              <span className="tabular-nums">
                Maks. per file: {formatBytes(share.max_file_size_bytes)}
              </span>
            )}
          </div>
        </div>
      )}

      {!hasUploadCap && share.max_file_size_bytes !== null && share.max_file_size_bytes > 0 && (
        <p className="text-xs tabular-nums text-[var(--fg-muted)]">
          Ukuran maksimum per file: {formatBytes(share.max_file_size_bytes)}
        </p>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        disabled={capReached}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            enqueueFiles(e.target.files);
          }
          e.target.value = "";
        }}
      />

      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors",
          capReached
            ? "border-[var(--border)] bg-[var(--surface-elevated)] opacity-75"
            : isDragging
              ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
              : "border-[var(--border-strong)] bg-[var(--surface)]",
        )}
      >
        <div className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]">
          <Upload className="h-6 w-6" aria-hidden="true" />
        </div>
        <p className="text-base font-semibold text-[var(--fg)]">
          {capReached ? "Batas unggahan telah penuh" : "Tarik dan lepas file ke sini"}
        </p>
        <p className="mt-1 text-sm text-[var(--fg-muted)]">
          {capReached
            ? "Pemilik tautan harus menaikkan batas unggahan sebelum file baru dapat dikirim."
            : "Anda dapat memilih beberapa file sekaligus dari perangkat Anda."}
        </p>
        <Button
          variant="primary"
          className="mt-5"
          disabled={capReached}
          onClick={() => {
            if (fileInputRef.current) {
              fileInputRef.current.value = "";
              fileInputRef.current.click();
            }
          }}
        >
          <FolderUp className="h-4 w-4" aria-hidden="true" />
          Pilih file
        </Button>
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
          <h2 className="text-sm font-semibold text-[var(--fg)]">
            File yang diunggah sesi ini
          </h2>
          <span className="text-xs tabular-nums text-[var(--fg-muted)]">
            {sessionUploads.length} file
          </span>
        </div>
        {sessionUploads.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-[var(--fg-muted)]">
            Belum ada file yang diunggah pada sesi browser ini.
          </p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {sessionUploads.map((item) => (
              <li
                key={item.id}
                className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Check
                    className="h-4 w-4 shrink-0 text-[var(--success)]"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-[var(--fg)]" title={item.name}>
                    {item.name}
                  </span>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-[var(--fg-muted)]">
                  {formatBytes(item.size)} • {formatDateTime(item.uploadedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <UploadTray
        tasks={tasks}
        onRetry={(taskId) => queueRef.current?.retry(taskId)}
        onCancel={(taskId) => queueRef.current?.cancel(taskId)}
        onClearFinished={() => queueRef.current?.clearCompleted()}
      />
    </div>
  );
}

function ShareNewFolderDialog({
  open,
  onOpenChange,
  token,
  parentPath,
  rootLabel,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token: string;
  parentPath: string;
  rootLabel: string;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: (folderName: string) => api.shareMkdir(token, parentPath, folderName),
    onSuccess: () => {
      onCreated();
      toast.success("Folder berhasil dibuat.");
      onOpenChange(false);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Gagal membuat folder.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const msg = validateEntryName(name);
    if (msg) {
      setError(msg);
      return;
    }
    setError(null);
    mutation.mutate(name.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        title="Folder baru"
        description={
          parentPath
            ? `Akan dibuat di dalam "${parentPath}".`
            : `Akan dibuat di "${rootLabel}".`
        }
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="share-new-folder-name">Nama folder</Label>
            <Input
              ref={inputRef}
              id="share-new-folder-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Mis. Lampiran"
              hasError={Boolean(error)}
              disabled={mutation.isPending}
              autoComplete="off"
            />
            {error && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={mutation.isPending}
            >
              Batal
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Buat folder
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ShareRenameDialog({
  token,
  entry,
  onClose,
  onRenamed,
}: {
  token: string;
  entry: FileEntry | null;
  onClose: () => void;
  onRenamed: () => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!entry) return;
    setName(entry.name);
    setError(null);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (entry.kind === "file") {
        const dot = entry.name.lastIndexOf(".");
        if (dot > 0) {
          el.setSelectionRange(0, dot);
          return;
        }
      }
      el.select();
    });
  }, [entry]);

  const mutation = useMutation({
    mutationFn: ({ path, newName }: { path: string; newName: string }) =>
      api.shareRename(token, path, newName),
    onSuccess: () => {
      onRenamed();
      toast.success("Nama berhasil diubah.");
      onClose();
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Gagal mengubah nama.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!entry) return;
    const msg = validateEntryName(name);
    if (msg) {
      setError(msg);
      return;
    }
    const trimmed = name.trim();
    if (trimmed === entry.name) {
      onClose();
      return;
    }
    setError(null);
    mutation.mutate({ path: entry.rel_path, newName: trimmed });
  };

  return (
    <Dialog open={Boolean(entry)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="sm"
        title={entry?.kind === "dir" ? "Ubah nama folder" : "Ubah nama file"}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="share-rename-input">Nama baru</Label>
            <Input
              ref={inputRef}
              id="share-rename-input"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              hasError={Boolean(error)}
              disabled={mutation.isPending}
              autoComplete="off"
            />
            {error && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              Batal
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Simpan
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ShareMoveDialog({
  token,
  rootLabel,
  entries,
  currentDir,
  onClose,
  onMoved,
}: {
  token: string;
  rootLabel: string;
  entries: FileEntry[];
  currentDir: string;
  onClose: () => void;
  onMoved: () => void;
}) {
  const queryClient = useQueryClient();
  const [browsePath, setBrowsePath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const open = entries.length > 0;

  useEffect(() => {
    if (open) {
      setBrowsePath(currentDir);
      setError(null);
    }
  }, [currentDir, open]);

  const listQuery = useQuery({
    queryKey: ["share-files", token, "picker", browsePath],
    queryFn: () => api.listShareFiles(token, browsePath, "name", "asc"),
    enabled: open,
  });

  const sourcePaths = entries.map((e) => e.rel_path);
  const folders = (listQuery.data?.entries ?? []).filter((e) => e.kind === "dir");
  const crumbs = splitShareBreadcrumbs(rootLabel, browsePath);

  const isSameDirMove =
    entries.length > 0 &&
    entries.every((e) => {
      const idx = e.rel_path.lastIndexOf("/");
      const parent = idx === -1 ? "" : e.rel_path.slice(0, idx);
      return parent === browsePath;
    });

  const isInvalidTarget = isDescendantOrSelf(browsePath, sourcePaths) || isSameDirMove;

  const mutation = useMutation({
    mutationFn: () => api.shareMove(token, sourcePaths, browsePath),
    onSuccess: () => {
      onMoved();
      toast.success(`${entries.length} item berhasil dipindahkan.`);
      onClose();
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Gagal memindahkan item.");
    },
  });

  const handleCreateFolderInSharePicker = async (name: string) => {
    const res = await api.shareMkdir(token, browsePath, name);
    await queryClient.invalidateQueries({ queryKey: ["share-files", token] });
    toast.success(`Folder "${name}" berhasil dibuat.`);
    return res.path;
  };

  const shareSourceLabel = (() => {
    if (entries.length === 0) return undefined;
    const parents = new Set(
      entries.map((e) => {
        const idx = e.rel_path.lastIndexOf("/");
        return idx === -1 ? "" : e.rel_path.slice(0, idx);
      }),
    );
    if (parents.size > 1) return "Beberapa lokasi";
    const only = [...parents][0];
    if (!only) return rootLabel;
    return `${rootLabel} / ${only.split("/").join(" / ")}`;
  })();

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        size="md"
        title={`Pindahkan ${entries.length} item`}
        description={`Pilih folder tujuan di dalam "${rootLabel}".`}
      >
        <div className="space-y-4">
          <FolderPickerPanel
            crumbs={crumbs}
            browsePath={browsePath}
            onSelectPath={setBrowsePath}
            sourcePaths={sourcePaths}
            sourceLabel={shareSourceLabel}
            folders={folders}
            isLoading={listQuery.isLoading}
            isError={listQuery.isError}
            isInvalidDescendant={isDescendantOrSelf(browsePath, sourcePaths)}
            isSameDirMove={isSameDirMove}
            error={error}
            ariaLabel="Lokasi tujuan dalam folder dibagikan"
            onCreateFolder={handleCreateFolderInSharePicker}
          />

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              Batal
            </Button>
            <Button
              variant="primary"
              disabled={isInvalidTarget || mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Pindahkan ke sini
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ShareDeleteDialog({
  token,
  entries,
  onClose,
  onDeleted,
}: {
  token: string;
  entries: FileEntry[];
  onClose: () => void;
  onDeleted: () => void;
}) {
  const mutation = useMutation({
    mutationFn: (paths: string[]) => api.shareDelete(token, paths),
    onSuccess: () => {
      onDeleted();
      toast.success(
        entries.length === 1
          ? `"${entries[0].name}" dipindahkan ke Sampah pemilik.`
          : `${entries.length} item dipindahkan ke Sampah pemilik.`,
      );
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal memindahkan ke Sampah.");
    },
  });

  const description =
    entries.length === 1
      ? `"${entries[0].name}" akan dipindahkan ke Sampah milik pemilik folder.`
      : `${entries.length} item terpilih akan dipindahkan ke Sampah milik pemilik folder.`;

  return (
    <Dialog open={entries.length > 0} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm" title="Pindahkan ke Sampah?" description={description}>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Batal
          </Button>
          <Button
            variant="danger"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(entries.map((e) => e.rel_path))}
          >
            {mutation.isPending && (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            )}
            Hapus ke Sampah
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ShareMenuState {
  entry: FileEntry;
  triggerEl: HTMLButtonElement;
}

function SingleFileShareView({
  share,
  onAuthLost,
}: {
  share: PublicShareInfo;
  onAuthLost: () => void;
}) {
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);

  const statQuery = useQuery({
    queryKey: ["share-files", share.token, "single"],
    queryFn: () => api.listShareFiles(share.token, ""),
    retry: false,
  });

  useEffect(() => {
    if (statQuery.error instanceof ApiError && statQuery.error.status === 401) {
      onAuthLost();
    }
  }, [onAuthLost, statQuery.error]);

  const fileEntry = statQuery.data?.entries[0] ?? null;
  const { Icon } = getEntryIcon({ kind: "file", name: fileEntry?.name || share.target_name });
  const perm = share.effective_perm || "viewer";

  if (statQuery.isLoading) {
    return (
      <div className="mx-auto my-auto w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
        <Skeleton className="mx-auto h-14 w-14 rounded-xl" />
        <Skeleton className="mx-auto h-5 w-48" />
        <Skeleton className="mx-auto h-4 w-32" />
        <div className="flex justify-center gap-2 pt-2">
          <Skeleton className="h-10 w-28" />
          <Skeleton className="h-10 w-28" />
        </div>
      </div>
    );
  }

  if (statQuery.isError || !fileEntry) {
    return (
      <StatusCard
        icon={<AlertCircle className="h-6 w-6 text-[var(--danger)]" aria-hidden="true" />}
        title="Gagal memuat file"
        message={
          statQuery.error instanceof Error
            ? statQuery.error.message
            : "File tidak dapat diakses saat ini."
        }
        action={
          <Button variant="secondary" onClick={() => void statQuery.refetch()}>
            Coba lagi
          </Button>
        }
      />
    );
  }

  const downloadUrl = api.getShareDownloadUrl(share.token, "");

  return (
    <div className="mx-auto my-auto w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 text-center space-y-5 view-enter">
      <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-elevated)] text-[var(--accent)]">
        <Icon className="h-7 w-7" aria-hidden="true" />
      </div>

      <div className="space-y-1.5 min-w-0">
        <h1 className="text-lg font-semibold tracking-[-0.01em] text-[var(--fg)] break-words">
          {fileEntry.name}
        </h1>
        {share.label && <p className="text-sm text-[var(--fg-muted)]">{share.label}</p>}
        <p className="text-xs tabular-nums text-[var(--fg-muted)]">
          {formatBytes(fileEntry.size)} • Diubah {formatDateTime(fileEntry.mod_time)}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
          <Badge variant={perm === "editor" ? "accent" : "neutral"}>
            {SHARE_PERMISSION_LABELS[perm]}
          </Badge>
          {share.expires_at && (
            <Badge variant="neutral">s/d {formatDate(share.expires_at)}</Badge>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
        <Button variant="secondary" onClick={() => setPreviewEntry(fileEntry)}>
          <Eye className="h-4 w-4" aria-hidden="true" />
          Pratinjau
        </Button>
        <a
          href={downloadUrl}
          download={fileEntry.name}
          className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Unduh
        </a>
      </div>

      <PreviewModal
        entry={previewEntry}
        onClose={() => setPreviewEntry(null)}
        getPreviewUrl={(path, asText) => api.getSharePreviewUrl(share.token, path, asText)}
        getDownloadUrl={(path) => api.getShareDownloadUrl(share.token, path)}
      />
    </div>
  );
}

function FolderShareBrowser({
  share,
  onAuthLost,
}: {
  share: PublicShareInfo;
  onAuthLost: () => void;
}) {
  const queryClient = useQueryClient();
  const isEditor = share.effective_perm === "editor";
  const rootLabel = share.target_name || "Folder dibagikan";

  const [currentPath, setCurrentPath] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>(getInitialViewMode);
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<ShareMenuState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);

  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameEntry, setRenameEntry] = useState<FileEntry | null>(null);
  const [moveEntries, setMoveEntries] = useState<FileEntry[]>([]);
  const [deleteEntries, setDeleteEntries] = useState<FileEntry[]>([]);

  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<UploadQueue | null>(null);
  const onAuthLostRef = useRef(onAuthLost);
  onAuthLostRef.current = onAuthLost;

  useEffect(() => {
    try {
      window.localStorage.setItem(SHARE_VIEW_MODE_KEY, viewMode);
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
  }, [viewMode]);

  useEffect(() => {
    setSelectedPaths(new Set());
    setMenu(null);
  }, [currentPath, share.token]);

  useEffect(() => {
    setCurrentPath("");
  }, [share.token]);

  const refreshShareFiles = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["share-files", share.token] });
    void queryClient.invalidateQueries({ queryKey: ["public-share", share.token] });
  }, [queryClient, share.token]);

  useEffect(() => {
    if (!isEditor) return;
    const queue = new UploadQueue({
      onChange: (next) => setUploadTasks(next),
      onFileComplete: () => {
        refreshShareFiles();
      },
      onFileError: (_task, errMsg) => {
        if (errMsg.toLowerCase().includes("auth") || errMsg.toLowerCase().includes("passcode")) {
          onAuthLostRef.current();
        }
      },
      onBatchComplete: (summary) => {
        if (summary.failed === 0) {
          if (summary.succeeded === 1 && summary.lastSucceededTask) {
            toast.success(`"${summary.lastSucceededTask.file.name}" berhasil diunggah.`);
          } else {
            toast.success(`${summary.succeeded} file berhasil diunggah.`);
          }
        } else if (summary.succeeded === 0) {
          if (summary.failed === 1 && summary.lastFailedTask) {
            toast.error(
              `Gagal mengunggah "${summary.lastFailedTask.file.name}": ${summary.lastError}`,
            );
          } else {
            toast.error(`Gagal mengunggah ${summary.failed} file.`);
          }
        } else {
          toast.warning(`${summary.succeeded} berhasil diunggah, ${summary.failed} gagal.`);
        }
      },
    });
    queueRef.current = queue;
    setUploadTasks([]);
    return () => {
      queue.reset();
      queueRef.current = null;
    };
  }, [isEditor, refreshShareFiles, share.token]);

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

  const listQuery = useQuery({
    queryKey: ["share-files", share.token, "list", currentPath, sortField, sortDir],
    queryFn: ({ signal }) => api.listShareFiles(share.token, currentPath, sortField, sortDir, signal),
    retry: false,
  });

  useEffect(() => {
    if (listQuery.error instanceof ApiError && listQuery.error.status === 401) {
      onAuthLost();
    }
  }, [listQuery.error, onAuthLost]);

  const shareEntryMapRef = useRef<Map<string, FileEntry>>(new Map());
  const shareViewVersionRef = useRef(0);
  useEffect(() => {
    shareViewVersionRef.current += 1;
    shareEntryMapRef.current.clear();
  }, [share.token, currentPath]);
  const entries = useMemo<FileEntry[]>(() => listQuery.data?.entries ?? [], [listQuery.data?.entries]);

  useEffect(() => {
    for (const entry of entries) {
      shareEntryMapRef.current.set(entry.rel_path, entry);
    }
  }, [entries]);

  const selectedEntries = useMemo(() => {
    const sorted = [...selectedPaths].sort((a, b) => a.length - b.length);
    const roots: string[] = [];
    for (const p of sorted) {
      if (!roots.some((root) => p.startsWith(`${root}/`))) {
        roots.push(p);
      }
    }
    return roots
      .map((p) => shareEntryMapRef.current.get(p) ?? entries.find((e) => e.rel_path === p))
      .filter((e): e is FileEntry => Boolean(e));
  }, [entries, selectedPaths]);

  const shareTreeRows = useMemo<TreeTableRow<FileEntry>[]>(
    () =>
      entries.map((entry) => ({
        id: entry.rel_path,
        data: entry,
        hasChildren: entry.kind === "dir",
      })),
    [entries],
  );

  const loadShareChildren = useCallback(
    async (row: TreeTableRow<FileEntry>): Promise<TreeTableRow<FileEntry>[]> => {
      const version = shareViewVersionRef.current;
      const res = await queryClient.fetchQuery({
        queryKey: ["share-files", share.token, "list", row.data.rel_path, sortField, sortDir],
        queryFn: ({ signal }) =>
          api.listShareFiles(share.token, row.data.rel_path, sortField, sortDir, signal),
      });
      if (version === shareViewVersionRef.current) {
        for (const child of res.entries) {
          shareEntryMapRef.current.set(child.rel_path, child);
        }
      }
      return res.entries.map((child) => ({
        id: child.rel_path,
        data: child,
        hasChildren: child.kind === "dir",
      }));
    },
    [queryClient, share.token, sortDir, sortField],
  );

  const shareTreeSort: TreeTableSort = {
    columnId: sortField,
    direction: sortDir === "asc" ? "ascending" : "descending",
  };

  const handleShareTreeSortChange = (next: TreeTableSort | null) => {
    if (!next) {
      setSortField("name");
      setSortDir("asc");
      return;
    }
    if (next.columnId === "name" || next.columnId === "size" || next.columnId === "modtime") {
      setSortField(next.columnId);
      setSortDir(next.direction === "ascending" ? "asc" : "desc");
    }
  };
  const allSelected = entries.length > 0 && selectedPaths.size === entries.length;
  const crumbs = splitShareBreadcrumbs(rootLabel, currentPath);

  const enqueueUploads = (files: FileList | File[], destRelPath = currentPath) => {
    if (!isEditor || files.length === 0) return;
    queueRef.current?.enqueue(files, {
      kind: "share",
      token: share.token,
      destRelPath,
    });
  };

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenu((prev) => {
      if (restoreFocus && prev?.triggerEl) {
        window.requestAnimationFrame(() => prev.triggerEl.focus());
      }
      return null;
    });
  }, []);

  const openMenu = (entry: FileEntry, triggerEl: HTMLButtonElement) => {
    setMenu((prev) => {
      if (prev && prev.entry.rel_path === entry.rel_path) return null;
      return { entry, triggerEl };
    });
  };

  const toggleSelect = (relPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) setSelectedPaths(new Set());
    else setSelectedPaths(new Set(entries.map((e) => e.rel_path)));
  };

  const handleOpenOrPreview = (entry: FileEntry) => {
    if (entry.kind === "dir") {
      setCurrentPath(entry.rel_path);
    } else {
      setPreviewEntry(entry);
    }
  };

  const handleDownloadSingle = (entry: FileEntry) => {
    const filename = entry.kind === "dir" ? `${entry.name}.zip` : entry.name;
    triggerDownload(api.getShareDownloadUrl(share.token, entry.rel_path), filename);
  };

  const handleDownloadSelected = () => {
    if (selectedEntries.length === 0) return;
    if (selectedEntries.length === 1) {
      handleDownloadSingle(selectedEntries[0]);
      return;
    }
    triggerDownload(
      api.getShareZipDownloadUrl(
        share.token,
        selectedEntries.map((e) => e.rel_path),
      ),
      `${rootLabel}.zip`,
    );
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!isEditor || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!isEditor || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!isEditor || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!isEditor || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    void extractDroppedTree(event.dataTransfer)
      .then((tree) => {
        if (tree.files.length === 0 && tree.dirs.length === 0) return;
        const hasDirs = tree.dirs.length > 0 || tree.files.some((i) => i.relDir.length > 0);
        if (!hasDirs) {
          enqueueUploads(
            tree.files.map((i) => i.file),
            currentPath,
          );
          return;
        }
        return createFoldersAndEnqueue(
          tree.files,
          currentPath,
          (parent, name) => api.shareMkdir(share.token, parent, name),
          (batch, dest) => enqueueUploads(batch, dest),
          tree.dirs,
        ).then(() => {
          void queryClient.invalidateQueries({ queryKey: ["share-files", share.token] });
        });
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Gagal mengunggah folder.");
      });
  };

  const currentFolderName = currentPath
    ? currentPath.split("/").filter(Boolean).pop() || rootLabel
    : rootLabel;

  return (
    <div
      className="relative flex flex-1 flex-col space-y-4 view-enter"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isEditor && isDragging && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)]/80 backdrop-blur-[2px] p-4"
        >
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] px-8 py-10 text-center shadow-[var(--shadow-dialog)]">
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]">
              <FolderUp className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <p className="text-base font-semibold text-[var(--fg)]">
                Lepaskan file untuk mengunggah
              </p>
              <p className="mt-1 text-sm text-[var(--fg-muted)]">
                Tujuan: <span className="font-medium text-[var(--fg)]">{currentFolderName}</span>
              </p>
            </div>
          </div>
        </div>
      )}

      {isEditor && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="sr-only"
          aria-hidden="true"
          tabIndex={-1}
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              enqueueUploads(e.target.files);
            }
            e.target.value = "";
          }}
        />
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={isEditor ? "accent" : "neutral"}>
            {SHARE_PERMISSION_LABELS[share.effective_perm || "viewer"]}
          </Badge>
          {share.expires_at && (
            <Badge variant="neutral">s/d {formatDate(share.expires_at)}</Badge>
          )}
          {share.label && (
            <span className="text-xs text-[var(--fg-muted)]">{share.label}</span>
          )}
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <Breadcrumb
            ariaLabel="Shared folder navigation"
            items={crumbs.map((crumb) => ({
              label: crumb.label,
              onClick: () => setCurrentPath(crumb.path),
            }))}
          />

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isEditor ? (
              <>
                <Button variant="secondary" size="sm" onClick={() => setNewFolderOpen(true)}>
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                  Folder baru
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    if (fileInputRef.current) {
                      fileInputRef.current.value = "";
                      fileInputRef.current.click();
                    }
                  }}
                >
                  <FolderUp className="h-4 w-4" aria-hidden="true" />
                  Unggah
                </Button>
              </>
            ) : (
              entries.length > 0 && (
                <a
                  href={api.getShareDownloadUrl(share.token, currentPath)}
                  download={`${currentFolderName}.zip`}
                  className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition-colors"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Unduh ZIP
                </a>
              )
            )}

            <div className="flex items-center gap-1.5">
              <Select
                aria-label="Urutkan berdasarkan"
                value={sortField}
                onValueChange={(val) => setSortField(val as SortField)}
                options={SORT_OPTIONS}
                className="w-28"
              />
              <Button
                variant="secondary"
                size="icon"
                aria-label={sortDir === "asc" ? "Urutkan menurun" : "Urutkan menaik"}
                title={sortDir === "asc" ? "Menaik (A-Z)" : "Menurun (Z-A)"}
                onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
              >
                {sortDir === "asc" ? (
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <ArrowDown className="h-4 w-4" aria-hidden="true" />
                )}
              </Button>
            </div>

            <ViewModeToggle value={viewMode} onChange={setViewMode} />
          </div>
        </div>
      </div>

      {selectedEntries.length > 0 && (
        <div
          role="region"
          aria-label="Aksi item terpilih"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-2.5"
        >
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold tabular-nums text-[var(--accent-soft-fg)]">
              {selectedEntries.length} dipilih
            </span>
            <button
              type="button"
              onClick={() => setSelectedPaths(new Set())}
              className="rounded px-2 py-1 text-xs font-medium text-[var(--accent-soft-fg)] hover:underline"
            >
              Batalkan
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="sm" onClick={handleDownloadSelected}>
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              {selectedEntries.length === 1 && selectedEntries[0].kind === "file"
                ? "Unduh"
                : "Unduh ZIP"}
            </Button>
            {isEditor && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setMoveEntries(selectedEntries)}
                >
                  <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                  Pindahkan
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => setDeleteEntries(selectedEntries)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Hapus ke Sampah
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {listQuery.isLoading ? (
        viewMode === "grid" ? (
          <FileGridSkeleton />
        ) : (
          <FileListSkeleton rows={5} />
        )
      ) : listQuery.isError ? (
        <ErrorState
          message={
            listQuery.error instanceof Error
              ? listQuery.error.message
              : "Gagal memuat daftar file."
          }
          onRetry={() => void listQuery.refetch()}
        />
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-14 text-center">
          <div className="mx-auto mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
            <Folder className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-[var(--fg)]">Folder ini masih kosong</p>
          {isEditor && (
            <>
              <p className="mt-1 text-sm text-[var(--fg-muted)]">
                Tarik dan lepas file ke area ini, atau gunakan tombol di bawah.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <Button variant="secondary" onClick={() => setNewFolderOpen(true)}>
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                  Folder baru
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (fileInputRef.current) {
                      fileInputRef.current.value = "";
                      fileInputRef.current.click();
                    }
                  }}
                >
                  <FolderUp className="h-4 w-4" aria-hidden="true" />
                  Unggah file
                </Button>
              </div>
            </>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="inline-flex min-h-[36px] items-center gap-2 rounded-md px-2 text-xs font-medium text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "inline-flex h-4 w-4 items-center justify-center rounded border",
                  allSelected
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "border-[var(--border-strong)] bg-[var(--surface)]",
                )}
              >
                {allSelected && <Check className="h-3 w-3" />}
              </span>
              {allSelected ? "Batalkan pilih semua" : "Pilih semua"}
            </button>
            <span className="text-xs tabular-nums text-[var(--fg-muted)]">
              {entries.length} item
            </span>
          </div>

          <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3">
            {entries.map((entry) => {
              const { Icon, colorClass } = getEntryIcon(entry);
              const selected = selectedPaths.has(entry.rel_path);
              return (
                <li
                  key={entry.rel_path}
                  className={cn(
                    "group relative flex flex-col rounded-xl border bg-[var(--surface)] transition-colors",
                    selected
                      ? "border-[var(--accent)] bg-[var(--accent-soft)]/40"
                      : "border-[var(--border)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)]",
                  )}
                >
                  <div className="flex items-center justify-between px-2 pt-2">
                    <label className="inline-flex h-10 w-10 sm:h-8 sm:w-8 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--surface-muted)]">
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => toggleSelect(entry.rel_path)}
                        aria-label={`Pilih ${entry.name}`}
                        className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
                      />
                    </label>
                    <button
                      type="button"
                      aria-label={`Aksi untuk ${entry.name}`}
                      aria-haspopup="menu"
                      aria-expanded={menu?.entry.rel_path === entry.rel_path}
                      onClick={(e) => openMenu(entry, e.currentTarget)}
                      className="inline-flex h-10 w-10 sm:h-8 sm:w-8 items-center justify-center rounded-md text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)]"
                    >
                      <MoreVertical className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleOpenOrPreview(entry)}
                    className="flex flex-1 flex-col items-start gap-2.5 px-3 pb-3.5 pt-1 text-left min-w-0"
                  >
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--surface-muted)]">
                      <Icon className={cn("h-5 w-5", colorClass)} aria-hidden="true" />
                    </span>
                    <div className="w-full min-w-0">
                      <p
                        className="truncate text-sm font-medium text-[var(--fg)]"
                        title={entry.name}
                      >
                        {entry.name}
                      </p>
                      <p className="mt-0.5 truncate text-xs tabular-nums text-[var(--fg-muted)]">
                        {entry.kind === "dir" ? "Folder" : formatBytes(entry.size)}
                      </p>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <TreeTable<FileEntry>
          key={`${share.token}:${currentPath}:${listQuery.dataUpdatedAt}`}
          rows={shareTreeRows}
          label="Daftar file dan folder dibagikan"
          selectable
          selected={[...selectedPaths]}
          onSelectedChange={(ids) => setSelectedPaths(new Set(ids))}
          sort={shareTreeSort}
          onSortChange={handleShareTreeSortChange}
          loadChildren={loadShareChildren}
          rowLabel={(entry) => entry.name}
          onRowActivate={(row) => handleOpenOrPreview(row.data)}
          columns={
            [
              {
                id: "name",
                header: "Nama",
                width: "minmax(0, 1fr)",
                sortValue: (entry) => `${entry.kind === "dir" ? "0" : "1"}-${entry.name}`,
                cell: (entry) => {
                  const { Icon, colorClass } = getEntryIcon(entry);
                  return (
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)]">
                        <Icon className={cn("h-4 w-4", colorClass)} aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        {entry.kind === "dir" ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenOrPreview(entry);
                            }}
                            className="block max-w-full truncate text-left text-sm font-medium text-[var(--fg)] hover:text-[var(--accent)] hover:underline"
                          >
                            {entry.name}
                          </button>
                        ) : (
                          <span className="block truncate text-sm font-medium text-[var(--fg)]">
                            {entry.name}
                          </span>
                        )}
                        <span className="block truncate text-xs tabular-nums text-[var(--fg-muted)] sm:hidden">
                          {entry.kind === "dir" ? "Folder" : formatBytes(entry.size)}
                        </span>
                      </div>
                    </div>
                  );
                },
              },
              {
                id: "size",
                header: "Ukuran",
                width: "120px",
                align: "end",
                hideBelow: 640,
                sortValue: (entry) => (entry.kind === "dir" ? -1 : entry.size),
                cell: (entry) => (
                  <span className="text-sm tabular-nums text-[var(--fg-muted)]">
                    {entry.kind === "dir" ? "-" : formatBytes(entry.size)}
                  </span>
                ),
              },
              {
                id: "modtime",
                header: "Diubah",
                width: "170px",
                hideBelow: 768,
                sortValue: (entry) => new Date(entry.mod_time).getTime() || 0,
                cell: (entry) => (
                  <span className="truncate text-xs tabular-nums text-[var(--fg-muted)]">
                    {formatDateTime(entry.mod_time)}
                  </span>
                ),
              },
              {
                id: "actions",
                header: "",
                width: "48px",
                align: "end",
                cell: (entry) => (
                  <button
                    type="button"
                    aria-label={`Aksi untuk ${entry.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menu?.entry.rel_path === entry.rel_path}
                    onClick={(e) => {
                      e.stopPropagation();
                      openMenu(entry, e.currentTarget);
                    }}
                    className="inline-flex min-h-[38px] min-w-[38px] sm:min-h-[32px] sm:min-w-[32px] items-center justify-center rounded-lg text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)]"
                  >
                    <MoreVertical className="h-4 w-4" aria-hidden="true" />
                  </button>
                ),
              },
            ] satisfies TreeTableColumn<FileEntry>[]
          }
        />
      )}

      <ActionMenu
        open={Boolean(menu)}
        anchorEl={menu?.triggerEl ?? null}
        ariaLabel={menu ? `Aksi untuk ${menu.entry.name}` : "Aksi item"}
        items={
          menu
            ? ([
                {
                  key: "open",
                  label: menu.entry.kind === "dir" ? "Buka folder" : "Pratinjau",
                  Icon: menu.entry.kind === "dir" ? Folder : Eye,
                  onSelect: () => handleOpenOrPreview(menu.entry),
                },
                {
                  key: "download",
                  label: menu.entry.kind === "dir" ? "Unduh ZIP" : "Unduh",
                  Icon: Download,
                  onSelect: () => handleDownloadSingle(menu.entry),
                },
                ...(isEditor
                  ? [
                      {
                        key: "rename",
                        label: "Ubah Nama",
                        Icon: Pencil,
                        onSelect: () => setRenameEntry(menu.entry),
                      },
                      {
                        key: "move",
                        label: "Pindahkan",
                        Icon: FolderInput,
                        onSelect: () => setMoveEntries([menu.entry]),
                      },
                      {
                        key: "delete",
                        label: "Hapus ke Sampah",
                        Icon: Trash2,
                        danger: true,
                        onSelect: () => setDeleteEntries([menu.entry]),
                      },
                    ]
                  : []),
              ] satisfies ActionMenuItem[])
            : []
        }
        onClose={closeMenu}
      />

      <PreviewModal
        entry={previewEntry}
        onClose={() => setPreviewEntry(null)}
        getPreviewUrl={(path, asText) => api.getSharePreviewUrl(share.token, path, asText)}
        getDownloadUrl={(path) => api.getShareDownloadUrl(share.token, path)}
      />

      {isEditor && (
        <>
          <ShareNewFolderDialog
            open={newFolderOpen}
            onOpenChange={setNewFolderOpen}
            token={share.token}
            parentPath={currentPath}
            rootLabel={rootLabel}
            onCreated={refreshShareFiles}
          />
          <ShareRenameDialog
            token={share.token}
            entry={renameEntry}
            onClose={() => setRenameEntry(null)}
            onRenamed={refreshShareFiles}
          />
          <ShareMoveDialog
            token={share.token}
            rootLabel={rootLabel}
            entries={moveEntries}
            currentDir={currentPath}
            onClose={() => setMoveEntries([])}
            onMoved={() => {
              setSelectedPaths(new Set());
              refreshShareFiles();
            }}
          />
          <ShareDeleteDialog
            token={share.token}
            entries={deleteEntries}
            onClose={() => setDeleteEntries([])}
            onDeleted={() => {
              setSelectedPaths(new Set());
              refreshShareFiles();
            }}
          />
          <UploadTray
            tasks={uploadTasks}
            onRetry={(taskId) => queueRef.current?.retry(taskId)}
            onCancel={(taskId) => queueRef.current?.cancel(taskId)}
            onClearFinished={() => queueRef.current?.clearCompleted()}
          />
        </>
      )}
    </div>
  );
}

export function PublicShareView({
  token,
  theme,
  onToggleTheme,
  isAuthenticated,
  onNavigate,
}: {
  token: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  isAuthenticated: boolean;
  onNavigate: (path: string) => void;
}) {
  const queryClient = useQueryClient();

  const metaQuery = useQuery({
    queryKey: ["public-share", token],
    queryFn: () => api.getPublicShare(token),
    retry: false,
  });

  const refreshMeta = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["public-share", token] });
  }, [queryClient, token]);

  const loginHref = `/login?next=${encodeURIComponent(`/s/${token}`)}`;

  let content: ReactNode;

  if (metaQuery.isLoading) {
    content = (
      <div className="mx-auto my-auto w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-3">
        <Skeleton className="h-6 w-44" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-10 w-32" />
      </div>
    );
  } else if (metaQuery.isError) {
    const status = metaQuery.error instanceof ApiError ? metaQuery.error.status : 0;
    if (status === 401) {
      content = (
        <StatusCard
          icon={<LogIn className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />}
          title="Perlu masuk"
          message="Silakan masuk ke akun Anda untuk membuka link berbagi ini."
          action={
            <a
              href={loginHref}
              onClick={(e) => {
                e.preventDefault();
                onNavigate(loginHref);
              }}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              Masuk untuk membuka
            </a>
          }
        />
      );
    } else if (status === 403) {
      content = (
        <StatusCard
          icon={<ShieldAlert className="h-6 w-6 text-[var(--danger)]" aria-hidden="true" />}
          title="Akses ditolak"
          message="Akun Anda tidak memiliki akses ke link ini."
          action={
            isAuthenticated ? (
              <Button variant="secondary" onClick={() => onNavigate("/")}>
                Kembali ke Drive Saya
              </Button>
            ) : (
              <a
                href={loginHref}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(loginHref);
                }}
                className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition-colors"
              >
                Ganti akun
              </a>
            )
          }
        />
      );
    } else if (status === 404 || status === 410) {
      content = (
        <StatusCard
          icon={<AlertCircle className="h-6 w-6 text-[var(--warning)]" aria-hidden="true" />}
          title={status === 410 ? "Link tidak lagi aktif" : "Link tidak ditemukan"}
          message={
            status === 410
              ? "Link ini sudah dicabut atau kedaluwarsa."
              : "Link tidak ditemukan atau file aslinya sudah tidak tersedia."
          }
          action={
            isAuthenticated ? (
              <Button variant="secondary" onClick={() => onNavigate("/")}>
                Kembali ke Drive Saya
              </Button>
            ) : undefined
          }
        />
      );
    } else {
      content = (
        <StatusCard
          icon={<AlertCircle className="h-6 w-6 text-[var(--danger)]" aria-hidden="true" />}
          title="Gagal memuat link"
          message={
            metaQuery.error instanceof Error
              ? metaQuery.error.message
              : "Tidak dapat terhubung ke server."
          }
          action={
            <Button variant="primary" onClick={() => void metaQuery.refetch()}>
              Coba lagi
            </Button>
          }
        />
      );
    }
  } else {
    const share = metaQuery.data!;

    if (share.requires_login && !share.unlocked) {
      content = (
        <StatusCard
          icon={<LogIn className="h-6 w-6 text-[var(--accent)]" aria-hidden="true" />}
          title="Masuk untuk membuka"
          message={`"${share.target_name || "Item dibagikan"}" dibagikan hanya kepada pengguna tertentu.`}
          action={
            <a
              href={loginHref}
              onClick={(e) => {
                e.preventDefault();
                onNavigate(loginHref);
              }}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              <LogIn className="h-4 w-4" aria-hidden="true" />
              Masuk untuk membuka
            </a>
          }
        />
      );
    } else if (share.requires_passcode && !share.unlocked) {
      content = (
        <PasscodeUnlockForm
          token={token}
          targetName={share.target_name}
          label={share.label}
          onUnlocked={refreshMeta}
        />
      );
    } else if (share.effective_perm === "uploader") {
      content = (
        <DropBoxView
          share={share}
          onUploadedRefresh={refreshMeta}
          onAuthLost={refreshMeta}
        />
      );
    } else if (share.target_kind === "file") {
      content = <SingleFileShareView share={share} onAuthLost={refreshMeta} />;
    } else {
      content = <FolderShareBrowser share={share} onAuthLost={refreshMeta} />;
    }
  }

  return (
    <ShareShell
      theme={theme}
      onToggleTheme={onToggleTheme}
      isAuthenticated={isAuthenticated}
      onNavigate={onNavigate}
    >
      {content}
    </ShareShell>
  );
}
