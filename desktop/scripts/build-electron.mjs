import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const sharedOptions = {
  bundle: true,
  loader: { ".py": "text" },
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: true,
  external: ["electron", "electron-updater"],
  logLevel: "info",
};

await Promise.all([
  build({
    ...sharedOptions,
    entryPoints: [path.join(rootDir, "src/main/index.ts")],
    outfile: path.join(rootDir, "out/main/index.cjs"),
  }),
  build({
    ...sharedOptions,
    entryPoints: [path.join(rootDir, "src/preload/index.ts")],
    outfile: path.join(rootDir, "out/preload/index.cjs"),
  }),
]);
