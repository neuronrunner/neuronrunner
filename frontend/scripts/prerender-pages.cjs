const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route } = require("react-router-dom");

const rootDir = path.resolve(__dirname, "..");
const srcDir = path.join(rootDir, "src");
const distDir = path.join(rootDir, "dist");
const DOCS_ENABLED = process.env.VITE_DOCS_ENABLED === "true";

const cache = new Map();

// The app reads docs with Vite's import.meta.glob; here the same files are read
// from the repository's docs/ folder, keyed the way the glob keys them.
const docsDir = path.resolve(rootDir, "..", "docs");
const docsSourceModule = path.join(srcDir, "app/docs/docs-source");
const changelogSnapshotFile = path.join(srcDir, "data/changelog-releases.json");
const changelogCacheFile = path.join(rootDir, "node_modules/.cache/neuronrunner-changelog.json");
const cloudFrontendDir = process.env.CLOUD_FRONTEND_DIR
  ? path.resolve(process.env.CLOUD_FRONTEND_DIR)
  : null;
const blogSourceModule = cloudFrontendDir ? path.join(cloudFrontendDir, "app/blog/blog-source") : null;

function loadBlogSourceFromDisk() {
  const prefix = "../../blog/posts/";
  const rawBlogFiles = {};
  const blogPostsDir = cloudFrontendDir ? path.join(cloudFrontendDir, "blog", "posts") : null;
  if (blogPostsDir && fs.existsSync(blogPostsDir)) {
    for (const file of fs.readdirSync(blogPostsDir)) {
      if (!file.endsWith(".md")) continue;
      rawBlogFiles[`${prefix}${file}`] = fs.readFileSync(path.join(blogPostsDir, file), "utf8");
    }
  }
  return { BLOG_GLOB_PREFIX: prefix, rawBlogFiles };
}

function loadDocsSourceFromDisk() {
  const prefix = "../../../../docs/";
  const rawDocFiles = {};
  const rawCategoryFiles = {};
  if (fs.existsSync(docsDir)) {
    for (const folder of fs.readdirSync(docsDir, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      for (const file of fs.readdirSync(path.join(docsDir, folder.name))) {
        const fullPath = path.join(docsDir, folder.name, file);
        const key = `${prefix}${folder.name}/${file}`;
        if (file.endsWith(".md")) rawDocFiles[key] = fs.readFileSync(fullPath, "utf8");
        else if (file === "_category.json") rawCategoryFiles[key] = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      }
    }
  }
  return { DOCS_GLOB_PREFIX: prefix, rawDocFiles, rawCategoryFiles };
}

function resolveSourceFile(targetPath) {
  const candidates = [
    targetPath,
    `${targetPath}.tsx`,
    `${targetPath}.ts`,
    `${targetPath}.json`,
    path.join(targetPath, "index.tsx"),
    path.join(targetPath, "index.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  throw new Error(`Unable to resolve source file for: ${targetPath}`);
}

function loadTsModule(filename) {
  if (filename.replace(/\.ts$/, "") === docsSourceModule) {
    if (!cache.has(docsSourceModule)) cache.set(docsSourceModule, { exports: loadDocsSourceFromDisk() });
    return cache.get(docsSourceModule).exports;
  }
  if (blogSourceModule && filename.replace(/\.ts$/, "") === blogSourceModule) {
    if (!cache.has(blogSourceModule)) cache.set(blogSourceModule, { exports: loadBlogSourceFromDisk() });
    return cache.get(blogSourceModule).exports;
  }
  const resolved = resolveSourceFile(filename);
  if (cache.has(resolved)) {
    return cache.get(resolved).exports;
  }
  if (resolved.endsWith(".json")) {
    const jsonSource =
      resolved === changelogSnapshotFile && fs.existsSync(changelogCacheFile)
        ? changelogCacheFile
        : resolved;
    const json = JSON.parse(fs.readFileSync(jsonSource, "utf8"));
    cache.set(resolved, { exports: json });
    return json;
  }

  const mod = new Module(resolved, module);
  mod.filename = resolved;
  mod.paths = [...Module._nodeModulePaths(path.dirname(resolved)), ...Module._nodeModulePaths(rootDir)];
  cache.set(resolved, mod);

  mod.require = (id) => {
    if (id === "@/lib/env") {
      return {
        env: {
          API_URL: "https://api.neuronrunner.com",
          GOOGLE_CLIENT_ID: "",
          ENABLE_STUDIO: false,
          ENABLE_DOCS: DOCS_ENABLED,
        },
      };
    }
    if (id.startsWith("@cloud/") && cloudFrontendDir) {
      return loadTsModule(path.join(cloudFrontendDir, id.slice("@cloud/".length)));
    }
    if (id === "@cloud") {
      const isCloud = Boolean(cloudFrontendDir);
      return {
        __esModule: true,
        default: {
          edition: isCloud ? "cloud" : "oss",
          routes: isCloud
            ? [
                { path: "/pricing" },
                { path: "/blog" },
                { path: "/blog/:slug" },
              ]
            : [],
        },
      };
    }
    if (id.endsWith(".css")) {
      return {};
    }
    if (id.startsWith("@/")) {
      return loadTsModule(path.join(srcDir, id.slice(2)));
    }
    if (id.startsWith("./") || id.startsWith("../")) {
      return loadTsModule(path.resolve(path.dirname(resolved), id));
    }
    return Module.prototype.require.call(mod, id);
  };

  let source = fs.readFileSync(resolved, "utf8");
  source = source.replace(/import\.meta\.env/g, "process.env");
  // Browser workers refer to their module URL. This loader compiles to CommonJS.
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

const templatePath = path.join(distDir, "index.html");
if (!fs.existsSync(templatePath)) {
  throw new Error(`Build template not found at ${templatePath}. Run "vite build" first.`);
}

let baseHtml = fs.readFileSync(templatePath, "utf8");

// Initialize i18n in English for static SEO pre-rendering
const i18n = loadTsModule(path.join(srcDir, "i18n/index.ts")).default;

// Load doc pages from the Markdown files in docs/, only when docs are enabled.
let ARTICLES_MAP = {};
if (DOCS_ENABLED) {
  const { getDocsIndex } = loadTsModule(path.join(srcDir, "app/docs/use-docs.ts"));
  ARTICLES_MAP = getDocsIndex("en").pages;
}

const SITE_URL = "https://neuronrunner.com";

function defaultOutFiles(route) {
  const rel = route.replace(/^\//, "");
  return [path.join(distDir, `${rel}.html`), path.join(distDir, rel, "index.html")];
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXml(value) {
  return escapeHtml(value).replace(/'/g, "&apos;");
}

const pages = [
  {
    route: "/",
    entry: path.join(srcDir, "components/landing-page.tsx"),
    title: require("../src/locales/en/landing.json").seo.landing.title,
    description: require("../src/locales/en/landing.json").seo.landing.description,
    outFiles: [path.join(distDir, "index.html")],
  },
  {
    route: "/integrations",
    entry: path.join(srcDir, "components/connectors/connectors-landing.tsx"),
    title: "Integrations & MCP Connectors — Neuron Runner",
    description:
      "Connect your AI agent to GitHub, Slack, Notion, Linear, Postgres, Supabase, and dozens of Model Context Protocol (MCP) servers.",
    outFiles: [
      path.join(distDir, "integrations.html"),
      path.join(distDir, "integrations", "index.html"),
    ],
  },
  {
    route: "/changelog",
    entry: path.join(srcDir, "app/changelog/page.tsx"),
    title: "Changelog — Neuron Runner",
    description: "New features and fixes in Neuron Runner and Neuron Runner Desktop.",
    outFiles: [path.join(distDir, "changelog.html"), path.join(distDir, "changelog", "index.html")],
  },
  {
    route: "/download",
    entry: path.join(srcDir, "app/download/page.tsx"),
    title: "Download Neuron Runner Desktop — macOS, Windows & Linux",
    description:
      "Download Neuron Runner Desktop for macOS, Windows, and Linux. Run Claude Code, Codex, OpenCode, and Antigravity locally ($0/hr) or on Cloud VMs with automatic Cloud Sync and auto-updates.",
    outFiles: [
      path.join(distDir, "download.html"),
      path.join(distDir, "download", "index.html"),
    ],
  },
  {
    route: "/docs",
    entry: path.join(srcDir, "app/docs/client.tsx"),
    title: "Documentation — Neuron Runner",
    description:
      "Run Claude Code, Codex, OpenCode, and Antigravity in Local Docker, Local Folders, Cloud VMs, SSH servers, or self-hosted deployments.",
    outFiles: [
      path.join(distDir, "docs.html"),
      path.join(distDir, "docs", "index.html"),
    ],
  },
  {
    route: "/terms-of-service",
    llmsSection: "Optional",
    entry: path.join(srcDir, "app/terms-of-service/page.tsx"),
    title: "Terms of Service & Acceptable Use Policy — Neuron Runner",
    description:
      "Neuron Runner Terms of Service and Acceptable Use Policy. Strictly prohibits generating sexually explicit, adult, or NSFW content in general, CSAM, non-consensual imagery, and unlawful content.",
    outFiles: [
      path.join(distDir, "terms-of-service.html"),
      path.join(distDir, "terms-of-service", "index.html"),
    ],
  },
  {
    route: "/privacy-policy",
    llmsSection: "Optional",
    entry: path.join(srcDir, "app/privacy-policy/page.tsx"),
    title: "Privacy Policy — Neuron Runner",
    description:
      "Neuron Runner Privacy Policy covering data collection, cloud Linux sandboxes, AI model privacy, BYOK credentials, and user rights.",
    outFiles: [
      path.join(distDir, "privacy-policy.html"),
      path.join(distDir, "privacy-policy", "index.html"),
    ],
  },
];

if (!DOCS_ENABLED) {
  const docsPageIndex = pages.findIndex((page) => page.route === "/docs");
  if (docsPageIndex !== -1) pages.splice(docsPageIndex, 1);
}

// Add every doc page to the pre-render queue when docs are enabled.
for (const [slug, article] of Object.entries(ARTICLES_MAP)) {
  const docDescription = article.description || "NeuronRunner documentation.";
  const docSchema = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        headline: article.title,
        description: docDescription,
        url: `https://neuronrunner.com/docs/${slug}`,
        publisher: {
          "@type": "Organization",
          name: "Neuron Runner",
          url: "https://neuronrunner.com/",
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "Documentation",
            item: "https://neuronrunner.com/docs",
          },
          {
            "@type": "ListItem",
            position: 2,
            name: article.title,
            item: `https://neuronrunner.com/docs/${slug}`,
          },
        ],
      },
    ],
  };

  pages.push({
    route: `/docs/${slug}`,
    entry: path.join(srcDir, "app/docs/client.tsx"),
    routePattern: "/docs/:slug",
    llmsSection: "Docs",
    markdown: `# ${article.title}\n\nURL: ${SITE_URL}/docs/${slug}\n\n${article.body}`,
    title: `${article.title} — Neuron Runner Docs`,
    description: docDescription,
    ogType: "article",
    jsonLd: docSchema,
    outFiles: [
      path.join(distDir, "docs", `${slug}.html`),
      path.join(distDir, "docs", slug, "index.html"),
    ],
  });
}

// Add blog index + every blog post when building the Cloud overlay.
if (cloudFrontendDir && fs.existsSync(path.join(cloudFrontendDir, "app/blog/page.tsx"))) {
  const { BLOG_POSTS = [] } = loadTsModule(path.join(cloudFrontendDir, "app/blog/blog-loader.ts"));
  pages.push({
    route: "/blog",
    entry: path.join(cloudFrontendDir, "app/blog/page.tsx"),
    lastmod: BLOG_POSTS.map((post) => post.date).sort().pop(),
    llmsSection: "Blog",
    title: "Blog — Neuron Runner",
    description:
      "Engineering notes, sandboxing lessons, and practical guides for BYOS, BYOK, and open-source AI coding agent workflows.",
    outFiles: [
      path.join(distDir, "blog.html"),
      path.join(distDir, "blog", "index.html"),
    ],
  });

  for (const post of BLOG_POSTS) {
    const postUrl = `https://neuronrunner.com/blog/${post.slug}`;
    const postSchema = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "BlogPosting",
          headline: post.title,
          description: post.description,
          datePublished: post.date,
          author: { "@type": "Person", name: post.author },
          url: postUrl,
          publisher: {
            "@type": "Organization",
            name: "Neuron Runner",
            url: "https://neuronrunner.com/",
          },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Blog", item: "https://neuronrunner.com/blog" },
            { "@type": "ListItem", position: 2, name: post.title, item: postUrl },
          ],
        },
      ],
    };

    pages.push({
      route: `/blog/${post.slug}`,
      entry: path.join(cloudFrontendDir, "app/blog/post-page.tsx"),
      routePattern: "/blog/:slug",
      lastmod: post.date,
      llmsSection: "Blog",
      markdown: `# ${post.title}\n\nURL: ${postUrl}\nPublished: ${post.date}\n\n${post.content}`,
      title: `${post.title} — Neuron Runner Blog`,
      description: post.description,
      ogType: "article",
      ogImage: post.coverImage
        ? (post.coverImage.startsWith("http") ? post.coverImage : `https://neuronrunner.com${post.coverImage}`)
        : null,
      jsonLd: postSchema,
      outFiles: [
        path.join(distDir, "blog", `${post.slug}.html`),
        path.join(distDir, "blog", post.slug, "index.html"),
      ],
    });
  }
}

// Cloud-only pages (pricing, comparisons) and site-wide SEO data from the overlay.
let cloudSeo = null;
const cloudSeoModule = cloudFrontendDir ? path.join(cloudFrontendDir, "seo/prerender-pages.ts") : null;
if (cloudSeoModule && fs.existsSync(cloudSeoModule)) {
  cloudSeo = loadTsModule(cloudSeoModule);
  const t = i18n.getFixedT("en", "landing");
  for (const page of cloudSeo.getPrerenderPages({ t })) {
    pages.push({ ...page, entry: path.join(cloudFrontendDir, page.entry), outFiles: defaultOutFiles(page.route) });
  }
  if (cloudSeo.softwareOffers) {
    // index.html ships the OSS default (free); the hosted edition lists its real plans.
    baseHtml = baseHtml.replace(/"offers":\s*\{[^{}]*\}/, () =>
      `"offers": ${JSON.stringify(cloudSeo.softwareOffers, null, 2).replace(/\n/g, "\n          ")}`
    );
  }
}

console.log(`Starting SEO pre-rendering for ${pages.length} public routes...`);
const renderedPages = [];

let successCount = 0;
for (const page of pages) {
  try {
    const Component = loadTsModule(page.entry).default;
    const markup = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: [page.route] },
        page.routePattern
          ? // Route wrapper so useParams() sees the page's slug.
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: page.routePattern, element: React.createElement(Component) })
            )
          : React.createElement(Component)
      )
    );

    // No trailing slash, except the root: matches the sitemap, the client-side SEO
    // component and nginx, which 301s "/path/" to "/path".
    const canonicalUrl = `${SITE_URL}${page.route}`;
    const title = escapeHtml(page.title);
    const description = escapeHtml(page.description);

    let html = baseHtml
      .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${title}</title>`)
      .replace(
        /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta name="description" content="${description}" />`
      )
      .replace(
        /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
        () => `<link rel="canonical" href="${canonicalUrl}" />`
      )
      .replace(
        /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta property="og:title" content="${title}" />`
      )
      .replace(
        /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta property="og:description" content="${description}" />`
      )
      .replace(
        /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta property="og:url" content="${canonicalUrl}" />`
      )
      .replace(
        /<meta\s+property="og:type"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta property="og:type" content="${page.ogType || "website"}" />`
      )
      .replace(
        /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta name="twitter:title" content="${title}" />`
      )
      .replace(
        /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
        () => `<meta name="twitter:description" content="${description}" />`
      );

    if (page.ogImage) {
      html = html
        .replace(
          /<meta\s+property="og:image"\s+content="[^"]*"\s*\/?>/i,
          () => `<meta property="og:image" content="${page.ogImage}" />`
        )
        .replace(
          /<meta\s+name="twitter:image"\s+content="[^"]*"\s*\/?>/i,
          () => `<meta name="twitter:image" content="${page.ogImage}" />`
        );
    }

    if (page.jsonLd) {
      const json = JSON.stringify(page.jsonLd, null, 2).replace(/</g, "\\u003c");
      const jsonLdTag = `\n    <script type="application/ld+json">\n    ${json}\n    </script>\n  </head>`;
      html = html.replace("</head>", () => jsonLdTag);
    }

    html = html.replace('<div id="root"></div>', () => `<div id="root">${markup}</div>`);

    for (const outFile of page.outFiles) {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, html, "utf8");
    }

    successCount++;
    renderedPages.push(page);
    console.log(`✓ Pre-rendered ${page.route} (${(markup.length / 1024).toFixed(1)} KB)`);
  } catch (err) {
    console.error(`✗ Failed to pre-render ${page.route}:`, err.message);
  }
}

console.log(`Successfully pre-rendered ${successCount}/${pages.length} pages for production SEO!`);

// sitemap.xml is generated from the pages that were actually pre-rendered, so
// every public route (blog posts, comparisons, docs when enabled) is listed
// with one URL form and, where known, its real last-modified date.
{
  const entries = renderedPages.map((page) => {
    const lines = [`    <loc>${escapeXml(`${SITE_URL}${page.route}`)}</loc>`];
    if (page.lastmod) lines.push(`    <lastmod>${escapeXml(page.lastmod)}</lastmod>`);
    return `  <url>\n${lines.join("\n")}\n  </url>`;
  });
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join("\n")}\n</urlset>\n`;
  fs.writeFileSync(path.join(distDir, "sitemap.xml"), sitemap, "utf8");
  console.log(`Wrote sitemap.xml with ${entries.length} URLs.`);
}

// llms.txt (https://llmstxt.org): a Markdown map of the site for AI assistants,
// plus llms-full.txt with the full text of pages that have a Markdown body.
{
  const summary = cloudSeo?.llmsSummary || {
    title: "Neuron Runner",
    summary:
      "Neuron Runner is an open-source, self-hostable workspace for AI coding agents with isolated sandboxes, a browser terminal, an editor, Git/GitHub pull requests, BYOK and MCP support.",
    details: ["Source code (AGPL-3.0): https://github.com/neuronrunner/neuronrunner"],
  };
  const sectionOrder = ["Product", "Comparisons", "Docs", "Blog", "Optional"];
  const sections = new Map(sectionOrder.map((name) => [name, []]));
  for (const page of renderedPages) {
    const name = page.llmsSection || "Product";
    if (!sections.has(name)) sections.set(name, []);
    const label = page.title.replace(/\s+—\s+Neuron Runner.*$/, "");
    sections.get(name).push(`- [${label}](${SITE_URL}${page.route}): ${page.description}`);
  }
  const header = [`# ${summary.title}`, "", `> ${summary.summary}`, "", ...summary.details.map((line) => `- ${line}`)];
  const llms = [...header];
  for (const [name, items] of sections) {
    if (items.length) llms.push("", `## ${name}`, "", ...items);
  }
  fs.writeFileSync(path.join(distDir, "llms.txt"), `${llms.join("\n")}\n`, "utf8");

  const full = [...header];
  for (const page of renderedPages) {
    if (page.markdown) full.push("", "---", "", page.markdown.trim());
  }
  fs.writeFileSync(path.join(distDir, "llms-full.txt"), `${full.join("\n")}\n`, "utf8");
  console.log("Wrote llms.txt and llms-full.txt.");
}

if (!DOCS_ENABLED) {
  // Keep the docs source intact for the CLI launch, but keep docs out of the
  // deployed build: no crawling and redirect direct hits. (They are never
  // pre-rendered, so the generated sitemap and llms.txt already omit them.)
  const robotsPath = path.join(distDir, "robots.txt");
  if (fs.existsSync(robotsPath)) {
    let robots = fs.readFileSync(robotsPath, "utf8");
    if (!robots.includes("Disallow: /docs/")) {
      robots = robots.replace(/Sitemap:/, "Disallow: /docs/\n\nSitemap:");
      fs.writeFileSync(robotsPath, robots);
    }
  }

  const redirectsPath = path.join(distDir, "_redirects");
  let redirects = fs.existsSync(redirectsPath) ? fs.readFileSync(redirectsPath, "utf8").trimEnd() : "";
  if (!redirects.split("\n").some((line) => line.startsWith("/docs "))) {
    redirects += `${redirects ? "\n" : ""}/docs / 302\n/docs/* / 302\n`;
    fs.writeFileSync(redirectsPath, redirects);
  }

  console.log("Docs are disabled: added robots rules and redirects.");
}
