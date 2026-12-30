import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildGitHubAuditReport,
  detectDuplicateClusters,
  detectNameTypos,
  generateHygieneMarkdown,
  rankResumeHighlights,
  scanLocalProjects,
} from "../dist/index.js";

describe("analyzers and local scanner", () => {
  it("detects repo name typos and duplicate versioned clusters", () => {
    assert.deepEqual(detectNameTypos("nodejs-kubernates"), [
      { found: "kubernates", suggestion: "kubernetes" },
    ]);
    assert.deepEqual(
      detectDuplicateClusters(["api-service", "api-service-v2", "other"]),
      [["api-service", "api-service-v2"]],
    );
  });

  it("ranks public flagship repos above forks, assignments, and -v2 copies", () => {
    const now = Date.parse("2026-12-30T00:00:00Z");
    const repos = [
      {
        name: "flagship-rag",
        url: "https://github.com/u/flagship-rag",
        description: "Production RAG pipeline with citation grounding and pgvector search.",
        homepageUrl: "https://flagship-rag.example.com",
        primaryLanguage: "TypeScript",
        stargazerCount: 12,
        forkCount: 3,
        isPrivate: false,
        isFork: false,
        isArchived: false,
        diskUsageKb: 500,
        pushedAt: "2026-12-20T00:00:00Z",
        licenseName: "MIT",
        topics: ["rag", "typescript", "ai"],
      },
      {
        name: "flagship-rag-v2",
        url: "https://github.com/u/flagship-rag-v2",
        description: "Duplicate v2 repo",
        homepageUrl: null,
        primaryLanguage: "TypeScript",
        stargazerCount: 20,
        forkCount: 0,
        isPrivate: false,
        isFork: false,
        isArchived: false,
        diskUsageKb: 500,
        pushedAt: "2026-12-20T00:00:00Z",
        licenseName: "MIT",
        topics: [],
      },
      {
        name: "some-fork",
        url: "https://github.com/u/some-fork",
        description: "Upstream fork",
        homepageUrl: null,
        primaryLanguage: "Go",
        stargazerCount: 100,
        forkCount: 10,
        isPrivate: false,
        isFork: true,
        isArchived: false,
        diskUsageKb: 500,
        pushedAt: "2026-12-20T00:00:00Z",
        licenseName: "MIT",
        topics: ["go"],
      },
    ];

    const ranked = rankResumeHighlights(repos, 5, now);
    assert.equal(ranked.length, 1);
    assert.equal(ranked[0]?.name, "flagship-rag");

    const audit = buildGitHubAuditReport("u", repos, { nowMs: now });
    assert.deepEqual(audit.duplicateClusters, [["flagship-rag", "flagship-rag-v2"]]);
    assert.match(generateHygieneMarkdown({ github: audit }), /flagship-rag/);
  });

  it("scans local temp directories and flags dirty worktrees, missing files, and typos", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "repopulse-scan-"));
    try {
      const repoDir = path.join(root, "demo-kubernates");
      mkdirSync(repoDir, { recursive: true });
      execFileSync("git", ["init", "-b", "main", repoDir], { stdio: "ignore" });
      writeFileSync(path.join(repoDir, "README.md"), "# demo\n");
      writeFileSync(path.join(repoDir, "dirty.txt"), "uncommitted\n");

      const summary = scanLocalProjects(root);
      assert.equal(summary.totalDirs, 1);
      assert.equal(summary.gitRepos, 1);
      assert.equal(summary.dirtyRepos, 1);

      const repo = summary.repos[0]!;
      assert.equal(repo.hasReadme, true);
      assert.equal(repo.hasLicense, false);
      assert.ok(repo.findings.some((f) => f.code === "dirty_worktree"));
      assert.ok(repo.findings.some((f) => f.code === "possible_typo"));
      assert.ok(repo.findings.some((f) => f.code === "no_remote"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
