import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Users } from "lucide-react";
import { api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { formatDate } from "../../lib/format";
import type { SharePermission } from "../../types";
import { SHARE_PERMISSION_LABELS } from "../features/ShareDialog";
import { Badge, type BadgeVariant } from "../ui/Badge";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/PageHeader";
import { SharedWithMeSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";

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
    <section className="w-full view-enter space-y-5">
      <PageHeader
        title="Dibagikan kepada Saya"
        description="File dan folder yang dibagikan pengguna lain kepada akun Anda."
      />

      {query.isLoading ? (
        <SharedWithMeSkeleton />
      ) : query.isError ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Gagal memuat daftar item yang dibagikan."
          }
          onRetry={() => void query.refetch()}
        />
      ) : shares.length === 0 ? (
        <EmptyState
          icon={<Users className="h-5 w-5" aria-hidden="true" />}
          title="Belum ada item dibagikan"
          description="Item yang dibagikan pengguna lain kepada Anda akan muncul di sini."
        />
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
              const { Icon, colorClass } = getEntryIcon({
                name: item.target_name || "Item",
                kind: item.target_kind,
              });
              const href = `/s/${encodeURIComponent(item.token)}`;
              return (
                <li
                  key={item.token}
                  className="flex flex-col md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_140px_120px_auto] md:items-center gap-3 md:gap-4 px-4 py-3.5 hover:bg-[var(--surface-elevated)] transition-colors"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)]">
                      <Icon className={`h-4 w-4 ${colorClass}`} aria-hidden="true" />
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
