import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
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
  Maximize2,
  Send,
  Share2,
  Star,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { copyTextToClipboard, formatBytes, formatDateTime, formatRelativeTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { FileEntry, User } from "../../types";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { Skeleton } from "../ui/Skeleton";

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
  currentUser?: User | null;
  items?: FileEntry[];
  onSelectEntry?: (entry: FileEntry) => void;
}

export function PreviewModal({
  entry,
  onClose,
  onShare,
  getPreviewUrl = api.getFilePreviewUrl,
  getDownloadUrl = api.getFileDownloadUrl,
  currentUser,
  items,
  onSelectEntry,
}: PreviewModalProps) {
  const queryClient = useQueryClient();
  const [showRawText, setShowRawText] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [commentBody, setCommentBody] = useState("");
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

  const isDriveContext = Boolean(entry && entry.kind === "file" && getPreviewUrl === api.getFilePreviewUrl);

  const starredQuery = useQuery({
    queryKey: ["files", "starred"],
    queryFn: ({ signal }) => api.listStarred(signal),
    enabled: Boolean(entry && isDriveContext),
    staleTime: 30_000,
  });

  const isStarred = Boolean(
    entryRelPath && (starredQuery.data?.entries ?? []).some((e) => e.rel_path === entryRelPath),
  );

  const starMutation = useMutation({
    mutationFn: ({ path, starred }: { path: string; starred: boolean }) =>
      api.setStarred(path, starred),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["files", "starred"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      toast.success(res.starred ? "Added to Favorites." : "Removed from Favorites.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update favorite.");
    },
  });

  const commentsQuery = useQuery({
    queryKey: ["files", "comments", entryRelPath],
    queryFn: ({ signal }) => api.listFileComments(entryRelPath!, signal),
    enabled: Boolean(entryRelPath && isDriveContext),
  });

  const postCommentMutation = useMutation({
    mutationFn: (body: string) => api.createFileComment(entryRelPath!, body),
    onSuccess: () => {
      setCommentBody("");
      void queryClient.invalidateQueries({ queryKey: ["files", "comments", entryRelPath] });
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to post comment.");
    },
  });

  const deleteCommentMutation = useMutation({
    mutationFn: (id: string) => api.deleteFileComment(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["files", "comments", entryRelPath] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete comment.");
    },
  });

  useEffect(() => {
    setShowRawText(false);
    setMediaError(false);
    setZoom(100);
    setCommentBody("");
    setTextState({ loading: false, content: "", truncated: false, error: null });
    setHashState({ loading: false, value: null, error: null });
  }, [entryRelPath]);

  useEffect(() => {
    if (!entryRelPath || !isDriveContext) return;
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
          error: err instanceof Error ? err.message : "Failed to compute hash.",
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [entryRelPath, isDriveContext]);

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
          headers:
            entrySize > MAX_TEXT_PREVIEW_BYTES
              ? { Range: `bytes=0-${MAX_TEXT_PREVIEW_BYTES - 1}` }
              : undefined,
        });
        if (!res.ok) {
          throw new Error(`Failed to load preview (${res.status})`);
        }
        const text = await res.text();
        if (!active) return;
        const truncated = res.status === 206 || text.length > MAX_TEXT_PREVIEW_BYTES;
        setTextState({
          loading: false,
          content:
            text.length > MAX_TEXT_PREVIEW_BYTES ? text.slice(0, MAX_TEXT_PREVIEW_BYTES) : text,
          truncated,
          error: null,
        });
      } catch (err) {
        if (!active || (err instanceof DOMException && err.name === "AbortError")) return;
        setTextState({
          loading: false,
          content: "",
          truncated: false,
          error: err instanceof Error ? err.message : "Failed to load file content.",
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
  const extBadge = getExt(entry.name).replace(".", "").toUpperCase();
  const folderLocation = entry.rel_path.includes("/")
    ? entry.rel_path.slice(0, entry.rel_path.lastIndexOf("/"))
    : "All Files";

  const fileItems = (items ?? []).filter((item) => item.kind === "file");
  const currentIdx = fileItems.findIndex((item) => item.rel_path === entry.rel_path);
  const canNavigate = Boolean(onSelectEntry && fileItems.length > 1 && currentIdx >= 0);

  const handleCommentSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = commentBody.trim();
    if (!trimmed || postCommentMutation.isPending) return;
    postCommentMutation.mutate(trimmed);
  };

  const renderPreviewBody = () => {
    if (category === "active" && !showRawText) {
      return (
        <div className="flex min-h-[300px] flex-col items-center justify-center gap-4 px-5 py-8 text-center">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--warning-soft)] text-[var(--warning-soft-fg)]">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="max-w-sm space-y-1.5">
            <p className="text-sm font-semibold text-[var(--fg)]">Active content is not executed</p>
            <p className="text-sm text-[var(--fg-muted)]">
              For security, HTML, SVG, XML, and script files are not rendered directly in the browser.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="secondary" onClick={() => setShowRawText(true)}>
              View as raw text
            </Button>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download
            </a>
          </div>
        </div>
      );
    }

    if (shouldFetchText) {
      if (textState.loading) {
        return (
          <div className="flex min-h-[300px] items-center justify-center gap-2 text-sm text-[var(--fg-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading file content...
          </div>
        );
      }
      if (textState.error) {
        return (
          <div className="flex min-h-[300px] flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm text-[var(--danger-soft-fg)]">{textState.error}</p>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-sm font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)]"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download
            </a>
          </div>
        );
      }
      return (
        <div className="flex flex-col h-full">
          {category === "active" && (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--warning-soft)] px-3 py-2 text-xs text-[var(--warning-soft-fg)]">
              <span>Showing source as plain text.</span>
              <button
                type="button"
                onClick={() => setShowRawText(false)}
                className="font-medium underline hover:no-underline"
              >
                Hide
              </button>
            </div>
          )}
          <pre className="max-h-[56dvh] overflow-auto p-4 font-mono text-xs leading-relaxed text-[var(--fg)] whitespace-pre-wrap break-words bg-[var(--bg)]">
            {textState.content || "(Empty file)"}
          </pre>
          {textState.truncated && (
            <div className="border-t border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--fg-muted)]">
              Preview truncated at 512 KB. Download the file to view the full contents.
            </div>
          )}
        </div>
      );
    }

    if (category === "image") {
      if (mediaError) {
        return (
          <div className="flex min-h-[300px] flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm text-[var(--fg-muted)]">Unable to display image preview.</p>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download
            </a>
          </div>
        );
      }
      return (
        <div className="flex min-h-[320px] max-h-[56dvh] items-center justify-center overflow-auto bg-[var(--bg)] p-4">
          <img
            src={previewUrl}
            alt={entry.name}
            onError={() => setMediaError(true)}
            style={{ transform: `scale(${zoom / 100})` }}
            className="max-h-[50dvh] max-w-full rounded-lg object-contain transition-transform duration-150"
          />
        </div>
      );
    }

    if (category === "video") {
      return (
        <div className="flex min-h-[300px] items-center justify-center bg-black p-2">
          <video
            src={previewUrl}
            controls
            preload="metadata"
            className="max-h-[56dvh] w-full rounded"
          />
        </div>
      );
    }

    if (category === "audio") {
      return (
        <div className="flex min-h-[260px] flex-col items-center justify-center gap-4 bg-[var(--bg)] px-6 py-8">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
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
              If inline preview is unavailable on mobile, open or download the PDF.
            </span>
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[36px] sm:min-h-[30px] items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-muted)]"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open / Download PDF
            </a>
          </div>
          <iframe
            src={previewUrl}
            title={`PDF preview of ${entry.name}`}
            className="h-[56dvh] w-full border-0 bg-white"
          />
        </div>
      );
    }

    return (
      <div className="flex min-h-[300px] flex-col items-center justify-center gap-4 px-5 py-8 text-center">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
          <CategoryIcon className="h-6 w-6" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-[var(--fg)]">
            Preview is not available for this format
          </p>
          <p className="text-sm text-[var(--fg-muted)]">
            Download the file to open it on your device.
          </p>
        </div>
        <a
          href={downloadUrl}
          download={entry.name}
          className="inline-flex min-h-[44px] sm:min-h-[36px] items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3.5 text-sm font-medium text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Download File
        </a>
      </div>
    );
  };

  const comments = commentsQuery.data?.comments ?? [];

  return (
    <Dialog open={Boolean(entry)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="lg"
        title={entry.name}
        description={`${folderLocation} · ${formatBytes(entry.size)}`}
        className="max-w-5xl p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-[var(--border)]">
          <div className="flex items-center gap-2">
            {extBadge && <Badge variant="neutral" className="font-mono text-[11px]">{extBadge}</Badge>}
            <span className="text-xs tabular-nums text-[var(--fg-muted)]">
              Modified {formatDateTime(entry.mod_time)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isDriveContext && (
              <Button
                variant="secondary"
                size="sm"
                aria-label={isStarred ? "Remove from Favorites" : "Add to Favorites"}
                aria-pressed={isStarred}
                disabled={starMutation.isPending}
                onClick={() =>
                  starMutation.mutate({ path: entry.rel_path, starred: !isStarred })
                }
              >
                <Star
                  className={cn(
                    "h-3.5 w-3.5",
                    isStarred ? "fill-[var(--warning)] text-[var(--warning)]" : "",
                  )}
                  aria-hidden="true"
                />
                {isStarred ? "Favorited" : "Favorite"}
              </Button>
            )}
            <a
              href={downloadUrl}
              download={entry.name}
              className="inline-flex min-h-[44px] sm:min-h-[32px] items-center justify-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-medium text-[var(--fg)] hover:bg-[var(--surface-elevated)] transition-colors"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download
            </a>
            {onShare && (
              <Button variant="primary" size="sm" onClick={() => onShare(entry)}>
                <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                Share
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-col lg:flex-row gap-5 min-w-0">
          <div className="min-w-0 flex-1 flex flex-col gap-3">
            <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
              {renderPreviewBody()}
            </div>

            {(canNavigate || category === "image") && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                {canNavigate ? (
                  <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 min-h-[28px] min-w-[28px]"
                      aria-label="Previous file"
                      disabled={currentIdx <= 0}
                      onClick={() => onSelectEntry?.(fileItems[currentIdx - 1])}
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <span className="px-2 text-xs font-medium tabular-nums text-[var(--fg-muted)]">
                      {currentIdx + 1} of {fileItems.length}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 min-h-[28px] min-w-[28px]"
                      aria-label="Next file"
                      disabled={currentIdx >= fileItems.length - 1}
                      onClick={() => onSelectEntry?.(fileItems[currentIdx + 1])}
                    >
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                ) : (
                  <div />
                )}

                {category === "image" && !mediaError && (
                  <div className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 min-h-[28px] min-w-[28px]"
                      aria-label="Zoom out"
                      disabled={zoom <= 50}
                      onClick={() => setZoom((z) => Math.max(50, z - 25))}
                    >
                      <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <span className="w-11 text-center text-xs font-medium tabular-nums text-[var(--fg)]">
                      {zoom}%
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 min-h-[28px] min-w-[28px]"
                      aria-label="Zoom in"
                      disabled={zoom >= 200}
                      onClick={() => setZoom((z) => Math.min(200, z + 25))}
                    >
                      <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 min-h-[28px] min-w-[28px]"
                      aria-label="Reset zoom"
                      onClick={() => setZoom(100)}
                    >
                      <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>

          <aside className="flex shrink-0 flex-col gap-4 lg:w-80">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-[var(--fg)]">File Details</h2>
                <span className="text-[11px] tabular-nums text-[var(--fg-muted)]">
                  {formatRelativeTime(entry.mod_time)}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <dt className="text-[var(--fg-muted)]">File Size</dt>
                  <dd className="mt-0.5 font-medium tabular-nums text-[var(--fg)]">
                    {formatBytes(entry.size)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--fg-muted)]">Location</dt>
                  <dd className="mt-0.5 truncate font-medium text-[var(--fg)]" title={folderLocation}>
                    {folderLocation}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--fg-muted)]">Last Modified</dt>
                  <dd className="mt-0.5 tabular-nums text-[var(--fg)]">
                    {formatDateTime(entry.mod_time)}
                  </dd>
                </div>
                <div>
                  <dt className="text-[var(--fg-muted)]">Type</dt>
                  <dd className="mt-0.5 truncate font-mono text-[11px] text-[var(--fg)]">
                    {entry.mime_type || extBadge || "File"}
                  </dd>
                </div>
                {isDriveContext && (
                  <div className="col-span-2 pt-1 border-t border-[var(--border)]">
                    <div className="flex h-5 items-center justify-between gap-2">
                      <dt className="text-[var(--fg-muted)]">SHA-256</dt>
                      {hashState.value && (
                        <button
                          type="button"
                          onClick={() => {
                            void copyTextToClipboard(hashState.value!).then((ok) => {
                              if (ok) toast.success("SHA-256 hash copied.");
                              else toast.error("Failed to copy hash.");
                            });
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Copy
                        </button>
                      )}
                    </div>
                    <dd className="mt-1 min-h-[2.125rem] break-all font-mono text-[11px] leading-[1.0625rem] text-[var(--fg-muted)]">
                      {hashState.loading ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          Computing...
                        </span>
                      ) : hashState.error ? (
                        hashState.error
                      ) : (
                        hashState.value || "-"
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            {isDriveContext && (
              <div className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
                <div className="flex h-4 items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[var(--fg)]">Comments</h2>
                  <span className="text-[11px] tabular-nums text-[var(--fg-muted)]">
                    {commentsQuery.isLoading ? (
                      <Skeleton className="h-3 w-16" />
                    ) : (
                      `${comments.length} ${comments.length === 1 ? "comment" : "comments"}`
                    )}
                  </span>
                </div>

                <div className="h-52 space-y-2.5 overflow-y-auto pr-0.5">
                  {commentsQuery.isLoading ? (
                    <div aria-busy="true" aria-label="Loading comments" className="space-y-2.5">
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Skeleton className="h-6 w-6 rounded-full" />
                            <Skeleton className="h-3 w-20" />
                          </div>
                          <Skeleton className="h-2.5 w-10" />
                        </div>
                        <Skeleton className="h-3 w-4/5" />
                      </div>
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Skeleton className="h-6 w-6 rounded-full" />
                            <Skeleton className="h-3 w-24" />
                          </div>
                          <Skeleton className="h-2.5 w-12" />
                        </div>
                        <Skeleton className="h-3 w-3/5" />
                      </div>
                    </div>
                  ) : comments.length === 0 ? (
                    <div className="flex h-full items-center justify-center px-3 text-center">
                      <p className="text-xs text-[var(--fg-muted)]">
                        No comments yet. Add a note below.
                      </p>
                    </div>
                  ) : (
                    comments.map((comment) => (
                      <div
                        key={comment.id}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <Avatar
                              displayName={comment.author_name}
                              username={comment.author_username}
                              size="sm"
                            />
                            <span className="truncate text-xs font-semibold text-[var(--fg)]">
                              {comment.author_name}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-[11px] tabular-nums text-[var(--fg-muted)]">
                              {formatRelativeTime(comment.created_at)}
                            </span>
                            {(!currentUser || comment.author_user_id === currentUser.id) && (
                              <button
                                type="button"
                                aria-label="Delete comment"
                                disabled={deleteCommentMutation.isPending}
                                onClick={() => deleteCommentMutation.mutate(comment.id)}
                                className="rounded p-1 text-[var(--fg-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger-soft-fg)] transition-colors"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-xs leading-relaxed text-[var(--fg)] whitespace-pre-wrap break-words">
                          {comment.body}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleCommentSubmit} className="space-y-2 pt-2 border-t border-[var(--border)]">
                  <Input
                    aria-label="Write a comment"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    placeholder="Write a comment..."
                    disabled={postCommentMutation.isPending}
                    maxLength={2000}
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--fg-muted)]">Press Enter to post</span>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={!commentBody.trim() || postCommentMutation.isPending}
                    >
                      {postCommentMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Post Comment
                    </Button>
                  </div>
                </form>
              </div>
            )}
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  );
}
