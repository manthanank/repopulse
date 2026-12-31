import type { GitHubRepoInput, HygieneFinding, RankedHighlight } from "./types.js";

const TYPO_DICTIONARY: Readonly<Record<string, string>> = {
  kubernates: "kubernetes",
  kuberntes: "kubernetes",
  applicaton: "application",
  aplication: "application",
  dashbord: "dashboard",
  dashbaord: "dashboard",
  managment: "management",
  mangement: "management",
  recieve: "receive",
  seperate: "separate",
  occured: "occurred",
  authantication: "authentication",
  autentication: "authentication",
  ecomerce: "ecommerce",
  portfilio: "portfolio",
  protfolio: "portfolio",
  shorterner: "shortener",
  shortner: "shortener",
  calender: "calendar",
  enviroment: "environment",
  repositary: "repository",
  javascrpt: "javascript",
  typescrpt: "typescript",
  angualar: "angular",
  fluter: "flutter",
};

const SKIP_HIGHLIGHT_PATTERNS = [
  /^\.github$/i,
  /assignment$/i,
  /assessment$/i,
  /^10-days-|^30-days-/i,
  /^hello-world/i,
  /hackerrank/i,
  /^leetcode-|^geeksforgeeks-/i,
  /^crud-/i,
  /^todo-|^todos-/i,
  /-v\d+$/i,
  /^demo-/i,
];

/** Checks a repo name for common spelling mistakes in hyphen/underscore tokens. */
export function detectNameTypos(repoName: string): Array<{ found: string; suggestion: string }> {
  const tokens = repoName.toLowerCase().split(/[-_./\s]+/).filter(Boolean);
  const hits: Array<{ found: string; suggestion: string }> = [];
  for (const tok of tokens) {
    if (Object.hasOwn(TYPO_DICTIONARY, tok)) {
      hits.push({ found: tok, suggestion: TYPO_DICTIONARY[tok]! });
    }
  }
  return hits;
}

/**
 * Groups duplicate/versioned repository variants such as `foo` + `foo-v2` or `foo-app` + `foo-application`.
 */
export function detectDuplicateClusters(names: readonly string[]): string[][] {
  const byStem = new Map<string, string[]>();
  for (const name of names) {
    const stem = name
      .toLowerCase()
      .replace(/[-_](v\d+|new|old|legacy|backup|copy|final|beta|alpha)$/i, "");
    const list = byStem.get(stem) ?? [];
    list.push(name);
    byStem.set(stem, list);
  }
  return [...byStem.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.sort());
}

/**
 * Computes deterministic days elapsed since an ISO timestamp (null-safe).
 */
export function daysSince(isoDate: string | null, nowMs: number = Date.now()): number | null {
  if (!isoDate) return null;
  const ms = new Date(isoDate).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
}

/**
 * Ranks public, non-fork, non-archived repositories as resume/portfolio highlights.
 */
export function rankResumeHighlights(
  repos: readonly GitHubRepoInput[],
  topN = 10,
  nowMs: number = Date.now(),
): RankedHighlight[] {
  const ranked: RankedHighlight[] = [];

  for (const r of repos) {
    if (r.isPrivate || r.isFork || r.isArchived) continue;
    if (SKIP_HIGHLIGHT_PATTERNS.some((re) => re.test(r.name))) continue;

    let score = 0;
    const reasons: string[] = [];

    if (r.stargazerCount > 0) {
      const starPts = Math.min(40, r.stargazerCount * 4);
      score += starPts;
      reasons.push(`${r.stargazerCount}★`);
    }
    if (r.forkCount > 0) {
      score += Math.min(15, r.forkCount * 3);
      reasons.push(`${r.forkCount} forks`);
    }
    if (r.homepageUrl && /^https?:\/\//i.test(r.homepageUrl)) {
      score += 12;
      reasons.push("live demo");
    }
    if (r.description && r.description.trim().length >= 25) {
      score += 8;
      reasons.push("good description");
    }
    if (r.licenseName) {
      score += 6;
      reasons.push(`license:${r.licenseName}`);
    }
    if (r.topics.length >= 3) {
      score += 6;
      reasons.push(`${r.topics.length} topics`);
    }
    const age = daysSince(r.pushedAt, nowMs);
    if (age != null) {
      if (age <= 30) {
        score += 18;
        reasons.push("updated <=30d");
      } else if (age <= 90) {
        score += 12;
        reasons.push("updated <=90d");
      } else if (age <= 180) {
        score += 6;
        reasons.push("updated <=180d");
      }
    }

    if (score >= 16) {
      ranked.push({
        name: r.name,
        url: r.url,
        score,
        stars: r.stargazerCount,
        forks: r.forkCount,
        language: r.primaryLanguage,
        homepageUrl: r.homepageUrl,
        description: r.description,
        reasons,
      });
    }
  }

  return ranked
    .sort((a, b) => b.score - a.score || b.stars - a.stars || a.name.localeCompare(b.name))
    .slice(0, topN);
}

/**
 * Evaluates metadata hygiene findings across a list of GitHub repositories.
 */
export function auditGitHubMetadata(
  repos: readonly GitHubRepoInput[],
  options?: { staleDays?: number; sizeWarnMb?: number; nowMs?: number },
): { findings: HygieneFinding[]; duplicateClusters: string[][] } {
  const staleDays = options?.staleDays ?? 365;
  const sizeWarnKb = (options?.sizeWarnMb ?? 100) * 1024;
  const nowMs = options?.nowMs ?? Date.now();
  const findings: HygieneFinding[] = [];

  for (const r of repos) {
    if (r.isArchived) continue;

    for (const typo of detectNameTypos(r.name)) {
      findings.push({
        code: "possible_typo",
        severity: "warn",
        repo: r.name,
        message: `Possible typo '${typo.found}' in repo name (did you mean '${typo.suggestion}'?)`,
      });
    }

    if (r.diskUsageKb >= sizeWarnKb) {
      findings.push({
        code: "oversized_repo",
        severity: "warn",
        repo: r.name,
        message: `Repository size is ${(r.diskUsageKb / 1024).toFixed(1)} MB (threshold ${options?.sizeWarnMb ?? 100} MB)`,
      });
    }

    if (!r.isFork) {
      if (!r.description || r.description.trim().length === 0) {
        findings.push({
          code: "missing_description",
          severity: "info",
          repo: r.name,
          message: "Missing repository description",
        });
      }
      if (!r.isPrivate && !r.licenseName && r.name !== ".github") {
        findings.push({
          code: "missing_license",
          severity: "warn",
          repo: r.name,
          message: "Public repository has no license",
        });
      }
      if (!r.isPrivate && r.topics.length === 0 && r.name !== ".github") {
        findings.push({
          code: "missing_topics",
          severity: "info",
          repo: r.name,
          message: "Public repository has no GitHub topics",
        });
      }
      const age = daysSince(r.pushedAt, nowMs);
      if (age != null && age >= staleDays) {
        findings.push({
          code: "stale_repo",
          severity: "info",
          repo: r.name,
          message: `No push in ${age} days`,
        });
      }
    }
  }

  const ownedNames = repos.filter((r) => !r.isFork).map((r) => r.name);
  const duplicateClusters = detectDuplicateClusters(ownedNames);
  for (const cluster of duplicateClusters) {
    findings.push({
      code: "duplicate_variant",
      severity: "info",
      repo: cluster.join(", "),
      message: `Possible duplicate/versioned repos: ${cluster.join(", ")}`,
    });
  }

  return { findings, duplicateClusters };
}
