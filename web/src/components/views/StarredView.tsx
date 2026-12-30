import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Folder, FolderOpen, Search, Share2, Star } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { formatBytes, formatDate } from "../../lib/format";
import type { FileEntry } from "../../types";
import { PreviewModal } from "../features/PreviewModal";
import { ShareDialog, type ShareDialogTarget } from "../features/ShareDialog";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { FavoritesViewSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";
import { EntryVisual } from "../ui/ThumbIcon";

type FavCategory = "all" | "design" | "media" | "documents";

const CATEGORY_TABS: TabItem<FavCategory>[] = [
  { value: "all", label: "All" },
  { value: "design", label: "Design" },
  { value: "media", label: "Media" },
  { value: "documents", label: "Documents" },
];

function classifyGroup(name: string): Exclude<FavCategory, "all"> | "other" {
  const dot = name.lastIndexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot).toLowerCase();
  if ([".fig", ".sketch", ".psd", ".ai", ".xd", ".svg"].includes(ext)) return "design";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".mp4", ".mov", ".mkv", ".webm"].includes(ext)) {
    return "media";
  }
  if ([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv"].includes(ext)) {
    return "documents";
  }
  return "other";
}

function parentFolder(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "All Files" : relPath.slice(0, idx);
}

export interface StarredViewProps {
  onNavigatePath: (path: string) => void;
  onBrowseAll: () => void;
  baseUrl?: string;
}

export function StarredView({ onNavigatePath, onBrowseAll, baseUrl }: StarredViewProps) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<FavCategory>("all");
  const [filterQuery, setFilterQuery] = useState("");
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareDialogTarget | null>(null);

  const query = useQuery({
    queryKey: ["files", "starred"],
    queryFn: ({ signal }) => api.listStarred(signal),
  });

  const unstarMutation = useMutation({
    mutationFn: (path: string) => api.setStarred(path, false),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["files", "starred"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      toast.success("Removed from Favorites.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update favorite.");
    },
  });

  const entries = query.data?.entries ?? [];
  const starredFolders = useMemo(() => entries.filter((e) => e.kind === "dir"), [entries]);
  const starredFiles = useMemo(() => entries.filter((e) => e.kind === "file"), [entries]);

  const filteredFiles = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return starredFiles.filter((file) => {
      if (category !== "all" && classifyGroup(file.name) !== category) return false;
      if (q && !file.name.toLowerCase().includes(q) && !file.rel_path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [category, filterQuery, starredFiles]);

  return (
    <section className="w-full space-y-6">
      <PageHeader
        title="Favorites"
        description={
          entries.length > 0
            ? `${entries.length} starred ${entries.length === 1 ? "item" : "items"} for quick access across your workspace.`
            : "Quick access to your starred folders and priority files."
        }
        actions={
          <Button variant="secondary" size="md" onClick={onBrowseAll}>
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
            Browse All Files
          </Button>
        }
      />

      {query.isLoading ? (
        <FavoritesViewSkeleton rows={4} />
      ) : query.isError ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Failed to load favorites."
          }
          onRetry={() => void query.refetch()}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          dashed
          icon={<Star className="h-5 w-5" aria-hidden="true" />}
          title="No starred items yet"
          description="Use the star action on any file, photo, or folder to pin it here."
          actions={
            <Button variant="primary" size="sm" onClick={onBrowseAll}>
              Browse All Files
            </Button>
          }
        />
      ) : (
        <div className="space-y-6 view-enter">
          {starredFolders.length > 0 && (
            <section aria-label="Starred Folders" className="space-y-3">
              <h2 className="text-sm font-semibold text-[var(--fg)]">Starred Folders</h2>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {starredFolders.map((folder) => (
                  <div
                    key={folder.rel_path}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-[var(--shadow-card)] hover:border-[var(--border-strong)] transition-colors duration-120"
                  >
                    <button
                      type="button"
                      onClick={() => onNavigatePath(folder.rel_path)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--folder-bg)] text-[var(--folder-fg)]">
                        <Folder className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[var(--fg)]">
                          {folder.name}
                        </p>
                        <p className="truncate text-xs text-[var(--fg-muted)]">
                          {parentFolder(folder.rel_path)}
                        </p>
                      </div>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 min-h-[32px] min-w-[32px] shrink-0"
                      aria-label={`Remove ${folder.name} from Favorites`}
                      disabled={unstarMutation.isPending}
                      onClick={() => unstarMutation.mutate(folder.rel_path)}
                    >
                      <Star
                        className="h-4 w-4 fill-[var(--warning)] text-[var(--warning)]"
                        aria-hidden="true"
                      />
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section aria-label="Starred Files" className="space-y-3.5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-sm font-semibold text-[var(--fg)]">Starred Files</h2>
                <AnimatedTabs
                  items={CATEGORY_TABS}
                  value={category}
                  onChange={setCategory}
                  variant="pill"
                  size="sm"
                  ariaLabel="Filter starred files by category"
                />
              </div>

              <div className="relative w-full sm:w-56">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--fg-muted)]"
                  aria-hidden="true"
                />
                <Input
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter starred files..."
                  aria-label="Filter starred files"
                  className="pl-8"
                />
              </div>
            </div>

            {filteredFiles.length === 0 ? (
              <EmptyState
                icon={<Star className="h-5 w-5" aria-hidden="true" />}
                title="No matching starred files"
                description="Try selecting All or clearing your filter."
              />
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Starred files table"
                className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
              >
                <table className="w-full min-w-[620px] border-separate border-spacing-0 text-left">
                  <thead>
                    <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
                      <th scope="col" className="px-4 py-3">
                        File Name
                      </th>
                      <th scope="col" className="px-3 py-3">
                        Folder
                      </th>
                      <th scope="col" className="px-3 py-3">
                        File Size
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
                    {filteredFiles.map((file) => (
                      <tr
                        key={file.rel_path}
                        className="hover:bg-[var(--surface-elevated)]/60 transition-colors duration-120"
                      >
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => setPreviewEntry(file)}
                            className="flex min-w-0 max-w-[320px] items-center gap-3 text-left"
                          >
                            <EntryVisual
                              name={file.name}
                              relPath={file.rel_path}
                              kind="file"
                            />
                            <span className="truncate font-medium text-[var(--fg)] hover:text-[var(--accent)] transition-colors">
                              {file.name}
                            </span>
                          </button>
                        </td>
                        <td className="px-3 py-3 text-xs text-[var(--fg-muted)]">
                          {parentFolder(file.rel_path)}
                        </td>
                        <td className="px-3 py-3 text-xs font-medium tabular-nums text-[var(--fg)]">
                          {formatBytes(file.size)}
                        </td>
                        <td className="px-3 py-3 text-xs tabular-nums text-[var(--fg-muted)]">
                          {formatDate(file.mod_time)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 min-h-[32px] min-w-[32px]"
                              aria-label={`Remove ${file.name} from Favorites`}
                              disabled={unstarMutation.isPending}
                              onClick={() => unstarMutation.mutate(file.rel_path)}
                            >
                              <Star
                                className="h-4 w-4 fill-[var(--warning)] text-[var(--warning)]"
                                aria-hidden="true"
                              />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 min-h-[32px] min-w-[32px]"
                              aria-label={`Share ${file.name}`}
                              onClick={() =>
                                setShareTarget({
                                  relPath: file.rel_path,
                                  name: file.name,
                                  kind: "file",
                                })
                              }
                            >
                              <Share2 className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      <PreviewModal
        entry={previewEntry}
        onClose={() => setPreviewEntry(null)}
        items={filteredFiles}
        onSelectEntry={(next) => setPreviewEntry(next)}
        onShare={(entry) => {
          setPreviewEntry(null);
          setShareTarget({ relPath: entry.rel_path, name: entry.name, kind: "file" });
        }}
      />

      <ShareDialog
        open={Boolean(shareTarget)}
        onOpenChange={(open) => !open && setShareTarget(null)}
        target={shareTarget}
        baseUrl={baseUrl}
      />
    </section>
  );
}
