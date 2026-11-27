import { defineConfig } from "vite";

export default defineConfig({
  build: {
    emptyOutDir: false,
    lib: {
      entry: "src/bridge-entry.ts",
      formats: ["iife"],
      name: "TuttiArtifactInspector",
      fileName: () => "bridge.js",
    },
    minify: "esbuild",
    sourcemap: false,
    target: "es2024",
  },
});
