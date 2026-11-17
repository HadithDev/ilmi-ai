import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // The API is a different origin in production; proxying in development
      // keeps the client's fetch paths identical in both, so nothing has to
      // branch on environment.
      "/v1": { target: process.env.ILMI_API ?? "http://localhost:3000", changeOrigin: true },
    },
  },
});
