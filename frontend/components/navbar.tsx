"use client";

import Link from "next/link";
import { Menu } from "lucide-react";
import { type RefObject } from "react";
import { InviteBell } from "@/components/invite-bell";
import { Logo } from "@/components/logo";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";

// Full-width top bar: brand and workspace on the left; bell and account menu on the right.
export function Navbar({
  menuOpen,
  onMenu,
  menuRef,
}: {
  menuOpen: boolean;
  onMenu: () => void;
  menuRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <header className="relative z-20 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:gap-3 sm:px-4">
      <button
        type="button"
        ref={menuRef}
        onClick={onMenu}
        aria-label={menuOpen ? "Close navigation" : "Open navigation"}
        aria-expanded={menuOpen}
        aria-controls="app-sidebar"
        className="grid h-8 w-8 shrink-0 place-items-center text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg md:hidden"
      >
        <Menu size={18} strokeWidth={1.5} />
      </button>
      <Link href="/" className="flex shrink-0 items-center gap-2 text-[18px] leading-none tracking-[-0.02em] text-fg">
        <Logo size={20} />
        <span className="hidden sm:inline">MarketAtlas</span>
      </Link>
      <span aria-hidden className="shrink-0 text-[16px] text-fg-4">
        /
      </span>
      <div className="min-w-0">
        <WorkspaceSwitcher />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <InviteBell />
      </div>
    </header>
  );
}
