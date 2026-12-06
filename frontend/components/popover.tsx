"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

// Minimal click-to-open panel: closes on outside click and Escape, and hands focus back
// to its trigger when closed from the keyboard or an item.
export function Popover({
  trigger,
  children,
  align = "left",
  side = "bottom",
  className = "",
  label,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  side?: "top" | "bottom";
  className?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  // Closing from an item or Escape returns focus to the trigger; an outside click doesn't.
  const triggerId = useId();
  const focusTrigger = useCallback(
    () => requestAnimationFrame(() => document.getElementById(triggerId)?.querySelector<HTMLElement>("button")?.focus()),
    [triggerId],
  );

  useEffect(() => {
    if (!open) return;
    // Move focus into the panel so arrow/Tab navigation starts there.
    panel.current?.querySelector<HTMLElement>("button:not(:disabled), a[href], input")?.focus();
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        const items = [...(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]") ?? [])];
        if (!items.length) return;
        event.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : event.key === "ArrowDown" ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
        items[next].focus();
        return;
      }
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      focusTrigger();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, focusTrigger]);

  function closeFromItem() {
    setOpen(false);
    focusTrigger();
  }

  return (
    <div ref={root} className="relative">
      <span id={triggerId} className="contents">
        {trigger({ open, toggle: () => setOpen((o) => !o) })}
      </span>
      {open && (
        <div
          ref={panel}
          role="menu"
          aria-label={label}
          className={`absolute z-40 min-w-[200px] ${side === "top" ? "bottom-full mb-1" : "mt-1"} rounded-xl border border-line bg-surface-4 p-1 shadow-xl shadow-black/40 ${
            align === "right" ? "right-0" : "left-0"
          } ${className}`}
        >
          {children(closeFromItem)}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  onClick,
  children,
  tone = "default",
  disabled,
  title,
  checked,
}: {
  onClick: () => void;
  children: ReactNode;
  tone?: "default" | "danger";
  disabled?: boolean;
  title?: string;
  checked?: boolean;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors outline-none hover:bg-surface-3 focus-visible:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50 ${
        tone === "danger" ? "text-danger" : "text-fg-2 hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

export const MenuLabel = ({ children }: { children: ReactNode }) => (
  <p className="px-2.5 pt-1.5 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">{children}</p>
);
export const MenuDivider = () => <div role="separator" className="-mx-1 my-1 h-px bg-line" />;
