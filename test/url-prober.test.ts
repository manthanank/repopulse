import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { probeSingleUrl, probeUrls, validateProbeUrl } from "../dist/index.js";

describe("url-prober", () => {
  it("blocks private, loopback, metadata, and non-http URLs (SSRF guard)", () => {
    assert.equal(validateProbeUrl("http://127.0.0.1:8080").ok, false);
    assert.equal(validateProbeUrl("http://localhost:3000").ok, false);
    assert.equal(validateProbeUrl("http://169.254.169.254/latest/meta-data/").ok, false);
    assert.equal(validateProbeUrl("http://10.0.0.5").ok, false);
    assert.equal(validateProbeUrl("http://192.168.1.1").ok, false);
    assert.equal(validateProbeUrl("http://[::1]:8080").ok, false);
    assert.equal(validateProbeUrl("file:///etc/passwd").ok, false);
    assert.equal(validateProbeUrl("https://example.com").ok, true);
  });

  it("detects healthy 200s, HTTP 404s, and Vercel/Netlify host error pages", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes("ok.example")) {
        return new Response("<html><h1>Hello</h1></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      if (u.includes("vercel-dead.example")) {
        return new Response("DEPLOYMENT_NOT_FOUND", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      }
      return new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });
    };

    const okRes = await probeSingleUrl("https://ok.example", { fetchImpl: fakeFetch });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 200);

    const deadRes = await probeSingleUrl("https://vercel-dead.example", { fetchImpl: fakeFetch });
    assert.equal(deadRes.ok, false);
    assert.match(deadRes.error ?? "", /DEPLOYMENT_NOT_FOUND/);

    const batch = await probeUrls(
      ["https://ok.example", "https://notfound.example", "http://127.0.0.1"],
      { fetchImpl: fakeFetch },
    );
    assert.equal(batch[0]?.ok, true);
    assert.equal(batch[1]?.ok, false);
    assert.ok(batch[2]?.blockedReason);
  });
});
