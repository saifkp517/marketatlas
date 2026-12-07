"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Eye, LayoutGrid, Menu, MessageSquare, MoreHorizontal, PanelLeft, Plug, Plus, Users, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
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
import { CHAT_CHANGED, CHAT_DOCK, CHAT_OPEN, ChatPage, type ChatChanged } from "@/components/agent-chat";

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

// The chat docked as a right-hand panel on desktop. Remembered per browser.
const DOCK_KEY = "ma.chat.dock";
function readDock() {
  try {
    return localStorage.getItem(DOCK_KEY) === "1";
  } catch {
    return false;
  }
}
const isDesktop = () => window.matchMedia("(min-width: 768px)").matches;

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
  const [dock, setDock] = useState(readDock);
  useEffect(() => {
    const on = (e: Event) => {
      const v = (e as CustomEvent<boolean | null>).detail;
      setDock((d) => {
        const next = v ?? !d;
        try {
          localStorage.setItem(DOCK_KEY, next ? "1" : "0");
        } catch {}
        return next;
      });
    };
    window.addEventListener(CHAT_DOCK, on);
    return () => window.removeEventListener(CHAT_DOCK, on);
  }, []);
  const docked = dock && !pathname.startsWith("/chat");
  const dockProject = /^\/projects\/([0-9a-f-]{36})/.exec(pathname)?.[1] ?? null;
  const toggleRail = () =>
    setRail((r) => {
      try {
        localStorage.setItem(RAIL_KEY, r ? "0" : "1");
      } catch {}
      return !r;
    });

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
    <div className="flex h-dvh overflow-hidden bg-bg">
      <aside className={`hidden shrink-0 flex-col md:flex ${rail ? "w-[64px]" : "w-[232px]"}`}>
        <SidebarTop rail={rail} onToggle={toggleRail} />
        <SidebarBody user={user} rail={rail} />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div aria-hidden className="absolute inset-0 bg-black/60" onClick={() => setDrawer(false)} />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 flex w-[260px] max-w-[85vw] flex-col bg-bg"
          >
            <div className="flex h-14 shrink-0 items-center gap-2 px-4">
              <Link href="/" aria-label="MarketAtlas, Overview" className="inline-flex items-center gap-2 text-[15px] tracking-[-0.02em] text-fg">
                <Logo size={18} />
                MarketAtlas
              </Link>
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setDrawer(false);
                  menuButton.current?.focus();
                }}
                aria-label="Close navigation"
                className="ml-auto grid h-8 w-8 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>
            <div className="px-3 pb-2">
              <WorkspaceSwitcher />
            </div>
            <SidebarBody user={user} />
          </aside>
        </div>
      )}

      {/* The page sits in an inset panel on the darker frame: no full-width rules between nav and page. */}
      <div className="flex min-w-0 flex-1 flex-col p-0 md:py-2 md:pr-2">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface md:rounded-xl md:border md:border-line">
          <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line/50 px-2 sm:px-4">
            <button
              ref={menuButton}
              type="button"
              onClick={() => setDrawer(true)}
              aria-label="Open navigation"
              aria-expanded={drawer}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-fg-3 transition-colors hover:bg-surface-3 hover:text-fg md:hidden"
            >
              <Menu size={16} strokeWidth={1.5} />
            </button>
            <Crumbs pathname={pathname} />
            <div className="ml-auto shrink-0">
              <InviteBell />
            </div>
          </div>
          {bleed ? (
            <main className="relative min-h-0 flex-1 overflow-hidden">{children}</main>
          ) : (
            <main className="relative min-h-0 flex-1 overflow-y-auto">
              <div className="px-4 py-8 sm:px-8 md:px-10 md:py-9">
                <div className="mx-auto max-w-[1120px]">{children}</div>
              </div>
            </main>
          )}
        </div>
      </div>

      {docked && (
        <aside aria-label="Chat" className="hidden w-[400px] shrink-0 flex-col py-2 pr-2 md:flex">
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-surface">
            <ChatPage projectParam={dockProject} docked />
          </div>
        </aside>
      )}
    </div>
  );
}

// Logo, workspace switcher and the collapse button, at the top of the desktop sidebar.
function SidebarTop({ rail, onToggle }: { rail: boolean; onToggle: () => void }) {
  return (
    <div className={`shrink-0 pt-3 ${rail ? "px-2" : "px-3"}`}>
      <div className={`flex h-9 items-center ${rail ? "justify-center" : "gap-2 px-2"}`}>
        {!rail && (
          <Link href="/" aria-label="MarketAtlas, Overview" className="inline-flex min-w-0 items-center gap-2 text-[15px] tracking-[-0.02em] text-fg">
            <Logo size={18} />
            <span className="truncate">MarketAtlas</span>
          </Link>
        )}
        <button
          type="button"
          onClick={onToggle}
          aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
          title={rail ? "Expand sidebar" : "Collapse sidebar"}
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-md text-fg-4 transition-colors hover:bg-surface-3 hover:text-fg ${rail ? "" : "ml-auto"}`}
        >
          <PanelLeft size={16} strokeWidth={1.5} />
        </button>
      </div>
      {!rail && (
        <div className="mt-2 rounded-lg border border-line bg-surface-2 px-1 py-0.5">
          <WorkspaceSwitcher />
        </div>
      )}
    </div>
  );
}

// Where you are, in the panel's top bar: section, then the page.
function Crumbs({ pathname }: { pathname: string }) {
  const { projects } = useProjects();
  const pid = /^\/projects\/([0-9a-f-]{36})/.exec(pathname)?.[1];
  const project = pid ? projects?.find((p) => p.id === pid)?.name : undefined;
  const trail: string[] = pathname === "/"
    ? ["Overview"]
    : pathname.startsWith("/watches")
      ? ["Watches"]
      : pathname.startsWith("/chat")
        ? ["Chat"]
        : pathname.startsWith("/settings/agent")
          ? ["Settings", "Connect your agent"]
          : pathname.startsWith("/settings")
            ? ["Settings"]
            : pid
              ? ["Projects", project ?? "Project"]
              : [];
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 px-1 text-[13px]">
      {trail.map((t, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1.5">
          {i > 0 && <span aria-hidden className="text-fg-4">/</span>}
          <span className={`truncate ${i === trail.length - 1 ? "text-fg" : "text-fg-4"}`}>{t}</span>
        </span>
      ))}
    </nav>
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
      <nav aria-label="Main" className={`flex min-h-0 flex-col gap-0.5 overflow-y-auto py-4 ${rail ? "px-2" : "px-3"}`}>
        {/* Future items (Reports, Workers, Sources, Alerts) go here, above Settings. */}
        {NAV.map((item) => (
          <NavLink key={item.href} {...item} rail={rail} active={item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)} />
        ))}
        <ChatLink pathname={pathname} rail={rail} />
        <SidebarProjects pathname={pathname} rail={rail} />
        {rail ? (
          <span aria-hidden className="mx-2 my-3 border-t border-line/60" />
        ) : (
          <p className="px-2.5 pt-5 pb-1.5 font-mono text-[10px] tracking-[0.1em] text-fg-4 uppercase">Settings</p>
        )}
        {SETTINGS.map((item) => (
          <NavLink key={item.href} {...item} rail={rail} active={pathname.startsWith(item.href)} />
        ))}
      </nav>
      <div className={`mt-auto pb-3 ${rail ? "px-2" : "px-3"}`}>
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
              className={`flex w-full items-center gap-2.5 rounded-lg py-1.5 text-left transition-colors hover:bg-surface-3 ${rail ? "justify-center px-0" : "border border-line bg-surface-2 px-2"}`}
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

// Page header: title, one quiet line, action on the right. Spacing, not a rule, separates it from the page.
export function PageHeader({
  title,
  description,
  action,
  divider = false,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  divider?: boolean;
}) {
  return (
    <header
      className={`mb-7 flex flex-wrap items-end justify-between gap-4 ${divider ? "border-b border-line pb-6" : ""}`}
    >
      <div className="min-w-0">
        <h1 className="text-[24px] leading-[1.15] tracking-[-0.02em] text-fg">{title}</h1>
        {description && <p className="mt-1.5 text-[13.5px] text-fg-3">{description}</p>}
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
    if (onChat || isDesktop()) {
      window.dispatchEvent(new CustomEvent<boolean | null>(CHAT_DOCK, { detail: true }));
      window.dispatchEvent(new CustomEvent<string | null>(CHAT_OPEN, { detail: id }));
    } else router.push("/chat");
  };
  // On desktop the Chat link toggles the right-hand panel instead of leaving the page.
  const toggleDock = (e: MouseEvent) => {
    if (onChat || !isDesktop()) return;
    e.preventDefault();
    window.dispatchEvent(new CustomEvent<boolean | null>(CHAT_DOCK, { detail: null }));
  };
  const link = <NavLink href={project ? `/chat?project=${project}` : "/chat"} label="Chat" icon={MessageSquare} rail={rail} active={onChat} />;
  if (rail) return <div onClickCapture={toggleDock}>{link}</div>;
  return (
    <>
      <div className="group/chat relative" onClickCapture={(e) => (e.target as HTMLElement).closest("a") && toggleDock(e)}>
        {link}
        <button
          type="button"
          onClick={() => go(null)}
          aria-label="New chat"
          title="New chat"
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-fg-4 transition-colors hover:bg-surface-3 hover:text-fg"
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
        <span aria-hidden className="mx-2 my-3 border-t border-line/60" />
      ) : (
        <p className="px-2.5 pt-5 pb-1.5 font-mono text-[10px] tracking-[0.1em] text-fg-4 uppercase">Projects</p>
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
            className={`flex h-8 items-center gap-2.5 rounded-md text-left text-[13.5px] text-fg-4 transition-colors hover:bg-surface-2 hover:text-fg ${rail ? "justify-center" : "px-2.5"}`}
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
  const tone = active ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg";
  if (rail)
    return (
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        aria-label={dotLabel ? `${label}, ${dotLabel}` : label}
        title={label}
        className={`relative grid h-9 w-full place-items-center rounded-md transition-colors ${tone}`}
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
      className={`flex h-8 items-center justify-between gap-2 rounded-md px-2.5 text-[13.5px] transition-colors ${tone}`}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        {Icon && <Icon size={15} strokeWidth={1.6} aria-hidden className="shrink-0" />}
        <span className="truncate">{label}</span>
      </span>
      <span className="flex shrink-0 items-center">
        {dot && <span title={dotLabel} aria-label={dotLabel} className={`h-1.5 w-1.5 rounded-full ${dot}`} />}
      </span>
    </Link>
  );
}
