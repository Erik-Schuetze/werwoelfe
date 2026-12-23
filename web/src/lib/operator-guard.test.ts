import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkOperatorMutationRequest,
  isAllowedHostname,
  isPrivateOrLoopbackAddress,
  type OperatorGuardOptions,
} from "./operator-guard.ts";

function request(headers: Record<string, string>): { headers: Headers } {
  return { headers: new Headers(headers) };
}

function omit(headers: Record<string, string>, key: string): Record<string, string> {
  const copy = { ...headers };
  delete copy[key];
  return copy;
}

const SAME_ORIGIN_JSON = {
  host: "localhost:3000",
  origin: "http://localhost:3000",
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};

function allowed(headers: Record<string, string>, options: OperatorGuardOptions = {}): boolean {
  return checkOperatorMutationRequest(request(headers), options).ok;
}

function status(headers: Record<string, string>, options: OperatorGuardOptions = {}): number | "ok" {
  const result = checkOperatorMutationRequest(request(headers), options);
  return result.ok ? "ok" : result.status;
}

test("allows a same-origin JSON mutation on localhost and private IP literals", () => {
  assert.equal(allowed(SAME_ORIGIN_JSON), true);
  for (const host of [
    "localhost:3000",
    "127.0.0.1:3000",
    "10.0.0.5:3000",
    "172.16.4.2:3000",
    "192.168.1.20:3000",
    "[::1]:3000",
  ]) {
    assert.equal(
      allowed({
        host,
        origin: `http://${host}`,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      }),
      true,
      `expected host ${host} to be allowed`,
    );
  }
});

test("rejects public hostnames and public IPs (DNS rebinding)", () => {
  for (const host of ["evil.example:3000", "api.deepseek.com", "8.8.8.8:3000", "werwoelfe.example.com"]) {
    assert.equal(status({ ...SAME_ORIGIN_JSON, host, origin: `http://${host}` }), 403, host);
  }
  // A missing or malformed Host is refused too.
  assert.equal(status({ ...SAME_ORIGIN_JSON, host: "" }), 403);
  assert.equal(status({ ...SAME_ORIGIN_JSON, host: "evil.example@localhost:3000" }), 403);
});

test("accepts explicitly allow-listed extra hosts", () => {
  const headers = {
    ...SAME_ORIGIN_JSON,
    host: "werwoelfe.internal:3000",
    origin: "http://werwoelfe.internal:3000",
  };
  assert.equal(status(headers), 403);
  assert.equal(status(headers, { allowedHosts: ["werwoelfe.internal"] }), "ok");
  assert.equal(status(headers, { allowedHosts: ["other.internal"] }), 403);
});

test("rejects cross-origin and cross-site requests", () => {
  assert.equal(status({ ...SAME_ORIGIN_JSON, origin: "http://evil.example" }), 403);
  assert.equal(status({ ...SAME_ORIGIN_JSON, origin: "http://localhost:3001" }), 403);
  assert.equal(status({ ...SAME_ORIGIN_JSON, origin: "null" }), 403);
  assert.equal(status({ ...SAME_ORIGIN_JSON, "sec-fetch-site": "cross-site" }), 403);
  assert.equal(status({ ...SAME_ORIGIN_JSON, "sec-fetch-site": "same-site" }), 403);
  // Origin `https://localhost` is not the same authority as Host `localhost:3000`.
  assert.equal(status({ ...SAME_ORIGIN_JSON, origin: "https://localhost" }), 403);
});

test("allows non-browser requests with no Origin header", () => {
  const headers = omit(omit(SAME_ORIGIN_JSON, "origin"), "sec-fetch-site");
  assert.equal(allowed(headers), true);
  assert.equal(status({ ...headers, "sec-fetch-site": "cross-site" }), 403);
});

test("requires JSON Content-Type for JSON bodies", () => {
  for (const contentType of [
    undefined,
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
  ]) {
    const headers: Record<string, string> = { ...SAME_ORIGIN_JSON };
    if (contentType === undefined) {
      delete headers["content-type"];
    } else {
      headers["content-type"] = contentType;
    }
    assert.equal(status(headers, { requireJson: true }), 415, String(contentType));
  }
  assert.equal(
    allowed({ ...SAME_ORIGIN_JSON, "content-type": "application/json; charset=utf-8" }, { requireJson: true }),
    true,
  );
});

test("refuses a non-JSON Content-Type even on a bodyless mutation", () => {
  const headers = { ...SAME_ORIGIN_JSON, "content-type": "application/x-www-form-urlencoded" };
  assert.equal(status(headers, { requireJson: false }), 415);
  const withoutType = omit(SAME_ORIGIN_JSON, "content-type");
  assert.equal(allowed(withoutType, { requireJson: false }), true);
});

test("bearer token is optional when unset and required when configured", () => {
  assert.equal(allowed(SAME_ORIGIN_JSON, { token: "" }), true);
  assert.equal(allowed(SAME_ORIGIN_JSON, { token: "s3cret" }), false);
  assert.equal(status(SAME_ORIGIN_JSON, { token: "s3cret" }), 401);

  const good = { ...SAME_ORIGIN_JSON, authorization: "Bearer s3cret" };
  assert.equal(allowed(good, { token: "s3cret" }), true);
  assert.equal(allowed({ ...SAME_ORIGIN_JSON, authorization: "bearer s3cret" }, { token: "s3cret" }), true);
  assert.equal(status({ ...SAME_ORIGIN_JSON, authorization: "Bearer wrong" }, { token: "s3cret" }), 401);
  assert.equal(status({ ...SAME_ORIGIN_JSON, authorization: "Basic s3cret" }, { token: "s3cret" }), 401);

  const failure = checkOperatorMutationRequest(request(SAME_ORIGIN_JSON), { token: "s3cret" });
  assert.equal(failure.ok, false);
  if (!failure.ok) {
    assert.match(failure.headers?.["WWW-Authenticate"] ?? "", /^Bearer /);
  }
});

test("private address classifier covers the documented ranges", () => {
  for (const address of [
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.1.1",
    "100.64.0.1",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "::ffff:192.168.1.10",
    "::ffff:c0a8:10a",
  ]) {
    assert.equal(isPrivateOrLoopbackAddress(address), true, address);
  }
  for (const address of ["8.8.8.8", "172.32.0.1", "192.169.0.1", "2001:db8::1", "::ffff:8.8.8.8"]) {
    assert.equal(isPrivateOrLoopbackAddress(address), false, address);
  }
  assert.equal(isAllowedHostname("localhost"), true);
  assert.equal(isAllowedHostname("app.localhost"), true);
  assert.equal(isAllowedHostname("example.com"), false);
});
