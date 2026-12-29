import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Globe, Link2, Loader2, Search, Users, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { copyTextToClipboard } from "../../lib/format";
import { cn } from "../../lib/utils";
import type {
  DirectoryEntry,
  EntryKind,
  Share,
  ShareMode,
  SharePermission,
  UpdateShareInput,
} from "../../types";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { Select, type SelectOption } from "../ui/Select";
import { Switch } from "../ui/Switch";

const BYTES_PER_GB = 1024 * 1024 * 1024;

export const SHARE_PERMISSION_LABELS: Record<SharePermission, string> = {
  viewer: "Can View",
  uploader: "Can Upload",
  editor: "Can Edit",
};

export function buildShareUrl(token: string, baseUrl?: string): string {
  const origin =
    baseUrl && baseUrl.trim()
      ? baseUrl.trim().replace(/\/+$/, "")
      : typeof window !== "undefined"
        ? window.location.origin
        : "";
  return `${origin}/s/${encodeURIComponent(token)}`;
}

function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalValue(value: string): { value: string | null; error: string | null } {
  if (!value.trim()) return { value: null, error: null };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return { value: null, error: "Invalid date and time format." };
  }
  return { value: d.toISOString(), error: null };
}

function bytesToGbInput(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || bytes < 0) return "";
  const gb = bytes / BYTES_PER_GB;
  if (Number.isInteger(gb)) return String(gb);
  return String(Number(gb.toFixed(3)));
}

function parseOptionalGbToBytes(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) {
    return { value: null, error: "Enter a valid number in GB (>= 0)." };
  }
  return { value: Math.round(num * BYTES_PER_GB) };
}

function parseOptionalInt(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 0) {
    return { value: null, error: "Enter a whole number >= 0." };
  }
  return { value: num };
}

interface SelectedShareUser extends DirectoryEntry {
  permission_override: SharePermission | null;
}

export interface ShareDialogTarget {
  relPath: string;
  name: string;
  kind: EntryKind;
}

export interface ShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target?: ShareDialogTarget | null;
  editShare?: Share | null;
  baseUrl?: string;
  onSaved?: (share: Share) => void;
}

const OVERRIDE_OPTIONS: SelectOption[] = [
  { value: "default", label: "Default role" },
  { value: "viewer", label: "Can view" },
  { value: "uploader", label: "Can upload" },
  { value: "editor", label: "Can edit" },
];

export function ShareDialog({
  open,
  onOpenChange,
  target,
  editShare,
  baseUrl,
  onSaved,
}: ShareDialogProps) {
  const queryClient = useQueryClient();
  const isEditing = Boolean(editShare);

  const [mode, setMode] = useState<ShareMode>("users");
  const [permission, setPermission] = useState<SharePermission>("viewer");
  const [label, setLabel] = useState("");
  const [passcode, setPasscode] = useState("");
  const [clearPasscode, setClearPasscode] = useState(false);
  const [expiresAt, setExpiresAt] = useState("");
  const [maxDownloads, setMaxDownloads] = useState("");
  const [maxUploadGb, setMaxUploadGb] = useState("");
  const [maxFileSizeGb, setMaxFileSizeGb] = useState("");
  const [selectedUsers, setSelectedUsers] = useState<SelectedShareUser[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [createdShare, setCreatedShare] = useState<Share | null>(null);
  const [copied, setCopied] = useState(false);

  const targetKind: EntryKind = editShare?.target_kind ?? target?.kind ?? "file";
  const targetName =
    editShare?.target_rel_path.split("/").filter(Boolean).pop() ??
    target?.name ??
    "Item";

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setCreatedShare(null);
    setCopied(false);
    setUserSearch("");
    setDebouncedQuery("");
    setPasscode("");
    setClearPasscode(false);

    if (editShare) {
      setMode(editShare.mode);
      setPermission(editShare.permission);
      setLabel(editShare.label || "");
      setExpiresAt(toDatetimeLocalValue(editShare.expires_at));
      setMaxDownloads(
        editShare.max_downloads !== null && editShare.max_downloads !== undefined
          ? String(editShare.max_downloads)
          : "",
      );
      setMaxUploadGb(bytesToGbInput(editShare.max_upload_bytes));
      setMaxFileSizeGb(bytesToGbInput(editShare.max_file_size_bytes));
      setSelectedUsers(
        (editShare.users ?? []).map((u) => ({
          id: u.user_id,
          username: u.username,
          display_name: u.display_name,
          permission_override: u.permission_override,
        })),
      );
    } else {
      setMode("users");
      setPermission("viewer");
      setLabel("");
      setExpiresAt("");
      setMaxDownloads("");
      setMaxUploadGb("");
      setMaxFileSizeGb("");
      setSelectedUsers([]);
    }
  }, [editShare, open, target?.relPath]);

  useEffect(() => {
    if (!open || mode !== "users") return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(userSearch.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [mode, open, userSearch]);

  const directoryQuery = useQuery({
    queryKey: ["users", "directory", debouncedQuery],
    queryFn: () => api.searchDirectory(debouncedQuery),
    enabled: open && mode === "users" && !createdShare,
    staleTime: 15_000,
  });

  const filteredDirectory = (directoryQuery.data?.users ?? []).filter(
    (entry) => !selectedUsers.some((u) => u.id === entry.id),
  );

  const permissionOptions: SelectOption[] = [
    { value: "viewer", label: "Can view (View & Download)" },
    {
      value: "uploader",
      label: "Can upload (Drop-box)",
      disabled: targetKind === "file" && permission !== "uploader",
    },
    { value: "editor", label: "Can edit (Full management)" },
  ];

  const allowsUpload = permission === "uploader" || permission === "editor";
  const activeShare = createdShare ?? editShare ?? null;
  const activeShareUrl = activeShare ? buildShareUrl(activeShare.token, baseUrl) : "";

  const handleCopyLink = async () => {
    if (!activeShareUrl) return;
    const ok = await copyTextToClipboard(activeShareUrl);
    if (ok) {
      setCopied(true);
      toast.success("Share link copied to clipboard.");
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("Failed to copy link. Copy it manually.");
    }
  };

  const addUser = (entry: DirectoryEntry) => {
    setSelectedUsers((prev) =>
      prev.some((u) => u.id === entry.id)
        ? prev
        : [...prev, { ...entry, permission_override: null }],
    );
    setUserSearch("");
    setFormError(null);
  };

  const removeUser = (userId: string) => {
    setSelectedUsers((prev) => prev.filter((u) => u.id !== userId));
  };

  const updateUserOverride = (userId: string, val: string) => {
    setSelectedUsers((prev) =>
      prev.map((u) =>
        u.id === userId
          ? {
              ...u,
              permission_override: val === "default" ? null : (val as SharePermission),
            }
          : u,
      ),
    );
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsedExpiry = fromDatetimeLocalValue(expiresAt);
      if (parsedExpiry.error) {
        throw new Error(`Expiration: ${parsedExpiry.error}`);
      }
      const parsedMaxDownloads = parseOptionalInt(maxDownloads);
      if (parsedMaxDownloads.error) {
        throw new Error(`Download limit: ${parsedMaxDownloads.error}`);
      }
      const parsedMaxUpload = parseOptionalGbToBytes(maxUploadGb);
      if (parsedMaxUpload.error) {
        throw new Error(`Total upload cap: ${parsedMaxUpload.error}`);
      }
      const parsedMaxFile = parseOptionalGbToBytes(maxFileSizeGb);
      if (parsedMaxFile.error) {
        throw new Error(`Max file size: ${parsedMaxFile.error}`);
      }

      if (mode === "users" && selectedUsers.length === 0) {
        throw new Error("Select at least one collaborator to share with.");
      }

      const usersPayload =
        mode === "users"
          ? selectedUsers.map((u) => ({
              user_id: u.id,
              permission_override: u.permission_override,
            }))
          : undefined;

      if (editShare) {
        const payload: UpdateShareInput = {
          permission,
          label: label.trim(),
          expires_at: parsedExpiry.value,
          users: usersPayload,
        };
        if (mode === "token") {
          payload.max_downloads = parsedMaxDownloads.value;
          if (allowsUpload) {
            if (parsedMaxUpload.value !== null) {
              payload.max_upload_bytes = parsedMaxUpload.value;
            } else if (
              editShare.max_upload_bytes !== null &&
              editShare.max_upload_bytes !== undefined
            ) {
              payload.max_upload_bytes = null;
            }
            if (parsedMaxFile.value !== null) {
              payload.max_file_size_bytes = parsedMaxFile.value;
            } else if (
              editShare.max_file_size_bytes !== null &&
              editShare.max_file_size_bytes !== undefined
            ) {
              payload.max_file_size_bytes = null;
            }
          }
          if (clearPasscode) {
            payload.passcode = "";
          } else if (passcode.trim()) {
            payload.passcode = passcode.trim();
          }
        }
        return api.updateShare(editShare.id, payload);
      }

      if (!target) {
        throw new Error("Item to share was not specified.");
      }

      return api.createShare({
        target_rel_path: target.relPath,
        mode,
        permission,
        passcode: mode === "token" && passcode.trim() ? passcode.trim() : undefined,
        expires_at: parsedExpiry.value,
        max_downloads: mode === "token" ? parsedMaxDownloads.value : null,
        max_upload_bytes: mode === "token" && allowsUpload ? parsedMaxUpload.value : null,
        max_file_size_bytes: mode === "token" && allowsUpload ? parsedMaxFile.value : null,
        label: label.trim(),
        users: usersPayload,
      });
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["shares"] });
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      onSaved?.(saved);
      if (isEditing) {
        toast.success("Sharing permissions updated.");
        onOpenChange(false);
      } else {
        setCreatedShare(saved);
        toast.success("Share link created.");
      }
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Failed to save share settings.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    saveMutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        title={isEditing ? `Manage access: "${targetName}"` : `Share "${targetName}"`}
        description="Invite collaborators, manage role permissions, or create a shareable link."
      >
        {createdShare ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="success">Link active</Badge>
                <Badge variant="neutral">
                  {createdShare.mode === "users" ? "Specific People" : "Anyone with link"}
                </Badge>
                <Badge variant="accent">
                  {SHARE_PERMISSION_LABELS[createdShare.permission]}
                </Badge>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <Input
                  readOnly
                  value={activeShareUrl}
                  aria-label="Share link URL"
                  className="font-mono text-xs bg-[var(--surface)]"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button variant="primary" onClick={handleCopyLink} className="shrink-0">
                  {copied ? (
                    <Check className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  {copied ? "Copied" : "Copy Link"}
                </Button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {isEditing && activeShareUrl && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 space-y-1.5">
                <Label htmlFor="existing-share-url" className="text-xs text-[var(--fg-muted)]">
                  Share link
                </Label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input
                    id="existing-share-url"
                    readOnly
                    value={activeShareUrl}
                    className="font-mono text-xs"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <Button variant="secondary" onClick={handleCopyLink} className="shrink-0">
                    {copied ? (
                      <Check className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Copy className="h-4 w-4" aria-hidden="true" />
                    )}
                    {copied ? "Copied" : "Copy Link"}
                  </Button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <span className="block text-sm font-medium text-[var(--fg)]">General access</span>
              {isEditing ? (
                <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--fg)]">
                  {mode === "users" ? (
                    <>
                      <Users className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                      <span>Specific people (Sign-in required)</span>
                    </>
                  ) : (
                    <>
                      <Globe className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
                      <span>Anyone with the link</span>
                    </>
                  )}
                </div>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="General access mode"
                  className="grid grid-cols-1 sm:grid-cols-2 gap-2"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === "users"}
                    onClick={() => {
                      setMode("users");
                      setFormError(null);
                    }}
                    className={cn(
                      "flex min-h-[52px] items-start gap-2.5 rounded-lg border p-3 text-left transition-colors",
                      mode === "users"
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--fg)]"
                        : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)]",
                    )}
                  >
                    <Users className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-[var(--fg)]">
                        Specific people
                      </span>
                      <span className="block text-xs text-[var(--fg-muted)]">
                        Workspace collaborators only
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === "token"}
                    onClick={() => {
                      setMode("token");
                      setFormError(null);
                    }}
                    className={cn(
                      "flex min-h-[52px] items-start gap-2.5 rounded-lg border p-3 text-left transition-colors",
                      mode === "token"
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--fg)]"
                        : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)]",
                    )}
                  >
                    <Link2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-[var(--fg)]">
                        Anyone with the link
                      </span>
                      <span className="block text-xs text-[var(--fg-muted)]">
                        Public link with optional limits
                      </span>
                    </span>
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="share-permission-select">Default role</Label>
              <Select
                id="share-permission-select"
                value={permission}
                onValueChange={(val) => setPermission(val as SharePermission)}
                options={permissionOptions}
              />
            </div>

            {mode === "users" && (
              <div className="space-y-2.5">
                <Label htmlFor="share-user-search">Add people</Label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--fg-muted)]"
                    aria-hidden="true"
                  />
                  <Input
                    id="share-user-search"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Search by name or username..."
                    className="pl-9"
                    autoComplete="off"
                  />
                </div>

                {userSearch.trim().length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]">
                    {userSearch.trim() !== debouncedQuery || directoryQuery.isLoading ? (
                      <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-[var(--fg-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        Searching users...
                      </div>
                    ) : directoryQuery.isError ? (
                      <p className="px-3 py-2.5 text-xs text-[var(--danger-soft-fg)]">
                        Failed to search users.
                      </p>
                    ) : filteredDirectory.length === 0 ? (
                      <p className="px-3 py-2.5 text-xs text-[var(--fg-muted)]">
                        No matching users found.
                      </p>
                    ) : (
                      <ul className="divide-y divide-[var(--border)]">
                        {filteredDirectory.map((entry) => (
                          <li key={entry.id}>
                            <button
                              type="button"
                              onClick={() => addUser(entry)}
                              className="flex w-full min-h-[44px] sm:min-h-[38px] items-center justify-between gap-2 px-3 text-left text-sm hover:bg-[var(--surface-elevated)]"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <Avatar
                                  displayName={entry.display_name}
                                  username={entry.username}
                                  size="sm"
                                />
                                <span className="truncate font-medium text-[var(--fg)]">
                                  {entry.display_name || entry.username}
                                </span>
                              </span>
                              <span className="shrink-0 font-mono text-xs text-[var(--fg-muted)]">
                                @{entry.username}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {selectedUsers.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-[var(--fg-muted)]">
                      <span className="font-medium text-[var(--fg)]">People with access</span>
                      <span className="tabular-nums">
                        {selectedUsers.length}{" "}
                        {selectedUsers.length === 1 ? "person" : "people"}
                      </span>
                    </div>
                    <ul className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                      {selectedUsers.map((entry) => (
                        <li
                          key={entry.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <Avatar
                              displayName={entry.display_name}
                              username={entry.username}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-[var(--fg)]">
                                {entry.display_name || entry.username}
                              </p>
                              <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                                @{entry.username}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Select
                              aria-label={`Role override for ${entry.display_name || entry.username}`}
                              value={entry.permission_override ?? "default"}
                              onValueChange={(val) => updateUserOverride(entry.id, val)}
                              options={OVERRIDE_OPTIONS}
                              className="w-32"
                            />
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Remove ${entry.display_name || entry.username}`}
                              onClick={() => removeUser(entry.id)}
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--fg-muted)]">
                    No collaborators added yet. Search above to grant access.
                  </p>
                )}
              </div>
            )}

            {mode === "token" && (
              <div className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="share-passcode-input">Passcode (optional)</Label>
                    {isEditing && editShare?.has_passcode && (
                      <Badge variant="warning">Active</Badge>
                    )}
                  </div>
                  {isEditing && editShare?.has_passcode && (
                    <div className="flex items-center justify-between gap-3 py-1">
                      <label
                        htmlFor="share-clear-passcode"
                        className="text-xs text-[var(--fg-muted)]"
                      >
                        Remove existing passcode
                      </label>
                      <Switch
                        id="share-clear-passcode"
                        checked={clearPasscode}
                        onCheckedChange={(checked) => {
                          setClearPasscode(checked);
                          if (checked) setPasscode("");
                        }}
                      />
                    </div>
                  )}
                  <Input
                    id="share-passcode-input"
                    type="password"
                    value={passcode}
                    disabled={clearPasscode}
                    onChange={(e) => setPasscode(e.target.value)}
                    placeholder={
                      isEditing && editShare?.has_passcode
                        ? "Leave blank to keep existing passcode"
                        : "Add an optional access passcode"
                    }
                    autoComplete="new-password"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="share-expiry-input">Expiration</Label>
                      {expiresAt && (
                        <button
                          type="button"
                          onClick={() => setExpiresAt("")}
                          className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <Input
                      id="share-expiry-input"
                      type="datetime-local"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="share-max-downloads">Download limit</Label>
                    <Input
                      id="share-max-downloads"
                      type="number"
                      min={0}
                      step={1}
                      value={maxDownloads}
                      onChange={(e) => setMaxDownloads(e.target.value)}
                      placeholder="Unlimited"
                    />
                  </div>
                </div>

                {allowsUpload && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div className="space-y-1.5">
                      <Label htmlFor="share-max-upload-gb">Total upload cap (GB)</Label>
                      <Input
                        id="share-max-upload-gb"
                        type="number"
                        min={0}
                        step="any"
                        value={maxUploadGb}
                        onChange={(e) => setMaxUploadGb(e.target.value)}
                        placeholder="Server default"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="share-max-file-gb">Max file size (GB)</Label>
                      <Input
                        id="share-max-file-gb"
                        type="number"
                        min={0}
                        step="any"
                        value={maxFileSizeGb}
                        onChange={(e) => setMaxFileSizeGb(e.target.value)}
                        placeholder="Server default"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="share-label-input">Note / label (optional)</Label>
              <Input
                id="share-label-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Design review assets"
                maxLength={120}
              />
            </div>

            {formError && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {formError}
              </p>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <Button
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={saveMutation.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={saveMutation.isPending}>
                {saveMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                {isEditing ? "Save Changes" : mode === "token" ? "Create Link" : "Share"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
