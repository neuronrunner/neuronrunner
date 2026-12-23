import { env } from "@/lib/env";
import { authedAxios } from "@/lib/axios";

const API_BASE = env.API_URL || "";
export const LOCAL_REPOSITORY_UUID = "__local__";

async function callLocalGit<T>(endpoint: string, params: Record<string, unknown> = {}): Promise<T> {
  const bridge =
    typeof window !== "undefined" && (window as any).nrDesktop?.localGit
      ? (window as any).nrDesktop.localGit
      : null;
  if (!bridge) {
    throw { response: { data: { error: "Local Git bridge is unavailable.", code: "repository_unavailable" } } };
  }
  const res = await bridge.call(endpoint, params);
  if (!res?.ok) {
    throw {
      response: {
        data: {
          error: res?.error || "Local Git operation failed.",
          code: res?.code,
        },
      },
    };
  }
  return res.data as T;
}
export interface WorkspaceRepository {
  path: string;
  name: string;
  github_repository: string | null;
  remote_url: string | null;
}
export interface RepositoryChange {
  path: string;
  previous_path: string | null;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
  staged: boolean;
  index_status: string;
  worktree_status: string;
}
export interface RepositoryBranch {
  name: string;
  remote: boolean;
}
export interface RepositoryStatus extends WorkspaceRepository {
  branch: string;
  branches: RepositoryBranch[];
  head_commit: string;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  files: RepositoryChange[];
  history: { hash: string; subject: string; author: string; date: string }[];
  history_has_next: boolean;
  history_next_offset: number | null;
  total_commits?: number;
}
export interface RepositoryHistory {
  history: RepositoryStatus["history"];
  head_commit: string;
  has_next: boolean;
  next_offset: number | null;
  total_commits?: number;
}
export interface PullRequest {
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged" | "draft";
  draft?: boolean;
  author: string;
  author_avatar?: string;
  created_at?: string;
  updated_at: string;
  closed_at?: string | null;
  merged_at?: string | null;
  head: string;
  head_sha?: string;
  base: string;
  base_sha?: string;
  body: string;
  labels?: IssueLabel[];
  assignees?: IssueAssignee[];
  comments?: number;
}
export interface PullRequestStatusSummary {
  checks: "success" | "failure" | "pending" | null;
  review: "approved" | "changes_requested" | "review_required" | null;
  conflicts: boolean | null;
}
export interface PullRequestStatusesResponse {
  repository: string | null;
  statuses: Record<string, PullRequestStatusSummary>;
}
export interface PullRequestsResponse {
  repository: string | null;
  pull_requests: PullRequest[];
  has_next: boolean;
}
export interface PullRequestDetailData extends PullRequest {
  requested_reviewers?: IssueAssignee[];
  milestone?: IssueMilestone | null;
  commits_count?: number;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  comments_count?: number;
  review_comments_count?: number;
  mergeable?: boolean | null;
  mergeable_state?: string;
}
export interface PullRequestDetailResponse {
  repository: string | null;
  pull_request: PullRequestDetailData;
}
export interface PullRequestFile {
  sha: string;
  filename: string;
  status: "added" | "removed" | "modified" | "renamed" | string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  previous_filename?: string;
}
export interface PullRequestFilesResponse {
  repository: string | null;
  pull_number: number;
  files: PullRequestFile[];
}
export interface PullRequestCommit {
  sha: string;
  short_sha: string;
  message: string;
  author_name: string;
  author_login: string;
  author_avatar?: string;
  date: string;
  url: string;
}
export interface PullRequestCommitsResponse {
  repository: string | null;
  pull_number: number;
  commits: PullRequestCommit[];
}
export interface PullRequestComment {
  id: number;
  url: string;
  author: string;
  author_avatar?: string;
  created_at: string;
  updated_at?: string;
  body: string;
  type?: "issue_comment" | "review_comment";
  path?: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  diff_hunk?: string;
  in_reply_to_id?: number;
}
export interface PullRequestCommentsResponse {
  repository: string | null;
  pull_number: number;
  comments: PullRequestComment[];
}
export interface PullRequestReview {
  id: number;
  author: string;
  author_avatar?: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | string;
  body: string;
  submitted_at?: string;
  commit_id?: string;
  url?: string;
}
export interface PullRequestReviewsResponse {
  repository: string | null;
  pull_number: number;
  reviews: PullRequestReview[];
}
export interface PullRequestCheck {
  id: number;
  name: string;
  status: "completed" | "in_progress" | "queued" | string;
  conclusion?: "success" | "failure" | "neutral" | "cancelled" | "timed_out" | "action_required" | string | null;
  url?: string;
  started_at?: string;
  completed_at?: string;
  summary?: string;
}
export interface PullRequestChecksResponse {
  repository: string | null;
  pull_number: number;
  head_sha?: string;
  total_count: number;
  checks: PullRequestCheck[];
}
export interface PullRequestCheckAnnotation {
  path: string;
  start_line?: number;
  end_line?: number;
  level: string;
  title: string;
  message: string;
}
export interface PullRequestCheckDetailResponse {
  repository: string;
  pull_number: number;
  check_id: number;
  name: string;
  status: string;
  conclusion?: string | null;
  output: {
    title: string;
    summary: string;
    text: string;
  };
  annotations: PullRequestCheckAnnotation[];
  logs: string;
  logs_truncated: boolean;
}
export interface RepositoryGithubMetadataResponse {
  repository: string | null;
  default_branch: string;
  branches: string[];
  labels: IssueLabel[];
  collaborators: IssueAssignee[];
}
export interface PullRequestMergeResponse {
  repository: string;
  merged: boolean;
  sha: string;
  message: string;
  branch_deleted: boolean;
  closed_issues?: number[];
}
export interface IssueLabel {
  name: string;
  color: string;
  description?: string;
}
export interface IssueAssignee {
  login: string;
  avatar_url: string;
}
export interface IssueMilestone {
  title: string;
  state?: string;
  due_on?: string | null;
}
export async function repositoryRequest<T>(uuid: string, endpoint: string, params: Record<string, string | number> = {}, signal?: AbortSignal): Promise<T> {
  if (uuid === LOCAL_REPOSITORY_UUID) {
    return callLocalGit<T>(endpoint, params);
  }
  const { data } = await authedAxios.get<T>(`${API_BASE}/sandbox/sandboxes/${uuid}/${endpoint}/`, { params, signal });
  return data;
}
export function repositoryError(error: unknown): string {
  const data = (error as { response?: { data?: { error?: string; detail?: string } } })?.response?.data;
  return data?.error || data?.detail || "Could not load repository data. Try again.";
}
export function repositoryUnavailable(error: unknown): boolean {
  return (error as { response?: { data?: { code?: string } } })?.response?.data?.code === "repository_unavailable";
}
export function isNoActiveVM(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") {
    return error.toLowerCase().includes("virtual machine") || error.toLowerCase().includes("no active vm");
  }
  const err = error as { response?: { status?: number; data?: { code?: string; error?: string } } };
  return (
    err?.response?.status === 412 ||
    err?.response?.data?.code === "no_active_vm" ||
    Boolean(err?.response?.data?.error?.toLowerCase().includes("virtual machine"))
  );
}
export async function repositoryMutation<T>(uuid: string, endpoint: string, data: Record<string, unknown>): Promise<T> {
  if (uuid === LOCAL_REPOSITORY_UUID) {
    return callLocalGit<T>(endpoint, data);
  }
  const response = await authedAxios.post<T>(`${API_BASE}/sandbox/sandboxes/${uuid}/${endpoint}/`, data);
  return response.data;
}

export async function repositoryPatch<T>(uuid: string, endpoint: string, data: Record<string, unknown>): Promise<T> {
  const response = await authedAxios.patch<T>(`${API_BASE}/sandbox/sandboxes/${uuid}/${endpoint}/`, data);
  return response.data;
}

export async function repositoryDelete(uuid: string, endpoint: string, params: Record<string, string | number> = {}): Promise<void> {
  await authedAxios.delete(`${API_BASE}/sandbox/sandboxes/${uuid}/${endpoint}/`, { params });
}

export function createPullRequest(
  uuid: string,
  input: { path: string; title: string; head: string; base?: string; body?: string; draft?: boolean }
): Promise<{ repository: string; pull_request: PullRequest }> {
  return repositoryMutation(uuid, "github/pull-requests", input);
}

export function updatePullRequest(
  uuid: string,
  pullNumber: number,
  input: { path: string; title?: string; body?: string; state?: "open" | "closed"; base?: string; draft?: boolean }
): Promise<PullRequestDetailResponse> {
  return repositoryPatch(uuid, `github/pull-requests/${pullNumber}`, input);
}

export function mergePullRequest(
  uuid: string,
  pullNumber: number,
  input: {
    path: string;
    merge_method: "merge" | "squash" | "rebase";
    commit_title?: string;
    commit_message?: string;
    sha?: string;
    delete_branch?: boolean;
    head?: string;
    base?: string;
  }
): Promise<PullRequestMergeResponse> {
  return repositoryMutation(uuid, `github/pull-requests/${pullNumber}/merge`, input);
}

export function addPullRequestComment(
  uuid: string,
  pullNumber: number,
  input: {
    path: string;
    body: string;
    file_path?: string;
    line?: number;
    side?: "LEFT" | "RIGHT";
    commit_id?: string;
    in_reply_to?: number;
  }
): Promise<{ repository: string; comment: PullRequestComment }> {
  const payload: Record<string, unknown> = {
    body: input.body,
  };
  if (input.file_path) payload.path = input.file_path;
  if (input.line) payload.line = input.line;
  if (input.side) payload.side = input.side;
  if (input.commit_id) payload.commit_id = input.commit_id;
  if (input.in_reply_to) payload.in_reply_to = input.in_reply_to;
  return authedAxios
    .post<{ repository: string; comment: PullRequestComment }>(
      `${API_BASE}/sandbox/sandboxes/${uuid}/github/pull-requests/${pullNumber}/comments/`,
      payload,
      { params: { path: input.path } }
    )
    .then((r) => r.data);
}

export function updatePullRequestComment(
  uuid: string,
  pullNumber: number,
  commentId: number,
  input: { path: string; body: string; type?: "issue_comment" | "review_comment" }
): Promise<{ repository: string; comment: PullRequestComment }> {
  return authedAxios
    .patch<{ repository: string; comment: PullRequestComment }>(
      `${API_BASE}/sandbox/sandboxes/${uuid}/github/pull-requests/${pullNumber}/comments/${commentId}/`,
      { body: input.body, type: input.type || "issue_comment" },
      { params: { path: input.path } }
    )
    .then((r) => r.data);
}

export function deletePullRequestComment(
  uuid: string,
  pullNumber: number,
  commentId: number,
  input: { path: string; type?: "issue_comment" | "review_comment" }
): Promise<void> {
  return repositoryDelete(uuid, `github/pull-requests/${pullNumber}/comments/${commentId}`, {
    path: input.path,
    type: input.type || "issue_comment",
  });
}

export function listPullRequestStatuses(
  uuid: string,
  repoPath: string,
  numbers: number[],
  signal?: AbortSignal
): Promise<PullRequestStatusesResponse> {
  return repositoryRequest(uuid, "github/pull-requests/statuses", { path: repoPath, numbers: numbers.join(",") }, signal);
}

export function listPullRequestReviews(
  uuid: string,
  pullNumber: number,
  repoPath: string,
  signal?: AbortSignal
): Promise<PullRequestReviewsResponse> {
  return repositoryRequest(uuid, `github/pull-requests/${pullNumber}/reviews`, { path: repoPath }, signal);
}

export function submitPullRequestReview(
  uuid: string,
  pullNumber: number,
  input: {
    path: string;
    event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
    body?: string;
    commit_id?: string;
  }
): Promise<{ repository: string; review: PullRequestReview }> {
  return repositoryMutation(uuid, `github/pull-requests/${pullNumber}/reviews`, input);
}

export function getGithubRepositoryMetadata(
  uuid: string,
  repoPath: string,
  signal?: AbortSignal
): Promise<RepositoryGithubMetadataResponse> {
  return repositoryRequest(uuid, "github/repository-metadata", { path: repoPath }, signal);
}

export function updatePullRequestMetadata(
  uuid: string,
  pullNumber: number,
  input: {
    path: string;
    labels?: string[];
    assignees?: string[];
    add_reviewers?: string[];
    remove_reviewers?: string[];
  }
): Promise<PullRequestDetailResponse> {
  return repositoryMutation(uuid, `github/pull-requests/${pullNumber}/metadata`, input);
}

export function getPullRequestCheckDetail(
  uuid: string,
  pullNumber: number,
  checkId: number,
  repoPath: string,
  signal?: AbortSignal
): Promise<PullRequestCheckDetailResponse> {
  return repositoryRequest(uuid, `github/pull-requests/${pullNumber}/checks/${checkId}`, { path: repoPath }, signal);
}

export function rerunPullRequestCheck(
  uuid: string,
  pullNumber: number,
  checkId: number,
  repoPath: string
): Promise<{ repository: string; check_id: number; rerun_requested: boolean }> {
  return repositoryMutation(uuid, `github/pull-requests/${pullNumber}/checks/${checkId}`, { path: repoPath });
}

/** The checkout one chat works in: its worktree, or the project folder. */
export interface ChatCheckout extends RepositoryStatus {
  worktree_path: string;
}

export interface ProjectWorktree {
  path: string;
  name: string;
  branch: string;
  head: string;
  is_main: boolean;
  dirty_count: number;
  locked?: boolean;
  prunable?: boolean;
  conversation_count?: number;
}

export interface ProjectWorktreesResponse {
  worktrees: ProjectWorktree[];
  branches: RepositoryBranch[];
  repository_path: string;
  offline?: boolean;
  created?: ProjectWorktree | null;
}

export async function chatCheckoutRequest(uuid: string, conversationId: string, path: string, signal?: AbortSignal): Promise<ChatCheckout> {
  const { data } = await authedAxios.get<ChatCheckout>(`${API_BASE}/sandbox/sandboxes/${uuid}/git/worktree/`, {
    params: { conversation_id: conversationId, path },
    signal,
  });
  return data;
}
export function chatCheckoutSwitch(uuid: string, conversationId: string, path: string, branch: string, create = false): Promise<ChatCheckout> {
  return repositoryMutation<ChatCheckout>(uuid, "git/worktree", { conversation_id: conversationId, path, branch, create });
}
export function selectChatWorktree(uuid: string, conversationId: string, path: string, worktreePath: string): Promise<ChatCheckout> {
  return repositoryMutation<ChatCheckout>(uuid, "git/worktree", {
    conversation_id: conversationId,
    path,
    worktree_path: worktreePath,
  });
}

export async function listProjectWorktrees(
  uuid: string,
  path: string,
  signal?: AbortSignal,
): Promise<ProjectWorktreesResponse> {
  const { data } = await authedAxios.get<ProjectWorktreesResponse>(
    `${API_BASE}/sandbox/sandboxes/${uuid}/git/worktrees/`,
    { params: { path }, signal },
  );
  return data;
}

export async function createProjectWorktree(
  uuid: string,
  input: {
    path: string;
    branch: string;
    base_branch?: string;
    name?: string;
    create_branch?: boolean;
    conversation_id?: string | null;
  },
): Promise<ProjectWorktreesResponse> {
  const { data } = await authedAxios.post<ProjectWorktreesResponse>(
    `${API_BASE}/sandbox/sandboxes/${uuid}/git/worktrees/`,
    input,
  );
  return data;
}

export async function removeProjectWorktree(
  uuid: string,
  path: string,
  worktreePath: string,
  force = false,
): Promise<ProjectWorktreesResponse> {
  const { data } = await authedAxios.delete<ProjectWorktreesResponse>(
    `${API_BASE}/sandbox/sandboxes/${uuid}/git/worktrees/`,
    { data: { path, worktree_path: worktreePath, force } },
  );
  return data;
}
