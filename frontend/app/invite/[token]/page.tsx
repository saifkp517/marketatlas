import { Suspense } from "react";
import { AuthShell } from "../../auth/auth-shell";
import { InviteFlow } from "./invite-flow";

export const metadata = { title: "Join workspace · MarketAtlas" };

// Landing page for the link in invite emails. The token is checked by backend/src/invites.
export default function InvitePage() {
  return (
    <AuthShell>
      <Suspense>
        <InviteFlow />
      </Suspense>
    </AuthShell>
  );
}
