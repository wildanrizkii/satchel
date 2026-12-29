import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Link2, Loader2, Mail } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { copyTextToClipboard, formatRelativeTime } from "../../lib/format";
import type { WorkspaceInviteRole } from "../../types";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { Select, type SelectOption } from "../ui/Select";
import { Skeleton } from "../ui/Skeleton";
import { ErrorState, InlineAlert } from "../ui/StateBlock";

export interface InviteMemberModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentUserId: string;
}

const ROLE_OPTIONS: SelectOption[] = [
  { value: "editor", label: "Editor" },
  { value: "viewer", label: "Viewer" },
  { value: "admin", label: "Admin" },
];

export function InviteMemberModal({
  open,
  onOpenChange,
  currentUserId,
}: InviteMemberModalProps) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceInviteRole>("editor");
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const membersQuery = useQuery({
    queryKey: ["workspace", "members"],
    queryFn: ({ signal }) => api.listWorkspaceMembers(signal),
    enabled: open,
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      api.createWorkspaceInvite({
        email: email.trim(),
        role,
        note: note.trim() || undefined,
      }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["workspace", "members"] });
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      setEmail("");
      setNote("");
      setFormError(null);
      toast.success(`Invitation sent to ${created.email}.`);
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Failed to send invite.");
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.revokeWorkspaceInvite(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["workspace", "members"] });
      toast.success("Pending invite revoked.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to revoke invite.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes("@")) {
      setFormError("Please enter a valid email address.");
      return;
    }
    inviteMutation.mutate();
  };

  const handleCopyInviteLink = async () => {
    const link = membersQuery.data?.invite_link;
    if (!link) return;
    const ok = await copyTextToClipboard(link);
    if (ok) {
      setCopiedLink(true);
      toast.success("Workspace invite link copied.");
      window.setTimeout(() => setCopiedLink(false), 2000);
    } else {
      toast.error("Could not copy invite link.");
    }
  };

  const members = membersQuery.data?.members ?? [];
  const invites = membersQuery.data?.invites ?? [];
  const totalCount = members.length + invites.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        title="Invite Team Members"
        description="Add collaborators to your Satchel workspace and manage pending invites."
      >
        <div className="space-y-5">
          <form onSubmit={handleSubmit} className="space-y-3" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="invite-email-input">Email address</Label>
              <div className="flex flex-col sm:flex-row gap-2">
                <Input
                  id="invite-email-input"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (formError) setFormError(null);
                  }}
                  placeholder="teammate@company.com"
                  hasError={Boolean(formError)}
                  disabled={inviteMutation.isPending}
                  className="flex-1"
                />
                <div className="flex gap-2">
                  <Select
                    aria-label="Member role"
                    value={role}
                    onValueChange={(val) => setRole(val as WorkspaceInviteRole)}
                    options={ROLE_OPTIONS}
                    className="w-28"
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={inviteMutation.isPending}
                    className="shrink-0"
                  >
                    {inviteMutation.isPending && (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    )}
                    Send Invite
                  </Button>
                </div>
              </div>
            </div>

            <Input
              aria-label="Optional welcome note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add an optional welcome note..."
              maxLength={300}
              disabled={inviteMutation.isPending}
            />

            {formError && <InlineAlert>{formError}</InlineAlert>}
          </form>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-[var(--fg)]">Workspace Members</h2>
              <span className="text-xs tabular-nums text-[var(--fg-muted)]">
                {totalCount} {totalCount === 1 ? "member" : "members"}
              </span>
            </div>

            {membersQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : membersQuery.isError ? (
              <ErrorState
                message={
                  membersQuery.error instanceof Error
                    ? membersQuery.error.message
                    : "Failed to load workspace members."
                }
                onRetry={() => void membersQuery.refetch()}
              />
            ) : (
              <div className="max-h-64 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]">
                {members.map((member) => {
                  const isYou = member.id === currentUserId;
                  return (
                    <div
                      key={member.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar
                          displayName={member.display_name}
                          username={member.username}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-[var(--fg)]">
                            {member.display_name || member.username}
                            {isYou && (
                              <span className="ml-1.5 text-xs font-normal text-[var(--fg-muted)]">
                                (You)
                              </span>
                            )}
                          </p>
                          <p className="truncate text-xs text-[var(--fg-muted)]">
                            {member.email || `@${member.username}`}
                          </p>
                        </div>
                      </div>
                      <Badge variant={member.role === "admin" ? "accent" : "neutral"}>
                        {member.role === "admin" ? "Owner" : "Member"}
                      </Badge>
                    </div>
                  );
                })}

                {invites.map((invite) => (
                  <div
                    key={invite.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--bg)]/60"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--fg-muted)]">
                        <Mail className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[var(--fg)]">
                          {invite.email}
                        </p>
                        <p className="truncate text-xs tabular-nums text-[var(--fg-muted)]">
                          Pending invite · {invite.role} · Sent {formatRelativeTime(invite.created_at)}
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(invite.id)}
                      className="shrink-0 text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                    >
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 pt-3 border-t border-[var(--border)]">
            <Button
              variant="secondary"
              size="sm"
              disabled={!membersQuery.data?.invite_link}
              onClick={() => void handleCopyInviteLink()}
            >
              {copiedLink ? (
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedLink ? "Invite Link Copied" : "Copy Invite Link"}
            </Button>
            <Button
              variant="secondary"
              className="bg-[var(--nav-active)] text-[var(--nav-active-fg)] border-transparent hover:opacity-90"
              onClick={() => onOpenChange(false)}
            >
              Done
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
