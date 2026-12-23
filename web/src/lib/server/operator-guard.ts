import "server-only";

import { isViewerMode } from "@/lib/mode";
import { checkOperatorMutationRequest } from "@/lib/operator-guard";

/**
 * Server-side wrapper around the request guard in `lib/operator-guard.ts`.
 *
 * Reads the live environment on each call so a misconfigured deployment or a
 * rotated token cannot be masked by a module-scope snapshot, and preserves the
 * viewer's 404 answer for every operator route even if the proxy gate were
 * bypassed.
 *
 * `WERWOELFE_OPERATOR_TOKEN` is the canonical bearer-token variable;
 * `WERWOELF00FE_OPERATOR_TOKEN` is accepted as an alias for older configs.
 * `WERWOELFE_OPERATOR_ALLOWED_HOSTS` is an optional comma-separated list of
 * additional Host values (e.g. an internal Service DNS name) beyond the
 * default localhost / loopback / private-IP literals.
 */

const OPERATOR_TOKEN_ENV = ["WERWOELFE_OPERATOR_TOKEN", "WERWOELF00FE_OPERATOR_TOKEN"] as const;
const OPERATOR_ALLOWED_HOSTS_ENV = "WERWOELFE_OPERATOR_ALLOWED_HOSTS";

export function configuredOperatorToken(): string {
  for (const name of OPERATOR_TOKEN_ENV) {
    const value = process.env[name]?.trim();
    if (value) {
      return value;
    }
  }
  return "";
}

export function configuredOperatorAllowedHosts(): string[] {
  return (process.env[OPERATOR_ALLOWED_HOSTS_ENV] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Guard a mutating operator route. Returns a Response to send (404 in viewer
 * mode, or the guard's 401/403/415) or `null` when the request may proceed.
 */
export function guardOperatorMutation(
  request: Request,
  options: { requireJson?: boolean } = {},
): Response | null {
  if (isViewerMode()) {
    return Response.json({ error: "Not found." }, { status: 404 });
  }
  const result = checkOperatorMutationRequest(request, {
    allowedHosts: configuredOperatorAllowedHosts(),
    token: configuredOperatorToken(),
    requireJson: options.requireJson ?? true,
  });
  if (result.ok) {
    return null;
  }
  return Response.json(
    { error: result.error },
    result.headers ? { status: result.status, headers: result.headers } : { status: result.status },
  );
}
