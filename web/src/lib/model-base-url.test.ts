import assert from "node:assert/strict";
import { test } from "node:test";

import { isAllowedModelBaseUrl } from "./model-base-url.ts";

test("accepts only the canonical DeepSeek https origin", () => {
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com"), true);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com/"), true);
  assert.equal(isAllowedModelBaseUrl("https://API.DEEPSEEK.COM"), true);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com:443"), true);
});

test("rejects other schemes and lookalike hosts", () => {
  assert.equal(isAllowedModelBaseUrl("http://api.deepseek.com"), false);
  assert.equal(isAllowedModelBaseUrl("http://127.0.0.1:8080"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com.evil.example"), false);
  assert.equal(isAllowedModelBaseUrl("https://evil-api.deepseek.com"), false);
  assert.equal(isAllowedModelBaseUrl("https://evil.example"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com."), false);
});

test("rejects userinfo, paths, queries and fragments", () => {
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com@evil.example"), false);
  assert.equal(isAllowedModelBaseUrl("https://user:pass@api.deepseek.com"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com/v1"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com?x=1"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com#frag"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com:8443"), false);
});

test("rejects malformed and obfuscated values", () => {
  assert.equal(isAllowedModelBaseUrl(""), false);
  assert.equal(isAllowedModelBaseUrl("not a url"), false);
  assert.equal(isAllowedModelBaseUrl(" https://api.deepseek.com"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com "), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com\\@evil.example"), false);
  assert.equal(isAllowedModelBaseUrl("https://api.deepseek.com\n"), false);
});
