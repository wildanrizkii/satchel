export type UserRole = "admin" | "user";

export type EntryKind = "file" | "dir";

export type ShareMode = "token" | "users";

export type SharePermission = "viewer" | "uploader" | "editor";

export type SortField = "name" | "size" | "modtime";

export type SortDirection = "asc" | "desc";

export interface User {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  role: UserRole;
  quota_bytes: number | null;
  used_bytes: number;
  disabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface UpdateProfileInput {
  display_name?: string;
  username?: string;
  email?: string | null;
  current_password?: string;
}

export interface ChangePasswordInput {
  current_password: string;
  new_password: string;
}

export interface ActiveSessionInfo {
  id: string;
  ip: string;
  user_agent: string;
  created_at: string;
  expires_at: string;
  last_seen_at: string;
  current: boolean;
}

export interface RecentFileEntry extends FileEntry {
  last_opened_at: string;
}

export interface StorageCategorySummary {
  key: string;
  label: string;
  bytes: number;
  count: number;
}

export interface StorageLargestFile extends FileEntry {
  category: string;
}

export interface StorageSummary {
  total_bytes: number;
  used_bytes: number;
  quota_bytes: number;
  total_files: number;
  total_folders: number;
  trash_bytes: number;
  trash_count: number;
  categories: StorageCategorySummary[];
  largest_files: StorageLargestFile[];
  truncated: boolean;
}

export interface AuthSession {
  user: User;
  effective_quota_bytes: number;
  chunk_size: number;
  base_url: string;
}

export interface DirectoryEntry {
  id: string;
  username: string;
  display_name: string;
}

export interface FileEntry {
  name: string;
  rel_path: string;
  kind: EntryKind;
  size: number;
  mod_time: string;
  mime_type: string;
}

export interface FileListResponse {
  path: string;
  entries: FileEntry[];
}

export interface FileSearchResponse {
  entries: FileEntry[];
  truncated: boolean;
}

export interface TrashItem {
  id: string;
  owner_id: string;
  original_rel_path: string;
  original_name: string;
  kind: EntryKind;
  size_bytes: number;
  deleted_by_user_id: string | null;
  deleted_at: string;
  purge_after: string;
}

export interface ShareUser {
  user_id: string;
  username: string;
  display_name: string;
  permission_override: SharePermission | null;
}

export interface ShareUserInput {
  user_id: string;
  permission_override: SharePermission | null;
}

export interface Share {
  id: string;
  token: string;
  owner_id: string;
  owner_name: string;
  target_rel_path: string;
  target_kind: EntryKind;
  mode: ShareMode;
  permission: SharePermission;
  has_passcode: boolean;
  expires_at: string | null;
  max_downloads: number | null;
  download_count: number;
  max_upload_bytes: number | null;
  max_file_size_bytes: number | null;
  uploaded_bytes: number;
  revoked_at: string | null;
  label: string;
  created_at: string;
  users: ShareUser[];
  effective_perm?: SharePermission;
  trashed: boolean;
  broken: boolean;
}

export interface SharedWithMeItem {
  token: string;
  owner_name: string;
  target_name: string;
  target_kind: EntryKind;
  effective_perm: SharePermission;
  label: string;
  expires_at: string | null;
  created_at: string;
}

export interface PublicShareInfo {
  token: string;
  mode: ShareMode;
  target_kind: EntryKind;
  target_name: string;
  effective_perm: SharePermission | "";
  requires_passcode: boolean;
  unlocked: boolean;
  requires_login: boolean;
  expires_at: string | null;
  max_upload_bytes: number | null;
  max_file_size_bytes: number | null;
  uploaded_bytes: number;
  owner_remaining_bytes?: number | null;
  effective_remaining_upload_bytes?: number | null;
  chunk_size: number;
  label: string;
}

export interface CreateShareInput {
  target_rel_path: string;
  mode: ShareMode;
  permission: SharePermission;
  passcode?: string;
  expires_at?: string | null;
  max_downloads?: number | null;
  max_upload_bytes?: number | null;
  max_file_size_bytes?: number | null;
  label?: string;
  users?: ShareUserInput[];
}

export interface UpdateShareInput {
  permission?: SharePermission;
  passcode?: string;
  expires_at?: string | null;
  max_downloads?: number | null;
  max_upload_bytes?: number | null;
  max_file_size_bytes?: number | null;
  label?: string;
  users?: ShareUserInput[];
}

export interface UploadSession {
  id: string;
  owner_id?: string;
  share_id?: string;
  dest_rel_path: string;
  filename: string;
  total_size: number;
  chunk_size: number;
  total_chunks: number;
  received_chunks: number[];
  expires_at: string;
}

export interface UploadCompleteResponse {
  path: string;
  size: number;
}

export interface AuditEntry {
  id: number;
  time: string;
  actor_user_id: string | null;
  share_id: string | null;
  action: string;
  status: string;
  ip: string;
  target_path: string;
  details: string;
}

export interface AuditListResponse {
  entries: AuditEntry[];
  total: number;
  page: number;
  limit: number;
}

export interface AdminSettings {
  trash_retention_days: number;
  default_quota_bytes: number;
  registration_disabled: boolean;
}

export interface CreateUserInput {
  username: string;
  display_name: string;
  role: UserRole;
  password: string;
  quota_bytes?: number | null;
}

export interface UpdateUserInput {
  display_name?: string;
  role?: UserRole;
  password?: string;
  quota_bytes?: number | null;
  disabled?: boolean;
}

export interface RecalculateResult {
  user_id: string;
  username: string;
  used_bytes: number;
}

export interface PhotoEntry {
  name: string;
  rel_path: string;
  size: number;
  mod_time: string;
  mime_type: string;
  width: number;
  height: number;
  starred: boolean;
  album_ids: string[];
}

export interface PhotoAlbum {
  id: string;
  name: string;
  count: number;
  created_at: string;
}

export interface PhotosResponse {
  photos: PhotoEntry[];
  albums: PhotoAlbum[];
  total_count: number;
  total_bytes: number;
}

export interface FileComment {
  id: string;
  target_rel_path: string;
  author_user_id: string;
  author_username: string;
  author_name: string;
  body: string;
  created_at: string;
}

export type NotificationKind = "comment" | "share" | "upload" | "invite" | "system";

export interface NotificationItem {
  id: string;
  actor_name: string;
  kind: NotificationKind;
  message: string;
  target_path: string;
  target_name: string;
  read_at: string | null;
  created_at: string;
}

export interface NotificationsResponse {
  notifications: NotificationItem[];
  unread_count: number;
}

export interface WorkspaceMember {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  role: UserRole;
}

export type WorkspaceInviteRole = "admin" | "editor" | "viewer";

export interface WorkspaceInvite {
  id: string;
  email: string;
  role: WorkspaceInviteRole;
  note: string;
  status: string;
  created_at: string;
}

export interface WorkspaceMembersResponse {
  members: WorkspaceMember[];
  invites: WorkspaceInvite[];
  invite_link: string;
}

export interface UserPreferences {
  workspace_name: string;
  job_role: string;
  language: string;
  timezone: string;
  auto_sync: boolean;
  show_file_extensions: boolean;
  show_suggested_files: boolean;
  notify_comments: boolean;
  notify_shares: boolean;
  notify_storage_alerts: boolean;
}
