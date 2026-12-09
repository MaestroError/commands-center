import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/cn";

const tones = {
  success: "border-success-border bg-success-surface text-success-foreground",
  error: "border-danger-border bg-danger-surface text-danger-foreground",
  warning: "border-warning-border bg-warning-surface text-warning-foreground",
} as const;

export type ToastProps = {
  variant: keyof typeof tones;
  children: ReactNode;
  onDismiss: () => void;
};

export function Toast({ variant, children, onDismiss }: ToastProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [fading, setFading] = useState(false);
  const [visible, setVisible] = useState(true);
  const dismissRef = useRef(onDismiss);
  const paused = hovered || focused;

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (paused || !visible) return;
    const fadeTimer = setTimeout(() => setFading(true), 3000);
    const dismissTimer = setTimeout(() => {
      setVisible(false);
      dismissRef.current();
    }, 5000);
    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(dismissTimer);
    };
  }, [paused, visible]);

  if (!visible) return null;

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      aria-atomic="true"
      className={cn(
        "fixed right-4 top-4 z-[60] flex max-w-[calc(100vw-2rem)] items-start gap-3 rounded-lg border p-4 shadow-lg",
        tones[variant],
        fading ? "opacity-0 transition-opacity duration-[2000ms] ease-linear" : "opacity-100",
      )}
      onMouseEnter={() => { setHovered(true); setFading(false); }}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => { setFocused(true); setFading(false); }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className="min-w-0 break-words">{children}</div>
      <button
        type="button"
        aria-label="Dismiss notification"
        className="shrink-0 rounded p-1 hover:bg-surface/20 focus-visible:outline-2 focus-visible:outline-offset-2"
        onClick={() => { setVisible(false); dismissRef.current(); }}
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
