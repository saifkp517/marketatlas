import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development, /api goes to the Nest backend in ../source (PORT 4000).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:4000" } },
});
