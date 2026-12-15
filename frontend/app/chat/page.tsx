import { redirect } from "next/navigation";

// The chat is the home page; old /chat links land there.
export default function Page() {
  redirect("/");
}
