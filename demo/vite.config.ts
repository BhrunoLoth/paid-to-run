import { defineConfig } from "vite";

// Relative base: dist/ can be served from any path (GitHub Pages, a bucket, a subfolder).
export default defineConfig({
  base: "./",
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
