"use client";

import { useEffect, useRef, type ReactNode } from "react";

// Native <dialog>: focus trap, Escape and the backdrop come for free.
export function Dialog({
  open,
  onClose,
  title,
  children,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Forms with many fields (the project dialog). */
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onMouseDown={(event) => event.target === ref.current && onClose()}
      className={`m-auto w-[calc(100%-32px)] ${wide ? "max-w-[880px]" : "max-w-[440px]"} rounded-xl border border-line bg-surface-2 p-0 text-fg shadow-2xl shadow-black/50 backdrop:bg-[#08090b]/70 backdrop:backdrop-blur-[2px]`}
    >
      {open && (
        <div className="p-6">
          <h2 className="mb-4 text-[17px] leading-tight font-normal">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}
