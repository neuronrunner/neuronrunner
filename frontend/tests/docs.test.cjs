const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Route, Routes } = require("react-router-dom");

const rootDir = path.resolve(__dirname, "..");
const srcDir = path.join(rootDir, "src");
const docsDir = path.resolve(rootDir, "..", "docs");
const docsSourceModule = path.join(srcDir, "app/docs/docs-source");

function loadDocsSourceFromDisk() {
  const prefix = "../../../../docs/";
  const rawDocFiles = {};
  const rawCategoryFiles = {};
  for (const folder of fs.readdirSync(docsDir, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    for (const file of fs.readdirSync(path.join(docsDir, folder.name))) {
      const fullPath = path.join(docsDir, folder.name, file);
      const key = `${prefix}${folder.name}/${file}`;
      if (file.endsWith(".md")) rawDocFiles[key] = fs.readFileSync(fullPath, "utf8");
      else if (file === "_category.json") rawCategoryFiles[key] = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    }
  }
  return { DOCS_GLOB_PREFIX: prefix, rawDocFiles, rawCategoryFiles };
}

let activeLanguage = "en";
const enDocsLocale = JSON.parse(fs.readFileSync(path.join(srcDir, "locales/en/docs.json"), "utf8"));
const trDocsLocale = JSON.parse(fs.readFileSync(path.join(srcDir, "locales/tr/docs.json"), "utf8"));

function lookupKey(obj, keyPath) {
  return keyPath.split(".").reduce((acc, part) => (acc && typeof acc === "object" ? acc[part] : undefined), obj);
}

const cache = new Map();
function loadTs(targetPath) {
  if (targetPath.replace(/\.ts$/, "") === docsSourceModule) {
    if (!cache.has(docsSourceModule)) cache.set(docsSourceModule, { exports: loadDocsSourceFromDisk() });
    return cache.get(docsSourceModule).exports;
  }

  let resolved = targetPath;
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    for (const candidate of [
      `${targetPath}.tsx`,
      `${targetPath}.ts`,
      path.join(targetPath, "index.tsx"),
      path.join(targetPath, "index.ts"),
    ]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        resolved = candidate;
        break;
      }
    }
  }
  if (cache.has(resolved)) return cache.get(resolved).exports;

  const mod = new Module(resolved, module);
  mod.filename = resolved;
  mod.paths = [...Module._nodeModulePaths(path.dirname(resolved)), ...Module._nodeModulePaths(rootDir)];
  cache.set(resolved, mod);

  mod.require = (id) => {
    if (id === "@/lib/utils") return { cn: (...args) => args.filter(Boolean).join(" ") };
    if (id === "@/components/seo") return { SEO: () => null };
    if (id === "@/stores/chat") {
      const hook = () => ({});
      hook.getState = () => ({ setDraftPrompt: () => {} });
      return { __esModule: true, default: hook };
    }
    if (id === "react-i18next") {
      return {
        useTranslation: () => ({
          i18n: { resolvedLanguage: activeLanguage, language: activeLanguage },
          t: (key, opts) => {
            const dict = activeLanguage === "tr" ? trDocsLocale : enDocsLocale;
            const raw = lookupKey(dict, key) ?? opts?.defaultValue ?? key;
            if (typeof raw !== "string") return key;
            return raw.replace(/\{\{(\w+)\}\}/g, (_, k) => String(opts?.[k] ?? ""));
          },
        }),
      };
    }
    if (id.startsWith("@/")) return loadTs(path.join(srcDir, id.slice(2)));
    if (id.startsWith("./") || id.startsWith("../")) return loadTs(path.resolve(path.dirname(resolved), id));
    return Module.prototype.require.call(mod, id);
  };

  let source = fs.readFileSync(resolved, "utf8");
  source = source.replace(/import\.meta\.url/g, () => JSON.stringify(require("node:url").pathToFileURL(resolved).href));
  const { outputText } = ts.transpileModule(source, {
    fileName: resolved,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  mod._compile(outputText, resolved);
  return mod.exports;
}

const {
  buildDocsIndex,
  createSlugger,
  headingText,
  searchDocs,
  slugFromDocLink,
  suggestSimilarPages,
} = loadTs(path.join(srcDir, "app/docs/docs-data"));
const { parseCodeTabLabel } = loadTs(path.join(srcDir, "app/docs/docs-markdown"));
const { default: DocsClient, buildAskAiPrompt, buildFeedbackIssueUrl } = loadTs(
  path.join(srcDir, "app/docs/client")
);

const { DOCS_GLOB_PREFIX, rawDocFiles, rawCategoryFiles } = loadDocsSourceFromDisk();
const enIndex = buildDocsIndex(rawDocFiles, rawCategoryFiles, "en", DOCS_GLOB_PREFIX);
const trIndex = buildDocsIndex(rawDocFiles, rawCategoryFiles, "tr", DOCS_GLOB_PREFIX);

test("docs have all 9 categories in the planned order and preserve all 15 legacy slugs", () => {
  assert.deepEqual(
    enIndex.categories.map((c) => c.id),
    [
      "getting-started",
      "environments",
      "ai-agents",
      "workspace",
      "git-and-reviews",
      "mobile",
      "integrations",
      "self-hosting",
      "troubleshooting",
    ]
  );

  const legacySlugs = [
    "introduction",
    "quickstart",
    "architecture",
    "configuration",
    "sandbox",
    "local-development",
    "vps-install",
    "models-and-byok",
    "mcp-connectors",
    "git-and-github",
    "team-workspaces",
    "cloud-vms",
    "environments",
    "extensions",
    "contributing",
  ];
  for (const slug of legacySlugs) {
    assert.ok(enIndex.pages[slug], `Expected legacy slug /docs/${slug} to exist`);
  }

  const newSlugs = [
    "install-desktop",
    "first-task",
    "ways-to-run",
    "local-docker",
    "local-folder",
    "ssh-servers",
    "supported-agents",
    "workspace-tools",
    "mobile-and-sync",
    "github-integration",
    "troubleshooting",
  ];
  for (const slug of newSlugs) {
    assert.ok(enIndex.pages[slug], `Expected new slug /docs/${slug} to exist`);
  }

  assert.equal(enIndex.pages.quickstart.title, "Self-host with Docker Compose");
  assert.equal(enIndex.pages.quickstart.categoryId, "self-hosting");
});

test("every English docs page has a Turkish translation", () => {
  for (const page of enIndex.ordered) {
    const trPage = trIndex.pages[page.slug];
    assert.ok(trPage, `Missing Turkish index entry for ${page.slug}`);
    assert.match(trPage.sourcePath, /\.tr\.md$/, `Expected .tr.md translation for ${page.slug}, got ${trPage.sourcePath}`);
  }
});

test("all relative .md links and heading anchors across EN and TR docs resolve cleanly", () => {
  const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;

  const collectHeadingIds = (body) => {
    const ids = new Set();
    const slugger = createSlugger();
    let fence = null;
    for (const line of body.split("\n")) {
      const fm = line.match(/^\s*(`{3,}|~{3,})/);
      if (fm) {
        if (!fence) fence = fm[1][0];
        else if (fm[1][0] === fence) fence = null;
        continue;
      }
      if (fence) continue;
      const h = line.match(/^(#{1,6})\s+(.+)$/);
      if (h) ids.add(slugger(headingText(h[2])));
    }
    return ids;
  };

  for (const [lang, idx] of [
    ["en", enIndex],
    ["tr", trIndex],
  ]) {
    const headingsBySlug = new Map(
      idx.ordered.map((page) => [page.slug, collectHeadingIds(page.body)])
    );

    for (const page of idx.ordered) {
      let match;
      while ((match = linkRe.exec(page.body)) !== null) {
        const href = match[1].trim();
        const docLink = slugFromDocLink(href);
        if (!docLink) continue;

        assert.ok(
          idx.pages[docLink.slug],
          `Broken link in [${lang}] ${page.sourcePath}: ${href} -> missing slug "${docLink.slug}"`
        );

        // Also ensure the relative path on disk exists for GitHub readers
        const [relPath] = href.split("#");
        const fromDir = path.dirname(path.join(docsDir, page.sourcePath));
        const targetOnDisk = path.resolve(fromDir, relPath);
        assert.ok(
          fs.existsSync(targetOnDisk),
          `Broken GitHub file link in [${lang}] ${page.sourcePath}: ${href} (${targetOnDisk})`
        );

        if (docLink.hash) {
          const anchor = docLink.hash.slice(1);
          assert.ok(
            headingsBySlug.get(docLink.slug).has(anchor),
            `Broken anchor in [${lang}] ${page.sourcePath}: ${href} (anchor "#${anchor}" not found in ${docLink.slug})`
          );
        }
      }
    }
  }
});

test("full-text search matches body error messages in English and Turkish with snippets", () => {
  const dockerErr = searchDocs(enIndex.ordered, "Cannot connect to the Docker daemon");
  assert.ok(dockerErr.length > 0);
  assert.equal(dockerErr[0].page.slug, "troubleshooting");
  assert.ok(dockerErr[0].snippet && dockerErr[0].snippet.includes("Docker daemon"));

  const sshErr = searchDocs(enIndex.ordered, "Permission denied (publickey)");
  assert.ok(sshErr.some((r) => r.page.slug === "troubleshooting" || r.page.slug === "ssh-servers"));

  const gatewayErr = searchDocs(enIndex.ordered, "502 Bad Gateway");
  assert.ok(gatewayErr.some((r) => r.page.slug === "troubleshooting"));

  const trDocker = searchDocs(trIndex.ordered, "Docker bulunamıyor");
  assert.ok(trDocker.length > 0);
  assert.equal(trDocker[0].page.slug, "troubleshooting");

  const trPreview = searchDocs(trIndex.ordered, "önizleme açılmıyor");
  assert.ok(trPreview.some((r) => r.page.slug === "troubleshooting"));
});

test("code tab metadata parser and contextual helpers work as expected", () => {
  assert.equal(parseCodeTabLabel('tab="macOS / Linux"'), "macOS / Linux");
  assert.equal(parseCodeTabLabel("tab='Windows'"), "Windows");
  assert.equal(parseCodeTabLabel(undefined), null);

  const enPrompt = buildAskAiPrompt({ title: "Cloud VMs", slug: "cloud-vms" }, "en");
  assert.match(enPrompt, /Cloud VMs/);
  assert.match(enPrompt, /\/docs\/cloud-vms/);

  const trPrompt = buildAskAiPrompt({ title: "Bulut VM’ler", slug: "cloud-vms" }, "tr");
  assert.match(trPrompt, /Bulut VM’ler/);
  assert.match(trPrompt, /\/docs\/cloud-vms/);

  const issueUrl = buildFeedbackIssueUrl(
    { title: "SSH Servers", slug: "ssh-servers", sourcePath: "02-environments/05-ssh-servers.md" },
    "down",
    "Missing port flag note",
    "en"
  );
  assert.match(issueUrl, /github\.com\/neuronrunner\/neuronrunner\/issues\/new/);
  assert.match(issueUrl, /ssh-servers/);
  assert.match(issueUrl, /Missing\+port\+flag\+note|Missing%20port%20flag%20note/);

  const suggestions = suggestSimilarPages(enIndex.ordered, "docker-setup-guide");
  assert.ok(suggestions.some((p) => p.slug === "local-docker"));
});

test("DocsClient renders overview hero on /docs, platform tabs on /docs/install-desktop, and warning on unknown slugs", () => {
  activeLanguage = "en";

  const renderAt = (route) =>
    renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: [route] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: "/docs", element: React.createElement(DocsClient) }),
          React.createElement(Route, { path: "/docs/:slug", element: React.createElement(DocsClient) })
        )
      )
    );

  const overviewHtml = renderAt("/docs");
  assert.match(overviewHtml, /Run your first agent/);
  assert.match(overviewHtml, /On this computer/);
  assert.match(overviewHtml, /In the cloud/);
  assert.match(overviewHtml, /On your own server/);
  assert.match(overviewHtml, /Copy as Markdown/);
  assert.match(overviewHtml, /\/new\?prompt=/);

  const installHtml = renderAt("/docs/install-desktop");
  assert.match(installHtml, /macOS \/ Linux/);
  assert.match(installHtml, /Windows \(PowerShell\)/);
  assert.match(installHtml, /https:\/\/neuronrunner\.com\/install\.sh/);

  const notFoundHtml = renderAt("/docs/nonexistent-docker-page");
  assert.match(notFoundHtml, /data-testid="docs-not-found"/);
  assert.match(notFoundHtml, /Documentation page not found/);
  assert.match(notFoundHtml, /\/docs\/local-docker/);
});
