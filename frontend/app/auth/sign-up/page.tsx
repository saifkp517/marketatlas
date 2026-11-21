import { redirect } from "next/navigation";

// Sign-up and sign-in are the same email-code flow.
export default function SignUpPage() {
  redirect("/auth/sign-in");
}
