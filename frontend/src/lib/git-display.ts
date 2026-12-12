/**
 * Pure display helpers shared by the Pull Requests and Issues pages.
 * Kept free of React/JSX so they can be unit-tested directly.
 */
import type { CSSProperties } from "react";

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["minute", 60],
  ["hour", 60 * 60],
  ["day", 60 * 60 * 24],
];
const RELATIVE_LIMIT_SECONDS = 60 * 60 * 24 * 30;

/** "3 hours ago" for the last month, an absolute date after that. */
export function formatRepositoryTime(value: string, locale: string, now = Date.now()): string | null {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return null;
  const seconds = Math.round((date.getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < RELATIVE_LIMIT_SECONDS) {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (abs < 60) return rtf.format(0, "second");
    let unit = RELATIVE_UNITS[0];
    for (const candidate of RELATIVE_UNITS) {
      if (abs >= candidate[1]) unit = candidate;
    }
    return rtf.format(Math.trunc(seconds / unit[1]), unit[0]);
  }
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(locale, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Chip colours for a GitHub label. Text is mixed toward the theme foreground so
 * pale labels (e.g. #a2eeef) stay readable on light backgrounds and dark labels
 * stay readable in dark mode, while keeping the label's hue.
 */
export function labelChipStyle(color?: string | null): CSSProperties | undefined {
  const hex = (color || "").replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined;
  return {
    backgroundColor: `#${hex}24`,
    borderColor: `#${hex}55`,
    color: `color-mix(in srgb, #${hex} 45%, var(--foreground))`,
  };
}

export type MergeReadiness = "clean" | "conflicts" | "blocked" | "unstable" | "behind" | "draft" | "unknown";

/** Map GitHub's mergeable / mergeable_state pair to one honest label. */
export function mergeReadiness(mergeable?: boolean | null, mergeableState?: string): MergeReadiness | null {
  if (mergeable === false || mergeableState === "dirty") return "conflicts";
  switch (mergeableState) {
    case "clean":
    case "has_hooks":
      return "clean";
    case "blocked":
    case "unstable":
    case "behind":
    case "draft":
      return mergeableState;
    case "unknown":
      return "unknown";
  }
  if (mergeable === true) return "clean";
  return null;
}

const TASK_MARKER = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])[ \t]+)\[([ xX])\]/;
const FENCE = /^[ \t]*(```|~~~)/;

/** Line indexes of GitHub task-list items, skipping fenced code blocks. */
function taskLines(lines: string[]): number[] {
  const result: number[] = [];
  let fence: string | null = null;
  lines.forEach((line, index) => {
    const fenceMatch = line.match(FENCE);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
      return;
    }
    if (fence === null && TASK_MARKER.test(line)) result.push(index);
  });
  return result;
}

export function countTaskItems(markdown: string): { done: number; total: number } {
  const lines = markdown.split("\n");
  const tasks = taskLines(lines);
  const done = tasks.filter((index) => /\[[xX]\]/.test(lines[index].match(TASK_MARKER)?.[0] || "")).length;
  return { done, total: tasks.length };
}

/** Flip the index-th GitHub task-list checkbox in a markdown body. */
export function toggleTaskInMarkdown(markdown: string, index: number, checked: boolean): string {
  const lines = markdown.split("\n");
  const target = taskLines(lines)[index];
  if (target === undefined) return markdown;
  lines[target] = lines[target].replace(TASK_MARKER, (_match, prefix: string) => `${prefix}[${checked ? "x" : " "}]`);
  return lines.join("\n");
}
