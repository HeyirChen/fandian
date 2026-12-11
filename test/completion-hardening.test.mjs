import test from "node:test";
import assert from "node:assert/strict";
import {
  addDish,
  addEvent,
  addTeaEvent,
  createDb,
  getAllDishes,
  getFoodCategories,
  getProfile,
  getSession,
  listEvents,
  saveProfile,
  saveSession,
  setDishAvailability,
} from "../src/db.mjs";
import { teaWeekCount } from "../src/snack.mjs";
import { parseLocalRequest } from "../src/intake.mjs";
import { checkHardConstraints } from "../src/decision.mjs";
import { createAppServer } from "../server.mjs";

async function withServer(fn) {
  const db = createDb({ dbPath: ":memory:" });
  const server = createAppServer({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn({ db, base: `http://127.0.0.1:${port}` });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function post(base, path, body) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("2.4 种子达到 30-40 条，午餐晚餐有差异，常见场景候选不少于 10", () => {
  const db = createDb({ dbPath: ":memory:" });
  const dishes = getAllDishes(db);
  assert.ok(dishes.length >= 30 && dishes.length <= 40);
  assert.ok(dishes.some((dish) => dish.mealPeriods.includes("lunch")));
  assert.ok(dishes.some((dish) => !dish.mealPeriods.includes("lunch")));
  assert.ok(dishes.some((dish) => dish.mealPeriods.includes("dinner")));
  assert.ok(dishes.some((dish) => !dish.mealPeriods.includes("dinner")));
  assert.ok(getFoodCategories(db).length >= 10);
  assert.ok(dishes.every((dish) => !dish.canteen && !dish.window && !dish.location));
  assert.ok(
    dishes.filter(
      (dish) =>
        dish.mealPeriods.includes("lunch") &&
        dish.price <= 20 &&
        dish.waitMinutes <= 15 &&
        dish.spicyLevel === 0,
    ).length >= 10,
  );
});

test("2.4 重复加菜返回 400 和可读错误", async () => {
  await withServer(async ({ base }) => {
    const payload = {
      brand: "重复测试档口",
      canteen: "测试食堂",
      window: "测试窗口",
      location: "测试位置",
      name: "重复测试菜品",
      category: "rice",
      price: 12,
      waitMinutes: 6,
      spicyLevel: 0,
      ingredientsText: "米饭，青菜",
      tagsText: "清淡，热乎",
    };
    assert.equal((await post(base, "/api/dishes", payload)).status, 201);
    const duplicate = await post(base, "/api/dishes", payload);
    const body = await duplicate.json();
    assert.equal(duplicate.status, 400);
    assert.match(body.error, /同名菜品已存在/);
  });
});

test("2.4 未知营养返回 null，不会默认成 0", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const dish = addDish(db, {
    brand: "无营养档口",
    name: "营养未知测试菜",
    category: "rice",
    price: 12,
    waitMinutes: 6,
    ingredientsText: "米饭，青菜",
    tagsText: "清淡",
  });
  assert.equal(dish.caloriesEstimate, null);
  assert.equal(dish.sugarEstimate, null);
});

test("2.4 售罄菜品会退出推荐池", async () => {
  await withServer(async ({ db, base }) => {
    const dish = addDish(db, {
      brand: "售罄测试档口",
      name: "售罄测试菜",
      category: "rice",
      price: 12,
      waitMinutes: 6,
      ingredientsText: "米饭，青菜",
      tagsText: "清淡",
    });
    const response = await post(base, `/api/dishes/${dish.id}/sold-out`, {
      available: false,
    });
    assert.equal(response.status, 200);
    assert.equal(setDishAvailability(db, dish.id, false).available, false);
    assert.ok(!getAllDishes(db).some((item) => item.id === dish.id));
  });
});

test("2.6 用户记忆、奶茶次数和 session 相互隔离", () => {
  const db = createDb({ dbPath: ":memory:" });
  saveProfile(db, { defaultBudget: 10 }, "user-a");
  saveProfile(db, { defaultBudget: 30 }, "user-b");
  assert.equal(getProfile(db, "user-a").defaultBudget, 10);
  assert.equal(getProfile(db, "user-b").defaultBudget, 30);

  addEvent(db, {
    userId: "user-a",
    dishId: "rice-tomato-egg",
    eventType: "accepted",
    mealPeriod: "lunch",
  });
  assert.equal(listEvents(db, 20, "user-a").length, 1);
  assert.equal(listEvents(db, 20, "user-b").length, 0);

  addTeaEvent(db, { userId: "user-a", brandId: "heytea" });
  assert.equal(teaWeekCount(db, "user-a"), 1);
  assert.equal(teaWeekCount(db, "user-b"), 0);

  saveSession(db, "shared-session", { lastDishId: "rice-tomato-egg" }, "user-a");
  assert.ok(getSession(db, "shared-session", "user-a"));
  assert.equal(getSession(db, "shared-session", "user-b"), null);
});

test("2.6 accept 只能接受当前会话最近一次推荐", async () => {
  await withServer(async ({ base }) => {
    const decision = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      userId: "accept-user",
      useLlm: false,
    }).then((response) => response.json());
    const wrong = await post(base, "/api/accept", {
      userId: "accept-user",
      sessionId: decision.sessionId,
      dishId: "rice-beef-potato",
    });
    assert.equal(wrong.status, 400);
    const correct = await post(base, "/api/accept", {
      userId: "accept-user",
      sessionId: decision.sessionId,
      dishId: decision.dish.id,
      mealPeriod: "lunch",
    });
    assert.equal(correct.status, 200);
  });
});

test("2.6 rejudge 只能更换当前会话最近一次推荐", async () => {
  await withServer(async ({ base }) => {
    const decision = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      userId: "rejudge-user",
      useLlm: false,
    }).then((response) => response.json());
    const response = await post(base, "/api/rejudge", {
      userId: "rejudge-user",
      sessionId: decision.sessionId,
      request: "20元以内，不吃辣",
      dish: { id: "rice-beef-potato" },
      reason: "another",
    });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.match(body.error, /只能更换当前会话/);
  });
});

test("2.6 metrics 能看到决策数、接受数和多样性", async () => {
  await withServer(async ({ base }) => {
    const decision = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      userId: "metrics-user",
      useLlm: false,
    }).then((response) => response.json());
    await post(base, "/api/accept", {
      userId: "metrics-user",
      sessionId: decision.sessionId,
      dishId: decision.dish.id,
      mealPeriod: "lunch",
    });
    const metrics = await fetch(
      `${base}/api/metrics?userId=metrics-user`,
    ).then((response) => response.json());
    assert.equal(metrics.decisions, 1);
    assert.equal(metrics.accepted, 1);
    assert.equal(metrics.diversity, 1);
  });
});

test("3 UGC 别名会归一化为面食忌口", () => {
  const db = createDb({ dbPath: ":memory:" });
  const dish = addDish(db, {
    brand: "别名测试档口",
    name: "别名面条测试",
    category: "noodle",
    price: 12,
    waitMinutes: 6,
    ingredientsText: "面条，青菜",
    tagsText: "面食",
  });
  const constraints = parseLocalRequest("不吃面食", {
    profile: getProfile(db),
    mealPeriod: "lunch",
  });
  assert.deepEqual(checkHardConstraints(dish, constraints), ["ingredient"]);
});
