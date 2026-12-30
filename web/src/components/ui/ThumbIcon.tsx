import { useState } from "react";
import { api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { cn } from "../../lib/utils";
import type { EntryKind } from "../../types";

const THUMB_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif"]);

function supportsThumbnail(name: string, kind: EntryKind): boolean {
  if (kind !== "file") return false;
  const dot = name.lastIndexOf(".");
  if (dot === -1) return false;
  return THUMB_EXTS.has(name.slice(dot).toLowerCase());
}

export interface EntryVisualProps {
  name: string;
  relPath: string;
  kind: EntryKind;
  variant?: "icon" | "card";
  className?: string;
}

export function EntryVisual({
  name,
  relPath,
  kind,
  variant = "icon",
  className,
}: EntryVisualProps) {
  const [failed, setFailed] = useState(false);
  const { Icon, colorClass } = getEntryIcon({ name, kind });
  const showThumb = variant === "card" && supportsThumbnail(name, kind) && !failed;

  if (showThumb) {
    return (
      <div
        className={cn(
          "relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-[var(--surface-muted)]",
          className,
        )}
      >
        <img
          src={api.getFileThumbUrl(relPath)}
          alt=""
          loading="lazy"
          decoding="async"
          width={240}
          height={180}
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  if (variant === "card") {
    return (
      <div
        className={cn(
          "flex aspect-[4/3] w-full items-center justify-center rounded-lg",
          kind === "dir" ? "bg-[var(--folder-bg)]" : "bg-[var(--surface-muted)]",
          className,
        )}
      >
        <Icon className={cn("h-8 w-8", colorClass)} aria-hidden="true" />
      </div>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
        kind === "dir" ? "bg-[var(--folder-bg)]" : "bg-[var(--surface-muted)]",
        className,
      )}
    >
      <Icon className={cn("h-4 w-4", colorClass)} aria-hidden="true" />
    </span>
  );
}
