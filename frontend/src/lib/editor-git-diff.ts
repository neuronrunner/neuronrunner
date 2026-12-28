export interface GitLineChanges {
  added: number[];
  modified: number[];
  deleted: number[];
}

export interface ParsedDiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiffHunks(diff: string): ParsedDiffHunk[] {
  if (!diff) return [];
  const rawLines = diff.replace(/\r\n/g, "\n").split("\n");
  const hunks: ParsedDiffHunk[] = [];
  let current: ParsedDiffHunk | null = null;

  for (const line of rawLines) {
    const match = HUNK_RE.exec(line);
    if (match) {
      current = {
        oldStart: Number(match[1]),
        oldCount: match[2] !== undefined ? Number(match[2]) : 1,
        newStart: Number(match[3]),
        newCount: match[4] !== undefined ? Number(match[4]) : 1,
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    if (
      line.startsWith("+") ||
      line.startsWith("-") ||
      line.startsWith(" ") ||
      line.startsWith("\\")
    ) {
      current.lines.push(line);
    } else if (line.startsWith("diff --git ")) {
      break;
    }
  }
  return hunks;
}

/**
 * Parses a git unified diff into VS Code-style gutter line sets:
 * - added: new lines with no paired deletions in the same contiguous change block
 * - modified: new lines paired with deletions in the same contiguous change block
 * - deleted: 1-based line number immediately preceding a pure deletion (clamped to >= 1)
 */
export function parseUnifiedDiffToLineChanges(diff: string): GitLineChanges {
  const added = new Set<number>();
  const modified = new Set<number>();
  const deleted = new Set<number>();

  const hunks = parseUnifiedDiffHunks(diff);
  for (const hunk of hunks) {
    let newLine = hunk.newStart;
    let i = 0;

    while (i < hunk.lines.length) {
      const line = hunk.lines[i];
      if (line.startsWith(" ")) {
        newLine += 1;
        i += 1;
        continue;
      }
      if (line.startsWith("\\")) {
        i += 1;
        continue;
      }

      let delCount = 0;
      let addCount = 0;
      const addStartLine = newLine;

      while (i < hunk.lines.length && (hunk.lines[i].startsWith("-") || hunk.lines[i].startsWith("\\"))) {
        if (hunk.lines[i].startsWith("-")) delCount += 1;
        i += 1;
      }
      while (i < hunk.lines.length && (hunk.lines[i].startsWith("+") || hunk.lines[i].startsWith("\\"))) {
        if (hunk.lines[i].startsWith("+")) {
          addCount += 1;
          newLine += 1;
        }
        i += 1;
      }

      if (delCount > 0 && addCount > 0) {
        const modCount = Math.min(delCount, addCount);
        for (let k = 0; k < modCount; k += 1) {
          modified.add(addStartLine + k);
        }
        for (let k = modCount; k < addCount; k += 1) {
          added.add(addStartLine + k);
        }
      } else if (addCount > 0) {
        for (let k = 0; k < addCount; k += 1) {
          added.add(addStartLine + k);
        }
      } else if (delCount > 0) {
        deleted.add(Math.max(1, addStartLine - 1));
      }
    }
  }

  return {
    added: Array.from(added).sort((a, b) => a - b),
    modified: Array.from(modified).sort((a, b) => a - b),
    deleted: Array.from(deleted).sort((a, b) => a - b),
  };
}

/**
 * Reconstructs the exact HEAD file content by reversing a unified diff against the
 * current working-tree content. Returns null if the diff cannot be cleanly reversed.
 */
export function reconstructOriginalFromUnifiedDiff(
  currentContent: string,
  diff: string,
): string | null {
  if (!diff.trim()) return currentContent;
  if (/^--- \/dev\/null$/m.test(diff)) return "";

  const hunks = parseUnifiedDiffHunks(diff);
  if (hunks.length === 0) return currentContent;

  const usesCrlf = currentContent.includes("\r\n");
  const hasTrailingNewline = currentContent.endsWith("\n");
  const normalized = currentContent.replace(/\r\n/g, "\n");
  const rawLines = normalized === "" ? [] : normalized.split("\n");
  if (hasTrailingNewline && rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }

  const out: string[] = [];
  let cursor = 0; // 0-based index into rawLines

  for (const hunk of hunks) {
    const hunkStartIdx = hunk.newCount === 0 ? hunk.newStart : Math.max(0, hunk.newStart - 1);
    if (hunkStartIdx < cursor || hunkStartIdx > rawLines.length) {
      return null;
    }
    while (cursor < hunkStartIdx) {
      out.push(rawLines[cursor]);
      cursor += 1;
    }

    for (const line of hunk.lines) {
      if (line.startsWith("\\")) continue;
      if (line.startsWith(" ")) {
        out.push(line.slice(1));
        cursor += 1;
      } else if (line.startsWith("+")) {
        cursor += 1;
      } else if (line.startsWith("-")) {
        out.push(line.slice(1));
      }
    }
  }

  while (cursor < rawLines.length) {
    out.push(rawLines[cursor]);
    cursor += 1;
  }

  const sep = usesCrlf ? "\r\n" : "\n";
  const joined = out.join(sep);
  return hasTrailingNewline && out.length > 0 ? `${joined}${sep}` : joined;
}

/**
 * Fast line-level diff between `originalContent` (HEAD) and live `currentContent`
 * so VS Code-style git gutter markers update live as the user edits.
 */
export function computeLineChangesFromContents(
  originalContent: string,
  currentContent: string,
  maxLines = 4000,
): GitLineChanges {
  const splitLines = (text: string): string[] => {
    if (!text) return [];
    const norm = text.replace(/\r\n/g, "\n");
    const arr = norm.split("\n");
    if (arr.length > 0 && arr[arr.length - 1] === "") arr.pop();
    return arr;
  };

  const oldLines = splitLines(originalContent);
  const newLines = splitLines(currentContent);

  if (oldLines.length === 0) {
    return {
      added: newLines.map((_, idx) => idx + 1),
      modified: [],
      deleted: [],
    };
  }
  if (newLines.length === 0) {
    return {
      added: [],
      modified: [],
      deleted: [1],
    };
  }

  // Trim shared prefix and suffix to keep DP matrix tiny during live edits
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const a = oldLines.slice(prefix, oldLines.length - suffix);
  const b = newLines.slice(prefix, newLines.length - suffix);
  if (a.length === 0 && b.length === 0) {
    return { added: [], modified: [], deleted: [] };
  }

  const added: number[] = [];
  const modified: number[] = [];
  const deleted: number[] = [];

  // Fallback for huge changed blocks so typing never stalls the UI thread
  if (a.length * b.length > maxLines * 250) {
    const modCount = Math.min(a.length, b.length);
    for (let k = 0; k < modCount; k += 1) modified.push(prefix + k + 1);
    for (let k = modCount; k < b.length; k += 1) added.push(prefix + k + 1);
    if (a.length > b.length && b.length === 0) deleted.push(Math.max(1, prefix));
    return { added, modified, deleted };
  }

  const n = a.length;
  const m = b.length;
  const cols = m + 1;
  const dp = new Uint32Array((n + 1) * cols);

  for (let i = n - 1; i >= 0; i -= 1) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + j + 1];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }

    let delCount = 0;
    let addCount = 0;
    const addStartLine = prefix + j + 1;

    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) break;
      if (i < n && (j === m || dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)])) {
        i += 1;
        delCount += 1;
      } else {
        j += 1;
        addCount += 1;
      }
    }

    if (delCount > 0 && addCount > 0) {
      const modCount = Math.min(delCount, addCount);
      for (let k = 0; k < modCount; k += 1) modified.push(addStartLine + k);
      for (let k = modCount; k < addCount; k += 1) added.push(addStartLine + k);
    } else if (addCount > 0) {
      for (let k = 0; k < addCount; k += 1) added.push(addStartLine + k);
    } else if (delCount > 0) {
      deleted.push(Math.max(1, addStartLine - 1));
    }
  }

  return { added, modified, deleted };
}
