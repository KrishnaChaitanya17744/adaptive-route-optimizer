import { defineConfig } from "vite";

// Relative paths, so the same build works at a domain root and under github.io/<repo>/.
export default defineConfig({ base: "./" });
