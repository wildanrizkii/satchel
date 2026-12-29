import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../../lib/utils";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

interface DialogContentProps extends ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  title: string;
  description?: string;
  children: ReactNode;
  hideCloseButton?: boolean;
  size?: "sm" | "md" | "lg";
}

const sizeClasses: Record<NonNullable<DialogContentProps["size"]>, string> = {
  sm: "max-w-sm",
  md: "max-w-lg",
  lg: "max-w-2xl",
};

export function DialogContent({
  title,
  description,
  children,
  className,
  hideCloseButton = false,
  size = "md",
  ...props
}: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay
        data-satchel-overlay=""
        className="fixed inset-0 z-50 bg-black/50"
      />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
        <DialogPrimitive.Content
          data-satchel-dialog=""
          className={cn(
            "relative w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] p-5 sm:p-6 shadow-[var(--shadow-dialog)] focus:outline-none max-h-[calc(100dvh-2rem)] overflow-y-auto",
            sizeClasses[size],
            className,
          )}
          {...props}
        >
          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-base font-semibold tracking-[-0.01em] text-[var(--fg)]">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-[var(--fg-muted)]">
                  {description}
                </DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">
                  {title}
                </DialogPrimitive.Description>
              )}
            </div>
            {!hideCloseButton && (
              <DialogPrimitive.Close
                aria-label="Close"
                className="-mr-1.5 -mt-1.5 inline-flex min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] items-center justify-center rounded-lg text-[var(--fg-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--fg)] transition-colors"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </DialogPrimitive.Close>
            )}
          </div>
          {children}
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Portal>
  );
}
