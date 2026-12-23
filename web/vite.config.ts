import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base so the build works on any static host or subpath.
// In dev, the backend (uvicorn on :8000) answers /api and /media.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/media": "http://127.0.0.1:8000",
    },
  },
});
