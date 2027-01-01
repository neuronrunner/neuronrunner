import type { PullRequestComment, PullRequestFile } from "@/lib/repository-api";

export interface InlineDiffSegment {
  text: string;
  changed: boolean;
}

export interface PrDiffLine {
  type: "hunk" | "add" | "del" | "context" | "meta";
  raw: string;
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface PrDiffHunk {
  header: string;
  lines: PrDiffLine[];
}

export interface PrUnifiedRow {
  line: PrDiffLine;
  inlineSegments?: InlineDiffSegment[];
}

export interface PrSplitRow {
  kind: "hunk" | "meta" | "pair";
  header?: string;
  meta?: string;
  left: PrDiffLine | null;
  right: PrDiffLine | null;
  leftInline?: InlineDiffSegment[];
  rightInline?: InlineDiffSegment[];
}

export interface PrFileTreeNode {
  id: string;
  name: string;
  path: string;
  type: "folder" | "file";
  file?: PullRequestFile;
  children: PrFileTreeNode[];
  additions: number;
  deletions: number;
  fileCount: number;
  viewedCount: number;
  commentCount: number;
}

export interface PrReviewThread {
  key: string;
  root: PullRequestComment;
  replies: PullRequestComment[];
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  diffHunk?: string;
  latestAt: string;
}

export type AiFindingSeverity = "critical" | "warning" | "suggestion";

export interface PrAiFinding {
  id: string;
  path: string;
  line: number;
  severity: AiFindingSeverity;
  title: string;
  body: string;
  suggestionCode?: string;
}

export type BugbotVerdict = "approve" | "request_changes" | "comment";
export type BugbotRiskLevel = "low" | "medium" | "high";

export interface PrBugbotReport {
  verdict: BugbotVerdict;
  riskLevel: BugbotRiskLevel;
  summary: string;
  findings: PrAiFinding[];
  remainingMarkdown: string;
}

export type SuggestionPart =
  | { kind: "markdown"; content: string }
  | { kind: "suggestion"; code: string; index: number };

export type PrFileRiskGroup = "high" | "core" | "ui" | "tests" | "config";

const TOKEN_RE = /[A-Za-z0-9_]+|\s+|[^\sA-Za-z0-9_]/g;
const MAX_INLINE_TOKENS = 220;

function mergeSegments(segments: InlineDiffSegment[]): InlineDiffSegment[] {
  const merged: InlineDiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

/**
 * Computes crisp word/token-level inline diff segments between two modified lines.
 * Falls back cleanly on extremely long minified lines so rendering stays instant.
 */
export function computeInlineWordDiff(
  oldText: string,
  newText: string,
): { oldSegments: InlineDiffSegment[]; newSegments: InlineDiffSegment[] } {
  if (oldText === newText) {
    return {
      oldSegments: oldText ? [{ text: oldText, changed: false }] : [],
      newSegments: newText ? [{ text: newText, changed: false }] : [],
    };
  }

  const a = oldText.match(TOKEN_RE) || [];
  const b = newText.match(TOKEN_RE) || [];

  if (a.length === 0 || b.length === 0 || a.length > MAX_INLINE_TOKENS || b.length > MAX_INLINE_TOKENS) {
    return {
      oldSegments: oldText ? [{ text: oldText, changed: true }] : [],
      newSegments: newText ? [{ text: newText, changed: true }] : [],
    };
  }

  // Trim shared prefix and suffix first to shrink the DP table.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA -= 1;
    endB -= 1;
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const n = midA.length;
  const m = midB.length;

  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (midA[i] === midB[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const oldSegs: InlineDiffSegment[] = [];
  const newSegs: InlineDiffSegment[] = [];

  if (start > 0) {
    const prefix = a.slice(0, start).join("");
    oldSegs.push({ text: prefix, changed: false });
    newSegs.push({ text: prefix, changed: false });
  }

  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      oldSegs.push({ text: midA[i], changed: false });
      newSegs.push({ text: midB[j], changed: false });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      oldSegs.push({ text: midA[i], changed: true });
      i += 1;
    } else {
      newSegs.push({ text: midB[j], changed: true });
      j += 1;
    }
  }
  while (i < n) {
    oldSegs.push({ text: midA[i], changed: true });
    i += 1;
  }
  while (j < m) {
    newSegs.push({ text: midB[j], changed: true });
    j += 1;
  }

  if (endA + 1 < a.length) {
    const suffix = a.slice(endA + 1).join("");
    oldSegs.push({ text: suffix, changed: false });
    newSegs.push({ text: suffix, changed: false });
  }

  return {
    oldSegments: mergeSegments(oldSegs),
    newSegments: mergeSegments(newSegs),
  };
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parsePrPatchToHunks(patch: string): PrDiffHunk[] {
  if (!patch) return [];
  const lines = patch.replace(/\r?\n$/, "").split(/\r?\n/);
  const hunks: PrDiffHunk[] = [];
  let current: PrDiffHunk | null = null;
  let oldNum = 0;
  let newNum = 0;

  const ensureHunk = (header = "") => {
    if (!current) {
      current = { header, lines: [] };
      hunks.push(current);
    }
    return current;
  };

  for (const raw of lines) {
    const match = HUNK_RE.exec(raw);
    if (match) {
      oldNum = Number.parseInt(match[1], 10);
      newNum = Number.parseInt(match[2], 10);
      current = { header: raw, lines: [] };
      hunks.push(current);
      continue;
    }
    if (raw.startsWith("\\ No newline")) {
      ensureHunk().lines.push({
        type: "meta",
        raw,
        content: raw,
        oldLine: null,
        newLine: null,
      });
      continue;
    }
    // Only treat file headers as metadata BEFORE the first @@ hunk so deleted `--`
    // lines (e.g. SQL `--`, YAML `---`, `--flag`) or added `++` lines never corrupt line numbers!
    if (
      current === null &&
      (raw.startsWith("diff ") ||
        raw.startsWith("index ") ||
        raw.startsWith("--- ") ||
        raw.startsWith("+++ "))
    ) {
      continue;
    }
    if (raw.startsWith("+")) {
      ensureHunk().lines.push({
        type: "add",
        raw,
        content: raw.slice(1),
        oldLine: null,
        newLine: newNum,
      });
      newNum += 1;
    } else if (raw.startsWith("-")) {
      ensureHunk().lines.push({
        type: "del",
        raw,
        content: raw.slice(1),
        oldLine: oldNum,
        newLine: null,
      });
      oldNum += 1;
    } else {
      ensureHunk().lines.push({
        type: "context",
        raw,
        content: raw.startsWith(" ") ? raw.slice(1) : raw,
        oldLine: oldNum || null,
        newLine: newNum || null,
      });
      if (oldNum) oldNum += 1;
      if (newNum) newNum += 1;
    }
  }

  return hunks;
}

/**
 * Builds a map of filename -> valid RIGHT-side (new file) line numbers present in PR diff hunks.
 * Used to guarantee inline GitHub comments never trigger HTTP 422 "Line could not be resolved".
 */
export function buildValidDiffRightLines(files: PullRequestFile[]): Map<string, Set<number>> {
  const map = new Map<string, Set<number>>();
  for (const file of files) {
    if (!file.filename || !file.patch || file.status === "removed") continue;
    const hunks = parsePrPatchToHunks(file.patch);
    const set = new Set<number>();
    for (const hunk of hunks) {
      for (const line of hunk.lines) {
        if ((line.type === "add" || line.type === "context") && line.newLine && line.newLine > 0) {
          set.add(line.newLine);
        }
      }
    }
    if (set.size > 0) {
      map.set(file.filename, set);
    }
  }
  return map;
}

/**
 * Builds unified rows with word-level inline diff annotations for paired del/add blocks.
 */
export function buildPrUnifiedRows(hunk: PrDiffHunk): PrUnifiedRow[] {
  const rows: PrUnifiedRow[] = [];
  if (hunk.header) {
    rows.push({
      line: {
        type: "hunk",
        raw: hunk.header,
        content: hunk.header,
        oldLine: null,
        newLine: null,
      },
    });
  }

  let idx = 0;
  const lines = hunk.lines;
  while (idx < lines.length) {
    if (lines[idx].type === "del") {
      const dels: PrDiffLine[] = [];
      const adds: PrDiffLine[] = [];
      while (idx < lines.length && lines[idx].type === "del") {
        dels.push(lines[idx]);
        idx += 1;
      }
      while (idx < lines.length && lines[idx].type === "add") {
        adds.push(lines[idx]);
        idx += 1;
      }
      const pairCount = Math.min(dels.length, adds.length);
      const delInline = new Map<number, InlineDiffSegment[]>();
      const addInline = new Map<number, InlineDiffSegment[]>();
      for (let k = 0; k < pairCount; k += 1) {
        const diff = computeInlineWordDiff(dels[k].content, adds[k].content);
        delInline.set(k, diff.oldSegments);
        addInline.set(k, diff.newSegments);
      }
      for (let k = 0; k < dels.length; k += 1) {
        rows.push({ line: dels[k], inlineSegments: delInline.get(k) });
      }
      for (let k = 0; k < adds.length; k += 1) {
        rows.push({ line: adds[k], inlineSegments: addInline.get(k) });
      }
      continue;
    }

    rows.push({ line: lines[idx] });
    idx += 1;
  }

  return rows;
}

/**
 * Builds side-by-side split rows pairing consecutive deletion and addition blocks
 * with word-level inline highlights.
 */
export function buildPrSplitRows(hunk: PrDiffHunk): PrSplitRow[] {
  const rows: PrSplitRow[] = [];
  if (hunk.header) {
    rows.push({ kind: "hunk", header: hunk.header, left: null, right: null });
  }

  let idx = 0;
  const lines = hunk.lines;
  while (idx < lines.length) {
    const line = lines[idx];
    if (line.type === "meta") {
      rows.push({ kind: "meta", meta: line.raw, left: null, right: null });
      idx += 1;
      continue;
    }
    if (line.type === "context") {
      rows.push({ kind: "pair", left: line, right: line });
      idx += 1;
      continue;
    }
    if (line.type === "del" || line.type === "add") {
      const dels: PrDiffLine[] = [];
      const adds: PrDiffLine[] = [];
      while (idx < lines.length && lines[idx].type === "del") {
        dels.push(lines[idx]);
        idx += 1;
      }
      while (idx < lines.length && lines[idx].type === "add") {
        adds.push(lines[idx]);
        idx += 1;
      }
      const maxLen = Math.max(dels.length, adds.length);
      for (let k = 0; k < maxLen; k += 1) {
        const left = dels[k] || null;
        const right = adds[k] || null;
        if (left && right) {
          const diff = computeInlineWordDiff(left.content, right.content);
          rows.push({
            kind: "pair",
            left,
            right,
            leftInline: diff.oldSegments,
            rightInline: diff.newSegments,
          });
        } else {
          rows.push({ kind: "pair", left, right });
        }
      }
      continue;
    }
    idx += 1;
  }

  return rows;
}

function compactSingleChildFolders(nodes: PrFileTreeNode[]): PrFileTreeNode[] {
  return nodes.map((node) => {
    if (node.type !== "folder") return node;
    const compactedChildren = compactSingleChildFolders(node.children);
    let current: PrFileTreeNode = { ...node, children: compactedChildren };
    while (current.children.length === 1 && current.children[0].type === "folder") {
      const child = current.children[0];
      current = {
        ...child,
        id: child.id,
        name: `${current.name}/${child.name}`,
        path: child.path,
      };
    }
    return current;
  });
}

function sortTreeNodes(nodes: PrFileTreeNode[]): PrFileTreeNode[] {
  return nodes
    .map((node) =>
      node.type === "folder" ? { ...node, children: sortTreeNodes(node.children) } : node,
    )
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

/**
 * Builds a VS Code / GitHub-style nested file tree with single-child folder compaction.
 */
export function buildPrFileTree(
  files: PullRequestFile[],
  options?: {
    viewedFiles?: Record<string, boolean>;
    commentCounts?: Record<string, number>;
  },
): PrFileTreeNode[] {
  const viewedFiles = options?.viewedFiles || {};
  const commentCounts = options?.commentCounts || {};

  const rootChildren: PrFileTreeNode[] = [];
  const folderMap = new Map<string, PrFileTreeNode>();

  const getOrCreateFolder = (folderPath: string, name: string, parentChildren: PrFileTreeNode[]): PrFileTreeNode => {
    const existing = folderMap.get(folderPath);
    if (existing) return existing;
    const node: PrFileTreeNode = {
      id: `folder:${folderPath}`,
      name,
      path: folderPath,
      type: "folder",
      children: [],
      additions: 0,
      deletions: 0,
      fileCount: 0,
      viewedCount: 0,
      commentCount: 0,
    };
    folderMap.set(folderPath, node);
    parentChildren.push(node);
    return node;
  };

  for (const file of files) {
    const parts = file.filename.split("/").filter(Boolean);
    const isViewed = Boolean(viewedFiles[file.filename]);
    const cCount = commentCounts[file.filename] || 0;
    let currentChildren = rootChildren;
    const ancestorFolders: PrFileTreeNode[] = [];

    for (let i = 0; i < parts.length - 1; i += 1) {
      const folderPath = parts.slice(0, i + 1).join("/");
      const folder = getOrCreateFolder(folderPath, parts[i], currentChildren);
      ancestorFolders.push(folder);
      currentChildren = folder.children;
    }

    const fileName = parts[parts.length - 1] || file.filename;
    currentChildren.push({
      id: `file:${file.filename}`,
      name: fileName,
      path: file.filename,
      type: "file",
      file,
      children: [],
      additions: file.additions,
      deletions: file.deletions,
      fileCount: 1,
      viewedCount: isViewed ? 1 : 0,
      commentCount: cCount,
    });

    for (const folder of ancestorFolders) {
      folder.additions += file.additions;
      folder.deletions += file.deletions;
      folder.fileCount += 1;
      folder.viewedCount += isViewed ? 1 : 0;
      folder.commentCount += cCount;
    }
  }

  return sortTreeNodes(compactSingleChildFolders(rootChildren));
}

/**
 * Groups GitHub inline review comments into threaded conversations.
 * Links replies via `in_reply_to_id` first, then falls back to `(path, side, line)`.
 */
export function groupReviewCommentThreads(comments: PullRequestComment[]): PrReviewThread[] {
  const reviewComments = comments
    .filter((c) => c.type === "review_comment" && c.path)
    .slice()
    .sort((a, b) => (a.created_at || "").localeCompare(b.created_at || ""));

  const byId = new Map<number, PullRequestComment>();
  for (const c of reviewComments) {
    byId.set(c.id, c);
  }

  const resolveRootId = (c: PullRequestComment): number => {
    const visited = new Set<number>([c.id]);
    let cur = c;
    while (cur.in_reply_to_id && byId.has(cur.in_reply_to_id) && !visited.has(cur.in_reply_to_id)) {
      visited.add(cur.in_reply_to_id);
      cur = byId.get(cur.in_reply_to_id)!;
    }
    return cur.id;
  };

  const threadsByRootId = new Map<number, PrReviewThread>();
  const ordered: PrReviewThread[] = [];

  for (const c of reviewComments) {
    const rootId = resolveRootId(c);
    const side: "LEFT" | "RIGHT" = c.side === "LEFT" ? "LEFT" : "RIGHT";
    const line = c.line || 0;
    const locKey = `${c.path}:${side}:${line}`;

    const existingByRoot = threadsByRootId.get(rootId);
    if (existingByRoot) {
      if (existingByRoot.root.id !== c.id) {
        existingByRoot.replies.push(c);
        if ((c.created_at || "") > existingByRoot.latestAt) {
          existingByRoot.latestAt = c.created_at || existingByRoot.latestAt;
        }
      }
      continue;
    }

    const thread: PrReviewThread = {
      key: line > 0 ? `${locKey}:${rootId}` : `${c.path}:${rootId}`,
      root: c,
      replies: [],
      path: c.path!,
      line,
      side,
      diffHunk: c.diff_hunk,
      latestAt: c.created_at || "",
    };
    threadsByRootId.set(rootId, thread);
    ordered.push(thread);
  }

  return ordered;
}

/**
 * Removes paired deletion/addition lines whose only difference is whitespace/indentation.
 */
export function filterWhitespaceOnlyHunks(hunks: PrDiffHunk[]): PrDiffHunk[] {
  return hunks.map((hunk) => {
    const out: PrDiffLine[] = [];
    const lines = hunk.lines;
    let idx = 0;
    while (idx < lines.length) {
      if (lines[idx].type === "del") {
        const dels: PrDiffLine[] = [];
        const adds: PrDiffLine[] = [];
        while (idx < lines.length && lines[idx].type === "del") {
          dels.push(lines[idx]);
          idx += 1;
        }
        while (idx < lines.length && lines[idx].type === "add") {
          adds.push(lines[idx]);
          idx += 1;
        }
        const pairCount = Math.min(dels.length, adds.length);
        const keptDels: PrDiffLine[] = [];
        const keptAdds: PrDiffLine[] = [];
        for (let k = 0; k < pairCount; k += 1) {
          const normOld = dels[k].content.replace(/\s+/g, " ").trim();
          const normNew = adds[k].content.replace(/\s+/g, " ").trim();
          if (normOld === normNew) {
            out.push({
              type: "context",
              raw: ` ${adds[k].content}`,
              content: adds[k].content,
              oldLine: dels[k].oldLine,
              newLine: adds[k].newLine,
            });
          } else {
            keptDels.push(dels[k]);
            keptAdds.push(adds[k]);
          }
        }
        for (let k = pairCount; k < dels.length; k += 1) keptDels.push(dels[k]);
        for (let k = pairCount; k < adds.length; k += 1) keptAdds.push(adds[k]);
        out.push(...keptDels, ...keptAdds);
        continue;
      }
      out.push(lines[idx]);
      idx += 1;
    }
    return { ...hunk, lines: out };
  });
}

/**
 * Splits a review comment body into prose Markdown segments and GitHub ```suggestion code blocks.
 */
export function parseSuggestionBlocks(body: string): SuggestionPart[] {
  if (!body || !body.includes("```suggestion")) {
    return body ? [{ kind: "markdown", content: body }] : [];
  }
  const parts: SuggestionPart[] = [];
  const re = /```suggestion[^\n]*\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let sugIndex = 0;
  while ((match = re.exec(body)) !== null) {
    const before = body.slice(lastIndex, match.index).trim();
    if (before) parts.push({ kind: "markdown", content: before });
    const rawCode = match[1].replace(/\r?\n$/, "");
    parts.push({ kind: "suggestion", code: rawCode, index: sugIndex });
    sugIndex += 1;
    lastIndex = re.lastIndex;
  }
  const after = body.slice(lastIndex).trim();
  if (after) parts.push({ kind: "markdown", content: after });
  return parts;
}

/**
 * Extracts GitHub/workspace linked issue numbers (e.g. "Closes #12", "Fixes #45", "issue/18-foo").
 */
export function extractLinkedIssueNumbers(
  body: string,
  headBranch?: string,
  title?: string,
): number[] {
  const found = new Set<number>();
  const combined = `${title || ""}\n${body || ""}`;
  const keywordRe = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|ref(?:s)?|issue)\s+#(\d+)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = keywordRe.exec(combined)) !== null) {
    const num = Number.parseInt(m[1], 10);
    if (Number.isFinite(num) && num > 0) found.add(num);
  }
  if (headBranch) {
    const branchRe = /(?:^|[/-])(?:issue|fix|bug|feat|gh)[/-]?#?(\d+)(?:[/-]|$)/gi;
    while ((m = branchRe.exec(headBranch)) !== null) {
      const num = Number.parseInt(m[1], 10);
      if (Number.isFinite(num) && num > 0) found.add(num);
    }
  }
  return Array.from(found).sort((a, b) => a - b);
}

/**
 * Categorizes changed PR files into intuitive review priority/risk groups.
 */
export function categorizePrFileRisk(
  file: PullRequestFile,
  aiFindingsCount = 0,
): PrFileRiskGroup {
  const lower = file.filename.toLowerCase();
  const churn = (file.additions || 0) + (file.deletions || 0);

  if (
    /(?:^|\/)(?:tests?|__tests__|spec)\//i.test(lower) ||
    /\.(?:test|spec)\.[a-z0-9]+$/i.test(lower)
  ) {
    return "tests";
  }

  if (
    /\.(?:json|ya?ml|toml|lock|md|txt|env|ini|gitignore)$/i.test(lower) ||
    /(?:dockerfile|makefile|package\.json|tsconfig|eslint|prettier)/i.test(lower)
  ) {
    return aiFindingsCount > 0 ? "high" : "config";
  }

  if (
    aiFindingsCount > 0 ||
    churn >= 120 ||
    /(?:auth|security|permission|payment|billing|migration|crypto|token|sandbox|ipc|handler|views\.py|middleware)/i.test(
      lower,
    )
  ) {
    return "high";
  }

  if (/\.(?:tsx|jsx|css|scss|vue|svelte|html)$/i.test(lower) || /\/components?\//i.test(lower)) {
    return "ui";
  }

  return "core";
}

function resolvePrFilePath(candidate: string, prFiles: PullRequestFile[]): string | null {
  const cleaned = candidate.trim().replace(/^['"`]+|['"`]+$/g, "").replace(/^\.\//, "");
  if (!cleaned) return null;
  const exact = prFiles.find((f) => f.filename === cleaned);
  if (exact) return exact.filename;
  const suffixMatches = prFiles.filter((f) => f.filename.endsWith(`/${cleaned}`));
  if (suffixMatches.length === 1) return suffixMatches[0].filename;
  const baseMatches = prFiles.filter((f) => f.filename.split("/").pop() === cleaned);
  if (baseMatches.length === 1) return baseMatches[0].filename;
  return null;
}

function inferSeverity(text: string): AiFindingSeverity {
  const lower = text.toLowerCase();
  if (/\b(critical|high|security|vulnerability|injection|xss|ssrf|crash|race condition|data loss|bug|broken)\b/.test(lower)) {
    return "critical";
  }
  if (/\b(warning|medium|edge case|stale|leak|null|undefined|missing|error handling|risk)\b/.test(lower)) {
    return "warning";
  }
  return "suggestion";
}

/**
 * Extracts inline line-by-line AI code review findings from PR AI Thread assistant messages.
 * Supports both structured ```pr-findings JSON blocks and Markdown file:line citations.
 */
export function extractAiReviewFindings(
  messages: Array<{ role: string; content: string; streaming?: boolean }>,
  files: PullRequestFile[],
): PrAiFinding[] {
  if (!files.length || !messages.length) return [];

  const findings: PrAiFinding[] = [];
  const seenKeys = new Set<string>();

  const addFinding = (item: Omit<PrAiFinding, "id">) => {
    const dedupeKey = `${item.path}:${item.line}:${item.title.slice(0, 40).toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    findings.push({
      id: `ai-finding-${findings.length + 1}-${item.path}:${item.line}`,
      ...item,
    });
  };

  for (const msg of messages) {
    if (msg.role !== "assistant" || msg.streaming || !msg.content?.trim()) continue;
    const text = msg.content;

    // 1. Parse explicit ```pr-review or ```pr-findings JSON blocks (closing fence on its own line)
    const jsonBlockRe = /```(?:pr-review|pr-findings|json)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?=\r?\n|$)/gi;
    let jm: RegExpExecArray | null;
    let remainingText = text;
    while ((jm = jsonBlockRe.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(jm[1]);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.findings)
            ? parsed.findings
            : [];
        if (list.length > 0 || (parsed && typeof parsed === "object" && "findings" in parsed)) {
          remainingText = remainingText.replace(jm[0], "");
        }
        for (const raw of list) {
          if (!raw || typeof raw !== "object") continue;
          const resolved = resolvePrFilePath(String(raw.path || raw.file || ""), files);
          const lineNum = Number.parseInt(String(raw.line || 0), 10);
          if (!resolved || !Number.isFinite(lineNum) || lineNum <= 0) continue;
          const sevRaw = String(raw.severity || "").toLowerCase();
          const severity: AiFindingSeverity =
            sevRaw === "critical" || sevRaw === "high"
              ? "critical"
              : sevRaw === "warning" || sevRaw === "medium"
                ? "warning"
                : "suggestion";
          addFinding({
            path: resolved,
            line: lineNum,
            severity,
            title: String(raw.title || `AI finding on line ${lineNum}`).slice(0, 140),
            body: String(raw.body || raw.description || raw.message || "").trim(),
            suggestionCode: typeof raw.suggestion === "string" ? raw.suggestion : undefined,
          });
        }
      } catch {
        // Ignore non-findings JSON snippets
      }
    }

    // 2. Fallback/supplement: scan Markdown bullets/headings outside parsed JSON blocks
    const paragraphs = remainingText.split(/\n(?=(?:#{1,4}\s|[-*]\s|\d+\.\s))/);
    const citationRe = /`([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)(?::L?(\d+)(?:-\d+)?)`|\b([A-Za-z0-9_./-]+\.[A-Za-z0-9]+):L?(\d+)\b|`([A-Za-z0-9_./-]+\.[A-Za-z0-9]+)`\s*\(L(\d+)(?:-L?\d+)?\)/;
    for (const para of paragraphs) {
      const m = citationRe.exec(para);
      if (!m) continue;
      const rawPath = m[1] || m[3] || m[5] || "";
      const rawLine = m[2] || m[4] || m[6] || "";
      const resolved = resolvePrFilePath(rawPath, files);
      const lineNum = Number.parseInt(rawLine, 10);
      if (!resolved || !Number.isFinite(lineNum) || lineNum <= 0) continue;

      const sugMatch = /```suggestion[^\n]*\r?\n([\s\S]*?)```/.exec(para);
      const cleanedBody = para
        .replace(/```suggestion[^\n]*\r?\n[\s\S]*?```/g, "")
        .replace(/^(?:#{1,4}\s+|[-*]\s+|\d+\.\s+)/, "")
        .trim();
      if (!cleanedBody) continue;

      const firstLine = cleanedBody.split("\n")[0].replace(/\*\*/g, "").trim();
      addFinding({
        path: resolved,
        line: lineNum,
        severity: inferSeverity(cleanedBody),
        title: firstLine.slice(0, 120),
        body: cleanedBody,
        suggestionCode: sugMatch ? sugMatch[1].replace(/\r?\n$/, "") : undefined,
      });
    }
  }

  return findings;
}

/**
 * Parses a structured ```pr-review JSON report (or falls back to Markdown citation findings)
 * so the AI Thread can render an interactive Bugbot/CodeRabbit bullet-point findings card
 * instead of a wall of raw text.
 */
export function parseBugbotReport(
  content: string,
  files: PullRequestFile[],
): PrBugbotReport | null {
  if (!content?.trim()) return null;

  const reviewBlockRe = /```(?:pr-review|pr-findings)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?=\r?\n|$)/i;
  const match = reviewBlockRe.exec(content);

  if (match) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === "object") {
        const rawVerdict = String(parsed.verdict || "comment").toLowerCase();
        const verdict: BugbotVerdict =
          rawVerdict === "approve" || rawVerdict === "approved"
            ? "approve"
            : rawVerdict === "request_changes" || rawVerdict === "changes_requested"
              ? "request_changes"
              : "comment";
        const rawRisk = String(parsed.risk || parsed.riskLevel || "medium").toLowerCase();
        const riskLevel: BugbotRiskLevel =
          rawRisk === "high" ? "high" : rawRisk === "low" ? "low" : "medium";
        const summary = String(parsed.summary || "").trim();

        const rawFindings = Array.isArray(parsed.findings) ? parsed.findings : [];
        const findings: PrAiFinding[] = [];
        const seen = new Set<string>();
        for (const item of rawFindings) {
          if (!item || typeof item !== "object") continue;
          const rawPath = String(item.path || item.file || "").trim();
          const resolved = (files.length > 0 ? resolvePrFilePath(rawPath, files) : null) || rawPath;
          const lineNum = Number.parseInt(String(item.line || 0), 10);
          if (!resolved) continue;
          const sevRaw = String(item.severity || "").toLowerCase();
          const severity: AiFindingSeverity =
            sevRaw === "critical" || sevRaw === "high" || sevRaw === "bug"
              ? "critical"
              : sevRaw === "warning" || sevRaw === "medium"
                ? "warning"
                : "suggestion";
          const title = String(item.title || `Finding in ${resolved}`).trim().slice(0, 160);
          const body = String(item.body || item.description || item.message || title).trim();
          const safeLine = Number.isFinite(lineNum) && lineNum > 0 ? lineNum : 0;
          const dedupeKey = `${resolved}:${safeLine}:${title.toLowerCase()}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          findings.push({
            id: `bugbot-${findings.length + 1}-${resolved}:${safeLine}`,
            path: resolved,
            line: safeLine,
            severity,
            title,
            body,
            suggestionCode:
              typeof item.suggestion === "string" && item.suggestion.trim()
                ? item.suggestion.replace(/\r?\n$/, "")
                : undefined,
          });
        }

        const remainingMarkdown = content.replace(match[0], "").trim();
        return {
          verdict,
          riskLevel,
          summary,
          findings,
          remainingMarkdown,
        };
      }
    } catch {
      // Fall through to markdown extraction
    }
  }

  // Fallback: if the assistant message cited >= 1 changed file:line in Markdown, synthesize a report
  if (files.length > 0) {
    const extracted = extractAiReviewFindings([{ role: "assistant", content }], files);
    if (extracted.length > 0) {
      const hasCritical = extracted.some((f) => f.severity === "critical");
      const hasWarning = extracted.some((f) => f.severity === "warning");
      return {
        verdict: hasCritical ? "request_changes" : "comment",
        riskLevel: hasCritical ? "high" : hasWarning ? "medium" : "low",
        summary: "",
        findings: extracted,
        remainingMarkdown: content,
      };
    }
  }

  return null;
}

/**
 * Formats a Bugbot review report and selected findings into clean GitHub Markdown
 * suitable for submitting as a PR Review summary body.
 */
export function formatBugbotReportForGithub(
  report: PrBugbotReport,
  selectedFindings: PrAiFinding[],
): string {
  const verdictText =
    report.verdict === "approve"
      ? "Looks good to merge"
      : report.verdict === "request_changes"
        ? "Changes recommended before merge"
        : "Review notes";

  const lines: string[] = [
    `### AI Code Review — ${verdictText}`,
  ];
  if (report.summary) {
    lines.push("", report.summary);
  }
  if (selectedFindings.length > 0) {
    const crit = selectedFindings.filter((f) => f.severity === "critical").length;
    const warn = selectedFindings.filter((f) => f.severity === "warning").length;
    const sug = selectedFindings.filter((f) => f.severity === "suggestion").length;
    const counts = [
      crit > 0 ? `🔴 ${crit} critical` : null,
      warn > 0 ? `🟡 ${warn} warning${warn === 1 ? "" : "s"}` : null,
      sug > 0 ? `🔵 ${sug} suggestion${sug === 1 ? "" : "s"}` : null,
    ].filter(Boolean);
    lines.push("", `**Findings (${counts.join(" · ")}):**`);
    for (const f of selectedFindings) {
      const icon = f.severity === "critical" ? "🔴" : f.severity === "warning" ? "🟡" : "🔵";
      const loc = f.line > 0 ? `\`${f.path}:${f.line}\`` : `\`${f.path}\``;
      lines.push(`- ${icon} **${f.title}** (${loc}) — ${f.body.split("\n")[0]}`);
    }
  } else {
    lines.push("", "No blocking bugs or regressions found.");
  }
  return lines.join("\n");
}

