import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build as viteBuild, defineConfig, type Plugin } from "vite";

const rootDir = import.meta.dirname;

/**
 * Emits built HTML entries at dist/offscreen.html and dist/controller/index.html
 * and compiles classic IIFE content scripts with zero module imports for MV3.
 */
function extensionLayoutAndContentScripts(): Plugin {
  const pathMap: Record<string, string> = {
    "src/offscreen/offscreen.html": "offscreen.html",
    "src/controller/index.html": "controller/index.html",
  };

  let buildingContent = false;

  return {
    name: "tabsound-extension-layout",
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const [oldKey, newKey] of Object.entries(pathMap)) {
        const item = bundle[oldKey];
        if (item && item.type === "asset") {
          this.emitFile({
            type: "asset",
            fileName: newKey,
            source: item.source,
          });
          delete bundle[oldKey];
        }
      }
    },
    async closeBundle() {
      if (buildingContent) {
        return;
      }
      buildingContent = true;
      try {
        for (const entry of [
          { name: "content-main", path: resolve(rootDir, "src/content/content-main.ts") },
          { name: "content-isolated", path: resolve(rootDir, "src/content/content-isolated.ts") },
        ]) {
          await viteBuild({
            configFile: false,
            publicDir: false,
            logLevel: "silent",
            build: {
              outDir: resolve(rootDir, "dist"),
              emptyOutDir: false,
              sourcemap: false,
              lib: {
                entry: entry.path,
                name: entry.name.replace(/-/g, "_"),
                formats: ["iife"],
                fileName: () => `${entry.name}.js`,
              },
            },
          });
        }
      } finally {
        buildingContent = false;
      }
    },
  };
}

export default defineConfig({
  base: "/",
  plugins: [react(), extensionLayoutAndContentScripts()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        "service-worker": resolve(rootDir, "src/background/service-worker.ts"),
        offscreen: resolve(rootDir, "src/offscreen/offscreen.html"),
        controller: resolve(rootDir, "src/controller/index.html"),
      },
      output: {
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === "service-worker"
            ? "service-worker.js"
            : "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash].[ext]",
      },
    },
  },
});
