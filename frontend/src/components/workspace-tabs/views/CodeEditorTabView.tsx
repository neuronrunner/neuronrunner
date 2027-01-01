"use client";

import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "next-themes";
import Editor, { DiffEditor, type OnMount } from "@monaco-editor/react";
import {
  LuChevronDown,
  LuChevronUp,
  LuCircleAlert,
  LuFileCode2,
  LuGitCommitHorizontal,
  LuGitCompareArrows,
  LuInfo,
  LuLoader,
  LuRefreshCw,
  LuSave,
  LuTriangleAlert,
  LuUndo2,
  LuX,
} from "react-icons/lu";
import useWorkspaceTabsStore, { IWorkspaceTab } from "@/stores/workspace-tabs";
import useSandboxProjectsStore from "@/stores/sandbox-projects";
import { toaster } from "@/components/ui/toaster";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  getDesktopBridge,
  type EditorDiagnostic,
  type LocalGitFileHeadResult,
} from "@/lib/desktop-bridge";
import { API_BASE, authedAxios } from "@/lib/axios";
import {
  LOCAL_REPOSITORY_UUID,
  repositoryRequest,
  type RepositoryBlameLine,
  type RepositoryBlameResponse,
  type WorkspaceRepository,
} from "@/lib/repository-api";
import {
  computeLineChangesFromContents,
  parseUnifiedDiffToLineChanges,
  reconstructOriginalFromUnifiedDiff,
  type GitLineChanges,
} from "@/lib/editor-git-diff";

const EDITOR_FONT_FAMILY =
  "'JetBrains Mono Variable', 'JetBrains Mono', 'SFMono-Regular', Menlo, Monaco, Consolas, 'Liberation Mono', monospace";

// Diagnostics caused solely by Monaco viewing a single TS file without node_modules/tsconfig
const MONACO_SINGLE_FILE_IGNORED_TS_CODES = [
  2307, // Cannot find module '...' or its corresponding type declarations
  2503, // Cannot find namespace '...'
  2792, // Cannot find module '...'. Did you mean to set the 'moduleResolution' option...
  2688, // Cannot find type definition file for '...'
  2580, // Cannot find name 'process' / 'Buffer' / 'require'
  1259, // Module can only be default-imported using esModuleInterop
];

// Cache discovered Cloud VM git repo roots per sandbox so opening multiple files is instant
const sandboxRepoCache = new Map<string, { fetchedAt: number; repos: WorkspaceRepository[] }>();
const SANDBOX_REPO_CACHE_TTL_MS = 30_000;

let monacoConfigured = false;
let fontsRemeasured = false;

function getLanguageFromPath(path?: string): string {
  if (!path) return "plaintext";
  const ext = (path.split(".").pop() || "").toLowerCase();
  switch (ext) {
    case "py": return "python";
    case "js":
    case "jsx":
    case "mjs":
    case "cjs": return "javascript";
    case "ts":
    case "tsx": return "typescript";
    case "json":
    case "jsonc": return "json";
    case "html":
    case "htm": return "html";
    case "css":
    case "scss":
    case "less": return "css";
    case "md":
    case "markdown": return "markdown";
    case "sh":
    case "bash":
    case "zsh": return "shell";
    case "sql": return "sql";
    case "yml":
    case "yaml": return "yaml";
    case "toml": return "ini";
    case "xml":
    case "svg": return "xml";
    case "rs": return "rust";
    case "go": return "go";
    case "cpp":
    case "c":
    case "h":
    case "hpp": return "cpp";
    default: return "plaintext";
  }
}

function configureMonacoOnce(monaco: any) {
  if (monacoConfigured) return;
  monacoConfigured = true;

  // VS Code Dark Modern / Dark+ inspired theme tuned for NeuronRunner's dark surface
  monaco.editor.defineTheme("neuronrunner-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6A9955", fontStyle: "italic" },
      { token: "keyword", foreground: "569CD6" },
      { token: "keyword.control", foreground: "C586C0" },
      { token: "storage.type", foreground: "569CD6" },
      { token: "type", foreground: "4EC9B0" },
      { token: "type.identifier", foreground: "4EC9B0" },
      { token: "identifier", foreground: "D4D4D8" },
      { token: "variable", foreground: "9CDCFE" },
      { token: "string", foreground: "CE9178" },
      { token: "string.escape", foreground: "D7BA7D" },
      { token: "number", foreground: "B5CEA8" },
      { token: "regexp", foreground: "D16969" },
      { token: "delimiter", foreground: "A1A1AA" },
      { token: "delimiter.bracket", foreground: "D4D4D8" },
      { token: "operator", foreground: "D4D4D8" },
      { token: "tag", foreground: "569CD6" },
      { token: "attribute.name", foreground: "9CDCFE" },
      { token: "attribute.value", foreground: "CE9178" },
    ],
    colors: {
      "editor.background": "#050508",
      "editor.foreground": "#E4E4E7",
      "editorGutter.background": "#050508",
      "minimap.background": "#050508",
      "minimapGutter.background": "#050508",
      "editor.lineHighlightBackground": "#ffffff09",
      "editor.lineHighlightBorder": "#ffffff08",
      "editor.selectionBackground": "#264F78AA",
      "editor.inactiveSelectionBackground": "#264F7855",
      "editor.selectionHighlightBackground": "#ADD6FF1F",
      "editor.wordHighlightBackground": "#57575766",
      "editor.findMatchBackground": "#515C6A",
      "editor.findMatchHighlightBackground": "#EA5C0055",
      "editorCursor.foreground": "#AEAFAD",
      "editorLineNumber.foreground": "#52525B",
      "editorLineNumber.activeForeground": "#E4E4E7",
      "editorIndentGuide.background1": "#27272A",
      "editorIndentGuide.activeBackground1": "#52525B",
      "editorBracketMatch.background": "#0064001A",
      "editorBracketMatch.border": "#888888",
      "editorWidget.background": "#0F1016",
      "editorWidget.border": "#27272A",
      "editorHoverWidget.background": "#0F1016",
      "editorHoverWidget.border": "#27272A",
      "editorSuggestWidget.background": "#0F1016",
      "editorSuggestWidget.border": "#27272A",
      "editorSuggestWidget.selectedBackground": "#1E293B",
      "diffEditor.insertedTextBackground": "#22C55E22",
      "diffEditor.insertedLineBackground": "#22C55E16",
      "diffEditor.removedTextBackground": "#EF444428",
      "diffEditor.removedLineBackground": "#EF444418",
      "diffEditorGutter.insertedLineBackground": "#22C55E33",
      "diffEditorGutter.removedLineBackground": "#EF444433",
      "scrollbarSlider.background": "#71717A33",
      "scrollbarSlider.hoverBackground": "#71717A55",
      "scrollbarSlider.activeBackground": "#71717A80",
    },
  });

  // VS Code Light Modern inspired theme
  monaco.editor.defineTheme("neuronrunner-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "008000", fontStyle: "italic" },
      { token: "keyword", foreground: "0000FF" },
      { token: "type", foreground: "267F99" },
      { token: "type.identifier", foreground: "267F99" },
      { token: "string", foreground: "A31515" },
      { token: "number", foreground: "098658" },
    ],
    colors: {
      "editor.background": "#F9FAFB",
      "editor.foreground": "#18181B",
      "editorGutter.background": "#F9FAFB",
      "minimap.background": "#F9FAFB",
      "minimapGutter.background": "#F9FAFB",
      "editor.lineHighlightBackground": "#00000008",
      "editorLineNumber.foreground": "#A1A1AA",
      "editorLineNumber.activeForeground": "#18181B",
      "editorIndentGuide.background1": "#E4E4E7",
      "editorIndentGuide.activeBackground1": "#A1A1AA",
      "diffEditor.insertedTextBackground": "#22C55E26",
      "diffEditor.insertedLineBackground": "#22C55E14",
      "diffEditor.removedTextBackground": "#EF444426",
      "diffEditor.removedLineBackground": "#EF444414",
    },
  });

  // Configure modern TypeScript / JavaScript defaults without single-file false-positive module squiggles
  const tsDefaults = monaco.languages?.typescript?.typescriptDefaults;
  const jsDefaults = monaco.languages?.typescript?.javascriptDefaults;
  const compilerOpts = {
    target: monaco.languages?.typescript?.ScriptTarget?.ESNext ?? 99,
    module: monaco.languages?.typescript?.ModuleKind?.ESNext ?? 99,
    moduleResolution: monaco.languages?.typescript?.ModuleResolutionKind?.NodeJs ?? 2,
    jsx: monaco.languages?.typescript?.JsxEmit?.ReactJSX ?? 4,
    allowJs: true,
    allowNonTsExtensions: true,
    allowSyntheticDefaultImports: true,
    esModuleInterop: true,
    isolatedModules: true,
    resolveJsonModule: true,
    noEmit: true,
  };

  if (tsDefaults) {
    tsDefaults.setCompilerOptions(compilerOpts);
    tsDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      diagnosticCodesToIgnore: MONACO_SINGLE_FILE_IGNORED_TS_CODES,
    });
  }
  if (jsDefaults) {
    jsDefaults.setCompilerOptions(compilerOpts);
    jsDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      diagnosticCodesToIgnore: MONACO_SINGLE_FILE_IGNORED_TS_CODES,
    });
  }
}

async function getSandboxRepos(sandboxUuid: string, signal?: AbortSignal): Promise<WorkspaceRepository[]> {
  const cached = sandboxRepoCache.get(sandboxUuid);
  if (cached && Date.now() - cached.fetchedAt < SANDBOX_REPO_CACHE_TTL_MS) {
    return cached.repos;
  }
  try {
    const res = await repositoryRequest<{ repositories?: WorkspaceRepository[] }>(
      sandboxUuid,
      "git/repositories",
      {},
      signal,
    );
    const repos = Array.isArray(res?.repositories) ? res.repositories : [];
    sandboxRepoCache.set(sandboxUuid, { fetchedAt: Date.now(), repos });
    return repos;
  } catch {
    return [];
  }
}

function findEnclosingRepo(
  rawFilePath: string,
  repos: WorkspaceRepository[],
): { repoPath: string; relativeFile: string } | null {
  const clean = rawFilePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const fullPath = clean.startsWith("workspace/") ? `/${clean}` : `/workspace/${clean}`;

  let best: WorkspaceRepository | null = null;
  for (const repo of repos) {
    const repoPath = (repo.path || "").replace(/\/+$/, "");
    if (!repoPath) continue;
    if (fullPath.startsWith(`${repoPath}/`)) {
      if (!best || repoPath.length > best.path.length) {
        best = repo;
      }
    }
  }
  if (!best) return null;
  const repoPath = best.path.replace(/\/+$/, "");
  const relativeFile = fullPath.slice(repoPath.length + 1);
  if (!relativeFile || relativeFile.split("/").includes(".git")) return null;
  return { repoPath, relativeFile };
}

interface UnifiedProblem {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  severity: "error" | "warning" | "info";
  message: string;
  source: string;
  code?: string;
}

interface Props {
  tab: IWorkspaceTab;
}

export const CodeEditorTabView: React.FC<Props> = ({ tab }) => {
  const { t } = useTranslation("workspace");
  const { resolvedTheme } = useTheme();
  const isLight = resolvedTheme === "light";
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const diffEditorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const gitDecorationsRef = useRef<any>(null);
  const pendingJumpRef = useRef<{ line: number; column: number } | null>(null);
  const diffInitialModifiedRef = useRef<string>("");

  const { updateTabContent, markTabSaved, setTabContentLoaded } =
    useWorkspaceTabsStore();
  const { workspaceSandbox: currentSandbox, fetchFileContent, saveFileContent } =
    useSandboxProjectsStore();

  const [isLoading, setIsLoading] = useState(!tab.isContentLoaded);
  const [isSaving, setIsSaving] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [cursorPos, setCursorPos] = useState<{ line: number; column: number }>({
    line: 1,
    column: 1,
  });

  // Git gutter & diff state
  const [headContent, setHeadContent] = useState<string | null>(null);
  const [isGitTrackedOrRepo, setIsGitTrackedOrRepo] = useState(false);
  const [gitChanges, setGitChanges] = useState<GitLineChanges>({
    added: [],
    modified: [],
    deleted: [],
  });
  const [showDiffView, setShowDiffView] = useState(false);
  const [diffInline, setDiffInline] = useState(false);
  const [gitRepoLoc, setGitRepoLoc] = useState<{ uuid: string; repoPath: string; relativeFile: string } | null>(null);
  const [blameEnabled, setBlameEnabled] = useState(false);
  const [blameLoading, setBlameLoading] = useState(false);
  const [blameByLine, setBlameByLine] = useState<Map<number, RepositoryBlameLine>>(() => new Map());

  // Linting / Problems state
  const [externalDiagnostics, setExternalDiagnostics] = useState<EditorDiagnostic[]>([]);
  const [lintTools, setLintTools] = useState<string[]>([]);
  const [isLinting, setIsLinting] = useState(false);
  const [allProblems, setAllProblems] = useState<UnifiedProblem[]>([]);
  const [problemsOpen, setProblemsOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const sandboxUuid = currentSandbox?.uuid;
  const desktopBridge = getDesktopBridge();
  const isLocalFile = Boolean(tab.fileUuid?.startsWith("local:") && desktopBridge?.localFs);
  const localFilePath = isLocalFile
    ? tab.fileUuid!.slice("local:".length)
    : tab.filePath || "";

  const content = tab.content || "";
  const contentRef = useRef(content);
  contentRef.current = content;

  const checkCanUndo = useCallback(() => {
    const model = editorRef.current?.getModel();
    if (model && typeof model.canUndo === "function") {
      setCanUndo(model.canUndo());
    } else {
      setCanUndo(Boolean(tab.isDirty));
    }
  }, [tab.isDirty]);

  useEffect(() => {
    checkCanUndo();
  }, [tab.content, tab.isDirty, checkCanUndo]);

  const handleUndo = () => {
    if (!editorRef.current) return;
    editorRef.current.focus();
    editorRef.current.trigger("toolbar", "undo", null);
    setTimeout(checkCanUndo, 50);
  };

  // Load file content
  useEffect(() => {
    if (!tab.isContentLoaded && isLocalFile && localFilePath && desktopBridge?.localFs) {
      setIsLoading(true);
      desktopBridge.localFs
        .read(localFilePath)
        .then((res) => {
          if (!res.ok) {
            toaster.create({
              title: res.error || t("codeEditor.loadFailed"),
              type: "error",
            });
            setTabContentLoaded(tab.id, "", false);
            return;
          }
          if (res.isBinary) {
            toaster.create({
              title: "Binary file preview is not supported in the text editor.",
              type: "info",
            });
          }
          setTabContentLoaded(tab.id, res.content || "", false);
        })
        .catch((err) => {
          console.error("Failed to load local file content:", err);
          toaster.create({
            title: t("codeEditor.loadFailed"),
            type: "error",
          });
        })
        .finally(() => {
          setIsLoading(false);
        });
    } else if (!tab.isContentLoaded && sandboxUuid && tab.fileUuid) {
      setIsLoading(true);
      fetchFileContent(sandboxUuid, tab.fileUuid)
        .then((loaded) => {
          if (loaded === null) {
            toaster.create({ title: t("codeEditor.loadFailed"), description: tab.filePath, type: "error" });
          }
          setTabContentLoaded(tab.id, loaded || "", false);
        })
        .catch((err) => {
          console.error("Failed to load file content:", err);
          toaster.create({
            title: t("codeEditor.loadFailed"),
            type: "error",
          });
        })
        .finally(() => {
          setIsLoading(false);
        });
    } else if (tab.isContentLoaded) {
      setIsLoading(false);
    }
  }, [tab.id, tab.filePath, tab.fileUuid, tab.isContentLoaded, isLocalFile, localFilePath, desktopBridge, sandboxUuid, fetchFileContent, setTabContentLoaded, t]);

  // Fetch Git HEAD baseline & diff for VS Code-style gutter indicators
  useEffect(() => {
    if (isLoading || !tab.isContentLoaded) return;
    let cancelled = false;
    const controller = new AbortController();

    const loadGitBaseline = async () => {
      if (isLocalFile && localFilePath && desktopBridge?.localGit) {
        try {
          const res = await desktopBridge.localGit.call("git/file-head", {
            filePath: localFilePath,
          });
          if (cancelled) return;
          const data = res?.ok ? (res.data as LocalGitFileHeadResult | undefined) : undefined;
          if (!data?.isGitRepo) {
            setIsGitTrackedOrRepo(false);
            setGitRepoLoc(null);
            setHeadContent(null);
            setGitChanges({ added: [], modified: [], deleted: [] });
            return;
          }
          setIsGitTrackedOrRepo(true);
          if (data.repoRoot && data.relativePath) {
            const dockerPrefix = localFilePath.match(/^(docker:\/\/[^/]+)/)?.[1] || "";
            const canonicalRepoPath =
              dockerPrefix && !data.repoRoot.startsWith("docker://")
                ? `${dockerPrefix}${data.repoRoot.startsWith("/") ? data.repoRoot : `/${data.repoRoot}`}`
                : data.repoRoot;
            setGitRepoLoc({
              uuid: LOCAL_REPOSITORY_UUID,
              repoPath: canonicalRepoPath,
              relativeFile: data.relativePath,
            });
          } else {
            setGitRepoLoc(null);
          }
          if (data.originalContent !== null && data.originalContent !== undefined) {
            setHeadContent(data.originalContent);
            setGitChanges(computeLineChangesFromContents(data.originalContent, contentRef.current));
          } else if (data.diff) {
            setHeadContent(reconstructOriginalFromUnifiedDiff(contentRef.current, data.diff));
            setGitChanges(parseUnifiedDiffToLineChanges(data.diff));
          } else {
            setHeadContent(contentRef.current);
            setGitChanges({ added: [], modified: [], deleted: [] });
          }
        } catch {
          if (!cancelled) {
            setIsGitTrackedOrRepo(false);
            setHeadContent(null);
          }
        }
        return;
      }

      if (sandboxUuid && tab.filePath) {
        try {
          const repos = await getSandboxRepos(sandboxUuid, controller.signal);
          if (cancelled) return;
          const match = findEnclosingRepo(tab.filePath, repos);
          if (!match) {
            setIsGitTrackedOrRepo(false);
            setGitRepoLoc(null);
            setHeadContent(null);
            setGitChanges({ added: [], modified: [], deleted: [] });
            return;
          }
          setGitRepoLoc({
            uuid: sandboxUuid,
            repoPath: match.repoPath,
            relativeFile: match.relativeFile,
          });
          const diffRes = await repositoryRequest<{ diff?: string; truncated?: boolean }>(
            sandboxUuid,
            "git/file-diff",
            { path: match.repoPath, file: match.relativeFile, mode: "all" },
            controller.signal,
          );
          if (cancelled) return;
          setIsGitTrackedOrRepo(true);
          const diffText = diffRes?.diff || "";
          if (!diffText.trim()) {
            setHeadContent(contentRef.current);
            setGitChanges({ added: [], modified: [], deleted: [] });
            return;
          }
          if (diffRes?.truncated) {
            setHeadContent(null);
            setGitChanges(parseUnifiedDiffToLineChanges(diffText));
            return;
          }
          const reconstructed = reconstructOriginalFromUnifiedDiff(contentRef.current, diffText);
          setHeadContent(reconstructed);
          setGitChanges(
            reconstructed !== null
              ? computeLineChangesFromContents(reconstructed, contentRef.current)
              : parseUnifiedDiffToLineChanges(diffText),
          );
        } catch {
          if (!cancelled) {
            setIsGitTrackedOrRepo(false);
            setHeadContent(null);
          }
        }
      }
    };

    void loadGitBaseline();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isLoading, tab.isContentLoaded, tab.filePath, isLocalFile, localFilePath, desktopBridge, sandboxUuid, refreshTick]);

  // Load per-line Git Blame when user toggles Blame on
  useEffect(() => {
    if (!blameEnabled || !gitRepoLoc) {
      setBlameLoading(false);
      return;
    }
    const controller = new AbortController();
    setBlameLoading(true);
    repositoryRequest<RepositoryBlameResponse>(
      gitRepoLoc.uuid,
      "git/blame",
      { path: gitRepoLoc.repoPath, file: gitRepoLoc.relativeFile },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        const map = new Map<number, RepositoryBlameLine>();
        for (const entry of res?.lines || []) {
          map.set(entry.line, entry);
        }
        setBlameByLine(map);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBlameByLine(new Map());
      })
      .finally(() => {
        if (!controller.signal.aborted) setBlameLoading(false);
      });
    return () => controller.abort();
  }, [blameEnabled, gitRepoLoc, refreshTick]);

  const activeLineBlame = blameEnabled ? blameByLine.get(cursorPos.line) || null : null;

  // Recompute Git gutter markers live as the user edits against HEAD content
  useEffect(() => {
    if (!isGitTrackedOrRepo || headContent === null) return;
    const timer = setTimeout(() => {
      setGitChanges(computeLineChangesFromContents(headContent, content));
    }, 120);
    return () => clearTimeout(timer);
  }, [isGitTrackedOrRepo, headContent, content]);

  // Run project linter (ESLint / tsc / Ruff / ShellCheck) on load & save
  useEffect(() => {
    if (isLoading || !tab.isContentLoaded) return;
    let cancelled = false;
    const controller = new AbortController();

    const runLinter = async () => {
      if (isLocalFile && localFilePath && desktopBridge?.localFs?.lintFile) {
        setIsLinting(true);
        try {
          const res = await desktopBridge.localFs.lintFile(localFilePath);
          if (cancelled) return;
          if (res?.ok) {
            setExternalDiagnostics(Array.isArray(res.diagnostics) ? res.diagnostics : []);
            setLintTools(Array.isArray(res.tools) ? res.tools : []);
          }
        } catch {
          // non-fatal
        } finally {
          if (!cancelled) setIsLinting(false);
        }
        return;
      }

      if (sandboxUuid && tab.filePath) {
        setIsLinting(true);
        try {
          const { data } = await authedAxios.get<{
            ok?: boolean;
            diagnostics?: EditorDiagnostic[];
            tools?: string[];
          }>(`${API_BASE}/sandbox/sandboxes/${sandboxUuid}/editor/lint/`, {
            params: { file: tab.filePath },
            signal: controller.signal,
          });
          if (cancelled) return;
          if (data?.ok) {
            setExternalDiagnostics(Array.isArray(data.diagnostics) ? data.diagnostics : []);
            setLintTools(Array.isArray(data.tools) ? data.tools : []);
          }
        } catch {
          // Gracefully ignore if backend does not expose editor/lint yet
          if (!cancelled) {
            setExternalDiagnostics([]);
            setLintTools([]);
          }
        } finally {
          if (!cancelled) setIsLinting(false);
        }
      }
    };

    void runLinter();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isLoading, tab.isContentLoaded, tab.filePath, isLocalFile, localFilePath, desktopBridge, sandboxUuid, refreshTick]);

  // Sync external linter diagnostics into Monaco markers
  const syncExternalMarkers = useCallback(() => {
    const monaco = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (!monaco || !model) return;
    const markers = externalDiagnostics.map((d) => ({
      startLineNumber: d.startLine,
      startColumn: d.startColumn,
      endLineNumber: d.endLine,
      endColumn: d.endColumn,
      message: d.code ? `${d.message} (${d.code})` : d.message,
      severity:
        d.severity === "error"
          ? monaco.MarkerSeverity.Error
          : d.severity === "info"
            ? monaco.MarkerSeverity.Info
            : monaco.MarkerSeverity.Warning,
      source: d.source,
      code: d.code,
    }));
    monaco.editor.setModelMarkers(model, "neuronrunner-lint", markers);
  }, [externalDiagnostics]);

  useEffect(() => {
    syncExternalMarkers();
  }, [syncExternalMarkers, showDiffView]);

  // Collect all Monaco markers (built-in + external project linters) for status bar & Problems panel
  const refreshProblemsFromModel = useCallback(() => {
    const monaco = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (!monaco || !model) return;
    const raw = monaco.editor.getModelMarkers({ resource: model.uri }) as Array<{
      startLineNumber: number;
      startColumn: number;
      endLineNumber: number;
      endColumn: number;
      severity: number;
      message: string;
      source?: string;
      owner?: string;
      code?: string | { value: string };
    }>;

    const mapped: UnifiedProblem[] = raw
      .map((m) => {
        const codeStr =
          typeof m.code === "string"
            ? m.code
            : m.code && typeof m.code === "object"
              ? String(m.code.value || "")
              : undefined;
        return {
          startLine: m.startLineNumber,
          startColumn: m.startColumn,
          endLine: m.endLineNumber,
          endColumn: m.endColumn,
          severity: (
            m.severity >= monaco.MarkerSeverity.Error
              ? "error"
              : m.severity >= monaco.MarkerSeverity.Warning
                ? "warning"
                : "info"
          ) as "error" | "warning" | "info",
          message: m.message,
          source: m.source || m.owner || "editor",
          code: codeStr || undefined,
        };
      })
      .sort((a, b) => {
        const sevRank = (s: UnifiedProblem["severity"]) => (s === "error" ? 0 : s === "warning" ? 1 : 2);
        return sevRank(a.severity) - sevRank(b.severity) || a.startLine - b.startLine || a.startColumn - b.startColumn;
      });
    setAllProblems(mapped);
  }, []);

  // Apply VS Code-style Git gutter bars & overview ruler marks
  const applyGitDecorations = useCallback(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;

    const lineCount = model.getLineCount();
    const decorations: any[] = [];

    for (const line of gitChanges.added) {
      if (line < 1 || line > lineCount) continue;
      decorations.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: "nr-git-gutter-added",
          overviewRuler: {
            color: "#22c55e",
            position: monaco.editor.OverviewRulerLane.Left,
          },
        },
      });
    }

    for (const line of gitChanges.modified) {
      if (line < 1 || line > lineCount) continue;
      decorations.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: "nr-git-gutter-modified",
          overviewRuler: {
            color: "#3b82f6",
            position: monaco.editor.OverviewRulerLane.Left,
          },
        },
      });
    }

    for (const line of gitChanges.deleted) {
      const clamped = Math.min(Math.max(1, line), lineCount);
      decorations.push({
        range: new monaco.Range(clamped, 1, clamped, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: "nr-git-gutter-deleted",
          overviewRuler: {
            color: "#ef4444",
            position: monaco.editor.OverviewRulerLane.Left,
          },
        },
      });
    }

    if (typeof editor.createDecorationsCollection === "function") {
      if (!gitDecorationsRef.current) {
        gitDecorationsRef.current = editor.createDecorationsCollection(decorations);
      } else {
        gitDecorationsRef.current.set(decorations);
      }
    }
  }, [gitChanges]);

  useEffect(() => {
    applyGitDecorations();
  }, [applyGitDecorations, showDiffView]);

  const jumpToProblem = (problem: UnifiedProblem) => {
    if (showDiffView) {
      pendingJumpRef.current = { line: problem.startLine, column: problem.startColumn };
      setShowDiffView(false);
      return;
    }
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) {
      pendingJumpRef.current = { line: problem.startLine, column: problem.startColumn };
      return;
    }
    const pos = model.validatePosition({
      lineNumber: problem.startLine,
      column: problem.startColumn,
    });
    editor.setPosition(pos);
    editor.revealLineInCenter(pos.lineNumber);
    editor.focus();
  };

  // Safely reset DiffEditor models before unmount so Monaco never throws
  // "TextModel got disposed before DiffEditorWidget model got reset".
  useEffect(() => {
    if (!showDiffView) return;
    return () => {
      try {
        diffEditorRef.current?.setModel(null);
      } catch {
        // ignore if already disposed
      }
      diffEditorRef.current = null;
    };
  }, [showDiffView]);

  const handleEditorChange = (value?: string) => {
    updateTabContent(tab.id, value || "");
    setTimeout(checkCanUndo, 0);
  };

  const handleBeforeMount = (monaco: any) => {
    monacoRef.current = monaco;
    configureMonacoOnce(monaco);
  };

  const handleSave = useCallback(async () => {
    if (isSaving) return;
    if (isLocalFile && localFilePath && desktopBridge?.localFs) {
      setIsSaving(true);
      try {
        const res = await desktopBridge.localFs.write(localFilePath, tab.content || "");
        if (res.ok) {
          markTabSaved(tab.id);
          setRefreshTick((n) => n + 1);
          toaster.create({
            title: t("codeEditor.fileSaved"),
            description: tab.title,
            type: "success",
          });
        } else {
          toaster.create({
            title: res.error || t("codeEditor.saveFailed"),
            type: "error",
          });
        }
      } catch {
        toaster.create({
          title: t("codeEditor.saveFailed"),
          type: "error",
        });
      } finally {
        setIsSaving(false);
      }
      return;
    }
    if (!sandboxUuid || !tab.fileUuid) return;
    setIsSaving(true);
    try {
      const nextContent = tab.content || "";
      const ok = await saveFileContent(sandboxUuid, tab.fileUuid, nextContent);
      if (ok) {
        markTabSaved(tab.id);
        setRefreshTick((n) => n + 1);
        toaster.create({
          title: t("codeEditor.fileSaved"),
          description: tab.title,
          type: "success",
        });
      }
    } catch {
      toaster.create({
        title: t("codeEditor.saveFailed"),
        type: "error",
      });
    } finally {
      setIsSaving(false);
    }
  }, [
    isSaving,
    isLocalFile,
    localFilePath,
    desktopBridge,
    tab.content,
    tab.id,
    tab.title,
    tab.fileUuid,
    markTabSaved,
    sandboxUuid,
    saveFileContent,
    t,
  ]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "z" &&
        !e.shiftKey
      ) {
        if (editorRef.current && !editorRef.current.hasTextFocus?.()) {
          e.preventDefault();
          editorRef.current.focus();
          editorRef.current.trigger("keyboard", "undo", null);
          setTimeout(checkCanUndo, 50);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleSave, checkCanUndo]);

  const language = getLanguageFromPath(tab.filePath || tab.title);
  const modelPath = tab.filePath
    ? (tab.filePath.startsWith("/") ? tab.filePath : `/${tab.filePath}`)
    : `/${tab.id}`;

  const errorCount = useMemo(
    () => allProblems.filter((p) => p.severity === "error").length,
    [allProblems],
  );
  const warningCount = useMemo(
    () => allProblems.filter((p) => p.severity === "warning").length,
    [allProblems],
  );
  const totalGitChangeCount =
    gitChanges.added.length + gitChanges.modified.length + gitChanges.deleted.length;
  const canShowDiff = isGitTrackedOrRepo && headContent !== null && totalGitChangeCount > 0;

  const editorOptions = useMemo(
    () => ({
      fontFamily: EDITOR_FONT_FAMILY,
      fontSize: 13.5,
      lineHeight: 22,
      fontLigatures: true,
      fontWeight: "400",
      letterSpacing: 0,
      minimap: {
        enabled: true,
        renderCharacters: false,
        maxColumn: 90,
        scale: 1,
      },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: "smooth" as const,
      cursorSmoothCaretAnimation: "on" as const,
      wordWrap: "on" as const,
      lineNumbers: "on" as const,
      lineDecorationsWidth: 14,
      glyphMargin: false,
      folding: true,
      foldingHighlight: true,
      bracketPairColorization: { enabled: true },
      guides: {
        indentation: true,
        bracketPairs: "active" as const,
        highlightActiveIndentation: true,
      },
      renderLineHighlight: "all" as const,
      renderWhitespace: "selection" as const,
      occurrencesHighlight: "singleFile" as const,
      roundedSelection: true,
      stickyScroll: { enabled: true },
      automaticLayout: true,
      tabSize: 2,
      padding: { top: 10, bottom: 10 },
    }),
    [],
  );

  if (isLoading) {
    return (
      <div className={cn("flex flex-1 h-full min-h-[300px] items-center justify-center bg-background")}>
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-zinc-400 border-t-transparent" />
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col w-full h-full min-h-0 bg-background")}>
      {/* Editor Sub-Header / Breadcrumb & Action Bar */}
      <div
        className={cn(
          "flex h-[34px] px-3 items-center justify-between gap-2 text-xs border-b shrink-0 bg-background border-border/40"
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <LuFileCode2 className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span className="truncate font-mono text-[12px] font-medium text-foreground/90" title={tab.filePath || tab.title}>
            {tab.filePath || tab.title}
          </span>
          {totalGitChangeCount > 0 && (
            <span
              className="hidden sm:inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10.5px]"
              title="Git changes vs HEAD"
            >
              {gitChanges.added.length > 0 && (
                <span className="text-emerald-500">+{gitChanges.added.length}</span>
              )}
              {gitChanges.modified.length > 0 && (
                <span className="text-blue-400">~{gitChanges.modified.length}</span>
              )}
              {gitChanges.deleted.length > 0 && (
                <span className="text-red-400">-{gitChanges.deleted.length}</span>
              )}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {tab.isDirty && (
            <span className="hidden md:inline text-amber-500 text-[11px] font-medium mr-1">
              {t("codeEditor.unsavedChanges")}
            </span>
          )}

          {gitRepoLoc && !showDiffView && (
            <Button
              size="xs"
              variant={blameEnabled ? "secondary" : "outline"}
              onClick={() => setBlameEnabled((v) => !v)}
              className="h-[24px] px-2 text-[11px] gap-1"
              title="Toggle inline Git Blame for current line"
            >
              <LuGitCommitHorizontal className="h-3 w-3" />
              <span>Blame</span>
            </Button>
          )}

          {canShowDiff && (
            <Button
              size="xs"
              variant={showDiffView ? "secondary" : "outline"}
              onClick={() => {
                setShowDiffView((prev) => {
                  if (!prev) {
                    diffInitialModifiedRef.current = contentRef.current;
                  }
                  return !prev;
                });
              }}
              className="h-[24px] px-2 text-[11px] gap-1"
              title="Toggle Git Diff against HEAD"
            >
              <LuGitCompareArrows className="h-3 w-3" />
              <span>{showDiffView ? "Code" : "Diff"}</span>
            </Button>
          )}

          {showDiffView && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setDiffInline((v) => !v)}
              className="h-[24px] px-2 text-[11px] text-muted-foreground"
              title="Switch between side-by-side and inline diff"
            >
              {diffInline ? "Side-by-side" : "Inline"}
            </Button>
          )}

          <Button
            size="xs"
            variant="outline"
            onClick={handleUndo}
            disabled={!canUndo || showDiffView}
            className="h-[24px] px-2 text-xs gap-1"
            title={t("codeEditor.undoTitle")}
          >
            <LuUndo2 className="h-3 w-3" />
            {t("codeEditor.undo")}
          </Button>

          <Button
            size="xs"
            variant={tab.isDirty ? "default" : "outline"}
            onClick={handleSave}
            disabled={isSaving || !tab.isDirty}
            className="h-[24px] px-2.5 text-xs gap-1.5"
          >
            {isSaving ? (
              <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
            ) : (
              <>
                <LuSave className="h-3 w-3" />
                {t("common.save")}
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Inline Git Blame bar for active line */}
      {blameEnabled && !showDiffView && (
        <div className="flex items-center gap-2 border-b border-border/40 bg-muted/25 px-3 py-1 text-[11px] text-muted-foreground shrink-0">
          <LuGitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <span className="font-mono text-[10px] text-foreground/70 shrink-0">L{cursorPos.line}</span>
          {blameLoading ? (
            <span>Loading git blame…</span>
          ) : activeLineBlame ? (
            <>
              <span className="font-medium text-foreground truncate max-w-[140px]">
                {activeLineBlame.author || "Uncommitted"}
              </span>
              {activeLineBlame.date && (
                <span className="shrink-0 text-[10px] opacity-80">
                  {new Date(activeLineBlame.date).toLocaleDateString()}
                </span>
              )}
              <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[9.5px] text-foreground/80">
                {activeLineBlame.hash.slice(0, 7)}
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground/85" title={activeLineBlame.summary}>
                {activeLineBlame.summary || "Not committed yet"}
              </span>
            </>
          ) : (
            <span>Not committed yet (untracked or unsaved line)</span>
          )}
        </div>
      )}

      {/* Monaco Editor / DiffEditor Container */}
      <div className="flex-1 w-full min-h-0 relative bg-background">
        {showDiffView && headContent !== null ? (
          <DiffEditor
            height="100%"
            language={language}
            original={headContent}
            modified={diffInitialModifiedRef.current}
            keepCurrentOriginalModel
            keepCurrentModifiedModel
            theme={isLight ? "neuronrunner-light" : "neuronrunner-dark"}
            beforeMount={handleBeforeMount}
            onMount={(diffEditor, monaco) => {
              diffEditorRef.current = diffEditor;
              monacoRef.current = monaco;
              const modifiedEditor = diffEditor.getModifiedEditor();
              const model = modifiedEditor.getModel();
              if (model) {
                if (model.getValue() !== contentRef.current) {
                  model.setValue(contentRef.current);
                }
                const sub = model.onDidChangeContent(() => {
                  const next = model.getValue();
                  diffInitialModifiedRef.current = next;
                  updateTabContent(tab.id, next);
                });
                diffEditor.onDidDispose(() => sub.dispose());
              }
              if (!fontsRemeasured && typeof document !== "undefined" && document.fonts?.ready) {
                fontsRemeasured = true;
                void document.fonts.ready.then(() => monaco.editor.remeasureFonts());
              }
            }}
            options={{
              ...editorOptions,
              readOnly: false,
              renderSideBySide: !diffInline,
              originalEditable: false,
              ignoreTrimWhitespace: false,
            }}
          />
        ) : (
          <Editor
            height="100%"
            path={modelPath}
            language={language}
            value={content}
            theme={isLight ? "neuronrunner-light" : "neuronrunner-dark"}
            beforeMount={handleBeforeMount}
            loading={
              <div className="flex flex-1 h-full w-full items-center justify-center bg-background">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-zinc-400 border-t-transparent" />
              </div>
            }
            onChange={handleEditorChange}
            onMount={(editor, monaco) => {
              editorRef.current = editor;
              monacoRef.current = monaco;
              gitDecorationsRef.current = null;
              if (pendingJumpRef.current) {
                const target = pendingJumpRef.current;
                pendingJumpRef.current = null;
                const m = editor.getModel();
                if (m) {
                  const pos = m.validatePosition({
                    lineNumber: target.line,
                    column: target.column,
                  });
                  editor.setPosition(pos);
                  editor.revealLineInCenter(pos.lineNumber);
                  editor.focus();
                }
              }

              if (!fontsRemeasured && typeof document !== "undefined" && document.fonts?.ready) {
                fontsRemeasured = true;
                void document.fonts.ready.then(() => {
                  try {
                    monaco.editor.remeasureFonts();
                  } catch {
                    // ignore
                  }
                });
              }

              const posSub = editor.onDidChangeCursorPosition(
                (ev: { position: { lineNumber: number; column: number } }) => {
                  setCursorPos({
                    line: ev.position.lineNumber,
                    column: ev.position.column,
                  });
                },
              );

              const markerSub = monaco.editor.onDidChangeMarkers((uris: any[]) => {
                const currentUri = editor.getModel()?.uri?.toString();
                if (!currentUri || uris.some((u) => u.toString() === currentUri)) {
                  refreshProblemsFromModel();
                }
              });

              const model = editor.getModel();
              let contentSub: { dispose: () => void } | null = null;
              if (model) {
                if (typeof model.canUndo === "function") {
                  setCanUndo(model.canUndo());
                }
                contentSub = model.onDidChangeContent(() => {
                  if (typeof model.canUndo === "function") {
                    setCanUndo(model.canUndo());
                  }
                });
              }

              editor.onDidDispose(() => {
                posSub.dispose();
                markerSub.dispose();
                contentSub?.dispose();
                gitDecorationsRef.current = null;
                try {
                  if (model && !model.isDisposed?.()) {
                    monaco.editor.setModelMarkers(model, "neuronrunner-lint", []);
                  }
                } catch {
                  // ignore
                }
              });

              syncExternalMarkers();
              applyGitDecorations();
              refreshProblemsFromModel();
              checkCanUndo();
            }}
            options={editorOptions}
          />
        )}
      </div>

      {/* Collapsible VS Code-style Problems Panel */}
      {problemsOpen && (
        <div
          data-testid="editor-problems-panel"
          className="flex max-h-44 min-h-[110px] shrink-0 flex-col border-t border-border/60 bg-background/95"
        >
          <div className="flex h-7 shrink-0 items-center justify-between border-b border-border/40 px-3 text-[11px]">
            <div className="flex items-center gap-2 font-medium text-foreground">
              <span>Problems</span>
              <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {allProblems.length}
              </span>
              {lintTools.length > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  ({lintTools.join(", ")})
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setRefreshTick((n) => n + 1)}
                disabled={isLinting}
                title="Re-run linter & git diff"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <LuRefreshCw className={cn("h-3 w-3", isLinting && "animate-spin")} />
              </button>
              <button
                type="button"
                onClick={() => setProblemsOpen(false)}
                aria-label="Close problems panel"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <LuX className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1 font-mono text-[11.5px]">
            {allProblems.length === 0 ? (
              <div className="px-2.5 py-3 text-xs font-sans text-muted-foreground">
                {isLinting
                  ? "Running project linter…"
                  : "No problems have been detected in this file."}
              </div>
            ) : (
              allProblems.map((p, idx) => (
                <button
                  key={`${p.source}:${p.startLine}:${p.startColumn}:${idx}`}
                  type="button"
                  onClick={() => jumpToProblem(p)}
                  className="flex w-full items-start gap-2 rounded px-2 py-1 text-left hover:bg-muted/60 transition-colors"
                >
                  {p.severity === "error" ? (
                    <LuCircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
                  ) : p.severity === "warning" ? (
                    <LuTriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : (
                    <LuInfo className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-400" />
                  )}
                  <span className="min-w-0 flex-1 break-words text-foreground/90">
                    {p.message}
                  </span>
                  <span className="shrink-0 text-[10.5px] text-muted-foreground">
                    {p.source}
                    {p.code ? `(${p.code})` : ""}
                  </span>
                  <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                    [{p.startLine}, {p.startColumn}]
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* VS Code-style Bottom Editor Status Bar */}
      <div
        data-testid="editor-status-bar"
        className="flex h-[24px] shrink-0 items-center justify-between gap-3 border-t border-border/50 bg-muted/20 px-3 text-[11px] text-muted-foreground select-none"
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => setProblemsOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded px-1 py-0.5 hover:bg-muted/70 hover:text-foreground transition-colors"
            title="Toggle Problems panel"
          >
            <span className={cn("inline-flex items-center gap-1 tabular-nums", errorCount > 0 && "text-red-400")}>
              <LuCircleAlert className="h-3 w-3" />
              {errorCount}
            </span>
            <span className={cn("inline-flex items-center gap-1 tabular-nums", warningCount > 0 && "text-amber-400")}>
              <LuTriangleAlert className="h-3 w-3" />
              {warningCount}
            </span>
            {problemsOpen ? (
              <LuChevronDown className="h-3 w-3 opacity-60" />
            ) : (
              <LuChevronUp className="h-3 w-3 opacity-60" />
            )}
          </button>

          {isLinting ? (
            <span className="inline-flex items-center gap-1 text-[10.5px] text-muted-foreground">
              <LuLoader className="h-3 w-3 animate-spin" />
              <span>Linting…</span>
            </span>
          ) : lintTools.length > 0 ? (
            <span className="hidden sm:inline truncate font-mono text-[10.5px] opacity-80">
              {lintTools.join(" · ")}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-3 font-mono text-[10.5px]">
          <span className="tabular-nums">
            Ln {cursorPos.line}, Col {cursorPos.column}
          </span>
          <span className="hidden sm:inline">Spaces: 2</span>
          <span className="hidden md:inline">UTF-8</span>
          <span className="capitalize">{language}</span>
        </div>
      </div>
    </div>
  );
};

export default CodeEditorTabView;
