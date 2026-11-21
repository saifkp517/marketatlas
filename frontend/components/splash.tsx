import { Logo } from "@/components/logo";

// Full-screen hold while a route confirms who you are, so nothing flashes in between.
export function Splash() {
  return (
    <div className="grid h-dvh place-items-center" role="status" aria-label="Loading">
      <Logo size={40} className="animate-pulse" />
    </div>
  );
}
