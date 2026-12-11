import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";
import {
  addDish,
  addDecisionEvent,
  createDb,
  getAllDishes,
  getFoodCategories,
  getMealCatalog,
  getProfile,
  getMetrics,
  getSession,
  getTeaBrands,
  listEvents,
  listTeaEvents,
  loadDemoMemory,
  saveProfile,
  saveSession,
  setDishAvailability,
  addEvent,
} from "./src/db.mjs";
import { runAgent, rejudge } from "./src/agent.mjs";
import { getLlmStatus } from "./src/llm.mjs";
import { chooseTea, teaWeekCount, acceptTea } from "./src/snack.mjs";
import { inferMealPeriod, parseLocalRequest } from "./src/intake.mjs";
import {
  ACCESS_COOKIE,
  accessCookie,
  applySecurityHeaders,
  createRateLimiter,
  getLanAddresses,
  getOrCreateMobileAccessToken,
  isHttpsRequest,
  isCrossOriginPost,
  isLoopbackRequest,
  parseCookies,
  safeTokenEqual,
} from "./src/security.mjs";

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 24) {
  throw new Error(`需要 Node.js 24 或更高版本，当前为 ${process.versions.node}`);
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(currentDir, "public");
const defaultDbPath = resolve(currentDir, "data/app.db");

function loadLocalEnv() {
  const envPath = resolve(currentDir, ".env");
  if (!existsSync(envPath)) {
    return;
  }
  const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]]) {
      continue;
    }
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function text(res, status, body, contentType = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function bodyJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) {
      throw new Error("请求内容过大");
    }
    chunks.push(chunk);
  }
  if (!chunks.length) {
    return {};
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("请求内容不是有效 JSON");
  }
}

function publicState(db, userId = "demo") {
  const events = [
    ...listEvents(db, 50, userId).filter((event) => event.eventType !== "tea"),
    ...listTeaEvents(db, 50, userId),
  ]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, 30);
  return {
    profile: getProfile(db, userId),
    dishes: getAllDishes(db, { includeUnavailable: true }).filter(
      (dish) => dish.category !== "drink" && dish.source !== "通用餐食目录",
    ),
    catalogCount: getMealCatalog(db).length,
    teaBrands: getTeaBrands(db),
    events,
    teaWeekCount: teaWeekCount(db, userId),
    llm: getLlmStatus(),
    dataNote: "种子菜品为演示录入，不代表真实食堂菜单；营养数据均为粗略估算。",
  };
}

function needsClarification(db, rawText, mealPeriod, userId = "demo") {
  const text = String(rawText || "").trim();
  if (/随便|你定|听你的/.test(text)) {
    return false;
  }
  const hasCategoryIntent = getFoodCategories(db).some((category) =>
    category.aliases.some((alias) => text.includes(alias)),
  );
  const hasCatalogIntent = getMealCatalog(db).some((item) =>
    text.includes(item.name) ||
    item.cuisines.some((cuisine) => text.includes(cuisine)) ||
    item.forms.some((form) => text.includes(form)),
  );
  const hasNeedIntent =
    /冷|热|暖|清淡|清爽|减脂|朋友|一起|聚餐|一个人|饿|饱|面|饭|轻食|火锅|砂锅|粥|西餐|日料|韩餐|东南亚|外国料理/.test(
      text,
    );
  if (hasCategoryIntent || hasCatalogIntent || hasNeedIntent) {
    return false;
  }
  const parsed = parseLocalRequest(text, {
    profile: getProfile(db, userId),
    mealPeriod,
  });
  const explicit = new Set(parsed.explicitFields || []);
  return (
    !explicit.has("budget") &&
    !explicit.has("spicyLimit") &&
    !explicit.has("mood") &&
    parsed.requestedTags.length === 0 &&
    parsed.excludeIngredients.length === 0
  );
}

function clarificationPayload(sessionId, mealPeriod) {
  return {
    status: "needs_clarification",
    dish: null,
    sessionId,
    question: "可以告诉我预算，以及今天想不想吃辣吗？",
    options: [
      { id: "budget-20-spicy-0", label: "20 元以内，不吃辣" },
      { id: "budget-20-spicy-1", label: "20 元以内，可以微辣" },
      { id: "use-profile-defaults", label: "按我的默认档案来" },
    ],
    constraints: { mealPeriod },
  };
}

function followUpReason(text) {
  if (/太贵|贵了/.test(text)) return "expensive";
  if (/太慢|不想排队|等太久/.test(text)) return "wait";
  if (/吃腻/.test(text)) return "tired";
  if (/口味不合适|不好吃/.test(text)) return "taste";
  if (/换一个|换一顿/.test(text)) return "another";
  return null;
}

function readFilterOverrides(filters) {
  const overrides = {};
  if (!filters || typeof filters !== "object") return overrides;
  if (filters.servingMode) overrides.servingMode = String(filters.servingMode);
  if (Array.isArray(filters.requestedForms) && filters.requestedForms.length) {
    overrides.requestedForms = filters.requestedForms.map(String);
  }
  if (Array.isArray(filters.requestedCuisines) && filters.requestedCuisines.length) {
    overrides.requestedCuisines = filters.requestedCuisines.map(String);
  }
  if (filters.diningMode) overrides.diningMode = String(filters.diningMode);
  if (Object.prototype.hasOwnProperty.call(filters, "maxWait")) {
    overrides.maxWait = filters.maxWait == null ? null : Number(filters.maxWait);
  }
  if (Object.prototype.hasOwnProperty.call(filters, "budget")) {
    overrides.budget = filters.budget == null ? null : Number(filters.budget);
  }
  return overrides;
}

async function serveStatic(pathname, res) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = resolve(publicDir, relative);
  if (!filePath.startsWith(`${publicDir}${sep}`) && filePath !== publicDir) {
    text(res, 403, "Forbidden");
    return;
  }

  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
  };
  try {
    const body = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": types[extname(filePath)] || "application/octet-stream",
      "Content-Length": body.length,
      "Cache-Control": "no-cache",
    });
    res.end(body);
  } catch {
    text(res, 404, "Not found");
  }
}

async function renderMobilePage(accessToken, mobilePort) {
  const lanAddresses = getLanAddresses();
  const lanHost = lanAddresses[0];
  if (!lanHost) {
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>手机扫码</title>
      <body style="font-family:Microsoft YaHei,sans-serif;background:#fff3dd;padding:40px;color:#442f27">
      <h1>没有找到局域网地址</h1><p>请先连接 Wi-Fi，或在 .env 设置 MOBILE_HOST 后重启。</p></body></html>`;
  }

  const displayUrl = `http://${lanHost}:${mobilePort}/`;
  const scanUrl = `${displayUrl}?access=${encodeURIComponent(accessToken)}`;
  const qrSvg = await QRCode.toString(scanUrl, {
    type: "svg",
    margin: 1,
    width: 320,
    errorCorrectionLevel: "M",
    color: { dark: "#442f27", light: "#fffaf0" },
  });

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>放学小食堂 · 手机扫码</title>
  <style>
    body{margin:0;background:#efe0c8;font-family:"Yuanti SC","Microsoft YaHei",sans-serif;color:#442f27;padding:36px 18px}
    .card{max-width:560px;margin:0 auto;background:#fff3dd;border:3px solid #442f27;border-radius:38px;padding:30px;box-shadow:0 10px 0 rgba(68,47,39,.15)}
    h1{text-align:center;margin:0;font-size:28px;letter-spacing:.12em}
    .sub{text-align:center;color:#7d6558;font-size:12px;margin:6px 0 24px}
    .qr{width:min(360px,100%);margin:0 auto;padding:16px;background:#fffaf0;border:3px solid #442f27;border-radius:28px;box-sizing:border-box}
    .qr svg{display:block;width:100%;height:auto}
    .url{text-align:center;background:#f4c45f;border:2px solid #442f27;border-radius:14px;padding:10px 12px;margin:20px 0 12px;font-weight:700;overflow-wrap:anywhere}
    .note{font-size:12px;color:#7d6558;line-height:1.75}
    .tag{display:inline-block;background:#a9c59a;border:2px solid #442f27;border-radius:999px;padding:4px 9px;font-size:10px;margin-bottom:10px}
  </style>
</head>
<body><main class="card">
  <h1>手机扫码吃饭</h1>
  <p class="sub">手机和电脑要连同一个 Wi-Fi</p>
  <div class="qr">${qrSvg}</div>
  <div class="url">${displayUrl}</div>
  <p class="note"><span class="tag">安全访问</span><br>
  二维码包含随机生成的局域网访问凭证。扫码后会换成 HttpOnly Cookie，有效期 7 天。
  本页面只在电脑本机显示；二维码等同于访问门票，请不要截图转发。</p>
</main></body></html>`;
}

export function createRequestHandler({
  db,
  accessToken = process.env.MOBILE_ACCESS_TOKEN || "test-local-access-token",
  mobilePort = Number(process.env.PORT) || 3000,
} = {}) {
  const database = db || createDb({ dbPath: defaultDbPath });
  const accessLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });

  return async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    applySecurityHeaders(req, res, url.pathname);
    try {
      if (isCrossOriginPost(req)) {
        json(res, 403, { error: "跨站请求已拒绝" });
        return;
      }

      const localRequest = isLoopbackRequest(req);
      if (!localRequest) {
        const suppliedQueryToken = url.searchParams.get("access");
        if (suppliedQueryToken) {
          if (!accessLimiter(req)) {
            json(res, 429, { error: "尝试次数过多，请稍后再试" });
            return;
          }
          if (!safeTokenEqual(suppliedQueryToken, accessToken)) {
            json(res, 403, { error: "手机访问凭证无效" });
            return;
          }
          url.searchParams.delete("access");
          const location = `${url.pathname}${
            url.searchParams.toString() ? `?${url.searchParams}` : ""
          }`;
          res.setHeader(
            "Set-Cookie",
            accessCookie(
              accessToken,
              process.env.MOBILE_COOKIE_SECURE === "true" ||
                isHttpsRequest(req),
            ),
          );
          res.writeHead(303, {
            Location: location,
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }

        const cookieToken = parseCookies(req)[ACCESS_COOKIE];
        if (!safeTokenEqual(cookieToken, accessToken)) {
          if (!accessLimiter(req)) {
            json(res, 429, { error: "尝试次数过多，请稍后再试" });
            return;
          }
          json(res, 401, { error: "请先在电脑端打开手机扫码页" });
          return;
        }
      }

      if (req.method === "GET" && url.pathname === "/mobile") {
        if (!localRequest) {
          text(res, 403, "手机扫码页只能在电脑本机打开。");
          return;
        }
        const html = await renderMobilePage(accessToken, mobilePort);
        text(res, 200, html, "text/html; charset=utf-8");
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/entry") {
        res.writeHead(303, {
          Location: "/",
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        const userId = String(url.searchParams.get("userId") || "demo");
        json(res, 200, publicState(database, userId));
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/health") {
        json(res, 200, {
          ok: true,
          llm: getLlmStatus(),
          dishes: getAllDishes(database).length,
          catalog: getMealCatalog(database).length,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/decide") {
        const startedAt = performance.now();
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const requestText = String(input.request || "").trim();
        if (!requestText) {
          json(res, 400, { error: "请先说一句你现在的饭点需求" });
          return;
        }
        const sessionId = String(input.sessionId || crypto.randomUUID());
        const previous = getSession(database, sessionId, userId)?.state || {};
        const filterOverrides = readFilterOverrides(input.filters);
        const hasFilterPayload = Object.prototype.hasOwnProperty.call(
          input,
          "filters",
        );
        const inheritedFilters = hasFilterPayload
          ? {}
          : previous.filterOverrides || {};
        const combinedFilters = { ...inheritedFilters, ...filterOverrides };
        const mealPeriod = inferMealPeriod(
          requestText,
          input.mealPeriod || previous.mealPeriod,
        );
        let rawText = requestText;
        let result;

        if (input.answer === "use-profile-defaults") {
          rawText = "随便，按我的默认档案来";
        }
        const reason = previous.lastDishId ? followUpReason(requestText) : null;
        const structuredAnswer =
          input.answer && typeof input.answer === "object" ? input.answer : null;
        if (structuredAnswer && previous.lastDishId) {
          rawText = previous.lastRequest || requestText;
          if (structuredAnswer.type === "tag") {
            result = await runAgent({
              db: database,
              rawText,
              mealPeriod: previous.mealPeriod || mealPeriod,
              useLlm: input.useLlm === true,
              userId,
              overrides: {
                ...combinedFilters,
                requestedTags: [String(structuredAnswer.value)],
                avoidDishIds: [previous.lastDishId],
              },
            });
          } else if (
            structuredAnswer.type === "change" &&
            structuredAnswer.value === "tired"
          ) {
            result = await rejudge({
              db: database,
              rawText,
              mealPeriod: previous.mealPeriod || mealPeriod,
              rejectedDish: { id: previous.lastDishId },
              reason: "tired",
              userId,
              useLlm: input.useLlm === true,
              baseOverrides: {
                ...combinedFilters,
              },
            });
          } else {
            json(res, 400, { error: "无法识别的追问答案" });
            return;
          }
        } else if (reason) {
          rawText = previous.lastRequest || requestText;
          result = await rejudge({
            db: database,
            rawText,
            mealPeriod: previous.mealPeriod || mealPeriod,
            rejectedDish: { id: previous.lastDishId },
            reason,
            userId,
            useLlm: input.useLlm === true,
            baseOverrides: {
              ...combinedFilters,
            },
          });
        } else if (input.relaxation && previous.lastRequest) {
          rawText = previous.lastRequest;
          const overrides = {};
          Object.assign(overrides, combinedFilters);
          if (input.relaxation.type === "budget") {
            overrides.budget = Number(input.relaxation.value);
          } else if (input.relaxation.type === "wait") {
            overrides.maxWait = Number(input.relaxation.value);
          } else if (input.relaxation.type === "spicy") {
            overrides.spicyLimit = Number(input.relaxation.value);
          } else {
            json(res, 400, { error: "无法识别的放宽选项" });
            return;
          }
          result = await runAgent({
            db: database,
            rawText,
            mealPeriod: previous.mealPeriod || mealPeriod,
            useLlm: input.useLlm !== false,
            overrides,
            userId,
          });
        } else {
          if (
            previous.lastRequest &&
            /不想吃面|不吃面|不要吃面|别吃面/.test(requestText)
          ) {
            rawText = `${previous.lastRequest}，${requestText}`;
          }
          if (
            Object.keys(combinedFilters).length === 0 &&
            needsClarification(database, rawText, mealPeriod, userId)
          ) {
            const clarification = clarificationPayload(sessionId, mealPeriod);
            saveSession(database, sessionId, {
              lastRequest: rawText,
              mealPeriod,
              lastDishId: previous.lastDishId || null,
              lastStatus: "needs_clarification",
              filterOverrides: combinedFilters,
            }, userId);
            addDecisionEvent(database, {
              userId,
              sessionId,
              status: "needs_clarification",
              durationMs: performance.now() - startedAt,
            });
            json(res, 200, clarification);
            return;
          }
          result = await runAgent({
            db: database,
            rawText,
            mealPeriod,
            useLlm: input.useLlm !== false,
            userId,
            overrides: {
              ...combinedFilters,
            },
          });
        }

        result.sessionId = sessionId;
        if (/随便|你定|听你的/.test(requestText) && result.status === "recommended") {
          result.assumptions = [
            `预算按 ${result.constraints.budget} 元`,
            `等待按 ${result.constraints.maxWait} 分钟`,
            `辣度上限按 ${result.constraints.spicyLimit}`,
          ];
        }
        saveSession(database, sessionId, {
          lastRequest: rawText,
          mealPeriod: result.constraints?.mealPeriod || mealPeriod,
          lastDishId:
            result.status === "recommended"
              ? result.dish.id
              : previous.lastDishId || result.previousDishId || null,
          lastStatus: result.status,
          filterOverrides: combinedFilters,
        }, userId);
        addDecisionEvent(database, {
          userId,
          sessionId,
          dishId: result.dish?.id || null,
          status: result.status,
          durationMs: performance.now() - startedAt,
        });
        json(res, 200, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/rejudge") {
        const startedAt = performance.now();
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const sessionId = String(input.sessionId || crypto.randomUUID());
        const previous = getSession(database, sessionId, userId)?.state || {};
        if (
          input.sessionId &&
          previous.lastDishId &&
          previous.lastDishId !== input.dish?.id
        ) {
          json(res, 400, { error: "只能更换当前会话最近一次推荐" });
          return;
        }
        const mealPeriod = inferMealPeriod(
          input.request,
          input.mealPeriod || previous.mealPeriod,
        );
        const result = await rejudge({
          db: database,
          rawText: String(input.request || ""),
          mealPeriod,
          rejectedDish: input.dish,
          reason: input.reason,
          userId,
          useLlm: input.useLlm === true,
          baseOverrides: previous.filterOverrides || {},
        });
        result.sessionId = sessionId;
        saveSession(database, sessionId, {
          lastRequest: String(input.request || previous.lastRequest || ""),
          mealPeriod,
          lastDishId:
            result.status === "recommended"
              ? result.dish.id
              : result.previousDishId || previous.lastDishId || null,
          lastStatus: result.status,
          filterOverrides: previous.filterOverrides || {},
        }, userId);
        addDecisionEvent(database, {
          userId,
          sessionId,
          dishId: result.dish?.id || null,
          status: result.status,
          durationMs: performance.now() - startedAt,
        });
        json(res, 200, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/accept") {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const session = getSession(database, input.sessionId, userId)?.state;
        if (
          !session ||
          session.lastStatus !== "recommended" ||
          session.lastDishId !== input.dishId
        ) {
          json(res, 400, { error: "只能接受当前会话最近一次推荐" });
          return;
        }
        const mealPeriod = inferMealPeriod(input.request, input.mealPeriod);
        addEvent(database, {
          userId,
          dishId: input.dishId,
          eventType: "accepted",
          reason: null,
          requestText: String(input.request || ""),
          mealPeriod,
        });
        json(res, 200, { ok: true, state: publicState(database, userId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/rating") {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        if (!["liked", "average", "never_again"].includes(input.rating)) {
          json(res, 400, { error: "餐后评价必须是 liked、average 或 never_again" });
          return;
        }
        const session = getSession(database, input.sessionId, userId)?.state;
        if (
          !session ||
          session.lastStatus !== "recommended" ||
          session.lastDishId !== input.dishId
        ) {
          json(res, 400, { error: "只能评价当前会话最近一次推荐" });
          return;
        }
        addEvent(database, {
          userId,
          dishId: input.dishId,
          eventType: "rated",
          reason: input.rating,
          requestText: String(input.request || ""),
          mealPeriod: inferMealPeriod(input.request, input.mealPeriod),
        });
        json(res, 200, { ok: true, state: publicState(database, userId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/profile") {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const profile = saveProfile(database, input, userId);
        json(res, 200, { ok: true, profile, state: publicState(database, userId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/dishes") {
        const input = await bodyJson(req);
        const dish = addDish(database, input);
        const userId = String(input.userId || "demo");
        json(res, 201, { ok: true, dish, state: publicState(database, userId) });
        return;
      }

      const soldOutMatch = url.pathname.match(/^\/api\/dishes\/([^/]+)\/sold-out$/);
      if (req.method === "POST" && soldOutMatch) {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const dish = setDishAvailability(
          database,
          decodeURIComponent(soldOutMatch[1]),
          Boolean(input.available),
        );
        json(res, 200, {
          ok: true,
          dish,
          state: publicState(database, userId),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/demo-memory") {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const added = loadDemoMemory(database, userId);
        json(res, 200, { ok: true, added, state: publicState(database, userId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/tea/decide") {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const result = chooseTea(database, { userId });
        json(res, 200, result);
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/tea/accept") {
        const input = await bodyJson(req);
        const userId = String(input.userId || "demo");
        const count = acceptTea(database, input.brandId, userId);
        json(res, 200, { ok: true, weekCount: count, state: publicState(database, userId) });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/metrics") {
        const userId = String(url.searchParams.get("userId") || "demo");
        json(res, 200, getMetrics(database, userId));
        return;
      }

      if (req.method === "GET") {
        await serveStatic(url.pathname, res);
        return;
      }

      json(res, 404, { error: "接口不存在" });
    } catch (error) {
      const status = /不存在|缺失|无法识别|无效|过大|JSON|同名|已存在|只能/.test(
        error.message,
      )
        ? 400
        : 500;
      console.error(error);
      json(res, status, { error: error.message || "服务器内部错误" });
    }
  };
}

export function createAppServer(options = {}) {
  return createServer(createRequestHandler(options));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadLocalEnv();
  const port = Number(process.env.PORT) || 3000;
  const accessToken = getOrCreateMobileAccessToken(currentDir);
  const server = createAppServer({ accessToken, mobilePort: port });
  const host = process.env.HOST || "127.0.0.1";
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(`端口 ${port} 已被占用，请关闭占用进程或设置 PORT 后重试。`);
    } else {
      console.error(`服务启动失败：${error.message}`);
    }
    process.exitCode = 1;
  });
  const shutdown = () => {
    console.log("正在关闭饭点服务…");
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  server.listen(port, host, () => {
    console.log(`饭点已启动：http://${host}:${port}`);
    console.log(`本机扫码页：http://127.0.0.1:${port}/mobile`);
    const lanHost = getLanAddresses()[0];
    if (lanHost && !["127.0.0.1", "::1", "localhost"].includes(host)) {
      console.log(`手机访问地址：http://${lanHost}:${port}`);
    } else if (!lanHost) {
      console.log("未检测到局域网 IPv4 地址，请先连接 Wi-Fi。");
    } else {
      console.log("当前只监听本机；手机扫码前请设置 HOST=0.0.0.0。");
    }
    console.log(`模型状态：${getLlmStatus().mode}（${getLlmStatus().provider}）`);
  });
}
