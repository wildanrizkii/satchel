import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Laptop, Loader2, LogOut } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import type { AuthSession, UserPreferences } from "../../types";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { PasswordInput } from "../ui/PasswordInput";
import { Select, type SelectOption } from "../ui/Select";
import { Skeleton } from "../ui/Skeleton";
import { ErrorState, InlineAlert } from "../ui/StateBlock";
import { Switch } from "../ui/Switch";

const LANGUAGE_OPTIONS: SelectOption[] = [
  { value: "English (US)", label: "English (US)" },
  { value: "English (UK)", label: "English (UK)" },
  { value: "Bahasa Indonesia", label: "Bahasa Indonesia" },
];

const TIMEZONE_OPTIONS: SelectOption[] = [
  { value: "UTC", label: "(UTC+00:00) Coordinated Universal Time" },
  { value: "UTC-08:00", label: "(UTC-08:00) Pacific Time" },
  { value: "UTC-05:00", label: "(UTC-05:00) Eastern Time" },
  { value: "UTC+07:00", label: "(UTC+07:00) Western Indonesian Time" },
  { value: "UTC+08:00", label: "(UTC+08:00) Singapore Standard Time" },
];

const DEFAULT_PREFS: UserPreferences = {
  workspace_name: "Satchel",
  job_role: "",
  language: "English (US)",
  timezone: "UTC",
  auto_sync: true,
  show_file_extensions: true,
  show_suggested_files: true,
  notify_comments: true,
  notify_shares: true,
  notify_storage_alerts: true,
};

function formatUserAgentSummary(ua: string): string {
  const s = ua || "";
  let browser = "Browser";
  if (/Edg\//.test(s)) browser = "Edge";
  else if (/Chrome\//.test(s) && !/Chromium/.test(s)) browser = "Chrome";
  else if (/Firefox\//.test(s)) browser = "Firefox";
  else if (/Safari\//.test(s)) browser = "Safari";
  let os = "";
  if (/Windows/.test(s)) os = "Windows";
  else if (/Android/.test(s)) os = "Android";
  else if (/iPhone|iPad/.test(s)) os = "iOS";
  else if (/Mac OS X/.test(s)) os = "macOS";
  else if (/Linux/.test(s)) os = "Linux";
  return os ? `${browser} on ${os}` : browser;
}

export interface SettingsViewProps {
  session: AuthSession;
  onLogout: () => void;
}

export function SettingsView({ session, onLogout }: SettingsViewProps) {
  const queryClient = useQueryClient();
  const { user } = session;

  const [displayName, setDisplayName] = useState(user.display_name);
  const [username, setUsername] = useState(user.username);
  const [email, setEmail] = useState(user.email ?? "");
  const [profilePassword, setProfilePassword] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);

  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFS);
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [confirmSignOutAll, setConfirmSignOutAll] = useState(false);

  const prefsQuery = useQuery({
    queryKey: ["auth", "preferences"],
    queryFn: ({ signal }) => api.getPreferences(signal),
  });

  const sessionsQuery = useQuery({
    queryKey: ["auth", "sessions"],
    queryFn: ({ signal }) => api.listSessions(signal),
  });

  useEffect(() => {
    setDisplayName(user.display_name);
    setUsername(user.username);
    setEmail(user.email ?? "");
  }, [user.display_name, user.username, user.email]);

  useEffect(() => {
    if (prefsQuery.data && !prefsLoaded) {
      setPrefs(prefsQuery.data);
      setPrefsLoaded(true);
    }
  }, [prefsLoaded, prefsQuery.data]);

  const usernameChanged = username.trim() !== user.username;
  const emailChanged = email.trim().toLowerCase() !== (user.email ?? "").trim().toLowerCase();
  const displayNameChanged = displayName.trim() !== user.display_name;
  const requiresProfilePassword = usernameChanged || emailChanged;
  const hasProfileChanges = displayNameChanged || usernameChanged || emailChanged;

  const saveAllMutation = useMutation({
    mutationFn: async () => {
      if (hasProfileChanges) {
        if (!displayName.trim()) {
          throw new Error("Full name is required.");
        }
        if (!username.trim() || /\s/.test(username.trim()) || username.includes("@")) {
          throw new Error("Username cannot contain spaces or @.");
        }
        if (requiresProfilePassword && !profilePassword) {
          throw new Error("Enter your current password to change username or email.");
        }
        const updated = await api.updateProfile({
          display_name: displayName.trim(),
          username: username.trim(),
          email: email.trim().toLowerCase(),
          current_password: requiresProfilePassword ? profilePassword : undefined,
        });
        queryClient.setQueryData(["auth", "me"], updated);
      }

      const savedPrefs = await api.updatePreferences(prefs);
      queryClient.setQueryData(["auth", "preferences"], savedPrefs);
      return savedPrefs;
    },
    onSuccess: () => {
      setProfilePassword("");
      setProfileError(null);
      toast.success("Settings saved.");
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 403) {
        setProfileError("Current password is incorrect.");
      } else {
        setProfileError(err instanceof Error ? err.message : "Failed to save settings.");
      }
    },
  });

  const passwordMutation = useMutation({
    mutationFn: () =>
      api.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      }),
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordError(null);
      void queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
      toast.success("Password updated. Other devices have been signed out.");
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 403) {
        setPasswordError("Current password is incorrect.");
      } else {
        setPasswordError(err instanceof Error ? err.message : "Failed to update password.");
      }
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: (id: string) => api.revokeSession(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
      toast.success("Device session revoked.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to revoke session.");
    },
  });

  const revokeOthersMutation = useMutation({
    mutationFn: () => api.revokeOtherSessions(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
      toast.success(
        res.removed > 0
          ? `Signed out ${res.removed} other ${res.removed === 1 ? "device" : "devices"}.`
          : "No other active devices.",
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to sign out other devices.");
    },
  });

  const handlePasswordSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasswordError(null);
    if (!currentPassword) {
      setPasswordError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Password confirmation does not match.");
      return;
    }
    passwordMutation.mutate();
  };

  const sessions = sessionsQuery.data?.sessions ?? [];
  const otherSessionCount = sessions.filter((s) => !s.current).length;

  return (
    <div className="w-full space-y-6 view-enter">
      <PageHeader
        title="Settings & Preferences"
        description="Manage your account identity, workspace behavior, notifications, and security."
        actions={
          <Button
            variant="primary"
            size="md"
            disabled={saveAllMutation.isPending}
            onClick={() => saveAllMutation.mutate()}
          >
            {saveAllMutation.isPending && (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            )}
            Save Changes
          </Button>
        }
      />

      {/* Account Profile */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-5">
        <div className="border-b border-[var(--border)] pb-4">
          <h2 className="text-base font-semibold text-[var(--fg)]">Account Profile</h2>
          <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
            Your public identity shown to teammates on shared files and comments.
          </p>
        </div>

        <div className="flex items-center gap-3.5">
          <Avatar displayName={displayName || user.username} username={user.username} size="lg" />
          <div>
            <p className="text-sm font-semibold text-[var(--fg)]">
              {displayName || user.username}
            </p>
            <p className="text-xs text-[var(--fg-muted)]">
              @{username} · {user.role === "admin" ? "Workspace Admin" : "Workspace Member"}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="settings-full-name">Full name</Label>
            <Input
              id="settings-full-name"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (profileError) setProfileError(null);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-email">Email address</Label>
            <Input
              id="settings-email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (profileError) setProfileError(null);
              }}
              placeholder="name@company.com"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-username">Username</Label>
            <Input
              id="settings-username"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                if (profileError) setProfileError(null);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settings-role">Role</Label>
            <Input
              id="settings-role"
              value={prefs.job_role}
              onChange={(e) => setPrefs((p) => ({ ...p, job_role: e.target.value }))}
              placeholder="e.g. Lead Product Designer"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="settings-workspace">Workspace</Label>
            <Input
              id="settings-workspace"
              value={prefs.workspace_name}
              onChange={(e) => setPrefs((p) => ({ ...p, workspace_name: e.target.value }))}
              placeholder="Satchel"
            />
          </div>
        </div>

        {requiresProfilePassword && (
          <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4">
            <Label htmlFor="settings-profile-password">Confirm current password</Label>
            <p className="text-xs text-[var(--fg-muted)]">
              Required when updating your login username or email address.
            </p>
            <PasswordInput
              id="settings-profile-password"
              value={profilePassword}
              onChange={(e) => setProfilePassword(e.target.value)}
              autoComplete="current-password"
            />
          </div>
        )}

        {profileError && <InlineAlert>{profileError}</InlineAlert>}
      </section>

      {/* Workspace Preferences */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-5">
        <div className="border-b border-[var(--border)] pb-4">
          <h2 className="text-base font-semibold text-[var(--fg)]">Workspace Preferences</h2>
          <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
            Customize regional formatting, file syncing, and dashboard display defaults.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="settings-language">Language</Label>
            <Select
              id="settings-language"
              value={prefs.language}
              onValueChange={(value) => setPrefs((p) => ({ ...p, language: value }))}
              options={LANGUAGE_OPTIONS}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="settings-timezone">Time zone</Label>
            <Select
              id="settings-timezone"
              value={prefs.timezone}
              onValueChange={(value) => setPrefs((p) => ({ ...p, timezone: value }))}
              options={TIMEZONE_OPTIONS}
            />
          </div>
        </div>

        <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
          <div className="flex items-center justify-between gap-4 py-3.5">
            <label htmlFor="pref-auto-sync" className="cursor-pointer">
              <span className="block text-sm font-medium text-[var(--fg)]">
                Auto-sync desktop folders
              </span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Automatically back up Desktop and Documents folders in the background.
              </span>
            </label>
            <Switch
              id="pref-auto-sync"
              checked={prefs.auto_sync}
              onCheckedChange={(checked) => setPrefs((p) => ({ ...p, auto_sync: checked }))}
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3.5">
            <label htmlFor="pref-show-ext" className="cursor-pointer">
              <span className="block text-sm font-medium text-[var(--fg)]">
                Show file extensions
              </span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Display format extensions (.JPG, .PDF, .ZIP) alongside file names.
              </span>
            </label>
            <Switch
              id="pref-show-ext"
              checked={prefs.show_file_extensions}
              onCheckedChange={(checked) =>
                setPrefs((p) => ({ ...p, show_file_extensions: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3.5">
            <label htmlFor="pref-show-suggested" className="cursor-pointer">
              <span className="block text-sm font-medium text-[var(--fg)]">
                Suggested files on dashboard
              </span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Highlight recently opened or priority files at the top of All Files.
              </span>
            </label>
            <Switch
              id="pref-show-suggested"
              checked={prefs.show_suggested_files}
              onCheckedChange={(checked) =>
                setPrefs((p) => ({ ...p, show_suggested_files: checked }))
              }
            />
          </div>
        </div>
      </section>

      {/* Notifications */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-4">
        <div className="border-b border-[var(--border)] pb-4">
          <h2 className="text-base font-semibold text-[var(--fg)]">Notifications</h2>
          <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
            Choose which workspace updates appear in your activity alerts.
          </p>
        </div>

        <div className="divide-y divide-[var(--border)]">
          <div className="flex items-center justify-between gap-4 py-3.5">
            <label htmlFor="pref-notify-comments" className="cursor-pointer">
              <span className="block text-sm font-medium text-[var(--fg)]">
                Comments and @mentions
              </span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Notify me immediately when a teammate comments on my files.
              </span>
            </label>
            <Switch
              id="pref-notify-comments"
              checked={prefs.notify_comments}
              onCheckedChange={(checked) =>
                setPrefs((p) => ({ ...p, notify_comments: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3.5">
            <label htmlFor="pref-notify-shares" className="cursor-pointer">
              <span className="block text-sm font-medium text-[var(--fg)]">
                Shared file activity
              </span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Receive updates when collaborators share or modify shared folders.
              </span>
            </label>
            <Switch
              id="pref-notify-shares"
              checked={prefs.notify_shares}
              onCheckedChange={(checked) =>
                setPrefs((p) => ({ ...p, notify_shares: checked }))
              }
            />
          </div>

          <div className="flex items-center justify-between gap-4 py-3.5">
            <label htmlFor="pref-notify-storage" className="cursor-pointer">
              <span className="block text-sm font-medium text-[var(--fg)]">
                Storage threshold alerts
              </span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Warn me when workspace storage reaches 85% capacity.
              </span>
            </label>
            <Switch
              id="pref-notify-storage"
              checked={prefs.notify_storage_alerts}
              onCheckedChange={(checked) =>
                setPrefs((p) => ({ ...p, notify_storage_alerts: checked }))
              }
            />
          </div>
        </div>
      </section>

      {/* Security & Account (No 2FA) */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-6">
        <div className="border-b border-[var(--border)] pb-4">
          <h2 className="text-base font-semibold text-[var(--fg)]">Security & Account</h2>
          <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
            Update your password, manage active device sessions, or sign out everywhere.
          </p>
        </div>

        <form onSubmit={handlePasswordSubmit} className="space-y-4" noValidate>
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
            <KeyRound className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
            <span>Change Password</span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sec-current-pw">Current password</Label>
              <PasswordInput
                id="sec-current-pw"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                autoComplete="current-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sec-new-pw">New password</Label>
              <PasswordInput
                id="sec-new-pw"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sec-confirm-pw">Confirm new password</Label>
              <PasswordInput
                id="sec-confirm-pw"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
              />
            </div>
          </div>

          {passwordError && <InlineAlert>{passwordError}</InlineAlert>}

          <div>
            <Button
              type="submit"
              variant="secondary"
              size="md"
              disabled={passwordMutation.isPending}
            >
              {passwordMutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Update Password
            </Button>
          </div>
        </form>

        <div className="space-y-3 border-t border-[var(--border)] pt-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fg)]">
              <Laptop className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
              <span>Active Sessions</span>
            </div>
            {otherSessionCount > 0 && (
              <Button
                variant="secondary"
                size="sm"
                disabled={revokeOthersMutation.isPending}
                onClick={() => revokeOthersMutation.mutate()}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign out other devices
              </Button>
            )}
          </div>

          {sessionsQuery.isLoading ? (
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg)]">
              <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1.5">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-3 w-56" />
                </div>
                <Skeleton className="h-7 w-16 rounded-lg" />
              </div>
            </div>
          ) : sessionsQuery.isError ? (
            <ErrorState
              message="Failed to load active sessions."
              onRetry={() => void sessionsQuery.refetch()}
            />
          ) : (
            <ul className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg)]">
              {sessions.map((s) => (
                <li
                  key={s.id}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-[var(--fg)]">
                        {formatUserAgentSummary(s.user_agent)}
                      </span>
                      {s.current && <Badge variant="success">This device</Badge>}
                    </div>
                    <p className="text-xs tabular-nums text-[var(--fg-muted)]">
                      IP: <span className="font-mono">{s.ip || "-"}</span> · Last active{" "}
                      {formatDateTime(s.last_seen_at)}
                    </p>
                  </div>
                  {!s.current && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={revokeSessionMutation.isPending}
                      onClick={() => revokeSessionMutation.mutate(s.id)}
                      className="self-start sm:self-auto text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                    >
                      Revoke
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Danger Zone */}
        <div className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)]/50 p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-[var(--danger-soft-fg)]">Danger Zone</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-muted)]">
              Revoke all other sessions and sign out of this Satchel account immediately.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="self-start sm:self-auto border-[var(--danger)]/40 text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)] shrink-0"
            onClick={() => setConfirmSignOutAll(true)}
          >
            Sign Out Everywhere
          </Button>
        </div>
      </section>

      <Dialog open={confirmSignOutAll} onOpenChange={setConfirmSignOutAll}>
        <DialogContent
          size="sm"
          title="Sign out of all devices?"
          description="Every active session across all devices will be ended and you will be returned to the sign-in screen."
        >
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmSignOutAll(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                try {
                  await api.revokeOtherSessions();
                } catch {
                  // Continue signing out current session even if revoking others fails.
                }
                setConfirmSignOutAll(false);
                onLogout();
              }}
            >
              Sign Out Everywhere
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
