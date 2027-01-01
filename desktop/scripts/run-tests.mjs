import path from "node:path";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const testsDir = path.join(rootDir, "tests");
const outTestsDir = path.join(rootDir, "out", "tests");

fs.rmSync(outTestsDir, { recursive: true, force: true });
fs.mkdirSync(outTestsDir, { recursive: true });

const testFiles = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort();

for (const file of testFiles) {
  const outfile = path.join(outTestsDir, file.replace(/\.ts$/, ".cjs"));
  await build({
    entryPoints: [path.join(testsDir, file)],
    outfile,
    bundle: true,
    loader: { ".py": "text" },
    platform: "node",
    target: "node20",
    format: "cjs",
    external: ["electron"],
  });

  const result = spawnSync(process.execPath, ["--test", outfile], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
