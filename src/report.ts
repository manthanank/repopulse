import type { GitHubAuditReport, LocalScanSummary, UrlProbeResult } from "./types.js";

function escMd(text: string): string {
  return String(text ?? "")
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replaceAll("|", "\\|")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function safeMdUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.toString().replaceAll("(", "%28").replaceAll(")", "%29");
  } catch {
    return null;
  }
}

export function formatLocalTerminal(summary: LocalScanSummary): string {
  const lines = [
    `repopulse scan — ${summary.rootDir}`,
    `  Directories : ${summary.totalDirs} (${summary.gitRepos} git repos, ${summary.dirtyRepos} dirty, ${summary.reposWithFindings} with findings)`,
  ];

  const dirty = summary.repos.filter((r) => r.dirtyFiles > 0);
  if (dirty.length > 0) {
    lines.push("  Dirty worktrees:");
    for (const r of dirty) {
      lines.push(`    - ${r.name}: ${r.dirtyFiles} uncommitted (${r.branch ?? "detached"})`);
    }
  }

  const warned = summary.repos.filter((r) =>
    r.findings.some((f) => f.severity === "warn" && f.code !== "dirty_worktree"),
  );
  if (warned.length > 0) {
    lines.push("  Warnings:");
    for (const r of warned) {
      for (const f of r.findings.filter((x) => x.severity === "warn" && x.code !== "dirty_worktree")) {
        lines.push(`    - ${r.name} [${f.code}]: ${f.message}`);
      }
    }
  }

  if (summary.duplicateClusters.length > 0) {
    lines.push("  Duplicate/versioned clusters:");
    for (const c of summary.duplicateClusters) {
      lines.push(`    - ${c.join(", ")}`);
    }
  }
  return lines.join("\n");
}

export function formatGitHubTerminal(report: GitHubAuditReport, probes?: readonly UrlProbeResult[]): string {
  const warnCount = report.findings.filter((f) => f.severity === "warn").length;
  const lines = [
    `repopulse audit — ${report.owner}`,
    `  Repos       : ${report.totalRepos} (${report.publicRepos} public, ${report.privateRepos} private, ${report.forks} forks, ${report.archived} archived)`,
    `  Findings    : ${report.findings.length} total (${warnCount} warnings, ${report.duplicateClusters.length} duplicate cluster(s))`,
  ];

  if (report.topHighlights.length > 0) {
    lines.push("  Top Resume Highlights:");
    for (const [i, h] of report.topHighlights.slice(0, 8).entries()) {
      lines.push(`    ${i + 1}. ${h.name} (score ${h.score}, ${h.stars}★) — ${h.reasons.join(", ")}`);
    }
  }

  if (probes && probes.length > 0) {
    const broken = probes.filter((p) => !p.ok);
    lines.push(`  Live URLs   : ${probes.length - broken.length}/${probes.length} healthy`);
    for (const b of broken) {
      lines.push(`    - BROKEN: ${b.url} (${b.blockedReason ?? b.error ?? `HTTP ${b.status}`})`);
    }
  }
  return lines.join("\n");
}

export function generateHygieneMarkdown(input: {
  local?: LocalScanSummary;
  github?: GitHubAuditReport;
  probes?: readonly UrlProbeResult[];
}): string {
  const parts: string[] = ["# repopulse Hygiene Report", ""];

  if (input.github) {
    const g = input.github;
    parts.push(
      `## GitHub Account: \`${g.owner}\``,
      "",
      `- **Total:** ${g.totalRepos} (${g.publicRepos} public, ${g.privateRepos} private, ${g.forks} forks, ${g.archived} archived)`,
      `- **Audited:** ${g.auditedAt}`,
      `- **Findings:** ${g.findings.length}`,
      "",
    );

    if (g.topHighlights.length > 0) {
      parts.push(
        "### Top Resume Highlights",
        "",
        "| # | Repository | Score | Stars / Forks | Language | Live | Signals |",
        "| ---: | --- | ---: | --- | --- | --- | --- |",
      );
      g.topHighlights.forEach((h, i) => {
        const safeHome = h.homepageUrl ? safeMdUrl(h.homepageUrl) : null;
        const safeRepo = safeMdUrl(h.url);
        const live = safeHome ? `[Live](${safeHome})` : "—";
        const repoLink = safeRepo ? `[${escMd(h.name)}](${safeRepo})` : escMd(h.name);
        parts.push(
          `| ${i + 1} | ${repoLink} | ${h.score} | ${h.stars}★ / ${h.forks}⑂ | ${escMd(h.language ?? "—")} | ${live} | ${escMd(h.reasons.join(", "))} |`,
        );
      });
      parts.push("");
    }

    const warns = g.findings.filter((f) => f.severity === "warn");
    if (warns.length > 0) {
      parts.push("### GitHub Warnings", "");
      for (const f of warns) {
        parts.push(`- **\`${f.repo}\`** (\`${f.code}\`): ${f.message}`);
      }
      parts.push("");
    }

    if (g.duplicateClusters.length > 0) {
      parts.push("### Duplicate / Versioned Clusters", "");
      for (const c of g.duplicateClusters) {
        parts.push(`- ${c.map((n) => `\`${n}\``).join(", ")}`);
      }
      parts.push("");
    }
  }

  if (input.local) {
    const l = input.local;
    parts.push(
      `## Local Workspace: \`${l.rootDir}\``,
      "",
      `- **Directories:** ${l.totalDirs} (${l.gitRepos} git repos, ${l.dirtyRepos} dirty)`,
      `- **Scanned:** ${l.scannedAt}`,
      "",
      "| Repository | Branch | Dirty | Last Commit | Size (MB) | Docs / CI |",
      "| --- | --- | ---: | --- | ---: | --- |",
    );
    for (const r of l.repos) {
      const flags = [
        r.hasReadme ? "README" : "",
        r.hasLicense ? "LICENSE" : "",
        r.hasGitignore ? ".gitignore" : "",
        r.hasCi ? "CI" : "",
      ]
        .filter(Boolean)
        .join(", ");
      const date = r.lastCommitDate ? r.lastCommitDate.slice(0, 10) : "—";
      parts.push(
        `| \`${r.name}\` | ${r.branch ?? "—"} | ${r.dirtyFiles} | ${date} | ${r.gitSizeMb} | ${flags || "none"} |`,
      );
    }
    parts.push("");
  }

  if (input.probes && input.probes.length > 0) {
    const broken = input.probes.filter((p) => !p.ok);
    parts.push(
      "## Live Demo URL Probes",
      "",
      `- **Healthy:** ${input.probes.length - broken.length}/${input.probes.length}`,
      "",
    );
    if (broken.length > 0) {
      parts.push("| URL | Status | Error |", "| --- | --- | --- |");
      for (const b of broken) {
        parts.push(`| ${escMd(b.url)} | ${b.status ?? "—"} | ${escMd(b.blockedReason ?? b.error ?? "Failed")} |`);
      }
      parts.push("");
    }
  }

  return parts.join("\n");
}
