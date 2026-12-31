import dns from "node:dns/promises";
import net from "node:net";
import type { UrlProbeResult } from "./types.js";

const MAX_REDIRECT_HOPS = 5;
const MAX_BODY_SAMPLE_BYTES = 4_000;

const HOST_ERROR_SIGNATURES = [
  /DEPLOYMENT_NOT_FOUND/i,
  /Site Not Found/i,
  /This page could not be found/i,
  /There isn't a GitHub Pages site here/i,
];

function isPrivateIpv4(ip: string): boolean {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!parts) return false;
  const nums = [Number(parts[1]), Number(parts[2]), Number(parts[3]), Number(parts[4])];
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = nums as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 (and TEST-NET-1 subset)
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a >= 224) return true; // Multicast & reserved 224.0.0.0/4+
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split("%")[0] ?? "";
  if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:0" || ip === "0:0:0:0:0:0:0:1") {
    return true;
  }
  // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
  if (/^(fc|fd|fe[89ab]|ff)/i.test(ip)) return true;

  // IPv4-mapped IPv6 dotted form: ::ffff:127.0.0.1
  const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  if (mappedDotted?.[1]) return isPrivateIpv4(mappedDotted[1]);

  // IPv4-mapped IPv6 hex form: ::ffff:7f00:1 or 0:0:0:0:0:ffff:7f00:1
  const mappedHex = /^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (mappedHex?.[1] && mappedHex?.[2]) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateIpv4(ipv4);
  }
  return false;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  const ipVer = net.isIP(h);
  if (ipVer === 4) return isPrivateIpv4(h);
  if (ipVer === 6) return isPrivateIpv6(h);
  return false;
}

async function checkResolvedAddresses(hostname: string): Promise<string | null> {
  const bare = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (net.isIP(bare) !== 0) {
    return isPrivateOrLocalHostname(bare) ? `Blocked private/local IP '${bare}'` : null;
  }
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(bare, { all: true, verbatim: true });
  } catch {
    return `DNS resolution failed for '${bare}'`;
  }
  if (records.length === 0) return `No DNS records found for '${bare}'`;
  for (const r of records) {
    if (isPrivateOrLocalHostname(r.address)) {
      return `Blocked host '${bare}' resolving to private/local IP '${r.address}'`;
    }
  }
  return null;
}

async function readBodySample(res: Response, maxBytes = MAX_BODY_SAMPLE_BYTES): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength >= remaining) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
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
  const allowPrivateHosts = options?.allowPrivateHosts ?? false;
  const check = validateProbeUrl(url, allowPrivateHosts);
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
    let currentUrl = check.parsed.toString();
    let res: Response | null = null;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const hopCheck = validateProbeUrl(currentUrl, allowPrivateHosts);
      if (!hopCheck.ok) {
        return {
          url,
          ok: false,
          status: null,
          finalUrl: null,
          latencyMs: Math.round(performance.now() - start),
          error: null,
          blockedReason: hopCheck.reason,
        };
      }
      if (!allowPrivateHosts && !options?.fetchImpl) {
        const dnsErr = await checkResolvedAddresses(hopCheck.parsed.hostname);
        if (dnsErr) {
          return {
            url,
            ok: false,
            status: null,
            finalUrl: null,
            latencyMs: Math.round(performance.now() - start),
            error: null,
            blockedReason: dnsErr,
          };
        }
      }

      res = await fetchFn(hopCheck.parsed.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "repopulse/0.1.0 (+https://github.com/manthanank/repopulse)" },
      });

      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => undefined);
        if (hop === MAX_REDIRECT_HOPS) {
          return {
            url,
            ok: false,
            status: res.status,
            finalUrl: currentUrl,
            latencyMs: Math.round(performance.now() - start),
            error: `Exceeded max redirect hops (${MAX_REDIRECT_HOPS})`,
            blockedReason: null,
          };
        }
        currentUrl = new URL(location, hopCheck.parsed).toString();
        continue;
      }
      break;
    }

    const latencyMs = Math.round(performance.now() - start);
    if (!res) {
      throw new Error("No HTTP response received");
    }
    const contentType = res.headers.get("content-type") ?? "";
    let bodySample = "";
    if (res.status >= 400 || contentType.includes("text/html") || contentType.includes("text/plain")) {
      bodySample = await readBodySample(res, MAX_BODY_SAMPLE_BYTES);
    } else {
      await res.body?.cancel().catch(() => undefined);
    }

    const hostErr = HOST_ERROR_SIGNATURES.find((re) => re.test(bodySample));
    if (hostErr) {
      return {
        url,
        ok: false,
        status: res.status,
        finalUrl: currentUrl,
        latencyMs,
        error: `Host error page detected (${hostErr.source})`,
        blockedReason: null,
      };
    }

    return {
      url,
      ok: res.status >= 200 && res.status < 400,
      status: res.status,
      finalUrl: currentUrl,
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
