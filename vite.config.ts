import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Emits built HTML entries at dist/offscreen.html and dist/controller/index.html
 * so manifest and offscreen paths stay clean while keeping src/ layout structured.
 */
function extensionHtmlLayout(): Plugin {
  const pathMap: Record<string, string> = {
    "src/offscreen/offscreen.html": "offscreen.html",
    "src/controller/index.html": "controller/index.html",
  };

  return {
    name: "tabsound-extension-html-layout",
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
  };
}

const rootDir = import.meta.dirname;

export default defineConfig({
  plugins: [react(), extensionHtmlLayout()],
});
