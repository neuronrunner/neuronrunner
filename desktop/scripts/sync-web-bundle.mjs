import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const coreDir = path.resolve(desktopDir, "..");
const frontendDir = path.join(coreDir, "frontend");
const frontendDistDir = path.join(frontendDir, "dist");
const targetRendererDir = path.join(desktopDir, "out", "renderer");

const skipBuild = process.env.NR_DESKTOP_SKIP_WEB_BUILD === "1";

if (!skipBuild || !fs.existsSync(path.join(frontendDistDir, "index.html"))) {
  const buildEnv = {
    ...process.env,
    VITE_DOCS_ENABLED: process.env.VITE_DOCS_ENABLED ?? "true",
  };
  console.log(
    `[desktop] Building web frontend${buildEnv.CLOUD_FRONTEND_DIR ? ` with cloud overlay (${buildEnv.CLOUD_FRONTEND_DIR})` : " (core edition)"}...`
  );
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(npmCmd, ["run", "build"], {
    cwd: frontendDir,
    env: buildEnv,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}

if (!fs.existsSync(path.join(frontendDistDir, "index.html"))) {
  throw new Error(`Frontend dist missing at ${frontendDistDir}`);
}

fs.rmSync(targetRendererDir, { recursive: true, force: true });
fs.mkdirSync(path.dirname(targetRendererDir), { recursive: true });
fs.cpSync(frontendDistDir, targetRendererDir, { recursive: true });

// Desktop starts directly on the app/auth screen — strip the SEO-prerendered
// marketing landing page HTML from the desktop renderer's index.html so it
// never flashes on startup and keeps the initial document tiny.
const rendererIndexPath = path.join(targetRendererDir, "index.html");
if (fs.existsSync(rendererIndexPath)) {
  let html = fs.readFileSync(rendererIndexPath, "utf8");
  html = html.replace(/<title>[^<]*<\/title>/i, "<title>Neuron Runner</title>");
  html = html.replace(
    /(<div\s+id="root"[^>]*>)[\s\S]*?(<\/div>\s*(?:<script\s+type="module"|<\/body>))/i,
    "$1$2"
  );
  fs.writeFileSync(rendererIndexPath, html, "utf8");
}

console.log(`[desktop] Synced web bundle to ${targetRendererDir}`);
