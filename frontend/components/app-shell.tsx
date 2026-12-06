"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Eye, LayoutGrid, Menu, MessageSquare, MoreHorizontal, PanelLeft, Plug, Plus, Users, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { InviteBell } from "@/components/invite-bell";
import { Logo } from "@/components/logo";
import { MenuDivider, MenuItem, Popover } from "@/components/popover";
import { Splash } from "@/components/splash";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { authClient, needsSetup } from "@/lib/auth-client";
import { STATUS_DOT, statusLabel, useProjects } from "@/lib/projects";
import { store, workspaceChatApi, type Session } from "@/lib/chat";
import { CHAT_CHANGED, CHAT_OPEN, type ChatChanged } from "@/components/agent-chat";

const NAV: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/", label: "Overview", icon: LayoutGrid },
  { href: "/watches", label: "Watches", icon: Eye },
];
const SETTINGS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/settings/members", label: "Members", icon: Users },
  { href: "/settings/agent", label: "Connect your agent", icon: Plug },
];

// Desktop sidebar: full (220px) or a 56px icon rail. Remembered per browser.
const RAIL_KEY = "ma.sidebar.rail";
function readRail() {
  try {
    return localStorage.getItem(RAIL_KEY) === "1";
  } catch {
    return false;
  }
}

type User = { id: string; name: string; email: string };

// Frame for every signed-in page: top navbar (logo, workspace, bell) and sidebar (nav, profile).
// Sends signed-out users to sign-in and first-time users to setup.
// `bleed` drops the page padding and scroll so a page (the map editor) can fill the whole area.
export function AppShell({ children, bleed }: { children: (user: User) => ReactNode; bleed?: boolean }) {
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

  return (
    <Frame user={user} bleed={bleed}>
      {children(user)}
    </Frame>
  );
}

// Fixed navbar on top, fixed sidebar on the left; only the content scrolls.
// Below md the sidebar becomes a slide-over drawer opened from the navbar.
function Frame({ user, children, bleed }: { user: User; children: ReactNode; bleed?: boolean }) {
  const pathname = usePathname();
  const [drawer, setDrawer] = useState(false);
  const [rail, setRail] = useState(readRail);
  const menuButton = useRef<HTMLButtonElement>(null);
  const toggleRail = () =>
    setRail((r) => {
      try {
        localStorage.setItem(RAIL_KEY, r ? "0" : "1");
      } catch {}
      return !r;
    });
  const left = rail ? "md:left-[56px]" : "md:left-[220px]";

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
        <button
          type="button"
          onClick={toggleRail}
          aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
          title={rail ? "Expand sidebar" : "Collapse sidebar"}
          className="hidden h-8 w-8 shrink-0 place-items-center text-fg-3 transition-colors hover:bg-surface-2 hover:text-fg md:grid"
        >
          <PanelLeft size={16} strokeWidth={1.5} />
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

      <aside
        className={`fixed top-12 bottom-0 left-0 z-20 hidden border-r border-line bg-surface md:flex ${rail ? "w-[56px]" : "w-[220px]"}`}
      >
        <SidebarBody user={user} rail={rail} />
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

      {bleed ? (
        <main className={`fixed top-12 right-0 bottom-0 left-0 overflow-hidden ${left}`}>{children}</main>
      ) : (
        <main className={`fixed top-12 right-0 bottom-0 left-0 overflow-y-auto ${left}`}>
          <div className="px-4 py-8 sm:px-8 md:px-12 md:py-10">
            <div className="mx-auto max-w-[1120px]">{children}</div>
          </div>
        </main>
      )}
    </div>
  );
}

function SidebarBody({ user, rail = false }: { user: User; rail?: boolean }) {
  const pathname = usePathname();
  const router = useRouter();

  async function signOut() {
    await authClient.signOut();
    router.replace("/auth/sign-in");
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <nav aria-label="Main" className={`flex flex-col gap-0.5 overflow-y-auto py-4 ${rail ? "px-2" : "px-3"}`}>
        {/* Future items (Reports, Workers, Sources, Alerts) go here, above Settings. */}
        {NAV.map((item) => (
          <NavLink key={item.href} {...item} rail={rail} active={item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)} />
        ))}
        <ChatLink pathname={pathname} rail={rail} />
        <SidebarProjects pathname={pathname} rail={rail} />
        {rail ? (
          <span aria-hidden className="mx-2 my-3 border-t border-line" />
        ) : (
          <p className="px-3 pt-5 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Settings</p>
        )}
        {SETTINGS.map((item) => (
          <NavLink key={item.href} {...item} rail={rail} active={pathname.startsWith(item.href)} />
        ))}
      </nav>
      <div className={`mt-auto border-t border-line py-3 ${rail ? "px-2" : "pr-3 pl-12"}`}>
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
              <span className={`min-w-0 flex-1 ${rail ? "hidden" : ""}`}>
                <span className="block truncate text-[13px] text-fg">{user.name || user.email}</span>
                <span title={user.email} className="block truncate text-[12px] text-fg-4">
                  {user.email}
                </span>
              </span>
              {!rail && <MoreHorizontal size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-fg-4" />}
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
export function PageHeader({
  title,
  description,
  action,
  divider = true,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  divider?: boolean;
}) {
  return (
    <header
      className={`mb-8 flex flex-wrap items-end justify-between gap-4 ${divider ? "border-b border-line pb-6" : ""}`}
    >
      <div className="min-w-0">
        <h1 className="text-[28px] leading-[1.15] tracking-[-0.025em] text-fg">{title}</h1>
        {description && <p className="mt-2 text-[14px] text-fg-3">{description}</p>}
      </div>
      {action}
    </header>
  );
}

// The agent chat, opened on the project being viewed (else the last one chatted with).
// Recent conversations sit under it; the chat page keeps the list current through window events.
function ChatLink({ pathname, rail }: { pathname: string; rail: boolean }) {
  const project = /^\/projects\/([0-9a-f-]{36})/.exec(pathname)?.[1];
  const router = useRouter();
  const { orgId } = useProjects();
  const [list, setList] = useState<ChatChanged>({ sessions: [], current: null });
  useEffect(() => {
    if (!orgId) return;
    let live = true;
    void workspaceChatApi(orgId)
      .sessions()
      .then(({ data }) => live && data && setList((l) => ({ ...l, sessions: data })));
    const on = (e: Event) => setList((e as CustomEvent<ChatChanged>).detail);
    window.addEventListener(CHAT_CHANGED, on);
    return () => {
      live = false;
      window.removeEventListener(CHAT_CHANGED, on);
    };
  }, [orgId]);
  const onChat = pathname.startsWith("/chat");
  const go = (id: string | null) => {
    if (!orgId) return;
    store(`ma-chat:ws:${orgId}`, id);
    if (onChat) window.dispatchEvent(new CustomEvent<string | null>(CHAT_OPEN, { detail: id }));
    else router.push("/chat");
  };
  const link = <NavLink href={project ? `/chat?project=${project}` : "/chat"} label="Chat" icon={MessageSquare} rail={rail} active={onChat} />;
  if (rail) return link;
  return (
    <>
      <div className="group/chat relative">
        {link}
        <button
          type="button"
          onClick={() => go(null)}
          aria-label="New chat"
          title="New chat"
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-fg-4 transition-colors hover:bg-surface-4 hover:text-fg"
        >
          <Plus size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {list.sessions.length > 0 && (
        <ul aria-label="Recent chats" className="mb-1 ml-3 border-l border-line/60 pl-1.5">
          {list.sessions.slice(0, 8).map((s: Session) => {
            const on = onChat && s.id === list.current;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => go(s.id)}
                  aria-current={on || undefined}
                  className={`block h-7 w-full truncate px-2 text-left text-[12.5px] transition-colors ${on ? "text-fg" : "text-fg-4 hover:text-fg-2"}`}
                >
                  {s.title ?? "Untitled"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// One click to any project; the dot is its status (grey draft/paused, amber backfilling, green running).
function SidebarProjects({ pathname, rail }: { pathname: string; rail: boolean }) {
  const { orgId, projects } = useProjects();
  const [open, setOpen] = useState(false);
  return (
    <>
      {rail ? (
        <span aria-hidden className="mx-2 my-3 border-t border-line" />
      ) : (
        <p className="px-3 pt-5 pb-1 font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">Projects</p>
      )}
      {projects?.map((p) => (
        <NavLink
          key={p.id}
          href={p.launchedAt ? `/projects/${p.id}` : `/projects/${p.id}/setup`}
          label={p.name}
          active={pathname.startsWith(`/projects/${p.id}`)}
          dot={STATUS_DOT[p.status]}
          dotLabel={statusLabel(p)}
          rail={rail}
        />
      ))}
      {orgId && (
        <>
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="New project"
            title={rail ? "New project" : undefined}
            className={`flex h-8 items-center gap-2 text-left text-[14px] text-fg-3 transition-colors hover:text-fg ${rail ? "justify-center" : "px-3"}`}
          >
            <Plus size={14} strokeWidth={1.5} aria-hidden />
            {!rail && "New project"}
          </button>
          <NewProjectDialog orgId={orgId} open={open} onClose={() => setOpen(false)} />
        </>
      )}
    </>
  );
}

function NavLink({
  href,
  label,
  active,
  dot,
  dotLabel,
  icon: Icon,
  rail,
}: {
  href: string;
  label: string;
  active: boolean;
  dot?: string;
  dotLabel?: string;
  icon?: LucideIcon;
  rail?: boolean;
}) {
  const tone = active ? "bg-surface-2 text-fg" : "text-fg-2 hover:text-fg";
  if (rail)
    return (
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        aria-label={dotLabel ? `${label}, ${dotLabel}` : label}
        title={label}
        className={`relative grid h-9 w-full place-items-center transition-colors ${tone}`}
      >
        {Icon ? (
          <Icon size={16} strokeWidth={1.5} aria-hidden />
        ) : (
          <span className="text-[13px]">{label.trim().charAt(0).toUpperCase() || "?"}</span>
        )}
        {dot && <span aria-hidden className={`absolute top-1.5 right-2 h-1.5 w-1.5 rounded-full ${dot}`} />}
      </Link>
    );
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 items-center justify-between gap-2 px-3 text-[14px] transition-colors ${tone}`}
    >
      <span className="truncate">{label}</span>
      <span className="flex shrink-0 items-center">
        {dot && <span title={dotLabel} aria-label={dotLabel} className={`h-1.5 w-1.5 rounded-full ${dot}`} />}
      </span>
    </Link>
  );
}
