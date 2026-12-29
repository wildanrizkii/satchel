import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ExternalLink, File as FileIcon, Folder, Users } from "lucide-react";
import { api } from "../../lib/api";
import { formatDate } from "../../lib/format";
import type { SharePermission } from "../../types";
import { SHARE_PERMISSION_LABELS } from "../features/ShareDialog";
import { Badge, type BadgeVariant } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";

function permissionVariant(perm: SharePermission): BadgeVariant {
  switch (perm) {
    case "editor":
      return "accent";
    case "uploader":
      return "warning";
    default:
      return "neutral";
  }
}

export function SharedWithMeView({
  onNavigate,
}: {
  onNavigate: (path: string) => void;
}) {
  const query = useQuery({
    queryKey: ["shares", "with-me"],
    queryFn: () => api.listSharesWithMe(),
  });

  const shares = query.data?.shares ?? [];

  return (
    <section className="mx-auto max-w-5xl view-enter space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
          Dibagikan kepada Saya
        </h1>
        <p className="mt-1 text-sm text-[var(--fg-muted)]">
          File dan folder yang dibagikan pengguna lain kepada akun Anda.
        </p>
      </div>

      {query.isLoading ? (
        <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-3/4" />
        </div>
      ) : query.isError ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
          <div className="flex items-start gap-2.5 text-sm text-[var(--danger-soft-fg)]">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {query.error instanceof Error
                ? query.error.message
                : "Gagal memuat daftar item yang dibagikan."}
            </span>
          </div>
          <Button variant="secondary" onClick={() => void query.refetch()}>
            Coba lagi
          </Button>
        </div>
      ) : shares.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
            <Users className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-[var(--fg)]">Belum ada item dibagikan</p>
          <p className="mt-1 text-sm text-[var(--fg-muted)]">
            Item yang dibagikan pengguna lain kepada Anda akan muncul di sini.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="hidden md:grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_140px_120px_auto] items-center gap-4 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-medium text-[var(--fg-muted)]">
            <span>Nama</span>
            <span>Pemilik</span>
            <span>Izin</span>
            <span>Kedaluwarsa</span>
            <span className="sr-only">Aksi</span>
          </div>
          <ul className="divide-y divide-[var(--border)]">
            {shares.map((item) => {
              const Icon = item.target_kind === "dir" ? Folder : FileIcon;
              const href = `/s/${encodeURIComponent(item.token)}`;
              return (
                <li
                  key={item.token}
                  className="flex flex-col md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_140px_120px_auto] md:items-center gap-3 md:gap-4 px-4 py-3.5 hover:bg-[var(--surface-elevated)] transition-colors"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                      <Icon
                        className={
                          item.target_kind === "dir"
                            ? "h-4 w-4 text-[var(--accent)]"
                            : "h-4 w-4"
                        }
                        aria-hidden="true"
                      />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[var(--fg)]">
                        {item.target_name || "Item dibagikan"}
                      </p>
                      {item.label && (
                        <p className="truncate text-xs text-[var(--fg-muted)]">{item.label}</p>
                      )}
                      <p className="mt-0.5 text-xs text-[var(--fg-muted)] md:hidden">
                        Dari {item.owner_name}
                      </p>
                    </div>
                  </div>

                  <span className="hidden md:block truncate text-sm text-[var(--fg-muted)]">
                    {item.owner_name}
                  </span>

                  <div className="flex items-center gap-2 md:block">
                    <Badge variant={permissionVariant(item.effective_perm)}>
                      {SHARE_PERMISSION_LABELS[item.effective_perm]}
                    </Badge>
                    {item.expires_at && (
                      <span className="text-xs tabular-nums text-[var(--fg-muted)] md:hidden">
                        s/d {formatDate(item.expires_at)}
                      </span>
                    )}
                  </div>

                  <span className="hidden md:block text-xs tabular-nums text-[var(--fg-muted)]">
                    {item.expires_at ? formatDate(item.expires_at) : "Tidak ada"}
                  </span>

                  <div className="flex justify-end">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onNavigate(href)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Buka
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
