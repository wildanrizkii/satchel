import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  Loader2,
  MoreVertical,
  Pencil,
  Search,
  Share2,
  Star,
  StarOff,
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
} from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { createFoldersAndEnqueue, extractDroppedItems } from "../../lib/folderUpload";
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
import { ActionMenu, type ActionMenuItem } from "../ui/ActionMenu";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Select, type SelectOption } from "../ui/Select";
import { FileGridSkeleton, FileListSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { EntryVisual } from "../ui/ThumbIcon";
import {
  TreeTable,
  type TreeTableColumn,
  type TreeTableRow,
  type TreeTableSort,
} from "../ui/TreeTable";
import { ViewModeToggle, type ViewMode } from "../ui/ViewModeToggle";

const INTERNAL_DRAG_MIME = "application/x-satchel-paths";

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

function filterTopLevelPaths(paths: Iterable<string>): string[] {
  const sorted = [...new Set(paths)].sort((a, b) => a.length - b.length);
  const roots: string[] = [];
  for (const p of sorted) {
    if (!roots.some((root) => p.startsWith(`${root}/`))) {
      roots.push(p);
    }
  }
  return roots;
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
  triggerEl: HTMLButtonElement;
}

export interface DriveViewProps {
  currentPath: string;
  onNavigatePath: (path: string) => void;
  searchQuery: string;
  onClearSearch: () => void;
  onUploadFiles: (files: FileList | File[], destPath: string) => void;
  onOpenNewFolder: () => void;
  onOpenUploadPicker: () => void;
  onOpenUploadFolder?: () => void;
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
  onOpenUploadFolder,
  baseUrl,
}: DriveViewProps) {
  const [viewMode, setViewMode] = useState<ViewMode>(getInitialViewMode);
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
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

  const queryClient = useQueryClient();
  const dragDepthRef = useRef(0);
  const entryMapRef = useRef<Map<string, FileEntry>>(new Map());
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
    entryMapRef.current.clear();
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

  const starredQuery = useQuery({
    queryKey: ["files", "starred"],
    queryFn: () => api.listStarred(),
  });

  const starredSet = useMemo(
    () => new Set((starredQuery.data?.entries ?? []).map((e) => e.rel_path)),
    [starredQuery.data?.entries],
  );

  const starMutation = useMutation({
    mutationFn: ({ path, starred }: { path: string; starred: boolean }) =>
      api.setStarred(path, starred),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["files", "starred"] });
      toast.success(res.starred ? "Ditambahkan ke Berbintang." : "Dihapus dari Berbintang.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal memperbarui bintang.");
    },
  });

  const moveInternalMutation = useMutation({
    mutationFn: ({ paths, destDir }: { paths: string[]; destDir: string }) =>
      api.move(paths, destDir),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      setSelectedPaths(new Set());
      toast.success(`${vars.paths.length} item berhasil dipindahkan.`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal memindahkan item.");
    },
  });

  const activeQuery = isSearching ? searchResultsQuery : listQuery;
  const entries = useMemo<FileEntry[]>(() => {
    if (isSearching) {
      return searchResultsQuery.data?.entries ?? [];
    }
    return listQuery.data?.entries ?? [];
  }, [isSearching, listQuery.data?.entries, searchResultsQuery.data?.entries]);

  useEffect(() => {
    for (const entry of entries) {
      entryMapRef.current.set(entry.rel_path, entry);
    }
  }, [entries]);

  const selectedEntries = useMemo(() => {
    const roots = filterTopLevelPaths(selectedPaths);
    return roots
      .map((p) => entryMapRef.current.get(p) ?? entries.find((e) => e.rel_path === p))
      .filter((e): e is FileEntry => Boolean(e));
  }, [entries, selectedPaths]);

  const treeRows = useMemo<TreeTableRow<FileEntry>[]>(
    () =>
      entries.map((entry) => ({
        id: entry.rel_path,
        data: entry,
        hasChildren: !isSearching && entry.kind === "dir",
      })),
    [entries, isSearching],
  );

  const loadDriveChildren = useCallback(
    async (row: TreeTableRow<FileEntry>): Promise<TreeTableRow<FileEntry>[]> => {
      const res = await queryClient.fetchQuery({
        queryKey: ["files", "list", row.data.rel_path, sortField, sortDir],
        queryFn: () => api.listFiles(row.data.rel_path, sortField, sortDir),
      });
      for (const child of res.entries) {
        entryMapRef.current.set(child.rel_path, child);
      }
      return res.entries.map((child) => ({
        id: child.rel_path,
        data: child,
        hasChildren: child.kind === "dir",
      }));
    },
    [queryClient, sortDir, sortField],
  );

  const treeSort: TreeTableSort | null = isSearching
    ? null
    : {
        columnId: sortField,
        direction: sortDir === "asc" ? "ascending" : "descending",
      };

  const handleTreeSortChange = (next: TreeTableSort | null) => {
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
    if (event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    void extractDroppedItems(event.dataTransfer)
      .then((items) => {
        if (items.length === 0) return;
        const hasDirs = items.some((i) => i.relDir.length > 0);
        if (!hasDirs) {
          onUploadFiles(
            items.map((i) => i.file),
            currentPath,
          );
          return;
        }
        return createFoldersAndEnqueue(
          items,
          currentPath,
          (parent, name) => api.mkdir(parent, name),
          (files, dest) => onUploadFiles(files, dest),
        ).then(() => {
          void queryClient.invalidateQueries({ queryKey: ["files"] });
        });
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Gagal memproses folder yang di-drop.");
      });
  };

  const handleInternalDragStart = (event: DragEvent<HTMLElement>, entry: FileEntry) => {
    if (isSearching) {
      event.preventDefault();
      return;
    }
    const paths = selectedPaths.has(entry.rel_path)
      ? filterTopLevelPaths(selectedPaths)
      : [entry.rel_path];
    event.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(paths));
    event.dataTransfer.effectAllowed = "move";
  };

  const canDropOnFolder = (targetDir: string, paths: string[]) => {
    const cleanTarget = targetDir.replace(/^\/+|\/+$/g, "");
    return !paths.some((src) => {
      const cleanSrc = src.replace(/^\/+|\/+$/g, "");
      if (!cleanSrc) return true;
      if (cleanTarget === cleanSrc || cleanTarget.startsWith(`${cleanSrc}/`)) return true;
      const slash = cleanSrc.lastIndexOf("/");
      const parent = slash === -1 ? "" : cleanSrc.slice(0, slash);
      return parent === cleanTarget;
    });
  };

  const handleFolderDragOver = (event: DragEvent<HTMLElement>, targetDir: string) => {
    if (!event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setDropTargetPath(targetDir);
  };

  const handleFolderDragLeave = (event: DragEvent<HTMLElement>, targetDir: string) => {
    if (!event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDropTargetPath((prev) => (prev === targetDir ? null : prev));
  };

  const handleFolderDrop = (event: DragEvent<HTMLElement>, targetDir: string) => {
    if (!event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTargetPath(null);
    try {
      const raw = event.dataTransfer.getData(INTERNAL_DRAG_MIME);
      const paths = JSON.parse(raw) as unknown;
      if (!Array.isArray(paths) || paths.length === 0) return;
      const validPaths = paths.filter((p): p is string => typeof p === "string");
      if (validPaths.length === 0 || !canDropOnFolder(targetDir, validPaths)) return;
      moveInternalMutation.mutate({ paths: validPaths, destDir: targetDir });
    } catch {
      // Ignore malformed drag payload.
    }
  };

  // Drive keyboard shortcuts: Delete, F2, Ctrl/Cmd+A, Enter, Space.
  useEffect(() => {
    const anyModalOpen =
      Boolean(previewEntry) ||
      Boolean(shareTarget) ||
      Boolean(renameEntry) ||
      Boolean(moveCopyState) ||
      deleteEntries.length > 0;
    if (anyModalOpen) return;

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest('[role="dialog"]') ||
          target.closest('[role="menu"]') ||
          target.closest('[role="treegrid"]'))
      ) {
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        if (entries.length === 0) return;
        event.preventDefault();
        setSelectedPaths(new Set(entries.map((e) => e.rel_path)));
        return;
      }
      if (event.key === "Delete" && selectedEntries.length > 0) {
        event.preventDefault();
        setDeleteEntries(selectedEntries);
        return;
      }
      if (event.key === "F2" && selectedEntries.length === 1) {
        event.preventDefault();
        setRenameEntry(selectedEntries[0]);
        return;
      }
      if (event.key === "Enter" && selectedEntries.length === 1) {
        event.preventDefault();
        handleOpenOrPreview(selectedEntries[0]);
        return;
      }
      if (
        event.key === " " &&
        selectedEntries.length === 1 &&
        selectedEntries[0].kind === "file"
      ) {
        event.preventDefault();
        setPreviewEntry(selectedEntries[0]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const currentFolderName = currentPath
    ? currentPath.split("/").filter(Boolean).pop() || currentPath
    : "Drive Saya";

  const actionMenuItems: ActionMenuItem[] = menu
    ? [
        {
          key: "open",
          label: menu.entry.kind === "dir" ? "Buka folder" : "Pratinjau",
          Icon: menu.entry.kind === "dir" ? Folder : Eye,
          onSelect: () => handleOpenOrPreview(menu.entry),
        },
        {
          key: "download",
          label: "Unduh",
          Icon: Download,
          onSelect: () => handleDownloadSingle(menu.entry),
        },
        {
          key: "star",
          label: starredSet.has(menu.entry.rel_path)
            ? "Hapus dari Berbintang"
            : "Tambahkan ke Berbintang",
          Icon: starredSet.has(menu.entry.rel_path) ? StarOff : Star,
          onSelect: () =>
            starMutation.mutate({
              path: menu.entry.rel_path,
              starred: !starredSet.has(menu.entry.rel_path),
            }),
        },
        {
          key: "share",
          label: "Bagikan",
          Icon: Share2,
          onSelect: () =>
            setShareTarget({
              relPath: menu.entry.rel_path,
              name: menu.entry.name,
              kind: menu.entry.kind,
            }),
        },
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
          onSelect: () => setMoveCopyState({ mode: "move", entries: [menu.entry] }),
        },
        {
          key: "copy",
          label: "Salin",
          Icon: Copy,
          onSelect: () => setMoveCopyState({ mode: "copy", entries: [menu.entry] }),
        },
        {
          key: "delete",
          label: "Hapus ke Sampah",
          Icon: Trash2,
          danger: true,
          onSelect: () => setDeleteEntries([menu.entry]),
        },
      ]
    : [];

  return (
    <div
      className="relative w-full min-h-[calc(100dvh-7rem)] view-enter space-y-4"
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
                    onDragOver={(e) => handleFolderDragOver(e, crumb.path)}
                    onDragLeave={(e) => handleFolderDragLeave(e, crumb.path)}
                    onDrop={(e) => handleFolderDrop(e, crumb.path)}
                    onClick={() => {
                      onClearSearch();
                      onNavigatePath(crumb.path);
                    }}
                    className={cn(
                      "min-h-[44px] sm:min-h-[34px] rounded-lg px-2 text-sm sm:text-base font-medium transition-colors truncate max-w-[200px]",
                      dropTargetPath === crumb.path
                        ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)] ring-2 ring-[var(--accent)] ring-dashed"
                        : "text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)]",
                    )}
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

          <ViewModeToggle value={viewMode} onChange={setViewMode} />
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
          <FileGridSkeleton />
        ) : (
          <FileListSkeleton />
        )
      ) : activeQuery.isError ? (
        <ErrorState
          message={
            activeQuery.error instanceof Error
              ? activeQuery.error.message
              : "Gagal memuat daftar file."
          }
          onRetry={() => void activeQuery.refetch()}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          dashed
          className="py-14"
          icon={
            isSearching ? (
              <Search className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Folder className="h-5 w-5" aria-hidden="true" />
            )
          }
          title={isSearching ? "Tidak ada file yang cocok" : "Folder ini masih kosong"}
          description={
            isSearching
              ? "Coba kata kunci lain atau bersihkan pencarian untuk kembali ke folder."
              : "Tarik dan lepas file ke area ini, atau gunakan tombol di bawah."
          }
          actions={
            isSearching ? (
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
                {onOpenUploadFolder && (
                  <Button variant="secondary" onClick={onOpenUploadFolder}>
                    <FolderPlus className="h-4 w-4" aria-hidden="true" />
                    Unggah folder
                  </Button>
                )}
              </>
            )
          }
        />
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
              const selected = selectedPaths.has(entry.rel_path);
              const isStarred = starredSet.has(entry.rel_path);
              const isDropHere = entry.kind === "dir" && dropTargetPath === entry.rel_path;
              return (
                <li
                  key={entry.rel_path}
                  draggable={!isSearching}
                  onDragStart={(e) => handleInternalDragStart(e, entry)}
                  onDragOver={
                    entry.kind === "dir"
                      ? (e) => handleFolderDragOver(e, entry.rel_path)
                      : undefined
                  }
                  onDragLeave={
                    entry.kind === "dir"
                      ? (e) => handleFolderDragLeave(e, entry.rel_path)
                      : undefined
                  }
                  onDrop={
                    entry.kind === "dir"
                      ? (e) => handleFolderDrop(e, entry.rel_path)
                      : undefined
                  }
                  className={cn(
                    "group relative flex flex-col rounded-xl border bg-[var(--surface)] transition-colors",
                    isDropHere
                      ? "border-dashed border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-2 ring-[var(--accent)]"
                      : selected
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
                    <EntryVisual
                      name={entry.name}
                      relPath={entry.rel_path}
                      kind={entry.kind}
                      variant="card"
                    />
                    <div className="w-full min-w-0">
                      <p
                        className="flex items-center gap-1.5 text-sm font-medium text-[var(--fg)]"
                        title={entry.name}
                      >
                        <span className="truncate">{entry.name}</span>
                        {isStarred && (
                          <Star
                            className="h-3.5 w-3.5 shrink-0 fill-[var(--accent)] text-[var(--accent)]"
                            aria-label="Berbintang"
                          />
                        )}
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
        <TreeTable<FileEntry>
          key={`${currentPath}:${searchQuery.trim()}:${listQuery.dataUpdatedAt}`}
          rows={treeRows}
          label="Daftar file dan folder"
          selectable
          selected={[...selectedPaths]}
          onSelectedChange={(ids) => setSelectedPaths(new Set(ids))}
          sort={treeSort}
          onSortChange={isSearching ? undefined : handleTreeSortChange}
          loadChildren={isSearching ? undefined : loadDriveChildren}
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
                  const isStarred = starredSet.has(entry.rel_path);
                  const isDropHere = entry.kind === "dir" && dropTargetPath === entry.rel_path;
                  return (
                    <div
                      draggable={!isSearching}
                      onDragStart={(e) => handleInternalDragStart(e, entry)}
                      onDragOver={
                        entry.kind === "dir"
                          ? (e) => handleFolderDragOver(e, entry.rel_path)
                          : undefined
                      }
                      onDragLeave={
                        entry.kind === "dir"
                          ? (e) => handleFolderDragLeave(e, entry.rel_path)
                          : undefined
                      }
                      onDrop={
                        entry.kind === "dir"
                          ? (e) => handleFolderDrop(e, entry.rel_path)
                          : undefined
                      }
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-0.5 transition-colors",
                        isDropHere && "bg-[var(--accent-soft)] ring-1 ring-dashed ring-[var(--accent)] px-1",
                      )}
                    >
                      <EntryVisual name={entry.name} relPath={entry.rel_path} kind={entry.kind} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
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
                          {isStarred && (
                            <Star
                              className="h-3.5 w-3.5 shrink-0 fill-[var(--accent)] text-[var(--accent)]"
                              aria-label="Berbintang"
                            />
                          )}
                        </div>
                        <span className="block truncate text-xs tabular-nums text-[var(--fg-muted)] sm:hidden">
                          {isSearching
                            ? parentFolderLabel(entry.rel_path)
                            : entry.kind === "dir"
                              ? "Folder"
                              : formatBytes(entry.size)}
                        </span>
                        {isSearching && (
                          <span className="hidden sm:block truncate font-mono text-xs text-[var(--fg-muted)]">
                            {parentFolderLabel(entry.rel_path)}
                          </span>
                        )}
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
        items={actionMenuItems}
        onClose={closeMenu}
      />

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
