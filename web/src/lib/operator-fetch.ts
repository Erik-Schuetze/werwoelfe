/**
 * Client-side helper for the operator console's mutating requests.
 *
 * When `WERWOELFE_OPERATOR_TOKEN` is enabled on the server, mutations require
 * `Authorization: Bearer <token>`. The bundled UI has no build-time copy of
 * the token: the first time the server answers 401 it asks the operator for
 * the token (once), keeps it in this browser's localStorage, and retries. With
 * no token configured the 401 path never triggers and the UI behaves as before.
 */

const STORAGE_KEY = "werwoelfe.operatorToken";

function readToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, token);
  } catch {
    // Private-mode storage failures are fine: the retry still sends the token.
  }
}

/** Build request init with the bearer token (if any) merged into headers. */
export function withOperatorToken(init: RequestInit, token: string | null): RequestInit {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return { ...init, headers };
}

/**
 * `fetch` for operator mutations: attach the stored bearer token, and on a 401
 * prompt for it, store it, and retry once.
 */
export async function operatorFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const first = await fetch(input, withOperatorToken(init, readToken()));
  if (first.status !== 401 || typeof window === "undefined") {
    return first;
  }
  const entered = window.prompt(
    "This operator requires a bearer token. Enter WERWOELFE_OPERATOR_TOKEN:",
  );
  const token = entered?.trim();
  if (!token) {
    return first;
  }
  storeToken(token);
  return fetch(input, withOperatorToken(init, token));
}
