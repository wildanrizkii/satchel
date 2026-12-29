import { Ban, CheckCheck, Info, Loader2, TriangleAlert, X } from "lucide-react";
import { Toaster as SonnerToaster, type ToasterProps } from "sonner";

export function Toaster({
  closeButton = true,
  position = "top-center",
  duration = 4000,
  ...props
}: Omit<ToasterProps, "theme">) {
  return (
    <SonnerToaster
      position={position}
      closeButton={closeButton}
      duration={duration}
      className="toaster group"
      icons={{
        success: <CheckCheck aria-hidden="true" className="h-4 w-4" />,
        info: <Info aria-hidden="true" className="h-4 w-4" />,
        warning: <TriangleAlert aria-hidden="true" className="h-4 w-4" />,
        error: <Ban aria-hidden="true" className="h-4 w-4" />,
        loading: <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />,
        close: <X aria-hidden="true" className="h-4 w-4" />,
      }}
      toastOptions={{
        classNames: {
          toast: "satchel-toast",
          content: "satchel-toast-content",
          title: "satchel-toast-title",
          description: "satchel-toast-description",
          icon: "satchel-toast-icon",
          closeButton: "satchel-toast-close",
          default: "satchel-toast-default",
          info: "satchel-toast-info",
          success: "satchel-toast-success",
          warning: "satchel-toast-warning",
          error: "satchel-toast-error",
          loading: "satchel-toast-loading",
        },
      }}
      {...props}
    />
  );
}
