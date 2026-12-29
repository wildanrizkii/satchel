import { useQuery } from "@tanstack/react-query";
import { Clock, Download, Eye, Folder } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import type { FileEntry } from "../../types";
import { PreviewModal } from "../features/PreviewModal";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/PageHeader";
import { FileListSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { EntryVisual } from "../ui/ThumbIcon";

export function RecentView({ onNavigatePath }: { onNavigatePath: (path: string) => void }) {
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);

  const query = useQuery({
    queryKey: ["files", "recent"],
    queryFn: ({ signal }) => api.listRecent(signal),
  });

  const entries = query.data?.entries ?? [];

  const handleOpen = (entry: FileEntry) => {
    if (entry.kind === "dir") onNavigatePath(entry.rel_path);
    else setPreviewEntry(entry);
  };

  return (
    <section className="w-full space-y-5 view-enter">
      <PageHeader
        title="Terbaru"
        description="File yang terakhir Anda unggah, pratinjau, atau unduh."
      />

      {query.isLoading ? (
        <FileListSkeleton rows={5} />
      ) : query.isError ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Gagal memuat file terbaru."
          }
          onRetry={() => void query.refetch()}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<Clock className="h-5 w-5" aria-hidden="true" />}
          title="Belum ada aktivitas terbaru"
          description="File yang Anda unggah, pratinjau, atau unduh akan muncul di sini."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <ul className="divide-y divide-[var(--border)]">
            {entries.map((entry) => (
              <li
                key={entry.rel_path}
                className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between hover:bg-[var(--surface-elevated)] transition-colors"
              >
                <button
                  type="button"
                  onClick={() => handleOpen(entry)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <EntryVisual name={entry.name} relPath={entry.rel_path} kind={entry.kind} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-[var(--fg)]">{entry.name}</p>
                    <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                      /{entry.rel_path}
                    </p>
                  </div>
                </button>
                <div className="flex flex-wrap items-center gap-2 pl-11 sm:pl-0 shrink-0">
                  <span className="text-xs tabular-nums text-[var(--fg-muted)] mr-1">
                    {entry.kind === "dir" ? "Folder" : formatBytes(entry.size)} • {formatDateTime(entry.last_opened_at)}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => handleOpen(entry)}>
                    {entry.kind === "dir" ? (
                      <Folder className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {entry.kind === "dir" ? "Buka" : "Pratinjau"}
                  </Button>
                  <a
                    href={api.getFileDownloadUrl(entry.rel_path)}
                    download={entry.kind === "dir" ? `${entry.name}.zip` : entry.name}
                    className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition-colors"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Unduh
                  </a>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <PreviewModal entry={previewEntry} onClose={() => setPreviewEntry(null)} />
    </section>
  );
}
