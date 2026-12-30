import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, Loader2, RotateCcw, Search, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { formatBytes, formatDate } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { TrashItem } from "../../types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { TrashSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";

type TrashFilter = "all" | "design" | "documents" | "media";

const TRASH_TABS: TabItem<TrashFilter>[] = [
  { value: "all", label: "All Items" },
  { value: "design", label: "Design" },
  { value: "documents", label: "Documents" },
  { value: "media", label: "Media" },
];

function classifyTrashType(name: string): Exclude<TrashFilter, "all"> | "other" {
  const dot = name.lastIndexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot).toLowerCase();
  if ([".fig", ".sketch", ".psd", ".ai", ".xd", ".svg"].includes(ext)) return "design";
  if ([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv"].includes(ext)) {
    return "documents";
  }
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".mov", ".mkv", ".webm", ".mp3"].includes(ext)) {
    return "media";
  }
  return "other";
}

function getRetentionInfo(purgeAfter: string): { label: string; urgent: boolean } {
  const target = new Date(purgeAfter).getTime();
  if (Number.isNaN(target)) return { label: "-", urgent: false };
  const diffMs = target - Date.now();
  if (diffMs <= 0) return { label: "Expiring soon", urgent: true };
  const days = Math.ceil(diffMs / 86_400_000);
  return { label: `${days} ${days === 1 ? "day" : "days"} left`, urgent: days <= 7 };
}

function originalFolder(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "All Files" : relPath.slice(0, idx);
}

export function TrashView() {
  const queryClient = useQueryClient();
  const [filterTab, setFilterTab] = useState<TrashFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<TrashItem | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [isRestoringAll, setIsRestoringAll] = useState(false);

  const query = useQuery({
    queryKey: ["trash"],
    queryFn: () => api.listTrash(),
  });

  const invalidateStorage = () => {
    void queryClient.invalidateQueries({ queryKey: ["trash"] });
    void queryClient.invalidateQueries({ queryKey: ["files"] });
    void queryClient.invalidateQueries({ queryKey: ["photos"] });
    void queryClient.invalidateQueries({ queryKey: ["shares"] });
    void queryClient.invalidateQueries({ queryKey: ["storage"] });
    void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
  };

  const restoreMutation = useMutation({
    mutationFn: (id: string) => api.restoreTrash(id),
    onSuccess: (res) => {
      invalidateStorage();
      toast.success(`Restored to /${res.path}.`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to restore item.");
    },
  });

  const deletePermanentMutation = useMutation({
    mutationFn: (id: string) => api.deleteTrashPermanent(id),
    onSuccess: () => {
      invalidateStorage();
      toast.success("Item deleted forever.");
      setConfirmDelete(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to permanently delete item.");
    },
  });

  const emptyMutation = useMutation({
    mutationFn: () => api.emptyTrash(),
    onSuccess: (res) => {
      invalidateStorage();
      toast.success(`Trash emptied (${res.removed} items removed).`);
      setConfirmEmpty(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to empty Trash.");
    },
  });

  const items = query.data?.items ?? [];
  const totalBytes = useMemo(
    () => items.reduce((acc, item) => acc + item.size_bytes, 0),
    [items],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filterTab !== "all" && classifyTrashType(item.original_name) !== filterTab) {
        return false;
      }
      if (
        q &&
        !item.original_name.toLowerCase().includes(q) &&
        !item.original_rel_path.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [filterTab, items, searchQuery]);

  const handleRestoreAll = async () => {
    if (items.length === 0 || isRestoringAll) return;
    setIsRestoringAll(true);
    let restored = 0;
    try {
      for (const item of items) {
        await api.restoreTrash(item.id);
        restored += 1;
      }
      invalidateStorage();
      toast.success(`Restored ${restored} ${restored === 1 ? "item" : "items"}.`);
    } catch (err) {
      invalidateStorage();
      toast.error(
        err instanceof Error ? err.message : `Restored ${restored} items before an error occurred.`,
      );
    } finally {
      setIsRestoringAll(false);
    }
  };

  return (
    <section className="w-full view-enter space-y-5">
      <PageHeader
        title="Trash"
        description="Items in Trash are automatically deleted forever after 30 days."
        actions={
          <>
            <Button
              variant="secondary"
              size="md"
              disabled={items.length === 0 || isRestoringAll}
              onClick={() => void handleRestoreAll()}
            >
              {isRestoringAll ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              )}
              Restore All
            </Button>
            <Button
              variant="danger"
              size="md"
              disabled={items.length === 0 || emptyMutation.isPending}
              onClick={() => setConfirmEmpty(true)}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Empty Trash
            </Button>
          </>
        }
      />

      {items.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm text-[var(--fg-muted)]">
            <Info className="h-4 w-4 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
            <span className="tabular-nums">
              Showing {items.length} deleted {items.length === 1 ? "item" : "items"} (
              {formatBytes(totalBytes)} recoverable). Restore files to return them to their original
              folders.
            </span>
          </div>
          <Badge variant="neutral" className="self-start sm:self-auto shrink-0">
            30-day retention
          </Badge>
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <AnimatedTabs
          items={TRASH_TABS}
          value={filterTab}
          onChange={setFilterTab}
          variant="pill"
          size="sm"
          ariaLabel="Filter deleted files by type"
        />

        <div className="relative w-full sm:w-60">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--fg-muted)]"
            aria-hidden="true"
          />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search deleted files..."
            aria-label="Search deleted files"
            className="pl-8"
          />
        </div>
      </div>

      {query.isLoading ? (
        <TrashSkeleton />
      ) : query.isError ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Failed to load Trash."
          }
          onRetry={() => void query.refetch()}
        />
      ) : items.length === 0 ? (
        <EmptyState
          dashed
          icon={<Trash2 className="h-5 w-5" aria-hidden="true" />}
          title="Trash is empty"
          description="Files or folders you delete are kept here for 30 days before permanent removal."
        />
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={<Trash2 className="h-5 w-5" aria-hidden="true" />}
          title="No matching deleted items"
          description="Try clearing your search or switching back to All Items."
        />
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label="Deleted files table"
          className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
        >
          <table className="w-full min-w-[680px] border-separate border-spacing-0 text-left">
            <thead>
              <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
                <th scope="col" className="px-4 py-3">
                  File Name
                </th>
                <th scope="col" className="px-3 py-3">
                  Original Location
                </th>
                <th scope="col" className="px-3 py-3">
                  Deleted Date
                </th>
                <th scope="col" className="px-3 py-3">
                  File Size
                </th>
                <th scope="col" className="px-3 py-3">
                  Retention
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
              {filteredItems.map((item) => {
                const { Icon } = getEntryIcon({ name: item.original_name, kind: item.kind });
                const retention = getRetentionInfo(item.purge_after);
                const isRestoring =
                  restoreMutation.isPending && restoreMutation.variables === item.id;
                return (
                  <tr
                    key={item.id}
                    className="hover:bg-[var(--surface-elevated)]/60 transition-colors duration-120"
                  >
                    <td className="px-4 py-3">
                      <div className="flex min-w-0 max-w-[260px] items-center gap-3">
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="truncate font-medium text-[var(--fg)]" title={item.original_name}>
                          {item.original_name}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-3 text-xs text-[var(--fg-muted)]">
                      {originalFolder(item.original_rel_path)}
                    </td>
                    <td className="px-3 py-3 text-xs tabular-nums text-[var(--fg-muted)]">
                      {formatDate(item.deleted_at)}
                    </td>
                    <td className="px-3 py-3 text-xs font-medium tabular-nums text-[var(--fg)]">
                      {formatBytes(item.size_bytes)}
                    </td>
                    <td className="px-3 py-3">
                      <span
                        className={cn(
                          "text-xs font-medium tabular-nums",
                          retention.urgent
                            ? "text-[var(--danger-soft-fg)]"
                            : "text-[var(--fg-muted)]",
                        )}
                      >
                        {retention.label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={restoreMutation.isPending}
                          onClick={() => restoreMutation.mutate(item.id)}
                        >
                          {isRestoring ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Restore
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 min-h-[32px] min-w-[32px] text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                          aria-label={`Delete ${item.original_name} forever`}
                          onClick={() => setConfirmDelete(item)}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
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

      <Dialog
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => !open && setConfirmDelete(null)}
      >
        <DialogContent
          size="sm"
          title="Delete forever?"
          description={
            confirmDelete
              ? `"${confirmDelete.original_name}" will be permanently deleted and cannot be recovered.`
              : ""
          }
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setConfirmDelete(null)}
              disabled={deletePermanentMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={deletePermanentMutation.isPending}
              onClick={() =>
                confirmDelete && deletePermanentMutation.mutate(confirmDelete.id)
              }
            >
              {deletePermanentMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Delete Forever
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmEmpty} onOpenChange={setConfirmEmpty}>
        <DialogContent
          size="sm"
          title="Empty Trash?"
          description={`All ${items.length} items in Trash will be permanently deleted and cannot be recovered.`}
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setConfirmEmpty(false)}
              disabled={emptyMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={emptyMutation.isPending}
              onClick={() => emptyMutation.mutate()}
            >
              {emptyMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Empty Trash
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
