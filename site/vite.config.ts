import { defineConfig } from "vite";

export default defineConfig({
  base: "./", // works at a domain root and under github.io/<repo>/
  // the 3D models come from ../ui, which has no node_modules when only the website is installed
  resolve: { dedupe: ["three"] },
  server: { fs: { allow: [".."] } },
  build: { rolldownOptions: { input: ["index.html", "privacy.html"] } },
});
