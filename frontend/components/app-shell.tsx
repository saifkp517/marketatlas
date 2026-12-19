"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Menu, MessageSquare, MoreHorizontal, PanelLeft, Plug, Trash2, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { Logo } from "@/components/logo";
import { MenuDivider, MenuItem, Popover } from "@/components/popover";
import { Splash } from "@/components/splash";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { authClient, needsSetup } from "@/lib/auth-client";
import { CHAT_CHANGED, CHAT_DELETED, CHAT_OPEN, openChatKey, store, workspaceChatApi, type ChatChanged } from "@/lib/chat";
import { DOCK_WIDTH, useDock } from "@/components/chat-dock";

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

// Frame for every signed-in page: top navbar (where you are) and sidebar (nav, profile).
// Sends first-time users to setup, and signed-out users to sign-in unless the page has `guest`
// content, which is shown on its own, without this frame.
// `bleed` drops the page padding and scroll so a page (the map editor) can fill the whole area.
export function AppShell({ children, guest, bleed }: { children: (user: User) => ReactNode; guest?: ReactNode; bleed?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const open = !!guest;
  const { data: session, isPending: loading } = authClient.useSession();
  // The session is fetched again whenever the tab regains focus; with no session (a guest) that
  // reports pending again. Only the first load counts, or the page would unmount mid-reply.
  const [loaded, setLoaded] = useState(false);
  if (!loading && !loaded) setLoaded(true);
  const isPending = loading && !loaded;
  // Next keeps pages alive, so the cached session can predate setup finishing.
  // When it says "no role", ask the server before trusting it.
  const [fresh, setFresh] = useState<User | null>(null);
  const cachedDone = !!session && !needsSetup(session.user);

  useEffect(() => {
    if (isPending) return;
    if (!session) return void (open || router.replace(`/auth/sign-in?next=${encodeURIComponent(pathname)}`));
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
  }, [isPending, session, cachedDone, router, open, pathname]);

  const user = cachedDone ? session.user : fresh && fresh.id === session?.user.id ? fresh : null;
  if (!isPending && !session && guest) return guest;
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
  const docked = useDock();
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
    <div className="flex h-dvh overflow-hidden bg-bg" style={docked ? { paddingRight: DOCK_WIDTH - 8 } : undefined}>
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
              <Link href="/" aria-label="MarketAtlas, Chat" className="inline-flex items-center gap-2 text-[15px] tracking-[-0.02em] text-fg">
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
          {/* The chat has its own title row, so on it this bar is only the phone's menu button. */}
          <div className={`flex h-12 shrink-0 items-center gap-1 border-b border-line/50 px-2 sm:px-4 ${pathname === "/" ? "md:hidden" : ""}`}>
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

    </div>
  );
}

// Logo, workspace switcher and the collapse button, at the top of the desktop sidebar.
function SidebarTop({ rail, onToggle }: { rail: boolean; onToggle: () => void }) {
  return (
    <div className={`shrink-0 pt-3 ${rail ? "px-2" : "px-3"}`}>
      <div className={`flex h-9 items-center ${rail ? "justify-center" : "gap-2 px-2"}`}>
        {!rail && (
          <Link href="/" aria-label="MarketAtlas, Chat" className="inline-flex min-w-0 items-center gap-2 text-[15px] tracking-[-0.02em] text-fg">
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
  const trail: string[] =
    pathname === "/" ? ["MarketAtlas"] : pathname.startsWith("/settings/agent") ? ["Connect your agent"] : pathname.startsWith("/settings") ? ["Settings"] : [];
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
        <NavLink href="/" label="Chat" icon={MessageSquare} rail={rail} active={pathname === "/"} />
        <NavLink href="/settings/agent" label="Connect your agent" icon={Plug} rail={rail} active={pathname.startsWith("/settings/agent")} />
        {!rail && <RecentChats />}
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

// Past conversations. On the chat page that page announces its list and opens what is clicked;
// elsewhere the list is read here and a click goes to the chat.
function RecentChats() {
  const onChat = usePathname() === "/";
  const router = useRouter();
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [chats, setChats] = useState<ChatChanged>({ sessions: [], current: null });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (onChat) {
      const on = (e: Event) => setChats((e as CustomEvent<ChatChanged>).detail);
      window.addEventListener(CHAT_CHANGED, on);
      return () => window.removeEventListener(CHAT_CHANGED, on);
    }
    if (!orgId) return;
    let live = true;
    void workspaceChatApi(orgId)
      .sessions()
      .then(({ data }) => live && data && setChats({ sessions: data, current: null }));
    return () => {
      live = false;
    };
  }, [onChat, orgId]);

  function openChat(id: string) {
    if (onChat) return void window.dispatchEvent(new CustomEvent(CHAT_OPEN, { detail: id }));
    if (orgId) store(openChatKey(orgId), id);
    router.push("/");
  }

  async function remove(id: string, title: string) {
    if (!orgId || !confirm(`Delete “${title}”? This can't be undone.`)) return;
    setError(null);
    const { error } = await workspaceChatApi(orgId).remove(id);
    if (error) return setError(error.message);
    setChats((c) => ({ ...c, sessions: c.sessions.filter((s) => s.id !== id) }));
    window.dispatchEvent(new CustomEvent(CHAT_DELETED, { detail: id }));
  }

  if (!chats.sessions.length) return null;
  return (
    <>
      <p className="px-2.5 pt-5 pb-1.5 font-mono text-[10px] tracking-[0.1em] text-fg-4 uppercase">Recent chats</p>
      {chats.sessions.map((c) => {
        const title = c.title ?? "Untitled";
        const current = c.id === chats.current;
        return (
          <div key={c.id} className={`group flex h-8 shrink-0 items-center rounded-md transition-colors ${current ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg"}`}>
            <button type="button" aria-current={current ? "true" : undefined} title={title} onClick={() => openChat(c.id)} className="h-full min-w-0 flex-1 truncate rounded-md pl-2.5 text-left text-[13px]">
              {title}
            </button>
            <button
              type="button"
              onClick={() => void remove(c.id, title)}
              aria-label={`Delete ${title}`}
              title="Delete chat"
              className="grid size-8 shrink-0 place-items-center rounded-md text-fg-4 transition-opacity hover:text-danger focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
            >
              <Trash2 size={13} strokeWidth={1.75} aria-hidden />
            </button>
          </div>
        );
      })}
      {error && (
        <p role="alert" className="px-2.5 pt-1.5 text-[12px] text-danger">
          {error}
        </p>
      )}
      <p className="px-2.5 pt-1.5 text-[11.5px] leading-snug text-fg-4">Deleted after 10 days without a message.</p>
    </>
  );
}

function NavLink({
  href,
  label,
  active,
  icon: Icon,
  rail,
}: {
  href: string;
  label: string;
  active: boolean;
  icon?: LucideIcon;
  rail?: boolean;
}) {
  const tone = active ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg";
  if (rail)
    return (
      <Link
        href={href}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        title={label}
        className={`relative grid h-9 w-full place-items-center rounded-md transition-colors ${tone}`}
      >
        {Icon ? (
          <Icon size={16} strokeWidth={1.5} aria-hidden />
        ) : (
          <span className="text-[13px]">{label.trim().charAt(0).toUpperCase() || "?"}</span>
        )}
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
    </Link>
  );
}
