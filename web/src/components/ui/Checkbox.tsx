import { Check, Minus } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "../../lib/utils";

export type CheckedState = boolean | "indeterminate";

export interface CheckboxProps {
  checked: CheckedState;
  onCheckedChange: (checked: boolean) => void;
  "aria-label"?: string;
  disabled?: boolean;
  tabIndex?: number;
  className?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  "aria-label": ariaLabel,
  disabled = false,
  tabIndex,
  className,
}: CheckboxProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isIndeterminate = checked === "indeterminate";
  const isChecked = checked === true;

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = isIndeterminate;
    }
  }, [isIndeterminate]);

  return (
    <span
      className={cn(
        "relative inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors duration-150",
        isChecked || isIndeterminate
          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
          : "border-[var(--border-strong)] bg-[var(--surface)] hover:border-[var(--fg-muted)]",
        disabled && "opacity-50",
        className,
      )}
    >
      <input
        ref={inputRef}
        type="checkbox"
        checked={isChecked}
        disabled={disabled}
        tabIndex={tabIndex}
        aria-label={ariaLabel}
        onChange={(e) => onCheckedChange(e.target.checked)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      {isIndeterminate ? (
        <Minus className="pointer-events-none h-3 w-3 stroke-[2.5]" aria-hidden="true" />
      ) : isChecked ? (
        <Check className="pointer-events-none h-3 w-3 stroke-[2.5]" aria-hidden="true" />
      ) : null}
    </span>
  );
}
