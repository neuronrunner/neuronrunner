import type { StreamToolCall } from "@/components/chat/stream-types";
import type { FileDiffData } from "@/stores/chat";

export interface ToolDiffInfo {
  rawDiff: string;
  additions: number;
  deletions: number;
}

const EDIT_PAIRS: ReadonlyArray<[string, string]> = [
  ["find", "replace"],
  ["old_string", "new_string"],
  ["oldString", "newString"],
  ["oldText", "newText"],
  ["old_text", "new_text"],
  ["before", "after"],
  ["target", "replacement"],
  ["old_str", "new_str"],
  ["Target", "Replacement"],
  ["TargetContent", "ReplacementContent"],
  ["old", "new"],
  ["search", "replace"],
];

const MAX_WRITE_PREVIEW_LINES = 200;
const MAX_LCS_CELLS = 250_000;

function parseArgs(raw: StreamToolCall["arguments"] | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function getFilePath(args: Record<string, unknown> | null): string {
  if (!args) return "file";
  const candidate =
    args.path ??
    args.file_path ??
    args.filePath ??
    args.file ??
    args.filepath ??
    args.Path ??
    args.TargetFile ??
    args.target_file;
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : "file";
}

function getCandidateFilePaths(args: Record<string, unknown> | null): string[] {
  if (!args) return [];
  const paths: string[] = [];
  const primary = getFilePath(args);
  if (primary !== "file") paths.push(primary);
  for (const key of ["old_path", "new_path", "source_path", "destination_path"]) {
    const path = args[key];
    if (typeof path === "string" && path.trim()) paths.push(path.trim());
  }
  if (Array.isArray(args.changes)) {
    for (const entry of args.changes) {
      if (entry && typeof entry === "object") {
        const p = (entry as Record<string, unknown>).path;
        if (typeof p === "string" && p.trim()) paths.push(p.trim());
      }
    }
  }
  return paths;
}

function countDiffStats(rawDiff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of rawDiff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { additions, deletions };
}

function looksLikeUnifiedDiff(text: string): boolean {
  if (!text) return false;
  const lines = text.split("\n");
  const hasHunk = lines.some(
    (line) =>
      line.startsWith("@@ ") ||
      line.startsWith("*** Update File:") ||
      line.startsWith("*** Add File:") ||
      line.startsWith("*** Delete File:"),
  );
  const hasFileHeaders =
    lines.some((line) => line.startsWith("--- ")) &&
    lines.some((line) => line.startsWith("+++ "));
  const hasChange = lines.some(
    (line) =>
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---")),
  );
  return (hasHunk || hasFileHeaders) && hasChange;
}

function collectStringCandidates(value: unknown, out: string[], depth = 0): void {
  if (depth > 4) return;
  if (Array.isArray(value)) {
    for (const item of value) collectStringCandidates(item, out, depth + 1);
    return;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return;
    if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          collectStringCandidates(parsed, out, depth + 1);
          return;
        }
      } catch {
        // Not JSON; fall through to raw string candidate.
      }
    }
    out.push(value);
    return;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["diff", "patch", "unified_diff", "metadata", "output", "result", "content", "text"]) {
      if (record[key] != null) collectStringCandidates(record[key], out, depth + 1);
    }
    if (Array.isArray(record.changes)) {
      const patches = record.changes.flatMap(change => {
        const patch = change?.diff ?? change?.patch;
        return typeof patch === "string" && looksLikeUnifiedDiff(patch) ? [patch.trimEnd()] : [];
      });
      if (patches.length) out.push(patches.join("\n"));
    }
  }
}

function extractDiffFromOutput(tool: StreamToolCall): string | null {
  const candidates: string[] = [];
  collectStringCandidates(tool.output, candidates);
  collectStringCandidates(tool.result, candidates);

  for (const candidate of candidates) {
    if (looksLikeUnifiedDiff(candidate)) {
      return candidate.trimEnd();
    }
  }
  return null;
}

function matchFileDiffFallback(
  tool: StreamToolCall,
  args: Record<string, unknown> | null,
  fileDiff?: FileDiffData | null,
): ToolDiffInfo | null {
  if (tool.status === "error" || !fileDiff?.files?.length) return null;
  const result = parseArgs(tool.result);
  const paths = [...getCandidateFilePaths(args), ...getCandidateFilePaths(result)];
  if (typeof tool.arguments === "string" && !args && !/[\n\r{}]/.test(tool.arguments)) {
    paths.push(tool.arguments.trim());
  }
  const normalize = (path: string) => path.replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
  const files = fileDiff.files.filter(file => file?.path).map(file => ({ file, path: normalize(file.path) }));
  const matched = new Set<(typeof files)[number]["file"]>();
  for (const path of new Set(paths.map(normalize).filter(Boolean))) {
    const exact = files.find(file => file.path === path);
    if (exact) {
      matched.add(exact.file);
      continue;
    }
    const candidates = files.filter(file => path.endsWith(`/${file.path}`) || file.path.endsWith(`/${path}`));
    // A full tool path can match both src/app.ts and core/src/app.ts by
    // suffix. Prefer the more specific one, but don't guess on a tie.
    const matchLength = (file: (typeof candidates)[number]) => Math.min(path.length, file.path.length);
    candidates.sort((a, b) => matchLength(b) - matchLength(a));
    if (candidates.length === 1 || (candidates.length > 1 && matchLength(candidates[0]) > matchLength(candidates[1]))) {
      matched.add(candidates[0].file);
    }
  }
  const parts: string[] = [];
  let additions = 0;
  let deletions = 0;
  for (const file of matched) {
    const chunk = file.diff || (fileDiff.files.length === 1 ? fileDiff.raw_diff : "") || "";
    if (chunk.trim()) {
      parts.push(chunk.trimEnd());
    }
    additions += file.additions || 0;
    deletions += file.deletions || 0;
  }
  if (parts.length === 0) return null;
  const rawDiff = parts.join("\n");
  if (additions === 0 && deletions === 0) {
    return { rawDiff, ...countDiffStats(rawDiff) };
  }
  return { rawDiff, additions, deletions };
}

function computeLineDiffOps(
  oldLines: string[],
  newLines: string[],
): Array<{ type: " " | "-" | "+"; text: string }> {
  const m = oldLines.length;
  const n = newLines.length;

  if (m * n > MAX_LCS_CELLS) {
    return [
      ...oldLines.map((text) => ({ type: "-" as const, text })),
      ...newLines.map((text) => ({ type: "+" as const, text })),
    ];
  }

  // Standard DP LCS table for clean inline diff hunks.
  const dp = new Uint32Array((m + 1) * (n + 1));
  const width = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * width + j];
        const right = dp[i * width + (j + 1)];
        dp[i * width + j] = down >= right ? down : right;
      }
    }
  }

  const ops: Array<{ type: " " | "-" | "+"; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: " ", text: oldLines[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ type: "-", text: oldLines[i] });
      i++;
    } else {
      ops.push({ type: "+", text: newLines[j] });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "-", text: oldLines[i++] });
  }
  while (j < n) {
    ops.push({ type: "+", text: newLines[j++] });
  }
  return ops;
}

function buildHunk(oldText: string, newText: string): string[] {
  const lines = (text: string) => text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : [];
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  const ops = computeLineDiffOps(oldLines, newLines);
  if (!ops.some(op => op.type !== " ")) return [];
  const header = `@@ -${oldLines.length ? 1 : 0},${oldLines.length} +${newLines.length ? 1 : 0},${newLines.length} @@`;
  return [header, ...ops.map((op) => `${op.type}${op.text}`)];
}

function findOldNewPair(obj: Record<string, unknown>): [string, string] | null {
  for (const [oldKey, newKey] of EDIT_PAIRS) {
    const oldVal = obj[oldKey];
    const newVal = obj[newKey];
    if (typeof oldVal === "string" && typeof newVal === "string" && (oldVal || newVal)) {
      return [oldVal, newVal];
    }
  }
  return null;
}

/**
 * Extract or synthesize a unified diff for an edit/write tool call so the UI
 * can render a color-coded diff preview even when backend git diffs are absent.
 */
export function extractToolDiff(
  tool: StreamToolCall,
  fileDiff?: FileDiffData | null,
): ToolDiffInfo | null {
  const existing = extractDiffFromOutput(tool);
  if (existing) {
    const stats = countDiffStats(existing);
    return { rawDiff: existing, ...stats };
  }

  const args = parseArgs(tool.arguments);
  if (!args) {
    if (typeof tool.arguments === "string" && looksLikeUnifiedDiff(tool.arguments)) {
      return { rawDiff: tool.arguments, ...countDiffStats(tool.arguments) };
    }
    return matchFileDiffFallback(tool, null, fileDiff);
  }

  const patches: string[] = [];
  collectStringCandidates({ diff: args.diff, patch: args.patch ?? args.patchText, changes: args.changes }, patches);
  collectStringCandidates(args.input, patches);
  const patch = patches.find(looksLikeUnifiedDiff);
  if (patch) return { rawDiff: patch.trimEnd(), ...countDiffStats(patch) };

  const filePath = getFilePath(args);
  const hunks: string[] = [];
  let multiEdits = args.Edits ?? args.edits ?? args.ReplacementChunks ?? args.replacement_chunks;
  if (typeof multiEdits === "string") {
    try { multiEdits = JSON.parse(multiEdits); } catch { multiEdits = null; }
  }

  if (Array.isArray(multiEdits)) {
    for (const entry of multiEdits) {
      const edit = parseArgs(entry);
      if (!edit) continue;
      const pair = findOldNewPair(edit);
      if (pair) {
        hunks.push(...buildHunk(pair[0], pair[1]));
      }
    }
  } else {
    const pair = findOldNewPair(args);
    if (pair) {
      hunks.push(...buildHunk(pair[0], pair[1]));
    }
  }

  if (hunks.length > 0) {
    const rawDiff = [`--- a/${filePath}`, `+++ b/${filePath}`, ...hunks].join("\n");
    return { rawDiff, ...countDiffStats(rawDiff) };
  }

  const savedDiff = matchFileDiffFallback(tool, args, fileDiff);
  if (savedDiff) return savedDiff;

  const lowerName = (tool.name || "").toLowerCase();
  if (/write|create_file|str_replace_editor/.test(lowerName)) {
    const content =
      args.content ?? args.Content ?? args.CodeContent ?? args.text ?? args.file_text ?? args.new_content;
    if (typeof content === "string" && content.length > 0) {
      const lines = content.replace(/\r?\n$/, "").split(/\r?\n/);
      const truncated = lines.length > MAX_WRITE_PREVIEW_LINES;
      const previewLines = lines.slice(0, MAX_WRITE_PREVIEW_LINES);
      const diffLines = [
        "--- /dev/null",
        `+++ b/${filePath}`,
        `@@ -0,0 +1,${lines.length} @@`,
        ...previewLines.map((line) => `+${line}`),
      ];
      if (truncated) {
        diffLines.push(`... (${lines.length - MAX_WRITE_PREVIEW_LINES} more lines)`);
      }
      return {
        rawDiff: diffLines.join("\n"),
        additions: lines.length,
        deletions: 0,
      };
    }
  }

  return null;
}
