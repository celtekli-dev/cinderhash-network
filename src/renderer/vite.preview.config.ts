/**
 * Standalone browser preview of the renderer (no Electron).
 * Mirrors the `renderer` section of electron.vite.config.ts; the DEV mock in
 * src/lib/dev-mock.ts stands in for the preload bridge.
 *
 *   pnpm exec vite --config src/renderer/vite.preview.config.ts
 */
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = import.meta.dirname;

export default defineConfig({
  root,
  resolve: {
    alias: {
      "@shared": resolve(root, "../shared"),
      "@": resolve(root, "src"),
    },
  },
  plugins: [react(), tailwindcss()],
  server: { port: 5199, strictPort: true, host: "127.0.0.1" },
});
