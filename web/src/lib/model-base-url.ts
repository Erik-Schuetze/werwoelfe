/**
 * The model endpoint allowlist, mirrored from the Go engine.
 *
 * The engine sends `Authorization: Bearer <DEEPSEEK_API_KEY>` to
 * `model.base_url + "/chat/completions"`, so an arbitrary base URL is a direct
 * API-key exfiltration primitive (and an SSRF primitive from the game pod).
 * The operator console validates `model.base_url` here before it ever writes a
 * run's configuration, and the engine validates it again before sending a
 * request.
 *
 * Dependency-free (no `server-only`, no zod), so bare `node --test` can load
 * it; `schema.ts` is the server-only consumer.
 */

export const ALLOWED_MODEL_BASE_URL = "https://api.deepseek.com";

/**
 * True only for the canonical DeepSeek origin (optionally with a trailing
 * slash or the explicit default HTTPS port). Rejects other schemes, lookalike
 * hosts, userinfo, paths, queries, fragments and embedded whitespace.
 */
export function isAllowedModelBaseUrl(value: string): boolean {
  if (value.length === 0 || value.length > 256) {
    return false;
  }
  if (value !== value.trim()) {
    return false;
  }
  // Reject control characters, whitespace and backslashes outright: URL
  // parsers disagree on treating `\` as `/` for special schemes, and none of
  // them belong in an origin-only URL.
  if (/[\x00-\x20\x7f\\]/.test(value)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") {
    return false;
  }
  if (url.username !== "" || url.password !== "") {
    return false;
  }
  if (url.hostname !== "api.deepseek.com") {
    return false;
  }
  if (url.port !== "" && url.port !== "443") {
    return false;
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    return false;
  }
  if (url.search !== "" || url.hash !== "") {
    return false;
  }
  return true;
}
