import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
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
  Plus,
  Search,
  Share2,
  Star,
  StarOff,
  Trash2,
  Upload,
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
import { createFoldersAndEnqueue, extractDroppedTree } from "../../lib/folderUpload";
import { formatBytes, formatDate } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { FileEntry, SortDirection, SortField, User } from "../../types";
import {
  DeleteToTrashDialog,
  MoveCopyDialog,
  RenameDialog,
} from "../features/FileContextModals";
import { PreviewModal } from "../features/PreviewModal";
import { ShareDialog, type ShareDialogTarget } from "../features/ShareDialog";
import { ActionMenu, type ActionMenuItem } from "../ui/ActionMenu";
import { Badge } from "../ui/Badge";
import { Breadcrumb } from "../ui/Breadcrumb";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Input } from "../ui/Input";
import { Select, type SelectOption } from "../ui/Select";
import { DriveViewSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";
import { EntryVisual } from "../ui/ThumbIcon";

const INTERNAL_DRAG_MIME = "application/x-satchel-paths";

const SORT_OPTIONS: SelectOption[] = [
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
  { value: "modtime", label: "Modified" },
];

type DashboardTab = "all" | "recent" | "starred";
type FolderCategoryTab = "all" | "design" | "media" | "documents";

const DASHBOARD_TABS: TabItem<DashboardTab>[] = [
  { value: "all", label: "All" },
  { value: "recent", label: "Recent" },
  { value: "starred", label: "Starred" },
];

const FOLDER_CATEGORY_TABS: TabItem<FolderCategoryTab>[] = [
  { value: "all", label: "All" },
  { value: "design", label: "Design" },
  { value: "media", label: "Media" },
  { value: "documents", label: "Documents" },
];

function classifyFileGroup(name: string): Exclude<FolderCategoryTab, "all"> | "other" {
  const dot = name.lastIndexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot).toLowerCase();
  if ([".fig", ".sketch", ".psd", ".ai", ".xd", ".svg"].includes(ext)) return "design";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".mp4", ".mov", ".mkv", ".webm", ".mp3", ".wav"].includes(ext)) {
    return "media";
  }
  if ([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv", ".rtf"].includes(ext)) {
    return "documents";
  }
  return "other";
}

function getExtLabel(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot === -1 || dot === name.length - 1) return "FILE";
  return name.slice(dot + 1).toUpperCase().slice(0, 6);
}

function formatDisplayName(name: string, kind: "file" | "dir", showExt: boolean): string {
  if (kind === "dir" || showExt) return name;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return name;
  return name.slice(0, dot);
}

function splitBreadcrumbs(relPath: string): Array<{ label: string; path: string }> {
  const clean = relPath.replace(/^\/+|\/+$/g, "");
  const crumbs: Array<{ label: string; path: string }> = [{ label: "All Files", path: "" }];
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
  if (idx === -1) return "All Files";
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
  triggerEl: HTMLButtonElement;
}

export interface DriveViewProps {
  user: User;
  currentPath: string;
  onNavigatePath: (path: string) => void;
  searchQuery: string;
  onClearSearch: () => void;
  onUploadFiles: (files: FileList | File[], destPath: string) => void;
  onOpenNewFolder: () => void;
  onOpenUploadModal: () => void;
  onOpenUploadFolder?: () => void;
  baseUrl?: string;
}

export function DriveView({
  user,
  currentPath,
  onNavigatePath,
  searchQuery,
  onClearSearch,
  onUploadFiles,
  onOpenNewFolder,
  onOpenUploadModal,
  onOpenUploadFolder,
  baseUrl,
}: DriveViewProps) {
  const queryClient = useQueryClient();
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>("all");
  const [folderCategory, setFolderCategory] = useState<FolderCategoryTab>("all");
  const [tableFilter, setTableFilter] = useState("");
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [isDragging, setIsDragging] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [isDownloadingZip, setIsDownloadingZip] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);

  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareDialogTarget | null>(null);
  const [renameEntry, setRenameEntry] = useState<FileEntry | null>(null);
  const [moveCopyState, setMoveCopyState] = useState<{
    mode: "move" | "copy";
    entries: FileEntry[];
  } | null>(null);
  const [deleteEntries, setDeleteEntries] = useState<FileEntry[]>([]);
  const [pendingStarPaths, setPendingStarPaths] = useState<Set<string>>(() => new Set());

  const dragDepthRef = useRef(0);
  const createBtnRef = useRef<HTMLButtonElement>(null);

  const isSearching = searchQuery.trim().length > 0;
  const isFolderDetail = currentPath.length > 0;

  useEffect(() => {
    setSelectedPaths(new Set());
    setMenu(null);
    setTableFilter("");
    setFolderCategory("all");
  }, [currentPath, searchQuery]);

  const listQuery = useQuery({
    queryKey: ["files", "list", currentPath, sortField, sortDir],
    queryFn: ({ signal }) => api.listFiles(currentPath, sortField, sortDir, signal),
    enabled: !isSearching,
    placeholderData: keepPreviousData,
  });

  const isTransitioningFolder =
    !isSearching && listQuery.isPlaceholderData && listQuery.isFetching;

  const [showTransitionSpinner, setShowTransitionSpinner] = useState(false);

  useEffect(() => {
    if (!isTransitioningFolder) {
      setShowTransitionSpinner(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowTransitionSpinner(true);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [isTransitioningFolder]);

  const prefetchFolder = useCallback(
    (relPath: string) => {
      const clean = relPath.replace(/^\/+|\/+$/g, "");
      void queryClient.prefetchQuery({
        queryKey: ["files", "list", clean, sortField, sortDir],
        queryFn: ({ signal }) => api.listFiles(clean, sortField, sortDir, signal),
        staleTime: 15_000,
      });
    },
    [queryClient, sortDir, sortField],
  );

  const searchResultsQuery = useQuery({
    queryKey: ["files", "search", currentPath, searchQuery.trim()],
    queryFn: ({ signal }) => api.searchFiles(currentPath, searchQuery.trim(), signal),
    enabled: isSearching,
  });

  const starredQuery = useQuery({
    queryKey: ["files", "starred"],
    queryFn: ({ signal }) => api.listStarred(signal),
    staleTime: 30_000,
  });

  const recentQuery = useQuery({
    queryKey: ["files", "recent"],
    queryFn: ({ signal }) => api.listRecent(signal),
    enabled: !isFolderDetail && !isSearching,
    staleTime: 30_000,
  });

  const prefsQuery = useQuery({
    queryKey: ["auth", "preferences"],
    queryFn: ({ signal }) => api.getPreferences(signal),
    staleTime: 60_000,
  });

  const showExtensions = prefsQuery.data?.show_file_extensions ?? true;
  const showSuggested = prefsQuery.data?.show_suggested_files ?? true;

  const starredSet = useMemo(
    () => new Set((starredQuery.data?.entries ?? []).map((e) => e.rel_path)),
    [starredQuery.data?.entries],
  );

  const starMutation = useMutation({
    mutationFn: ({ path, starred }: { path: string; starred: boolean }) =>
      api.setStarred(path, starred),
    onMutate: ({ path }) => {
      setPendingStarPaths((prev) => new Set(prev).add(path));
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["files", "starred"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      toast.success(res.starred ? "Added to Favorites." : "Removed from Favorites.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update favorite.");
    },
    onSettled: (_res, _err, vars) => {
      setPendingStarPaths((prev) => {
        const next = new Set(prev);
        next.delete(vars.path);
        return next;
      });
    },
  });

  const moveInternalMutation = useMutation({
    mutationFn: ({ paths, destDir }: { paths: string[]; destDir: string }) =>
      api.move(paths, destDir),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      setSelectedPaths(new Set());
      toast.success(
        `${vars.paths.length} ${vars.paths.length === 1 ? "item" : "items"} moved.`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to move items.");
    },
  });

  const activeQuery = isSearching ? searchResultsQuery : listQuery;
  const isInitialLoading =
    activeQuery.isLoading ||
    (!isSearching &&
      (prefsQuery.isLoading || (!isFolderDetail && recentQuery.isLoading)));
  const allCurrentEntries = useMemo<FileEntry[]>(() => {
    if (isSearching) return searchResultsQuery.data?.entries ?? [];
    return listQuery.data?.entries ?? [];
  }, [isSearching, listQuery.data?.entries, searchResultsQuery.data?.entries]);

  const folders = useMemo(
    () => allCurrentEntries.filter((e) => e.kind === "dir"),
    [allCurrentEntries],
  );
  const currentFiles = useMemo(
    () => allCurrentEntries.filter((e) => e.kind === "file"),
    [allCurrentEntries],
  );

  const suggestedFiles = useMemo<FileEntry[]>(() => {
    const recent = (recentQuery.data?.entries ?? []).filter((e) => e.kind === "file");
    if (recent.length > 0) return recent.slice(0, 6);
    return currentFiles.slice(0, 6);
  }, [currentFiles, recentQuery.data?.entries]);

  const displayedTableEntries = useMemo<FileEntry[]>(() => {
    let source: FileEntry[];
    if (isSearching) {
      source = allCurrentEntries;
    } else if (isFolderDetail) {
      source =
        folderCategory === "all"
          ? allCurrentEntries
          : currentFiles.filter((e) => classifyFileGroup(e.name) === folderCategory);
    } else {
      if (dashboardTab === "recent") {
        source = (recentQuery.data?.entries ?? []).filter((e) => e.kind === "file");
      } else if (dashboardTab === "starred") {
        source = (starredQuery.data?.entries ?? []).filter((e) => e.kind === "file");
      } else {
        source = currentFiles;
      }
    }

    const q = tableFilter.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (entry) =>
        entry.name.toLowerCase().includes(q) || entry.rel_path.toLowerCase().includes(q),
    );
  }, [
    allCurrentEntries,
    currentFiles,
    dashboardTab,
    folderCategory,
    isFolderDetail,
    isSearching,
    recentQuery.data?.entries,
    starredQuery.data?.entries,
    tableFilter,
  ]);

  const selectedEntries = useMemo(
    () => displayedTableEntries.filter((e) => selectedPaths.has(e.rel_path)),
    [displayedTableEntries, selectedPaths],
  );

  const allSelected =
    displayedTableEntries.length > 0 &&
    displayedTableEntries.every((e) => selectedPaths.has(e.rel_path));
  const someSelected = !allSelected && selectedEntries.length > 0;

  const crumbs = splitBreadcrumbs(currentPath);
  const currentFolderName = currentPath
    ? currentPath.split("/").filter(Boolean).pop() || currentPath
    : "All Files";
  const folderTotalSize = useMemo(
    () => currentFiles.reduce((acc, f) => acc + f.size, 0),
    [currentFiles],
  );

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
    if (allSelected) {
      setSelectedPaths(new Set());
    } else {
      setSelectedPaths(new Set(displayedTableEntries.map((e) => e.rel_path)));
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
      toast.error(err instanceof Error ? err.message : "Failed to download ZIP.");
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
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes(INTERNAL_DRAG_MIME)) return;
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    void extractDroppedTree(event.dataTransfer)
      .then((tree) => {
        if (tree.files.length === 0 && tree.dirs.length === 0) return;
        const hasDirs = tree.dirs.length > 0 || tree.files.some((i) => i.relDir.length > 0);
        if (!hasDirs) {
          onUploadFiles(
            tree.files.map((i) => i.file),
            currentPath,
          );
          return;
        }
        return createFoldersAndEnqueue(
          tree.files,
          currentPath,
          (parent, name) => api.mkdir(parent, name),
          (files, dest) => onUploadFiles(files, dest),
          tree.dirs,
        ).then(() => {
          void queryClient.invalidateQueries({ queryKey: ["files"] });
        });
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Failed to upload dropped folder.");
      });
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
      // Ignore invalid drag payload.
    }
  };

  const createMenuItems: ActionMenuItem[] = [
    { key: "create-folder", label: "New folder", Icon: FolderPlus, onSelect: onOpenNewFolder },
    { key: "upload-files", label: "Upload files", Icon: Upload, onSelect: onOpenUploadModal },
    ...(onOpenUploadFolder
      ? [{ key: "upload-folder", label: "Upload folder", Icon: FolderUp, onSelect: onOpenUploadFolder }]
      : []),
  ];

  const actionMenuItems: ActionMenuItem[] = menu
    ? [
        {
          key: "open",
          label: menu.entry.kind === "dir" ? "Open folder" : "Preview",
          Icon: menu.entry.kind === "dir" ? Folder : Eye,
          onSelect: () => handleOpenOrPreview(menu.entry),
        },
        {
          key: "download",
          label: "Download",
          Icon: Download,
          onSelect: () => handleDownloadSingle(menu.entry),
        },
        {
          key: "star",
          label: starredSet.has(menu.entry.rel_path)
            ? "Remove from Favorites"
            : "Add to Favorites",
          Icon: starredSet.has(menu.entry.rel_path) ? StarOff : Star,
          disabled: pendingStarPaths.has(menu.entry.rel_path),
          onSelect: () => {
            if (pendingStarPaths.has(menu.entry.rel_path)) return;
            starMutation.mutate({
              path: menu.entry.rel_path,
              starred: !starredSet.has(menu.entry.rel_path),
            });
          },
        },
        {
          key: "share",
          label: "Share",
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
          label: "Rename",
          Icon: Pencil,
          onSelect: () => setRenameEntry(menu.entry),
        },
        {
          key: "move",
          label: "Move",
          Icon: FolderInput,
          onSelect: () => setMoveCopyState({ mode: "move", entries: [menu.entry] }),
        },
        {
          key: "copy",
          label: "Make a copy",
          Icon: Copy,
          onSelect: () => setMoveCopyState({ mode: "copy", entries: [menu.entry] }),
        },
        {
          key: "delete",
          label: "Move to Trash",
          Icon: Trash2,
          danger: true,
          onSelect: () => setDeleteEntries([menu.entry]),
        },
      ]
    : [];

  const firstName = (user.display_name || user.username).trim().split(/\s+/)[0] || user.username;

  return (
    <div
      className="relative w-full min-h-[calc(100dvh-7rem)] space-y-7"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)]/85 p-4"
        >
          <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] px-8 py-10 text-center shadow-[var(--shadow-dialog)]">
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]">
              <FolderUp className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <p className="text-base font-semibold text-[var(--fg)]">Drop files to upload</p>
              <p className="mt-1 text-sm text-[var(--fg-muted)]">
                Destination:{" "}
                <span className="font-medium text-[var(--fg)]">{currentFolderName}</span>
              </p>
            </div>
          </div>
        </div>
      )}

      {isFolderDetail ? (
        <div className="space-y-4">
          <Breadcrumb
            ariaLabel="Folder breadcrumb"
            items={crumbs.map((crumb) => ({
              label: crumb.label,
              href: crumb.path ? `/?path=${encodeURIComponent(crumb.path)}` : "/",
              isDropTarget: dropTargetPath === crumb.path,
              onDragOver: (e) => handleFolderDragOver(e, crumb.path),
              onDragLeave: (e) => handleFolderDragLeave(e, crumb.path),
              onDrop: (e) => handleFolderDrop(e, crumb.path),
              onClick: (e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onClearSearch();
                onNavigatePath(crumb.path);
              },
            }))}
          />

          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--folder-bg)] text-[var(--folder-fg)]">
                <Folder className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="truncate text-2xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
                    {currentFolderName}
                  </h1>
                  {!isTransitioningFolder && (
                    <span className="text-xs font-medium tabular-nums text-[var(--fg-muted)]">
                      {allCurrentEntries.length}{" "}
                      {allCurrentEntries.length === 1 ? "item" : "items"} ·{" "}
                      {formatBytes(folderTotalSize)}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
                  Organized subfolders and files inside {currentFolderName}.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button variant="secondary" size="md" onClick={onOpenNewFolder}>
                <FolderPlus className="h-4 w-4" aria-hidden="true" />
                New Folder
              </Button>
              <Button
                variant="secondary"
                size="md"
                onClick={() =>
                  setShareTarget({
                    relPath: currentPath,
                    name: currentFolderName,
                    kind: "dir",
                  })
                }
              >
                <Share2 className="h-4 w-4" aria-hidden="true" />
                Share Folder
              </Button>
              <Button variant="primary" size="md" onClick={onOpenUploadModal}>
                <Upload className="h-4 w-4" aria-hidden="true" />
                Upload Files
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
              Welcome back, {firstName}!
            </h1>
            <p className="mt-1 text-sm text-[var(--fg-muted)]">
              Manage your files and keep everything organized in one place.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              ref={createBtnRef}
              variant="secondary"
              size="md"
              aria-haspopup="menu"
              aria-expanded={createMenuOpen}
              onClick={() => setCreateMenuOpen((o) => !o)}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create
            </Button>
            <ActionMenu
              open={createMenuOpen}
              anchorEl={createBtnRef.current}
              ariaLabel="Create actions"
              items={createMenuItems}
              className="w-44"
              onClose={(restore) => {
                setCreateMenuOpen(false);
                if (restore) window.requestAnimationFrame(() => createBtnRef.current?.focus());
              }}
            />
            <Button
              variant="primary"
              size="md"
              onClick={onOpenUploadModal}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              Upload Files
            </Button>
            <Button variant="secondary" size="md" onClick={onOpenNewFolder}>
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
              Create Folder
            </Button>
          </div>
        </div>
      )}

      {isSearching && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Search className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
            <span className="text-[var(--fg-muted)]">
              Search results for{" "}
              <strong className="font-semibold text-[var(--fg)]">"{searchQuery.trim()}"</strong>
              {currentPath ? ` in /${currentPath}` : ""}
            </span>
            {searchResultsQuery.data?.truncated && (
              <Badge variant="warning">Results truncated</Badge>
            )}
          </div>
          <Button variant="ghost" size="sm" onClick={onClearSearch} className="self-start sm:self-auto">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Clear search
          </Button>
        </div>
      )}

      {isInitialLoading ? (
        <DriveViewSkeleton isFolderDetail={isFolderDetail} isSearching={isSearching} />
      ) : activeQuery.isError ? (
        <ErrorState
          message={
            activeQuery.error instanceof Error
              ? activeQuery.error.message
              : "Failed to load files."
          }
          onRetry={() => void activeQuery.refetch()}
        />
      ) : (
        <div className="space-y-7 view-enter">
          {!isSearching && !isFolderDetail && folders.length > 0 && (
            <section aria-label="My Folders" className="space-y-3">
              <h2 className="text-sm font-semibold text-[var(--fg)]">My Folders</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {folders.map((folder) => {
                  const isDropTarget = dropTargetPath === folder.rel_path;
                  return (
                    <div
                      key={folder.rel_path}
                      onDragOver={(e) => handleFolderDragOver(e, folder.rel_path)}
                      onDragLeave={(e) => handleFolderDragLeave(e, folder.rel_path)}
                      onDrop={(e) => handleFolderDrop(e, folder.rel_path)}
                      className={cn(
                        "group flex items-center justify-between gap-2 rounded-[10px] border bg-[var(--surface)] px-3.5 py-3 shadow-[var(--shadow-card)] transition-colors duration-120",
                        isDropTarget
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                          : "border-[var(--border)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)]/60",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => onNavigatePath(folder.rel_path)}
                        onMouseEnter={() => prefetchFolder(folder.rel_path)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--folder-bg)] text-[var(--folder-fg)]">
                          <Folder className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-[var(--fg)]">
                            {folder.name}
                          </p>
                          <p className="text-[11px] tabular-nums text-[var(--fg-muted)]">
                            Modified {formatDate(folder.mod_time)}
                          </p>
                        </div>
                      </button>

                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 min-h-[32px] min-w-[32px] shrink-0"
                        aria-label={`Actions for ${folder.name}`}
                        onClick={(e) => openMenu(folder, e.currentTarget)}
                      >
                        <MoreVertical className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {!isSearching && !isFolderDetail && showSuggested && suggestedFiles.length > 0 && (
            <section aria-label="Suggested for You" className="space-y-3">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Suggested for You</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                {suggestedFiles.map((file) => {
                  const ext = getExtLabel(file.name);
                  return (
                    <button
                      key={file.rel_path}
                      type="button"
                      onClick={() => setPreviewEntry(file)}
                      className="group flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--shadow-card)] hover:border-[var(--border-strong)] transition-colors duration-120"
                    >
                      <EntryVisual
                        name={file.name}
                        relPath={file.rel_path}
                        kind="file"
                        variant="card"
                        className="mb-2 h-24 aspect-auto border border-[var(--border)]/60"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[var(--fg)]" title={file.name}>
                          {formatDisplayName(file.name, "file", showExtensions)}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] font-medium tabular-nums text-[var(--fg-muted)]">
                          {formatBytes(file.size)}
                        </span>
                      </div>
                      <span className="mt-0.5 font-mono text-[10px] text-[var(--fg-muted)]">
                        {ext}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section aria-label={isFolderDetail ? "Items in Folder" : "My Files"} className="space-y-3.5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
                  <span>
                    {isSearching ? "Matching Items" : isFolderDetail ? "Items in Folder" : "My Files"}
                  </span>
                  {showTransitionSpinner && (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-[var(--fg-muted)]"
                      aria-label="Loading folder"
                    />
                  )}
                </h2>
                {!isSearching && !isFolderDetail && (
                  <AnimatedTabs
                    items={DASHBOARD_TABS}
                    value={dashboardTab}
                    onChange={setDashboardTab}
                    variant="pill"
                    size="sm"
                    ariaLabel="Filter files"
                  />
                )}
                {!isSearching && isFolderDetail && (
                  <AnimatedTabs
                    items={FOLDER_CATEGORY_TABS}
                    value={folderCategory}
                    onChange={setFolderCategory}
                    variant="pill"
                    size="sm"
                    ariaLabel="Filter folder files by category"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!isSearching && (
                  <div className="flex items-center gap-1.5">
                    <Select
                      aria-label="Sort files by"
                      value={sortField}
                      onValueChange={(val) => setSortField(val as SortField)}
                      options={SORT_OPTIONS}
                      className="w-28"
                    />
                    <Button
                      variant="secondary"
                      size="icon"
                      aria-label={sortDir === "asc" ? "Sort descending" : "Sort ascending"}
                      title={sortDir === "asc" ? "Ascending" : "Descending"}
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

                <div className="relative w-full sm:w-56">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--fg-muted)]"
                    aria-hidden="true"
                  />
                  <Input
                    value={tableFilter}
                    onChange={(e) => setTableFilter(e.target.value)}
                    placeholder={isFolderDetail ? "Filter this folder..." : "Search files..."}
                    aria-label={isFolderDetail ? "Filter files in folder" : "Filter files in table"}
                    className="pl-8"
                  />
                </div>
              </div>
            </div>

            {selectedEntries.length > 0 && (
              <div
                role="region"
                aria-label="Selected item actions"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-2.5"
              >
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold tabular-nums text-[var(--accent-soft-fg)]">
                    {selectedEntries.length} selected
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedPaths(new Set())}
                    className="rounded px-2 py-0.5 text-xs font-medium text-[var(--accent-soft-fg)] hover:underline"
                  >
                    Clear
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
                    Download
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setMoveCopyState({ mode: "move", entries: selectedEntries })}
                  >
                    <FolderInput className="h-3.5 w-3.5" aria-hidden="true" />
                    Move
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => setDeleteEntries(selectedEntries)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Delete
                  </Button>
                </div>
              </div>
            )}

            {displayedTableEntries.length === 0 ? (
              <EmptyState
                dashed={!tableFilter && !isSearching}
                icon={<Folder className="h-5 w-5" aria-hidden="true" />}
                title={
                  tableFilter || isSearching
                    ? "No matching items"
                    : dashboardTab === "starred" && !isFolderDetail
                      ? "No starred files yet"
                      : dashboardTab === "recent" && !isFolderDetail
                        ? "No recent files yet"
                        : folderCategory !== "all" && isFolderDetail
                          ? "No matching files in this category"
                          : "This folder is empty"
                }
                description={
                  tableFilter || isSearching
                    ? "Try a different search term or clear your active filter."
                    : isFolderDetail
                      ? "Upload files, create a subfolder, or drag and drop items anywhere on this page."
                      : "Upload files or drag and drop them anywhere on this page."
                }
                actions={
                  !tableFilter && !isSearching ? (
                    <>
                      <Button variant="primary" size="sm" onClick={onOpenUploadModal}>
                        <Upload className="h-4 w-4" aria-hidden="true" />
                        Upload Files
                      </Button>
                      <Button variant="secondary" size="sm" onClick={onOpenNewFolder}>
                        <FolderPlus className="h-4 w-4" aria-hidden="true" />
                        Create Folder
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setTableFilter("");
                        setFolderCategory("all");
                        setDashboardTab("all");
                        if (isSearching) onClearSearch();
                      }}
                    >
                      Reset filters
                    </Button>
                  )
                }
              />
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Files table"
                aria-busy={isTransitioningFolder || undefined}
                className={cn(
                  "overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] transition-opacity duration-150",
                  isTransitioningFolder && "opacity-60 pointer-events-none",
                )}
              >
                <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left">
                  <thead>
                    <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
                      <th scope="col" className="w-11 px-4 py-3">
                        <Checkbox
                          aria-label={allSelected ? "Deselect all files" : "Select all files"}
                          checked={allSelected ? true : someSelected ? "indeterminate" : false}
                          onCheckedChange={toggleSelectAll}
                        />
                      </th>
                      <th scope="col" className="px-3 py-3">
                        {isFolderDetail || isSearching ? "Name" : "File Name"}
                      </th>
                      <th scope="col" className="px-3 py-3">
                        Location
                      </th>
                      <th scope="col" className="px-3 py-3">
                        {isFolderDetail || isSearching ? "Size" : "File Size"}
                      </th>
                      <th scope="col" className="px-3 py-3">
                        Last Modified
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
                    {displayedTableEntries.map((entry) => {
                      const isChecked = selectedPaths.has(entry.rel_path);
                      const isStarred = starredSet.has(entry.rel_path);
                      const isDropTarget = entry.kind === "dir" && dropTargetPath === entry.rel_path;
                      return (
                        <tr
                          key={entry.rel_path}
                          draggable={!isSearching}
                          onDragStart={(e) => {
                            const paths = isChecked
                              ? selectedEntries.map((item) => item.rel_path)
                              : [entry.rel_path];
                            e.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(paths));
                            e.dataTransfer.effectAllowed = "move";
                          }}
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
                            "transition-colors duration-120",
                            isDropTarget
                              ? "bg-[var(--accent-soft)]/50 [&_td]:border-b-[var(--accent)]"
                              : isChecked
                                ? "bg-[var(--accent-soft)]/45"
                                : "hover:bg-[var(--surface-elevated)]/60",
                          )}
                        >
                          <td className="px-4 py-3">
                            <Checkbox
                              aria-label={`Select ${entry.name}`}
                              checked={isChecked}
                              onCheckedChange={() => toggleSelect(entry.rel_path)}
                            />
                          </td>
                          <td className="px-3 py-3">
                            <button
                              type="button"
                              onClick={() => handleOpenOrPreview(entry)}
                              onMouseEnter={
                                entry.kind === "dir"
                                  ? () => prefetchFolder(entry.rel_path)
                                  : undefined
                              }
                              className="flex min-w-0 max-w-[340px] items-center gap-3 text-left"
                            >
                              <EntryVisual
                                name={entry.name}
                                relPath={entry.rel_path}
                                kind={entry.kind}
                              />
                              <span
                                className="truncate font-medium text-[var(--fg)] hover:text-[var(--accent)] transition-colors"
                                title={entry.name}
                              >
                                {formatDisplayName(entry.name, entry.kind, showExtensions)}
                              </span>
                              {isStarred && (
                                <Star
                                  className="h-3.5 w-3.5 shrink-0 fill-[var(--warning)] text-[var(--warning)]"
                                  aria-label="Starred"
                                />
                              )}
                            </button>
                          </td>
                          <td className="px-3 py-3 text-xs text-[var(--fg-muted)]">
                            <span className="truncate block max-w-[180px]">
                              {parentFolderLabel(entry.rel_path)}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-xs font-medium tabular-nums text-[var(--fg)]">
                            {entry.kind === "dir" ? "Folder" : formatBytes(entry.size)}
                          </td>
                          <td className="px-3 py-3 text-xs tabular-nums text-[var(--fg-muted)]">
                            {formatDate(entry.mod_time)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center justify-end gap-1">
                              {entry.kind === "file" && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 min-h-[32px] min-w-[32px]"
                                  aria-label={`Preview ${entry.name}`}
                                  onClick={() => setPreviewEntry(entry)}
                                >
                                  <Eye className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 min-h-[32px] min-w-[32px]"
                                aria-label={`Share ${entry.name}`}
                                onClick={() =>
                                  setShareTarget({
                                    relPath: entry.rel_path,
                                    name: entry.name,
                                    kind: entry.kind,
                                  })
                                }
                              >
                                <Share2 className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 min-h-[32px] min-w-[32px]"
                                aria-label={`More actions for ${entry.name}`}
                                onClick={(e) => openMenu(entry, e.currentTarget)}
                              >
                                <MoreVertical
                                  className="h-4 w-4 text-[var(--fg-muted)]"
                                  aria-hidden="true"
                                />
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      <ActionMenu
        open={Boolean(menu)}
        anchorEl={menu?.triggerEl ?? null}
        ariaLabel={menu ? `Actions for ${menu.entry.name}` : "Item actions"}
        items={actionMenuItems}
        onClose={closeMenu}
      />

      <PreviewModal
        entry={previewEntry}
        onClose={() => setPreviewEntry(null)}
        currentUser={user}
        items={displayedTableEntries}
        onSelectEntry={(next) => setPreviewEntry(next)}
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
