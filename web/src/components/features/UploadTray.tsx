import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { useState } from "react";
import { formatBytes } from "../../lib/format";
import type { UploadTask } from "../../lib/uploader";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";

export interface UploadTrayProps {
  tasks: UploadTask[];
  onRetry: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onClearFinished: () => void;
}

function getStatusLabel(task: UploadTask): string {
  switch (task.status) {
    case "queued":
      return "Queued";
    case "initializing":
      return "Preparing...";
    case "uploading":
      return `${formatBytes(task.uploadedBytes)} / ${formatBytes(task.totalBytes)} (${task.progress}%)`;
    case "completing":
      return "Finalizing...";
    case "done":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    case "error":
      return task.error || "Upload failed";
  }
}

export function UploadTray({ tasks, onRetry, onCancel, onClearFinished }: UploadTrayProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (tasks.length === 0) return null;

  const activeCount = tasks.filter(
    (t) =>
      t.status === "queued" ||
      t.status === "initializing" ||
      t.status === "uploading" ||
      t.status === "completing",
  ).length;
  const errorCount = tasks.filter((t) => t.status === "error").length;
  const doneCount = tasks.filter((t) => t.status === "done").length;
  const finishedCount = tasks.filter(
    (t) => t.status === "done" || t.status === "error" || t.status === "cancelled",
  ).length;

  let heading = `${doneCount} ${doneCount === 1 ? "upload" : "uploads"} completed`;
  if (activeCount > 0) {
    heading = `Uploading ${activeCount} ${activeCount === 1 ? "file" : "files"}`;
  } else if (errorCount > 0) {
    heading = `${errorCount} ${errorCount === 1 ? "upload" : "uploads"} failed`;
  }

  return (
    <section
      aria-label="Upload queue"
      className="fixed bottom-3 right-3 left-3 sm:left-auto sm:bottom-4 sm:right-4 sm:w-[360px] z-40 rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-dialog)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-[var(--surface-elevated)] border-b border-[var(--border)]">
        <div className="min-w-0 flex items-center gap-2">
          {activeCount > 0 ? (
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]"
              aria-hidden="true"
            />
          ) : errorCount > 0 ? (
            <AlertCircle
              className="h-4 w-4 shrink-0 text-[var(--danger)]"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-[var(--success)]"
              aria-hidden="true"
            />
          )}
          <span className="truncate text-sm font-medium text-[var(--fg)]">{heading}</span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {finishedCount > 0 && activeCount === 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="min-h-[36px] sm:min-h-[28px] px-2 text-xs text-[var(--fg-muted)]"
              onClick={onClearFinished}
            >
              Clear
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px]"
            aria-label={collapsed ? "Expand upload queue" : "Collapse upload queue"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed ? (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
          {activeCount === 0 && finishedCount > 0 && (
            <Button
              variant="ghost"
              size="icon"
              className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px]"
              aria-label="Close upload queue"
              onClick={onClearFinished}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      {!collapsed && (
        <ul className="max-h-64 overflow-y-auto divide-y divide-[var(--border)]">
          {tasks.map((task) => {
            const isActive =
              task.status === "queued" ||
              task.status === "initializing" ||
              task.status === "uploading" ||
              task.status === "completing";
            const canRetry = task.status === "error" || task.status === "cancelled";

            return (
              <li key={task.id} className="px-3.5 py-2.5 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p
                      className="truncate text-sm font-medium text-[var(--fg)]"
                      title={task.file.name}
                    >
                      {task.file.name}
                    </p>
                    <p
                      className={cn(
                        "mt-0.5 truncate text-xs tabular-nums",
                        task.status === "error"
                          ? "text-[var(--danger-soft-fg)]"
                          : task.status === "done"
                            ? "text-[var(--success-soft-fg)]"
                            : "text-[var(--fg-muted)]",
                      )}
                    >
                      {getStatusLabel(task)}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {canRetry && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px]"
                        aria-label={`Retry uploading ${task.file.name}`}
                        onClick={() => onRetry(task.id)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                    {isActive && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="min-h-[36px] min-w-[36px] sm:min-h-[28px] sm:min-w-[28px]"
                        aria-label={`Cancel uploading ${task.file.name}`}
                        onClick={() => onCancel(task.id)}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>

                {(isActive || task.status === "done") && (
                  <div
                    role="progressbar"
                    aria-label={`Upload progress for ${task.file.name}`}
                    aria-valuenow={task.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]"
                  >
                    <div
                      className={cn(
                        "h-full rounded-full transition-[width] duration-150",
                        task.status === "done" ? "bg-[var(--success)]" : "bg-[var(--accent)]",
                      )}
                      style={{ width: `${task.status === "initializing" ? 8 : task.progress}%` }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
