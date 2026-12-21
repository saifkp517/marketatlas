import { startAnalytics } from "@/lib/analytics";

// Runs before the page becomes interactive, so a recording starts from the first paint.
try {
  startAnalytics();
} catch (e) {
  console.error("Analytics didn't start", e);
}
