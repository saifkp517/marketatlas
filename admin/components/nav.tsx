"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", name: "Overview", hint: "Ingestion, search, spend" },
  { href: "/clusters", name: "Clusters", hint: "How headlines group into stories" },
  { href: "/chat-log", name: "Chat log", hint: "Signed-in and guest chats" },
];

export function Nav() {
  const path = usePathname();
  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href));
  return (
    <nav aria-label="Admin" className="flex gap-1 overflow-x-auto md:flex-col">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          aria-current={on(l.href) ? "page" : undefined}
          className={`shrink-0 rounded-lg px-3 py-2 transition-colors ${on(l.href) ? "bg-surface-3 text-fg" : "text-fg-3 hover:bg-surface-2 hover:text-fg"}`}
        >
          <span className="block text-[13.5px]">{l.name}</span>
          <span className="hidden text-[11.5px] text-fg-4 md:block">{l.hint}</span>
        </Link>
      ))}
    </nav>
  );
}
