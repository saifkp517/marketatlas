"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Menu, MoreHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { InviteBell } from "@/components/invite-bell";
import { Logo } from "@/components/logo";
import { MenuDivider, MenuItem, Popover } from "@/components/popover";
import { Splash } from "@/components/splash";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { authClient, needsSetup } from "@/lib/auth-client";

const NAV = [{ href: "/", label: "Overview" }];
const SETTINGS = [{ href: "/settings/members", label: "Members" }];

type User = { id: string; name: string; email: string };

// Frame for every signed-in page: top navbar (logo, workspace, bell) and sidebar (nav, profile).
// Sends signed-out users to sign-in and first-time users to setup.
export function AppShell({ children }: { children: (user: User) => ReactNode }) {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  // Next keeps pages alive, so the cached session can predate setup finishing.
  // When it says "no role", ask the server before trusting it.
  const [fresh, setFresh] = useState<User | null>(null);
  const cachedDone = !!session && !needsSetup(session.user);

  useEffect(() => {
    if (isPending) return;
    if (!session) return void router.replace("/auth/sign-in");
    if (cachedDone) return;
    let live = true;
    void authClient.getSession().then(({ data }) => {
      if (!live) return;
      if (data && !needsSetup(data.user)) setFresh(data.user);
      else if (data) router.replace("/setup");
    });
    return () => {
      live = false;
    };
  }, [isPending, session, cachedDone, router]);

  const user = cachedDone ? session.user : fresh && fresh.id === session?.user.id ? fresh : null;
  if (isPending || !session || !user) return <Splash />;

  return <Frame user={user}>{children(user)}</Frame>;
}

// Fixed navbar on top, fixed sidebar on the left; only the content scrolls.
// Below md the sidebar becomes a slide-over drawer opened from the navbar.
function Frame({ user, children }: { user: User; children: ReactNode }) {
  const pathname = usePathname();
  const [drawer, setDrawer] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);

  // Close the drawer when the route changes.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setDrawer(false);
  }

  useEffect(() => {
    if (!drawer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setDrawer(false);
      menuButton.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer]);

  return (
    <div className="h-dvh overflow-hidden">
      <header className="fixed inset-x-0 top-0 z-30 flex h-12 items-center gap-1 border-b border-line bg-bg px-2 sm:px-3">
        <button
          ref={menuButton}
          type="button"
          onClick={() => setDrawer(true)}
          aria-label="Open navigation"
          aria-expanded={drawer}
          className="grid h-8 w-8 shrink-0 place-items-center text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg md:hidden"
        >
          <Menu size={16} strokeWidth={1.5} />
        </button>
        <Link href="/" aria-label="MarketAtlas, Overview" className="inline-flex shrink-0 items-center gap-2 px-1 text-[16px] leading-none tracking-[-0.02em] text-fg">
          <Logo size={18} />
          <span className="hidden sm:inline">MarketAtlas</span>
        </Link>
        <span aria-hidden className="shrink-0 px-1 text-fg-4">
          /
        </span>
        <div className="min-w-0">
          <WorkspaceSwitcher />
        </div>
        <div className="ml-auto shrink-0">
          <InviteBell />
        </div>
      </header>

      <aside className="fixed top-12 bottom-0 left-0 z-20 hidden w-[220px] border-r border-line bg-surface md:flex">
        <SidebarBody user={user} />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div aria-hidden className="absolute inset-0 bg-black/60" onClick={() => setDrawer(false)} />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 flex w-[260px] max-w-[85vw] flex-col border-r border-line bg-surface"
          >
            <div className="flex h-12 shrink-0 items-center justify-end border-b border-line px-2">
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setDrawer(false);
                  menuButton.current?.focus();
                }}
                aria-label="Close navigation"
                className="grid h-8 w-8 place-items-center text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>
            <SidebarBody user={user} />
          </aside>
        </div>
      )}

      <main className="fixed top-12 right-0 bottom-0 left-0 overflow-y-auto md:left-[220px]">
        <div className="px-4 py-8 sm:px-8 md:px-12 md:py-10">
          <div className="mx-auto max-w-[1120px]">{children}</div>
        </div>
      </main>
    </div>
  );
}

function SidebarBody({ user }: { user: User }) {
  const pathname = usePathname();
  const router = useRouter();

  async function signOut() {
    await authClient.signOut();
    router.replace("/auth/sign-in");
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <nav aria-label="Main" className="flex flex-col gap-0.5 overflow-y-auto px-3 py-4">
        {/* Future items (Reports, Workers, Sources, Alerts) go here, above Settings. */}
        {NAV.map((item) => (
          <NavLink key={item.href} {...item} active={pathname === item.href} />
        ))}
        <p className="px-3 pt-5 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Settings</p>
        {SETTINGS.map((item) => (
          <NavLink key={item.href} {...item} active={pathname.startsWith(item.href)} />
        ))}
      </nav>
      <div className="mt-auto border-t border-line py-3 pr-3 pl-12">
        <Popover
          side="top"
          label="Account"
          className="w-full"
          trigger={({ toggle, open }) => (
            <button
              type="button"
              onClick={toggle}
              aria-expanded={open}
              aria-haspopup="menu"
              aria-label="Account menu"
              className="flex w-full items-center gap-2.5 px-2 py-1.5 text-left transition-colors hover:bg-surface-2"
            >
              <Avatar name={user.name || user.email} size={28} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-fg">{user.name || user.email}</span>
                <span title={user.email} className="block truncate text-[12px] text-fg-4">
                  {user.email}
                </span>
              </span>
              <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-fg-4" />
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuItem
                onClick={() => {
                  close();
                  router.push("/settings/account");
                }}
              >
                Profile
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
      </div>
    </div>
  );
}

// Page header from docs/UI_UX.md §6: title, one quiet line, action on the right, hairline below.
export function PageHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
      <div className="min-w-0">
        <h1 className="text-[28px] leading-[1.15] tracking-[-0.025em] text-fg">{title}</h1>
        {description && <p className="mt-2 text-[14px] text-fg-3">{description}</p>}
      </div>
      {action}
    </header>
  );
}

function NavLink({ href, label, active }: { href: string; label: string; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 items-center justify-between gap-2 px-3 text-[14px] transition-colors ${active ? "bg-surface-2 text-fg" : "text-fg-2 hover:text-fg"}`}
    >
      <span className="truncate">{label}</span>
      {/* Slot for a future status dot or count badge. */}
      <span className="flex shrink-0 items-center" />
    </Link>
  );
}
