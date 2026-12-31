import { execFileSync } from "node:child_process";
import { auditGitHubMetadata, rankResumeHighlights } from "./analyzers.js";
import type { GitHubAuditReport, GitHubRepoInput } from "./types.js";

interface RawGhRepo {
  name: string;
  url: string;
  description?: string | null;
  homepageUrl?: string | null;
  primaryLanguage?: { name?: string } | null;
  stargazerCount?: number;
  forkCount?: number;
  isPrivate?: boolean;
  isFork?: boolean;
  isArchived?: boolean;
  diskUsage?: number;
  pushedAt?: string | null;
  licenseInfo?: { spdxId?: string | null; name?: string | null } | null;
  repositoryTopics?: Array<{ name?: string }> | null;
}

/** Parses raw JSON output from `gh repo list --json ...` into normalized inputs. */
export function parseGhReposJson(rawJson: string): GitHubRepoInput[] {
  const cleaned = rawJson.replace(/^\uFEFF/, "");
  const parsed: unknown = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) {
    throw new Error("Expected JSON array from gh repo list");
  }
  return (parsed as RawGhRepo[]).map((r) => ({
    name: r.name,
    url: r.url,
    description: r.description ?? null,
    homepageUrl: r.homepageUrl ?? null,
    primaryLanguage: r.primaryLanguage?.name ?? null,
    stargazerCount: r.stargazerCount ?? 0,
    forkCount: r.forkCount ?? 0,
    isPrivate: Boolean(r.isPrivate),
    isFork: Boolean(r.isFork),
    isArchived: Boolean(r.isArchived),
    diskUsageKb: r.diskUsage ?? 0,
    pushedAt: r.pushedAt ?? null,
    licenseName: r.licenseInfo?.spdxId ?? r.licenseInfo?.name ?? null,
    topics: (r.repositoryTopics ?? []).map((t) => t.name ?? "").filter(Boolean),
  }));
}

/**
 * Fetches repositories for a GitHub user or organization via authenticated `gh` CLI.
 * Uses `execFileSync` (shell: false) to eliminate command injection risks.
 */
export function fetchGitHubReposViaGh(owner: string, limit = 300): GitHubRepoInput[] {
  const safeOwner = owner.trim();
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(safeOwner)) {
    throw new Error(`Invalid GitHub owner name: '${owner}'`);
  }
  const fields = [
    "name",
    "url",
    "description",
    "homepageUrl",
    "primaryLanguage",
    "stargazerCount",
    "forkCount",
    "isPrivate",
    "isFork",
    "isArchived",
    "diskUsage",
    "pushedAt",
    "licenseInfo",
    "repositoryTopics",
  ].join(",");

  const raw = execFileSync(
    "gh",
    ["repo", "list", safeOwner, "--limit", String(Math.min(1000, Math.max(1, limit))), "--json", fields],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      timeout: 30_000,
    },
  );

  return parseGhReposJson(raw);
}

export function buildGitHubAuditReport(
  owner: string,
  repos: readonly GitHubRepoInput[],
  options?: { staleDays?: number; sizeWarnMb?: number; topHighlights?: number; nowMs?: number },
): GitHubAuditReport {
  const nowMs = options?.nowMs ?? Date.now();
  const { findings, duplicateClusters } = auditGitHubMetadata(repos, {
    staleDays: options?.staleDays,
    sizeWarnMb: options?.sizeWarnMb,
    nowMs,
  });
  const topHighlights = rankResumeHighlights(repos, options?.topHighlights ?? 10, nowMs);

  return {
    owner,
    auditedAt: new Date(nowMs).toISOString(),
    totalRepos: repos.length,
    publicRepos: repos.filter((r) => !r.isPrivate).length,
    privateRepos: repos.filter((r) => r.isPrivate).length,
    forks: repos.filter((r) => r.isFork).length,
    archived: repos.filter((r) => r.isArchived).length,
    findings,
    duplicateClusters,
    topHighlights,
    repos: [...repos],
  };
}
