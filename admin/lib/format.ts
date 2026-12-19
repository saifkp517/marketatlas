export const int = (n: number) => n.toLocaleString("en-US");

export const bytes = (n: number) => {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  for (; n >= 1024 && i < u.length - 1; i++) n /= 1024;
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

export const ms = (n: number | null) => (n === null ? "–" : n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toFixed(1)} s`);

export const usd = (n: number) => `$${n.toFixed(n < 10 ? 2 : 0)}`;

/** "3 min ago", "2 h ago", "4 d ago", relative to `now`. */
export function ago(iso: string | null, now: string) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.parse(now) - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Every time in the admin is shown in India Standard Time. */
export const TZ = "Asia/Kolkata";

/** "19 Dec, 14:05" in IST. */
export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: TZ });

/** "14:05:09" in IST. */
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour12: false, timeZone: TZ });

/** "2026-12-19 14:05:09" in IST. */
export const full = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: TZ });

/** GDELT file stamp (UTC) 20261219124500 → "19 Dec, 18:15" IST. */
export const stamp = (s: string) => when(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00Z`);
