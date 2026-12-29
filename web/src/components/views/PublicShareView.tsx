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
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  LayoutGrid,
  List,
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
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api";
import { formatBytes, formatDate, formatDateTime } from "../../lib/format";
import type { ThemeMode } from "../../lib/theme";
import { UploadQueue, type UploadTask } from "../../lib/uploader";
import { cn } from "../../lib/utils";
import type { FileEntry, PublicShareInfo, SortDirection, SortField } from "../../types";
import { PreviewModal } from "../features/PreviewModal";
import { SHARE_PERMISSION_LABELS } from "../features/ShareDialog";
import { UploadTray } from "../features/UploadTray";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { SatchelLogo } from "../ui/SatchelLogo";
import { Select, type SelectOption } from "../ui/Select";
import { Skeleton } from "../ui/Skeleton";

type ViewMode = "list" | "grid";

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

function getEntryIcon(entry: { kind: "file" | "dir"; name: string }) {
  if (entry.kind === "dir") return { Icon: Folder, colorClass: "text-[var(--accent)]" };
  const ext = entry.name.includes(".")
    ? entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase()
    : "";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg", ".ico"].includes(ext)) {
    return { Icon: FileImage, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".mp4", ".webm", ".mov", ".m4v", ".ogv"].includes(ext)) {
    return { Icon: FileVideo, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus"].includes(ext)) {
    return { Icon: FileAudio, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".zip", ".tar", ".gz", ".7z", ".rar", ".bz2", ".xz"].includes(ext)) {
    return { Icon: FileArchive, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".csv", ".xls", ".xlsx", ".ods"].includes(ext)) {
    return { Icon: FileSpreadsheet, colorClass: "text-[var(--fg-muted)]" };
  }
  if (
    [
      ".js",
      ".mjs",
      ".ts",
      ".tsx",
      ".jsx",
      ".go",
      ".py",
      ".rs",
      ".json",
      ".yaml",
      ".yml",
      ".toml",
      ".html",
      ".htm",
      ".xml",
      ".css",
      ".sql",
      ".sh",
    ].includes(ext)
  ) {
    return { Icon: FileCode2, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".pdf", ".txt", ".md", ".doc", ".docx", ".odt"].includes(ext)) {
    return { Icon: FileText, colorClass: "text-[var(--fg-muted)]" };
  }
  return { Icon: FileIcon, colorClass: "text-[var(--fg-muted)]" };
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
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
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
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6 sm:py-8">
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
        toast.success(`"${task.file.name}" berhasil diunggah.`);
      },
      onFileError: (task, errMsg) => {
        if (errMsg.toLowerCase().includes("auth") || errMsg.toLowerCase().includes("passcode")) {
          onAuthLostRef.current();
        }
        toast.error(`Gagal mengunggah "${task.file.name}": ${errMsg}`);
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

  const enqueueFiles = (files: FileList | File[]) => {
    if (files.length === 0) return;
    queueRef.current?.enqueue(files, {
      kind: "share",
      token: share.token,
      destRelPath: "",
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

  const hasUploadCap = share.max_upload_bytes !== null && share.max_upload_bytes >= 0;
  const uploadCapBytes = share.max_upload_bytes ?? 0;
  const capPct =
    hasUploadCap && uploadCapBytes > 0
      ? Math.min(100, Math.round((share.uploaded_bytes / uploadCapBytes) * 100))
      : hasUploadCap && uploadCapBytes === 0
        ? 100
        : 0;
  const capReached = hasUploadCap && share.uploaded_bytes >= uploadCapBytes;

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
    if (!capReached && event.dataTransfer.files.length > 0) {
      enqueueFiles(event.dataTransfer.files);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 view-enter">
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
              {formatBytes(share.uploaded_bytes)} / {formatBytes(uploadCapBytes)}
            </span>
          </div>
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
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--fg-muted)]">
            <span>{capReached ? "Batas unggahan sudah tercapai." : `${capPct}% terpakai`}</span>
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

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        size="md"
        title={`Pindahkan ${entries.length} item`}
        description={`Pilih folder tujuan di dalam "${rootLabel}".`}
      >
        <div className="space-y-4">
          <nav
            aria-label="Lokasi tujuan dalam folder dibagikan"
            className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs"
          >
            {crumbs.map((crumb, idx) => {
              const isLast = idx === crumbs.length - 1;
              return (
                <div key={crumb.path || "share-root"} className="flex items-center gap-1 min-w-0">
                  {idx > 0 && (
                    <ChevronRight
                      className="h-3.5 w-3.5 shrink-0 text-[var(--fg-muted)]"
                      aria-hidden="true"
                    />
                  )}
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => setBrowsePath(crumb.path)}
                    className={cn(
                      "rounded px-1.5 py-1 truncate max-w-[160px] min-h-[32px] sm:min-h-[26px]",
                      isLast
                        ? "font-semibold text-[var(--fg)] cursor-default"
                        : "text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]",
                    )}
                  >
                    {crumb.label}
                  </button>
                </div>
              );
            })}
          </nav>

          <div className="min-h-[180px] max-h-[280px] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]">
            {listQuery.isLoading ? (
              <div className="p-3 space-y-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-3/4" />
              </div>
            ) : listQuery.isError ? (
              <div className="p-4 text-center text-sm text-[var(--danger-soft-fg)]">
                Gagal memuat daftar folder.
              </div>
            ) : folders.length === 0 ? (
              <div className="flex h-[180px] items-center justify-center px-4 text-center text-sm text-[var(--fg-muted)]">
                Tidak ada subfolder di lokasi ini.
              </div>
            ) : (
              <ul className="divide-y divide-[var(--border)]">
                {folders.map((folder) => {
                  const blocked = isDescendantOrSelf(folder.rel_path, sourcePaths);
                  return (
                    <li key={folder.rel_path}>
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => setBrowsePath(folder.rel_path)}
                        className="flex w-full min-h-[44px] sm:min-h-[40px] items-center justify-between gap-2 px-3 text-left text-sm text-[var(--fg)] hover:bg-[var(--surface-elevated)] disabled:opacity-45 disabled:hover:bg-transparent"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Folder
                            className="h-4 w-4 shrink-0 text-[var(--accent)]"
                            aria-hidden="true"
                          />
                          <span className="truncate">{folder.name}</span>
                        </span>
                        <ChevronRight
                          className="h-4 w-4 shrink-0 text-[var(--fg-muted)]"
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {isDescendantOrSelf(browsePath, sourcePaths) && (
            <p className="text-xs text-[var(--warning-soft-fg)]">
              Tidak dapat memilih folder yang sama atau berada di dalam item sumber.
            </p>
          )}
          {!isDescendantOrSelf(browsePath, sourcePaths) && isSameDirMove && (
            <p className="text-xs text-[var(--fg-muted)]">
              Item sudah berada di folder ini. Pilih folder lain.
            </p>
          )}
          {error && (
            <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
              {error}
            </p>
          )}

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
  top: number;
  left: number;
  triggerEl: HTMLButtonElement;
}

function ShareEntryActionMenu({
  menu,
  isEditor,
  onClose,
  onOpenOrPreview,
  onDownload,
  onRename,
  onMove,
  onDelete,
}: {
  menu: ShareMenuState;
  isEditor: boolean;
  onClose: (restoreFocus?: boolean) => void;
  onOpenOrPreview: (entry: FileEntry) => void;
  onDownload: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  onMove: (entry: FileEntry) => void;
  onDelete: (entry: FileEntry) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    window.requestAnimationFrame(() => {
      itemRefs.current[0]?.focus();
    });
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !menu.triggerEl.contains(target)) {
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
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [menu.triggerEl, onClose]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    if (items.length === 0) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(idx + 1) % items.length].focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(idx - 1 + items.length) % items.length].focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1].focus();
    }
  };

  const actions = [
    {
      key: "open",
      label: menu.entry.kind === "dir" ? "Buka folder" : "Pratinjau",
      Icon: menu.entry.kind === "dir" ? Folder : Eye,
      danger: false,
      onClick: () => onOpenOrPreview(menu.entry),
    },
    {
      key: "download",
      label: menu.entry.kind === "dir" ? "Unduh ZIP" : "Unduh",
      Icon: Download,
      danger: false,
      onClick: () => onDownload(menu.entry),
    },
    ...(isEditor
      ? [
          {
            key: "rename",
            label: "Ubah Nama",
            Icon: Pencil,
            danger: false,
            onClick: () => onRename(menu.entry),
          },
          {
            key: "move",
            label: "Pindahkan",
            Icon: FolderInput,
            danger: false,
            onClick: () => onMove(menu.entry),
          },
          {
            key: "delete",
            label: "Hapus ke Sampah",
            Icon: Trash2,
            danger: true,
            onClick: () => onDelete(menu.entry),
          },
        ]
      : []),
  ];

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Aksi untuk ${menu.entry.name}`}
      onKeyDown={handleKeyDown}
      style={{ top: menu.top, left: menu.left }}
      className="fixed z-50 w-52 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[var(--shadow-popover)]"
    >
      {actions.map((action, idx) => {
        const Icon = action.Icon;
        return (
          <button
            key={action.key}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="menuitem"
            onClick={() => {
              onClose(false);
              action.onClick();
            }}
            className={cn(
              "flex w-full min-h-[44px] sm:min-h-[34px] items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors focus:outline-none",
              action.danger
                ? "text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)] focus:bg-[var(--danger-soft)]"
                : "text-[var(--fg)] hover:bg-[var(--surface-elevated)] focus:bg-[var(--surface-elevated)]",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{action.label}</span>
          </button>
        );
      })}
    </div>
  );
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
      onFileComplete: (task) => {
        refreshShareFiles();
        toast.success(`"${task.file.name}" berhasil diunggah.`);
      },
      onFileError: (task, errMsg) => {
        if (errMsg.toLowerCase().includes("auth") || errMsg.toLowerCase().includes("passcode")) {
          onAuthLostRef.current();
        }
        toast.error(`Gagal mengunggah "${task.file.name}": ${errMsg}`);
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
    queryFn: () => api.listShareFiles(share.token, currentPath, sortField, sortDir),
    retry: false,
  });

  useEffect(() => {
    if (listQuery.error instanceof ApiError && listQuery.error.status === 401) {
      onAuthLost();
    }
  }, [listQuery.error, onAuthLost]);

  const entries = useMemo<FileEntry[]>(() => listQuery.data?.entries ?? [], [listQuery.data?.entries]);
  const selectedEntries = useMemo(
    () => entries.filter((e) => selectedPaths.has(e.rel_path)),
    [entries, selectedPaths],
  );
  const allSelected = entries.length > 0 && selectedPaths.size === entries.length;
  const crumbs = splitShareBreadcrumbs(rootLabel, currentPath);

  const enqueueUploads = (files: FileList | File[]) => {
    if (!isEditor || files.length === 0) return;
    queueRef.current?.enqueue(files, {
      kind: "share",
      token: share.token,
      destRelPath: currentPath,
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
      const rect = triggerEl.getBoundingClientRect();
      const menuWidth = 208;
      const estimatedHeight = isEditor ? 240 : 108;
      const padding = 8;
      const left = Math.max(
        padding,
        Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - padding),
      );
      const spaceBelow = window.innerHeight - rect.bottom - padding;
      const top =
        spaceBelow < estimatedHeight && rect.top > estimatedHeight
          ? Math.max(padding, rect.top - estimatedHeight)
          : Math.min(window.innerHeight - estimatedHeight - padding, rect.bottom + 4);
      return { entry, top: Math.max(padding, top), left, triggerEl };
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
    if (event.dataTransfer.files.length > 0) {
      enqueueUploads(event.dataTransfer.files);
    }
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
          <nav
            aria-label="Navigasi folder dibagikan"
            className="flex flex-wrap items-center gap-1 min-w-0"
          >
            {crumbs.map((crumb, idx) => {
              const isLast = idx === crumbs.length - 1;
              return (
                <div key={crumb.path || "share-root"} className="flex items-center gap-1 min-w-0">
                  {idx > 0 && (
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-[var(--fg-muted)]"
                      aria-hidden="true"
                    />
                  )}
                  {isLast ? (
                    <h1
                      aria-current="page"
                      className="truncate text-xl font-semibold tracking-[-0.02em] text-[var(--fg)] max-w-[260px] sm:max-w-[360px]"
                    >
                      {crumb.label}
                    </h1>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCurrentPath(crumb.path)}
                      className="min-h-[44px] sm:min-h-[34px] rounded-lg px-2 text-sm sm:text-base font-medium text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)] transition-colors truncate max-w-[200px]"
                    >
                      {crumb.label}
                    </button>
                  )}
                </div>
              );
            })}
          </nav>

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

            <div
              role="group"
              aria-label="Mode tampilan"
              className="inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === "list"}
                aria-label="Tampilan daftar"
                onClick={() => setViewMode("list")}
                className={cn(
                  "inline-flex min-h-[40px] min-w-[40px] sm:min-h-[30px] sm:min-w-[30px] items-center justify-center rounded-md transition-colors",
                  viewMode === "list"
                    ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]"
                    : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
                )}
              >
                <List className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "grid"}
                aria-label="Tampilan grid"
                onClick={() => setViewMode("grid")}
                className={cn(
                  "inline-flex min-h-[40px] min-w-[40px] sm:min-h-[30px] sm:min-w-[30px] items-center justify-center rounded-md transition-colors",
                  viewMode === "grid"
                    ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]"
                    : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
                )}
              >
                <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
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
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
              >
                <Skeleton className="h-10 w-10 rounded-lg" />
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2.5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        )
      ) : listQuery.isError ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex items-start gap-2.5 text-sm text-[var(--danger-soft-fg)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {listQuery.error instanceof Error
                ? listQuery.error.message
                : "Gagal memuat daftar file."}
            </span>
          </div>
          <Button variant="secondary" onClick={() => void listQuery.refetch()}>
            Coba lagi
          </Button>
        </div>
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

          <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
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
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="hidden md:grid grid-cols-[40px_minmax(0,2fr)_110px_170px_44px] items-center gap-3 rounded-t-xl border-b border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-xs font-medium text-[var(--fg-muted)]">
            <div className="flex items-center justify-center">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                aria-label="Pilih semua item"
                className="h-4 w-4 accent-[var(--accent)] cursor-pointer"
              />
            </div>
            <span>Nama</span>
            <span>Ukuran</span>
            <span>Diubah</span>
            <span className="sr-only">Aksi</span>
          </div>

          <ul className="divide-y divide-[var(--border)]">
            {entries.map((entry, idx) => {
              const { Icon, colorClass } = getEntryIcon(entry);
              const selected = selectedPaths.has(entry.rel_path);
              const isLast = idx === entries.length - 1;
              return (
                <li
                  key={entry.rel_path}
                  className={cn(
                    "flex items-center gap-2 md:grid md:grid-cols-[40px_minmax(0,2fr)_110px_170px_44px] md:gap-3 px-2 sm:px-3 py-1.5 transition-colors",
                    isLast && "rounded-b-xl",
                    idx === 0 && "md:rounded-t-none rounded-t-xl",
                    selected
                      ? "bg-[var(--accent-soft)]/50"
                      : "hover:bg-[var(--surface-elevated)]",
                  )}
                >
                  <label className="inline-flex h-11 w-10 sm:h-9 shrink-0 cursor-pointer items-center justify-center rounded-md">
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
                    onClick={() => handleOpenOrPreview(entry)}
                    className="flex min-h-[44px] sm:min-h-[40px] min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)]">
                      <Icon className={cn("h-4 w-4", colorClass)} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-[var(--fg)]">
                        {entry.name}
                      </span>
                      <span className="block truncate text-xs tabular-nums text-[var(--fg-muted)] md:hidden">
                        {entry.kind === "dir"
                          ? "Folder"
                          : `${formatBytes(entry.size)} • ${formatDateTime(entry.mod_time)}`}
                      </span>
                    </span>
                  </button>

                  <span className="hidden md:block text-sm tabular-nums text-[var(--fg-muted)]">
                    {entry.kind === "dir" ? "—" : formatBytes(entry.size)}
                  </span>

                  <span className="hidden md:block text-xs tabular-nums text-[var(--fg-muted)]">
                    {formatDateTime(entry.mod_time)}
                  </span>

                  <div className="flex shrink-0 items-center justify-end">
                    <button
                      type="button"
                      aria-label={`Aksi untuk ${entry.name}`}
                      aria-haspopup="menu"
                      aria-expanded={menu?.entry.rel_path === entry.rel_path}
                      onClick={(e) => openMenu(entry, e.currentTarget)}
                      className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] items-center justify-center rounded-lg text-[var(--fg-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--fg)]"
                    >
                      <MoreVertical className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {menu && (
        <ShareEntryActionMenu
          menu={menu}
          isEditor={isEditor}
          onClose={closeMenu}
          onOpenOrPreview={handleOpenOrPreview}
          onDownload={handleDownloadSingle}
          onRename={(entry) => setRenameEntry(entry)}
          onMove={(entry) => setMoveEntries([entry])}
          onDelete={(entry) => setDeleteEntries([entry])}
        />
      )}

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
