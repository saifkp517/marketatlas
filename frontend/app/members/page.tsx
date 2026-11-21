import { redirect } from "next/navigation";

// Old address; Members lives under Settings now.
export default function Page() {
  redirect("/settings/members");
}
