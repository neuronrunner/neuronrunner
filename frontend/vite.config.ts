import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const frontendRoot = fileURLToPath(new URL(".", import.meta.url));
// Markdown docs live at the repository root and are read by src/app/docs/docs-source.ts.
const docsDir = path.resolve(frontendRoot, "..", "docs");
const changelogCachePath = path.join(frontendRoot, "node_modules/.cache/neuronrunner-changelog.json");
const cloudFrontendDir = process.env.CLOUD_FRONTEND_DIR
  ? path.resolve(process.env.CLOUD_FRONTEND_DIR)
  : fileURLToPath(new URL("./src/extensions/noop", import.meta.url));

function useLiveChangelogSnapshot(): Plugin {
  return {
    name: "use-live-changelog-snapshot",
    resolveId(source) {
      if (
        (source === "@/data/changelog-releases.json" ||
          source.endsWith("/data/changelog-releases.json")) &&
        fs.existsSync(changelogCachePath)
      ) {
        return changelogCachePath;
      }
      return null;
    },
  };
}

function resolveFromCoreNodeModules(): Plugin {
  const coreEntry = path.join(frontendRoot, "package.json");
  return {
    name: "resolve-extension-deps-from-core",
    async resolveId(source, importer, options) {
      if (
        !importer ||
        !process.env.CLOUD_FRONTEND_DIR ||
        source.startsWith(".") ||
        source.startsWith("/") ||
        source.startsWith("@/") ||
        source.startsWith("@cloud")
      ) {
        return null;
      }
      if (path.resolve(importer).startsWith(cloudFrontendDir)) {
        return this.resolve(source, coreEntry, { ...options, skipSelf: true });
      }
      return null;
    },
  };
}

function watchExternalDocs(): Plugin {
  const docsSourceFile = path.resolve(frontendRoot, "src/app/docs/docs-source.ts");
  return {
    name: "watch-external-docs",
    configureServer(server) {
      server.watcher.add(docsDir);
      const handleFsChange = (filePath: string) => {
        if (!path.resolve(filePath).startsWith(docsDir)) return;
        if (!filePath.endsWith(".md") && !filePath.endsWith("_category.json")) return;
        const mod = server.moduleGraph.getModuleById(docsSourceFile);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", handleFsChange);
      server.watcher.on("unlink", handleFsChange);
    },
  };
}

export default defineConfig({
  plugins: [useLiveChangelogSnapshot(), resolveFromCoreNodeModules(), watchExternalDocs(), react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "@cloud": cloudFrontendDir,
    },
    dedupe: ["react", "react-dom", "react-router-dom", "zustand"],
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: true,
    fs: { allow: [frontendRoot, docsDir, cloudFrontendDir] },
  },
  preview: { host: "0.0.0.0", port: 3000, strictPort: true },
});
