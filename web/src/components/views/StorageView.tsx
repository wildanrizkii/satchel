import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Cloud,
  Eye,
  FileText,
  Film,
  HardDrive,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../lib/api";
import { formatBytes, formatDate } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { FileEntry } from "../../types";
import { DeleteToTrashDialog } from "../features/FileContextModals";
import { PreviewModal } from "../features/PreviewModal";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { StorageViewSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { EntryVisual } from "../ui/ThumbIcon";

function parentFolder(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "All Files" : relPath.slice(0, idx);
}

export function StorageView({ onNavigate }: { onNavigate: (path: string) => void }) {
  const queryClient = useQueryClient();
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [filterQuery, setFilterQuery] = useState("");
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [deleteEntries, setDeleteEntries] = useState<FileEntry[]>([]);

  const query = useQuery({
    queryKey: ["storage", "summary"],
    queryFn: ({ signal }) => api.getStorageSummary(signal),
  });

  const data = query.data;
  const categories = data?.categories ?? [];
  const largestFiles = data?.largest_files ?? [];

  const photosCat = categories.find((c) => c.key === "images");
  const videosCat = categories.find((c) => c.key === "videos");
  const docsCat = categories.find((c) => c.key === "documents");
  const otherBytes = categories
    .filter((c) => !["images", "videos", "documents"].includes(c.key))
    .reduce((acc, c) => acc + c.bytes, 0);

  const filteredFiles = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return largestFiles.filter((file) => {
      if (selectedCategory !== "all" && file.category !== selectedCategory) return false;
      if (q && !file.name.toLowerCase().includes(q) && !file.rel_path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [filterQuery, largestFiles, selectedCategory]);

  const barTotal = useMemo(() => {
    if (!data) return 1;
    if (data.quota_bytes > 0) return data.quota_bytes;
    return Math.max(1, data.total_bytes + data.trash_bytes);
  }, [data]);

  const usedPct =
    data && data.quota_bytes > 0
      ? Math.min(100, Math.round((data.total_bytes / data.quota_bytes) * 100))
      : 0;
  const isNearFull = Boolean(data && data.quota_bytes > 0 && usedPct >= 85);
  const isCritical = Boolean(data && data.quota_bytes > 0 && usedPct >= 95);
  const remainingBytes =
    data && data.quota_bytes > 0 ? Math.max(0, data.quota_bytes - data.total_bytes) : null;

  const largestTotalBytes = useMemo(
    () => filteredFiles.reduce((acc, f) => acc + f.size, 0),
    [filteredFiles],
  );

  const summaryCards = [
    {
      key: "images",
      label: "Photos",
      sub: `${(photosCat?.count ?? 0).toLocaleString("en-US")} files`,
      value: formatBytes(photosCat?.bytes ?? 0),
      Icon: ImageIcon,
      filterable: true,
    },
    {
      key: "videos",
      label: "Videos",
      sub: `${(videosCat?.count ?? 0).toLocaleString("en-US")} files`,
      value: formatBytes(videosCat?.bytes ?? 0),
      Icon: Film,
      filterable: true,
    },
    {
      key: "documents",
      label: "Documents",
      sub: `${(docsCat?.count ?? 0).toLocaleString("en-US")} files`,
      value: formatBytes(docsCat?.bytes ?? 0),
      Icon: FileText,
      filterable: true,
    },
    {
      key: "free",
      label: "Free Space",
      sub: data?.quota_bytes === -1 ? "Unlimited" : "Available",
      value:
        remainingBytes !== null
          ? formatBytes(remainingBytes)
          : data?.quota_bytes === 0
            ? "0 B"
            : "Unlimited",
      Icon: Cloud,
      filterable: false,
    },
  ];

  return (
    <section className="w-full space-y-6">
      <PageHeader
        title="Storage"
        description="Monitor your workspace capacity and clean up large files."
        actions={
          <>
            <Button variant="secondary" size="md" onClick={() => onNavigate("/trash")}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Clean Up Trash
              {data && data.trash_count > 0 && (
                <span className="tabular-nums text-xs text-[var(--fg-muted)]">
                  ({data.trash_count})
                </span>
              )}
            </Button>
            <Button
              variant="secondary"
              size="md"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw
                className={cn("h-4 w-4", query.isFetching && "animate-spin")}
                aria-hidden="true"
              />
              Rescan
            </Button>
          </>
        }
      />

      {query.isLoading ? (
        <StorageViewSkeleton />
      ) : query.isError || !data ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Failed to load storage summary."
          }
          onRetry={() => void query.refetch()}
        />
      ) : (
        <div className="space-y-6 view-enter">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="text-xl font-semibold tracking-[-0.02em] tabular-nums text-[var(--fg)]">
                    {formatBytes(data.total_bytes)}
                    {data.quota_bytes > 0 ? ` used of ${formatBytes(data.quota_bytes)}` : " used"}
                  </h2>
                  {isCritical && <Badge variant="danger">Storage almost full</Badge>}
                  {!isCritical && isNearFull && <Badge variant="warning">Nearing limit</Badge>}
                  {data.quota_bytes === 0 && <Badge variant="warning">Read only</Badge>}
                  {data.quota_bytes < 0 && <Badge variant="neutral">Unlimited</Badge>}
                  {data.truncated && <Badge variant="warning">Scan truncated</Badge>}
                </div>
                <p className="mt-1 text-sm tabular-nums text-[var(--fg-muted)]">
                  {remainingBytes !== null
                    ? `${formatBytes(remainingBytes)} available across ${data.total_files.toLocaleString("en-US")} files and ${data.total_folders.toLocaleString("en-US")} folders.`
                    : `${data.total_files.toLocaleString("en-US")} files across ${data.total_folders.toLocaleString("en-US")} folders.`}
                  {data.trash_bytes > 0 && ` (${formatBytes(data.trash_bytes)} in Trash)`}
                </p>
              </div>
              {data.quota_bytes > 0 && (
                <span
                  className={cn(
                    "text-sm font-semibold tabular-nums",
                    isCritical
                      ? "text-[var(--danger-soft-fg)]"
                      : isNearFull
                        ? "text-[var(--warning-soft-fg)]"
                        : "text-[var(--fg)]",
                  )}
                >
                  {usedPct}% used
                </span>
              )}
            </div>

            <div
              role="img"
              aria-label="Storage distribution across file categories"
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]"
            >
              {(photosCat?.bytes ?? 0) > 0 && (
                <div
                  title={`Photos: ${formatBytes(photosCat!.bytes)}`}
                  style={{ width: `${Math.max(((photosCat!.bytes) / barTotal) * 100, 1)}%` }}
                  className="h-full bg-[var(--accent)] transition-[width] duration-200"
                />
              )}
              {(videosCat?.bytes ?? 0) > 0 && (
                <div
                  title={`Videos: ${formatBytes(videosCat!.bytes)}`}
                  style={{ width: `${Math.max(((videosCat!.bytes) / barTotal) * 100, 1)}%` }}
                  className="h-full bg-[var(--storage-seg-video)] transition-[width] duration-200"
                />
              )}
              {(docsCat?.bytes ?? 0) > 0 && (
                <div
                  title={`Documents: ${formatBytes(docsCat!.bytes)}`}
                  style={{ width: `${Math.max(((docsCat!.bytes) / barTotal) * 100, 1)}%` }}
                  className="h-full bg-[var(--storage-seg-doc)] transition-[width] duration-200"
                />
              )}
              {otherBytes > 0 && (
                <div
                  title={`Other: ${formatBytes(otherBytes)}`}
                  style={{ width: `${Math.max((otherBytes / barTotal) * 100, 1)}%` }}
                  className="h-full bg-[var(--storage-seg-other)] transition-[width] duration-200"
                />
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {summaryCards.map((card) => {
                const Icon = card.Icon;
                const active = card.filterable && selectedCategory === card.key;
                const content = (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg-muted)]">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--fg)]">{card.label}</p>
                        <p className="text-xs tabular-nums text-[var(--fg-muted)]">{card.sub}</p>
                      </div>
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--fg)]">
                      {card.value}
                    </span>
                  </div>
                );

                if (!card.filterable) {
                  return (
                    <div
                      key={card.key}
                      className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5"
                    >
                      {content}
                    </div>
                  );
                }

                return (
                  <button
                    key={card.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setSelectedCategory((prev) => (prev === card.key ? "all" : card.key))
                    }
                    className={cn(
                      "rounded-xl border p-3.5 text-left transition-colors duration-120",
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                        : "border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)]",
                    )}
                  >
                    {content}
                  </button>
                );
              })}
            </div>
          </div>

          <section aria-label="Largest Files" className="space-y-3.5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-sm font-semibold text-[var(--fg)]">Largest Files</h2>
                <span className="text-xs font-medium tabular-nums text-[var(--fg-muted)]">
                  {formatBytes(largestTotalBytes)} total
                </span>
                {selectedCategory !== "all" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedCategory("all")}
                  >
                    Clear category filter
                  </Button>
                )}
              </div>

              <div className="relative w-full sm:w-60">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--fg-muted)]"
                  aria-hidden="true"
                />
                <Input
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="Filter large files..."
                  aria-label="Filter large files"
                  className="pl-8"
                />
              </div>
            </div>

            {filteredFiles.length === 0 ? (
              <EmptyState
                icon={<HardDrive className="h-5 w-5" aria-hidden="true" />}
                title="No large files to display"
                description={
                  selectedCategory !== "all" || filterQuery
                    ? "Try clearing your category filter or search term."
                    : "Upload files to see your largest items ranked here for easy cleanup."
                }
              />
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Largest files table"
                className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
              >
                <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left">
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
                            className="flex min-w-0 max-w-[300px] items-center gap-3 text-left"
                          >
                            <EntryVisual name={file.name} relPath={file.rel_path} kind="file" />
                            <span className="truncate font-medium text-[var(--fg)] hover:text-[var(--accent)] transition-colors">
                              {file.name}
                            </span>
                          </button>
                        </td>
                        <td className="px-3 py-3 text-xs text-[var(--fg-muted)]">
                          {parentFolder(file.rel_path)}
                        </td>
                        <td className="px-3 py-3 text-xs font-semibold tabular-nums text-[var(--fg)]">
                          {formatBytes(file.size)}
                        </td>
                        <td className="px-3 py-3 text-xs tabular-nums text-[var(--fg-muted)]">
                          {formatDate(file.mod_time)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 min-h-[32px] min-w-[32px]"
                              aria-label={`Preview ${file.name}`}
                              onClick={() => setPreviewEntry(file)}
                            >
                              <Eye className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                            </Button>
                            <Button
                              variant="secondary"
                              size="sm"
                              className="border-[var(--danger)]/35 text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                              onClick={() => setDeleteEntries([file])}
                            >
                              Move to Trash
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

      <PreviewModal entry={previewEntry} onClose={() => setPreviewEntry(null)} />

      <DeleteToTrashDialog
        entries={deleteEntries}
        onClose={() => setDeleteEntries([])}
        onDeleted={() => {
          void queryClient.invalidateQueries({ queryKey: ["storage", "summary"] });
        }}
      />
    </section>
  );
}
