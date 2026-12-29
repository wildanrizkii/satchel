import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  File as FileIcon,
  Folder,
  Loader2,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import type { TrashItem } from "../../types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Skeleton } from "../ui/Skeleton";

function formatPurgeCountdown(purgeAfter: string): string {
  const target = new Date(purgeAfter).getTime();
  if (Number.isNaN(target)) return "-";
  const diffMs = target - Date.now();
  if (diffMs <= 0) return "Segera dihapus permanen";
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 24) return `${Math.max(1, hours)} jam lagi`;
  const days = Math.ceil(diffMs / 86_400_000);
  return `${days} hari lagi`;
}

export function TrashView() {
  const queryClient = useQueryClient();
  const [confirmDelete, setConfirmDelete] = useState<TrashItem | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const query = useQuery({
    queryKey: ["trash"],
    queryFn: () => api.listTrash(),
  });

  const invalidateStorage = () => {
    void queryClient.invalidateQueries({ queryKey: ["trash"] });
    void queryClient.invalidateQueries({ queryKey: ["files"] });
    void queryClient.invalidateQueries({ queryKey: ["shares"] });
    void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
  };

  const restoreMutation = useMutation({
    mutationFn: (id: string) => api.restoreTrash(id),
    onSuccess: (res) => {
      invalidateStorage();
      toast.success(`Item dipulihkan ke /${res.path}.`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal memulihkan item.");
    },
  });

  const deletePermanentMutation = useMutation({
    mutationFn: (id: string) => api.deleteTrashPermanent(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["trash"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      toast.success("Item dihapus permanen.");
      setConfirmDelete(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus permanen.");
    },
  });

  const emptyMutation = useMutation({
    mutationFn: () => api.emptyTrash(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["trash"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      toast.success(`Sampah dikosongkan (${res.removed} item dihapus).`);
      setConfirmEmpty(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal mengosongkan sampah.");
    },
  });

  const items = query.data?.items ?? [];

  return (
    <section className="mx-auto max-w-5xl view-enter space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
            Sampah
          </h1>
          <p className="mt-1 text-sm text-[var(--fg-muted)]">
            Item yang dihapus dapat dipulihkan sebelum jadwal penghapusan permanen.
          </p>
        </div>

        <Button
          variant="danger"
          disabled={items.length === 0 || emptyMutation.isPending}
          onClick={() => setConfirmEmpty(true)}
          className="self-start sm:self-auto"
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          Kosongkan Sampah
        </Button>
      </div>

      {query.isLoading ? (
        <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-2/3" />
        </div>
      ) : query.isError ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex items-start gap-2.5 text-sm text-[var(--danger-soft-fg)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {query.error instanceof Error
                ? query.error.message
                : "Gagal memuat daftar sampah."}
            </span>
          </div>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
            <Trash2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-[var(--fg)]">Sampah kosong</p>
          <p className="mt-1 text-sm text-[var(--fg-muted)]">
            File atau folder yang Anda hapus akan disimpan sementara di sini.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <ul className="divide-y divide-[var(--border)]">
            {items.map((item) => {
              const Icon = item.kind === "dir" ? Folder : FileIcon;
              const isRestoring =
                restoreMutation.isPending && restoreMutation.variables === item.id;
              return (
                <li
                  key={item.id}
                  className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-4 py-3.5 hover:bg-[var(--surface-elevated)] transition-colors"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                      <Icon
                        className={
                          item.kind === "dir"
                            ? "h-4 w-4 text-[var(--accent)]"
                            : "h-4 w-4"
                        }
                        aria-hidden="true"
                      />
                    </span>
                    <div className="min-w-0 space-y-1">
                      <p className="truncate text-sm font-medium text-[var(--fg)]">
                        {item.original_name}
                      </p>
                      <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                        /{item.original_rel_path}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-[var(--fg-muted)]">
                        <span>{formatBytes(item.size_bytes)}</span>
                        <span>Dihapus {formatDateTime(item.deleted_at)}</span>
                        <Badge variant="warning">
                          {formatPurgeCountdown(item.purge_after)}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pl-12 lg:pl-0 shrink-0">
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
                      Pulihkan
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                      onClick={() => setConfirmDelete(item)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Hapus Permanen
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <Dialog
        open={Boolean(confirmDelete)}
        onOpenChange={(open) => !open && setConfirmDelete(null)}
      >
        <DialogContent
          size="sm"
          title="Hapus permanen?"
          description={
            confirmDelete
              ? `"${confirmDelete.original_name}" akan dihapus selamanya dan tidak dapat dipulihkan.`
              : ""
          }
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setConfirmDelete(null)}
              disabled={deletePermanentMutation.isPending}
            >
              Batal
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
              Hapus Permanen
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmEmpty} onOpenChange={setConfirmEmpty}>
        <DialogContent
          size="sm"
          title="Kosongkan Sampah?"
          description={`Semua ${items.length} item di Sampah akan dihapus secara permanen dan tidak dapat dipulihkan.`}
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setConfirmEmpty(false)}
              disabled={emptyMutation.isPending}
            >
              Batal
            </Button>
            <Button
              variant="danger"
              disabled={emptyMutation.isPending}
              onClick={() => emptyMutation.mutate()}
            >
              {emptyMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Kosongkan Sekarang
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
