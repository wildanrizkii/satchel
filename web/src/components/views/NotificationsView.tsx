import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { formatRelativeTime } from "../../lib/format";
import type { FileEntry, NotificationItem } from "../../types";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/PageHeader";
import { NotificationsSkeleton } from "../ui/Skeleton";
import { EmptyState, ErrorState } from "../ui/StateBlock";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";

type ActivityFilter = "all" | "unread" | "comment" | "share";

const ACTIVITY_TABS: TabItem<ActivityFilter>[] = [
  { value: "all", label: "All Activity" },
  { value: "unread", label: "Unread" },
  { value: "comment", label: "Comments" },
  { value: "share", label: "Shares" },
];

function isToday(iso: string): boolean {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

export interface NotificationsViewProps {
  onNavigate: (path: string) => void;
  onOpenFile: (entry: FileEntry) => void;
}

export function NotificationsView({ onNavigate, onOpenFile }: NotificationsViewProps) {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<ActivityFilter>("all");

  const query = useQuery({
    queryKey: ["notifications"],
    queryFn: ({ signal }) => api.listNotifications(signal),
  });

  const markReadMutation = useMutation({
    mutationFn: (input: { id?: string; all?: boolean }) => api.markNotificationRead(input),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      if (vars.all) toast.success("All notifications marked as read.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update notifications.");
    },
  });

  const allItems = query.data?.notifications ?? [];
  const unreadCount = query.data?.unread_count ?? 0;

  const filtered = useMemo(() => {
    return allItems.filter((item) => {
      if (filter === "unread") return item.read_at === null;
      if (filter === "comment") return item.kind === "comment";
      if (filter === "share") return item.kind === "share";
      return true;
    });
  }, [allItems, filter]);

  const todayItems = useMemo(() => filtered.filter((n) => isToday(n.created_at)), [filtered]);
  const earlierItems = useMemo(() => filtered.filter((n) => !isToday(n.created_at)), [filtered]);

  const handleAction = (item: NotificationItem) => {
    if (!item.read_at) {
      markReadMutation.mutate({ id: item.id });
    }
    if (item.kind === "share") {
      onNavigate("/shared");
      return;
    }
    if (item.target_path) {
      const name = item.target_name || item.target_path.split("/").pop() || item.target_path;
      onOpenFile({
        name,
        rel_path: item.target_path,
        kind: "file",
        size: 0,
        mod_time: item.created_at,
        mime_type: "",
      });
      return;
    }
    onNavigate("/");
  };

  const renderGroup = (title: string, items: NotificationItem[]) => {
    if (items.length === 0) return null;
    return (
      <section aria-label={title} className="space-y-3">
        <h2 className="text-sm font-semibold text-[var(--fg)]">{title}</h2>
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] divide-y divide-[var(--border)]">
          {items.map((item) => {
            const isUnread = item.read_at === null;
            const actionLabel =
              item.kind === "comment"
                ? "Reply"
                : item.kind === "share"
                  ? "Permissions"
                  : item.target_path
                    ? "Open File"
                    : "View";
            return (
              <div
                key={item.id}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between hover:bg-[var(--surface-elevated)]/50 transition-colors duration-120"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <Avatar
                    displayName={item.actor_name}
                    username={item.actor_name}
                    size="md"
                  />
                  <div className="min-w-0">
                    <p className="text-sm text-[var(--fg)] leading-snug">
                      <span className="font-semibold">{item.actor_name}</span>{" "}
                      <span>{item.message}</span>
                    </p>
                    <p className="mt-0.5 text-xs tabular-nums text-[var(--fg-muted)]">
                      {formatRelativeTime(item.created_at)}
                      {item.target_path ? ` · ${item.target_path}` : ""}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 pl-11 sm:pl-0 shrink-0">
                  {isUnread && (
                    <span
                      className="h-2 w-2 rounded-full bg-[var(--accent)]"
                      aria-label="Unread"
                    />
                  )}
                  <Button
                    variant={isUnread ? "primary" : "secondary"}
                    size="sm"
                    onClick={() => handleAction(item)}
                  >
                    {actionLabel}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <section className="w-full space-y-6">
      <PageHeader
        title="Notifications & Activity"
        description={
          unreadCount > 0
            ? `${unreadCount} unread ${unreadCount === 1 ? "notification" : "notifications"} across comments, shares, and workspace invites.`
            : "Stay updated on file comments, share activity, and workspace invites."
        }
        actions={
          <Button
            variant="secondary"
            size="md"
            disabled={unreadCount === 0 || markReadMutation.isPending}
            onClick={() => markReadMutation.mutate({ all: true })}
          >
            {markReadMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCheck className="h-4 w-4" aria-hidden="true" />
            )}
            Mark All as Read
          </Button>
        }
      />

      <AnimatedTabs
        items={ACTIVITY_TABS}
        value={filter}
        onChange={setFilter}
        variant="pill"
        size="sm"
        ariaLabel="Filter notifications"
      />

      {query.isLoading ? (
        <NotificationsSkeleton rows={4} />
      ) : query.isError ? (
        <ErrorState
          message={
            query.error instanceof Error
              ? query.error.message
              : "Failed to load notifications."
          }
          onRetry={() => void query.refetch()}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          dashed
          icon={<Bell className="h-5 w-5" aria-hidden="true" />}
          title={filter === "unread" ? "You're all caught up" : "No activity yet"}
          description={
            filter === "unread"
              ? "All workspace notifications have been read."
              : "File comments, shared link updates, and team invitations will appear here."
          }
        />
      ) : (
        <div className="space-y-6 view-enter">
          {renderGroup("Today", todayItems)}
          {renderGroup("Earlier", earlierItems)}
        </div>
      )}
    </section>
  );
}
