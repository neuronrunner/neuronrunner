// Builds the docs navigation, pages, and full-text search index from the
// Markdown files in the repository's `docs/` folder. See docs/README.md.

export interface DocHeading {
  id: string;
  title: string;
}

export interface DocSection {
  headingId?: string;
  headingTitle?: string;
  text: string;
}

export interface DocPage {
  slug: string;
  title: string;
  description: string;
  badge?: string;
  keywords: string[];
  body: string;
  plainText: string;
  sections: DocSection[];
  headings: DocHeading[];
  categoryId: string;
  categoryTitle: string;
  /** Path of the Markdown file relative to `docs/`, e.g. `01-getting-started/01-introduction.md`. */
  sourcePath: string;
}

export interface DocCategory {
  id: string;
  title: string;
  icon: string;
  items: DocPage[];
}

export interface DocsIndex {
  categories: DocCategory[];
  pages: Record<string, DocPage>;
  ordered: DocPage[];
}

export interface DocSearchResult {
  page: DocPage;
  score: number;
  matchedHeadingId?: string;
  matchedHeadingTitle?: string;
  snippet?: string;
}

interface CategoryMeta {
  title?: string | Record<string, string>;
  icon?: string;
}

const DEFAULT_LANGUAGE = "en";
const ORDER_PREFIX = /^(\d+)-/;
const FILE_NAME = /^(?:\d+-)?([^.]+?)(?:\.([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?))?\.md$/;

/** Normalizes keys like `../../../../docs/01-a/02-b.md` to `01-a/02-b.md`. */
function relativeDocPath(key: string, prefix: string): string {
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

function stripOrder(name: string): string {
  return name.replace(ORDER_PREFIX, "");
}

function orderOf(name: string): number {
  const match = name.match(ORDER_PREFIX);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed.replace(/\s+#.*$/, "");
}

/** Parses a minimal `key: value` front matter block. */
export function parseFrontMatter(source: string): { data: Record<string, string>; body: string } {
  const normalized = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { data: {}, body: normalized };

  const data: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (kv) data[kv[1]] = unquote(kv[2]);
  }
  return { data, body: normalized.slice(match[0].length) };
}

/** Plain text of a Markdown heading line (inline code, links and emphasis removed). */
export function headingText(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+#+\s*$/, "")
    .trim();
}

export function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/ı/g, "i")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-") || "section"
  );
}

/** Returns a function that hands out unique ids in order, like GitHub does (`a`, `a-1`, ...). */
export function createSlugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = slugifyHeading(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}

/** Strips Markdown syntax while keeping error strings, commands, and prose searchable. */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, " $1 ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, " $1 ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, " $1 ")
    .replace(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/gim, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\|[\s:-]+\|$/gm, " ")
    .replace(/\|/g, " ")
    .replace(/^[#*-]+\s+/gm, "")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Level-2 headings outside fenced code blocks, used for the table of contents. */
export function extractHeadings(body: string): DocHeading[] {
  const headings: DocHeading[] = [];
  const slug = createSlugger();
  let fence: string | null = null;

  for (const line of body.split("\n")) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (!heading) continue;
    const title = headingText(heading[2]);
    const id = slug(title);
    if (heading[1].length === 2) headings.push({ id, title });
  }
  return headings;
}

/** Splits the document into heading-tagged plain-text sections for snippet search. */
export function extractSections(body: string): DocSection[] {
  const sections: DocSection[] = [];
  const slug = createSlugger();
  let fence: string | null = null;
  let current: { headingId?: string; headingTitle?: string; lines: string[] } = { lines: [] };

  const flush = () => {
    const text = markdownToPlainText(current.lines.join("\n"));
    if (text || current.headingTitle) {
      sections.push({
        headingId: current.headingId,
        headingTitle: current.headingTitle,
        text,
      });
    }
  };

  for (const line of body.split("\n")) {
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      current.lines.push(line);
      continue;
    }
    if (!fence) {
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        const title = headingText(heading[2]);
        const id = slug(title);
        if (heading[1].length <= 3) {
          flush();
          current = { headingId: id, headingTitle: title, lines: [] };
          continue;
        }
      }
    }
    current.lines.push(line);
  }
  flush();
  return sections;
}

/** Picks the best entry for `language`: exact match, then base language, then English. */
function pickLanguage<T>(variants: Record<string, T>, language: string): T | undefined {
  const base = language.split("-")[0];
  return variants[language] ?? variants[base] ?? variants[DEFAULT_LANGUAGE] ?? Object.values(variants)[0];
}

function categoryTitle(meta: CategoryMeta | undefined, folder: string, language: string): string {
  const title = meta?.title;
  if (typeof title === "string") return title;
  if (title && typeof title === "object") {
    const picked = pickLanguage(title, language);
    if (picked) return picked;
  }
  return stripOrder(folder)
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Maps a relative `.md` link (as written in a docs page) to its slug, if it is one. */
export function slugFromDocLink(href: string): { slug: string; hash: string } | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("/") || href.startsWith("#")) return null;
  const [pathPart, hash = ""] = href.split("#");
  const fileName = pathPart.split("/").pop() ?? "";
  const match = fileName.match(FILE_NAME);
  if (!match) return null;
  return { slug: match[1], hash: hash ? `#${hash}` : "" };
}

function normalizeForSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i");
}

function buildSnippet(text: string, queryNorm: string, terms: string[]): string | undefined {
  if (!text) return undefined;
  const lower = normalizeForSearch(text);
  let idx = lower.indexOf(queryNorm);
  let matchLen = queryNorm.length;
  if (idx === -1) {
    for (const term of terms) {
      const pos = lower.indexOf(term);
      if (pos !== -1) {
        idx = pos;
        matchLen = term.length;
        break;
      }
    }
  }
  if (idx === -1) return undefined;
  const radius = 58;
  const start = Math.max(0, idx - radius);
  const end = Math.min(text.length, idx + matchLen + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

/** Full-text search across titles, descriptions, keywords, headings, and body/error messages. */
export function searchDocs(pages: DocPage[], rawQuery: string, limit = 20): DocSearchResult[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  const queryNorm = normalizeForSearch(trimmed);
  const terms = queryNorm.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const results: DocSearchResult[] = [];

  for (const page of pages) {
    const titleNorm = normalizeForSearch(page.title);
    const descNorm = normalizeForSearch(page.description);
    const slugNorm = normalizeForSearch(page.slug);
    const catNorm = normalizeForSearch(page.categoryTitle);
    const keywordsNorm = normalizeForSearch(page.keywords.join(" "));
    const bodyNorm = normalizeForSearch(page.plainText);
    const combined = `${titleNorm} ${descNorm} ${slugNorm} ${catNorm} ${keywordsNorm} ${bodyNorm}`;

    // Require every whitespace-separated term to appear somewhere in the page.
    if (!terms.every((term) => combined.includes(term))) continue;

    let score = 0;
    if (titleNorm === queryNorm || slugNorm === queryNorm) score += 120;
    else if (titleNorm.includes(queryNorm)) score += 80;
    else if (terms.every((t) => titleNorm.includes(t))) score += 60;

    if (keywordsNorm.includes(queryNorm)) score += 45;
    if (descNorm.includes(queryNorm)) score += 35;
    if (bodyNorm.includes(queryNorm)) score += 30;

    for (const term of terms) {
      if (titleNorm.includes(term)) score += 15;
      if (keywordsNorm.includes(term)) score += 12;
      if (descNorm.includes(term)) score += 8;
      if (bodyNorm.includes(term)) score += 5;
    }

    let matchedHeadingId: string | undefined;
    let matchedHeadingTitle: string | undefined;
    let snippet: string | undefined;

    // Prefer the most specific section matching the full query or the most terms.
    let bestSectionScore = -1;
    let bestHeadingBonus = 0;
    for (const section of page.sections) {
      const hNorm = normalizeForSearch(section.headingTitle ?? "");
      const tNorm = normalizeForSearch(section.text);
      let sScore = 0;
      let hBonus = 0;
      if (hNorm && hNorm.includes(queryNorm)) {
        sScore += 50;
        hBonus += 40;
      }
      if (tNorm.includes(queryNorm)) sScore += 40;
      for (const term of terms) {
        if (hNorm.includes(term)) {
          sScore += 18;
          hBonus += 15;
        }
        if (tNorm.includes(term)) sScore += 6;
      }
      if (sScore > bestSectionScore) {
        bestSectionScore = sScore;
        bestHeadingBonus = hBonus;
        matchedHeadingId = section.headingId;
        matchedHeadingTitle = section.headingTitle;
        snippet = buildSnippet(section.text, queryNorm, terms);
      }
    }

    if (bestHeadingBonus > 0) {
      score += bestHeadingBonus;
    }

    if (!snippet && bodyNorm.includes(terms[0])) {
      snippet = buildSnippet(page.plainText, queryNorm, terms);
    }

    results.push({
      page,
      score,
      matchedHeadingId,
      matchedHeadingTitle,
      snippet,
    });
  }

  return results
    .sort((a, b) => b.score - a.score || a.page.title.localeCompare(b.page.title))
    .slice(0, limit);
}

/** Suggests existing pages close to an invalid or mistyped docs slug. */
export function suggestSimilarPages(pages: DocPage[], unknownSlug: string, limit = 4): DocPage[] {
  const tokens = normalizeForSearch(unknownSlug)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
  if (tokens.length === 0) return pages.slice(0, limit);

  const scored = pages
    .map((page) => {
      const haystack = normalizeForSearch(
        `${page.slug} ${page.title} ${page.description} ${page.keywords.join(" ")}`
      );
      let score = 0;
      for (const token of tokens) {
        if (page.slug.includes(token)) score += 6;
        if (haystack.includes(token)) score += 2;
      }
      return { page, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return pages.slice(0, limit);
  return scored.slice(0, limit).map((entry) => entry.page);
}

export function buildDocsIndex(
  files: Record<string, string>,
  categoryFiles: Record<string, unknown>,
  language: string,
  prefix = "",
): DocsIndex {
  // folder -> slug -> language -> { fileName, source }
  const tree = new Map<string, Map<string, Record<string, { fileName: string; source: string }>>>();

  for (const [key, source] of Object.entries(files)) {
    const path = relativeDocPath(key, prefix);
    const parts = path.split("/");
    if (parts.length !== 2) continue;
    const [folder, fileName] = parts;
    const match = fileName.match(FILE_NAME);
    if (!match) continue;
    const [, slug, lang = DEFAULT_LANGUAGE] = match;

    if (!tree.has(folder)) tree.set(folder, new Map());
    const pagesInFolder = tree.get(folder)!;
    if (!pagesInFolder.has(slug)) pagesInFolder.set(slug, {});
    pagesInFolder.get(slug)![lang] = { fileName, source };
  }

  const categoryMeta = new Map<string, CategoryMeta>();
  for (const [key, value] of Object.entries(categoryFiles)) {
    const folder = relativeDocPath(key, prefix).split("/")[0];
    if (value && typeof value === "object") categoryMeta.set(folder, value as CategoryMeta);
  }

  const categories: DocCategory[] = [];
  const pages: Record<string, DocPage> = {};

  const folders = [...tree.keys()].sort((a, b) => orderOf(a) - orderOf(b) || a.localeCompare(b));
  for (const folder of folders) {
    const meta = categoryMeta.get(folder);
    const category: DocCategory = {
      id: stripOrder(folder),
      title: categoryTitle(meta, folder, language),
      icon: meta?.icon ?? "book",
      items: [],
    };

    const entries = [...tree.get(folder)!.entries()]
      .map(([slug, variants]) => ({ slug, variants, english: variants[DEFAULT_LANGUAGE] ?? Object.values(variants)[0] }))
      .sort((a, b) => orderOf(a.english.fileName) - orderOf(b.english.fileName) || a.slug.localeCompare(b.slug));

    for (const { slug, variants } of entries) {
      if (pages[slug]) {
        console.warn(`[docs] Duplicate page slug "${slug}" in ${folder}; skipping it.`);
        continue;
      }
      const chosen = pickLanguage(variants, language)!;
      const { data, body } = parseFrontMatter(chosen.source);
      const keywords = (data.keywords ?? "")
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      const page: DocPage = {
        slug,
        title: data.title || headingText(body.match(/^#\s+(.+)$/m)?.[1] ?? slug),
        description: data.description ?? "",
        badge: data.badge || undefined,
        keywords,
        body,
        plainText: markdownToPlainText(body),
        sections: extractSections(body),
        headings: extractHeadings(body),
        categoryId: category.id,
        categoryTitle: category.title,
        sourcePath: `${folder}/${chosen.fileName}`,
      };
      pages[slug] = page;
      category.items.push(page);
    }

    if (category.items.length > 0) categories.push(category);
  }

  return { categories, pages, ordered: categories.flatMap((cat) => cat.items) };
}
