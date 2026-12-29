import { forwardRef, type InputHTMLAttributes, type LabelHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, hasError = false, ...props }, ref) => {
    return (
      <input
        ref={ref}
        aria-invalid={hasError || undefined}
        className={cn(
          "w-full min-h-[44px] sm:min-h-[36px] rounded-lg border bg-[var(--surface)] px-3 text-sm text-[var(--fg)] placeholder:text-[var(--fg-muted)] transition-colors duration-150 disabled:opacity-50",
          hasError
            ? "border-[var(--danger)]"
            : "border-[var(--border-strong)] hover:border-[var(--fg-muted)]",
          className,
        )}
        {...props}
      />
    );
  },
);

Input.displayName = "Input";

export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      className={cn("block text-sm font-medium text-[var(--fg)]", className)}
      {...props}
    />
  );
}
