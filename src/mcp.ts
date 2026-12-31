import readline from "node:readline";
import { buildGitHubAuditReport, fetchGitHubReposViaGh } from "./github-auditor.js";
import { scanLocalProjects } from "./local-scanner.js";
import { generateHygieneMarkdown } from "./report.js";
import { probeUrls } from "./url-prober.js";

const MCP_PROTOCOL_VERSION = "2024-11-05";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOL_DEFINITIONS = [
  {
    name: "scan_local_projects",
    description:
      "Scan a local folder of git repositories for dirty worktrees, unpushed commits, missing README/LICENSE/.gitignore/CI, typos, duplicate clusters, and oversized .git metadata.",
    inputSchema: {
      type: "object",
      required: ["rootDir"],
      properties: {
        rootDir: { type: "string", description: "Absolute path to directory containing project repos" },
        staleDays: { type: "integer", description: "Mark repos stale after N days (default 180)" },
        sizeWarnMb: { type: "number", description: "Warn if .git exceeds N MB (default 100)" },
      },
    },
  },
  {
    name: "audit_github_account",
    description:
      "Audit a GitHub user or organization via authenticated gh CLI for missing metadata, typos, duplicate variants, oversized repos, and ranked resume highlights.",
    inputSchema: {
      type: "object",
      required: ["owner"],
      properties: {
        owner: { type: "string", description: "GitHub username or organization login" },
        limit: { type: "integer", description: "Maximum repositories to fetch (default 300)" },
        staleDays: { type: "integer", description: "Mark repos stale after N days (default 365)" },
        sizeWarnMb: { type: "number", description: "Warn if repo disk usage exceeds N MB (default 100)" },
        topHighlights: { type: "integer", description: "Number of ranked highlights to return (default 10)" },
      },
    },
  },
  {
    name: "probe_live_urls",
    description:
      "Concurrently probe public HTTP/HTTPS live demo URLs with SSRF protection (blocks localhost/RFC1918/metadata hosts) and detect Vercel/Netlify/GitHub Pages error pages.",
    inputSchema: {
      type: "object",
      required: ["urls"],
      properties: {
        urls: {
          type: "array",
          items: { type: "string" },
          description: "List of public http/https URLs to check",
        },
        concurrency: { type: "integer", description: "Parallel requests (default 6, max 20)" },
        timeoutMs: { type: "integer", description: "Per-request timeout in ms (default 8000)" },
      },
    },
  },
  {
    name: "generate_hygiene_markdown",
    description:
      "Run a local directory scan and/or GitHub account audit and return a formatted Markdown hygiene and resume-highlights report.",
    inputSchema: {
      type: "object",
      properties: {
        rootDir: { type: "string", description: "Optional local projects directory path" },
        owner: { type: "string", description: "Optional GitHub owner login" },
        limit: { type: "integer", description: "Max GitHub repos (default 300)" },
      },
    },
  },
] as const;

function optionalBoundedNumber(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

function optionalBoundedInt(value: unknown, min: number, max: number): number | undefined {
  const n = optionalBoundedNumber(value, min, max);
  return n === undefined ? undefined : Math.trunc(n);
}

async function handleToolCall(
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  try {
    switch (name) {
      case "scan_local_projects": {
        const rootDir = typeof args.rootDir === "string" ? args.rootDir : "";
        if (!rootDir) throw new Error("rootDir is required");
        const summary = scanLocalProjects(rootDir, {
          staleDays: optionalBoundedInt(args.staleDays, 1, 36_500),
          sizeWarnMb: optionalBoundedNumber(args.sizeWarnMb, 1, 100_000),
        });
        return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
      }
      case "audit_github_account": {
        const owner = typeof args.owner === "string" ? args.owner : "";
        if (!owner) throw new Error("owner is required");
        const repos = fetchGitHubReposViaGh(owner, optionalBoundedInt(args.limit, 1, 1_000) ?? 300);
        const report = buildGitHubAuditReport(owner, repos, {
          staleDays: optionalBoundedInt(args.staleDays, 1, 36_500),
          sizeWarnMb: optionalBoundedNumber(args.sizeWarnMb, 1, 100_000),
          topHighlights: optionalBoundedInt(args.topHighlights, 1, 100),
        });
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
      }
      case "probe_live_urls": {
        const urls = Array.isArray(args.urls) ? args.urls.filter((u): u is string => typeof u === "string") : [];
        if (urls.length === 0) throw new Error("urls array must not be empty");
        const results = await probeUrls(urls, {
          concurrency: optionalBoundedInt(args.concurrency, 1, 20),
          timeoutMs: optionalBoundedInt(args.timeoutMs, 500, 60_000),
        });
        return { content: [{ type: "text", text: JSON.stringify(results, null, 2) }] };
      }
      case "generate_hygiene_markdown": {
        const local =
          typeof args.rootDir === "string" && args.rootDir ? scanLocalProjects(args.rootDir) : undefined;
        const github =
          typeof args.owner === "string" && args.owner
            ? buildGitHubAuditReport(
                args.owner,
                fetchGitHubReposViaGh(args.owner, optionalBoundedInt(args.limit, 1, 1_000) ?? 300),
              )
            : undefined;
        if (!local && !github) throw new Error("Provide rootDir and/or owner");
        return { content: [{ type: "text", text: generateHygieneMarkdown({ local, github }) }] };
      }
      default:
        return {
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
          isError: true,
        };
    }
  } catch (err) {
    return {
      content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
      isError: true,
    };
  }
}

function send(msg: Record<string, unknown>) {
  if (!process.stdout.writable || process.stdout.destroyed) return;
  try {
    process.stdout.write(JSON.stringify(msg) + "\n");
  } catch {
    // Ignore broken-pipe writes when client disconnects early
  }
}

/**
 * Starts the repopulse MCP server over newline-delimited JSON-RPC 2.0 on stdio.
 * Writes strictly JSON-RPC frames to stdout; diagnostics go to stderr.
 */
export function startMcpStdioServer(): Promise<void> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    const pending = new Set<Promise<void>>();
    let closed = false;

    const maybeResolve = () => {
      if (closed && pending.size === 0) resolve();
    };

    const handleLine = async (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let req: JsonRpcRequest;
      try {
        req = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }

      if (req.method === "notifications/initialized" || req.id === undefined) {
        return;
      }

      try {
        switch (req.method) {
          case "initialize":
            send({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: { tools: {} },
                serverInfo: { name: "repopulse", version: "0.1.0" },
              },
            });
            break;
          case "ping":
            send({ jsonrpc: "2.0", id: req.id, result: {} });
            break;
          case "tools/list":
            send({ jsonrpc: "2.0", id: req.id, result: { tools: TOOL_DEFINITIONS } });
            break;
          case "tools/call": {
            const toolName = typeof req.params?.name === "string" ? req.params.name : "";
            const toolArgs =
              req.params?.arguments && typeof req.params.arguments === "object"
                ? (req.params.arguments as Record<string, unknown>)
                : {};
            if (!toolName) {
              send({ jsonrpc: "2.0", id: req.id, error: { code: -32602, message: "Missing tool name" } });
              return;
            }
            const result = await handleToolCall(toolName, toolArgs);
            send({ jsonrpc: "2.0", id: req.id, result });
            break;
          }
          default:
            send({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32601, message: `Method not found: ${req.method}` },
            });
        }
      } catch (err) {
        send({
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32603, message: err instanceof Error ? err.message : "Internal error" },
        });
      }
    };

    rl.on("line", (line) => {
      const task = handleLine(line).finally(() => {
        pending.delete(task);
        maybeResolve();
      });
      pending.add(task);
    });

    rl.on("close", () => {
      closed = true;
      maybeResolve();
    });
  });
}
