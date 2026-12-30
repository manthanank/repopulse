import type { UrlProbeResult } from "./types.js";

const HOST_ERROR_SIGNATURES = [
  /DEPLOYMENT_NOT_FOUND/i,
  /Site Not Found/i,
  /This page could not be found/i,
  /There isn't a GitHub Pages site here/i,
];

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) return true;

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export interface ProbeOptions {
  timeoutMs?: number;
  concurrency?: number;
  allowPrivateHosts?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * Validates that a URL uses http(s) and does not point at loopback/RFC1918/metadata hosts.
 */
export function validateProbeUrl(rawUrl: string, allowPrivateHosts = false): { ok: true; parsed: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL syntax" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `Unsupported protocol '${parsed.protocol}' (http/https only)` };
  }
  if (!allowPrivateHosts && isPrivateOrLocalHostname(parsed.hostname)) {
    return { ok: false, reason: `Blocked private/local host '${parsed.hostname}'` };
  }
  return { ok: true, parsed };
}

export async function probeSingleUrl(url: string, options?: ProbeOptions): Promise<UrlProbeResult> {
  const check = validateProbeUrl(url, options?.allowPrivateHosts ?? false);
  if (!check.ok) {
    return {
      url,
      ok: false,
      status: null,
      finalUrl: null,
      latencyMs: 0,
      error: null,
      blockedReason: check.reason,
    };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const start = performance.now();

  try {
    let res = await fetchFn(check.parsed.toString(), {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "repopulse/0.1.0 (+https://github.com/manthanank/repopulse)" },
    });
    const latencyMs = Math.round(performance.now() - start);
    const contentType = res.headers.get("content-type") ?? "";
    let bodySample = "";
    if (res.status >= 400 || contentType.includes("text/html") || contentType.includes("text/plain")) {
      bodySample = (await res.text()).slice(0, 4_000);
    }

    const hostErr = HOST_ERROR_SIGNATURES.find((re) => re.test(bodySample));
    if (hostErr) {
      return {
        url,
        ok: false,
        status: res.status,
        finalUrl: res.url || url,
        latencyMs,
        error: `Host error page detected (${hostErr.source})`,
        blockedReason: null,
      };
    }

    return {
      url,
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      finalUrl: res.url || url,
      latencyMs,
      error: res.status >= 400 ? `HTTP ${res.status}` : null,
      blockedReason: null,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    const msg =
      err instanceof Error && err.name === "AbortError"
        ? `Timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : String(err);
    return {
      url,
      ok: false,
      status: null,
      finalUrl: null,
      latencyMs,
      error: msg,
      blockedReason: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeUrls(
  urls: readonly string[],
  options?: ProbeOptions,
): Promise<UrlProbeResult[]> {
  const unique = [...new Set(urls.map((u) => u.trim()).filter(Boolean))];
  const concurrency = Math.max(1, Math.min(options?.concurrency ?? 6, 20));
  const results: UrlProbeResult[] = new Array(unique.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= unique.length) return;
      results[idx] = await probeSingleUrl(unique[idx]!, options);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, unique.length)) }, () => worker()),
  );
  return results;
}
