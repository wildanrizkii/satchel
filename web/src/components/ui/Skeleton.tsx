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
    <div aria-busy="true" aria-label="Memuat daftar file" className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-4 w-14" />
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3">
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
    </div>
  );
}

export function FileListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat daftar file"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="hidden md:grid grid-cols-[40px_minmax(0,2fr)_110px_170px_44px] items-center gap-3 rounded-t-xl border-b border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2.5">
        <Skeleton className="mx-auto h-4 w-4 rounded" />
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-3 w-16" />
        <span />
      </div>
      <div className="divide-y divide-[var(--border)]">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-3 md:grid md:grid-cols-[40px_minmax(0,2fr)_110px_170px_44px] px-3 py-2.5"
          >
            <Skeleton className="mx-auto h-4 w-4 shrink-0 rounded" />
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className={cn("h-4", i % 3 === 0 ? "w-2/5" : i % 3 === 1 ? "w-3/5" : "w-1/2")} />
                <Skeleton className="h-3 w-28 md:hidden" />
              </div>
            </div>
            <Skeleton className="hidden md:block h-3.5 w-14" />
            <Skeleton className="hidden md:block h-3.5 w-28" />
            <Skeleton className="h-8 w-8 shrink-0 rounded-lg md:justify-self-end" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SharedWithMeSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat item yang dibagikan"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="hidden md:grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_140px_120px_auto] items-center gap-4 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 py-2.5">
        <Skeleton className="h-3 w-14" />
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-10" />
        <Skeleton className="h-3 w-20" />
        <span className="w-16" />
      </div>
      <div className="divide-y divide-[var(--border)]">
        {Array.from({ length: rows }).map((_, i) => (
          <div
            key={i}
            className="flex flex-col md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_140px_120px_auto] md:items-center gap-3 md:gap-4 px-4 py-3.5"
          >
            <div className="flex items-center gap-3">
              <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className={cn("h-4", i % 2 === 0 ? "w-1/2" : "w-2/5")} />
                <Skeleton className="h-3 w-28 md:hidden" />
              </div>
            </div>
            <Skeleton className="hidden md:block h-4 w-24" />
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="hidden md:block h-3.5 w-20" />
            <Skeleton className="h-8 w-20 rounded-lg self-end md:justify-self-end" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SharedByMeSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-label="Memuat tautan berbagi" className="space-y-3">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
        >
          <div className="min-w-0 flex-1 space-y-2.5">
            <div className="flex items-start gap-3">
              <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className={cn("h-4", i % 2 === 0 ? "w-48" : "w-64 max-w-full")} />
                <Skeleton className="h-3 w-56 max-w-full" />
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5 pl-12">
              <Skeleton className="h-5 w-14 rounded-full" />
              <Skeleton className="h-5 w-24 rounded-full" />
              <Skeleton className="h-5 w-16 rounded-full" />
            </div>
            <div className="flex flex-wrap gap-4 pl-12">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-3 w-32" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-12 lg:pl-0 shrink-0">
            <Skeleton className="h-8 w-28 rounded-lg" />
            <Skeleton className="h-8 w-16 rounded-lg" />
            <Skeleton className="h-8 w-20 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function TrashSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat daftar sampah"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]"
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 px-4 py-3.5"
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn("h-4", i % 2 === 0 ? "w-52 max-w-full" : "w-40 max-w-full")} />
              <Skeleton className="h-3 w-64 max-w-full" />
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                <Skeleton className="h-3 w-14" />
                <Skeleton className="h-3 w-28" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-12 lg:pl-0 shrink-0">
            <Skeleton className="h-8 w-24 rounded-lg" />
            <Skeleton className="h-8 w-32 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function AdminUsersSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat daftar pengguna"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]"
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
            <div className="space-y-1.5 flex-1">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3 w-24" />
            </div>
          </div>
          <Skeleton className="h-6 w-16 rounded-full" />
          <Skeleton className="h-4 w-28" />
          <div className="flex gap-2">
            <Skeleton className="h-8 w-8 rounded-lg" />
            <Skeleton className="h-8 w-8 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function AdminSettingsSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat pengaturan"
      className="space-y-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6"
    >
      <div className="space-y-2">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-10 w-full max-w-xs rounded-lg" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-4 w-52" />
        <Skeleton className="h-10 w-full max-w-md rounded-lg" />
      </div>
      <div className="flex items-center justify-between gap-4 pt-2">
        <div className="space-y-1.5 flex-1">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-64 max-w-full" />
        </div>
        <Skeleton className="h-6 w-11 rounded-full" />
      </div>
      <Skeleton className="h-9 w-36 rounded-lg" />
    </div>
  );
}

export function AdminAuditSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat log audit"
      className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]"
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="grid grid-cols-2 md:grid-cols-[150px_160px_80px_120px_minmax(0,1fr)] gap-3 px-4 py-3">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-5 w-14 rounded-full" />
          <Skeleton className="hidden md:block h-3.5 w-24" />
          <Skeleton className="hidden md:block h-3.5 w-48" />
        </div>
      ))}
    </div>
  );
}

export function SessionSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Memuat sesi"
      className="flex min-h-dvh w-full bg-[var(--bg)]"
    >
      <div className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col border-r border-[var(--border)] bg-[var(--surface)] p-4 space-y-6">
        <div className="flex items-center gap-2.5 h-8">
          <Skeleton className="h-7 w-7 rounded-lg" />
          <Skeleton className="h-5 w-20" />
        </div>
        <div className="space-y-2 flex-1">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full rounded-lg" />
          ))}
        </div>
        <div className="space-y-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-1.5 w-full rounded-full" />
          <Skeleton className="h-3 w-36" />
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-16 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-5">
          <Skeleton className="h-9 w-full max-w-md rounded-lg" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-20 rounded-lg" />
            <Skeleton className="h-9 w-9 rounded-lg" />
            <Skeleton className="h-9 w-9 rounded-full" />
          </div>
        </div>
        <div className="flex-1 p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between">
            <Skeleton className="h-7 w-32" />
            <Skeleton className="h-9 w-48 rounded-lg" />
          </div>
          <FileListSkeleton rows={6} />
        </div>
      </div>
    </div>
  );
}
