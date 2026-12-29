import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, KeyRound, Laptop, LogOut, Mail, User as UserIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import type { AuthSession } from "../../types";
import { Avatar } from "../ui/Avatar";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input, Label } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { PasswordInput } from "../ui/PasswordInput";
import { Skeleton } from "../ui/Skeleton";
import { ErrorState, InlineAlert } from "../ui/StateBlock";

interface ProfileViewProps {
  session: AuthSession;
  onNavigate: (path: string) => void;
}

type ProfileFieldErrors = {
  displayName?: string;
  username?: string;
  email?: string;
  currentPassword?: string;
};

type PasswordFieldErrors = {
  currentPassword?: string;
  newPassword?: string;
  confirmPassword?: string;
};

function validateDisplayName(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return "Nama tampilan wajib diisi.";
  if (trimmed.length > 128) return "Nama tampilan maksimal 128 karakter.";
  return undefined;
}

function validateUsername(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return "Username wajib diisi.";
  if (trimmed.length > 64) return "Username maksimal 64 karakter.";
  if (trimmed.includes("@")) return "Username tidak boleh mengandung karakter @.";
  if (/\s/.test(trimmed)) return "Username tidak boleh mengandung spasi.";
  return undefined;
}

function validateEmail(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 254) return "Email maksimal 254 karakter.";
  if (/\s/.test(trimmed)) return "Email tidak boleh mengandung spasi.";
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at >= trimmed.length - 1 || trimmed.indexOf("@") !== at) {
    return "Masukkan alamat email yang valid (contoh: nama@domain.com).";
  }
  const domain = trimmed.slice(at + 1);
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) {
    return "Masukkan alamat email yang valid (contoh: nama@domain.com).";
  }
  return undefined;
}

function mapProfileServerError(err: unknown): string {
  if (err instanceof ApiError) {
    const msg = err.message.toLowerCase();
    if (err.status === 403) return "Kata sandi saat ini salah.";
    if (err.status === 429) return "Terlalu banyak percobaan kata sandi. Coba lagi beberapa saat.";
    if (err.status === 409) {
      if (msg.includes("email")) return "Alamat email tersebut sudah digunakan akun lain.";
      return "Username tersebut sudah digunakan akun lain.";
    }
    if (msg.includes("invalid email")) return "Format email tidak valid.";
    if (msg.includes("cannot contain @")) return "Username tidak boleh mengandung karakter @.";
    if (msg.includes("whitespace")) return "Username tidak boleh mengandung spasi.";
    if (msg.includes("at least 8")) return "Kata sandi baru minimal 8 karakter.";
    return err.message;
  }
  return "Tidak dapat terhubung ke server.";
}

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
  return os ? `${browser} di ${os}` : browser;
}

function ActiveSessionsSection() {
  const queryClient = useQueryClient();
  const sessionsQuery = useQuery({
    queryKey: ["auth", "sessions"],
    queryFn: ({ signal }) => api.listSessions(signal),
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.revokeSession(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
      toast.success("Sesi perangkat berhasil dikeluarkan.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal mengeluarkan sesi.");
    },
  });

  const revokeOthersMutation = useMutation({
    mutationFn: () => api.revokeOtherSessions(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] });
      toast.success(
        res.removed > 0
          ? `${res.removed} perangkat lain berhasil dikeluarkan.`
          : "Tidak ada perangkat lain yang aktif.",
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal mengeluarkan perangkat lain.");
    },
  });

  const sessions = sessionsQuery.data?.sessions ?? [];
  const otherCount = sessions.filter((s) => !s.current).length;

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
      <div className="flex flex-col gap-3 pb-4 border-b border-[var(--border)] sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <Laptop className="mt-0.5 h-5 w-5 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-[var(--fg)]">Sesi Aktif</h2>
            <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
              Kelola perangkat yang saat ini masuk ke akun Anda.
            </p>
          </div>
        </div>
        {otherCount > 0 && (
          <Button
            variant="secondary"
            size="sm"
            disabled={revokeOthersMutation.isPending}
            onClick={() => revokeOthersMutation.mutate()}
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            Keluarkan semua perangkat lain
          </Button>
        )}
      </div>

      <div className="mt-4">
        {sessionsQuery.isLoading ? (
          <div className="space-y-2.5">
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : sessionsQuery.isError ? (
          <ErrorState
            message={
              sessionsQuery.error instanceof Error
                ? sessionsQuery.error.message
                : "Gagal memuat daftar sesi."
            }
            onRetry={() => void sessionsQuery.refetch()}
          />
        ) : (
          <ul className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
            {sessions.map((s) => (
              <li
                key={s.id}
                className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[var(--fg)]">
                      {formatUserAgentSummary(s.user_agent)}
                    </span>
                    {s.current && <Badge variant="success">Perangkat ini</Badge>}
                  </div>
                  <p className="text-xs tabular-nums text-[var(--fg-muted)]">
                    IP: <span className="font-mono">{s.ip || "-"}</span> • Aktif terakhir:{" "}
                    {formatDateTime(s.last_seen_at)}
                  </p>
                </div>
                {!s.current && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={revokeMutation.isPending}
                    onClick={() => revokeMutation.mutate(s.id)}
                    className="self-start sm:self-auto text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)]"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    Keluar
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function ProfileView({ session, onNavigate }: ProfileViewProps) {
  const queryClient = useQueryClient();
  const { user, effective_quota_bytes: effectiveQuotaBytes } = session;

  const [displayName, setDisplayName] = useState(user.display_name);
  const [username, setUsername] = useState(user.username);
  const [email, setEmail] = useState(user.email ?? "");
  const [profilePassword, setProfilePassword] = useState("");
  const [showProfilePassword, setShowProfilePassword] = useState(false);
  const [profileErrors, setProfileErrors] = useState<ProfileFieldErrors>({});
  const [profileFormError, setProfileFormError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordErrors, setPasswordErrors] = useState<PasswordFieldErrors>({});
  const [passwordFormError, setPasswordFormError] = useState<string | null>(null);

  const displayNameRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const profilePasswordRef = useRef<HTMLInputElement>(null);
  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDisplayName(user.display_name);
    setUsername(user.username);
    setEmail(user.email ?? "");
  }, [user.display_name, user.username, user.email]);

  const usernameChanged = username.trim() !== user.username;
  const emailChanged = email.trim().toLowerCase() !== (user.email ?? "").trim().toLowerCase();
  const displayNameChanged = displayName.trim() !== user.display_name;
  const requiresProfilePassword = usernameChanged || emailChanged;
  const hasProfileChanges = displayNameChanged || usernameChanged || emailChanged;

  const profileMutation = useMutation({
    mutationFn: api.updateProfile,
    onSuccess: (updatedSession) => {
      queryClient.setQueryData(["auth", "me"], updatedSession);
      setProfilePassword("");
      setProfileErrors({});
      setProfileFormError(null);
      toast.success("Profil berhasil diperbarui.");
    },
    onError: (err) => {
      setProfileFormError(mapProfileServerError(err));
    },
  });

  const passwordMutation = useMutation({
    mutationFn: api.changePassword,
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordErrors({});
      setPasswordFormError(null);
      toast.success("Kata sandi berhasil diperbarui. Perangkat lain telah dikeluarkan.");
    },
    onError: (err) => {
      setPasswordFormError(mapProfileServerError(err));
    },
  });

  const handleProfileSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProfileFormError(null);

    const nextErrors: ProfileFieldErrors = {
      displayName: validateDisplayName(displayName),
      username: validateUsername(username),
      email: validateEmail(email),
    };
    if (requiresProfilePassword && !profilePassword) {
      nextErrors.currentPassword = "Masukkan kata sandi saat ini untuk mengubah username atau email.";
    }
    setProfileErrors(nextErrors);

    if (nextErrors.displayName) {
      displayNameRef.current?.focus();
      return;
    }
    if (nextErrors.username) {
      usernameRef.current?.focus();
      return;
    }
    if (nextErrors.email) {
      emailRef.current?.focus();
      return;
    }
    if (nextErrors.currentPassword) {
      profilePasswordRef.current?.focus();
      return;
    }
    if (!hasProfileChanges) {
      toast.info("Tidak ada perubahan untuk disimpan.");
      return;
    }

    profileMutation.mutate({
      display_name: displayName.trim(),
      username: username.trim(),
      email: email.trim().toLowerCase(),
      current_password: requiresProfilePassword ? profilePassword : undefined,
    });
  };

  const handlePasswordSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasswordFormError(null);

    const nextErrors: PasswordFieldErrors = {};
    if (!currentPassword) {
      nextErrors.currentPassword = "Masukkan kata sandi saat ini.";
    }
    if (newPassword.length < 8) {
      nextErrors.newPassword = "Kata sandi baru minimal 8 karakter.";
    }
    if (!confirmPassword) {
      nextErrors.confirmPassword = "Ulangi kata sandi baru untuk konfirmasi.";
    } else if (confirmPassword !== newPassword) {
      nextErrors.confirmPassword = "Konfirmasi kata sandi tidak cocok.";
    }
    setPasswordErrors(nextErrors);

    if (nextErrors.currentPassword) {
      currentPasswordRef.current?.focus();
      return;
    }
    if (nextErrors.newPassword) {
      newPasswordRef.current?.focus();
      return;
    }
    if (nextErrors.confirmPassword) {
      confirmPasswordRef.current?.focus();
      return;
    }

    passwordMutation.mutate({
      current_password: currentPassword,
      new_password: newPassword,
    });
  };

  const storageLabel =
    effectiveQuotaBytes > 0
      ? `${formatBytes(user.used_bytes)} dari ${formatBytes(effectiveQuotaBytes)}`
      : effectiveQuotaBytes === 0
        ? `${formatBytes(user.used_bytes)} (hanya baca)`
        : `${formatBytes(user.used_bytes)} (tanpa batas)`;

  const displayNameDescribedBy = profileErrors.displayName ? "profile-display-name-error" : undefined;
  const usernameDescribedBy = [
    "profile-username-hint",
    profileErrors.username ? "profile-username-error" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const emailDescribedBy = [
    "profile-email-hint",
    profileErrors.email ? "profile-email-error" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const profilePasswordDescribedBy = [
    "profile-password-hint",
    profileErrors.currentPassword ? "profile-password-error" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const newPasswordDescribedBy = [
    "password-new-hint",
    passwordErrors.newPassword ? "password-new-error" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const confirmPasswordDescribedBy = [
    "password-confirm-hint",
    passwordErrors.confirmPassword ? "password-confirm-error" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="w-full space-y-6 view-enter">
      <PageHeader
        title="Kelola Profil"
        description="Perbarui identitas login dan kata sandi akun Anda."
        actions={
          <Button variant="ghost" size="md" onClick={() => onNavigate("/")}>
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Kembali ke Drive</span>
          </Button>
        }
      />

      <section
        aria-label="Ringkasan akun"
        className="flex flex-col gap-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex min-w-0 items-center gap-3.5">
          <Avatar displayName={user.display_name} username={user.username} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-base font-semibold text-[var(--fg)]">
                {user.display_name || user.username}
              </p>
              <Badge variant={user.role === "admin" ? "accent" : "neutral"}>
                {user.role === "admin" ? "Admin" : "Pengguna"}
              </Badge>
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-[var(--fg-muted)]">
              @{user.username}
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[var(--fg-muted)]">
              <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{user.email || "Email belum diatur"}</span>
            </p>
          </div>
        </div>
        <div className="border-t border-[var(--border)] pt-3 sm:border-t-0 sm:pt-0 sm:text-right">
          <p className="text-xs text-[var(--fg-muted)]">Penyimpanan terpakai</p>
          <p className="mt-0.5 text-sm font-medium tabular-nums text-[var(--fg)]">{storageLabel}</p>
        </div>
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <div className="flex items-start gap-3 pb-4 border-b border-[var(--border)]">
          <UserIcon className="mt-0.5 h-5 w-5 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
          <div>
            <h2 id="profile-info-heading" className="text-base font-semibold text-[var(--fg)]">
              Informasi Profil
            </h2>
            <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
              Email bersifat privat dan tidak ditampilkan ke pengguna lain. Jika diisi, Anda dapat masuk memakai username atau email.
            </p>
          </div>
        </div>

        <form
          aria-labelledby="profile-info-heading"
          onSubmit={handleProfileSubmit}
          className="mt-5 space-y-4"
          noValidate
        >
          <div className="space-y-1.5">
            <Label htmlFor="profile-display-name">Nama tampilan</Label>
            <Input
              ref={displayNameRef}
              id="profile-display-name"
              name="display_name"
              type="text"
              autoComplete="name"
              enterKeyHint="next"
              required
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (profileErrors.displayName) {
                  setProfileErrors((prev) => ({ ...prev, displayName: undefined }));
                }
                if (profileFormError) setProfileFormError(null);
              }}
              onBlur={() => {
                if (displayName !== user.display_name) {
                  setProfileErrors((prev) => ({
                    ...prev,
                    displayName: validateDisplayName(displayName),
                  }));
                }
              }}
              disabled={profileMutation.isPending}
              hasError={Boolean(profileErrors.displayName)}
              aria-describedby={displayNameDescribedBy}
              className="text-base sm:text-sm"
            />
            {profileErrors.displayName && (
              <p id="profile-display-name-error" className="text-xs text-[var(--danger-soft-fg)]">
                {profileErrors.displayName}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="profile-username">Username</Label>
              <p id="profile-username-hint" className="text-xs text-[var(--fg-muted)]">
                Maks. 64 karakter, tanpa spasi atau simbol @.
              </p>
              <Input
                ref={usernameRef}
                id="profile-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="next"
                required
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  if (profileErrors.username) {
                    setProfileErrors((prev) => ({ ...prev, username: undefined }));
                  }
                  if (profileFormError) setProfileFormError(null);
                }}
                onBlur={() => {
                  if (username !== user.username) {
                    setProfileErrors((prev) => ({
                      ...prev,
                      username: validateUsername(username),
                    }));
                  }
                }}
                disabled={profileMutation.isPending}
                hasError={Boolean(profileErrors.username)}
                aria-describedby={usernameDescribedBy}
                className="text-base sm:text-sm"
              />
              {profileErrors.username && (
                <p id="profile-username-error" className="text-xs text-[var(--danger-soft-fg)]">
                  {profileErrors.username}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="profile-email">Email (opsional)</Label>
              <p id="profile-email-hint" className="text-xs text-[var(--fg-muted)]">
                Harus unik; kosongkan untuk menghapus email.
              </p>
              <Input
                ref={emailRef}
                id="profile-email"
                name="email"
                type="email"
                autoComplete="email"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint={requiresProfilePassword ? "next" : "done"}
                placeholder="nama@domain.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (profileErrors.email) {
                    setProfileErrors((prev) => ({ ...prev, email: undefined }));
                  }
                  if (profileFormError) setProfileFormError(null);
                }}
                onBlur={() => {
                  if (email !== (user.email ?? "")) {
                    setProfileErrors((prev) => ({
                      ...prev,
                      email: validateEmail(email),
                    }));
                  }
                }}
                disabled={profileMutation.isPending}
                hasError={Boolean(profileErrors.email)}
                aria-describedby={emailDescribedBy}
                className="text-base sm:text-sm"
              />
              {profileErrors.email && (
                <p id="profile-email-error" className="text-xs text-[var(--danger-soft-fg)]">
                  {profileErrors.email}
                </p>
              )}
            </div>
          </div>

          {requiresProfilePassword && (
            <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-4">
              <Label htmlFor="profile-current-password">Konfirmasi kata sandi saat ini</Label>
              <p id="profile-password-hint" className="text-xs text-[var(--fg-muted)]">
                Wajib diisi karena Anda mengubah username atau email login.
              </p>
              <PasswordInput
                ref={profilePasswordRef}
                id="profile-current-password"
                name="profile_current_password"
                autoComplete="current-password"
                enterKeyHint="done"
                value={profilePassword}
                onChange={(e) => {
                  setProfilePassword(e.target.value);
                  if (profileErrors.currentPassword) {
                    setProfileErrors((prev) => ({ ...prev, currentPassword: undefined }));
                  }
                  if (profileFormError) setProfileFormError(null);
                }}
                disabled={profileMutation.isPending}
                hasError={Boolean(profileErrors.currentPassword)}
                aria-describedby={profilePasswordDescribedBy}
                show={showProfilePassword}
                onToggleShow={() => setShowProfilePassword((prev) => !prev)}
              />
              {profileErrors.currentPassword && (
                <p id="profile-password-error" className="text-xs text-[var(--danger-soft-fg)]">
                  {profileErrors.currentPassword}
                </p>
              )}
            </div>
          )}

          {profileFormError && <InlineAlert>{profileFormError}</InlineAlert>}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={profileMutation.isPending}
            >
              {profileMutation.isPending ? "Menyimpan..." : "Simpan profil"}
            </Button>
            {hasProfileChanges && (
              <Button
                type="button"
                variant="ghost"
                size="md"
                disabled={profileMutation.isPending}
                onClick={() => {
                  setDisplayName(user.display_name);
                  setUsername(user.username);
                  setEmail(user.email ?? "");
                  setProfilePassword("");
                  setProfileErrors({});
                  setProfileFormError(null);
                }}
              >
                Batal
              </Button>
            )}
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <div className="flex items-start gap-3 pb-4 border-b border-[var(--border)]">
          <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-[var(--fg-muted)]" aria-hidden="true" />
          <div>
            <h2 id="password-change-heading" className="text-base font-semibold text-[var(--fg)]">
              Ubah Kata Sandi
            </h2>
            <p className="mt-0.5 text-sm text-[var(--fg-muted)]">
              Sesi di perangkat lain akan otomatis dikeluarkan setelah kata sandi berubah. Perangkat ini tetap masuk.
            </p>
          </div>
        </div>

        <form
          aria-labelledby="password-change-heading"
          onSubmit={handlePasswordSubmit}
          className="mt-5 space-y-4"
          noValidate
        >
          <div className="space-y-1.5">
            <Label htmlFor="password-current">Kata sandi saat ini</Label>
            <PasswordInput
              ref={currentPasswordRef}
              id="password-current"
              name="current_password"
              autoComplete="current-password"
              enterKeyHint="next"
              value={currentPassword}
              onChange={(e) => {
                setCurrentPassword(e.target.value);
                if (passwordErrors.currentPassword) {
                  setPasswordErrors((prev) => ({ ...prev, currentPassword: undefined }));
                }
                if (passwordFormError) setPasswordFormError(null);
              }}
              disabled={passwordMutation.isPending}
              hasError={Boolean(passwordErrors.currentPassword)}
              aria-describedby={passwordErrors.currentPassword ? "password-current-error" : undefined}
              show={showCurrentPassword}
              onToggleShow={() => setShowCurrentPassword((prev) => !prev)}
            />
            {passwordErrors.currentPassword && (
              <p id="password-current-error" className="text-xs text-[var(--danger-soft-fg)]">
                {passwordErrors.currentPassword}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="password-new">Kata sandi baru</Label>
              <p id="password-new-hint" className="text-xs text-[var(--fg-muted)]">
                Minimal 8 karakter.
              </p>
              <PasswordInput
                ref={newPasswordRef}
                id="password-new"
                name="new_password"
                autoComplete="new-password"
                enterKeyHint="next"
                value={newPassword}
                onChange={(e) => {
                  const v = e.target.value;
                  setNewPassword(v);
                  if (passwordErrors.newPassword) {
                    setPasswordErrors((prev) => ({ ...prev, newPassword: undefined }));
                  }
                  if (passwordErrors.confirmPassword && v === confirmPassword) {
                    setPasswordErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                  }
                  if (passwordFormError) setPasswordFormError(null);
                }}
                onBlur={() => {
                  if (newPassword && newPassword.length < 8) {
                    setPasswordErrors((prev) => ({
                      ...prev,
                      newPassword: "Kata sandi baru minimal 8 karakter.",
                    }));
                  }
                }}
                disabled={passwordMutation.isPending}
                hasError={Boolean(passwordErrors.newPassword)}
                aria-describedby={newPasswordDescribedBy}
                show={showNewPassword}
                onToggleShow={() => setShowNewPassword((prev) => !prev)}
              />
              {passwordErrors.newPassword && (
                <p id="password-new-error" className="text-xs text-[var(--danger-soft-fg)]">
                  {passwordErrors.newPassword}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="password-confirm">Konfirmasi kata sandi baru</Label>
              <p id="password-confirm-hint" className="text-xs text-[var(--fg-muted)]">
                Ulangi kata sandi baru Anda.
              </p>
              <PasswordInput
                ref={confirmPasswordRef}
                id="password-confirm"
                name="confirm_password"
                autoComplete="new-password"
                enterKeyHint="done"
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value);
                  if (passwordErrors.confirmPassword) {
                    setPasswordErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                  }
                  if (passwordFormError) setPasswordFormError(null);
                }}
                onBlur={() => {
                  if (confirmPassword && confirmPassword !== newPassword) {
                    setPasswordErrors((prev) => ({
                      ...prev,
                      confirmPassword: "Konfirmasi kata sandi tidak cocok.",
                    }));
                  }
                }}
                disabled={passwordMutation.isPending}
                hasError={Boolean(passwordErrors.confirmPassword)}
                aria-describedby={confirmPasswordDescribedBy}
                show={showConfirmPassword}
                onToggleShow={() => setShowConfirmPassword((prev) => !prev)}
              />
              {passwordErrors.confirmPassword && (
                <p id="password-confirm-error" className="text-xs text-[var(--danger-soft-fg)]">
                  {passwordErrors.confirmPassword}
                </p>
              )}
            </div>
          </div>

          {passwordFormError && <InlineAlert>{passwordFormError}</InlineAlert>}

          <div className="pt-1">
            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={passwordMutation.isPending}
            >
              {passwordMutation.isPending ? "Memperbarui..." : "Ubah kata sandi"}
            </Button>
          </div>
        </form>
      </section>
      <ActiveSessionsSection />
    </div>
  );
}
