import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true
  },
  server: {
    port: 5175,
    proxy: {
      "/api": "http://127.0.0.1:4190",
      "/mcp": "http://127.0.0.1:4190"
    }
  }
});
