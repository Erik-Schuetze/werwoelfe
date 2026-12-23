/**
 * The request-level guard for the operator console's mutating API routes.
 *
 * The operator API is intentionally unauthenticated for trusted-LAN use, and a
 * browser on the LAN can be induced to send a cross-site request (a simple
 * form/text POST, or DNS rebinding to the LAN address under a public hostname).
 * This module is the dependency-free policy behind the server-side wrapper in
 * `server/operator-guard.ts`. It enforces, in order:
 *
 *  1. **Host**: the Host header must name `localhost`, a loopback/private IP
 *     literal (IPv4 or IPv6), or an explicitly configured extra hostname. A
 *     public hostname is refused, which defeats DNS rebinding.
 *  2. **Origin / Fetch Metadata**: a present Origin must match the Host
 *     authority, and `Sec-Fetch-Site` must not be cross-origin/cross-site.
 *  3. **Content-Type**: JSON bodies must be declared `application/json`, which
 *     blocks HTML form / `text/plain` "simple" cross-site requests (and any
 *     explicit non-JSON Content-Type is refused).
 *  4. **Optional bearer token**: when configured, `Authorization: Bearer …`
 *     must match it.
 *
 * No `server-only` import, so bare `node --test` can exercise it directly.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export type OperatorGuardOptions = {
  /** Extra hostnames/IP literals allowed in Host, e.g. an internal Service name. */
  allowedHosts?: readonly string[];
  /** When non-empty, mutations require `Authorization: Bearer <token>`. */
  token?: string;
  /** Require a JSON Content-Type (true for routes that read a JSON body). */
  requireJson?: boolean;
};

export type OperatorGuardFailure = {
  ok: false;
  status: 401 | 403 | 415;
  error: string;
  headers?: Record<string, string>;
};

export type OperatorGuardResult = { ok: true } | OperatorGuardFailure;

export type OperatorRequestLike = {
  headers: { get(name: string): string | null };
};

function failure(
  status: OperatorGuardFailure["status"],
  error: string,
  headers?: Record<string, string>,
): OperatorGuardFailure {
  return headers ? { ok: false, status, error, headers } : { ok: false, status, error };
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/** A loopback, RFC1918 private, link-local or CGNAT IPv4/IPv6 literal. */
export function isPrivateOrLoopbackAddress(hostname: string): boolean {
  const value = stripBrackets(hostname).toLowerCase();
  const family = isIP(value);
  if (family === 4) {
    const parts = value.split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false;
    }
    const [a, b] = parts;
    return (
      a === 127 || // 127.0.0.0/8 loopback
      a === 10 || // 10.0.0.0/8 private
      (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12 private
      (a === 192 && b === 168) || // 192.168.0.0/16 private
      (a === 169 && b === 254) || // 169.254.0.0/16 link-local
      (a === 100 && b >= 64 && b <= 127) // 100.64.0.0/10 CGNAT
    );
  }
  if (family === 6) {
    if (value === "::1") {
      return true;
    }
    // IPv4-mapped IPv6, either dotted (::ffff:192.168.1.10) or the hex form
    // WHATWG URL serialization produces (::ffff:c0a8:10a).
    const dottedMapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dottedMapped) {
      return isPrivateOrLoopbackAddress(dottedMapped[1]);
    }
    const hexMapped = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const high = Number.parseInt(hexMapped[1], 16);
      const low = Number.parseInt(hexMapped[2], 16);
      const mapped = `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
      return isPrivateOrLoopbackAddress(mapped);
    }
    const firstGroup = value.split(":")[0];
    if (firstGroup.length >= 2) {
      const prefix = Number.parseInt(firstGroup.slice(0, 2), 16);
      if (!Number.isNaN(prefix)) {
        if ((prefix & 0xfe) === 0xfc) {
          return true; // fc00::/7 unique local
        }
        if (/^fe[89ab]/.test(value)) {
          return true; // fe80::/10 link-local
        }
      }
    }
    return false;
  }
  return false;
}

function normalizeAllowedEntry(entry: string): string {
  const value = entry.trim().toLowerCase();
  if (!value) {
    return "";
  }
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? "" : value.slice(1, end);
  }
  if (isIP(value) !== 0) {
    return value;
  }
  const colon = value.indexOf(":");
  if (colon !== -1 && colon === value.lastIndexOf(":") && /^\d+$/.test(value.slice(colon + 1))) {
    return value.slice(0, colon);
  }
  return value;
}

/** True when `hostname` is localhost, a loopback/private IP literal, or allow-listed. */
export function isAllowedHostname(hostname: string, allowedHosts: readonly string[] = []): boolean {
  const normalized = stripBrackets(hostname).toLowerCase();
  if (!normalized) {
    return false;
  }
  if (normalized === "localhost" || normalized.endsWith(".localhost")) {
    return true;
  }
  if (isPrivateOrLoopbackAddress(normalized)) {
    return true;
  }
  return allowedHosts.some((entry) => {
    const allowed = normalizeAllowedEntry(entry);
    return allowed !== "" && normalized === allowed;
  });
}

type ParsedHost = { raw: string; host: string; hostname: string };

function parseHostHeader(rawHost: string): ParsedHost | null {
  const value = rawHost.trim();
  if (!value || value !== rawHost) {
    return null;
  }
  if (/[\s/\\@?#]/.test(value)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(`http://${value}`);
  } catch {
    return null;
  }
  if (url.username || url.password || url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    return null;
  }
  const hostname = stripBrackets(url.hostname.toLowerCase());
  if (!hostname) {
    return null;
  }
  return { raw: value, host: url.host.toLowerCase(), hostname };
}

function isJsonContentType(value: string): boolean {
  return value.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

function tokensEqual(expected: string, provided: string): boolean {
  const a = createHash("sha256").update(expected, "utf8").digest();
  const b = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(a, b);
}

/**
 * Check one mutating operator request against Host, Origin/Fetch-Metadata,
 * Content-Type and the optional bearer token.
 */
export function checkOperatorMutationRequest(
  request: OperatorRequestLike,
  options: OperatorGuardOptions = {},
): OperatorGuardResult {
  const headers = request.headers;

  // 1. Host must be local/private (or explicitly allow-listed), never a public hostname.
  const rawHost = headers.get("host");
  if (!rawHost) {
    return failure(403, "Operator requests must include a local Host header.");
  }
  const host = parseHostHeader(rawHost);
  if (!host || !isAllowedHostname(host.hostname, options.allowedHosts ?? [])) {
    return failure(403, "Operator requests must target localhost or a private network address.");
  }

  // 2. Reject cross-origin/cross-site browser requests. Non-browser clients send
  //    no Origin/Sec-Fetch-Site and remain protected by Host, Content-Type and
  //    the optional bearer token.
  const fetchSite = headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return failure(403, "Cross-origin operator requests are not allowed.");
  }
  const origin = headers.get("origin");
  if (origin !== null) {
    const value = origin.trim();
    if (!value || value.toLowerCase() === "null") {
      return failure(403, "Cross-origin operator requests are not allowed.");
    }
    let originUrl: URL;
    try {
      originUrl = new URL(value);
    } catch {
      return failure(403, "Cross-origin operator requests are not allowed.");
    }
    if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
      return failure(403, "Cross-origin operator requests are not allowed.");
    }
    if (
      originUrl.username ||
      originUrl.password ||
      originUrl.pathname !== "/" ||
      originUrl.search !== "" ||
      originUrl.hash !== ""
    ) {
      return failure(403, "Cross-origin operator requests are not allowed.");
    }
    let hostUrl: URL;
    try {
      hostUrl = new URL(`${originUrl.protocol}//${host.raw}`);
    } catch {
      return failure(403, "Cross-origin operator requests are not allowed.");
    }
    if (hostUrl.host.toLowerCase() !== originUrl.host.toLowerCase()) {
      return failure(403, "Cross-origin operator requests are not allowed.");
    }
  }

  // 3. JSON Content-Type blocks simple cross-site form/text requests; an
  //    explicit non-JSON type is refused even on bodyless routes.
  const contentType = headers.get("content-type");
  if (options.requireJson) {
    if (contentType === null || !isJsonContentType(contentType)) {
      return failure(415, "Operator requests with a body must use Content-Type: application/json.");
    }
  } else if (contentType !== null && !isJsonContentType(contentType)) {
    return failure(415, "Operator requests must use Content-Type: application/json when sending a body.");
  }

  // 4. Optional bearer token. When set, it is required on every mutation.
  const expectedToken = options.token?.trim() ?? "";
  if (expectedToken !== "") {
    const authorization = headers.get("authorization");
    const match = authorization ? /^Bearer\s+(.+)$/i.exec(authorization.trim()) : null;
    if (!match || !tokensEqual(expectedToken, match[1].trim())) {
      return failure(401, "A valid operator bearer token is required.", {
        "WWW-Authenticate": 'Bearer realm="werwoelfe-operator"',
      });
    }
  }

  return { ok: true };
}
