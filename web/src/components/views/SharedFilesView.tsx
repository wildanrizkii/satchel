import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { getEntryIcon } from "../../lib/fileIcons";
import { copyTextToClipboard, formatDate } from "../../lib/format";
import type { FileEntry, Share, SharePermission, SharedWithMeItem } from "../../types";
import { buildShareUrl, ShareDialog, type ShareDialogTarget } from "../features/ShareDialog";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { SharedFilesTableSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";

export type SharedTab = "all" | "with-me" | "by-me" | "public";

const SHARED_TABS: TabItem<SharedTab>[] = [
  { value: "all", label: "All Shared" },
  { value: "with-me", label: "Shared with Me" },
  { value: "by-me", label: "Shared by Me" },
  { value: "public", label: "Public Links" },
];

function permissionBadge(perm: SharePermission) {
  if (perm === "editor") return <Badge variant="accent">Can Edit</Badge>;
  if (perm === "uploader") return <Badge variant="neutral">Can Upload</Badge>;
  return <Badge variant="neutral">Can View</Badge>;
}

interface UnifiedShareRow {
  id: string;
  direction: "with-me" | "by-me";
  isPublicLink: boolean;
  name: string;
  kind: "file" | "dir";
  collaboratorLabel: string;
  permission: SharePermission;
  sharedDate: string;
  token: string;
  rawByMe?: Share;
  rawWithMe?: SharedWithMeItem;
}

export interface SharedFilesViewProps {
  baseUrl?: string;
  onNavigate: (path: string) => void;
  initialTab?: SharedTab;
}

export function SharedFilesView({
  baseUrl,
  onNavigate,
  initialTab = "all",
}: SharedFilesViewProps) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<SharedTab>(initialTab);
  const [filterQuery, setFilterQuery] = useState("");
  const [editShare, setEditShare] = useState<Share | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<Share | null>(null);
  const [pickFileOpen, setPickFileOpen] = useState(false);
  const [newShareTarget, setNewShareTarget] = useState<ShareDialogTarget | null>(null);

  const byMeQuery = useQuery({
    queryKey: ["shares", "by-me"],
    queryFn: () => api.listSharesByMe(),
  });

  const withMeQuery = useQuery({
    queryKey: ["shares", "with-me"],
    queryFn: () => api.listSharesWithMe(),
  });

  const rootFilesQuery = useQuery({
    queryKey: ["files", "list", "", "name", "asc"],
    queryFn: ({ signal }) => api.listFiles("", "name", "asc", signal),
    enabled: pickFileOpen,
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.deleteShare(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      toast.success("Share link revoked.");
      setRevokeTarget(null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to revoke share.");
    },
  });

  const rows = useMemo<UnifiedShareRow[]>(() => {
    const out: UnifiedShareRow[] = [];
    for (const sh of byMeQuery.data?.shares ?? []) {
      if (sh.revoked_at) continue;
      const name = sh.target_rel_path.split("/").filter(Boolean).pop() || sh.target_rel_path;
      const collaboratorLabel =
        sh.mode === "token"
          ? "Anyone with link"
          : sh.users.length === 1
            ? sh.users[0].display_name || sh.users[0].username
            : sh.users.length > 1
              ? `${sh.users[0].display_name || sh.users[0].username} +${sh.users.length - 1}`
              : "Specific users";
      out.push({
        id: `by-${sh.id}`,
        direction: "by-me",
        isPublicLink: sh.mode === "token",
        name,
        kind: sh.target_kind,
        collaboratorLabel,
        permission: sh.permission,
        sharedDate: sh.created_at,
        token: sh.token,
        rawByMe: sh,
      });
    }

    for (const item of withMeQuery.data?.shares ?? []) {
      out.push({
        id: `with-${item.token}`,
        direction: "with-me",
        isPublicLink: false,
        name: item.target_name,
        kind: item.target_kind,
        collaboratorLabel: item.owner_name,
        permission: item.effective_perm,
        sharedDate: item.created_at,
        token: item.token,
        rawWithMe: item,
      });
    }

    out.sort((a, b) => (a.sharedDate < b.sharedDate ? 1 : -1));
    return out;
  }, [byMeQuery.data?.shares, withMeQuery.data?.shares]);

  const filteredRows = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return rows.filter((row) => {
      if (tab === "with-me" && row.direction !== "with-me") return false;
      if (tab === "by-me" && row.direction !== "by-me") return false;
      if (tab === "public" && !row.isPublicLink) return false;
      if (
        q &&
        !row.name.toLowerCase().includes(q) &&
        !row.collaboratorLabel.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [filterQuery, rows, tab]);

  const handleCopyLink = async (token: string) => {
    const url = buildShareUrl(token, baseUrl);
    const ok = await copyTextToClipboard(url);
    if (ok) toast.success("Share link copied to clipboard.");
    else toast.error("Failed to copy link.");
  };

  const isLoading = byMeQuery.isLoading || withMeQuery.isLoading;
  const isError = byMeQuery.isError && withMeQuery.isError;

  return (
    <section className="w-full space-y-6">
      <PageHeader
        title="Shared Files"
        description={
          rows.length > 0
            ? `${rows.length} active ${rows.length === 1 ? "share" : "shares"} across collaborators and public links.`
            : "Manage files shared with you, items you shared with teammates, and public links."
        }
        actions={
          <Button variant="primary" size="md" onClick={() => setPickFileOpen(true)}>
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Share File
          </Button>
        }
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <AnimatedTabs
          items={SHARED_TABS}
          value={tab}
          onChange={setTab}
          variant="pill"
          size="sm"
          ariaLabel="Filter shared files"
        />

        <div className="relative w-full sm:w-60">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--fg-muted)]"
            aria-hidden="true"
          />
          <Input
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter shared files..."
            aria-label="Filter shared files"
            className="pl-8"
          />
        </div>
      </div>

      {isLoading ? (
        <SharedFilesTableSkeleton rows={5} />
      ) : isError ? (
        <ErrorState
          message="Failed to load shared files."
          onRetry={() => {
            void byMeQuery.refetch();
            void withMeQuery.refetch();
          }}
        />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          dashed
          icon={<Users className="h-5 w-5" aria-hidden="true" />}
          title={filterQuery ? "No matching shared files" : "No shared files yet"}
          description={
            tab === "with-me"
              ? "Files shared with your account by teammates will appear here."
              : "Share any file or folder to generate a link or grant collaborator permissions."
          }
          actions={
            tab !== "with-me" && (
              <Button variant="primary" size="sm" onClick={() => setPickFileOpen(true)}>
                <Share2 className="h-4 w-4" aria-hidden="true" />
                Share File
              </Button>
            )
          }
        />
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label="Shared files table"
          className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] view-enter"
        >
          <table className="w-full min-w-[660px] border-separate border-spacing-0 text-left">
            <thead>
              <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
                <th scope="col" className="px-4 py-3">
                  File Name
                </th>
                <th scope="col" className="px-3 py-3">
                  Collaborator
                </th>
                <th scope="col" className="px-3 py-3">
                  Access Level
                </th>
                <th scope="col" className="px-3 py-3">
                  Shared Date
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
              {filteredRows.map((row) => {
                const { Icon } = getEntryIcon({ name: row.name, kind: row.kind });
                return (
                  <tr
                    key={row.id}
                    className="hover:bg-[var(--surface-elevated)]/60 transition-colors duration-120"
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onNavigate(`/s/${encodeURIComponent(row.token)}`)}
                        className="flex min-w-0 max-w-[300px] items-center gap-3 text-left"
                      >
                        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="truncate font-medium text-[var(--fg)] hover:text-[var(--accent)] transition-colors">
                          {row.name}
                        </span>
                      </button>
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2 text-xs text-[var(--fg)]">
                        {row.isPublicLink ? (
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-muted)] text-[var(--fg-muted)]">
                            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                          </span>
                        ) : (
                          <Avatar
                            displayName={row.collaboratorLabel}
                            username={row.collaboratorLabel}
                            size="sm"
                          />
                        )}
                        <span className="truncate max-w-[180px]">{row.collaboratorLabel}</span>
                      </div>
                    </td>
                    <td className="px-3 py-3">{permissionBadge(row.permission)}</td>
                    <td className="px-3 py-3 text-xs tabular-nums text-[var(--fg-muted)]">
                      {formatDate(row.sharedDate)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 min-h-[32px] min-w-[32px]"
                          aria-label={`Copy share link for ${row.name}`}
                          onClick={() => void handleCopyLink(row.token)}
                        >
                          <Link2 className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                        </Button>
                        {row.rawByMe ? (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 min-h-[32px] min-w-[32px]"
                              aria-label={`Manage permissions for ${row.name}`}
                              onClick={() => setEditShare(row.rawByMe!)}
                            >
                              <SlidersHorizontal
                                className="h-4 w-4 text-[var(--fg-muted)]"
                                aria-hidden="true"
                              />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 min-h-[32px] min-w-[32px] text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                              aria-label={`Revoke share for ${row.name}`}
                              onClick={() => setRevokeTarget(row.rawByMe!)}
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 min-h-[32px] min-w-[32px]"
                            aria-label={`Open ${row.name}`}
                            onClick={() => onNavigate(`/s/${encodeURIComponent(row.token)}`)}
                          >
                            <ExternalLink
                              className="h-4 w-4 text-[var(--fg-muted)]"
                              aria-hidden="true"
                            />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={pickFileOpen} onOpenChange={setPickFileOpen}>
        <DialogContent
          size="sm"
          title="Select a File or Folder to Share"
          description="Choose an item from your root drive to configure sharing permissions."
        >
          <div className="max-h-72 overflow-y-auto rounded-lg border border-[var(--border)] divide-y divide-[var(--border)]">
            {(rootFilesQuery.data?.entries ?? []).length === 0 ? (
              <p className="p-4 text-center text-sm text-[var(--fg-muted)]">
                No files or folders in All Files yet.
              </p>
            ) : (
              (rootFilesQuery.data?.entries ?? []).map((entry: FileEntry) => {
                const { Icon } = getEntryIcon(entry);
                return (
                  <button
                    key={entry.rel_path}
                    type="button"
                    onClick={() => {
                      setPickFileOpen(false);
                      setNewShareTarget({
                        relPath: entry.rel_path,
                        name: entry.name,
                        kind: entry.kind,
                      });
                    }}
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-[var(--surface-elevated)] transition-colors"
                  >
                    <Icon className="h-4 w-4 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
                    <span className="truncate font-medium text-[var(--fg)]">{entry.name}</span>
                  </button>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      <ShareDialog
        open={Boolean(editShare || newShareTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setEditShare(null);
            setNewShareTarget(null);
          }
        }}
        editShare={editShare}
        target={newShareTarget}
        baseUrl={baseUrl}
      />

      <Dialog open={Boolean(revokeTarget)} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <DialogContent
          size="sm"
          title="Revoke share link?"
          description="Collaborators and anyone with this link will immediately lose access."
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => setRevokeTarget(null)}
              disabled={revokeMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={revokeMutation.isPending}
              onClick={() => revokeTarget && revokeMutation.mutate(revokeTarget.id)}
            >
              {revokeMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Revoke Access
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
