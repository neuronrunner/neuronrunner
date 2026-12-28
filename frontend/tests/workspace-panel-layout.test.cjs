const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

function loadTsModule(relPath) {
  const fullPath = path.resolve(__dirname, "..", relPath);
  const src = fs.readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", outputText);
  fn(mod.exports, require, mod);
  return mod.exports;
}

const {
  computeDesktopHalfScreenWidth,
  computeRightPanelWidthWithLeftSidebar,
  computeMaxRightPanelWidth,
} = loadTsModule("src/lib/workspace-panel-layout.ts");
const { getDesktopAspectPreset } = loadTsModule("src/lib/desktop-orientation.ts");

test("getDesktopAspectPreset switches cleanly between 4:3 panel and 16:9 fullscreen", () => {
  const panel = getDesktopAspectPreset(false);
  assert.equal(panel.mode, "panel");
  assert.equal(panel.width, 1280);
  assert.equal(panel.height, 960);
  assert.equal(panel.cssRatio, "4 / 3");

  const full = getDesktopAspectPreset(true);
  assert.equal(full.mode, "fullscreen");
  assert.equal(full.width, 1600);
  assert.equal(full.height, 900);
  assert.equal(full.cssRatio, "16 / 9");
});

test("computeDesktopHalfScreenWidth sizes Desktop preview to 50% of viewport", () => {
  assert.equal(computeDesktopHalfScreenWidth(1600), 800);
  assert.equal(computeDesktopHalfScreenWidth(1440), 720);
  assert.equal(computeDesktopHalfScreenWidth(700), 420);
});

test("computeRightPanelWidthWithLeftSidebar shrinks Desktop preview when left sidebar opens", () => {
  const desktopHalf = computeDesktopHalfScreenWidth(1600); // 800px
  const shrunk = computeRightPanelWidthWithLeftSidebar({
    viewportWidth: 1600,
    leftSidebarWidth: 310,
    currentRightWidth: desktopHalf,
    isDesktopTab: true,
  });
  assert.ok(shrunk < desktopHalf, `expected ${shrunk} < ${desktopHalf}`);
  assert.equal(shrunk, Math.floor((1600 - 310) * 0.46)); // 593px

  // Normal narrow Files panel (420px) on a wide screen stays unchanged
  const filesWidth = computeRightPanelWidthWithLeftSidebar({
    viewportWidth: 1600,
    leftSidebarWidth: 310,
    currentRightWidth: 420,
    isDesktopTab: false,
  });
  assert.equal(filesWidth, 420);
});

test("computeMaxRightPanelWidth allows Desktop preview up to 65% while capping other tools at 560px", () => {
  assert.equal(computeMaxRightPanelWidth(1600, true), 1040);
  assert.equal(computeMaxRightPanelWidth(1600, false), 560);
});
