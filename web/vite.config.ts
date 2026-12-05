import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = process.env.API_URL ?? "http://localhost:8000";

export default defineConfig({
  // GitHub Pages publie le site dans un sous-dossier (/Faster/) : VITE_BASE=/Faster/
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      "/api": api,
      "/ws": { target: api.replace(/^http/, "ws"), ws: true },
    },
  },
  build: { chunkSizeWarningLimit: 2000 },
});
