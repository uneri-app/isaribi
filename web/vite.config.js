import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
// Without a public directory: whatever is in one would end up in the package
export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [react()],
  build: { license: { fileName: "licenses.json" } }, // build.mts puts it with the licenses of the CLI
});
