#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildGitHubAuditReport, fetchGitHubReposViaGh, parseGhReposJson } from "./github-auditor.js";
import { scanLocalProjects } from "./local-scanner.js";
import { startMcpStdioServer } from "./mcp.js";
import { formatGitHubTerminal, formatLocalTerminal, generateHygieneMarkdown } from "./report.js";
import { probeUrls } from "./url-prober.js";

function parseArgs(argv: readonly string[]): {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const command = argv[0] ?? "help";
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    const eq = key.indexOf("=");
    if (eq !== -1) {
      flags[key.slice(0, eq)] = key.slice(eq + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, positionals, flags };
}

function getStr(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function getNum(flags: Record<string, string | boolean>, key: string): number | undefined {
  const s = getStr(flags, key);
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function writeOut(filePath: string, content: string) {
  const dir = path.dirname(path.resolve(filePath));
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function printHelp() {
  console.log(`repopulse — Zero-dep repo hygiene CLI & stdio MCP server

Commands:
  scan <dir>      Scan immediate subdirectories for git hygiene, dirty trees, typos & size
                  [--stale-days 180] [--size-warn-mb 100] [--json out.json] [--md out.md]

  audit <owner>   Audit a GitHub user or org via authenticated gh CLI (or --from-json)
                  [--from-json file.json] [--limit 300] [--stale-days 365]
                  [--size-warn-mb 100] [--top 10] [--probe] [--json out.json] [--md out.md]

  probe <urls...> Probe public live demo URLs with SSRF guard
                  [--concurrency 6] [--timeout-ms 8000] [--json out.json]

  mcp             Run the repopulse MCP server over stdio (JSON-RPC 2.0)`);
}

async function main(): Promise<number> {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return 0;
  }

  if (command === "mcp") {
    await startMcpStdioServer();
    return 0;
  }

  if (command === "scan") {
    const dir = positionals[0] ?? ".";
    const summary = scanLocalProjects(dir, {
      staleDays: getNum(flags, "stale-days"),
      sizeWarnMb: getNum(flags, "size-warn-mb"),
    });
    console.log(formatLocalTerminal(summary));
    const jsonOut = getStr(flags, "json");
    if (jsonOut) writeOut(jsonOut, JSON.stringify(summary, null, 2) + "\n");
    const mdOut = getStr(flags, "md");
    if (mdOut) writeOut(mdOut, generateHygieneMarkdown({ local: summary }) + "\n");
    return 0;
  }

  if (command === "audit") {
    const owner = positionals[0];
    if (!owner) {
      console.error("Error: GitHub owner is required (e.g. repopulse audit <username>)");
      return 2;
    }
    const fromJson = getStr(flags, "from-json");
    const repos = fromJson
      ? parseGhReposJson(readFileSync(path.resolve(fromJson), "utf8"))
      : fetchGitHubReposViaGh(owner, getNum(flags, "limit") ?? 300);
    const report = buildGitHubAuditReport(owner, repos, {
      staleDays: getNum(flags, "stale-days"),
      sizeWarnMb: getNum(flags, "size-warn-mb"),
      topHighlights: getNum(flags, "top") ?? 10,
    });

    const probes =
      flags["probe"] === true
        ? await probeUrls(
            repos
              .filter((r) => !r.isFork && !r.isArchived && r.homepageUrl)
              .map((r) => r.homepageUrl!),
            {
              concurrency: getNum(flags, "concurrency"),
              timeoutMs: getNum(flags, "timeout-ms"),
            },
          )
        : undefined;

    console.log(formatGitHubTerminal(report, probes));
    const jsonOut = getStr(flags, "json");
    if (jsonOut) writeOut(jsonOut, JSON.stringify({ report, probes }, null, 2) + "\n");
    const mdOut = getStr(flags, "md");
    if (mdOut) writeOut(mdOut, generateHygieneMarkdown({ github: report, probes }) + "\n");
    return 0;
  }

  if (command === "probe") {
    if (positionals.length === 0) {
      console.error("Error: Provide at least one URL to probe");
      return 2;
    }
    const results = await probeUrls(positionals, {
      concurrency: getNum(flags, "concurrency"),
      timeoutMs: getNum(flags, "timeout-ms"),
    });
    const broken = results.filter((r) => !r.ok);
    for (const r of results) {
      const label = r.ok ? "OK" : "FAIL";
      const detail = r.blockedReason ?? r.error ?? `HTTP ${r.status} (${r.latencyMs}ms)`;
      console.log(`[${label}] ${r.url} — ${detail}`);
    }
    const jsonOut = getStr(flags, "json");
    if (jsonOut) writeOut(jsonOut, JSON.stringify(results, null, 2) + "\n");
    return broken.length > 0 ? 1 : 0;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  return 2;
}

main()
  .then((code) => {
    if (code !== 0) process.exitCode = code;
  })
  .catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
