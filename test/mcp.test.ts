import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { describe, it } from "node:test";

describe("MCP stdio server", () => {
  it("handles initialize, tools/list, and tools/call over JSON-RPC 2.0", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "repopulse-mcp-"));
    writeFileSync(path.join(tmp, "README.md"), "# test\n");
    const child = spawn(process.execPath, ["dist/cli.js", "mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const rl = readline.createInterface({ input: child.stdout });
    const responses: Array<Record<string, unknown>> = [];
    const waiters: Array<(msg: Record<string, unknown>) => void> = [];

    rl.on("line", (line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      const w = waiters.shift();
      if (w) w(msg);
      else responses.push(msg);
    });

    const rpc = (payload: Record<string, unknown>): Promise<Record<string, unknown>> =>
      new Promise((resolve) => {
        if (responses.length > 0) {
          resolve(responses.shift()!);
        } else {
          waiters.push(resolve);
        }
        child.stdin.write(JSON.stringify(payload) + "\n");
      });

    try {
      const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      assert.equal((init.result as { protocolVersion: string }).protocolVersion, "2024-11-05");

      // Notification (no response expected)
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

      const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const tools = (list.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
      assert.deepEqual(tools, [
        "scan_local_projects",
        "audit_github_account",
        "probe_live_urls",
        "generate_hygiene_markdown",
      ]);

      const ssrfCall = await rpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "probe_live_urls", arguments: { urls: ["http://127.0.0.1:9999"] } },
      });
      const ssrfText = (ssrfCall.result as { content: Array<{ text: string }> }).content[0]!.text;
      assert.match(ssrfText, /Blocked private\/local host/);

      const badMethod = await rpc({ jsonrpc: "2.0", id: 4, method: "unknown/method" });
      assert.equal((badMethod.error as { code: number }).code, -32601);
    } finally {
      child.stdin.end();
      rl.close();
      child.kill();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
