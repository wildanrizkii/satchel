import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Button } from "./Button";

export interface InlineAlertProps {
  children: ReactNode;
  variant?: "danger" | "warning" | "info";
  className?: string;
}

const ALERT_STYLES: Record<NonNullable<InlineAlertProps["variant"]>, string> = {
  danger: "border-[var(--danger)]/30 bg-[var(--danger-soft)] text-[var(--danger-soft-fg)]",
  warning: "border-[var(--warning)]/30 bg-[var(--warning-soft)] text-[var(--warning-soft-fg)]",
  info: "border-[var(--border)] bg-[var(--surface-elevated)] text-[var(--fg)]",
};

export function InlineAlert({ children, variant = "danger", className }: InlineAlertProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm",
        ALERT_STYLES[variant],
        className,
      )}
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export interface ErrorStateProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function ErrorState({
  message,
  onRetry,
  retryLabel = "Coba lagi",
  className,
}: ErrorStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      <div className="flex items-start gap-2.5 text-sm text-[var(--danger-soft-fg)]">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry} className="self-start sm:self-auto">
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export interface EmptyStateProps {
  icon: ReactNode;
  title: string;
  description: string;
  actions?: ReactNode;
  dashed?: boolean;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  dashed = false,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "rounded-xl border bg-[var(--surface)] px-6 py-12 text-center",
        dashed ? "border-dashed border-[var(--border-strong)]" : "border-[var(--border)]",
        className,
      )}
    >
      <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-elevated)] text-[var(--fg-muted)]">
        {icon}
      </div>
      <p className="text-sm font-semibold text-[var(--fg)]">{title}</p>
      <p className="mt-1 text-sm text-[var(--fg-muted)]">{description}</p>
      {actions && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{actions}</div>
      )}
    </div>
  );
}
