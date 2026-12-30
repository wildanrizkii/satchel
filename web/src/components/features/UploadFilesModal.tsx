import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { createFoldersAndEnqueue, type DroppedTree } from "../../lib/folderUpload";
import { formatBytes } from "../../lib/format";
import { uploadFileChunked, type UploadTask } from "../../lib/uploader";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { FileDropzone, type FileDropzoneUpload } from "../ui/FileDropzone";
import { Label } from "../ui/Input";
import { Select, type SelectOption } from "../ui/Select";

export interface UploadFilesModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultDestination?: string;
  tasks: UploadTask[];
  onEnqueueFiles: (files: FileList | File[], destPath: string) => void;
  onRetry: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onClearFinished: () => void;
}

export function UploadFilesModal({
  open,
  onOpenChange,
  defaultDestination = "",
  tasks,
  onEnqueueFiles,
  onRetry,
  onCancel,
  onClearFinished,
}: UploadFilesModalProps) {
  const queryClient = useQueryClient();
  const [destination, setDestination] = useState(defaultDestination);
  const destinationRef = useRef(destination);
  destinationRef.current = destination;

  useEffect(() => {
    if (open) {
      setDestination(defaultDestination);
    }
  }, [defaultDestination, open]);

  const foldersQuery = useQuery({
    queryKey: ["files", "list", "", "name", "asc"],
    queryFn: ({ signal }) => api.listFiles("", "name", "asc", signal),
    enabled: open,
    staleTime: 30_000,
  });

  const destinationOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "__root__", label: "All Files (Root)" }];
    const seen = new Set<string>([""]);
    for (const entry of foldersQuery.data?.entries ?? []) {
      if (entry.kind === "dir" && !seen.has(entry.rel_path)) {
        seen.add(entry.rel_path);
        opts.push({ value: entry.rel_path, label: `All Files / ${entry.rel_path}` });
      }
    }
    if (destination && !seen.has(destination)) {
      opts.push({ value: destination, label: `All Files / ${destination}` });
    }
    return opts;
  }, [destination, foldersQuery.data?.entries]);

  const handleUpload = useCallback<FileDropzoneUpload>(
    async (item, { onProgress, signal }) => {
      if (!item.file) return;
      const destRelPath = destinationRef.current;
      await uploadFileChunked({
        file: item.file,
        target: { kind: "drive", destRelPath },
        signal,
        onProgress: ({ loaded, total }) => {
          onProgress(total === 0 ? 100 : (loaded / total) * 100);
        },
      });
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
    },
    [queryClient],
  );

  const handleDropEntries = useCallback(
    async (treePromise: Promise<DroppedTree>) => {
      try {
        const tree = await treePromise;
        if (tree.files.length === 0 && tree.dirs.length === 0) return;
        const destRelPath = destinationRef.current;
        await createFoldersAndEnqueue(
          tree.files,
          destRelPath,
          (parent, name) => api.mkdir(parent, name),
          (batch, dest) => onEnqueueFiles(batch, dest),
          tree.dirs,
        );
        void queryClient.invalidateQueries({ queryKey: ["files"] });
        if (tree.files.length === 0 && tree.dirs.length > 0) {
          toast.success(
            tree.dirs.length === 1
              ? `Folder "${tree.dirs[0]}" created.`
              : `${tree.dirs.length} folders created.`,
          );
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to upload folder.");
      }
    },
    [onEnqueueFiles, queryClient],
  );

  const destinationLabel = destination ? `All Files / ${destination}` : "All Files (Root)";
  const totalTaskBytes = tasks.reduce((acc, t) => acc + t.file.size, 0);
  const hasFinished = tasks.some(
    (t) => t.status === "done" || t.status === "cancelled" || t.status === "error",
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        title="Upload Files"
        description="Add files to your Satchel workspace with resumable chunked uploads."
      >
        <div className="space-y-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="upload-destination-select">Destination Folder</Label>
            <Select
              id="upload-destination-select"
              value={destination || "__root__"}
              onValueChange={(val) => setDestination(val === "__root__" ? "" : val)}
              options={destinationOptions}
            />
          </div>

          <FileDropzone
            multiple
            maxFiles={20}
            compactAt={2}
            label="Add files"
            description="Drop files or folders here, paste from clipboard, or choose from your device"
            dropLabel="Drop to upload"
            note={`Uploading to ${destinationLabel} · Up to 20 files`}
            onUpload={handleUpload}
            onDropEntries={handleDropEntries}
          />

          {tasks.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--fg)]">Background Queue</span>
                <div className="flex items-center gap-3">
                  <span className="text-xs tabular-nums text-[var(--fg-muted)]">
                    {tasks.length} {tasks.length === 1 ? "file" : "files"} ·{" "}
                    {formatBytes(totalTaskBytes)}
                  </span>
                  {hasFinished && (
                    <button
                      type="button"
                      onClick={onClearFinished}
                      className="text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      Clear finished
                    </button>
                  )}
                </div>
              </div>

              <ul className="max-h-48 space-y-2 overflow-y-auto pr-0.5">
                {tasks.map((task) => {
                  const { Icon } = getEntryIcon({ name: task.file.name, kind: "file" });
                  const pct =
                    task.file.size > 0
                      ? Math.min(100, Math.round((task.uploadedBytes / task.file.size) * 100))
                      : task.status === "done"
                        ? 100
                        : 0;
                  const isActive =
                    task.status === "queued" ||
                    task.status === "initializing" ||
                    task.status === "uploading" ||
                    task.status === "completing";

                  return (
                    <li
                      key={task.id}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                            <Icon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium text-[var(--fg)]">
                              {task.file.name}
                            </p>
                            <p className="text-[11px] tabular-nums text-[var(--fg-muted)]">
                              {task.status === "done" && `${formatBytes(task.file.size)} · Completed`}
                              {task.status === "queued" && `${formatBytes(task.file.size)} · Queued`}
                              {(task.status === "uploading" ||
                                task.status === "initializing" ||
                                task.status === "completing") &&
                                `${formatBytes(task.uploadedBytes)} of ${formatBytes(task.file.size)} · ${pct}%`}
                              {task.status === "cancelled" && "Cancelled"}
                              {task.status === "error" && (
                                <span className="text-[var(--danger-soft-fg)]">
                                  {task.error || "Upload failed"}
                                </span>
                              )}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {task.status === "done" && (
                            <CheckCircle2
                              className="h-4 w-4 text-[var(--success)]"
                              aria-label="Completed"
                            />
                          )}
                          {task.status === "error" && (
                            <>
                              <AlertCircle
                                className="h-4 w-4 text-[var(--danger)]"
                                aria-hidden="true"
                              />
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 min-h-[28px] min-w-[28px]"
                                aria-label={`Retry ${task.file.name}`}
                                onClick={() => onRetry(task.id)}
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                              </Button>
                            </>
                          )}
                          {isActive && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 min-h-[28px] min-w-[28px]"
                              aria-label={`Cancel ${task.file.name}`}
                              onClick={() => onCancel(task.id)}
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      </div>

                      {isActive && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-150"
                            style={{ width: `${Math.max(pct, 4)}%` }}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="flex justify-end pt-2 border-t border-[var(--border)]">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
