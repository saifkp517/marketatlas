"use client";

import { AuthUIProvider } from "@daveyplate/better-auth-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { ChatDock } from "@/components/chat-dock";
import { Toaster } from "@/components/ui/sonner";
import { authClient } from "@/lib/auth-client";

export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();

  return (
    <AuthUIProvider
      authClient={authClient}
      navigate={router.push}
      replace={router.replace}
      onSessionChange={() => router.refresh()}
      Link={Link}
      // Email links (verify, reset) must land on the frontend, not the API.
      baseURL={process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}
      redirectTo="/"
      social={{ providers: ["google"] }}
    >
      {children}
      {/* reads the URL: inside Suspense so static pages can still prerender */}
      <Suspense fallback={null}>
        <ChatDock />
      </Suspense>
      <Toaster theme="dark" position="bottom-right" />
    </AuthUIProvider>
  );
}
