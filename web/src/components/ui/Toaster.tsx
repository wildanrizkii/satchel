import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { Toaster as SonnerToaster } from "sonner";

interface ToasterProps {
  theme: "light" | "dark";
}

export function Toaster({ theme }: ToasterProps) {
  return (
    <SonnerToaster
      theme={theme}
      position="bottom-right"
      closeButton
      duration={4000}
      icons={{
        success: <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />,
        error: <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />,
        warning: <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />,
        info: <Info className="h-4 w-4 shrink-0" aria-hidden="true" />,
      }}
      toastOptions={{
        classNames: {
          toast: "satchel-toast",
          success: "satchel-toast-success",
          error: "satchel-toast-error",
          warning: "satchel-toast-warning",
          info: "satchel-toast-info",
        },
      }}
    />
  );
}
