import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

function bombananaEntryFallback(): Plugin {
  return {
    name: "bombanana-entry-fallback",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (
        source === "/src/main.tsx" ||
        source === "./src/main.tsx" ||
        source === "src/main.tsx"
      ) {
        const tsxEntry = await this.resolve("/src/main.tsx", importer, {
          ...options,
          skipSelf: true,
        });
        if (tsxEntry) {
          return tsxEntry;
        }
        return this.resolve("/src/main.jsx", importer, {
          ...options,
          skipSelf: true,
        });
      }
      return null;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const backendPort = env.PORT || "8000";
  const apiTarget = env.VITE_API_TARGET || `http://127.0.0.1:${backendPort}`;

  return {
    plugins: [bombananaEntryFallback(), react()],
    server: {
      host: "0.0.0.0",
      port: 5173,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: "0.0.0.0",
      port: 4173,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: "dist",
      assetsDir: "assets",
      emptyOutDir: true,
      sourcemap: false,
    },
  };
});
