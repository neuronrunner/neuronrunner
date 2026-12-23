/** Pure helpers for mapping GitHub PR URLs to NeuronRunner's in-app Pull Requests page. */

export interface ParsedPullRequestLink {
  internalPath: string;
  prNumber: number;
  repo?: string;
  isGitHubUrl: boolean;
}

const SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_PR_PATH_RE =
  /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:\/(?:files|commits|checks))?\/?$/;

export function extractGitHubRepoSlug(input?: string | null): string | null {
  const raw = (input || "").trim();
  if (!raw) return null;

  const sshMatch = /^git@github\.com:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(raw);
  if (sshMatch) {
    return sshMatch[1];
  }

  if (SLUG_RE.test(raw)) {
    return raw.replace(/\.git$/i, "");
  }

  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (host === "github.com" || host === "www.github.com") {
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length >= 2) {
        const owner = parts[0];
        const repo = parts[1].replace(/\.git$/i, "");
        const slug = `${owner}/${repo}`;
        return SLUG_RE.test(slug) ? slug : null;
      }
    }
  } catch {
    // Not a URL
  }

  return null;
}

export function buildPullRequestPath(
  prNumber: number,
  repo?: string | null,
  state?: "open" | "closed",
): string {
  const params = new URLSearchParams();
  const slug = extractGitHubRepoSlug(repo);
  if (slug) params.set("repo", slug);
  if (state) params.set("state", state);
  params.set("pr", String(prNumber));
  return `/pull-requests?${params.toString()}`;
}

export function parsePullRequestUrl(href: string): ParsedPullRequestLink | null {
  const raw = (href || "").trim();
  if (!raw) return null;

  // Relative or same-origin /pull-requests?... link
  if (raw.startsWith("/pull-requests?") || raw.startsWith("/pull-requests/")) {
    try {
      const parsed = new URL(raw, "https://neuronrunner.local");
      const prParam = parsed.searchParams.get("pr");
      const prNumber = prParam && /^\d+$/.test(prParam) ? Number.parseInt(prParam, 10) : NaN;
      if (!Number.isFinite(prNumber) || prNumber <= 0) return null;
      const repo = extractGitHubRepoSlug(parsed.searchParams.get("repo")) || undefined;
      const rawState = parsed.searchParams.get("state");
      const state = rawState === "open" || rawState === "closed" ? rawState : undefined;
      return {
        internalPath: buildPullRequestPath(prNumber, repo, state),
        prNumber,
        repo,
        isGitHubUrl: false,
      };
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();

    // Same-origin absolute URL pointing to /pull-requests?pr=...
    if (
      typeof window !== "undefined" &&
      parsed.origin === window.location.origin &&
      (parsed.pathname === "/pull-requests" || parsed.pathname === "/pull-requests/")
    ) {
      const prParam = parsed.searchParams.get("pr");
      const prNumber = prParam && /^\d+$/.test(prParam) ? Number.parseInt(prParam, 10) : NaN;
      if (!Number.isFinite(prNumber) || prNumber <= 0) return null;
      const repo = extractGitHubRepoSlug(parsed.searchParams.get("repo")) || undefined;
      const rawState = parsed.searchParams.get("state");
      const state = rawState === "open" || rawState === "closed" ? rawState : undefined;
      return {
        internalPath: buildPullRequestPath(prNumber, repo, state),
        prNumber,
        repo,
        isGitHubUrl: false,
      };
    }

    if (host !== "github.com" && host !== "www.github.com") {
      return null;
    }

    const match = GITHUB_PR_PATH_RE.exec(parsed.pathname);
    if (!match) return null;
    const owner = match[1];
    const repoName = match[2].replace(/\.git$/i, "");
    const prNumber = Number.parseInt(match[3], 10);
    if (!Number.isFinite(prNumber) || prNumber <= 0) return null;
    const repo = `${owner}/${repoName}`;
    return {
      internalPath: buildPullRequestPath(prNumber, repo),
      prNumber,
      repo,
      isGitHubUrl: true,
    };
  } catch {
    return null;
  }
}

export function shouldRewriteGitHubPrLink(repoSlug: string, workspaceRepoSlugs: string[]): boolean {
  const normalizedTarget = extractGitHubRepoSlug(repoSlug)?.toLowerCase();
  if (!normalizedTarget) return false;
  const targetOwner = normalizedTarget.split("/")[0];

  for (const candidate of workspaceRepoSlugs) {
    const normalizedCandidate = extractGitHubRepoSlug(candidate)?.toLowerCase();
    if (!normalizedCandidate) continue;
    if (normalizedCandidate === normalizedTarget) return true;
    // Match submodules / sibling repos under the same owner (e.g. org/core inside org/cloud)
    if (normalizedCandidate.split("/")[0] === targetOwner) return true;
  }
  return false;
}

export function repoMatchesSlug(
  repo: { github_repository?: string | null; remote_url?: string | null },
  slug: string,
): boolean {
  const target = extractGitHubRepoSlug(slug)?.toLowerCase();
  if (!target) return false;
  const ghSlug = extractGitHubRepoSlug(repo.github_repository)?.toLowerCase();
  if (ghSlug && ghSlug === target) return true;
  const remoteSlug = extractGitHubRepoSlug(repo.remote_url)?.toLowerCase();
  return Boolean(remoteSlug && remoteSlug === target);
}

export interface PullRequestChecksSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  neutral: number;
  overall: "none" | "success" | "failure" | "pending" | "neutral";
}

const FAILED_CHECK_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "startup_failure",
  "stale",
]);

export function summarizePullRequestChecks(
  checks: Array<{ status?: string; conclusion?: string | null }>,
): PullRequestChecksSummary {
  let passed = 0;
  let failed = 0;
  let pending = 0;
  let neutral = 0;

  for (const check of checks || []) {
    const status = String(check.status || "").toLowerCase();
    const conclusion = String(check.conclusion || "").toLowerCase();
    if (status && status !== "completed") {
      pending += 1;
    } else if (conclusion === "success") {
      passed += 1;
    } else if (FAILED_CHECK_CONCLUSIONS.has(conclusion)) {
      failed += 1;
    } else {
      neutral += 1;
    }
  }

  const total = passed + failed + pending + neutral;
  let overall: PullRequestChecksSummary["overall"] = "none";
  if (total === 0) overall = "none";
  else if (failed > 0) overall = "failure";
  else if (pending > 0) overall = "pending";
  else if (passed > 0) overall = "success";
  else overall = "neutral";

  return { total, passed, failed, pending, neutral, overall };
}

export function extractPrSummarySnippet(body?: string | null, maxChars = 180): string {
  if (!body) return "";
  let text = String(body);
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, " ");
  text = text.replace(/^\s{0,3}#{1,6}\s+.*$/gm, " ");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/[*_`~>]+/g, " ");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > maxChars ? `${text.slice(0, maxChars).trimEnd()}…` : text;
}

export function extractPullRequestLinksFromMarkdown(
  markdown: string,
  workspaceRepoSlugs: string[],
  limit = 5,
): ParsedPullRequestLink[] {
  if (!markdown || limit <= 0) return [];
  // Ignore code blocks and inline code so examples never render summary cards
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ");

  const candidates: string[] = [];
  const mdLinkRe = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let match: RegExpExecArray | null;
  while ((match = mdLinkRe.exec(stripped)) !== null) {
    candidates.push(match[1]);
  }
  const bareUrlRe = /(?:https?:\/\/(?:www\.)?github\.com\/[^\s)>\]]+|\/pull-requests\?[^\s)>\]]+)/gi;
  while ((match = bareUrlRe.exec(stripped)) !== null) {
    candidates.push(match[0]);
  }

  const seen = new Set<string>();
  const results: ParsedPullRequestLink[] = [];
  for (const raw of candidates) {
    const cleaned = raw.replace(/[.,;:!?]+$/, "");
    const parsed = parsePullRequestUrl(cleaned);
    if (!parsed) continue;
    const allowed =
      !parsed.isGitHubUrl ||
      Boolean(parsed.repo && shouldRewriteGitHubPrLink(parsed.repo, workspaceRepoSlugs));
    if (!allowed) continue;
    const key = `${(parsed.repo || "").toLowerCase()}#${parsed.prNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(parsed);
    if (results.length >= limit) break;
  }
  return results;
}
