"use client";

import { useEffect, useMemo, useState } from "react";
import {
  LuCheck,
  LuChevronRight,
  LuCopy,
  LuExternalLink,
  LuFileCode2,
  LuGitBranch,
  LuGitCommitHorizontal,
  LuLoaderCircle,
  LuTag,
} from "react-icons/lu";
import {
  repositoryError,
  repositoryRequest,
  type RepositoryCommit,
  type RepositoryCommitDetails,
} from "@/lib/repository-api";
import { buildCommitGraph, type CommitGraphRow } from "@/lib/git-diff-parser";
import { FileDiff } from "@/components/git/file-diff";
import { RepositoryTimestamp } from "@/components/git/repository-ui";
import { cn } from "@/lib/utils";

const LANE_COLORS = [
  "#f59e0b", // amber (VS Code default primary graph rail)
  "#3b82f6", // blue
  "#10b981", // emerald
  "#a855f7", // purple
  "#ec4899", // pink
  "#06b6d4", // cyan
  "#f97316", // orange
];

const LANE_STEP = 11;
const ROW_HEIGHT = 24;
const NODE_Y = ROW_HEIGHT / 2;

function laneColor(colorIndex: number): string {
  return LANE_COLORS[Math.abs(colorIndex) % LANE_COLORS.length];
}

function CommitGraphRail({
  row,
  maxLanes,
  isHead,
  isLast,
}: {
  row: CommitGraphRow;
  maxLanes: number;
  isHead: boolean;
  isLast: boolean;
}) {
  const width = Math.max(18, Math.min(maxLanes, 6) * LANE_STEP + 8);
  const cx = (lane: number) => 9 + Math.min(lane, 5) * LANE_STEP;
  const nodeX = cx(row.lane);
  const nodeColor = laneColor(row.colorIndex);

  return (
    <div className="relative shrink-0 self-stretch" style={{ width }}>
      <svg width={width} height="100%" className="block h-full w-full overflow-visible" aria-hidden>
        {/* Pass-through rails */}
        {row.passThroughLanes.map((p) => {
          const x = cx(p.lane);
          return (
            <line
              key={`pass-${p.lane}`}
              x1={x}
              y1="0"
              x2={x}
              y2="100%"
              stroke={laneColor(p.colorIndex)}
              strokeWidth={1.6}
              strokeOpacity={0.75}
            />
          );
        })}
        {/* Incoming rail from top to commit dot */}
        {row.hasIncoming && (
          <line
            x1={nodeX}
            y1="0"
            x2={nodeX}
            y2={NODE_Y}
            stroke={nodeColor}
            strokeWidth={1.6}
            strokeOpacity={0.9}
          />
        )}
        {/* Outgoing rail(s) from commit dot to bottom */}
        {!isLast &&
          row.edges.map((edge, idx) => {
            const x1 = cx(edge.fromLane);
            const x2 = cx(edge.toLane);
            const stroke = laneColor(edge.colorIndex);
            if (x1 === x2) {
              return (
                <line
                  key={`edge-${idx}`}
                  x1={x1}
                  y1={NODE_Y}
                  x2={x2}
                  y2="100%"
                  stroke={stroke}
                  strokeWidth={1.6}
                  strokeOpacity={0.9}
                />
              );
            }
            return (
              <path
                key={`edge-${idx}`}
                d={`M ${x1} ${NODE_Y} C ${x1} ${NODE_Y + 8}, ${x2} ${NODE_Y + 8}, ${x2} ${ROW_HEIGHT + 2}`}
                fill="none"
                stroke={stroke}
                strokeWidth={1.6}
                strokeOpacity={0.9}
              />
            );
          })}
        {/* Commit node: VS Code uses a hollow ring for HEAD / merges, solid dot for regular commits */}
        <circle
          cx={nodeX}
          cy={NODE_Y}
          r={isHead || row.isMerge ? 3.8 : 3}
          fill={isHead || row.isMerge ? "hsl(var(--background))" : nodeColor}
          stroke={nodeColor}
          strokeWidth={isHead || row.isMerge ? 1.8 : 1.5}
        />
      </svg>
    </div>
  );
}

interface CommitGraphViewProps {
  uuid: string;
  repoPath: string;
  commits: RepositoryCommit[];
  headCommit?: string;
  githubRepository?: string | null;
  copied: string;
  onCopy: (value: string) => void;
}

export function CommitGraphView({
  uuid,
  repoPath,
  commits,
  headCommit,
  githubRepository,
  copied,
  onCopy,
}: CommitGraphViewProps) {
  const [expandedHash, setExpandedHash] = useState<string | null>(null);
  const [detailsCache, setDetailsCache] = useState<Record<string, RepositoryCommitDetails>>({});
  const [detailsLoading, setDetailsLoading] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const [openFileKey, setOpenFileKey] = useState<string | null>(null);
  const [fileDiffCache, setFileDiffCache] = useState<Record<string, string>>({});
  const [fileDiffError, setFileDiffError] = useState<Record<string, string>>({});
  const [fileDiffLoading, setFileDiffLoading] = useState<string | null>(null);

  // Reset all cached commit details & expanded state when switching repositories
  useEffect(() => {
    setExpandedHash(null);
    setDetailsCache({});
    setDetailsLoading(null);
    setDetailsError(null);
    setOpenFileKey(null);
    setFileDiffCache({});
    setFileDiffError({});
    setFileDiffLoading(null);
  }, [uuid, repoPath]);

  const graphRows = useMemo(() => buildCommitGraph(commits), [commits]);
  const maxLanes = useMemo(
    () => graphRows.reduce((max, r) => Math.max(max, r.laneCount), 1),
    [graphRows],
  );

  const toggleCommit = async (hash: string) => {
    if (expandedHash === hash) {
      setExpandedHash(null);
      setOpenFileKey(null);
      return;
    }
    setExpandedHash(hash);
    setOpenFileKey(null);
    setDetailsError(null);
    if (detailsCache[hash]) return;
    setDetailsLoading(hash);
    try {
      const detail = await repositoryRequest<RepositoryCommitDetails>(uuid, "git/commit-details", {
        path: repoPath,
        hash,
      });
      setDetailsCache((prev) => ({ ...prev, [hash]: detail }));
    } catch (err) {
      setDetailsError(repositoryError(err));
    } finally {
      setDetailsLoading((cur) => (cur === hash ? null : cur));
    }
  };

  const toggleCommitFile = async (hash: string, filePath: string) => {
    const key = `${hash}:${filePath}`;
    if (openFileKey === key) {
      setOpenFileKey(null);
      return;
    }
    setOpenFileKey(key);
    if (fileDiffCache[key] !== undefined) return;
    setFileDiffLoading(key);
    setFileDiffError((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await repositoryRequest<{ diff: string }>(uuid, "git/commit-details", {
        path: repoPath,
        hash,
        file: filePath,
      });
      setFileDiffCache((prev) => ({ ...prev, [key]: res.diff || "" }));
    } catch (err) {
      setFileDiffError((prev) => ({ ...prev, [key]: repositoryError(err) }));
    } finally {
      setFileDiffLoading((cur) => (cur === key ? null : cur));
    }
  };

  if (!commits.length) {
    return (
      <div className="px-3 py-6 text-center">
        <LuGitCommitHorizontal className="mx-auto mb-1.5 h-4 w-4 text-muted-foreground/50" />
        <p className="text-[11px] text-muted-foreground">No commits yet.</p>
      </div>
    );
  }

  return (
    <ol className="select-none">
      {commits.map((commit, index) => {
        const row = graphRows[index];
        const isHead = headCommit ? commit.hash === headCommit : index === 0;
        const isExpanded = expandedHash === commit.hash;
        const detail = detailsCache[commit.hash];
        const isLoadingDetail = detailsLoading === commit.hash;

        return (
          <li key={commit.hash} className="min-w-0">
            <div
              className={cn(
                "group flex h-[24px] min-w-0 items-center gap-1.5 px-2 transition-colors hover:bg-muted/50",
                isExpanded && "bg-muted/60",
              )}
            >
              {row && (
                <CommitGraphRail
                  row={row}
                  maxLanes={maxLanes}
                  isHead={isHead}
                  isLast={index === commits.length - 1}
                />
              )}

              <button
                type="button"
                onClick={() => void toggleCommit(commit.hash)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                title={`${commit.subject} — ${commit.author} (${commit.hash.slice(0, 7)})`}
              >
                {commit.refs && commit.refs.length > 0 && (
                  <span className="flex shrink-0 items-center gap-1">
                    {commit.refs.slice(0, 2).map((refName) => {
                      const isTag = refName.startsWith("tag:");
                      const isRemote = refName.includes("/");
                      return (
                        <span
                          key={refName}
                          className={cn(
                            "inline-flex items-center gap-0.5 rounded px-1 py-0 font-mono text-[9px] font-medium leading-[15px] border",
                            isTag
                              ? "border-amber-500/40 bg-amber-500/15 text-amber-400"
                              : isRemote
                                ? "border-sky-500/40 bg-sky-500/15 text-sky-400"
                                : "border-emerald-500/40 bg-emerald-500/15 text-emerald-400",
                          )}
                        >
                          {isTag ? <LuTag className="h-2.5 w-2.5" /> : <LuGitBranch className="h-2.5 w-2.5" />}
                          {refName.replace(/^tag:\s*/, "")}
                        </span>
                      );
                    })}
                  </span>
                )}

                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-[11.5px] leading-none",
                    isHead ? "font-semibold text-foreground" : "text-foreground/85",
                  )}
                >
                  {commit.subject}
                </span>

                <span className="shrink-0 max-w-[90px] truncate text-[10.5px] text-muted-foreground/75 group-hover:hidden">
                  {commit.author}
                </span>
              </button>

              {/* Hover quick actions */}
              <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                <button
                  type="button"
                  title={`Copy ${commit.hash.slice(0, 7)}`}
                  onClick={() => onCopy(commit.hash)}
                  className="inline-flex h-5 items-center gap-1 rounded px-1 font-mono text-[9.5px] text-muted-foreground hover:bg-background/80 hover:text-foreground"
                >
                  {copied === commit.hash ? (
                    <LuCheck className="h-2.5 w-2.5 text-emerald-500" />
                  ) : (
                    <LuCopy className="h-2.5 w-2.5" />
                  )}
                  {commit.hash.slice(0, 7)}
                </button>
                {githubRepository && (
                  <a
                    href={`https://github.com/${githubRepository}/commit/${commit.hash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="View on GitHub"
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-background/80 hover:text-foreground"
                  >
                    <LuExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {isExpanded && (
              <div className="border-y border-border/50 bg-muted/20 px-3 py-2 space-y-2 select-text">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-muted-foreground">
                  <span className="font-medium text-foreground">{commit.author}</span>
                  <span>·</span>
                  <RepositoryTimestamp value={commit.date} />
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => onCopy(commit.hash)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] hover:text-foreground"
                  >
                    {copied === commit.hash ? <LuCheck className="h-2.5 w-2.5 text-emerald-500" /> : <LuCopy className="h-2.5 w-2.5" />}
                    {commit.hash.slice(0, 7)}
                  </button>
                  {githubRepository && (
                    <a
                      href={`https://github.com/${githubRepository}/commit/${commit.hash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto inline-flex items-center gap-1 text-[10px] hover:text-foreground"
                    >
                      GitHub <LuExternalLink className="h-2.5 w-2.5" />
                    </a>
                  )}
                </div>

                {isLoadingDetail ? (
                  <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground">
                    <LuLoaderCircle className="h-3 w-3 animate-spin" />
                    Loading commit details…
                  </div>
                ) : detailsError ? (
                  <p className="text-[11px] text-destructive">{detailsError}</p>
                ) : detail ? (
                  <>
                    {detail.body && (
                      <pre className="whitespace-pre-wrap rounded border border-border/50 bg-background/70 p-2 font-sans text-[11px] leading-relaxed text-muted-foreground">
                        {detail.body}
                      </pre>
                    )}
                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                      <span>
                        <strong className="font-medium text-foreground">{detail.files.length}</strong>{" "}
                        {detail.files.length === 1 ? "file" : "files"}
                      </span>
                      <span className="font-mono text-emerald-500">
                        +{detail.files.reduce((sum, f) => sum + f.additions, 0)}
                      </span>
                      <span className="font-mono text-rose-500">
                        -{detail.files.reduce((sum, f) => sum + f.deletions, 0)}
                      </span>
                    </div>
                    <ul className="divide-y divide-border/30 overflow-hidden rounded border border-border/50 bg-card">
                      {detail.files.map((f) => {
                        const fileKey = `${commit.hash}:${f.path}`;
                        const isFileOpen = openFileKey === fileKey;
                        const code =
                          f.status === "added"
                            ? "A"
                            : f.status === "deleted"
                              ? "D"
                              : f.status === "renamed"
                                ? "R"
                                : "M";
                        return (
                          <li key={f.path}>
                            <button
                              type="button"
                              onClick={() => void toggleCommitFile(commit.hash, f.path)}
                              className="flex h-[24px] w-full items-center gap-1.5 px-2 text-left text-[11px] hover:bg-muted/40"
                            >
                              <LuChevronRight
                                className={cn(
                                  "h-3 w-3 shrink-0 text-muted-foreground transition-transform",
                                  isFileOpen && "rotate-90",
                                )}
                              />
                              <LuFileCode2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px]" title={f.path}>
                                {f.path}
                              </span>
                              <span className="shrink-0 font-mono text-[9.5px] text-emerald-500">+{f.additions}</span>
                              <span className="shrink-0 font-mono text-[9.5px] text-rose-500">-{f.deletions}</span>
                              <span className="w-3.5 shrink-0 text-center font-mono text-[10px] font-semibold text-amber-400">
                                {code}
                              </span>
                            </button>
                            {isFileOpen && (
                              <div>
                                {fileDiffLoading === fileKey ? (
                                  <p className="px-3 py-2 text-[11px] text-muted-foreground">Loading diff…</p>
                                ) : fileDiffError[fileKey] ? (
                                  <p className="px-3 py-2 text-[11px] text-destructive">{fileDiffError[fileKey]}</p>
                                ) : (
                                  <FileDiff file={f.path} staticDiff={fileDiffCache[fileKey] ?? ""} />
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                ) : null}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
