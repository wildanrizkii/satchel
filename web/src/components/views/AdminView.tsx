import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  HardDrive,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import type {
  AdminSettings,
  RecalculateResult,
  UpdateUserInput,
  User,
  UserRole,
} from "../../types";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { PageHeader } from "../ui/PageHeader";
import { Select, type SelectOption } from "../ui/Select";
import {
  AdminAuditSkeleton,
  AdminSettingsSkeleton,
  AdminUsersSkeleton,
} from "../ui/Skeleton";
import { ErrorState } from "../ui/StateBlock";
import { Switch } from "../ui/Switch";
import { AnimatedTabs, type TabItem } from "../ui/Tabs";

type AdminTab = "users" | "settings" | "audit";
type UserQuotaMode = "default" | "unlimited" | "readonly" | "custom";
type DefaultQuotaMode = "unlimited" | "readonly" | "custom";

const BYTES_PER_GB = 1024 * 1024 * 1024;
const AUDIT_PAGE_SIZE = 25;
const USERS_GRID_COLS = "lg:grid-cols-[minmax(0,1.4fr)_110px_minmax(0,1.2fr)_100px_132px]";
const AUDIT_GRID_COLS = "lg:grid-cols-[150px_190px_88px_128px_minmax(220px,1fr)]";

const ROLE_OPTIONS: SelectOption[] = [
  { value: "user", label: "Pengguna" },
  { value: "admin", label: "Admin" },
];

const USER_QUOTA_MODE_OPTIONS: SelectOption[] = [
  { value: "default", label: "Ikut global" },
  { value: "unlimited", label: "Tanpa batas" },
  { value: "readonly", label: "Baca saja" },
  { value: "custom", label: "Batas kustom (GB)" },
];

const DEFAULT_QUOTA_MODE_OPTIONS: SelectOption[] = [
  { value: "unlimited", label: "Tanpa batas" },
  { value: "readonly", label: "Baca saja" },
  { value: "custom", label: "Batas kustom (GB)" },
];

const AUDIT_STATUS_OPTIONS: SelectOption[] = [
  { value: "all", label: "Semua status" },
  { value: "ok", label: "Berhasil" },
  { value: "fail", label: "Gagal" },
];

const AUDIT_ACTION_OPTIONS: SelectOption[] = [
  { value: "all", label: "Semua aksi" },
  { value: "auth.login", label: "auth.login" },
  { value: "auth.logout", label: "auth.logout" },
  { value: "auth.profile.update", label: "auth.profile.update" },
  { value: "auth.password.change", label: "auth.password.change" },
  { value: "auth.session.revoke", label: "auth.session.revoke" },
  { value: "file.mkdir", label: "file.mkdir" },
  { value: "file.rename", label: "file.rename" },
  { value: "file.move", label: "file.move" },
  { value: "file.copy", label: "file.copy" },
  { value: "file.delete", label: "file.delete" },
  { value: "file.upload", label: "file.upload" },
  { value: "trash.restore", label: "trash.restore" },
  { value: "trash.delete", label: "trash.delete" },
  { value: "trash.empty", label: "trash.empty" },
  { value: "share.create", label: "share.create" },
  { value: "share.update", label: "share.update" },
  { value: "share.revoke", label: "share.revoke" },
  { value: "share.unlock", label: "share.unlock" },
  { value: "share.mkdir", label: "share.mkdir" },
  { value: "share.rename", label: "share.rename" },
  { value: "share.move", label: "share.move" },
  { value: "share.delete", label: "share.delete" },
  { value: "share.upload", label: "share.upload" },
  { value: "admin.user.create", label: "admin.user.create" },
  { value: "admin.user.update", label: "admin.user.update" },
  { value: "admin.user.delete", label: "admin.user.delete" },
  { value: "admin.storage.recalculate", label: "admin.storage.recalculate" },
  { value: "admin.settings.update", label: "admin.settings.update" },
];

function bytesToGbString(bytes: number): string {
  const val = bytes / BYTES_PER_GB;
  if (Number.isInteger(val)) return String(val);
  return String(Number(val.toFixed(2)));
}

function parseGbInput(raw: string): { bytes: number | null; error: string | null } {
  const normalized = raw.trim().replace(",", ".");
  if (!normalized) return { bytes: null, error: "Masukkan ukuran kuota dalam GB." };
  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0) {
    return { bytes: null, error: "Ukuran kuota harus berupa angka lebih dari 0." };
  }
  const bytes = Math.round(num * BYTES_PER_GB);
  if (bytes <= 0) {
    return { bytes: null, error: "Ukuran kuota terlalu kecil." };
  }
  return { bytes, error: null };
}

function formatQuotaLabel(quotaBytes: number | null, defaultQuotaBytes?: number): string {
  if (quotaBytes === null) {
    if (defaultQuotaBytes === undefined) return "Ikut global";
    if (defaultQuotaBytes < 0) return "Ikut global (Tanpa batas)";
    if (defaultQuotaBytes === 0) return "Ikut global (Baca saja)";
    return `Ikut global (${formatBytes(defaultQuotaBytes)})`;
  }
  if (quotaBytes < 0) return "Tanpa batas";
  if (quotaBytes === 0) return "Baca saja";
  return formatBytes(quotaBytes);
}

function quotaToUserMode(quotaBytes: number | null): { mode: UserQuotaMode; gb: string } {
  if (quotaBytes === null) return { mode: "default", gb: "" };
  if (quotaBytes < 0) return { mode: "unlimited", gb: "" };
  if (quotaBytes === 0) return { mode: "readonly", gb: "" };
  return { mode: "custom", gb: bytesToGbString(quotaBytes) };
}

function quotaToDefaultMode(quotaBytes: number): { mode: DefaultQuotaMode; gb: string } {
  if (quotaBytes < 0) return { mode: "unlimited", gb: "" };
  if (quotaBytes === 0) return { mode: "readonly", gb: "" };
  return { mode: "custom", gb: bytesToGbString(quotaBytes) };
}

function CreateUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [password, setPassword] = useState("");
  const [quotaMode, setQuotaMode] = useState<UserQuotaMode>("default");
  const [quotaGb, setQuotaGb] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setUsername("");
      setDisplayName("");
      setRole("user");
      setPassword("");
      setQuotaMode("default");
      setQuotaGb("");
      setError(null);
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: api.adminCreateUser,
    onSuccess: (created) => {
      onCreated();
      toast.success(`Pengguna "${created.username}" berhasil dibuat.`);
      onOpenChange(false);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Gagal membuat pengguna.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!username.trim()) {
      setError("Username wajib diisi.");
      return;
    }
    if (!password) {
      setError("Kata sandi wajib diisi.");
      return;
    }

    let quotaBytes: number | null = null;
    if (quotaMode === "unlimited") quotaBytes = -1;
    else if (quotaMode === "readonly") quotaBytes = 0;
    else if (quotaMode === "custom") {
      const parsed = parseGbInput(quotaGb);
      if (parsed.error) {
        setError(parsed.error);
        return;
      }
      quotaBytes = parsed.bytes;
    }

    setError(null);
    mutation.mutate({
      username: username.trim(),
      display_name: displayName.trim() || username.trim(),
      role,
      password,
      quota_bytes: quotaBytes,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        title="Tambah pengguna"
        description="Create a new user account for Satchel workspace access."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="create-user-username">Username</Label>
              <Input
                id="create-user-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Mis. budi"
                autoComplete="off"
                disabled={mutation.isPending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-user-display">Nama tampilan</Label>
              <Input
                id="create-user-display"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Mis. Budi Santoso"
                autoComplete="off"
                disabled={mutation.isPending}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="create-user-role">Peran</Label>
              <Select
                id="create-user-role"
                value={role}
                onValueChange={(v) => setRole(v as UserRole)}
                options={ROLE_OPTIONS}
                disabled={mutation.isPending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="create-user-password">Kata sandi</Label>
              <Input
                id="create-user-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan kata sandi"
                autoComplete="new-password"
                disabled={mutation.isPending}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="create-user-quota-mode">Kuota penyimpanan</Label>
              <Select
                id="create-user-quota-mode"
                value={quotaMode}
                onValueChange={(v) => setQuotaMode(v as UserQuotaMode)}
                options={USER_QUOTA_MODE_OPTIONS}
                disabled={mutation.isPending}
              />
            </div>
            {quotaMode === "custom" && (
              <div className="space-y-1.5">
                <Label htmlFor="create-user-quota-gb">Batas (GB)</Label>
                <Input
                  id="create-user-quota-gb"
                  type="number"
                  min="0.1"
                  step="any"
                  inputMode="decimal"
                  value={quotaGb}
                  onChange={(e) => setQuotaGb(e.target.value)}
                  placeholder="Mis. 10"
                  disabled={mutation.isPending}
                />
              </div>
            )}
          </div>

          {error && (
            <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
            <Button
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={mutation.isPending}
            >
              Batal
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Buat pengguna
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditUserDialog({
  user,
  isSelf,
  onClose,
  onUpdated,
}: {
  user: User | null;
  isSelf: boolean;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UserRole>("user");
  const [password, setPassword] = useState("");
  const [disabled, setDisabled] = useState(false);
  const [quotaMode, setQuotaMode] = useState<UserQuotaMode>("default");
  const [quotaGb, setQuotaGb] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    setDisplayName(user.display_name);
    setRole(user.role);
    setPassword("");
    setDisabled(user.disabled);
    const parsedQuota = quotaToUserMode(user.quota_bytes);
    setQuotaMode(parsedQuota.mode);
    setQuotaGb(parsedQuota.gb);
    setError(null);
  }, [user]);

  const mutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateUserInput }) =>
      api.adminUpdateUser(id, input),
    onSuccess: (updated) => {
      onUpdated();
      toast.success(`Perubahan untuk "${updated.username}" disimpan.`);
      onClose();
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Gagal memperbarui pengguna.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user) return;
    if (!displayName.trim()) {
      setError("Nama tampilan tidak boleh kosong.");
      return;
    }

    let quotaBytes: number | null = null;
    if (quotaMode === "unlimited") quotaBytes = -1;
    else if (quotaMode === "readonly") quotaBytes = 0;
    else if (quotaMode === "custom") {
      const parsed = parseGbInput(quotaGb);
      if (parsed.error) {
        setError(parsed.error);
        return;
      }
      quotaBytes = parsed.bytes;
    }

    const input: UpdateUserInput = {
      display_name: displayName.trim(),
      quota_bytes: quotaBytes,
    };
    if (!isSelf) {
      input.role = role;
      input.disabled = disabled;
    }
    if (password.trim()) {
      input.password = password;
    }

    setError(null);
    mutation.mutate({ id: user.id, input });
  };

  return (
    <Dialog open={Boolean(user)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="md"
        title={user ? `Ubah pengguna: ${user.username}` : "Ubah pengguna"}
        description={
          isSelf
            ? "Anda sedang mengubah akun sendiri. Peran dan status aktif tidak dapat dicabut di sini."
            : "Perbarui nama tampilan, peran, kata sandi, status, atau kuota akun."
        }
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="edit-user-display">Nama tampilan</Label>
              <Input
                id="edit-user-display"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={mutation.isPending}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-user-role">Peran</Label>
              <Select
                id="edit-user-role"
                value={role}
                onValueChange={(v) => setRole(v as UserRole)}
                options={ROLE_OPTIONS}
                disabled={mutation.isPending || isSelf}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-user-password">Atur ulang kata sandi (opsional)</Label>
            <Input
              id="edit-user-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Kosongkan jika tidak ingin mengubah kata sandi"
              autoComplete="new-password"
              disabled={mutation.isPending}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="edit-user-quota-mode">Kuota penyimpanan</Label>
              <Select
                id="edit-user-quota-mode"
                value={quotaMode}
                onValueChange={(v) => setQuotaMode(v as UserQuotaMode)}
                options={USER_QUOTA_MODE_OPTIONS}
                disabled={mutation.isPending}
              />
            </div>
            {quotaMode === "custom" && (
              <div className="space-y-1.5">
                <Label htmlFor="edit-user-quota-gb">Batas (GB)</Label>
                <Input
                  id="edit-user-quota-gb"
                  type="number"
                  min="0.1"
                  step="any"
                  inputMode="decimal"
                  value={quotaGb}
                  onChange={(e) => setQuotaGb(e.target.value)}
                  placeholder="Mis. 10"
                  disabled={mutation.isPending}
                />
              </div>
            )}
          </div>

          <label
            htmlFor="edit-user-disabled"
            className={cn(
              "flex min-h-[44px] items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2",
              isSelf ? "opacity-60 cursor-not-allowed" : "cursor-pointer",
            )}
          >
            <div className="min-w-0">
              <span className="block text-sm font-medium text-[var(--fg)]">Nonaktifkan akun</span>
              <span className="block text-xs text-[var(--fg-muted)]">
                Sesi aktif pengguna akan dihentikan saat akun dinonaktifkan.
              </span>
            </div>
            <Switch
              id="edit-user-disabled"
              checked={disabled}
              onCheckedChange={setDisabled}
              disabled={mutation.isPending || isSelf}
            />
          </label>

          {error && (
            <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
              Batal
            </Button>
            <Button type="submit" variant="primary" disabled={mutation.isPending}>
              {mutation.isPending && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Simpan
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UsersTab({ currentUserId }: { currentUserId: string }) {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [deletingUser, setDeletingUser] = useState<User | null>(null);
  const [deleteUserFiles, setDeleteUserFiles] = useState(false);

  const usersQuery = useQuery({
    queryKey: ["admin", "users"],
    queryFn: ({ signal }) => api.adminListUsers(signal),
  });

  const settingsQuery = useQuery({
    queryKey: ["admin", "settings"],
    queryFn: ({ signal }) => api.adminGetSettings(signal),
  });

  const refreshUsers = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
    void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
  };

  const deleteMutation = useMutation({
    mutationFn: ({ id, deleteFiles }: { id: string; deleteFiles: boolean }) =>
      api.adminDeleteUser(id, deleteFiles),
    onSuccess: (res) => {
      refreshUsers();
      toast.success(
        res.files_deleted
          ? "Pengguna dan seluruh filenya di disk berhasil dihapus."
          : "Pengguna berhasil dihapus.",
      );
      setDeletingUser(null);
      setDeleteUserFiles(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal menghapus pengguna.");
    },
  });

  const users = usersQuery.data?.users ?? [];
  const defaultQuota = settingsQuery.data?.default_quota_bytes;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm tabular-nums text-[var(--fg-muted)]">
          {usersQuery.isLoading ? "Memuat pengguna..." : `${users.length} akun terdaftar`}
        </p>
        <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" aria-hidden="true" />
          Tambah Pengguna
        </Button>
      </div>

      {usersQuery.isLoading ? (
        <AdminUsersSkeleton />
      ) : usersQuery.isError ? (
        <ErrorState
          message={
            usersQuery.error instanceof Error
              ? usersQuery.error.message
              : "Gagal memuat daftar pengguna."
          }
          onRetry={() => void usersQuery.refetch()}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="overflow-x-auto">
            <div className="lg:min-w-[700px]">
              <div
                className={cn(
                  "hidden lg:grid items-center gap-4 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-medium text-[var(--fg-muted)]",
                  USERS_GRID_COLS,
                )}
              >
                <span>Pengguna</span>
                <span>Peran</span>
                <span>Terpakai / Kuota</span>
                <span>Status</span>
                <span className="text-right">Aksi</span>
              </div>

              <ul className="divide-y divide-[var(--border)]">
                {users.map((user) => {
                  const isSelf = user.id === currentUserId;
                  return (
                    <li
                      key={user.id}
                      className={cn(
                        "flex flex-col lg:grid lg:items-center gap-3 lg:gap-4 px-4 py-3.5",
                        USERS_GRID_COLS,
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="truncate text-sm font-medium text-[var(--fg)]">
                            {user.display_name}
                          </p>
                          {isSelf && <Badge variant="neutral">Anda</Badge>}
                        </div>
                        <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                          @{user.username}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 lg:block min-w-0">
                        <Badge variant={user.role === "admin" ? "accent" : "neutral"}>
                          {user.role === "admin" ? "Admin" : "Pengguna"}
                        </Badge>
                        <Badge
                          variant={user.disabled ? "danger" : "success"}
                          className="lg:hidden"
                        >
                          {user.disabled ? "Nonaktif" : "Aktif"}
                        </Badge>
                      </div>

                      <div className="min-w-0 text-xs sm:text-sm tabular-nums text-[var(--fg)]">
                        <span>{formatBytes(user.used_bytes)}</span>
                        <span className="text-[var(--fg-muted)]">
                          {" "}
                          / {formatQuotaLabel(user.quota_bytes, defaultQuota)}
                        </span>
                      </div>

                      <div className="hidden lg:block min-w-0">
                        <Badge variant={user.disabled ? "danger" : "success"}>
                          {user.disabled ? "Nonaktif" : "Aktif"}
                        </Badge>
                      </div>

                      <div className="flex items-center justify-end gap-1.5 min-w-0">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setEditingUser(user)}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Ubah
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={isSelf}
                          aria-label={`Hapus pengguna ${user.username}`}
                          title={
                            isSelf
                              ? "Tidak dapat menghapus akun sendiri"
                              : `Hapus ${user.username}`
                          }
                          className="text-[var(--danger-soft-fg)] hover:bg-[var(--danger-soft)] disabled:text-[var(--fg-muted)]"
                          onClick={() => setDeletingUser(user)}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      )}

      <CreateUserDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={refreshUsers}
      />

      <EditUserDialog
        user={editingUser}
        isSelf={editingUser?.id === currentUserId}
        onClose={() => setEditingUser(null)}
        onUpdated={refreshUsers}
      />

      <Dialog
        open={Boolean(deletingUser)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingUser(null);
            setDeleteUserFiles(false);
          }
        }}
      >
        <DialogContent
          size="sm"
          title="Hapus pengguna?"
          description={
            deletingUser
              ? `Akun "${deletingUser.username}" akan dihapus dari sistem.`
              : ""
          }
        >
          <div className="space-y-4">
            <label className="flex items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={deleteUserFiles}
                onChange={(e) => setDeleteUserFiles(e.target.checked)}
                disabled={deleteMutation.isPending}
                className="mt-0.5 h-4 w-4 accent-[var(--danger)] cursor-pointer"
              />
              <span className="text-[var(--fg)]">
                Hapus juga seluruh file pengguna dari disk
                <span className="block text-xs text-[var(--fg-muted)]">
                  Tindakan ini permanen dan menghapus cache thumbnail milik pengguna.
                </span>
              </span>
            </label>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setDeletingUser(null);
                  setDeleteUserFiles(false);
                }}
                disabled={deleteMutation.isPending}
              >
                Batal
              </Button>
              <Button
                variant="danger"
                disabled={deleteMutation.isPending}
                onClick={() =>
                  deletingUser &&
                  deleteMutation.mutate({ id: deletingUser.id, deleteFiles: deleteUserFiles })
                }
              >
                {deleteMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                Hapus
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StorageSettingsTab() {
  const queryClient = useQueryClient();
  const [trashDays, setTrashDays] = useState("30");
  const [quotaMode, setQuotaMode] = useState<DefaultQuotaMode>("unlimited");
  const [quotaGb, setQuotaGb] = useState("");
  const [registrationDisabled, setRegistrationDisabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [recalcResults, setRecalcResults] = useState<RecalculateResult[] | null>(null);

  const settingsQuery = useQuery({
    queryKey: ["admin", "settings"],
    queryFn: ({ signal }) => api.adminGetSettings(signal),
  });

  useEffect(() => {
    const s = settingsQuery.data;
    if (!s || isDirty) return;
    setTrashDays(String(s.trash_retention_days));
    const q = quotaToDefaultMode(s.default_quota_bytes);
    setQuotaMode(q.mode);
    setQuotaGb(q.gb);
    setRegistrationDisabled(s.registration_disabled);
    setFormError(null);
  }, [settingsQuery.data, isDirty]);

  const recalcMutation = useMutation({
    mutationFn: () => api.adminRecalculateStorage(),
    onSuccess: (res) => {
      setRecalcResults(res.results);
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
      void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      toast.success("Penggunaan disk selesai dihitung ulang.");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Gagal menghitung ulang disk.");
    },
  });

  const saveMutation = useMutation({
    mutationFn: (payload: AdminSettings) => api.adminUpdateSettings(payload),
    onSuccess: (updated) => {
      setIsDirty(false);
      setTrashDays(String(updated.trash_retention_days));
      const q = quotaToDefaultMode(updated.default_quota_bytes);
      setQuotaMode(q.mode);
      setQuotaGb(q.gb);
      setRegistrationDisabled(updated.registration_disabled);
      setFormError(null);
      queryClient.setQueryData(["admin", "settings"], updated);
      void queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
      void queryClient.invalidateQueries({ queryKey: ["admin", "audit"] });
      toast.success("Pengaturan berhasil disimpan.");
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Gagal menyimpan pengaturan.");
    },
  });

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const days = Number.parseInt(trashDays, 10);
    if (!Number.isInteger(days) || days < 1) {
      setFormError("Masa simpan Sampah harus berupa angka minimal 1 hari.");
      return;
    }

    let defaultQuotaBytes = -1;
    if (quotaMode === "readonly") defaultQuotaBytes = 0;
    else if (quotaMode === "custom") {
      const parsed = parseGbInput(quotaGb);
      if (parsed.error || parsed.bytes === null) {
        setFormError(parsed.error || "Ukuran kuota tidak valid.");
        return;
      }
      defaultQuotaBytes = parsed.bytes;
    }

    setFormError(null);
    saveMutation.mutate({
      trash_retention_days: days,
      default_quota_bytes: defaultQuotaBytes,
      registration_disabled: registrationDisabled,
    });
  };

  return (
    <div className="space-y-5 w-full">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[var(--fg)]">Pemeliharaan Disk</h2>
          <p className="text-sm text-[var(--fg-muted)]">
            Pindai ulang ukuran file di disk untuk menyelaraskan angka penggunaan ruang tiap pengguna.
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={recalcMutation.isPending}
          onClick={() => recalcMutation.mutate()}
        >
          {recalcMutation.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          )}
          Hitung Ulang Penggunaan Disk
        </Button>

        {recalcResults && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2">
            <p className="text-xs font-medium text-[var(--fg-muted)]">Hasil pemindaian terakhir</p>
            <ul className="divide-y divide-[var(--border)] text-sm">
              {recalcResults.map((row) => (
                <li
                  key={row.user_id}
                  className="flex items-center justify-between gap-2 py-1.5"
                >
                  <span className="truncate font-mono text-xs text-[var(--fg)]">
                    @{row.username}
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-[var(--fg-muted)]">
                    {formatBytes(row.used_bytes)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-[var(--fg)]">Pengaturan Sistem</h2>
          <p className="text-sm text-[var(--fg-muted)]">
            Berlaku untuk seluruh pengguna kecuali akun yang memiliki batas kuota khusus.
          </p>
        </div>

        {settingsQuery.isLoading ? (
          <AdminSettingsSkeleton />
        ) : settingsQuery.isError ? (
          <ErrorState
            message={
              settingsQuery.error instanceof Error
                ? settingsQuery.error.message
                : "Gagal memuat pengaturan."
            }
            onRetry={() => void settingsQuery.refetch()}
          />
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="settings-trash-days">Masa simpan Sampah (hari)</Label>
              <Input
                id="settings-trash-days"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={trashDays}
                onChange={(e) => {
                  setIsDirty(true);
                  setTrashDays(e.target.value);
                }}
                disabled={saveMutation.isPending}
                className="max-w-[180px]"
              />
              <p className="text-xs text-[var(--fg-muted)]">
                Item di Sampah akan dihapus permanen setelah melewati jumlah hari ini.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="settings-default-quota-mode">Kuota bawaan pengguna</Label>
                <Select
                  id="settings-default-quota-mode"
                  value={quotaMode}
                  onValueChange={(v) => {
                    setIsDirty(true);
                    setQuotaMode(v as DefaultQuotaMode);
                  }}
                  options={DEFAULT_QUOTA_MODE_OPTIONS}
                  disabled={saveMutation.isPending}
                />
              </div>
              {quotaMode === "custom" && (
                <div className="space-y-1.5">
                  <Label htmlFor="settings-default-quota-gb">Batas bawaan (GB)</Label>
                  <Input
                    id="settings-default-quota-gb"
                    type="number"
                    min="0.1"
                    step="any"
                    inputMode="decimal"
                    value={quotaGb}
                    onChange={(e) => {
                      setIsDirty(true);
                      setQuotaGb(e.target.value);
                    }}
                    placeholder="Mis. 20"
                    disabled={saveMutation.isPending}
                  />
                </div>
              )}
            </div>

            <label
              htmlFor="settings-registration-disabled"
              className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <span className="block text-sm font-medium text-[var(--fg)]">
                  Nonaktifkan pendaftaran mandiri
                </span>
                <span className="block text-xs text-[var(--fg-muted)]">
                  Akun baru hanya dapat dibuat oleh administrator.
                </span>
              </div>
              <Switch
                id="settings-registration-disabled"
                checked={registrationDisabled}
                onCheckedChange={(checked) => {
                  setIsDirty(true);
                  setRegistrationDisabled(checked);
                }}
                disabled={saveMutation.isPending}
              />
            </label>

            {formError && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {formError}
              </p>
            )}

            <div className="flex justify-end pt-1">
              <Button type="submit" variant="primary" disabled={saveMutation.isPending}>
                {saveMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                Simpan Pengaturan
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function AuditLogTab() {
  const [actionFilter, setActionFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchInput, setSearchInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [page, setPage] = useState(1);

  const auditQuery = useQuery({
    queryKey: ["admin", "audit", actionFilter, statusFilter, appliedQuery, page],
    queryFn: ({ signal }) =>
      api.adminListAudit(
        {
          action: actionFilter === "all" ? undefined : actionFilter,
          status: statusFilter === "all" ? undefined : statusFilter,
          q: appliedQuery || undefined,
          page,
          limit: AUDIT_PAGE_SIZE,
        },
        signal,
      ),
  });

  const hasFilters = actionFilter !== "all" || statusFilter !== "all" || appliedQuery !== "";

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    setAppliedQuery(searchInput.trim());
  };

  const resetFilters = () => {
    setActionFilter("all");
    setStatusFilter("all");
    setSearchInput("");
    setAppliedQuery("");
    setPage(1);
  };

  const entries = auditQuery.data?.entries ?? [];
  const total = auditQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  const startIdx = total === 0 ? 0 : (page - 1) * AUDIT_PAGE_SIZE + 1;
  const endIdx = Math.min(total, page * AUDIT_PAGE_SIZE);

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSearchSubmit}
        className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_13rem_10rem_auto] md:items-end gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5"
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="audit-search-input" className="text-xs leading-4 text-[var(--fg-muted)]">
            Cari path, detail, atau IP
          </Label>
          <div className="relative flex items-center">
            <Input
              id="audit-search-input"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Mis. auth.login atau 192.168"
              className="h-[44px] sm:h-[36px] pl-9"
            />
            <Search
              className="pointer-events-none absolute left-3 h-4 w-4 text-[var(--fg-muted)]"
              aria-hidden="true"
            />
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="audit-action-filter" className="text-xs leading-4 text-[var(--fg-muted)]">
            Aksi
          </Label>
          <Select
            id="audit-action-filter"
            value={actionFilter}
            onValueChange={(val) => {
              setActionFilter(val);
              setPage(1);
            }}
            options={AUDIT_ACTION_OPTIONS}
            className="h-[44px] sm:h-[36px]"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="audit-status-filter" className="text-xs leading-4 text-[var(--fg-muted)]">
            Status
          </Label>
          <Select
            id="audit-status-filter"
            value={statusFilter}
            onValueChange={(val) => {
              setStatusFilter(val);
              setPage(1);
            }}
            options={AUDIT_STATUS_OPTIONS}
            className="h-[44px] sm:h-[36px]"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Button type="submit" variant="secondary" className="h-[44px] sm:h-[36px]">
            Terapkan
          </Button>
          {hasFilters && (
            <Button
              variant="ghost"
              size="icon"
              className="h-[44px] w-[44px] sm:h-[36px] sm:w-[36px]"
              aria-label="Reset filter"
              onClick={resetFilters}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      </form>

      {auditQuery.isLoading ? (
        <AdminAuditSkeleton />
      ) : auditQuery.isError ? (
        <ErrorState
          message={
            auditQuery.error instanceof Error
              ? auditQuery.error.message
              : "Gagal memuat log audit."
          }
          onRetry={() => void auditQuery.refetch()}
        />
      ) : entries.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <p className="text-sm font-medium text-[var(--fg)]">Tidak ada entri audit</p>
          <p className="mt-1 text-sm text-[var(--fg-muted)]">
            {hasFilters
              ? "Coba ubah atau bersihkan filter pencarian."
              : "Aktivitas sistem akan tercatat di sini."}
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="overflow-x-auto">
            <div className="lg:min-w-[820px]">
              <div
                className={cn(
                  "hidden lg:grid items-center gap-3 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-medium text-[var(--fg-muted)]",
                  AUDIT_GRID_COLS,
                )}
              >
                <span>Waktu</span>
                <span>Aksi</span>
                <span>Status</span>
                <span>IP</span>
                <span>Target / Detail</span>
              </div>

              <ul className="divide-y divide-[var(--border)]">
                {entries.map((entry) => {
                  const badgeVariant =
                    entry.status === "ok"
                      ? "success"
                      : entry.status === "fail"
                        ? "danger"
                        : "neutral";
                  const statusLabel =
                    entry.status === "ok"
                      ? "Berhasil"
                      : entry.status === "fail"
                        ? "Gagal"
                        : entry.status;
                  const targetSummary = [entry.target_path, entry.details]
                    .filter(Boolean)
                    .join(" — ");

                  return (
                    <li
                      key={entry.id}
                      className={cn(
                        "flex flex-col lg:grid lg:items-center gap-2 lg:gap-3 px-4 py-3 text-xs",
                        AUDIT_GRID_COLS,
                      )}
                    >
                      <span className="min-w-0 tabular-nums text-[var(--fg-muted)]">
                        {formatDateTime(entry.time)}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 lg:block min-w-0">
                        <span className="font-mono text-[var(--fg)] break-all">{entry.action}</span>
                        <Badge variant={badgeVariant} className="lg:hidden">
                          {statusLabel}
                        </Badge>
                      </div>
                      <div className="hidden lg:block min-w-0">
                        <Badge variant={badgeVariant}>{statusLabel}</Badge>
                      </div>
                      <span className="min-w-0 font-mono text-[var(--fg-muted)] break-all">
                        {entry.ip || "-"}
                      </span>
                      <span className="min-w-0 text-[var(--fg-muted)] break-words">
                        {targetSummary || "—"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[var(--fg-muted)]">
        <span className="tabular-nums">
          {total === 0 ? "0 entri" : `Menampilkan ${startIdx}–${endIdx} dari ${total} entri`}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={page <= 1 || auditQuery.isFetching}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Sebelumnya
          </Button>
          <span className="px-2 tabular-nums text-[var(--fg)]">
            {page} / {totalPages}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={page >= totalPages || auditQuery.isFetching}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Berikutnya
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

const ADMIN_TABS: TabItem<AdminTab>[] = [
  {
    value: "users",
    label: "Pengguna",
    icon: <Users className="h-4 w-4 shrink-0" aria-hidden="true" />,
  },
  {
    value: "settings",
    label: "Penyimpanan & Pengaturan",
    icon: <HardDrive className="h-4 w-4 shrink-0" aria-hidden="true" />,
  },
  {
    value: "audit",
    label: "Audit Log",
    icon: <ScrollText className="h-4 w-4 shrink-0" aria-hidden="true" />,
  },
];

export function AdminView({ currentUserId }: { currentUserId: string }) {
  const [activeTab, setActiveTab] = useState<AdminTab>("users");
  const hasSwitchedTabRef = useRef(false);

  const handleTabChange = (next: AdminTab) => {
    hasSwitchedTabRef.current = true;
    setActiveTab(next);
  };

  return (
    <section className="w-full space-y-5 view-enter">
      <PageHeader
        title="Admin"
        description="Kelola pengguna, kuota penyimpanan, pengaturan sistem, dan log audit."
      />

      <AnimatedTabs
        items={ADMIN_TABS}
        value={activeTab}
        onChange={handleTabChange}
        variant="underline"
        ariaLabel="Menu administrator"
        idPrefix="admin"
      />

      <div
        key={activeTab}
        id={`admin-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`admin-tab-${activeTab}`}
        className={hasSwitchedTabRef.current ? "tab-panel-enter" : undefined}
      >
        {activeTab === "users" && <UsersTab currentUserId={currentUserId} />}
        {activeTab === "settings" && <StorageSettingsTab />}
        {activeTab === "audit" && <AuditLogTab />}
      </div>
    </section>
  );
}
