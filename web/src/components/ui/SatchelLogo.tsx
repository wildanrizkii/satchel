import { cn } from "../../lib/utils";

interface SatchelLogoProps {
  className?: string;
  size?: number;
}

export function SatchelLogo({ className, size = 28 }: SatchelLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <rect width="32" height="32" rx="8" fill="var(--accent)" />
      <path
        d="M12.2 10V8.4c0-1 .8-1.8 1.8-1.8h4c1 0 1.8.8 1.8 1.8V10"
        stroke="var(--accent-fg)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect x="6" y="10" width="20" height="15" rx="3" fill="var(--accent-fg)" />
      <path
        d="M6 13.5c0-1.93 1.57-3.5 3.5-3.5h13c1.93 0 3.5 1.57 3.5 3.5V15c0 1.4-.96 2.6-2.32 2.93L16 19.75l-7.68-1.82A3.01 3.01 0 0 1 6 15v-1.5Z"
        fill="var(--accent)"
        fillOpacity="0.22"
        stroke="var(--accent)"
        strokeOpacity="0.38"
        strokeWidth="1"
      />
      <rect x="13.75" y="16.25" width="4.5" height="5" rx="1.2" fill="var(--accent)" />
    </svg>
  );
}
