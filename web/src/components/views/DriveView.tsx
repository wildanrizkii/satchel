import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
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
  MoreVertical,
  Pencil,
  Search,
  Share2,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { FileEntry, SortDirection, SortField } from "../../types";
import {
  DeleteToTrashDialog,
  MoveCopyDialog,
  RenameDialog,
} from "../features/FileContextModals";
import { PreviewModal } from "../features/PreviewModal";
import { ShareDialog, type ShareDialogTarget } from "../features/ShareDialog";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Select, type SelectOption } from "../ui/Select";
import { Skeleton } from "../ui/Skeleton";

type ViewMode = "list" | "grid";

const VIEW_MODE_KEY = "satchel:drive-view-mode";

const SORT_OPTIONS: SelectOption[] = [
  { value: "name", label: "Nama" },
  { value: "size", label: "Ukuran" },
  { value: "modtime", label: "Diubah" },
];

function getInitialViewMode(): ViewMode {
  if (typeof window === "undefined") return "list";
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_KEY);
    return saved === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

function getEntryIcon(entry: FileEntry) {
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

function splitBreadcrumbs(relPath: string): Array<{ label: string; path: string }> {
  const clean = relPath.replace(/^\/+|\/+$/g, "");
  const crumbs: Array<{ label: string; path: string }> = [{ label: "Drive Saya", path: "" }];
  if (!clean) return crumbs;
  let acc = "";
  for (const part of clean.split("/").filter(Boolean)) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function parentFolderLabel(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  if (idx === -1) return "Drive Saya";
  return relPath.slice(0, idx);
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function triggerUrlDownload(url: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

interface MenuState {
  entry: FileEntry;
  top: number;
  left: number;
  triggerEl: HTMLButtonElement;
}

function EntryActionMenu({
  menu,
  onClose,
  onOpenOrPreview,
  onDownload,
  onShare,
  onRename,
  onMove,
  onCopy,
  onDelete,
}: {
  menu: MenuState;
  onClose: (restoreFocus?: boolean) => void;
  onOpenOrPreview: (entry: FileEntry) => void;
  onDownload: (entry: FileEntry) => void;
  onShare: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  onMove: (entry: FileEntry) => void;
  onCopy: (entry: FileEntry) => void;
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
      label: "Unduh",
      Icon: Download,
      danger: false,
      onClick: () => onDownload(menu.entry),
    },
    {
      key: "share",
      label: "Bagikan",
      Icon: Share2,
      danger: false,
      onClick: () => onShare(menu.entry),
    },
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
      key: "copy",
      label: "Salin",
      Icon: Copy,
      danger: false,
      onClick: () => onCopy(menu.entry),
    },
    {
      key: "delete",
      label: "Hapus ke Sampah",
      Icon: Trash2,
      danger: true,
      onClick: () => onDelete(menu.entry),
    },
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

export interface DriveViewProps {
  currentPath: string;
  onNavigatePath: (path: string) => void;
  searchQuery: string;
  onClearSearch: () => void;
  onUploadFiles: (files: FileList | File[], destPath: string) => void;
  onOpenNewFolder: () => void;
  onOpenUploadPicker: () => void;
  baseUrl?: string;
}

export function DriveView({
  currentPath,
  onNavigatePath,
  searchQuery,
  onClearSearch,
  onUploadFiles,
  onOpenNewFolder,
  onOpenUploadPicker,
  baseUrl,
}: DriveViewProps) {
  const [viewMode, setViewMode] = useState<ViewMode>(getInitialViewMode);
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);

  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareDialogTarget | null>(null);
  const [renameEntry, setRenameEntry] = useState<FileEntry | null>(null);
  const [moveCopyState, setMoveCopyState] = useState<{
    mode: "move" | "copy";
    entries: FileEntry[];
  } | null>(null);
  const [deleteEntries, setDeleteEntries] = useState<FileEntry[]>([]);

  const dragDepthRef = useRef(0);
  const isSearching = searchQuery.trim().length > 0;

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_MODE_KEY, viewMode);
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
  }, [viewMode]);

  useEffect(() => {
    setSelectedPaths(new Set());
    setMenu(null);
  }, [currentPath, searchQuery]);

  const listQuery = useQuery({
    queryKey: ["files", "list", currentPath, sortField, sortDir],
    queryFn: () => api.listFiles(currentPath, sortField, sortDir),
    enabled: !isSearching,
  });

  const searchResultsQuery = useQuery({
    queryKey: ["files", "search", currentPath, searchQuery.trim()],
    queryFn: () => api.searchFiles(currentPath, searchQuery.trim()),
    enabled: isSearching,
  });

  const activeQuery = isSearching ? searchResultsQuery : listQuery;
  const entries = useMemo<FileEntry[]>(() => {
    if (isSearching) {
      return searchResultsQuery.data?.entries ?? [];
    }
    return listQuery.data?.entries ?? [];
  }, [isSearching, listQuery.data?.entries, searchResultsQuery.data?.entries]);

  const selectedEntries = useMemo(
    () => entries.filter((e) => selectedPaths.has(e.rel_path)),
    [entries, selectedPaths],
  );

  const allSelected = entries.length > 0 && selectedPaths.size === entries.length;
  const crumbs = splitBreadcrumbs(currentPath);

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
      if (prev && prev.entry.rel_path === entry.rel_path) {
        return null;
      }
      const rect = triggerEl.getBoundingClientRect();
      const menuWidth = 208;
      const estimatedHeight = 324;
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
    if (allSelected) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(entries.map((e) => e.rel_path)));
    }
  };

  const handleOpenOrPreview = (entry: FileEntry) => {
    if (entry.kind === "dir") {
      onClearSearch();
      onNavigatePath(entry.rel_path);
    } else {
      setPreviewEntry(entry);
    }
  };

  const handleDownloadSingle = (entry: FileEntry) => {
    const filename = entry.kind === "dir" ? `${entry.name}.zip` : entry.name;
    triggerUrlDownload(api.getFileDownloadUrl(entry.rel_path), filename);
  };

  const handleDownloadSelectedZip = async () => {
    if (selectedEntries.length === 0 || isDownloadingZip) return;
    if (selectedEntries.length === 1 && selectedEntries[0].kind === "file") {
      handleDownloadSingle(selectedEntries[0]);
      return;
    }
    setIsDownloadingZip(true);
    try {
      const blob = await api.downloadZipPost(selectedEntries.map((e) => e.rel_path));
      const zipName =
        selectedEntries.length === 1
          ? `${selectedEntries[0].name}.zip`
          : "satchel-download.zip";
      triggerBlobDownload(blob, zipName);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mengunduh ZIP.");
    } finally {
      setIsDownloadingZip(false);
    }
  };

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
    if (event.dataTransfer.files.length > 0) {
      onUploadFiles(event.dataTransfer.files, currentPath);
    }
  };

  const currentFolderName = currentPath
    ? currentPath.split("/").filter(Boolean).pop() || currentPath
    : "Drive Saya";

  return (
    <div
      className="relative mx-auto max-w-6xl min-h-[calc(100dvh-7rem)] view-enter space-y-4"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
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

      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <nav
          aria-label="Navigasi folder"
          className="flex flex-wrap items-center gap-1 min-w-0"
        >
          {crumbs.map((crumb, idx) => {
            const isLast = idx === crumbs.length - 1 && !isSearching;
            return (
              <div key={crumb.path || "root"} className="flex items-center gap-1 min-w-0">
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
                    onClick={() => {
                      onClearSearch();
                      onNavigatePath(crumb.path);
                    }}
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
          {!isSearching && (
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
          )}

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

      {isSearching && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Search className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
            <span className="text-[var(--fg-muted)]">
              Hasil pencarian untuk{" "}
              <strong className="font-semibold text-[var(--fg)]">"{searchQuery.trim()}"</strong>
              {currentPath ? ` di /${currentPath}` : ""}
            </span>
            {searchResultsQuery.data?.truncated && (
              <Badge variant="warning">Hasil dibatasi (terlalu banyak kecocokan)</Badge>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={onClearSearch} className="self-start sm:self-auto">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Bersihkan pencarian
          </Button>
        </div>
      )}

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
            <Button
              variant="secondary"
              size="sm"
              disabled={isDownloadingZip}
              onClick={() => void handleDownloadSelectedZip()}
            >
              {isDownloadingZip ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {selectedEntries.length === 1 && selectedEntries[0].kind === "file"
                ? "Unduh"
                : "Unduh ZIP"}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setMoveCopyState({ mode: "move", entries: selectedEntries })}
            >
              <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
              Pindahkan
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setMoveCopyState({ mode: "copy", entries: selectedEntries })}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Salin
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setDeleteEntries(selectedEntries)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Hapus ke Sampah
            </Button>
          </div>
        </div>
      )}

      {activeQuery.isLoading ? (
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
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        )
      ) : activeQuery.isError ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex items-start gap-2.5 text-sm text-[var(--danger-soft-fg)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {activeQuery.error instanceof Error
                ? activeQuery.error.message
                : "Gagal memuat daftar file."}
            </span>
          </div>
          <Button variant="secondary" onClick={() => void activeQuery.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-6 py-14 text-center">
          <div className="mx-auto mb-3 inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
            {isSearching ? (
              <Search className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Folder className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <p className="text-sm font-semibold text-[var(--fg)]">
            {isSearching ? "Tidak ada file yang cocok" : "Folder ini masih kosong"}
          </p>
          <p className="mt-1 text-sm text-[var(--fg-muted)]">
            {isSearching
              ? "Coba kata kunci lain atau bersihkan pencarian untuk kembali ke folder."
              : "Tarik dan lepas file ke area ini, atau gunakan tombol di bawah."}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {isSearching ? (
              <Button variant="secondary" onClick={onClearSearch}>
                Bersihkan pencarian
              </Button>
            ) : (
              <>
                <Button variant="secondary" onClick={onOpenNewFolder}>
                  <FolderPlus className="h-4 w-4" aria-hidden="true" />
                  Folder baru
                </Button>
                <Button variant="primary" onClick={onOpenUploadPicker}>
                  <FolderUp className="h-4 w-4" aria-hidden="true" />
                  Unggah file
                </Button>
              </>
            )}
          </div>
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
                        {isSearching
                          ? parentFolderLabel(entry.rel_path)
                          : entry.kind === "dir"
                            ? "Folder"
                            : formatBytes(entry.size)}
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
                        {isSearching
                          ? parentFolderLabel(entry.rel_path)
                          : entry.kind === "dir"
                            ? "Folder"
                            : `${formatBytes(entry.size)} • ${formatDateTime(entry.mod_time)}`}
                      </span>
                      {isSearching && (
                        <span className="hidden md:block truncate font-mono text-xs text-[var(--fg-muted)]">
                          {parentFolderLabel(entry.rel_path)}
                        </span>
                      )}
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
        <EntryActionMenu
          menu={menu}
          onClose={closeMenu}
          onOpenOrPreview={handleOpenOrPreview}
          onDownload={handleDownloadSingle}
          onShare={(entry) =>
            setShareTarget({ relPath: entry.rel_path, name: entry.name, kind: entry.kind })
          }
          onRename={(entry) => setRenameEntry(entry)}
          onMove={(entry) => setMoveCopyState({ mode: "move", entries: [entry] })}
          onCopy={(entry) => setMoveCopyState({ mode: "copy", entries: [entry] })}
          onDelete={(entry) => setDeleteEntries([entry])}
        />
      )}

      <PreviewModal
        entry={previewEntry}
        onClose={() => setPreviewEntry(null)}
        onShare={(entry) => {
          setPreviewEntry(null);
          setShareTarget({ relPath: entry.rel_path, name: entry.name, kind: entry.kind });
        }}
      />

      <ShareDialog
        open={Boolean(shareTarget)}
        onOpenChange={(open) => !open && setShareTarget(null)}
        target={shareTarget}
        baseUrl={baseUrl}
      />

      <RenameDialog entry={renameEntry} onClose={() => setRenameEntry(null)} />

      <MoveCopyDialog
        mode={moveCopyState?.mode ?? null}
        entries={moveCopyState?.entries ?? []}
        currentDir={currentPath}
        onClose={() => setMoveCopyState(null)}
        onDone={() => setSelectedPaths(new Set())}
      />

      <DeleteToTrashDialog
        entries={deleteEntries}
        onClose={() => setDeleteEntries([])}
        onDeleted={() => setSelectedPaths(new Set())}
      />
    </div>
  );
}
