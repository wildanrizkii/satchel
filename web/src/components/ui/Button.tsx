import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "soft";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    "bg-[var(--accent)] text-[var(--accent-fg)] border border-transparent hover:bg-[var(--accent-hover)] active:brightness-95",
  secondary:
    "bg-[var(--surface)] text-[var(--fg)] border border-[var(--border-strong)] hover:bg-[var(--surface-elevated)] active:bg-[var(--surface-muted)]",
  ghost:
    "bg-transparent text-[var(--fg)] border border-transparent hover:bg-[var(--surface-elevated)] active:bg-[var(--surface-muted)]",
  danger:
    "bg-[var(--danger)] text-[var(--danger-fg)] border border-transparent hover:bg-[var(--danger-hover)] active:brightness-95",
  soft:
    "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)] border border-transparent hover:brightness-95 active:brightness-90",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "min-h-[44px] sm:min-h-[32px] px-3 text-xs font-medium rounded-md gap-1.5",
  md: "min-h-[44px] sm:min-h-[36px] px-3.5 text-sm font-medium rounded-lg gap-2",
  lg: "min-h-[44px] px-4 text-sm font-semibold rounded-lg gap-2",
  icon: "min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] p-0 rounded-lg justify-center",
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "secondary", size = "md", type = "button", ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          "inline-flex items-center justify-center whitespace-nowrap select-none transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none",
          variantClasses[variant],
          sizeClasses[size],
          className,
        )}
        {...props}
      />
    );
  },
);

Button.displayName = "Button";
