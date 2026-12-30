import {
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
} from "lucide-react";
import type { EntryKind } from "../types";

export function getEntryIcon(entry: { name: string; kind: EntryKind }) {
  if (entry.kind === "dir") return { Icon: Folder, colorClass: "text-[var(--folder-fg)]" };
  const ext = entry.name.includes(".")
    ? entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase()
    : "";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".svg", ".ico"].includes(ext)) {
    return { Icon: FileImage, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".mp4", ".webm", ".mov", ".m4v", ".ogv"].includes(ext)) {
    return { Icon: FileVideo, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus"].includes(ext)) {
    return { Icon: FileAudio, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".zip", ".tar", ".gz", ".7z", ".rar", ".bz2", ".xz"].includes(ext)) {
    return { Icon: FileArchive, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".csv", ".xls", ".xlsx", ".ods"].includes(ext)) {
    return { Icon: FileSpreadsheet, colorClass: "text-[var(--fg-muted)]" };
  }
  if (
    [
      ".js",
      ".mjs",
      ".ts",
      ".tsx",
      ".jsx",
      ".go",
      ".py",
      ".rs",
      ".json",
      ".yaml",
      ".yml",
      ".toml",
      ".html",
      ".htm",
      ".xml",
      ".css",
      ".sql",
      ".sh",
    ].includes(ext)
  ) {
    return { Icon: FileCode2, colorClass: "text-[var(--fg-muted)]" };
  }
  if ([".pdf", ".txt", ".md", ".doc", ".docx", ".odt"].includes(ext)) {
    return { Icon: FileText, colorClass: "text-[var(--fg-muted)]" };
  }
  return { Icon: FileIcon, colorClass: "text-[var(--fg-muted)]" };
}
