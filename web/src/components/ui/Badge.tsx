import type { HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export type BadgeVariant = "neutral" | "accent" | "success" | "warning" | "danger";

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const variantClasses: Record<BadgeVariant, string> = {
  neutral: "bg-[var(--surface-muted)] text-[var(--fg)]",
  accent: "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]",
  success: "bg-[var(--success-soft)] text-[var(--success-soft-fg)]",
  warning: "bg-[var(--warning-soft)] text-[var(--warning-soft-fg)]",
  danger: "bg-[var(--danger-soft)] text-[var(--danger-soft-fg)]",
};

export function Badge({ className, variant = "neutral", ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        variantClasses[variant],
        className,
      )}
      {...props}
    />
  );
}
