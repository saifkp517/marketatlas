import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/logo";

// Shared frame for auth + setup screens: mark + wordmark top-left, faint glow,
// centered 300px column with the logo on top, one quiet mono line at the bottom.
export function AuthShell({ children, top }: { children: ReactNode; top?: ReactNode }) {
  return (
    <div className="relative h-dvh overflow-hidden">
      {/* Faint warm light behind the form, so the page has a center. */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 h-[720px] w-[720px] -translate-x-1/2 -translate-y-1/2 bg-[radial-gradient(closest-side,rgba(232,229,222,0.06),transparent)]"
      />
      {top}
      <header className="absolute inset-x-0 top-0 px-6 pt-6 sm:px-8">
        <Link href="/" className="inline-flex items-center gap-2 text-[18px] leading-none tracking-[-0.02em] text-fg">
          <Logo size={22} />
          MarketAtlas
        </Link>
      </header>
      <main className="relative flex h-full items-center justify-center px-6">
        <div className="w-full max-w-[300px] text-center">
          <Logo size={40} className="mx-auto mb-5 text-fg" />
          {children}
        </div>
      </main>
      <footer className="absolute inset-x-0 bottom-0 px-6 pb-6 text-center font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">
        Built on GDELT · 100+ languages · Updated every 15 minutes
      </footer>
    </div>
  );
}
