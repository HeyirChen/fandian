import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, resolve } from "node:path";

export const ACCESS_COOKIE = "fandian_access";

export function getOrCreateMobileAccessToken(projectDir) {
  const configured = String(process.env.MOBILE_ACCESS_TOKEN || "").trim();
  if (configured.length >= 24) {
    return configured;
  }

  const tokenPath = resolve(projectDir, "data/mobile-access-token.txt");
  if (existsSync(tokenPath)) {
    const saved = readFileSync(tokenPath, "utf8").trim();
    if (saved.length >= 24) {
      return saved;
    }
  }

  mkdirSync(dirname(tokenPath), { recursive: true });
  const token = randomBytes(32).toString("base64url");
  writeFileSync(tokenPath, token, { encoding: "utf8", mode: 0o600 });
  return token;
}

export function safeTokenEqual(input, expected) {
  if (typeof input !== "string" || typeof expected !== "string") {
    return false;
  }
  const actualBuffer = Buffer.from(input);
  const expectedBuffer = Buffer.from(expected);
  return (
    actualBuffer.length === expectedBuffer.length &&
    timingSafeEqual(actualBuffer, expectedBuffer)
  );
}

export function parseCookies(req) {
  const result = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    result[part.slice(0, index).trim()] = decodeURIComponent(
      part.slice(index + 1).trim(),
    );
  }
  return result;
}

export function isLoopbackRequest(req) {
  const address = req.socket.remoteAddress || "";
  const socketIsLoopback =
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1";
  if (!socketIsLoopback) {
    return false;
  }

  // A loopback socket behind a reverse proxy is still a remote client. Requiring
  // a literal loopback Host and rejecting forwarding headers prevents localhost
  // bypasses such as DNS rebinding and public traffic relayed by a local proxy.
  const forwardedHeaders = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
  ];
  if (forwardedHeaders.some((name) => req.headers[name] !== undefined)) {
    return false;
  }

  const host = String(req.headers.host || "");
  try {
    const hostname = new URL(`http://${host}`).hostname.toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

export function getLanAddresses() {
  const preferred = String(process.env.MOBILE_HOST || "").trim();
  if (preferred) {
    return [preferred];
  }
  const addresses = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) {
        addresses.push(entry.address);
      }
    }
  }
  return [...new Set(addresses)];
}

export function applySecurityHeaders(req, res, pathname = "") {
  const developmentPage =
    pathname.startsWith("/styleguide") ||
    pathname === "/mobile" ||
    pathname === "/api/mobile-qr.svg";
  const scriptSource = developmentPage
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self'";

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()",
  );
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      scriptSource,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
}

export function isCrossOriginPost(req) {
  if (req.method === "GET" || req.method === "HEAD") {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) {
    return false;
  }
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true;
  }
}

export function accessCookie(token, secure = false) {
  return [
    `${ACCESS_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=604800",
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
}

export function isHttpsRequest(req) {
  const forwardedProto = String(
    req.headers["x-forwarded-proto"] || "",
  ).toLowerCase();
  if (/\bhttps\b/.test(forwardedProto)) {
    return true;
  }
  const forwarded = String(req.headers.forwarded || "").toLowerCase();
  if (/\bproto=https\b/.test(forwarded)) {
    return true;
  }
  return (
    req.headers["x-forwarded-ssl"] === "on" ||
    req.headers["front-end-https"] === "on" ||
    Boolean(req.socket.encrypted)
  );
}

export function createRateLimiter({ limit = 30, windowMs = 60_000 } = {}) {
  const buckets = new Map();
  return function allow(req) {
    const address = req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const current = buckets.get(address);
    if (!current || current.resetAt <= now) {
      buckets.set(address, { count: 1, resetAt: now + windowMs });
      return true;
    }
    current.count += 1;
    return current.count <= limit;
  };
}
