import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addEvent,
  addDish,
  createDb,
  getAllDishes,
  getDishById,
  getProfile,
  getTeaBrands,
  loadDemoMemory,
  saveProfile,
  validateDish,
} from "../src/db.mjs";
import { parseLocalRequest } from "../src/intake.mjs";
import { runAgent, rejudge } from "../src/agent.mjs";
import { acceptTea, chooseTea } from "../src/snack.mjs";

function freshDb() {
  return createDb({ dbPath: ":memory:" });
}

test("种子菜单可以入库，且每条记录都有来源和估算字段", () => {
  const db = freshDb();
  const dishes = getAllDishes(db);
  assert.ok(dishes.length >= 15);
  for (const dish of dishes) {
    assert.equal(validateDish(dish), true);
    assert.match(dish.source, /演示|用户/);
    assert.ok(
      dish.caloriesEstimate == null || Number.isFinite(dish.caloriesEstimate),
    );
    assert.ok(dish.sugarEstimate == null || Number.isFinite(dish.sugarEstimate));
  }
});

test("本地解析能识别预算、时间、辣度、忌口和状态", () => {
  const db = freshDb();
  const constraints = parseLocalRequest(
    "15元以内，5分钟，赶时间，不吃辣，不吃香菜，想吃热乎的。",
    { profile: getProfile(db), mealPeriod: "lunch" },
  );
  assert.equal(constraints.budget, 15);
  assert.equal(constraints.maxWait, 5);
  assert.equal(constraints.spicyLimit, 0);
  assert.deepEqual(constraints.excludeIngredients, ["香菜"]);
  assert.equal(constraints.mood, "hurried");
  assert.ok(constraints.requestedTags.includes("热乎"));
});

test("推荐必须满足硬约束，并避开用户忌口", async () => {
  const db = freshDb();
  saveProfile(db, {
    avoidIngredients: ["香菜", "花生"],
    spicyLimit: 0,
    defaultBudget: 16,
    defaultMaxWait: 9,
  }, "constraint-user");
  addDish(db, {
    brand: "",
    name: "无香菜热汤面",
    category: "noodle",
    price: 15,
    waitMinutes: 8,
    spicyLevel: 0,
    ingredientsText: "面食，青菜，鸡蛋",
    tagsText: "热乎，汤面，清淡",
    description: "本地用户菜单",
    caloriesEstimate: 500,
    sugarEstimate: 4,
  }, "constraint-user");
  const result = await runAgent({
    db,
    rawText: "无香菜热汤面，赶时间，预算15元，不吃辣，不吃香菜和花生。",
    mealPeriod: "lunch",
    useLlm: false,
    userId: "constraint-user",
  });

  assert.equal(result.status, "recommended");
  assert.equal(result.recommendationKind, "local-dish");
  assert.ok(result.dish.price <= 15);
  assert.ok(result.dish.waitMinutes <= 8);
  assert.equal(result.dish.spicyLevel, 0);
  assert.ok(!result.dish.ingredients.includes("香菜"));
  assert.ok(!result.dish.ingredients.includes("花生"));
  assert.ok(result.rationale.length >= 3);
});

test("无合法候选时停判，不从数据库外编菜", async () => {
  const db = freshDb();
  const result = await runAgent({
    db,
    rawText: "3元以内，1分钟，不吃辣，不吃香菜。",
    mealPeriod: "lunch",
    useLlm: false,
  });
  assert.equal(result.status, "no_match");
  assert.equal(result.dish, null);
  assert.equal(result.candidateCount, 0);
  assert.match(result.rationale, /最低可靠成本/);
  assert.ok(result.relaxationOptions.some((option) => option.type === "budget"));
});

test("不接受当前推荐会记录反馈，并排除刚被拒的菜", async () => {
  const db = freshDb();
  const first = await runAgent({
    db,
    rawText: "20元以内，不想排队，不吃辣。",
    mealPeriod: "lunch",
    useLlm: false,
  });
  assert.equal(first.status, "recommended");

  const second = await rejudge({
    db,
    rawText: "20元以内，不想排队，不吃辣。",
    mealPeriod: "lunch",
    rejectedDish: first.dish,
    reason: "tired",
  });
  assert.equal(second.status, "recommended");
  assert.notEqual(second.dish.id, first.dish.id);

  const rejectedEvent = db
    .prepare("SELECT * FROM events WHERE event_type = 'rejected'")
    .get();
  assert.equal(rejectedEvent.dish_id, first.dish.id);
});

test("演示记忆只载入一次，并且用户新增菜品可以进入数据库", () => {
  const db = freshDb();
  assert.equal(loadDemoMemory(db), true);
  assert.equal(loadDemoMemory(db), false);
  const eventCount = db.prepare("SELECT COUNT(*) AS count FROM events").get().count;
  assert.ok(eventCount >= 5);

  const dish = addDish(db, {
    name: "测试青椒肉丝饭",
    category: "rice",
    price: 14,
    waitMinutes: 7,
    spicyLevel: 1,
    ingredientsText: "米饭，猪肉，青椒，酱油",
    tagsText: "热乎，下饭，米饭",
    description: "自动化测试用菜品",
    caloriesEstimate: 610,
    sugarEstimate: 8,
  });
  assert.equal(getDishById(db, dish.id).name, "测试青椒肉丝饭");

  addEvent(db, {
    dishId: dish.id,
    eventType: "accepted",
    requestText: "测试",
    mealPeriod: "lunch",
  });
});

test("奶茶转盘只返回品牌，不返回具体奶茶", () => {
  const db = freshDb();
  const brands = getTeaBrands(db);
  assert.ok(brands.length >= 8);
  const result = chooseTea(db);
  assert.ok(result.brand.name);
  assert.equal(result.dish, undefined);
  assert.equal(acceptTea(db, result.brand.id), 1);
});

test("同一个菜名可以属于不同品牌或档口", () => {
  const db = freshDb();
  const first = addDish(db, {
    brand: "茶百道",
    name: "测试杨枝甘露",
    category: "rice",
    price: 16,
    waitMinutes: 8,
    spicyLevel: 0,
    ingredientsText: "茶，芒果，糖",
    tagsText: "清爽，果茶",
    description: "测试套餐",
    caloriesEstimate: 300,
    sugarEstimate: 30,
  });
  const second = addDish(db, {
    brand: "沪上阿姨",
    name: "测试杨枝甘露",
    category: "rice",
    price: 15,
    waitMinutes: 7,
    spicyLevel: 0,
    ingredientsText: "茶，芒果，糖",
    tagsText: "清爽，果茶",
    description: "测试套餐",
    caloriesEstimate: 290,
    sugarEstimate: 28,
  });
  assert.equal(getDishById(db, first.id).brand, "茶百道");
  assert.equal(getDishById(db, second.id).brand, "沪上阿姨");
});

test("旧的按菜名单独唯一数据库会自动迁移为品牌加产品名唯一", () => {
  const dir = mkdtempSync(join(tmpdir(), "fandian-db-"));
  const dbPath = join(dir, "old.db");
  try {
    const oldDb = new DatabaseSync(dbPath);
    oldDb.exec(`
      CREATE TABLE dishes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL,
        price REAL NOT NULL,
        wait_minutes INTEGER NOT NULL,
        spicy_level INTEGER NOT NULL,
        meal_periods TEXT NOT NULL,
        ingredients TEXT NOT NULL,
        tags TEXT NOT NULL,
        description TEXT NOT NULL,
        calories_estimate INTEGER NOT NULL,
        sugar_estimate REAL NOT NULL,
        source TEXT NOT NULL,
        available INTEGER NOT NULL DEFAULT 1
      );
    `);
    oldDb.close();

    const db = createDb({ dbPath });
    const tableSql = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'dishes'")
      .get().sql;
    assert.match(tableSql, /UNIQUE \(brand, name\)/i);
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
