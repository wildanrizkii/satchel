import {
  AlertTriangle,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  FileVideo,
  Loader2,
  Share2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { copyTextToClipboard, formatBytes, formatDateTime } from "../../lib/format";
import type { FileEntry } from "../../types";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";

export type PreviewCategory = "image" | "video" | "audio" | "pdf" | "text" | "active" | "binary";

const ACTIVE_EXTS = new Set([".html", ".htm", ".xhtml", ".svg", ".xml", ".js", ".mjs"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico"]);
const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v", ".ogv"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus"]);
const TEXT_EXTS = new Set([
  ".txt",
  ".md",
  ".log",
  ".json",
  ".csv",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".conf",
  ".env",
  ".go",
  ".ts",
  ".tsx",
  ".py",
  ".rs",
  ".sql",
  ".sh",
  ".css",
]);

const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;

function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx === -1) return "";
  return name.slice(idx).toLowerCase();
}

export function classifyPreviewCategory(name: string): PreviewCategory {
  const ext = getExt(name);
  if (ACTIVE_EXTS.has(ext)) return "active";
  if (ext === ".pdf") return "pdf";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (TEXT_EXTS.has(ext)) return "text";
  return "binary";
}

function getCategoryIcon(category: PreviewCategory) {
  switch (category) {
    case "image":
      return FileImage;
    case "video":
      return FileVideo;
    case "audio":
      return FileAudio;
    case "text":
    case "active":
      return FileCode2;
    case "pdf":
      return FileText;
    default:
      return FileIcon;
  }
}

export interface PreviewModalProps {
  entry: FileEntry | null;
  onClose: () => void;
  onShare?: (entry: FileEntry) => void;
  getPreviewUrl?: (path: string, asText?: boolean) => string;
  getDownloadUrl?: (path: string) => string;
}

export function PreviewModal({
  entry,
  onClose,
  onShare,
  getPreviewUrl = api.getFilePreviewUrl,
  getDownloadUrl = api.getFileDownloadUrl,
}: PreviewModalProps) {
  const [showRawText, setShowRawText] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const [hashState, setHashState] = useState<{
    loading: boolean;
    value: string | null;
    error: string | null;
  }>({ loading: false, value: null, error: null });
  const [textState, setTextState] = useState<{
    loading: boolean;
    content: string;
    truncated: boolean;
    error: string | null;
  }>({ loading: false, content: "", truncated: false, error: null });

  const category = entry ? classifyPreviewCategory(entry.name) : "binary";
  const entryRelPath = entry?.rel_path ?? null;
  const entrySize = entry?.size ?? 0;
  const shouldFetchText = Boolean(entry && (category === "text" || (category === "active" && showRawText)));

  const getPreviewUrlRef = useRef(getPreviewUrl);
  getPreviewUrlRef.current = getPreviewUrl;

  const shouldFetchHash = Boolean(entry && entry.kind === "file" && getPreviewUrl === api.getFilePreviewUrl);

  useEffect(() => {
    setShowRawText(false);
    setMediaError(false);
    setTextState({ loading: false, content: "", truncated: false, error: null });
    setHashState({ loading: false, value: null, error: null });
  }, [entryRelPath]);

  useEffect(() => {
    if (!entryRelPath || !shouldFetchHash) return;
    const controller = new AbortController();
    let active = true;
    setHashState({ loading: true, value: null, error: null });
    api
      .getFileHash(entryRelPath, controller.signal)
      .then((res) => {
        if (!active) return;
        setHashState({ loading: false, value: res.sha256, error: null });
      })
      .catch((err) => {
        if (!active || (err instanceof DOMException && err.name === "AbortError")) return;
        setHashState({
          loading: false,
          value: null,
          error: err instanceof Error ? err.message : "Gagal menghitung hash.",
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [entryRelPath, shouldFetchHash]);

  useEffect(() => {
    if (entryRelPath === null || !shouldFetchText) return;
    const controller = new AbortController();
    let active = true;

    setTextState({ loading: true, content: "", truncated: false, error: null });

    const load = async () => {
      try {
        const res = await fetch(getPreviewUrlRef.current(entryRelPath, true), {
          credentials: "same-origin",
          signal: controller.signal,
          headers: entrySize > MAX_TEXT_PREVIEW_BYTES ? { Range: `bytes=0-${MAX_TEXT_PREVIEW_BYTES - 1}` } : undefined,
        });
        if (!res.ok) {
          throw new Error(`Gagal memuat pratinjau (${res.status})`);
        }
        const text = await res.text();
        if (!active) return;
        const truncated = res.status === 206 || text.length > MAX_TEXT_PREVIEW_BYTES;
        setTextState({
          loading: false,
          content: text.length > MAX_TEXT_PREVIEW_BYTES ? text.slice(0, MAX_TEXT_PREVIEW_BYTES) : text,
          truncated,
          error: null,
        });
      } catch (err) {
        if (!active || (err instanceof DOMException && err.name === "AbortError")) return;
        setTextState({
          loading: false,
          content: "",
          truncated: false,
          error: err instanceof Error ? err.message : "Gagal memuat teks.",
        });
      }
    };

    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [entryRelPath, entrySize, shouldFetchText]);

  if (!entry) return null;

  const previewUrl = getPreviewUrl(entry.rel_path, false);
  const downloadUrl = getDownloadUrl(entry.rel_path);
  const CategoryIcon = getCategoryIcon(category);

  const renderPreviewBody = () => {
    if (category === "active" && !showRawText) {
      return (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-4 px-5 py-8 text-center">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--warning-soft)] text-[var(--warning-soft-fg)]">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="max-w-sm space-y-1.5">
            <p className="text-sm font-semibold text-[var(--fg)]">
              Konten aktif tidak dijalankan
            </p>
            <p className="text-sm text-[var(--fg-muted)]">
              Demi keamanan, file seperti HTML, SVG, XML, atau skrip tidak dirender langsung di browser.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="secondary" onClick={() => setShowRawText(true)}>
              Lihat sebagai teks mentah
            </Button>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Unduh File
            </a>
          </div>
        </div>
      );
    }

    if (shouldFetchText) {
      if (textState.loading) {
        return (
          <div className="flex min-h-[260px] items-center justify-center gap-2 text-sm text-[var(--fg-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Memuat isi file...
          </div>
        );
      }
      if (textState.error) {
        return (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm text-[var(--danger-soft-fg)]">{textState.error}</p>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-sm font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Unduh File
            </a>
          </div>
        );
      }
      return (
        <div className="flex flex-col h-full">
          {category === "active" && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning-soft-fg)]">
              <span>Menampilkan kode mentah sebagai teks biasa.</span>
              <button
                type="button"
                onClick={() => setShowRawText(false)}
                className="font-medium underline hover:no-underline"
              >
                Tutup
              </button>
            </div>
          )}
          <pre className="max-h-[60dvh] overflow-auto p-4 font-mono text-xs leading-relaxed text-[var(--fg)] whitespace-pre-wrap break-words bg-[var(--bg)]">
            {textState.content || "(File kosong)"}
          </pre>
          {textState.truncated && (
            <div className="border-t border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--fg-muted)]">
              Pratinjau dipotong pada 512 KB pertama. Unduh file untuk melihat seluruh isinya.
            </div>
          )}
        </div>
      );
    }

    if (category === "image") {
      if (mediaError) {
        return (
          <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm text-[var(--fg-muted)]">Gambar tidak dapat ditampilkan.</p>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Unduh File
            </a>
          </div>
        );
      }
      return (
        <div className="flex min-h-[260px] items-center justify-center bg-[var(--bg)] p-3">
          <img
            src={previewUrl}
            alt={entry.name}
            onError={() => setMediaError(true)}
            className="max-h-[62dvh] max-w-full rounded-md object-contain"
          />
        </div>
      );
    }

    if (category === "video") {
      return (
        <div className="flex min-h-[260px] items-center justify-center bg-black p-2">
          <video
            src={previewUrl}
            controls
            preload="metadata"
            className="max-h-[62dvh] w-full rounded"
          />
        </div>
      );
    }

    if (category === "audio") {
      return (
        <div className="flex min-h-[220px] flex-col items-center justify-center gap-4 bg-[var(--bg)] px-6 py-8">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--accent)]">
            <FileAudio className="h-6 w-6" aria-hidden="true" />
          </div>
          <audio src={previewUrl} controls preload="metadata" className="w-full max-w-md" />
        </div>
      );
    }

    if (category === "pdf") {
      return (
        <div className="flex flex-col bg-[var(--bg)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2">
            <span className="text-xs text-[var(--fg-muted)]">
              Jika pratinjau tidak tampil di browser ponsel, buka atau unduh file PDF.
            </span>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[36px] sm:min-h-[30px] items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-muted)]"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Buka / Unduh PDF
            </a>
          </div>
          <iframe
            src={previewUrl}
            title={`Pratinjau PDF ${entry.name}`}
            className="h-[60dvh] w-full border-0 bg-white"
          />
        </div>
      );
    }

    return (
      <div className="flex min-h-[260px] flex-col items-center justify-center gap-4 px-5 py-8 text-center">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
          <CategoryIcon className="h-6 w-6" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-[var(--fg)]">
            Pratinjau tidak tersedia untuk format ini
          </p>
          <p className="text-sm text-[var(--fg-muted)]">
            Unduh file untuk membukanya di perangkat Anda.
          </p>
        </div>
        <a
          href={downloadUrl}
          download={entry.name}
          className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Unduh File
        </a>
      </div>
    );
  };

  return (
    <Dialog open={Boolean(entry)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="lg"
        title={entry.name}
        className="max-w-4xl p-4 sm:p-5"
      >
        <div className="flex flex-col lg:flex-row gap-4 min-w-0">
          <div className="min-w-0 flex-1 overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
            {renderPreviewBody()}
          </div>

          <aside className="flex shrink-0 flex-col gap-4 lg:w-64">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--fg-muted)]">
                <CategoryIcon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Detail file</span>
              </div>
              <dl className="space-y-2.5 text-sm">
                <div>
                  <dt className="text-xs text-[var(--fg-muted)]">Ukuran</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-[var(--fg)]">
                    {formatBytes(entry.size)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--fg-muted)]">Diubah</dt>
                  <dd className="mt-0.5 tabular-nums text-[var(--fg)]">
                    {formatDateTime(entry.mod_time)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--fg-muted)]">Lokasi</dt>
                  <dd className="mt-0.5 break-all font-mono text-xs text-[var(--fg)]">
                    {entry.rel_path ? `/${entry.rel_path}` : `/${entry.name}`}
                  </dd>
                </div>
                {entry.mime_type && (
                  <div>
                    <dt className="text-xs text-[var(--fg-muted)]">Tipe</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs text-[var(--fg-muted)]">
                      {entry.mime_type}
                    </dd>
                  </div>
                )}
                {shouldFetchHash && (
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-xs text-[var(--fg-muted)]">SHA-256</dt>
                      {hashState.value && (
                        <button
                          type="button"
                          onClick={() => {
                            void copyTextToClipboard(hashState.value!).then((ok) => {
                              if (ok) toast.success("Hash SHA-256 disalin.");
                              else toast.error("Gagal menyalin hash.");
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Salin
                        </button>
                      )}
                    </div>
                    <dd className="mt-0.5 break-all font-mono text-[11px] leading-snug text-[var(--fg)]">
                      {hashState.loading ? (
                        <span className="inline-flex items-center gap-1.5 text-[var(--fg-muted)]">
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          Menghitung...
                        </span>
                      ) : hashState.error ? (
                        <span className="text-[var(--fg-muted)]">{hashState.error}</span>
                      ) : (
                        hashState.value || "-"
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            <div className="flex flex-col gap-2">
              <a
                href={downloadUrl}
                download={entry.name}
                className="inline-flex min-h-[44px] sm:min-h-[36px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                Unduh
              </a>
              {onShare && (
                <Button
                  variant="secondary"
                  className="w-full"
                  onClick={() => onShare(entry)}
                >
                  <Share2 className="h-4 w-4" aria-hidden="true" />
                  Bagikan
                </Button>
              )}
            </div>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  );
}
