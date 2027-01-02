import { GITHUB_REPO, GITHUB_REPO_URL } from "@/components/github-stars";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface RawRelease {
  tag: string;
  name?: string;
  published_at: string;
  html_url?: string;
  body?: string;
  assets?: ReleaseAsset[];
}

export interface ChangelogListItem {
  text: string;
  children?: string[];
}

export type ChangelogBlock =
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: ChangelogListItem[] }
  | { type: "code"; lang?: string; code: string };

export interface ChangelogPrItem {
  text: string;
  prNumber?: string;
  url?: string;
}

export interface ChangelogEntry {
  tag: string;
  versionLabel: string;
  isDesktop: boolean;
  date: string;
  publishedAt: string;
  title: string;
  blocks: ChangelogBlock[];
  prChanges: ChangelogPrItem[];
  releaseUrl: string;
  docLink?: { slug: string; label: string };
}

export type InlineToken =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; href: string; external: boolean };

const RELEASE_TAG_RE = /^(desktop-)?v\d+\.\d+\.\d+$/;
const INSTALLER_ASSET_RE = /\.(dmg|pkg|exe|deb|AppImage|zip)$/i;
const FULL_CHANGELOG_RE = /^\s*\*{0,2}full changelog\*{0,2}\s*:/i;
const GENERATED_PR_RE =
  /^(.*?)(?:\s+by\s+@[\w-]+)?\s+in\s+(https:\/\/github\.com\/[^\s)]+\/pull\/(\d+))\s*$/i;
const CONVENTIONAL_PREFIX_RE =
  /^(?:feat|fix|perf|refactor|docs|chore|ci|build|style|test|copy)(?:\([^)]+\))?!?:\s*/i;
const DOC_LINK_RE =
  /\[([^\]]+)\]\((?:https?:\/\/(?:www\.)?neuronrunner\.com)?\/docs\/([a-z0-9-]+)\/?\)/i;

const SESSION_CACHE_KEY = "nr:changelog:releases:v1";
const SESSION_CACHE_TTL_MS = 5 * 60 * 1000;

export const CORE_INITIAL_RELEASE: RawRelease = {
  tag: "v0.1.0",
  name: "First open-source release",
  published_at: "2026-11-23T00:00:00Z",
  html_url: `${GITHUB_REPO_URL}/blob/main/CHANGELOG.md`,
  body: "Self-host Neuron Runner with Docker workspaces, a browser terminal, Git and MCP integrations.",
};

function isSafeHref(raw: string): boolean {
  const href = raw.trim();
  if (!href) return false;
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  try {
    const parsed = new URL(href);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function normalizeAssets(rawAssets: unknown): ReleaseAsset[] {
  if (!Array.isArray(rawAssets)) return [];
  const out: ReleaseAsset[] = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = String(rec.name ?? "").trim();
    const url = String(rec.browser_download_url ?? "").trim();
    if (name && url && INSTALLER_ASSET_RE.test(name) && isSafeHref(url)) {
      out.push({ name, browser_download_url: url });
    }
  }
  return out;
}

export function normalizeRawReleases(input: unknown): RawRelease[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: RawRelease[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.draft || rec.prerelease) continue;
    const tag = String(rec.tag ?? rec.tag_name ?? "").trim();
    const publishedAt = String(rec.published_at ?? "").trim();
    if (!RELEASE_TAG_RE.test(tag) || !publishedAt || !Number.isFinite(Date.parse(publishedAt)) || seen.has(tag)) {
      continue;
    }
    seen.add(tag);
    const assets = normalizeAssets(rec.assets);
    out.push({
      tag,
      name: String(rec.name ?? "").trim() || tag,
      published_at: publishedAt,
      html_url:
        String(rec.html_url ?? "").trim() || `${GITHUB_REPO_URL}/releases/tag/${tag}`,
      body: String(rec.body ?? ""),
      ...(assets.length ? { assets } : {}),
    });
  }
  out.sort((a, b) => b.published_at.localeCompare(a.published_at));
  return out;
}

export function findLatestDesktopRelease(releases: RawRelease[]): RawRelease | null {
  const normalized = normalizeRawReleases(releases);
  return (
    normalized.find(
      (r) =>
        r.tag.startsWith("desktop-v") ||
        Boolean(r.assets?.some((a) => /\.(dmg|pkg|exe|deb|AppImage)$/i.test(a.name))),
    ) || null
  );
}

function isGenericVersionHeading(heading: string, tag: string, releaseName: string): boolean {
  const clean = heading.trim().toLowerCase().replace(/^v/, "");
  const version = tag.replace(/^desktop-/, "").toLowerCase();
  const bareVersion = version.replace(/^v/, "");
  const normalizedName = releaseName.trim().toLowerCase();

  if (heading.trim().toLowerCase() === normalizedName) return true;
  if (clean === tag.toLowerCase() || clean === version || clean === bareVersion) return true;
  if (/^(?:neuron\s*runner\s*)?(?:desktop\s*)?v?\d+\.\d+\.\d+$/.test(heading.trim().toLowerCase())) {
    return true;
  }
  if (/^what'?s\s+(?:new|fixed|changed)(?:\s+in\s+(?:desktop\s+)?v?\d+\.\d+\.\d+)?$/i.test(heading.trim())) {
    return true;
  }
  return false;
}

function isDefaultReleaseTitle(name: string, tag: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.toLowerCase() === tag.toLowerCase()) return true;
  return /^(?:neuron\s*runner\s*)?(?:desktop\s*)?v?\d+\.\d+\.\d+$/i.test(trimmed);
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatGeneratedPrLine(rawLine: string): ChangelogPrItem | null {
  const match = rawLine.trim().match(GENERATED_PR_RE);
  if (!match) return null;
  let description = match[1].trim();
  const url = match[2].trim();
  const prNumber = match[3];
  description = description.replace(CONVENTIONAL_PREFIX_RE, "").trim();
  description = capitalizeFirst(description);
  if (!description) return null;
  return { text: description, prNumber, url };
}

function formatListLine(rawLine: string): string {
  const pr = formatGeneratedPrLine(rawLine);
  if (pr && pr.url && pr.prNumber) {
    return `${pr.text} ([#${pr.prNumber}](${pr.url}))`;
  }
  return rawLine.trim();
}

export function parseReleaseBody(
  body: string,
  tag: string,
  releaseName: string,
): {
  promotedTitle?: string;
  blocks: ChangelogBlock[];
  prChanges: ChangelogPrItem[];
  docLink?: { slug: string; label: string };
} {
  const normalized = (body || "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return { blocks: [], prChanges: [] };
  }

  const docMatch = normalized.match(DOC_LINK_RE);
  const docLink = docMatch ? { label: docMatch[1].trim(), slug: docMatch[2].trim() } : undefined;

  // Strip GitHub's auto-appended "**Full Changelog**: ..." footer and trailing dividers.
  const rawLines = normalized.split("\n").filter((line) => !FULL_CHANGELOG_RE.test(line));
  while (rawLines.length && (/^\s*---+\s*$/.test(rawLines[rawLines.length - 1]) || !rawLines[rawLines.length - 1].trim())) {
    rawLines.pop();
  }

  // If a release has curated content before a "## What's Changed" PR dump, split the
  // large auto-generated PR list into a collapsible disclosure so the page stays readable.
  let mainLines = rawLines;
  const prChanges: ChangelogPrItem[] = [];
  const whatsChangedIdx = rawLines.findIndex((line) => /^#{1,3}\s+what'?s\s+changed\s*$/i.test(line.trim()));
  if (whatsChangedIdx > 0) {
    const before = rawLines.slice(0, whatsChangedIdx).filter((l) => l.trim() && !/^\s*---+\s*$/.test(l));
    const after = rawLines.slice(whatsChangedIdx + 1);
    const parsedPrs: ChangelogPrItem[] = [];
    for (const line of after) {
      const m = line.match(/^\s*[-*]\s+(.+)$/);
      if (!m) continue;
      const pr = formatGeneratedPrLine(m[1]);
      if (pr) parsedPrs.push(pr);
    }
    if (before.length > 0 && parsedPrs.length > 0) {
      mainLines = rawLines.slice(0, whatsChangedIdx);
      while (mainLines.length && (/^\s*---+\s*$/.test(mainLines[mainLines.length - 1]) || !mainLines[mainLines.length - 1].trim())) {
        mainLines.pop();
      }
      prChanges.push(...parsedPrs);
    }
  }

  const blocks: ChangelogBlock[] = [];
  let promotedTitle: string | undefined;
  let i = 0;

  while (i < mainLines.length) {
    const line = mainLines[i];
    const trimmed = line.trim();

    if (!trimmed || /^---+$/.test(trimmed) || /^<\/?details>$/i.test(trimmed)) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```(\w*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || undefined;
      const codeLines: string[] = [];
      i++;
      while (i < mainLines.length && !mainLines[i].trim().startsWith("```")) {
        codeLines.push(mainLines[i]);
        i++;
      }
      if (i < mainLines.length) i++; // skip closing fence
      const code = codeLines.join("\n").trimEnd();
      if (code) blocks.push({ type: "code", lang, code });
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const headingText = headingMatch[2].replace(/\s+#+\s*$/, "").trim();
      if (blocks.length === 0 && !promotedTitle) {
        if (isGenericVersionHeading(headingText, tag, releaseName)) {
          i++;
          continue;
        }
        if (isDefaultReleaseTitle(releaseName, tag) && headingMatch[1].length <= 2) {
          promotedTitle = headingText;
          i++;
          continue;
        }
      }
      if (!/^what'?s\s+changed$/i.test(headingText)) {
        blocks.push({ type: "heading", text: headingText });
      }
      i++;
      continue;
    }

    // Bullet list (- or *) with single-level nested sub-bullets
    if (/^\s*[-*]\s+/.test(line)) {
      const items: ChangelogListItem[] = [];
      while (i < mainLines.length) {
        const cur = mainLines[i];
        const nestedMatch = cur.match(/^(?: {2,}|\t+)[-*]\s+(.+)$/);
        if (nestedMatch && items.length > 0) {
          const parent = items[items.length - 1];
          parent.children = parent.children || [];
          parent.children.push(formatListLine(nestedMatch[1]));
          i++;
          continue;
        }
        const topMatch = cur.match(/^\s*[-*]\s+(.+)$/);
        if (topMatch) {
          items.push({ text: formatListLine(topMatch[1]) });
          i++;
          continue;
        }
        break;
      }
      if (items.length) blocks.push({ type: "list", items });
      continue;
    }

    // Paragraph (join consecutive non-special lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < mainLines.length) {
      const next = mainLines[i];
      const nextTrimmed = next.trim();
      if (
        !nextTrimmed ||
        /^---+$/.test(nextTrimmed) ||
        /^```/.test(nextTrimmed) ||
        /^#{1,4}\s+/.test(nextTrimmed) ||
        /^\s*[-*]\s+/.test(next)
      ) {
        break;
      }
      paraLines.push(nextTrimmed);
      i++;
    }
    blocks.push({ type: "paragraph", text: paraLines.join(" ") });
  }

  return { promotedTitle, blocks, prChanges, docLink };
}

export function buildChangelogEntry(raw: RawRelease): ChangelogEntry {
  const isDesktop = raw.tag.startsWith("desktop-");
  const version = raw.tag.replace(/^desktop-/, "");
  const versionLabel = `${isDesktop ? "Desktop" : "Core"} ${version}`;
  const rawName = (raw.name || "").trim() || raw.tag;
  const parsed = parseReleaseBody(raw.body || "", raw.tag, rawName);

  const defaultTitle = isDesktop ? `Neuron Runner Desktop ${version}` : `Neuron Runner ${version}`;
  const title = parsed.promotedTitle || (rawName === raw.tag ? defaultTitle : rawName);

  return {
    tag: raw.tag,
    versionLabel,
    isDesktop,
    date: raw.published_at.slice(0, 10),
    publishedAt: raw.published_at,
    title,
    blocks: parsed.blocks,
    prChanges: parsed.prChanges,
    releaseUrl: raw.html_url || `${GITHUB_REPO_URL}/releases/tag/${raw.tag}`,
    docLink: parsed.docLink,
  };
}

export function buildChangelogEntries(rawReleases: RawRelease[]): ChangelogEntry[] {
  const normalized = normalizeRawReleases(rawReleases);
  const hasInitialCore = normalized.some((r) => r.tag === CORE_INITIAL_RELEASE.tag);
  const combined = hasInitialCore ? normalized : [...normalized, CORE_INITIAL_RELEASE];
  return combined
    .map(buildChangelogEntry)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

/**
 * Tokenize inline Markdown (`code`, **bold**, *italic*, [label](url), bare https URLs)
 * into safe structured tokens without using dangerouslySetInnerHTML.
 */
export function parseInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern =
    /`([^`]+)`|\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*|(https?:\/\/[^\s)<>]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: "text", text: text.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      tokens.push({ type: "code", text: match[1] });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const label = match[2];
      const href = match[3];
      if (isSafeHref(href)) {
        const internalDocs = href.match(/^(?:https?:\/\/(?:www\.)?neuronrunner\.com)?(\/docs\/[^\s#?]*)/i);
        tokens.push({
          type: "link",
          label,
          href: internalDocs ? internalDocs[1] : href,
          external: !internalDocs && !href.startsWith("/"),
        });
      } else {
        tokens.push({ type: "text", text: label });
      }
    } else if (match[4] !== undefined) {
      tokens.push({ type: "bold", text: match[4] });
    } else if (match[5] !== undefined) {
      tokens.push({ type: "italic", text: match[5] });
    } else if (match[6] !== undefined) {
      let url = match[6];
      let trailing = "";
      while (/[.,;:!?]$/.test(url)) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      const prMatch = url.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)$/i);
      tokens.push({
        type: "link",
        label: prMatch ? `#${prMatch[1]}` : url.replace(/^https?:\/\//, ""),
        href: url,
        external: true,
      });
      if (trailing) tokens.push({ type: "text", text: trailing });
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: "text", text: text.slice(lastIndex) });
  }
  return tokens;
}

export function readCachedReleases(): RawRelease[] | null {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; releases?: RawRelease[] };
    if (
      !parsed ||
      typeof parsed.savedAt !== "number" ||
      Date.now() - parsed.savedAt > SESSION_CACHE_TTL_MS ||
      !Array.isArray(parsed.releases) ||
      parsed.releases.length === 0
    ) {
      return null;
    }
    return parsed.releases;
  } catch {
    return null;
  }
}

export function writeCachedReleases(releases: RawRelease[]): void {
  try {
    if (typeof window === "undefined" || !window.sessionStorage || releases.length === 0) return;
    window.sessionStorage.setItem(
      SESSION_CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), releases }),
    );
  } catch {
    /* Storage may be disabled in private browsing. */
  }
}

export async function fetchLiveReleases(
  apiUrl: string,
  signal?: AbortSignal,
): Promise<RawRelease[] | null> {
  // 1. Prefer the backend cached endpoint (no GitHub rate limits, ETag revalidation).
  if (apiUrl) {
    try {
      const res = await fetch(`${apiUrl.replace(/\/+$/, "")}/changelog/`, {
        signal,
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const data = (await res.json()) as { releases?: unknown };
        const releases = normalizeRawReleases(data?.releases);
        if (releases.length > 0) return releases;
      }
    } catch (err) {
      if (signal?.aborted) return null;
      void err;
    }
  }

  // 2. Fallback directly to GitHub Releases API (e.g. static preview or older self-hosted backend).
  try {
    const res = await fetch(
      `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=50`,
      { signal, headers: { Accept: "application/vnd.github+json" } },
    );
    if (!res.ok) return null;
    const raw = await res.json();
    const releases = normalizeRawReleases(raw);
    return releases.length > 0 ? releases : null;
  } catch {
    return null;
  }
}
