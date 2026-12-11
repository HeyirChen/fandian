import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "../src/db.mjs";
import { createAppServer } from "../server.mjs";
import {
  accessCookie,
  createRateLimiter,
  isHttpsRequest,
  isLoopbackRequest,
  safeTokenEqual,
} from "../src/security.mjs";

async function withServer(fn) {
  const db = createDb({ dbPath: ":memory:" });
  const accessToken = "mobile-test-token-1234567890";
  const server = createAppServer({
    db,
    accessToken,
    mobilePort: 3000,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn({
      db,
      accessToken,
      base: `http://127.0.0.1:${port}`,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("主页面和 API 返回基础安全响应头", async () => {
  await withServer(async ({ base }) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  });
});

test("本机可以打开发送二维码的手机页", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/mobile`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /手机扫码吃饭/);
    assert.match(html, /<svg/);
    assert.doesNotMatch(html, /accessToken/);
  });
});

test("跨站 POST 在进入业务逻辑前被拒绝", async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/api/decide`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://evil.example",
      },
      body: JSON.stringify({ request: "随便" }),
    });
    assert.equal(response.status, 403);
    assert.match((await response.json()).error, /跨站请求/);
  });
});

test("访问 Cookie 启用 HttpOnly 和 SameSite", () => {
  const cookie = accessCookie("abc-token", false);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\//);
  assert.doesNotMatch(cookie, /Secure/);
});

test("访问令牌使用定长安全比较", () => {
  assert.equal(safeTokenEqual("same-value", "same-value"), true);
  assert.equal(safeTokenEqual("short", "longer-value"), false);
  assert.equal(safeTokenEqual("", "expected"), false);
});

test("非法访问尝试会被限速", () => {
  const allow = createRateLimiter({ limit: 2, windowMs: 60_000 });
  const request = { socket: { remoteAddress: "10.0.0.8" } };
  assert.equal(allow(request), true);
  assert.equal(allow(request), true);
  assert.equal(allow(request), false);
});

test("本机权限只认可字面回环地址，并拒绝代理转发", () => {
  const base = {
    socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "127.0.0.1:3000" },
  };
  assert.equal(isLoopbackRequest(base), true);
  assert.equal(
    isLoopbackRequest({ ...base, headers: { host: "localhost:3000" } }),
    true,
  );
  assert.equal(
    isLoopbackRequest({ ...base, headers: { host: "evil.example:3000" } }),
    false,
  );
  assert.equal(
    isLoopbackRequest({
      ...base,
      headers: { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.8" },
    }),
    false,
  );
  assert.equal(
    isLoopbackRequest({
      ...base,
      socket: { remoteAddress: "10.0.0.8" },
    }),
    false,
  );
});

test("公网反向代理的 HTTPS 协议能被识别", () => {
  assert.equal(
    isHttpsRequest({
      headers: { "x-forwarded-proto": "https" },
      socket: {},
    }),
    true,
  );
  assert.equal(
    isHttpsRequest({
      headers: { "x-forwarded-proto": "https, http" },
      socket: {},
    }),
    true,
  );
  assert.equal(
    isHttpsRequest({
      headers: { forwarded: "for=203.0.113.8;proto=https" },
      socket: {},
    }),
    true,
  );
  assert.equal(
    isHttpsRequest({
      headers: { "x-forwarded-proto": "http" },
      socket: {},
    }),
    false,
  );
});
