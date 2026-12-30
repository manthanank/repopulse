# repopulse

**Docs & Overview:** https://repopulse-beta.vercel.app · **Case Study:** https://manthanank.dev/projects/repopulse

Zero-runtime-dependency **CLI and stdio MCP server** for auditing local git workspaces, GitHub accounts/orgs, live demo URLs, and ranked resume highlights.

## Features

- **Local Workspace Scanner (`repopulse scan`):** detects dirty worktrees, unpushed commits, missing `README.md` / `LICENSE` / `.gitignore` / GitHub Actions CI, common repo-name typos (`kubernates` → `kubernetes`, `dashbord` → `dashboard`), duplicate/versioned clusters (`-v2`, `-old`, `-backup`), stale repos, and oversized `.git` directories. Uses `execFileSync` with `shell: false`.
- **GitHub Account Auditor (`repopulse audit`):** queries any user or organization via authenticated `gh` CLI, flags missing descriptions/licenses/topics, typos, duplicates, stale/oversized repos, and generates **ranked resume highlights** (stars, forks, live demo, license, topics, recency — filtering out forks/assignments/tutorials).
- **SSRF-Safe Live URL Prober (`repopulse probe`):** concurrently probes public `http`/`https` demo URLs, blocks loopback/RFC1918/link-local/metadata hosts by default, and detects Vercel/Netlify/GitHub Pages error pages (`DEPLOYMENT_NOT_FOUND`, `Site Not Found`).
- **Stdio MCP Server (`repopulse mcp`):** exposes 4 read-only JSON-RPC 2.0 tools over stdio (`scan_local_projects`, `audit_github_account`, `probe_live_urls`, `generate_hygiene_markdown`).

## Quick Start

Requires **Node.js 22+** for `npm test` (`--experimental-strip-types`); compiled `dist/` targets Node 20+.

```bash
npm install
npm run build
npm test

# Scan a local projects folder
node dist/cli.js scan ./projects --md report.md

# Audit a GitHub user or org (requires authenticated `gh` CLI)
node dist/cli.js audit <username> --limit 300 --md github-audit.md

# Probe public live demo URLs
node dist/cli.js probe https://example.com --timeout-ms 8000
```

## MCP Server Configuration

Add to your MCP client config (Antigravity, Claude Desktop, Cursor, or VS Code):

```json
{
  "mcpServers": {
    "repopulse": {
      "command": "node",
      "args": ["/absolute/path/to/repopulse/dist/cli.js", "mcp"]
    }
  }
}
```

### Exposed Tools

| Tool | Purpose |
| --- | --- |
| `scan_local_projects` | Scan local folder of git repos for hygiene issues |
| `audit_github_account` | Audit GitHub user/org metadata and rank resume highlights |
| `probe_live_urls` | Probe public demo URLs with SSRF protection |
| `generate_hygiene_markdown` | Return combined Markdown hygiene + resume-highlights report |

## License

MIT — © 2026 Manthan Ankolekar
