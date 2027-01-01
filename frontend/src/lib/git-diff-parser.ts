export interface ParsedDiffLine {
  type: "context" | "add" | "del" | "meta";
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface ParsedDiffHunk {
  index: number;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ParsedDiffLine[];
  /** Standalone unified patch containing file headers + this hunk only */
  patch: string;
  hasConflictMarkers: boolean;
}

export interface ParsedUnifiedDiff {
  fileHeaders: string[];
  hunks: ParsedDiffHunk[];
  hasConflictMarkers: boolean;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(diff: string): ParsedUnifiedDiff {
  if (!diff || !diff.trim()) {
    return { fileHeaders: [], hunks: [], hasConflictMarkers: false };
  }

  const rawLines = diff.split("\n");
  // Drop trailing empty string created by trailing newline
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const fileHeaders: string[] = [];
  const hunks: ParsedDiffHunk[] = [];
  let inHunks = false;
  let currentHeader = "";
  let oldStart = 0;
  let oldLines = 0;
  let newStart = 0;
  let newLines = 0;
  let oldCursor = 0;
  let newCursor = 0;
  let currentLines: ParsedDiffLine[] = [];
  let currentRawLines: string[] = [];
  let currentHasConflict = false;
  let anyConflict = false;

  const flushHunk = () => {
    if (!currentHeader) return;
    const headersForPatch = fileHeaders.filter(
      (h) =>
        h.startsWith("diff --git ") ||
        h.startsWith("--- ") ||
        h.startsWith("+++ "),
    );
    const patch = [...headersForPatch, currentHeader, ...currentRawLines].join("\n") + "\n";
    hunks.push({
      index: hunks.length,
      header: currentHeader,
      oldStart,
      oldLines,
      newStart,
      newLines,
      lines: currentLines,
      patch,
      hasConflictMarkers: currentHasConflict,
    });
    currentHeader = "";
    currentLines = [];
    currentRawLines = [];
    currentHasConflict = false;
  };

  for (const line of rawLines) {
    const match = line.match(HUNK_HEADER_RE);
    if (match) {
      flushHunk();
      inHunks = true;
      currentHeader = line;
      oldStart = Number(match[1]);
      oldLines = match[2] === undefined ? 1 : Number(match[2]);
      newStart = Number(match[3]);
      newLines = match[4] === undefined ? 1 : Number(match[4]);
      oldCursor = oldStart;
      newCursor = newStart;
      continue;
    }

    if (!inHunks) {
      fileHeaders.push(line);
      continue;
    }

    currentRawLines.push(line);
    const body = line.slice(1).replace(/\r$/, "");
    // Only flag true Git conflict markers (`<<<<<<< <ref>` / `>>>>>>> <ref>`), never plain `=======` Markdown/comment dividers
    if (
      body.startsWith("<<<<<<< ") ||
      body.startsWith(">>>>>>> ") ||
      line.startsWith("<<<<<<< ") ||
      line.startsWith(">>>>>>> ")
    ) {
      currentHasConflict = true;
      anyConflict = true;
    }

    if (line.startsWith("+")) {
      currentLines.push({ type: "add", text: line, oldLine: null, newLine: newCursor++ });
    } else if (line.startsWith("-")) {
      currentLines.push({ type: "del", text: line, oldLine: oldCursor++, newLine: null });
    } else if (line.startsWith("\\")) {
      currentLines.push({ type: "meta", text: line, oldLine: null, newLine: null });
    } else {
      currentLines.push({ type: "context", text: line, oldLine: oldCursor++, newLine: newCursor++ });
    }
  }

  flushHunk();
  return { fileHeaders, hunks, hasConflictMarkers: anyConflict };
}

export interface SplitDiffRow {
  left: ParsedDiffLine | null;
  right: ParsedDiffLine | null;
}

export function buildSplitDiffRows(hunk: ParsedDiffHunk): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;
  const lines = hunk.lines;

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "context" || line.type === "meta") {
      rows.push({ left: line, right: line });
      i++;
      continue;
    }

    const dels: ParsedDiffLine[] = [];
    const adds: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i].type === "del") {
      dels.push(lines[i++]);
    }
    while (i < lines.length && lines[i].type === "add") {
      adds.push(lines[i++]);
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }

  return rows;
}

export interface CommitGraphEdge {
  fromLane: number;
  toLane: number;
  colorIndex: number;
  kind: "straight" | "branch" | "merge";
}

export interface CommitGraphRow {
  hash: string;
  lane: number;
  colorIndex: number;
  laneCount: number;
  isMerge: boolean;
  hasIncoming: boolean;
  /** Continuing lanes passing straight through this row */
  passThroughLanes: Array<{ lane: number; colorIndex: number }>;
  /** Edges connecting this commit downwards to its parent lane(s) */
  edges: CommitGraphEdge[];
}

/**
 * Computes deterministic swim-lanes for a topological commit history list so
 * History can render a crisp VS Code / Git Graph style branch rail SVG.
 */
export function buildCommitGraph(
  commits: Array<{ hash: string; parents?: string[] }>,
): CommitGraphRow[] {
  const lanes: Array<string | null> = [];
  const laneColors = new Map<string, number>();
  let nextColor = 0;

  const colorFor = (hash: string) => {
    const existing = laneColors.get(hash);
    if (existing !== undefined) return existing;
    const assigned = nextColor++;
    laneColors.set(hash, assigned);
    return assigned;
  };

  // Detect whether the API returned parent metadata at all; if not (e.g. older Cloud backend),
  // connect commits linearly so the rail stays continuous in a single color instead of breaking.
  const hasAnyParentMetadata = commits.some((c) => Array.isArray(c.parents));
  const rows: CommitGraphRow[] = [];

  for (let idx = 0; idx < commits.length; idx++) {
    const commit = commits[idx];
    const hash = commit.hash;
    const nextCommitHash = commits[idx + 1]?.hash;
    const parents = hasAnyParentMetadata
      ? Array.isArray(commit.parents)
        ? commit.parents.filter(Boolean)
        : []
      : nextCommitHash
        ? [nextCommitHash]
        : [];

    let lane = lanes.indexOf(hash);
    const hasIncoming = lane !== -1;
    if (lane === -1) {
      const empty = lanes.indexOf(null);
      if (empty !== -1) {
        lane = empty;
        lanes[lane] = hash;
      } else {
        lane = lanes.length;
        lanes.push(hash);
      }
    }

    const commitColor = colorFor(hash);
    const passThroughLanes: Array<{ lane: number; colorIndex: number }> = [];
    for (let i = 0; i < lanes.length; i++) {
      if (i !== lane && lanes[i] && lanes[i] !== hash) {
        passThroughLanes.push({ lane: i, colorIndex: colorFor(lanes[i]!) });
      }
    }

    // Clear duplicate lane pointers to the same commit (branch converging here)
    const edges: CommitGraphEdge[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (i !== lane && lanes[i] === hash) {
        lanes[i] = null;
      }
    }

    if (parents.length === 0) {
      lanes[lane] = null;
    } else {
      const firstParent = parents[0];
      const existingFirst = lanes.indexOf(firstParent);
      if (existingFirst !== -1 && existingFirst !== lane) {
        if (existingFirst < lane) {
          // Converge this side-branch back into the lower (primary) lane
          edges.push({ fromLane: lane, toLane: existingFirst, colorIndex: commitColor, kind: "branch" });
          lanes[lane] = null;
        } else {
          // Keep the primary (lower) lane active and collapse the higher lane into it
          lanes[lane] = firstParent;
          lanes[existingFirst] = null;
          if (!laneColors.has(firstParent)) laneColors.set(firstParent, commitColor);
          edges.push({ fromLane: lane, toLane: lane, colorIndex: commitColor, kind: "straight" });
          edges.push({ fromLane: existingFirst, toLane: lane, colorIndex: colorFor(firstParent), kind: "branch" });
        }
      } else {
        lanes[lane] = firstParent;
        if (!laneColors.has(firstParent)) laneColors.set(firstParent, commitColor);
        edges.push({ fromLane: lane, toLane: lane, colorIndex: commitColor, kind: "straight" });
      }

      for (let p = 1; p < parents.length; p++) {
        const parentHash = parents[p];
        let targetLane = lanes.indexOf(parentHash);
        const parentColor = colorFor(parentHash);
        if (targetLane === -1) {
          const empty = lanes.indexOf(null);
          if (empty !== -1) {
            targetLane = empty;
            lanes[targetLane] = parentHash;
          } else {
            targetLane = lanes.length;
            lanes.push(parentHash);
          }
        }
        edges.push({ fromLane: lane, toLane: targetLane, colorIndex: parentColor, kind: "merge" });
      }
    }

    // Trim trailing empty lanes
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
    }

    const maxEdgeLane = edges.reduce((acc, e) => Math.max(acc, e.fromLane, e.toLane), lane);
    const maxPassLane = passThroughLanes.reduce((acc, p) => Math.max(acc, p.lane), 0);
    rows.push({
      hash,
      lane,
      colorIndex: commitColor,
      laneCount: Math.max(1, Math.max(lane, maxEdgeLane, maxPassLane, lanes.length - 1) + 1),
      isMerge: parents.length > 1,
      hasIncoming,
      passThroughLanes,
      edges,
    });
  }

  return rows;
}
