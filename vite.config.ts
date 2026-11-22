import { foldkit } from "@foldkit/vite-plugin";
import { defineConfig } from "vite";

// The admin page is a Foldkit app served at /admin/. Everything it builds lives under
// /admin/ so that the Worker can hand every other path to the redirects.
export default defineConfig({
  plugins: [foldkit()],
  build: {
    assetsDir: "admin/assets",
    rollupOptions: { input: "admin/index.html" },
  },
  optimizeDeps: { entries: ["src/admin/entry.ts"] },
});
