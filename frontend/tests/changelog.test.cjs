const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter } = require("react-router-dom");

const srcDir = path.resolve(__dirname, "../src");
const cache = new Map();

function loadTs(relPath) {
  const candidates = [
    path.resolve(srcDir, relPath),
    path.resolve(srcDir, `${relPath}.tsx`),
    path.resolve(srcDir, `${relPath}.ts`),
    path.resolve(srcDir, `${relPath}.json`),
  ];
  const filename = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!filename) throw new Error(`Cannot resolve ${relPath}`);
  if (cache.has(filename)) return cache.get(filename).exports;
  if (filename.endsWith(".json")) {
    const json = JSON.parse(fs.readFileSync(filename, "utf8"));
    cache.set(filename, { exports: json });
    return json;
  }
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  cache.set(filename, loaded);

  loaded.require = (id) => {
    if (id === "@/lib/env") {
      return { env: { API_URL: "https://api.neuronrunner.com", GOOGLE_CLIENT_ID: "", ENABLE_DOCS: true } };
    }
    if (id === "@/components/github-stars") {
      return {
        GITHUB_REPO: "neuronrunner/neuronrunner",
        GITHUB_REPO_URL: "https://github.com/neuronrunner/neuronrunner",
      };
    }
    if (id === "@/components/seo") {
      return { SEO: () => null };
    }
    if (id === "react-i18next") {
      return {
        useTranslation: () => ({
          t: (k) => (k === "changelog" ? "Changelog" : k === "tour.localAction" ? "Download Desktop" : k),
          i18n: { resolvedLanguage: "en" },
        }),
      };
    }
    if (id.startsWith("@/")) return loadTs(id.slice(2));
    if (id.startsWith("./") || id.startsWith("../")) {
      return loadTs(path.relative(srcDir, path.resolve(path.dirname(filename), id)));
    }
    return Module.prototype.require.call(loaded, id);
  };

  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  loaded._compile(compiled.outputText, filename);
  return loaded.exports;
}

const {
  buildChangelogEntry,
  buildChangelogEntries,
  findLatestDesktopRelease,
  normalizeRawReleases,
  parseInlineMarkdown,
} = loadTs("lib/changelog");

test("strips redundant version heading and parses bullet list from GitHub release body", () => {
  const entry = buildChangelogEntry({
    tag: "desktop-v0.2.7",
    name: "Neuron Runner Desktop v0.2.7",
    published_at: "2027-01-01T13:02:11Z",
    body: "## Desktop v0.2.7\n\n- See remaining subscription limits.\n- Review pull requests.",
  });

  assert.equal(entry.versionLabel, "Desktop v0.2.7");
  assert.equal(entry.title, "Neuron Runner Desktop v0.2.7");
  assert.equal(entry.date, "2027-01-01");
  assert.deepEqual(entry.blocks, [
    {
      type: "list",
      items: [
        { text: "See remaining subscription limits." },
        { text: "Review pull requests." },
      ],
    },
  ]);
});

test("promotes a descriptive custom markdown heading when GitHub release title is default", () => {
  const entry = buildChangelogEntry({
    tag: "desktop-v0.2.8",
    name: "Neuron Runner Desktop v0.2.8",
    published_at: "2027-01-03T10:00:00Z",
    body: "## Move projects between machines\n\nStream workspaces directly between Cloud VMs and Local Docker.\n\nSee the [Local Docker guide](https://neuronrunner.com/docs/local-docker).",
  });

  assert.equal(entry.title, "Move projects between machines");
  assert.deepEqual(entry.docLink, { slug: "local-docker", label: "Local Docker guide" });
  assert.equal(entry.blocks.length, 2);
  assert.equal(entry.blocks[0].type, "paragraph");
});

test("cleans GitHub --generate-notes lines and strips Full Changelog footer", () => {
  const entry = buildChangelogEntry({
    tag: "desktop-v0.2.4",
    name: "Neuron Runner Desktop v0.2.4",
    published_at: "2026-12-25T23:23:01Z",
    body: [
      "## What's Changed",
      "* fix(chat,desktop): isolate Docker projects by @kaankutan in https://github.com/neuronrunner/neuronrunner/pull/64",
      "* Show one summary card per pull request by @kaankutan in https://github.com/neuronrunner/neuronrunner/pull/66",
      "",
      "**Full Changelog**: https://github.com/neuronrunner/neuronrunner/compare/desktop-v0.2.3...desktop-v0.2.4",
    ].join("\n"),
  });

  assert.equal(entry.blocks.length, 1);
  assert.equal(entry.blocks[0].type, "list");
  assert.deepEqual(entry.blocks[0].items, [
    {
      text: "Isolate Docker projects ([#64](https://github.com/neuronrunner/neuronrunner/pull/64))",
    },
    {
      text: "Show one summary card per pull request ([#66](https://github.com/neuronrunner/neuronrunner/pull/66))",
    },
  ]);
});

test("splits curated intro and large What's Changed PR list into collapsible prChanges", () => {
  const entry = buildChangelogEntry({
    tag: "desktop-v0.1.0",
    name: "Neuron Runner Desktop v0.1.0",
    published_at: "2026-12-22T13:10:27Z",
    body: [
      "## Neuron Runner Desktop v0.1.0",
      "",
      "Native desktop app for macOS, Windows, and Linux.",
      "",
      "---",
      "",
      "## What's Changed",
      "* feat(frontend): redesign onboarding by @kaankutan in https://github.com/neuronrunner/neuronrunner/pull/1",
      "* fix(chat): stop header jump by @kaankutan in https://github.com/neuronrunner/neuronrunner/pull/8",
    ].join("\n"),
  });

  assert.deepEqual(entry.blocks, [
    { type: "paragraph", text: "Native desktop app for macOS, Windows, and Linux." },
  ]);
  assert.equal(entry.prChanges.length, 2);
  assert.equal(entry.prChanges[0].text, "Redesign onboarding");
  assert.equal(entry.prChanges[0].prNumber, "1");
});

test("supports nested bullet lists and fenced code blocks", () => {
  const entry = buildChangelogEntry({
    tag: "desktop-v0.2.1",
    name: "Neuron Runner Desktop v0.2.1",
    published_at: "2026-12-23T16:36:50Z",
    body: [
      "## What's Fixed in v0.2.1",
      "",
      "- **Window controls:** Fixed drag overlap.",
      "  - Scoped `.desktop-drag-backdrop`.",
      "",
      "```bash",
      "curl -fsSL https://example.com/install.sh | bash",
      "```",
    ].join("\n"),
  });

  assert.equal(entry.blocks.length, 2);
  assert.equal(entry.blocks[0].type, "list");
  assert.deepEqual(entry.blocks[0].items, [
    {
      text: "**Window controls:** Fixed drag overlap.",
      children: ["Scoped `.desktop-drag-backdrop`."],
    },
  ]);
  assert.deepEqual(entry.blocks[1], {
    type: "code",
    lang: "bash",
    code: "curl -fsSL https://example.com/install.sh | bash",
  });
});

test("parseInlineMarkdown handles bold, code, safe links and neutralizes javascript: links", () => {
  const tokens = parseInlineMarkdown(
    "Use **Docker** with `bwrap`, see [Guide](https://neuronrunner.com/docs/local-docker) or [bad](javascript:alert(1)).",
  );
  assert.deepEqual(tokens, [
    { type: "text", text: "Use " },
    { type: "bold", text: "Docker" },
    { type: "text", text: " with " },
    { type: "code", text: "bwrap" },
    { type: "text", text: ", see " },
    { type: "link", label: "Guide", href: "/docs/local-docker", external: false },
    { type: "text", text: " or " },
    { type: "text", text: "bad" },
    { type: "text", text: "." },
  ]);
});

test("normalizeRawReleases filters drafts, prereleases and invalid tags", () => {
  const out = normalizeRawReleases([
    { tag_name: "desktop-v0.2.7", name: "v0.2.7", published_at: "2027-01-01T13:02:11Z", body: "- A" },
    { tag_name: "desktop-v0.2.8", draft: true, published_at: "2027-01-02T00:00:00Z", body: "- B" },
    { tag_name: "desktop-v0.2.9", prerelease: true, published_at: "2027-01-02T00:00:00Z", body: "- C" },
    { tag_name: "nightly", published_at: "2027-01-02T00:00:00Z", body: "- D" },
  ]);
  assert.deepEqual(out.map((r) => r.tag), ["desktop-v0.2.7"]);
});

test("ChangelogPage SSR renders bundled GitHub release notes including v0.2.7", () => {
  const ChangelogPage = loadTs("app/changelog/page").default;
  const html = renderToStaticMarkup(
    React.createElement(MemoryRouter, { initialEntries: ["/changelog"] }, React.createElement(ChangelogPage)),
  );
  assert.match(html, /Desktop v0\.2\.7/);
  assert.match(html, /See remaining subscription limits and reset times in chat/);
  assert.match(html, /Isolated Docker projects per container/);
  assert.match(html, /First open-source release/);
  assert.doesNotMatch(html, /Full Changelog/);
});

test("findLatestDesktopRelease preserves installer assets and skips non-installer files", () => {
  const latest = findLatestDesktopRelease([
    {
      tag_name: "desktop-v0.2.7",
      name: "Neuron Runner Desktop v0.2.7",
      published_at: "2027-01-01T13:02:11Z",
      body: "- Notes",
      assets: [
        { name: "Neuron-Runner-0.2.7-arm64.dmg", browser_download_url: "https://github.com/neuronrunner/neuronrunner/releases/download/desktop-v0.2.7/Neuron-Runner-0.2.7-arm64.dmg" },
        { name: "SHA256SUMS.txt", browser_download_url: "https://github.com/neuronrunner/neuronrunner/releases/download/desktop-v0.2.7/SHA256SUMS.txt" },
        { name: "bad.exe", browser_download_url: "javascript:alert(1)" },
      ],
    },
  ]);
  assert.ok(latest);
  assert.equal(latest.tag, "desktop-v0.2.7");
  assert.deepEqual(latest.assets, [
    {
      name: "Neuron-Runner-0.2.7-arm64.dmg",
      browser_download_url: "https://github.com/neuronrunner/neuronrunner/releases/download/desktop-v0.2.7/Neuron-Runner-0.2.7-arm64.dmg",
    },
  ]);
});
