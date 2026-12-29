import { LayoutGrid, List } from "lucide-react";
import { cn } from "../../lib/utils";

export type ViewMode = "list" | "grid";

export interface ViewModeToggleProps {
  value: ViewMode;
  onChange: (value: ViewMode) => void;
  className?: string;
}

export function ViewModeToggle({ value, onChange, className }: ViewModeToggleProps) {
  return (
    <div
      role="group"
      aria-label="Mode tampilan"
      className={cn(
        "inline-flex rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-0.5",
        className,
      )}
    >
      <button
        type="button"
        aria-pressed={value === "list"}
        aria-label="Tampilan daftar"
        onClick={() => onChange("list")}
        className={cn(
          "inline-flex min-h-[40px] min-w-[40px] sm:min-h-[30px] sm:min-w-[30px] items-center justify-center rounded-md transition-colors",
          value === "list"
            ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]"
            : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
        )}
      >
        <List className="h-4 w-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-pressed={value === "grid"}
        aria-label="Tampilan grid"
        onClick={() => onChange("grid")}
        className={cn(
          "inline-flex min-h-[40px] min-w-[40px] sm:min-h-[30px] sm:min-w-[30px] items-center justify-center rounded-md transition-colors",
          value === "grid"
            ? "bg-[var(--accent-soft)] text-[var(--accent-soft-fg)]"
            : "text-[var(--fg-muted)] hover:text-[var(--fg)]",
        )}
      >
        <LayoutGrid className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
