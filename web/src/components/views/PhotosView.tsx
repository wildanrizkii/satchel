import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FolderPlus,
  Image as ImageIcon,
  Loader2,
  MoreVertical,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import { cn } from "../../lib/utils";
import type { FileEntry, PhotoEntry } from "../../types";
import { PreviewModal } from "../features/PreviewModal";
import { ShareDialog, type ShareDialogTarget } from "../features/ShareDialog";
import { ActionMenu, type ActionMenuItem } from "../ui/ActionMenu";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { PhotosGallerySkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";

const monthFormatter = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
});

function groupPhotosByMonth(photos: PhotoEntry[]): Array<{ label: string; items: PhotoEntry[] }> {
  const map = new Map<string, PhotoEntry[]>();
  for (const photo of photos) {
    const d = new Date(photo.mod_time);
    const label = Number.isNaN(d.getTime()) ? "Unknown Date" : monthFormatter.format(d);
    const bucket = map.get(label);
    if (bucket) bucket.push(photo);
    else map.set(label, [photo]);
  }
  return Array.from(map.entries()).map(([label, items]) => ({ label, items }));
}

function getExtBadge(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return "IMG";
  return name.slice(dot + 1).toUpperCase().slice(0, 4);
}

function toFileEntry(photo: PhotoEntry): FileEntry {
  return {
    name: photo.name,
    rel_path: photo.rel_path,
    kind: "file",
    size: photo.size,
    mod_time: photo.mod_time,
    mime_type: photo.mime_type,
  };
}

export interface PhotosViewProps {
  baseUrl?: string;
  onOpenUploadModal: () => void;
}

export function PhotosView({ baseUrl, onOpenUploadModal }: PhotosViewProps) {
  const queryClient = useQueryClient();
  const [selectedAlbum, setSelectedAlbum] = useState<string>("all");
  const [filterQuery, setFilterQuery] = useState("");
  const [newAlbumOpen, setNewAlbumOpen] = useState(false);
  const [albumName, setAlbumName] = useState("");
  const [albumError, setAlbumError] = useState<string | null>(null);
  const [previewEntry, setPreviewEntry] = useState<FileEntry | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareDialogTarget | null>(null);
  const [albumMenu, setAlbumMenu] = useState<{
    photo: PhotoEntry;
    triggerEl: HTMLButtonElement;
  } | null>(null);

  const photosQuery = useQuery({
    queryKey: ["photos"],
    queryFn: ({ signal }) => api.listPhotos(signal),
  });

  const starMutation = useMutation({
    mutationFn: ({ path, starred }: { path: string; starred: boolean }) =>
      api.setStarred(path, starred),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      void queryClient.invalidateQueries({ queryKey: ["files", "starred"] });
      toast.success(res.starred ? "Added to Favorites." : "Removed from Favorites.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update favorite.");
    },
  });

  const createAlbumMutation = useMutation({
    mutationFn: (name: string) => api.createPhotoAlbum(name),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      setAlbumName("");
      setAlbumError(null);
      setNewAlbumOpen(false);
      setSelectedAlbum(created.id);
      toast.success(`Album "${created.name}" created.`);
    },
    onError: (err) => {
      setAlbumError(err instanceof Error ? err.message : "Failed to create album.");
    },
  });

  const deleteAlbumMutation = useMutation({
    mutationFn: (id: string) => api.deletePhotoAlbum(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      setSelectedAlbum("all");
      toast.success("Album deleted.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete album.");
    },
  });

  const toggleAlbumItemMutation = useMutation({
    mutationFn: ({
      albumId,
      relPath,
      inAlbum,
    }: {
      albumId: string;
      relPath: string;
      inAlbum: boolean;
    }) =>
      inAlbum ? api.removePhotoFromAlbum(albumId, relPath) : api.addPhotoToAlbum(albumId, relPath),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["photos"] });
      toast.success(vars.inAlbum ? "Removed from album." : "Added to album.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update album.");
    },
  });

  const photos = photosQuery.data?.photos ?? [];
  const albums = photosQuery.data?.albums ?? [];

  const albumTabs = useMemo<TabItem<string>[]>(
    () => [
      { value: "all", label: "All Photos" },
      ...albums.map((a) => ({ value: a.id, label: `${a.name} (${a.count})` })),
    ],
    [albums],
  );

  const filteredPhotos = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return photos.filter((photo) => {
      if (selectedAlbum !== "all" && !photo.album_ids.includes(selectedAlbum)) return false;
      if (q && !photo.name.toLowerCase().includes(q) && !photo.rel_path.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [filterQuery, photos, selectedAlbum]);

  const grouped = useMemo(() => groupPhotosByMonth(filteredPhotos), [filteredPhotos]);
  const previewItems = useMemo(() => filteredPhotos.map(toFileEntry), [filteredPhotos]);

  const handleCreateAlbum = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = albumName.trim();
    if (!trimmed) {
      setAlbumError("Album name is required.");
      return;
    }
    setAlbumError(null);
    createAlbumMutation.mutate(trimmed);
  };

  const albumMenuItems: ActionMenuItem[] = albumMenu
    ? albums.length > 0
      ? albums.map((album) => {
          const inAlbum = albumMenu.photo.album_ids.includes(album.id);
          return {
            key: album.id,
            label: inAlbum ? `Remove from ${album.name}` : `Add to ${album.name}`,
            onSelect: () =>
              toggleAlbumItemMutation.mutate({
                albumId: album.id,
                relPath: albumMenu.photo.rel_path,
                inAlbum,
              }),
          };
        })
      : [
          {
            key: "create-first-album",
            label: "Create your first album...",
            Icon: FolderPlus,
            onSelect: () => setNewAlbumOpen(true),
          },
        ]
    : [];

  return (
    <section className="w-full space-y-6">
      <PageHeader
        title="Photos"
        description={
          photosQuery.data
            ? `${photosQuery.data.total_count} ${photosQuery.data.total_count === 1 ? "item" : "items"} · ${formatBytes(photosQuery.data.total_bytes)} across your workspace.`
            : "Browse, organize, and preview your visual assets across albums."
        }
        actions={
          <>
            <Button variant="secondary" size="md" onClick={() => setNewAlbumOpen(true)}>
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
              New Album
            </Button>
            <Button variant="primary" size="md" onClick={onOpenUploadModal}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              Upload Photos
            </Button>
          </>
        }
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <AnimatedTabs
            items={albumTabs}
            value={selectedAlbum}
            onChange={setSelectedAlbum}
            variant="pill"
            size="sm"
            ariaLabel="Filter by photo album"
          />
          {selectedAlbum !== "all" && (
            <Button
              variant="ghost"
              size="sm"
              className="text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
              disabled={deleteAlbumMutation.isPending}
              onClick={() => deleteAlbumMutation.mutate(selectedAlbum)}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete Album
            </Button>
          )}
        </div>

        <div className="relative w-full sm:w-56">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--fg-muted)]"
            aria-hidden="true"
          />
          <Input
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter photos..."
            aria-label="Filter photos"
            className="pl-8"
          />
        </div>
      </div>

      {photosQuery.isLoading ? (
        <PhotosGallerySkeleton count={8} />
      ) : photosQuery.isError ? (
        <ErrorState
          message={
            photosQuery.error instanceof Error
              ? photosQuery.error.message
              : "Failed to load photos."
          }
          onRetry={() => void photosQuery.refetch()}
        />
      ) : grouped.length === 0 ? (
        <EmptyState
          dashed
          icon={<ImageIcon className="h-5 w-5" aria-hidden="true" />}
          title={
            selectedAlbum !== "all"
              ? "No photos in this album yet"
              : filterQuery
                ? "No matching photos"
                : "No photos uploaded yet"
          }
          description={
            selectedAlbum !== "all"
              ? "Open the menu on any photo in All Photos to add it to this album."
              : "Upload JPG, PNG, GIF, or WebP files to build your photo timeline."
          }
          actions={
            selectedAlbum !== "all" ? (
              <Button variant="secondary" size="sm" onClick={() => setSelectedAlbum("all")}>
                View All Photos
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={onOpenUploadModal}>
                <Upload className="h-4 w-4" aria-hidden="true" />
                Upload Photos
              </Button>
            )
          }
        />
      ) : (
        <div className="space-y-8 view-enter">
          {grouped.map((group) => (
            <div key={group.label} className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-[var(--fg)]">{group.label}</h2>
                <span className="text-xs tabular-nums text-[var(--fg-muted)]">
                  {group.items.length} {group.items.length === 1 ? "photo" : "photos"}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {group.items.map((photo) => (
                  <article
                    key={photo.rel_path}
                    className="group overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] hover:border-[var(--border-strong)] transition-colors duration-120"
                  >
                    <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--surface-muted)]">
                      <button
                        type="button"
                        onClick={() => setPreviewEntry(toFileEntry(photo))}
                        className="block h-full w-full focus:outline-none"
                        aria-label={`Preview ${photo.name}`}
                      >
                        <img
                          src={api.getFilePreviewUrl(photo.rel_path)}
                          alt={photo.name}
                          loading="lazy"
                          decoding="async"
                          width={photo.width || 400}
                          height={photo.height || 300}
                          className="h-full w-full object-cover"
                        />
                      </button>

                      <span className="pointer-events-none absolute left-2.5 top-2.5 rounded-md bg-black/65 px-2 py-0.5 font-mono text-[10px] font-semibold text-white">
                        {getExtBadge(photo.name)}
                      </span>

                      <button
                        type="button"
                        aria-label={
                          photo.starred
                            ? `Remove ${photo.name} from Favorites`
                            : `Add ${photo.name} to Favorites`
                        }
                        aria-pressed={photo.starred}
                        onClick={() =>
                          starMutation.mutate({
                            path: photo.rel_path,
                            starred: !photo.starred,
                          })
                        }
                        className="absolute right-2.5 top-2.5 inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface)]/90 text-[var(--fg-muted)] hover:text-[var(--fg)] border border-[var(--border)] transition-colors"
                      >
                        <Star
                          className={cn(
                            "h-4 w-4",
                            photo.starred && "fill-[var(--warning)] text-[var(--warning)]",
                          )}
                          aria-hidden="true"
                        />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p
                          className="truncate text-xs font-semibold text-[var(--fg)]"
                          title={photo.name}
                        >
                          {photo.name}
                        </p>
                        <p className="mt-0.5 text-[11px] tabular-nums text-[var(--fg-muted)]">
                          {formatBytes(photo.size)}
                          {photo.width > 0 && photo.height > 0
                            ? ` · ${photo.width} × ${photo.height}`
                            : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 min-h-[28px] min-w-[28px]"
                          aria-label={`Share ${photo.name}`}
                          onClick={() =>
                            setShareTarget({
                              relPath: photo.rel_path,
                              name: photo.name,
                              kind: "file",
                            })
                          }
                        >
                          <Share2 className="h-3.5 w-3.5 text-[var(--fg-muted)]" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 min-h-[28px] min-w-[28px]"
                          aria-label={`Album options for ${photo.name}`}
                          onClick={(e) =>
                            setAlbumMenu({ photo, triggerEl: e.currentTarget })
                          }
                        >
                          <MoreVertical
                            className="h-3.5 w-3.5 text-[var(--fg-muted)]"
                            aria-hidden="true"
                          />
                        </Button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <ActionMenu
        open={Boolean(albumMenu)}
        anchorEl={albumMenu?.triggerEl ?? null}
        ariaLabel="Photo album actions"
        items={albumMenuItems}
        onClose={() => setAlbumMenu(null)}
      />

      <Dialog open={newAlbumOpen} onOpenChange={setNewAlbumOpen}>
        <DialogContent
          size="sm"
          title="New Album"
          description="Group related photos into a dedicated album."
        >
          <form onSubmit={handleCreateAlbum} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-album-name">Album name</Label>
              <Input
                id="new-album-name"
                value={albumName}
                onChange={(e) => {
                  setAlbumName(e.target.value);
                  if (albumError) setAlbumError(null);
                }}
                placeholder="e.g. Campaigns"
                hasError={Boolean(albumError)}
                disabled={createAlbumMutation.isPending}
                autoFocus
              />
              {albumError && (
                <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                  {albumError}
                </p>
              )}
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => setNewAlbumOpen(false)}
                disabled={createAlbumMutation.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={createAlbumMutation.isPending}>
                {createAlbumMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                Create Album
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <PreviewModal
        entry={previewEntry}
        onClose={() => setPreviewEntry(null)}
        items={previewItems}
        onSelectEntry={(next) => setPreviewEntry(next)}
        onShare={(entry) => {
          setPreviewEntry(null);
          setShareTarget({ relPath: entry.rel_path, name: entry.name, kind: "file" });
        }}
      />

      <ShareDialog
        open={Boolean(shareTarget)}
        onOpenChange={(open) => !open && setShareTarget(null)}
        target={shareTarget}
        baseUrl={baseUrl}
      />
    </section>
  );
}
