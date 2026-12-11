import test from "node:test";
import assert from "node:assert/strict";
import { createDb, getProfile, getAllDishes } from "../src/db.mjs";
import { mergeLlmConstraints, parseLocalRequest } from "../src/intake.mjs";
import { checkHardConstraints } from "../src/decision.mjs";
import { createAppServer } from "../server.mjs";

test("P0-1 LLM 不能放宽本地已解析的预算和辣度", () => {
  const db = createDb({ dbPath: ":memory:" });
  const local = parseLocalRequest("15元以内，不吃辣", {
    profile: getProfile(db),
    mealPeriod: "lunch",
  });
  const merged = mergeLlmConstraints(local, {
    budget: 200,
    maxWait: 30,
    spicyLimit: 2,
  });

  assert.equal(merged.budget, 15);
  assert.equal(merged.spicyLimit, 0);

  const salad = getAllDishes(db).find((dish) => dish.name === "玉米鸡胸沙拉");
  assert.deepEqual(checkHardConstraints(salad, merged), ["budget"]);
});

test("P0-2 rejudge 只传 id 时仍保留预算且不推荐超预算菜品", async (t) => {
  const db = createDb({ dbPath: ":memory:" });
  const server = createAppServer({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const firstResponse = await fetch(`${base}/api/decide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "15元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    }),
  });
  const first = await firstResponse.json();

  const rejudgeResponse = await fetch(`${base}/api/rejudge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "15元以内，不吃辣",
      mealPeriod: "lunch",
      dish: { id: first.dish.id },
      reason: "expensive",
    }),
  });
  const rejudge = await rejudgeResponse.json();

  assert.equal(rejudgeResponse.status, 200);
  assert.equal(rejudge.constraints.budget, 15);
  assert.ok(rejudge.dish.price <= 15);
  assert.notEqual(rejudge.dish.id, first.dish.id);
});

test("P0-2 rejudge 忽略客户端伪造的价格和等待时间", async (t) => {
  const db = createDb({ dbPath: ":memory:" });
  const server = createAppServer({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const first = await fetch(`${base}/api/decide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "15元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    }),
  }).then((response) => response.json());

  const response = await fetch(`${base}/api/rejudge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "15元以内，不吃辣",
      mealPeriod: "lunch",
      dish: { id: first.dish.id, price: 1, waitMinutes: 1 },
      reason: "expensive",
    }),
  });
  const rejudge = await response.json();

  assert.equal(response.status, 200);
  assert.equal(rejudge.constraints.budget, 15);
  assert.ok(rejudge.dish.price <= 15);
});

test("P0-2 rejudge 找不到服务端菜品时返回 400", async (t) => {
  const db = createDb({ dbPath: ":memory:" });
  const server = createAppServer({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const response = await fetch(`http://127.0.0.1:${port}/api/rejudge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "15元以内，不吃辣",
      mealPeriod: "lunch",
      dish: { id: "not-a-real-dish", price: 1, waitMinutes: 1 },
      reason: "expensive",
    }),
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.match(body.error, /不存在/);
});
