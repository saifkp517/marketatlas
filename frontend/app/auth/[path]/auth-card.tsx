"use client";

import { AuthView } from "@daveyplate/better-auth-ui";

// Better Auth UI's form, restyled to the waitlist look: no card chrome,
// 56px controls, off-white primary button, ghost secondary buttons.
const control = "h-14 rounded-[10px] text-[17px]";

export function AuthCard({ path }: { path: string }) {
  return (
    <AuthView
      path={path}
      classNames={{
        base: "w-full max-w-none gap-0 border-0 bg-transparent p-0 shadow-none ring-0",
        header: "hidden",
        content: "px-0 gap-4",
        footer: "px-0 pt-5 justify-start text-sm text-fg-4",
        footerLink: "text-fg-2 hover:text-fg",
        separator: "text-fg-4",
        continueWith: "text-fg-4",
        form: {
          base: "gap-4",
          label: "text-sm font-normal text-fg-2",
          input: `${control} border-line bg-surface-3 px-[22px] text-fg placeholder:text-fg-4 focus-visible:border-line-strong focus-visible:ring-0`,
          button: `${control} font-medium`,
          primaryButton: "bg-solid text-solid-fg hover:bg-white",
          secondaryButton: "border border-line bg-surface-2 text-fg hover:border-line-strong hover:text-white",
          outlineButton: "border-line bg-surface-2 text-fg hover:border-line-strong hover:text-white",
          providerButton: "border-line bg-surface-2 text-fg hover:border-line-strong hover:text-white",
          forgotPasswordLink: "text-sm text-fg-2 hover:text-fg",
          error: "text-[13px] text-danger",
          description: "text-sm text-fg-2",
          checkbox: "border-line",
        },
      }}
    />
  );
}
