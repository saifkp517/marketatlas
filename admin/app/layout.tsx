import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { Nav } from "@/components/nav";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"], weight: ["300", "400", "500"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"], weight: ["400"] });

export const metadata: Metadata = {
  title: "MarketAtlas admin",
  description: "Live ingestion, corpus, search and spend.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full`}>
      <body className="min-h-full md:flex">
        <aside className="border-b border-line bg-bg px-3 py-3 md:sticky md:top-0 md:h-screen md:w-[232px] md:shrink-0 md:border-r md:border-b-0 md:px-3 md:py-5">
          <div className="mb-3 flex items-baseline gap-2 px-3 md:mb-6">
            <span className="text-[14px] font-medium text-fg">MarketAtlas</span>
            <span className="font-mono text-[10.5px] tracking-[0.08em] text-fg-4 uppercase">admin</span>
          </div>
          <Nav />
          <p className="mt-6 hidden px-3 text-[11.5px] leading-relaxed text-fg-4 md:block">Read-only. Every connection opens with writes turned off.</p>
        </aside>
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-8 md:py-8">
          <div className="mx-auto max-w-[1200px]">{children}</div>
        </main>
      </body>
    </html>
  );
}
