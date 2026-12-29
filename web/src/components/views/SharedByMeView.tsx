import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Ban,
  Copy,
  File as FileIcon,
  Folder,
  Link2,
  Loader2,
  Pencil,
  Share2,
  Users,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { copyTextToClipboard, formatBytes, formatDateTime } from "../../lib/format";
import type { Share } from "../../types";
import {
  SHARE_PERMISSION_LABELS,
  ShareDialog,
  buildShareUrl,
} from "../features/ShareDialog";
import { Badge, type BadgeVariant } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Skeleton } from "../ui/Skeleton";

function getShareStatus(share: Share): { label: string; variant: BadgeVariant } {
  if (share.revoked_at) return { label: "Dicabut", variant: "danger" };
  if (share.expires_at && new Date(share.expires_at).getTime() <= Date.now()) {
    return { label: "Kedaluwarsa", variant: "warning" };
  }
  if (share.trashed) return { label: "Di Sampah", variant: "warning" };
  if (share.broken) return { label: "File Hilang", variant: "danger" };
  return { label: "Aktif", variant: "success" };
}

export function SharedByMeView({ baseUrl }: { baseUrl?: string }) {
  const queryClient = useQueryClient();
  const [editingShare, setEditingShare] = useState<Share | null>(null);
  const [revokingShare, setRevokingShare] = useState<Share | null>(null);

  const query = useQuery({
    queryKey: ["shares", "by-me"],
    queryFn: () => api.listSharesByMe(),
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.deleteShare(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      toast.success("Tautan berbagi berhasil dicabut.");
      setRevokingShare(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal mencabut tautan berbagi.");
    },
  });

  const handleCopy = async (share: Share) => {
    const ok = await copyTextToClipboard(buildShareUrl(share.token, baseUrl));
    if (ok) {
      toast.success("Tautan disalin ke clipboard.");
    } else {
      toast.error("Gagal menyalin tautan.");
    }
  };

  const shares = query.data?.shares ?? [];

  return (
    <section className="mx-auto max-w-5xl view-enter space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
          Dibagikan oleh Saya
        </h1>
        <p className="mt-1 text-sm text-[var(--fg-muted)]">
          Kelola tautan berbagi, batas akses, dan izin item milik Anda.
        </p>
      </div>

      {query.isLoading ? (
        <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-3/4" />
        </div>
      ) : query.isError ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex items-start gap-2.5 text-sm text-[var(--danger-soft-fg)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {query.error instanceof Error
                ? query.error.message
                : "Gagal memuat daftar tautan berbagi."}
            </span>
          </div>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : shares.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
            <Share2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-[var(--fg)]">Belum ada item yang Anda bagikan</p>
          <p className="mt-1 text-sm text-[var(--fg-muted)]">
            Buka menu aksi pada file atau folder di Drive Saya lalu pilih Bagikan.
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {shares.map((share) => {
            const Icon = share.target_kind === "dir" ? Folder : FileIcon;
            const status = getShareStatus(share);
            const targetName =
              share.target_rel_path.split("/").filter(Boolean).pop() ||
              share.target_rel_path ||
              "Item";
            const isRevoked = Boolean(share.revoked_at);
            const showUploadStats =
              share.permission === "uploader" ||
              share.permission === "editor" ||
              share.uploaded_bytes > 0;

            return (
              <li
                key={share.id}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 transition-colors hover:border-[var(--border-strong)]"
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-start gap-3">
                      <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                        <Icon
                          className={
                            share.target_kind === "dir"
                              ? "h-4 w-4 text-[var(--accent)]"
                              : "h-4 w-4"
                          }
                          aria-hidden="true"
                        />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[var(--fg)]">
                          {targetName}
                        </p>
                        <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                          /{share.target_rel_path}
                        </p>
                        {share.label && (
                          <p className="mt-0.5 text-xs text-[var(--fg-muted)]">{share.label}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pl-12">
                      <Badge variant={status.variant}>{status.label}</Badge>
                      <Badge variant="neutral" className="gap-1">
                        {share.mode === "token" ? (
                          <Link2 className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <Users className="h-3 w-3" aria-hidden="true" />
                        )}
                        {share.mode === "token" ? "Link Bertoken" : "Khusus User"}
                      </Badge>
                      <Badge variant="accent">
                        {SHARE_PERMISSION_LABELS[share.permission]}
                      </Badge>
                      {share.has_passcode && <Badge variant="warning">Berkode akses</Badge>}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-12 text-xs tabular-nums text-[var(--fg-muted)]">
                      <span>
                        Unduhan: {share.download_count}
                        {share.max_downloads !== null && share.max_downloads !== undefined
                          ? ` / ${share.max_downloads}`
                          : ""}
                      </span>
                      {showUploadStats && (
                        <span>
                          Unggahan: {formatBytes(share.uploaded_bytes)}
                          {share.max_upload_bytes !== null && share.max_upload_bytes !== undefined
                            ? ` / ${formatBytes(share.max_upload_bytes)}`
                            : ""}
                        </span>
                      )}
                      {share.mode === "users" && (
                        <span>{share.users?.length ?? 0} pengguna</span>
                      )}
                      {share.expires_at && (
                        <span>Kedaluwarsa: {formatDateTime(share.expires_at)}</span>
                      )}
                    </div>
                  </div>

                  {!isRevoked && (
                    <div className="flex flex-wrap items-center gap-2 pl-12 lg:pl-0 shrink-0">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleCopy(share)}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Salin Tautan
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setEditingShare(share)}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                        onClick={() => setRevokingShare(share)}
                      >
                        <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                        Cabut
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ShareDialog
        open={Boolean(editingShare)}
        onOpenChange={(open) => !open && setEditingShare(null)}
        editShare={editingShare}
        baseUrl={baseUrl}
      />

      <Dialog
        open={Boolean(revokingShare)}
        onOpenChange={(open) => !open && setRevokingShare(null)}
      >
        <DialogContent
          size="sm"
          title="Cabut tautan berbagi?"
          description="Siapa pun yang memiliki tautan ini tidak lagi dapat mengakses file atau folder tersebut."
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setRevokingShare(null)}
              disabled={revokeMutation.isPending}
            >
              Batal
            </Button>
            <Button
              variant="danger"
              disabled={revokeMutation.isPending}
              onClick={() => revokingShare && revokeMutation.mutate(revokingShare.id)}
            >
              {revokeMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Cabut Tautan
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
