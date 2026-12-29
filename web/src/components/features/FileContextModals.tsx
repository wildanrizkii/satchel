import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Folder, FolderPlus, Loader2, MapPin } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import type { FileEntry } from "../../types";
import { Breadcrumb } from "../ui/Breadcrumb";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { Skeleton } from "../ui/Skeleton";

function validateEntryName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return "Name cannot be empty.";
  if (name === "." || name === "..") return "Invalid name.";
  if (name.includes("/") || name.includes("\\")) {
    return "Name cannot contain slashes (/ or \\).";
  }
  return null;
}

function splitBreadcrumb(relPath: string): Array<{ label: string; path: string }> {
  const clean = relPath.replace(/^\/+|\/+$/g, "");
  if (!clean) return [{ label: "All Files", path: "" }];
  const parts = clean.split("/").filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [{ label: "All Files", path: "" }];
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function isDescendantOrSelf(candidateDir: string, sourcePaths: string[]): boolean {
  const normCandidate = candidateDir.replace(/^\/+|\/+$/g, "");
  return sourcePaths.some((raw) => {
    const src = raw.replace(/^\/+|\/+$/g, "");
    if (!src) return false;
    return normCandidate === src || normCandidate.startsWith(`${src}/`);
  });
}

export function NewFolderDialog({
  open,
  onOpenChange,
  parentPath,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parentPath: string;
  onCreated?: (createdPath: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: (folderName: string) => api.mkdir(parentPath, folderName),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      toast.success("Folder created.");
      onOpenChange(false);
      onCreated?.(res.path);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Failed to create folder.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const msg = validateEntryName(name);
    if (msg) {
      setError(msg);
      return;
    }
    setError(null);
    mutation.mutate(name.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        title="Create Folder"
        description={
          parentPath ? `Will be created inside "${parentPath}".` : "Will be created in All Files."
        }
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-folder-name">Folder name</Label>
            <Input
              ref={inputRef}
              id="new-folder-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              placeholder="e.g. Design System"
              hasError={Boolean(error)}
              disabled={mutation.isPending}
              autoComplete="off"
            />
            {error && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={mutation.isPending}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Create Folder
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RenameDialog({
  entry,
  onClose,
  onRenamed,
}: {
  entry: FileEntry | null;
  onClose: () => void;
  onRenamed?: (newPath: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!entry) return;
    setName(entry.name);
    setError(null);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (entry.kind === "file") {
        const dot = entry.name.lastIndexOf(".");
        if (dot > 0) {
          el.setSelectionRange(0, dot);
          return;
        }
      }
      el.select();
    });
  }, [entry]);

  const mutation = useMutation({
    mutationFn: ({ path, newName }: { path: string; newName: string }) =>
      api.rename(path, newName),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      toast.success("Renamed successfully.");
      onClose();
      onRenamed?.(res.path);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Failed to rename.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!entry) return;
    const msg = validateEntryName(name);
    if (msg) {
      setError(msg);
      return;
    }
    const trimmed = name.trim();
    if (trimmed === entry.name) {
      onClose();
      return;
    }
    setError(null);
    mutation.mutate({ path: entry.rel_path, newName: trimmed });
  };

  return (
    <Dialog open={Boolean(entry)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="sm"
        title={entry?.kind === "dir" ? "Rename Folder" : "Rename File"}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rename-entry-input">New name</Label>
            <Input
              ref={inputRef}
              id="rename-entry-input"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              hasError={Boolean(error)}
              disabled={mutation.isPending}
              autoComplete="off"
            />
            {error && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {error}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FolderPickerPanel({
  crumbs,
  browsePath,
  onSelectPath,
  sourcePaths,
  sourceLabel,
  folders,
  isLoading,
  isError,
  isInvalidDescendant,
  isSameDirMove,
  error,
  ariaLabel = "Destination location",
  onCreateFolder,
}: {
  crumbs: Array<{ label: string; path: string }>;
  browsePath: string;
  onSelectPath: (path: string) => void;
  sourcePaths: string[];
  sourceLabel?: string;
  folders: FileEntry[];
  isLoading: boolean;
  isError: boolean;
  isInvalidDescendant: boolean;
  isSameDirMove: boolean;
  error: string | null;
  ariaLabel?: string;
  onCreateFolder?: (name: string) => Promise<string>;
}) {
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const newFolderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setCreating(false);
    setFolderName("");
    setCreateError(null);
  }, [browsePath]);

  const currentLocationPath = crumbs.map((c) => c.label).join(" / ");

  const handleOpenCreate = () => {
    setCreating(true);
    setFolderName("");
    setCreateError(null);
    window.requestAnimationFrame(() => newFolderInputRef.current?.focus());
  };

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onCreateFolder) return;
    const msg = validateEntryName(folderName);
    if (msg) {
      setCreateError(msg);
      return;
    }
    setCreateError(null);
    setIsCreating(true);
    try {
      const createdPath = await onCreateFolder(folderName.trim());
      setCreating(false);
      setFolderName("");
      onSelectPath(createdPath);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create folder.");
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--fg-muted)]">
            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Destination
          </span>
          {sourceLabel && (
            <span className="truncate text-xs text-[var(--fg-muted)] max-w-full">
              From: <span className="font-medium text-[var(--fg)]">{sourceLabel}</span>
            </span>
          )}
        </div>
        <Breadcrumb
          ariaLabel={ariaLabel}
          items={crumbs.map((crumb) => ({
            label: crumb.label,
            onClick: () => onSelectPath(crumb.path),
          }))}
        />
      </div>

      {onCreateFolder && (
        <div>
          {creating ? (
            <form
              onSubmit={(e) => void handleCreateSubmit(e)}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-2.5 space-y-2"
            >
              <Label htmlFor="move-picker-new-folder" className="text-xs">
                New folder in <span className="font-mono">{currentLocationPath}</span>
              </Label>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  ref={newFolderInputRef}
                  id="move-picker-new-folder"
                  value={folderName}
                  onChange={(e) => {
                    setFolderName(e.target.value);
                    if (createError) setCreateError(null);
                  }}
                  placeholder="New folder name"
                  hasError={Boolean(createError)}
                  disabled={isCreating}
                  autoComplete="off"
                  className="flex-1 text-base sm:text-sm"
                />
                <div className="flex gap-1.5 shrink-0">
                  <Button type="submit" variant="primary" size="sm" disabled={isCreating}>
                    {isCreating && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    Create
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isCreating}
                    onClick={() => {
                      setCreating(false);
                      setFolderName("");
                      setCreateError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
              {createError && (
                <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                  {createError}
                </p>
              )}
            </form>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isInvalidDescendant}
              onClick={handleOpenCreate}
            >
              <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              New folder here
            </Button>
          )}
        </div>
      )}

      <div className="min-h-[180px] max-h-[280px] overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]">
        {isLoading ? (
          <div className="p-3 space-y-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-3/4" />
          </div>
        ) : isError ? (
          <div className="p-4 text-center text-sm text-[var(--danger-soft-fg)]">
            Failed to load folder list.
          </div>
        ) : folders.length === 0 ? (
          <div className="flex h-[180px] items-center justify-center px-4 text-center text-sm text-[var(--fg-muted)]">
            No subfolders in this location.
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {folders.map((folder) => {
              const blocked = isDescendantOrSelf(folder.rel_path, sourcePaths);
              return (
                <li key={folder.rel_path}>
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => onSelectPath(folder.rel_path)}
                    className="flex w-full min-h-[44px] sm:min-h-[40px] items-center justify-between gap-2 px-3 text-left text-sm text-[var(--fg)] hover:bg-[var(--surface-elevated)] disabled:opacity-45 disabled:hover:bg-transparent"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Folder
                        className="h-4 w-4 shrink-0 text-[var(--fg-muted)]"
                        aria-hidden="true"
                      />
                      <span className="truncate">{folder.name}</span>
                    </span>
                    <ChevronRight
                      className="h-4 w-4 shrink-0 text-[var(--fg-muted)]"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <p className="truncate text-xs text-[var(--fg-muted)]">
        Selected target:{" "}
        <span className="font-medium text-[var(--fg)]">{currentLocationPath}</span>
      </p>

      {isInvalidDescendant && (
        <p className="text-xs text-[var(--warning-soft-fg)]">
          Cannot choose the same folder or a subfolder inside the source item.
        </p>
      )}
      {!isInvalidDescendant && isSameDirMove && (
        <p className="text-xs text-[var(--fg-muted)]">
          Item is already in this folder. Pick a different folder.
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
          {error}
        </p>
      )}
    </div>
  );
}

export function MoveCopyDialog({
  mode,
  entries,
  currentDir,
  onClose,
  onDone,
}: {
  mode: "move" | "copy" | null;
  entries: FileEntry[];
  currentDir: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const [browsePath, setBrowsePath] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode) {
      setBrowsePath(currentDir);
      setError(null);
    }
  }, [currentDir, mode]);

  const listQuery = useQuery({
    queryKey: ["files", "picker", browsePath],
    queryFn: () => api.listFiles(browsePath, "name", "asc"),
    enabled: Boolean(mode),
  });

  const sourcePaths = entries.map((e) => e.rel_path);
  const folders = (listQuery.data?.entries ?? []).filter((e) => e.kind === "dir");
  const crumbs = splitBreadcrumb(browsePath);

  const isSameDirMove =
    mode === "move" &&
    entries.length > 0 &&
    entries.every((e) => {
      const idx = e.rel_path.lastIndexOf("/");
      const parent = idx === -1 ? "" : e.rel_path.slice(0, idx);
      return parent === browsePath;
    });

  const isInvalidTarget =
    isDescendantOrSelf(browsePath, sourcePaths) || isSameDirMove;

  const mutation = useMutation({
    mutationFn: async () => {
      if (!mode) return;
      if (mode === "move") {
        await api.move(sourcePaths, browsePath);
      } else {
        await api.copy(sourcePaths, browsePath);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      toast.success(
        mode === "move"
          ? `${entries.length} ${entries.length === 1 ? "item" : "items"} moved.`
          : `${entries.length} ${entries.length === 1 ? "item" : "items"} copied.`,
      );
      onClose();
      onDone?.();
    },
    onError: (err) => {
      setError(
        err instanceof Error
          ? err.message
          : mode === "move"
            ? "Failed to move items."
            : "Failed to copy items.",
      );
    },
  });

  const title =
    mode === "copy"
      ? `Make a copy (${entries.length} ${entries.length === 1 ? "item" : "items"})`
      : `Move ${entries.length} ${entries.length === 1 ? "item" : "items"}`;

  const description =
    entries.length === 1
      ? `Select a destination folder for "${entries[0].name}".`
      : `Select a destination folder for ${entries.length} selected items.`;

  const handleCreateFolderInPicker = async (name: string) => {
    const res = await api.mkdir(browsePath, name);
    await queryClient.invalidateQueries({ queryKey: ["files"] });
    toast.success(`Folder "${name}" created.`);
    return res.path;
  };

  const sourceLabel = (() => {
    if (entries.length === 0) return undefined;
    const parents = new Set(
      entries.map((e) => {
        const idx = e.rel_path.lastIndexOf("/");
        return idx === -1 ? "" : e.rel_path.slice(0, idx);
      }),
    );
    if (parents.size > 1) return "Multiple locations";
    const only = [...parents][0];
    if (!only) return "All Files";
    return `All Files / ${only.split("/").join(" / ")}`;
  })();

  return (
    <Dialog open={Boolean(mode)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md" title={title} description={description}>
        <div className="space-y-4">
          <FolderPickerPanel
            crumbs={crumbs}
            browsePath={browsePath}
            onSelectPath={setBrowsePath}
            sourcePaths={sourcePaths}
            sourceLabel={sourceLabel}
            folders={folders}
            isLoading={listQuery.isLoading}
            isError={listQuery.isError}
            isInvalidDescendant={isDescendantOrSelf(browsePath, sourcePaths)}
            isSameDirMove={isSameDirMove}
            error={error}
            onCreateFolder={handleCreateFolderInPicker}
          />

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={isInvalidTarget || mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              {mode === "copy" ? "Copy here" : "Move here"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteToTrashDialog({
  entries,
  onClose,
  onDeleted,
}: {
  entries: FileEntry[];
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (paths: string[]) => api.deleteFiles(paths),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["files"] });
      void queryClient.invalidateQueries({ queryKey: ["trash"] });
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      void queryClient.invalidateQueries({ queryKey: ["storage"] });
      void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      toast.success(
        entries.length === 1
          ? `"${entries[0].name}" moved to Trash.`
          : `${entries.length} items moved to Trash.`,
      );
      onClose();
      onDeleted?.();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to move to Trash.");
    },
  });

  const isSingle = entries.length === 1;
  const description = isSingle
    ? `"${entries[0].name}" will be moved to Trash. You can restore it within the 30-day retention period.`
    : `${entries.length} selected items will be moved to Trash. You can restore them within the 30-day retention period.`;

  return (
    <Dialog open={entries.length > 0} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm" title="Move to Trash?" description={description}>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(entries.map((e) => e.rel_path))}
          >
            {mutation.isPending && (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            )}
            Move to Trash
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
