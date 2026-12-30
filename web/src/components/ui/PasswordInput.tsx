import { Eye, EyeOff } from "lucide-react";
import { forwardRef, useState, type InputHTMLAttributes } from "react";
import { cn } from "../../lib/utils";
import { Input } from "./Input";

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  hasError?: boolean;
  show?: boolean;
  onToggleShow?: () => void;
}

export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, disabled, hasError = false, show: controlledShow, onToggleShow, ...props }, ref) => {
    const [internalShow, setInternalShow] = useState(false);
    const isControlled = controlledShow !== undefined;
    const visible = isControlled ? controlledShow : internalShow;
    const handleToggle = () => {
      if (isControlled && onToggleShow) {
        onToggleShow();
      } else {
        setInternalShow((prev) => !prev);
      }
    };

    return (
      <div className="relative">
        <Input
          ref={ref}
          type={visible ? "text" : "password"}
          disabled={disabled}
          hasError={hasError}
          className={cn("pr-11 text-base sm:text-sm", className)}
          {...props}
        />
        <button
          type="button"
          data-lookout="reveal"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggle}
          disabled={disabled}
          className="absolute right-0 top-0 inline-flex h-full w-11 items-center justify-center rounded-r-lg text-[var(--fg-muted)] hover:text-[var(--fg)] disabled:opacity-50"
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>
    );
  },
);

PasswordInput.displayName = "PasswordInput";
