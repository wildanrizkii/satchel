import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Code2,
  Download,
  Eye,
  File as FileIcon,
  FileText,
  Film,
  HardDrive,
  Image as ImageIcon,
  Music,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { FileEntry, StorageCategorySummary } from "../../types";
import { DeleteToTrashDialog } from "../features/FileContextModals";
import { PreviewModal } from "../features/PreviewModal";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/PageHeader";
import { FileListSkeleton, Skeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { EntryVisual } from "../ui/ThumbIcon";

const CATEGORY_META: Record<
  string,
  { color: string; Icon: typeof FileIcon }
> = {
  images: { color: "#0ea5e9", Icon: ImageIcon },
  videos: { color: "#8b5cf6", Icon: Film },
  audio: { color: "#ec4899", Icon: Music },
  documents: { color: "#f59e0b", Icon: FileText },
  archives: { color: "#10b981", Icon: Archive },
  code: { color: "#6366f1", Icon: Code2 },
  other: { color: "#78716c", Icon: FileIcon },
};

function StorageViewSkeleton() {
  return (
    <div aria-busy="true" aria-label="Memuat ringkasan penyimpanan" className="space-y-6">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div className="flex flex-wrap justify-between gap-3">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-5 w-32" />
        </div>
        <Skeleton className="h-3.5 w-full rounded-full" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 rounded-lg" />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {Array.from({ length: 7 }).map((_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <FileListSkeleton rows={5} />
    </div>
  );
}

export function StorageView({ onNavigate }: { onNavigate: (path: string) => void }) {
  const queryClient = useQueryClient();
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [deleteEntries, setDeleteEntries] = useState<FileEntry[]>([]);

  const query = useQuery({
    queryKey: ["storage", "summary"],
    queryFn: () => api.getStorageSummary(),
  });

  const data = query.data;
  const categories = data?.categories ?? [];
  const largestFiles = data?.largest_files ?? [];

  const filteredFiles = useMemo(() => {
    if (selectedCategory === "all") return largestFiles;
    return largestFiles.filter((f) => f.category === selectedCategory);
  }, [largestFiles, selectedCategory]);

  const barTotal = useMemo(() => {
    if (!data) return 1;
    if (data.quota_bytes > 0) return data.quota_bytes;
    return Math.max(1, data.total_bytes + data.trash_bytes);
  }, [data]);

  const usedPct =
    data && data.quota_bytes > 0
      ? Math.min(100, Math.round((data.total_bytes / data.quota_bytes) * 100))
      : 0;
  const remainingBytes =
    data && data.quota_bytes > 0 ? Math.max(0, data.quota_bytes - data.total_bytes) : null;

  return (
    <section className="w-full space-y-6 view-enter">
      <PageHeader
        title="Penyimpanan"
        description="Rekap penggunaan ruang, kategori file, dan item terbesar di akun Anda."
        actions={
          <Button
            variant="secondary"
            size="sm"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw
              className={cn("h-4 w-4", query.isFetching && "animate-spin")}
              aria-hidden="true"
            />
            Pindai ulang
          </Button>
        }
      />

      {query.isLoading ? (
        <StorageViewSkeleton />
      ) : query.isError || !data ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Gagal memuat ringkasan penyimpanan."
          }
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-xs font-medium text-[var(--fg-muted)]">Ruang terpakai</p>
                <p className="mt-0.5 text-2xl font-semibold tracking-[-0.02em] tabular-nums text-[var(--fg)]">
                  {formatBytes(data.total_bytes)}
                  {data.quota_bytes > 0 && (
                    <span className="ml-2 text-sm font-normal text-[var(--fg-muted)]">
                      dari {formatBytes(data.quota_bytes)} ({usedPct}%)
                    </span>
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {data.truncated && <Badge variant="warning">Pemindaian dibatasi waktu</Badge>}
                {data.quota_bytes === 0 && <Badge variant="warning">Hanya baca</Badge>}
                {data.quota_bytes < 0 && <Badge variant="neutral">Tanpa batas</Badge>}
              </div>
            </div>

            <div
              role="img"
              aria-label="Komposisi penggunaan penyimpanan berdasarkan kategori"
              className="flex h-3.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]"
            >
              {categories.map((cat: StorageCategorySummary) => {
                if (cat.bytes <= 0) return null;
                const widthPct = (cat.bytes / barTotal) * 100;
                const meta = CATEGORY_META[cat.key] ?? CATEGORY_META.other;
                return (
                  <div
                    key={cat.key}
                    title={`${cat.label}: ${formatBytes(cat.bytes)}`}
                    style={{
                      width: `${Math.max(widthPct, 0.7)}%`,
                      backgroundColor: meta.color,
                    }}
                    className="h-full transition-[width] duration-300"
                  />
                );
              })}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
                <p className="text-xs text-[var(--fg-muted)]">Sisa kuota</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--fg)]">
                  {remainingBytes !== null
                    ? formatBytes(remainingBytes)
                    : data.quota_bytes === 0
                      ? "0 B"
                      : "Tanpa batas"}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
                <p className="text-xs text-[var(--fg-muted)]">Total file</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--fg)]">
                  {data.total_files.toLocaleString("id-ID")}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
                <p className="text-xs text-[var(--fg-muted)]">Total folder</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--fg)]">
                  {data.total_folders.toLocaleString("id-ID")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("/trash")}
                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-left hover:bg-[var(--surface-elevated)] transition-colors"
              >
                <p className="text-xs text-[var(--fg-muted)]">Di Sampah ({data.trash_count})</p>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--fg)]">
                  {formatBytes(data.trash_bytes)}
                </p>
              </button>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[var(--fg)]">Kategori file</h2>
              {selectedCategory !== "all" && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedCategory("all")}
                >
                  Tampilkan semua kategori
                </Button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3">
              {categories.map((cat) => {
                const meta = CATEGORY_META[cat.key] ?? CATEGORY_META.other;
                const Icon = meta.Icon;
                const sharePct =
                  data.total_bytes > 0 ? Math.round((cat.bytes / data.total_bytes) * 100) : 0;
                const active = selectedCategory === cat.key;
                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() =>
                      setSelectedCategory((prev) => (prev === cat.key ? "all" : cat.key))
                    }
                    className={cn(
                      "rounded-xl border p-3.5 text-left transition-colors space-y-2.5",
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/50"
                        : "border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg"
                        style={{ backgroundColor: `${meta.color}20`, color: meta.color }}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="text-xs font-medium tabular-nums text-[var(--fg-muted)]">
                        {sharePct}%
                      </span>
                    </div>
                    <div>
                      <p className="truncate text-sm font-semibold text-[var(--fg)]">
                        {cat.label}
                      </p>
                      <p className="mt-0.5 text-xs tabular-nums text-[var(--fg-muted)]">
                        {formatBytes(cat.bytes)} • {cat.count} file
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-base font-semibold text-[var(--fg)]">
              {selectedCategory === "all"
                ? "File terbesar"
                : `File terbesar (${categories.find((c) => c.key === selectedCategory)?.label ?? selectedCategory})`}
            </h2>

            {filteredFiles.length === 0 ? (
              <EmptyState
                icon={<HardDrive className="h-5 w-5" aria-hidden="true" />}
                title="Tidak ada file di kategori ini"
                description="Pilih kategori lain atau tampilkan semua file terbesar."
              />
            ) : (
              <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                <ul className="divide-y divide-[var(--border)]">
                  {filteredFiles.map((file) => {
                    const meta = CATEGORY_META[file.category] ?? CATEGORY_META.other;
                    const catLabel =
                      categories.find((c) => c.key === file.category)?.label ?? "Lainnya";
                    return (
                      <li
                        key={file.rel_path}
                        className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between hover:bg-[var(--surface-elevated)] transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => setPreviewEntry(file)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <EntryVisual
                            name={file.name}
                            relPath={file.rel_path}
                            kind="file"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-[var(--fg)]">
                              {file.name}
                            </p>
                            <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                              /{file.rel_path}
                            </p>
                          </div>
                        </button>

                        <div className="flex flex-wrap items-center gap-2 pl-11 sm:pl-0 shrink-0">
                          <span
                            className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium"
                            style={{ backgroundColor: `${meta.color}20`, color: meta.color }}
                          >
                            {catLabel}
                          </span>
                          <span className="text-xs font-semibold tabular-nums text-[var(--fg)]">
                            {formatBytes(file.size)}
                          </span>
                          <span className="hidden md:inline text-xs tabular-nums text-[var(--fg-muted)]">
                            {formatDateTime(file.mod_time)}
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setPreviewEntry(file)}
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            Pratinjau
                          </Button>
                          <a
                            href={api.getFileDownloadUrl(file.rel_path)}
                            download={file.name}
                            className="inline-flex min-h-[44px] sm:min-h-[32px] items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition-colors"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Unduh
                          </a>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                            onClick={() => setDeleteEntries([file])}
                            aria-label={`Hapus ${file.name} ke Sampah`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </>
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
