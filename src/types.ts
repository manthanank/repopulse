// Core types for repopulse local clone, GitHub inventory, and live-demo hygiene auditing.

export type FindingSeverity = "error" | "warn" | "info";

export interface HygieneFinding {
  code:
    | "dirty_worktree"
    | "missing_readme"
    | "missing_license"
    | "missing_gitignore"
    | "missing_ci"
    | "missing_description"
    | "missing_topics"
    | "possible_typo"
    | "duplicate_variant"
    | "oversized_repo"
    | "stale_repo"
    | "no_remote"
    | "unpushed_commits"
    | "broken_live_url";
  severity: FindingSeverity;
  repo: string;
  message: string;
}

export interface LocalRepoReport {
  name: string;
  path: string;
  isGitRepo: boolean;
  branch: string | null;
  remoteUrl: string | null;
  dirtyFiles: number;
  ahead: number;
  behind: number;
  lastCommitDate: string | null;
  lastCommitSubject: string | null;
  daysSinceCommit: number | null;
  gitSizeMb: number;
  hasReadme: boolean;
  hasLicense: boolean;
  hasGitignore: boolean;
  hasCi: boolean;
  findings: HygieneFinding[];
}

export interface LocalScanSummary {
  rootDir: string;
  scannedAt: string;
  totalDirs: number;
  gitRepos: number;
  dirtyRepos: number;
  reposWithFindings: number;
  duplicateClusters: string[][];
  repos: LocalRepoReport[];
}

export interface GitHubRepoInput {
  name: string;
  url: string;
  description: string | null;
  homepageUrl: string | null;
  primaryLanguage: string | null;
  stargazerCount: number;
  forkCount: number;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  diskUsageKb: number;
  pushedAt: string | null;
  licenseName: string | null;
  topics: string[];
}

export interface RankedHighlight {
  name: string;
  url: string;
  score: number;
  stars: number;
  forks: number;
  language: string | null;
  homepageUrl: string | null;
  description: string | null;
  reasons: string[];
}

export interface GitHubAuditReport {
  owner: string;
  auditedAt: string;
  totalRepos: number;
  publicRepos: number;
  privateRepos: number;
  forks: number;
  archived: number;
  findings: HygieneFinding[];
  duplicateClusters: string[][];
  topHighlights: RankedHighlight[];
  repos: GitHubRepoInput[];
}

export interface UrlProbeResult {
  url: string;
  ok: boolean;
  status: number | null;
  finalUrl: string | null;
  latencyMs: number;
  error: string | null;
  blockedReason: string | null;
}
