import type {
  ActiveSessionInfo,
  AdminSettings,
  AuditListResponse,
  AuthSession,
  ChangePasswordInput,
  CreateShareInput,
  CreateUserInput,
  DirectoryEntry,
  FileComment,
  FileEntry,
  FileListResponse,
  FileSearchResponse,
  NotificationsResponse,
  PhotoAlbum,
  PhotosResponse,
  PublicShareInfo,
  RecalculateResult,
  RecentFileEntry,
  Share,
  SharedWithMeItem,
  SortDirection,
  SortField,
  StorageSummary,
  TrashItem,
  UpdateProfileInput,
  UpdateShareInput,
  UpdateUserInput,
  UploadCompleteResponse,
  UploadSession,
  User,
  UserPreferences,
  WorkspaceInvite,
  WorkspaceInviteRole,
  WorkspaceMembersResponse,
} from "../types";

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }

  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;
let authEpoch = 0;

export function bumpAuthEpoch() {
  authEpoch += 1;
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler;
}

interface RequestOptions extends RequestInit {
  json?: unknown;
  skipUnauthorizedHandler?: boolean;
}

async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const { json, skipUnauthorizedHandler, headers: initHeaders, ...rest } = options;
  const reqEpoch = authEpoch;
  const headers = new Headers(initHeaders);
  let body = rest.body;

  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }

  const res = await fetch(url, {
    ...rest,
    headers,
    body,
    credentials: "same-origin",
  });

  if (res.ok) {
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  let message = `Request failed (${res.status})`;
  try {
    const payload = (await res.json()) as { error?: unknown };
    if (typeof payload?.error === "string" && payload.error.trim()) {
      message = payload.error;
    }
  } catch {
    // Keep status fallback when response is not JSON.
  }

  if (res.status === 401 && !skipUnauthorizedHandler && unauthorizedHandler && reqEpoch === authEpoch) {
    unauthorizedHandler();
  }

  let retryAfterMs: number | undefined;
  const retryHeader = res.headers.get("Retry-After");
  if (retryHeader) {
    const seconds = Number(retryHeader.trim());
    if (Number.isFinite(seconds) && seconds > 0) {
      retryAfterMs = Math.ceil(seconds * 1000);
    }
  }

  throw new ApiError(res.status, message, retryAfterMs);
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const str = search.toString();
  return str ? `?${str}` : "";
}

export const api = {
  // Auth & directory
  login(username: string, password: string) {
    return request<AuthSession>("/api/auth/login", {
      method: "POST",
      json: { username, password },
      skipUnauthorizedHandler: true,
    });
  },
  logout() {
    return request<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
      skipUnauthorizedHandler: true,
    });
  },
  me(signal?: AbortSignal) {
    return request<AuthSession>("/api/auth/me", {
      signal,
      skipUnauthorizedHandler: true,
    });
  },
  updateProfile(input: UpdateProfileInput) {
    return request<AuthSession>("/api/auth/profile", {
      method: "PATCH",
      json: input,
    });
  },
  changePassword(input: ChangePasswordInput) {
    return request<{ ok: boolean }>("/api/auth/password", {
      method: "POST",
      json: input,
    });
  },
  listSessions(signal?: AbortSignal) {
    return request<{ sessions: ActiveSessionInfo[] }>("/api/auth/sessions", { signal });
  },
  revokeSession(id: string) {
    return request<{ ok: boolean }>(`/api/auth/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  revokeOtherSessions() {
    return request<{ removed: number }>("/api/auth/sessions/revoke-others", {
      method: "POST",
    });
  },
  searchDirectory(q: string) {
    return request<{ users: DirectoryEntry[] }>(`/api/users/directory${buildQuery({ q })}`);
  },

  // Files
  listFiles(path: string, sort: SortField = "name", dir: SortDirection = "asc", signal?: AbortSignal) {
    return request<FileListResponse>(`/api/files/list${buildQuery({ path, sort, dir })}`, { signal });
  },
  searchFiles(path: string, q: string, signal?: AbortSignal) {
    return request<FileSearchResponse>(`/api/files/search${buildQuery({ path, q })}`, { signal });
  },
  mkdir(parentPath: string, name: string) {
    return request<{ path: string }>("/api/files/mkdir", {
      method: "POST",
      json: { parent_path: parentPath, name },
    });
  },
  rename(path: string, newName: string) {
    return request<{ path: string }>("/api/files/rename", {
      method: "POST",
      json: { path, new_name: newName },
    });
  },
  move(paths: string[], destDir: string) {
    return request<{ moved: Array<{ from: string; to: string }> }>("/api/files/move", {
      method: "POST",
      json: { paths, dest_dir: destDir },
    });
  },
  copy(paths: string[], destDir: string) {
    return request<{ copied: Array<{ from: string; to: string; size: number }>; bytes_added: number }>(
      "/api/files/copy",
      {
        method: "POST",
        json: { paths, dest_dir: destDir },
      },
    );
  },
  deleteFiles(paths: string[]) {
    return request<{ deleted: TrashItem[] }>("/api/files/delete", {
      method: "POST",
      json: { paths },
    });
  },
  getFileDownloadUrl(path: string) {
    return `/api/files/download${buildQuery({ path })}`;
  },
  getFilesZipDownloadUrl(paths: string[]) {
    return `/api/files/download${buildQuery({ paths: paths.join(",") })}`;
  },
  async downloadZipPost(paths: string[]): Promise<Blob> {
    const reqEpoch = authEpoch;
    const res = await fetch("/api/files/download-zip", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths }),
    });
    if (res.ok) {
      return res.blob();
    }
    let message = `Request failed (${res.status})`;
    try {
      const payload = (await res.json()) as { error?: unknown };
      if (typeof payload?.error === "string" && payload.error.trim()) {
        message = payload.error;
      }
    } catch {
      // Keep status fallback when response is not JSON.
    }
    if (res.status === 401 && unauthorizedHandler && reqEpoch === authEpoch) {
      unauthorizedHandler();
    }
    throw new ApiError(res.status, message);
  },
  getFilePreviewUrl(path: string, asText = false) {
    return `/api/files/preview${buildQuery({ path, as: asText ? "text" : undefined })}`;
  },
  getFileThumbUrl(path: string) {
    return `/api/files/thumb${buildQuery({ path })}`;
  },
  getFileHash(path: string, signal?: AbortSignal) {
    return request<{ path: string; sha256: string; size: number }>(
      `/api/files/hash${buildQuery({ path })}`,
      { signal },
    );
  },
  listStarred(signal?: AbortSignal) {
    return request<{ entries: FileEntry[] }>("/api/files/starred", { signal });
  },
  setStarred(path: string, starred: boolean) {
    return request<{ path: string; starred: boolean }>("/api/files/star", {
      method: "POST",
      json: { path, starred },
    });
  },
  listRecent(signal?: AbortSignal) {
    return request<{ entries: RecentFileEntry[] }>("/api/files/recent", { signal });
  },
  getStorageSummary(signal?: AbortSignal) {
    return request<StorageSummary>("/api/storage/summary", { signal });
  },

  // Drive uploads
  initUpload(
    input: { dest_rel_path: string; filename: string; total_size: number; expected_sha256?: string },
    signal?: AbortSignal,
  ) {
    return request<UploadSession>("/api/uploads", {
      method: "POST",
      json: input,
      signal,
    });
  },
  getUpload(id: string) {
    return request<UploadSession>(`/api/uploads/${encodeURIComponent(id)}`);
  },
  putUploadChunk(id: string, index: number, chunk: Blob, signal?: AbortSignal) {
    return request<{ index: number; received: number }>(
      `/api/uploads/${encodeURIComponent(id)}/chunks/${index}`,
      {
        method: "PUT",
        body: chunk,
        headers: { "Content-Type": "application/octet-stream" },
        signal,
      },
    );
  },
  completeUpload(id: string, signal?: AbortSignal) {
    return request<UploadCompleteResponse>(`/api/uploads/${encodeURIComponent(id)}/complete`, {
      method: "POST",
      signal,
    });
  },
  abortUpload(id: string) {
    return request<{ ok: boolean }>(`/api/uploads/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  // Trash
  listTrash() {
    return request<{ items: TrashItem[] }>("/api/trash");
  },
  restoreTrash(id: string) {
    return request<{ path: string; size: number }>("/api/trash/restore", {
      method: "POST",
      json: { id },
    });
  },
  deleteTrashPermanent(id: string) {
    return request<{ ok: boolean }>(`/api/trash/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  emptyTrash() {
    return request<{ removed: number }>("/api/trash/empty", {
      method: "POST",
    });
  },

  // Shares (authenticated user)
  listSharesByMe() {
    return request<{ shares: Share[] }>("/api/shares/by-me");
  },
  listSharesWithMe() {
    return request<{ shares: SharedWithMeItem[] }>("/api/shares/with-me");
  },
  createShare(input: CreateShareInput) {
    return request<Share>("/api/shares", {
      method: "POST",
      json: input,
    });
  },
  updateShare(id: string, input: UpdateShareInput) {
    return request<Share>(`/api/shares/${encodeURIComponent(id)}`, {
      method: "PATCH",
      json: input,
    });
  },
  deleteShare(id: string) {
    return request<{ ok: boolean }>(`/api/shares/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  // Public shares (/api/s/:token)
  getPublicShare(token: string) {
    return request<PublicShareInfo>(`/api/s/${encodeURIComponent(token)}`, {
      skipUnauthorizedHandler: true,
    });
  },
  unlockPublicShare(token: string, passcode: string) {
    return request<{ ok: boolean }>(`/api/s/${encodeURIComponent(token)}/unlock`, {
      method: "POST",
      json: { passcode },
      skipUnauthorizedHandler: true,
    });
  },
  listShareFiles(
    token: string,
    path: string,
    sort: SortField = "name",
    dir: SortDirection = "asc",
    signal?: AbortSignal,
  ) {
    return request<FileListResponse>(
      `/api/s/${encodeURIComponent(token)}/list${buildQuery({ path, sort, dir })}`,
      { signal, skipUnauthorizedHandler: true },
    );
  },
  getShareDownloadUrl(token: string, path: string) {
    return `/api/s/${encodeURIComponent(token)}/download${buildQuery({ path })}`;
  },
  getShareZipDownloadUrl(token: string, paths: string[]) {
    return `/api/s/${encodeURIComponent(token)}/download${buildQuery({ paths: paths.join(",") })}`;
  },
  getSharePreviewUrl(token: string, path: string, asText = false) {
    return `/api/s/${encodeURIComponent(token)}/preview${buildQuery({ path, as: asText ? "text" : undefined })}`;
  },
  shareMkdir(token: string, parentPath: string, name: string) {
    return request<{ path: string }>(`/api/s/${encodeURIComponent(token)}/mkdir`, {
      method: "POST",
      json: { parent_path: parentPath, name },
      skipUnauthorizedHandler: true,
    });
  },
  shareRename(token: string, path: string, newName: string) {
    return request<{ path: string }>(`/api/s/${encodeURIComponent(token)}/rename`, {
      method: "POST",
      json: { path, new_name: newName },
      skipUnauthorizedHandler: true,
    });
  },
  shareMove(token: string, paths: string[], destDir: string) {
    return request<{ moved: Array<{ from: string; to: string }> }>(
      `/api/s/${encodeURIComponent(token)}/move`,
      {
        method: "POST",
        json: { paths, dest_dir: destDir },
        skipUnauthorizedHandler: true,
      },
    );
  },
  shareDelete(token: string, paths: string[]) {
    return request<{ deleted: string[] }>(`/api/s/${encodeURIComponent(token)}/delete`, {
      method: "POST",
      json: { paths },
      skipUnauthorizedHandler: true,
    });
  },
  initShareUpload(
    token: string,
    input: { dest_rel_path: string; filename: string; total_size: number; expected_sha256?: string },
    signal?: AbortSignal,
  ) {
    return request<UploadSession>(`/api/s/${encodeURIComponent(token)}/uploads`, {
      method: "POST",
      json: input,
      signal,
      skipUnauthorizedHandler: true,
    });
  },
  getShareUpload(token: string, id: string) {
    return request<UploadSession>(
      `/api/s/${encodeURIComponent(token)}/uploads/${encodeURIComponent(id)}`,
      { skipUnauthorizedHandler: true },
    );
  },
  putShareUploadChunk(token: string, id: string, index: number, chunk: Blob, signal?: AbortSignal) {
    return request<{ index: number; received: number }>(
      `/api/s/${encodeURIComponent(token)}/uploads/${encodeURIComponent(id)}/chunks/${index}`,
      {
        method: "PUT",
        body: chunk,
        headers: { "Content-Type": "application/octet-stream" },
        signal,
        skipUnauthorizedHandler: true,
      },
    );
  },
  completeShareUpload(token: string, id: string, signal?: AbortSignal) {
    return request<UploadCompleteResponse>(
      `/api/s/${encodeURIComponent(token)}/uploads/${encodeURIComponent(id)}/complete`,
      {
        method: "POST",
        signal,
        skipUnauthorizedHandler: true,
      },
    );
  },
  abortShareUpload(token: string, id: string) {
    return request<{ ok: boolean }>(
      `/api/s/${encodeURIComponent(token)}/uploads/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        skipUnauthorizedHandler: true,
      },
    );
  },

  // Admin
  adminListUsers(signal?: AbortSignal) {
    return request<{ users: User[] }>("/api/admin/users", { signal });
  },
  adminCreateUser(input: CreateUserInput) {
    return request<User>("/api/admin/users", {
      method: "POST",
      json: input,
    });
  },
  adminUpdateUser(id: string, input: UpdateUserInput) {
    return request<User>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      json: input,
    });
  },
  adminDeleteUser(id: string, deleteFiles = false) {
    return request<{ ok: boolean; files_deleted?: boolean }>(
      `/api/admin/users/${encodeURIComponent(id)}${deleteFiles ? "?delete_files=1" : ""}`,
      { method: "DELETE" },
    );
  },
  adminRecalculateStorage() {
    return request<{ results: RecalculateResult[] }>("/api/admin/storage/recalculate", {
      method: "POST",
    });
  },
  adminGetSettings(signal?: AbortSignal) {
    return request<AdminSettings>("/api/admin/settings", { signal });
  },
  adminUpdateSettings(input: Partial<AdminSettings>) {
    return request<AdminSettings>("/api/admin/settings", {
      method: "PUT",
      json: input,
    });
  },
  adminListAudit(
    params: { action?: string; status?: string; q?: string; page?: number; limit?: number },
    signal?: AbortSignal,
  ) {
    return request<AuditListResponse>(`/api/admin/audit${buildQuery(params)}`, { signal });
  },

  // Workspace Photos & Albums
  listPhotos(signal?: AbortSignal) {
    return request<PhotosResponse>("/api/photos", { signal });
  },
  createPhotoAlbum(name: string) {
    return request<PhotoAlbum>("/api/photos/albums", {
      method: "POST",
      json: { name },
    });
  },
  deletePhotoAlbum(id: string) {
    return request<{ ok: boolean }>(`/api/photos/albums/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  addPhotoToAlbum(albumId: string, relPath: string) {
    return request<{ ok: boolean }>(`/api/photos/albums/${encodeURIComponent(albumId)}/items`, {
      method: "POST",
      json: { rel_path: relPath },
    });
  },
  removePhotoFromAlbum(albumId: string, relPath: string) {
    return request<{ ok: boolean }>(
      `/api/photos/albums/${encodeURIComponent(albumId)}/items${buildQuery({ path: relPath })}`,
      { method: "DELETE" },
    );
  },

  // File Comments
  listFileComments(path: string, signal?: AbortSignal) {
    return request<{ comments: FileComment[] }>(`/api/files/comments${buildQuery({ path })}`, {
      signal,
    });
  },
  createFileComment(path: string, body: string) {
    return request<FileComment>("/api/files/comments", {
      method: "POST",
      json: { path, body },
    });
  },
  deleteFileComment(id: string) {
    return request<{ ok: boolean }>(`/api/files/comments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  // Notifications & Activity
  listNotifications(signal?: AbortSignal) {
    return request<NotificationsResponse>("/api/notifications", { signal });
  },
  markNotificationRead(input: { id?: string; all?: boolean }) {
    return request<{ ok: boolean }>("/api/notifications/read", {
      method: "POST",
      json: input,
    });
  },

  // Workspace Members & Invites
  listWorkspaceMembers(signal?: AbortSignal) {
    return request<WorkspaceMembersResponse>("/api/workspace/members", { signal });
  },
  createWorkspaceInvite(input: { email: string; role: WorkspaceInviteRole; note?: string }) {
    return request<WorkspaceInvite>("/api/workspace/invites", {
      method: "POST",
      json: input,
    });
  },
  revokeWorkspaceInvite(id: string) {
    return request<{ ok: boolean }>(`/api/workspace/invites/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  // User Preferences
  getPreferences(signal?: AbortSignal) {
    return request<UserPreferences>("/api/auth/preferences", { signal });
  },
  updatePreferences(input: UserPreferences) {
    return request<UserPreferences>("/api/auth/preferences", {
      method: "PUT",
      json: input,
    });
  },
};
