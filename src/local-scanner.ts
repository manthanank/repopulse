import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { daysSince, detectDuplicateClusters, detectNameTypos } from "./analyzers.js";
import type { HygieneFinding, LocalRepoReport, LocalScanSummary } from "./types.js";

function runGit(repoPath: string, args: readonly string[]): string | null {
  try {
    return execFileSync("git", ["-C", repoPath, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      timeout: 5_000,
    }).trim();
  } catch {
    return null;
  }
}

function directorySizeBytes(dirPath: string, maxFiles = 2_000): number {
  let total = 0;
  let seen = 0;
  const stack: string[] = [dirPath];
  while (stack.length > 0 && seen < maxFiles) {
    const current = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (seen >= maxFiles) break;
      const full = path.join(current, entry);
      try {
        const st = lstatSync(full);
        seen += 1;
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) stack.push(full);
        else total += st.size;
      } catch {
        continue;
      }
    }
  }
  return total;
}

function hasAnyFile(dirPath: string, names: readonly string[]): boolean {
  return names.some((n) => existsSync(path.join(dirPath, n)));
}

function hasWorkflowFiles(repoPath: string): boolean {
  const wfDir = path.join(repoPath, ".github", "workflows");
  if (!existsSync(wfDir)) return false;
  try {
    return readdirSync(wfDir).some((f) => /\.ya?ml$/i.test(f));
  } catch {
    return false;
  }
}

export interface ScanLocalOptions {
  staleDays?: number;
  sizeWarnMb?: number;
  nowMs?: number;
}

/**
 * Scans immediate subdirectories of `rootDir` for git repositories and reports hygiene issues.
 */
export function scanLocalProjects(rootDir: string, options?: ScanLocalOptions): LocalScanSummary {
  const absRoot = path.resolve(rootDir);
  const staleDays = options?.staleDays ?? 180;
  const sizeWarnMb = options?.sizeWarnMb ?? 100;
  const nowMs = options?.nowMs ?? Date.now();

  const entries = readdirSync(absRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
    .sort((a, b) => a.name.localeCompare(b.name));

  const repos: LocalRepoReport[] = [];

  for (const dir of entries) {
    const repoPath = path.join(absRoot, dir.name);
    const gitPath = path.join(repoPath, ".git");
    const isGitRepo = existsSync(gitPath);
    const findings: HygieneFinding[] = [];

    for (const typo of detectNameTypos(dir.name)) {
      findings.push({
        code: "possible_typo",
        severity: "warn",
        repo: dir.name,
        message: `Possible typo '${typo.found}' (did you mean '${typo.suggestion}'?)`,
      });
    }

    const hasReadme = hasAnyFile(repoPath, ["README.md", "readme.md", "README.rst", "README"]);
    const hasLicense = hasAnyFile(repoPath, ["LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING"]);
    const hasGitignore = existsSync(path.join(repoPath, ".gitignore"));
    const hasCi = hasWorkflowFiles(repoPath);

    if (!hasReadme) {
      findings.push({
        code: "missing_readme",
        severity: "info",
        repo: dir.name,
        message: "Missing README.md",
      });
    }
    if (!hasLicense) {
      findings.push({
        code: "missing_license",
        severity: "info",
        repo: dir.name,
        message: "Missing LICENSE file",
      });
    }
    if (isGitRepo && !hasGitignore) {
      findings.push({
        code: "missing_gitignore",
        severity: "warn",
        repo: dir.name,
        message: "Missing .gitignore",
      });
    }
    if (isGitRepo && !hasCi) {
      findings.push({
        code: "missing_ci",
        severity: "info",
        repo: dir.name,
        message: "No GitHub Actions workflow in .github/workflows/",
      });
    }

    if (!isGitRepo) {
      repos.push({
        name: dir.name,
        path: repoPath,
        isGitRepo: false,
        branch: null,
        remoteUrl: null,
        dirtyFiles: 0,
        ahead: 0,
        behind: 0,
        lastCommitDate: null,
        lastCommitSubject: null,
        daysSinceCommit: null,
        gitSizeMb: 0,
        hasReadme,
        hasLicense,
        hasGitignore,
        hasCi,
        findings,
      });
      continue;
    }

    const branch = runGit(repoPath, ["branch", "--show-current"]) || null;
    const remoteUrl = runGit(repoPath, ["remote", "get-url", "origin"]) || null;
    const porcelain = runGit(repoPath, ["status", "--porcelain"]);
    const dirtyFiles = porcelain
      ? porcelain.split(/\r?\n/).filter((l) => l.trim().length > 0).length
      : 0;

    let ahead = 0;
    let behind = 0;
    const ab = runGit(repoPath, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]);
    if (ab) {
      const [bStr, aStr] = ab.split(/\s+/);
      behind = Number.parseInt(bStr ?? "0", 10) || 0;
      ahead = Number.parseInt(aStr ?? "0", 10) || 0;
    }

    const logLine = runGit(repoPath, ["log", "-1", "--format=%cI%x09%s"]);
    let lastCommitDate: string | null = null;
    let lastCommitSubject: string | null = null;
    if (logLine) {
      const tab = logLine.indexOf("\t");
      if (tab !== -1) {
        lastCommitDate = logLine.slice(0, tab);
        lastCommitSubject = logLine.slice(tab + 1);
      } else {
        lastCommitDate = logLine;
      }
    }

    const age = daysSince(lastCommitDate, nowMs);
    const gitSizeMb = Math.round((directorySizeBytes(gitPath) / (1024 * 1024)) * 100) / 100;

    if (dirtyFiles > 0) {
      findings.push({
        code: "dirty_worktree",
        severity: "warn",
        repo: dir.name,
        message: `${dirtyFiles} uncommitted change(s)`,
      });
    }
    if (!remoteUrl) {
      findings.push({
        code: "no_remote",
        severity: "info",
        repo: dir.name,
        message: "No git origin remote configured",
      });
    }
    if (ahead > 0) {
      findings.push({
        code: "unpushed_commits",
        severity: "warn",
        repo: dir.name,
        message: `${ahead} unpushed commit(s) ahead of upstream`,
      });
    }
    if (gitSizeMb >= sizeWarnMb) {
      findings.push({
        code: "oversized_repo",
        severity: "warn",
        repo: dir.name,
        message: `.git metadata size is ${gitSizeMb} MB (threshold ${sizeWarnMb} MB)`,
      });
    }
    if (age != null && age >= staleDays) {
      findings.push({
        code: "stale_repo",
        severity: "info",
        repo: dir.name,
        message: `Last commit ${age} days ago`,
      });
    }

    repos.push({
      name: dir.name,
      path: repoPath,
      isGitRepo: true,
      branch,
      remoteUrl,
      dirtyFiles,
      ahead,
      behind,
      lastCommitDate,
      lastCommitSubject,
      daysSinceCommit: age,
      gitSizeMb,
      hasReadme,
      hasLicense,
      hasGitignore,
      hasCi,
      findings,
    });
  }

  const duplicateClusters = detectDuplicateClusters(repos.map((r) => r.name));
  const gitRepos = repos.filter((r) => r.isGitRepo).length;
  const dirtyRepos = repos.filter((r) => r.dirtyFiles > 0).length;
  const reposWithFindings = repos.filter((r) => r.findings.length > 0).length;

  return {
    rootDir: absRoot,
    scannedAt: new Date(nowMs).toISOString(),
    totalDirs: repos.length,
    gitRepos,
    dirtyRepos,
    reposWithFindings,
    duplicateClusters,
    repos,
  };
}
