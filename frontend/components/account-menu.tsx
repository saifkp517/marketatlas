"use client";

import { useRouter } from "next/navigation";
import { MenuDivider, MenuItem, Popover } from "@/components/popover";
import { authClient } from "@/lib/auth-client";

type User = { id: string; name: string; email: string };

function initials(user: User) {
  return (
    (user.name || user.email)
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "?"
  );
}

// Profile block pinned to the bottom of the sidebar. The menu opens upward.
export function AccountMenu({ user }: { user: User }) {
  const router = useRouter();

  async function signOut() {
    await authClient.signOut();
    router.replace("/auth/sign-in");
  }

  return (
    <Popover
      label="Account"
      className="bottom-full mb-1 w-full"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label="Account menu"
          className="flex w-full items-center gap-2.5 px-2 py-1.5 text-left transition-colors hover:bg-surface-2"
        >
          <span
            aria-hidden
            className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line bg-surface-3 font-mono text-[11px] text-fg-2"
          >
            {initials(user)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] text-fg">{user.name || user.email}</span>
            {user.name && <span className="block truncate text-[12px] text-fg-4">{user.email}</span>}
          </span>
        </button>
      )}
    >
      {(close) => (
        <>
          <div className="px-3 pt-2 pb-2.5">
            <p className="truncate text-[13px] text-fg-3">{user.name || user.email}</p>
            {user.name && <p className="truncate text-[12px] text-fg-4">{user.email}</p>}
          </div>
          <MenuDivider />
          <MenuItem
            onClick={() => {
              close();
              router.push("/settings/account");
            }}
          >
            Settings
          </MenuItem>
          <MenuItem
            onClick={() => {
              close();
              router.push("/settings/members");
            }}
          >
            Members
          </MenuItem>
          <MenuDivider />
          <MenuItem
            onClick={() => {
              close();
              void signOut();
            }}
          >
            Sign out
          </MenuItem>
        </>
      )}
    </Popover>
  );
}
