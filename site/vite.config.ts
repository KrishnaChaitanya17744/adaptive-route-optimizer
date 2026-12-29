import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// index.html is the website. app.html is the real app from ../ui, fed with the example match.
export default defineConfig({
  base: "./", // works at a domain root and under github.io/<repo>/
  plugins: [
    react(),
    {
      // The app follows the Windows theme. On this page it is always dark, like the page.
      name: "app-always-dark",
      enforce: "pre",
      transform: (code, id) =>
        id.endsWith("/ui/src/styles.css") ? code.replace("@media (prefers-color-scheme: dark)", "@media all") : undefined,
    },
  ],
  // ../ui has no node_modules when only the website is installed
  resolve: { dedupe: ["react", "react-dom", "lucide-react", "@fontsource-variable/geist", "@fontsource-variable/geist-mono"] },
  server: { fs: { allow: [".."] } },
  build: { rolldownOptions: { input: ["index.html", "app.html", "privacy.html"] } },
});
