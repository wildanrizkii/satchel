import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Loader2, Search, Users, X } from "lucide-react";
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
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog, DialogContent } from "../ui/Dialog";
import { Input, Label } from "../ui/Input";
import { Select, type SelectOption } from "../ui/Select";
import { Switch } from "../ui/Switch";

const BYTES_PER_GB = 1024 * 1024 * 1024;

export const SHARE_PERMISSION_LABELS: Record<SharePermission, string> = {
  viewer: "Lihat & Unduh",
  uploader: "Unggah",
  editor: "Editor",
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
    return { value: null, error: "Format tanggal dan waktu tidak valid." };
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
    return { value: null, error: "Masukkan angka GB yang valid (>= 0)." };
  }
  return { value: Math.round(num * BYTES_PER_GB) };
}

function parseOptionalInt(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 0) {
    return { value: null, error: "Masukkan bilangan bulat >= 0." };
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
  { value: "default", label: "Ikut default" },
  { value: "viewer", label: "Viewer" },
  { value: "uploader", label: "Uploader" },
  { value: "editor", label: "Editor" },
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
    }, 250);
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
    { value: "viewer", label: "Viewer (Lihat & Unduh)" },
    {
      value: "uploader",
      label: "Uploader (Unggah saja / Drop-box)",
      disabled: targetKind === "file" && permission !== "uploader",
    },
    { value: "editor", label: "Editor (Kelola Penuh)" },
  ];

  const allowsUpload = permission === "uploader" || permission === "editor";
  const activeShare = createdShare ?? editShare ?? null;
  const activeShareUrl = activeShare ? buildShareUrl(activeShare.token, baseUrl) : "";

  const handleCopyLink = async () => {
    if (!activeShareUrl) return;
    const ok = await copyTextToClipboard(activeShareUrl);
    if (ok) {
      setCopied(true);
      toast.success("Tautan disalin ke clipboard.");
      window.setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("Gagal menyalin tautan. Salin secara manual.");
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
        throw new Error(`Kedaluwarsa: ${parsedExpiry.error}`);
      }
      const parsedMaxDownloads = parseOptionalInt(maxDownloads);
      if (parsedMaxDownloads.error) {
        throw new Error(`Batas unduhan: ${parsedMaxDownloads.error}`);
      }
      const parsedMaxUpload = parseOptionalGbToBytes(maxUploadGb);
      if (parsedMaxUpload.error) {
        throw new Error(`Batas total unggahan: ${parsedMaxUpload.error}`);
      }
      const parsedMaxFile = parseOptionalGbToBytes(maxFileSizeGb);
      if (parsedMaxFile.error) {
        throw new Error(`Batas ukuran per file: ${parsedMaxFile.error}`);
      }

      if (mode === "users" && selectedUsers.length === 0) {
        throw new Error("Pilih minimal satu pengguna untuk dibagikan.");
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
        throw new Error("Item yang akan dibagikan tidak ditemukan.");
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
      onSaved?.(saved);
      if (isEditing) {
        toast.success("Pengaturan berbagi diperbarui.");
        onOpenChange(false);
      } else {
        setCreatedShare(saved);
        toast.success("Tautan berbagi berhasil dibuat.");
      }
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Gagal menyimpan pengaturan berbagi.");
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
        title={isEditing ? `Kelola berbagi: ${targetName}` : `Bagikan "${targetName}"`}
        description={
          isEditing
            ? "Perbarui izin akses, masa berlaku, atau batasan tautan berbagi."
            : "Pilih siapa yang dapat mengakses item ini dan izin apa yang diberikan."
        }
      >
        {createdShare ? (
          <div className="space-y-4">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] p-3.5 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="success">Tautan aktif</Badge>
                <Badge variant="neutral">
                  {createdShare.mode === "users" ? "Khusus User" : "Link Bertoken"}
                </Badge>
                <Badge variant="accent">
                  {SHARE_PERMISSION_LABELS[createdShare.permission]}
                </Badge>
              </div>
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <Input
                  readOnly
                  value={activeShareUrl}
                  aria-label="URL tautan berbagi"
                  className="font-mono text-xs bg-[var(--surface)]"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button variant="primary" onClick={handleCopyLink} className="shrink-0">
                  {copied ? (
                    <Check className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Copy className="h-4 w-4" aria-hidden="true" />
                  )}
                  {copied ? "Disalin" : "Salin Tautan"}
                </Button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Selesai
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {isEditing && activeShareUrl && (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 space-y-1.5">
                <Label htmlFor="existing-share-url" className="text-xs text-[var(--fg-muted)]">
                  Tautan berbagi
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
                    {copied ? "Disalin" : "Salin"}
                  </Button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <span className="block text-sm font-medium text-[var(--fg)]">Mode akses</span>
              {isEditing ? (
                <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-sm text-[var(--fg)]">
                  {mode === "users" ? (
                    <>
                      <Users className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                      <span>Khusus user tertentu (wajib login)</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-4 w-4 text-[var(--fg-muted)]" aria-hidden="true" />
                      <span>Siapa pun dengan link bertoken</span>
                    </>
                  )}
                </div>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Mode akses berbagi"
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
                        Khusus user tertentu
                      </span>
                      <span className="block text-xs text-[var(--fg-muted)]">
                        Wajib login untuk membuka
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
                        Link bertoken
                      </span>
                      <span className="block text-xs text-[var(--fg-muted)]">
                        Siapa pun yang punya tautan
                      </span>
                    </span>
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="share-permission-select">Izin default</Label>
              <Select
                id="share-permission-select"
                value={permission}
                onValueChange={(val) => setPermission(val as SharePermission)}
                options={permissionOptions}
              />
            </div>

            {mode === "users" && (
              <div className="space-y-2.5">
                <Label htmlFor="share-user-search">Tambahkan pengguna</Label>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--fg-muted)]"
                    aria-hidden="true"
                  />
                  <Input
                    id="share-user-search"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Cari nama atau username..."
                    className="pl-9"
                    autoComplete="off"
                  />
                </div>

                {userSearch.trim().length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-sm">
                    {userSearch.trim() !== debouncedQuery || directoryQuery.isLoading ? (
                      <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-[var(--fg-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        Mencari pengguna...
                      </div>
                    ) : directoryQuery.isError ? (
                      <p className="px-3 py-2.5 text-xs text-[var(--danger-soft-fg)]">
                        Gagal mencari pengguna.
                      </p>
                    ) : filteredDirectory.length === 0 ? (
                      <p className="px-3 py-2.5 text-xs text-[var(--fg-muted)]">
                        Tidak ada pengguna yang cocok.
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
                              <span className="truncate font-medium text-[var(--fg)]">
                                {entry.display_name || entry.username}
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
                  <ul className="space-y-2">
                    {selectedUsers.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-[var(--fg)]">
                            {entry.display_name || entry.username}
                          </p>
                          <p className="truncate font-mono text-xs text-[var(--fg-muted)]">
                            @{entry.username}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Select
                            aria-label={`Izin khusus untuk ${entry.display_name || entry.username}`}
                            value={entry.permission_override ?? "default"}
                            onValueChange={(val) => updateUserOverride(entry.id, val)}
                            options={OVERRIDE_OPTIONS}
                            className="w-36"
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Hapus ${entry.display_name || entry.username}`}
                            onClick={() => removeUser(entry.id)}
                          >
                            <X className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-[var(--fg-muted)]">
                    Belum ada pengguna yang dipilih.
                  </p>
                )}
              </div>
            )}

            {mode === "token" && (
              <div className="space-y-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3.5">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="share-passcode-input">
                      Kode akses (opsional)
                    </Label>
                    {isEditing && editShare?.has_passcode && (
                      <Badge variant="warning">Aktif</Badge>
                    )}
                  </div>
                  {isEditing && editShare?.has_passcode && (
                    <div className="flex items-center justify-between gap-3 py-1">
                      <label
                        htmlFor="share-clear-passcode"
                        className="text-xs text-[var(--fg-muted)]"
                      >
                        Hapus kode akses yang sedang aktif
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
                        ? "Kosongkan untuk mempertahankan kode lama"
                        : "Tambahkan kode akses bila diperlukan"
                    }
                    autoComplete="new-password"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="share-expiry-input">Kedaluwarsa</Label>
                      {expiresAt && (
                        <button
                          type="button"
                          onClick={() => setExpiresAt("")}
                          className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                          Hapus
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
                    <Label htmlFor="share-max-downloads">Batas unduhan</Label>
                    <Input
                      id="share-max-downloads"
                      type="number"
                      min={0}
                      step={1}
                      value={maxDownloads}
                      onChange={(e) => setMaxDownloads(e.target.value)}
                      placeholder="Tanpa batas"
                    />
                  </div>
                </div>

                {allowsUpload && (() => {
                  const hadUploadCap =
                    editShare?.max_upload_bytes !== null &&
                    editShare?.max_upload_bytes !== undefined;
                  const hadFileCap =
                    editShare?.max_file_size_bytes !== null &&
                    editShare?.max_file_size_bytes !== undefined;
                  const isUpgradingFromViewer = isEditing && editShare?.permission === "viewer";
                  const uploadPlaceholder = !isEditing || isUpgradingFromViewer
                    ? "Default server"
                    : hadUploadCap
                      ? "Kosongkan untuk tanpa batas"
                      : "Tanpa batas";
                  const filePlaceholder = !isEditing || isUpgradingFromViewer
                    ? "Default server"
                    : hadFileCap
                      ? "Kosongkan untuk tanpa batas"
                      : "Tanpa batas";

                  return (
                    <div className="space-y-1.5 pt-1">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <Label htmlFor="share-max-upload-gb">Batas total unggahan (GB)</Label>
                          <Input
                            id="share-max-upload-gb"
                            type="number"
                            min={0}
                            step="any"
                            value={maxUploadGb}
                            onChange={(e) => setMaxUploadGb(e.target.value)}
                            placeholder={uploadPlaceholder}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="share-max-file-gb">Batas per file (GB)</Label>
                          <Input
                            id="share-max-file-gb"
                            type="number"
                            min={0}
                            step="any"
                            value={maxFileSizeGb}
                            onChange={(e) => setMaxFileSizeGb(e.target.value)}
                            placeholder={filePlaceholder}
                          />
                        </div>
                      </div>
                      <p className="text-xs text-[var(--fg-muted)]">
                        Kapasitas unggahan efektif selalu dibatasi sisa penyimpanan akun pemilik folder.
                      </p>
                      {isEditing && (hadUploadCap || hadFileCap) && (
                        <p className="text-xs text-[var(--fg-muted)]">
                          Mengosongkan batas yang sudah diatur akan menghapus batas tersebut (tanpa batas).
                        </p>
                      )}
                      {isUpgradingFromViewer && (
                        <p className="text-xs text-[var(--fg-muted)]">
                          Jika dibiarkan kosong saat mengaktifkan izin unggah, server akan memakai batas bawaan.
                        </p>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="share-label-input">Catatan / label (opsional)</Label>
              <Input
                id="share-label-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Mis. Draft untuk tim desain"
                maxLength={120}
              />
            </div>

            {formError && (
              <p role="alert" className="text-xs text-[var(--danger-soft-fg)]">
                {formError}
              </p>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
              <Button
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={saveMutation.isPending}
              >
                Batal
              </Button>
              <Button type="submit" variant="primary" disabled={saveMutation.isPending}>
                {saveMutation.isPending && (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                )}
                {isEditing ? "Simpan perubahan" : mode === "token" ? "Buat Tautan" : "Bagikan"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
