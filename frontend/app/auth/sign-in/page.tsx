import { Suspense } from "react";
import { AuthShell } from "../auth-shell";
import { SignInFlow } from "./sign-in-flow";

export const metadata = { title: "Sign in · MarketAtlas" };

// One screen for sign-in and sign-up: email → 6-digit code. New emails get an account.
export default function SignInPage() {
  return (
    <AuthShell>
      <Suspense>
        <SignInFlow />
      </Suspense>
    </AuthShell>
  );
}
