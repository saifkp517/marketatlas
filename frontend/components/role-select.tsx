"use client";

import { Check, ChevronDown } from "lucide-react";
import { Popover } from "@/components/popover";
import { INVITE_ROLES, type InviteRole } from "@/lib/auth-client";

// Role dropdown with a one-line description per role. Owner is never offered.
export function RoleSelect({
  value,
  onChange,
  label,
  size = "md",
  disabled,
}: {
  value: string;
  onChange: (role: InviteRole) => void;
  label: string;
  size?: "md" | "sm";
  disabled?: boolean;
}) {
  const current = INVITE_ROLES.find((r) => r.value === value);
  return (
    <Popover
      label={label}
      className="w-[240px]"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${label}: ${current?.label ?? value}`}
          className={`inline-flex items-center justify-between gap-2 rounded-lg border border-line bg-surface-3 text-fg transition-colors hover:border-line-strong disabled:opacity-60 ${
            size === "sm" ? "h-8 min-w-[104px] px-2.5 text-[13px]" : "h-[34px] min-w-[132px] px-3 text-[13.5px]"
          }`}
        >
          {current?.label ?? value}
          <ChevronDown size={14} strokeWidth={1.5} className="text-fg-4" />
        </button>
      )}
    >
      {(close) =>
        INVITE_ROLES.map((r) => (
          <button
            key={r.value}
            type="button"
            role="menuitemradio"
            aria-checked={r.value === value}
            onClick={() => {
              close();
              if (r.value !== value) onChange(r.value);
            }}
            className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left outline-none hover:bg-surface-3 focus-visible:bg-surface-3"
          >
            <span className="mt-0.5 w-3.5 shrink-0">{r.value === value && <Check size={14} strokeWidth={1.5} />}</span>
            <span>
              <span className="block text-[13px] text-fg">{r.label}</span>
              <span className="block text-[12px] text-fg-4">{r.hint}</span>
            </span>
          </button>
        ))
      }
    </Popover>
  );
}
