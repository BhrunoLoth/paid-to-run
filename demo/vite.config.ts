import { defineConfig } from "vite";

// Relative base: dist/ can be served from any path (GitHub Pages, a bucket, a subfolder).
// The demo imports the project's SDK from ../sdk/src; `dedupe` makes that code use the
// demo's own copy of @stellar/stellar-sdk, so the bundle holds one copy, not two.
export default defineConfig({
  base: "./",
  resolve: { dedupe: ["@stellar/stellar-sdk"] },
  build: { target: "es2022", chunkSizeWarningLimit: 1500 },
});
