import { defineConfig } from "vite";
import solidPlugin from "@solidjs/vite-plugin";

export default defineConfig({
  plugins: [solidPlugin({ diagnostics: true })],
  css: {
    preprocessorOptions: {
      scss: {
        quietDeps: true,
        silenceDeprecations: ["import"],
      },
    },
  },
  server: {
    port: 3636,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:5636",
        ws: true,
      },
      "/sse": "http://127.0.0.1:5636",
    },
  },
  build: {
    target: "esnext",
    sourcemap: true,
  },
  base: "./",
});
