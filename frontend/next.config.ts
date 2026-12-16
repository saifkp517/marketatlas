import type { NextConfig } from "next";

// Production: the browser calls /api/* on the app's own domain and Vercel proxies it to the
// backend (API_ORIGIN, e.g. https://marketatlas.duckdns.org), so auth cookies are first-party.
// Unset (local dev): no rewrite; the app calls NEXT_PUBLIC_API_URL directly.
const apiOrigin = process.env.API_ORIGIN?.replace(/\/$/, "");

const nextConfig: NextConfig = {
  ...(apiOrigin && {
    async rewrites() {
      return [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }];
    },
  }),
  // Pages that are gone: old links and bookmarks land on the chat.
  async redirects() {
    // Members is hidden for now (the page is still in app/settings/members).
    const members = ["/members", "/settings/members"].map((source) => ({ source, destination: "/", permanent: false }));
    const gone = ["/projects", "/chains", "/watches", "/share"].flatMap((p) => [
      { source: p, destination: "/", permanent: false },
      { source: `${p}/:path*`, destination: "/", permanent: false },
    ]);
    return [...members, ...gone];
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
