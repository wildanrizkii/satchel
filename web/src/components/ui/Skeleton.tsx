import { cn } from "../../lib/utils";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-[var(--surface-muted)]", className)}
    />
  );
}

export function FileGridSkeleton({ count = 10 }: { count?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading files"
      className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3"
    >
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-3"
        >
          <div className="flex items-center justify-between">
            <Skeleton className="h-5 w-5 rounded" />
            <Skeleton className="h-7 w-7 rounded-md" />
          </div>
          <Skeleton className="h-10 w-10 rounded-lg" />
          <div className="space-y-1.5">
            <Skeleton className={cn("h-4", i % 2 === 0 ? "w-4/5" : "w-3/5")} />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function FileListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading files"
      className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
    >
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left">
        <thead>
          <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
            <th scope="col" className="w-11 px-4 py-3">
              <Skeleton className="h-4 w-4 rounded" />
            </th>
            <th scope="col" className="px-3 py-3">
              File Name
            </th>
            <th scope="col" className="px-3 py-3">
              Location
            </th>
            <th scope="col" className="px-3 py-3">
              File Size
            </th>
            <th scope="col" className="px-3 py-3">
              Last Modified
            </th>
            <th scope="col" className="px-4 py-3 text-right">
              Actions
            </th>
          </tr>
        </thead>
        <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
          {Array.from({ length: rows }).map((_, i) => (
            <tr key={i}>
              <td className="px-4 py-3">
                <Skeleton className="h-4 w-4 rounded" />
              </td>
              <td className="px-3 py-3">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                  <Skeleton
                    className={cn(
                      "h-4",
                      i % 3 === 0 ? "w-44" : i % 3 === 1 ? "w-56" : "w-36",
                    )}
                  />
                </div>
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-20" />
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-14" />
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-24" />
              </td>
              <td className="px-4 py-3 text-right">
                <div className="inline-flex items-center justify-end gap-1">
                  <Skeleton className="h-8 w-8 rounded-lg" />
                  <Skeleton className="h-8 w-8 rounded-lg" />
                  <Skeleton className="h-8 w-8 rounded-lg" />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DriveViewSkeleton({
  isFolderDetail = false,
  isSearching = false,
}: {
  isFolderDetail?: boolean;
  isSearching?: boolean;
}) {
  return (
    <div aria-busy="true" aria-label="Loading files" className="space-y-7">
      {!isSearching && !isFolderDetail && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--fg)]">My Folders</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 shadow-[var(--shadow-card)]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className={cn("h-4", i % 2 === 0 ? "w-28" : "w-36")} />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
                <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
              </div>
            ))}
          </div>
        </section>
      )}

      {!isSearching && !isFolderDetail && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--fg)]">Suggested for You</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5 shadow-[var(--shadow-card)]"
              >
                <Skeleton className="mb-2 h-24 w-full rounded-lg" />
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className={cn("h-3.5", i % 2 === 0 ? "w-2/3" : "w-1/2")} />
                  <Skeleton className="h-3 w-12 shrink-0" />
                </div>
                <Skeleton className="mt-1 h-2.5 w-10" />
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3.5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-[var(--fg)]">
              {isSearching ? "Matching Items" : isFolderDetail ? "Items in Folder" : "My Files"}
            </h2>
            {!isSearching && (
              <Skeleton
                className={cn("h-8 rounded-lg", isFolderDetail ? "w-64" : "w-48")}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isSearching && (
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-9 w-28 rounded-lg" />
                <Skeleton className="h-9 w-9 rounded-lg" />
              </div>
            )}
            <Skeleton className="h-9 w-full sm:w-56 rounded-lg" />
          </div>
        </div>
        <FileListSkeleton rows={5} />
      </section>
    </div>
  );
}

export function PhotosGallerySkeleton({ count = 8 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading photos" className="space-y-8">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-3.5 w-16" />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: count }).map((_, i) => (
            <div
              key={i}
              className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
            >
              <Skeleton className="aspect-[4/3] w-full rounded-none" />
              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className={cn("h-3.5", i % 2 === 0 ? "w-3/4" : "w-2/3")} />
                  <Skeleton className="h-3 w-1/2" />
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <Skeleton className="h-7 w-7 rounded-lg" />
                  <Skeleton className="h-7 w-7 rounded-lg" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function FavoritesViewSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading favorites" className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-[var(--fg)]">Starred Folders</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-[var(--shadow-card)]"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Skeleton className={cn("h-4", i % 2 === 0 ? "w-28" : "w-24")} />
                  <Skeleton className="h-3 w-16" />
                </div>
              </div>
              <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3.5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-[var(--fg)]">Starred Files</h2>
            <Skeleton className="h-8 w-64 rounded-lg" />
          </div>
          <Skeleton className="h-9 w-full sm:w-56 rounded-lg" />
        </div>

        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]">
          <table className="w-full min-w-[620px] border-separate border-spacing-0 text-left">
            <thead>
              <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
                <th scope="col" className="px-4 py-3">
                  File Name
                </th>
                <th scope="col" className="px-3 py-3">
                  Folder
                </th>
                <th scope="col" className="px-3 py-3">
                  File Size
                </th>
                <th scope="col" className="px-3 py-3">
                  Last Modified
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
              {Array.from({ length: rows }).map((_, i) => (
                <tr key={i}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                      <Skeleton className={cn("h-4", i % 2 === 0 ? "w-44" : "w-36")} />
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <Skeleton className="h-3.5 w-20" />
                  </td>
                  <td className="px-3 py-3">
                    <Skeleton className="h-3.5 w-14" />
                  </td>
                  <td className="px-3 py-3">
                    <Skeleton className="h-3.5 w-24" />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <Skeleton className="h-8 w-8 rounded-lg" />
                      <Skeleton className="h-8 w-8 rounded-lg" />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function SharedFilesTableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading shared files"
      className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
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
          {Array.from({ length: rows }).map((_, i) => (
            <tr key={i}>
              <td className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                  <Skeleton className={cn("h-4", i % 2 === 0 ? "w-44" : "w-36")} />
                </div>
              </td>
              <td className="px-3 py-3">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                  <Skeleton className="h-3.5 w-24" />
                </div>
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-5 w-16 rounded-full" />
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-24" />
              </td>
              <td className="px-4 py-3 text-right">
                <div className="inline-flex items-center justify-end gap-1">
                  <Skeleton className="h-8 w-8 rounded-lg" />
                  <Skeleton className="h-8 w-8 rounded-lg" />
                  <Skeleton className="h-8 w-8 rounded-lg" />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SharedWithMeSkeleton({ rows = 4 }: { rows?: number }) {
  return <SharedFilesTableSkeleton rows={rows} />;
}

export function SharedByMeSkeleton({ count = 4 }: { count?: number }) {
  return <SharedFilesTableSkeleton rows={count} />;
}

export function TrashSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading deleted files"
      className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]"
    >
      <table className="w-full min-w-[680px] border-separate border-spacing-0 text-left">
        <thead>
          <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
            <th scope="col" className="px-4 py-3">
              File Name
            </th>
            <th scope="col" className="px-3 py-3">
              Original Location
            </th>
            <th scope="col" className="px-3 py-3">
              Deleted Date
            </th>
            <th scope="col" className="px-3 py-3">
              File Size
            </th>
            <th scope="col" className="px-3 py-3">
              Retention
            </th>
            <th scope="col" className="px-4 py-3 text-right">
              Actions
            </th>
          </tr>
        </thead>
        <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
          {Array.from({ length: rows }).map((_, i) => (
            <tr key={i}>
              <td className="px-4 py-3">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                  <Skeleton className={cn("h-4", i % 2 === 0 ? "w-40" : "w-32")} />
                </div>
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-20" />
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-24" />
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-14" />
              </td>
              <td className="px-3 py-3">
                <Skeleton className="h-3.5 w-16" />
              </td>
              <td className="px-4 py-3 text-right">
                <div className="inline-flex items-center justify-end gap-1.5">
                  <Skeleton className="h-8 w-20 rounded-lg" />
                  <Skeleton className="h-8 w-8 rounded-lg" />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function NotificationsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading notifications" className="space-y-6">
      <section className="space-y-3">
        <Skeleton className="h-5 w-16" />
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] divide-y divide-[var(--border)]">
          {Array.from({ length: rows }).map((_, i) => (
            <div
              key={i}
              className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-start gap-3">
                <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
                <div className="min-w-0 space-y-1.5 pt-0.5">
                  <Skeleton className={cn("h-4", i % 2 === 0 ? "w-72 max-w-full" : "w-56 max-w-full")} />
                  <Skeleton className="h-3 w-36" />
                </div>
              </div>
              <div className="flex items-center gap-3 pl-13 sm:pl-0 shrink-0">
                <Skeleton className="h-8 w-24 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function SettingsViewSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading settings" className="space-y-6">
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-5">
        <div className="border-b border-[var(--border)] pb-4 space-y-1.5">
          <h2 className="text-base font-semibold text-[var(--fg)]">Account Profile</h2>
          <p className="text-sm text-[var(--fg-muted)]">
            Your public identity shown to teammates on shared files and comments.
          </p>
        </div>

        <div className="flex items-center gap-3.5">
          <Skeleton className="h-12 w-12 shrink-0 rounded-full" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-40" />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="space-y-1.5">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-9 w-full rounded-lg" />
            </div>
          ))}
          <div className="space-y-1.5 sm:col-span-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-full rounded-lg" />
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-5">
        <div className="border-b border-[var(--border)] pb-4 space-y-1.5">
          <h2 className="text-base font-semibold text-[var(--fg)]">Workspace Preferences</h2>
          <p className="text-sm text-[var(--fg-muted)]">
            Customize regional formatting, file syncing, and dashboard display defaults.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="space-y-1.5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-9 w-full rounded-lg" />
            </div>
          ))}
        </div>

        <div className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between gap-4 py-3.5">
              <div className="space-y-1.5 min-w-0 flex-1">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3 w-72 max-w-full" />
              </div>
              <Skeleton className="h-6 w-[42px] shrink-0 rounded-full" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

export function AdminUsersSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat daftar pengguna"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="hidden lg:grid lg:grid-cols-[minmax(0,1.4fr)_110px_minmax(0,1.2fr)_100px_132px] items-center gap-4 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-medium text-[var(--fg-muted)]">
        <span>Pengguna</span>
        <span>Peran</span>
        <span>Terpakai / Kuota</span>
        <span>Status</span>
        <span className="text-right">Aksi</span>
      </div>
      <div className="divide-y divide-[var(--border)]">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="flex flex-col lg:grid lg:grid-cols-[minmax(0,1.4fr)_110px_minmax(0,1.2fr)_100px_132px] lg:items-center gap-3 lg:gap-4 px-4 py-3.5"
          >
            <div className="min-w-0 space-y-0.5">
              <Skeleton className="h-5 w-36 max-w-full" />
              <Skeleton className="h-3.5 w-24" />
            </div>
            <div>
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <div>
              <Skeleton className="h-4 w-28" />
            </div>
            <div className="hidden lg:block">
              <Skeleton className="h-5 w-14 rounded-full" />
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <Skeleton className="h-8 w-20 rounded-md" />
              <Skeleton className="h-9 w-9 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AdminSettingsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Memuat pengaturan" className="space-y-4">
      <div className="space-y-1.5">
        <p className="text-sm font-medium text-[var(--fg)]">Masa simpan Sampah (hari)</p>
        <Skeleton className="h-10 w-full max-w-[180px] rounded-lg" />
        <p className="text-xs text-[var(--fg-muted)]">
          Item di Sampah akan dihapus permanen setelah melewati jumlah hari ini.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-[var(--fg)]">Kuota bawaan pengguna</p>
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      </div>
      <div className="flex min-h-[44px] items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5">
        <div className="min-w-0">
          <span className="block text-sm font-medium text-[var(--fg)]">
            Nonaktifkan pendaftaran mandiri
          </span>
          <span className="block text-xs text-[var(--fg-muted)]">
            Akun baru hanya dapat dibuat oleh administrator.
          </span>
        </div>
        <Skeleton className="h-6 w-[42px] shrink-0 rounded-full" />
      </div>
      <div className="flex justify-end pt-1">
        <Skeleton className="h-9 w-40 rounded-lg" />
      </div>
    </div>
  );
}

export function AdminAuditSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat log audit"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="hidden lg:grid lg:grid-cols-[150px_190px_88px_128px_minmax(220px,1fr)] items-center gap-3 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5 text-xs font-medium text-[var(--fg-muted)]">
        <span>Waktu</span>
        <span>Aksi</span>
        <span>Status</span>
        <span>IP</span>
        <span>Target / Detail</span>
      </div>
      <div className="divide-y divide-[var(--border)]">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="flex flex-col lg:grid lg:grid-cols-[150px_190px_88px_128px_minmax(220px,1fr)] lg:items-center gap-2 lg:gap-3 px-4 py-3"
          >
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-5 w-14 rounded-full" />
            <Skeleton className="hidden lg:block h-3.5 w-24" />
            <Skeleton className="hidden lg:block h-3.5 w-48 max-w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function StorageViewSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading storage summary" className="space-y-6">
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6 shadow-[var(--shadow-card)] space-y-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-2">
            <Skeleton className="h-7 w-52 max-w-full" />
            <Skeleton className="h-4 w-72 max-w-full" />
          </div>
          <Skeleton className="h-5 w-20" />
        </div>
        <Skeleton className="h-2.5 w-full rounded-full" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="flex h-[66px] items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5"
            >
              <div className="flex items-center gap-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-16" />
                  <Skeleton className="h-3 w-12" />
                </div>
              </div>
              <Skeleton className="h-4 w-12" />
            </div>
          ))}
        </div>
      </div>

      <section className="space-y-3.5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-[var(--fg)]">Largest Files</h2>
            <Skeleton className="h-3.5 w-20" />
          </div>
          <Skeleton className="h-9 w-full sm:w-60 rounded-lg" />
        </div>

        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)]">
          <table className="w-full min-w-[640px] border-separate border-spacing-0 text-left">
            <thead>
              <tr className="text-xs font-medium text-[var(--fg-muted)] [&_th]:border-b [&_th]:border-[var(--border)] [&_th]:bg-[var(--bg)]">
                <th scope="col" className="px-4 py-3">
                  File Name
                </th>
                <th scope="col" className="px-3 py-3">
                  Folder
                </th>
                <th scope="col" className="px-3 py-3">
                  File Size
                </th>
                <th scope="col" className="px-3 py-3">
                  Last Modified
                </th>
                <th scope="col" className="px-4 py-3 text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody className="text-sm [&_td]:border-b [&_td]:border-[var(--border)] [&_tr:last-child_td]:border-b-0">
              {Array.from({ length: 5 }).map((_, i) => (
                <tr key={i}>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                      <Skeleton className={cn("h-4", i % 2 === 0 ? "w-44" : "w-36")} />
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <Skeleton className="h-3.5 w-20" />
                  </td>
                  <td className="px-3 py-3">
                    <Skeleton className="h-3.5 w-14" />
                  </td>
                  <td className="px-3 py-3">
                    <Skeleton className="h-3.5 w-24" />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <Skeleton className="h-8 w-8 rounded-lg" />
                      <Skeleton className="h-8 w-28 rounded-lg" />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function SessionSkeleton() {
  const showAdmin =
    typeof window !== "undefined" &&
    (() => {
      try {
        return window.localStorage.getItem("satchel_last_is_admin") === "1";
      } catch {
        return false;
      }
    })();
  const cachedFolderCount =
    typeof window !== "undefined"
      ? (() => {
          try {
            const raw = window.localStorage.getItem("satchel_sidebar_folders");
            if (!raw) return 0;
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? Math.min(parsed.length, 5) : 0;
          } catch {
            return 0;
          }
        })()
      : 0;

  return (
    <div
      aria-busy="true"
      aria-label="Loading session"
      className="flex min-h-dvh w-full bg-[var(--bg)]"
    >
      <div className="hidden lg:flex lg:w-[240px] lg:shrink-0 lg:flex-col border-r border-[var(--border)] bg-[var(--surface)]">
        <div className="flex h-16 shrink-0 items-center gap-2.5 px-4 border-b border-[var(--border)]">
          <Skeleton className="h-7 w-7 rounded-lg" />
          <Skeleton className="h-5 w-20" />
        </div>
        <div className="space-y-5 px-3 py-4 flex-1">
          <div className="space-y-1">
            <div className="px-3 pb-0.5">
              <Skeleton className="h-3.5 w-12" />
            </div>
            <div className="space-y-0.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-[36px] w-full rounded-lg" />
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <div className="px-3 pb-0.5">
              <Skeleton className="h-3.5 w-20" />
            </div>
            <div className="space-y-0.5">
              {Array.from({ length: 2 }).map((_, i) => (
                <Skeleton key={i} className="h-[36px] w-full rounded-lg" />
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <div className="px-3 pb-0.5">
              <Skeleton className="h-3.5 w-14" />
            </div>
            <div className="space-y-0.5">
              {Array.from({ length: showAdmin ? 2 : 1 }).map((_, i) => (
                <Skeleton key={i} className="h-[36px] w-full rounded-lg" />
              ))}
            </div>
          </div>
          {cachedFolderCount > 0 && (
            <div className="space-y-1">
              <div className="px-3 pb-0.5">
                <Skeleton className="h-3.5 w-14" />
              </div>
              <div className="space-y-0.5">
                {Array.from({ length: cachedFolderCount }).map((_, i) => (
                  <Skeleton key={i} className="h-[34px] w-full rounded-lg" />
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="shrink-0 px-3 pb-4 pt-2">
          <div className="min-h-[74px] rounded-xl px-3 py-2.5">
            <div className="flex h-4 items-center justify-between mb-2">
              <Skeleton className="h-3.5 w-14" />
              <Skeleton className="h-3.5 w-8" />
            </div>
            <Skeleton className="h-1.5 w-full rounded-full mb-2" />
            <Skeleton className="h-4 w-36 max-w-full" />
          </div>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-16 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-6">
          <Skeleton className="h-9 w-full max-w-[400px] rounded-lg" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-9 rounded-lg" />
            <Skeleton className="h-9 w-32 rounded-lg" />
            <Skeleton className="h-7 w-7 rounded-full" />
          </div>
        </div>
        <div className="flex-1 px-4 py-5 sm:px-6 sm:py-6 space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-2 min-w-0">
              <Skeleton className="h-7 w-44 max-w-full" />
              <Skeleton className="h-4 w-72 max-w-full" />
            </div>
            <Skeleton className="h-9 w-36 rounded-lg shrink-0" />
          </div>
          <FileListSkeleton rows={6} />
        </div>
      </div>
    </div>
  );
}
