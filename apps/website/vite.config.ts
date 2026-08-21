import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5175 },
  build: {
    // The prerender step reads this to inject rendered markup, so the output
    // location has to be stable rather than inferred.
    outDir: "dist",
  },
});
