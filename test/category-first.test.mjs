import test from "node:test";
import assert from "node:assert/strict";
import {
  createDb,
  getAllDishes,
  getMealCatalog,
  saveProfile,
} from "../src/db.mjs";
import { runAgent } from "../src/agent.mjs";
import { parseLocalRequest } from "../src/intake.mjs";
import { getProfile } from "../src/db.mjs";

test("品类优先：我冷了想吃火锅会直接推荐热锅类", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const result = await runAgent({
    db,
    rawText: "我冷了，想吃火锅",
    mealPeriod: "dinner",
    useLlm: false,
  });
  assert.equal(result.status, "recommended");
  assert.ok(result.item);
  assert.ok(result.item.forms.includes("锅物"));
  assert.ok(result.suggestion);
  assert.ok(!result.dish?.canteen);
  assert.ok(!result.dish?.window);
  assert.ok(!result.dish?.location);
});

test("预算与时间上限变化会带来不同品类，而不是永远选最便宜最快", async () => {
  const db = createDb({ dbPath: ":memory:" });
  saveProfile(db, {
    defaultBudget: 20,
    defaultMaxWait: 15,
    spicyLimit: 2,
  }, "low-budget");
  saveProfile(db, {
    defaultBudget: 80,
    defaultMaxWait: 180,
    spicyLimit: 2,
  }, "high-budget");
  const low = await runAgent({
    db,
    rawText: "随便",
    mealPeriod: "lunch",
    useLlm: false,
    userId: "low-budget",
  });
  const high = await runAgent({
    db,
    rawText: "随便",
    mealPeriod: "lunch",
    useLlm: false,
    userId: "high-budget",
  });
  assert.notEqual(low.item.id, high.item.id);
  assert.ok(high.item.costLevel >= 2);
});

test("不限时间会保存为 null，不再强制参与快速出餐排序", () => {
  const db = createDb({ dbPath: ":memory:" });
  const constraints = parseLocalRequest("预算80元，不限时间，想吃点好的", {
    profile: getProfile(db),
    mealPeriod: "dinner",
  });
  assert.equal(constraints.maxWait, null);
  assert.ok(constraints.explicitFields.includes("maxWait"));
});

test("公共种子不含食堂、窗口和位置", () => {
  const db = createDb({ dbPath: ":memory:" });
  assert.ok(
    getAllDishes(db).every(
      (dish) => !dish.canteen && !dish.window && !dish.location,
    ),
  );
});

test("具体餐食目录覆盖菜品、形态、品牌和外国料理", () => {
  const db = createDb({ dbPath: ":memory:" });
  const catalog = getMealCatalog(db);
  assert.ok(catalog.length >= 350);
  assert.ok(catalog.some((item) => item.kind === "dish"));
  assert.ok(catalog.some((item) => item.kind === "format"));
  assert.ok(catalog.some((item) => item.kind === "brand"));
  assert.ok(
    catalog.filter((item) =>
      item.cuisines.some((cuisine) =>
        ["西式", "日料", "韩餐", "东南亚", "外国料理"].includes(cuisine),
      ),
    ).length >= 30,
  );
});

test("单独随便会清除上一轮筛选条件", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const filtered = await runAgent({
    db,
    rawText: "帮我定",
    mealPeriod: "dinner",
    useLlm: false,
    userId: "casual-reset",
    overrides: {
      servingMode: "多人",
      requestedCuisines: ["外国料理"],
      maxWait: null,
      budget: null,
    },
  });
  assert.equal(filtered.status, "recommended");
  const casual = await runAgent({
    db,
    rawText: "随便",
    mealPeriod: "dinner",
    useLlm: false,
    userId: "casual-reset",
  });
  assert.equal(casual.status, "recommended");
  assert.deepEqual(casual.constraints.requestedCuisines, []);
  assert.equal(casual.constraints.servingMode, null);
});

test("外国料理筛选只允许显式外国菜系，不包含台式卤肉饭", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const result = await runAgent({
    db,
    rawText: "想吃外国料理",
    mealPeriod: "dinner",
    useLlm: false,
    userId: "foreign-filter",
  });
  assert.equal(result.status, "recommended");
  assert.notEqual(result.item.name, "台式卤肉饭");
  assert.ok(
    result.item.cuisines.some((cuisine) =>
      ["西式", "日料", "韩餐", "东南亚", "外国料理", "其他外国料理"].includes(
        cuisine,
      ),
    ),
  );
  assert.ok(!result.item.cuisines.includes("中式"));
  assert.ok(!result.item.cuisines.includes("台式"));
});

test("不要韩式烤肉时不会再推荐韩式烤肉", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const result = await runAgent({
    db,
    rawText: "不要韩式烤肉，一个人随便吃点",
    mealPeriod: "dinner",
    useLlm: false,
    userId: "negated-name",
  });
  assert.equal(result.status, "recommended");
  assert.notEqual(result.item.name, "韩式烤肉");
});

test("不想吃韩餐时不会返回韩餐菜系", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const result = await runAgent({
    db,
    rawText: "不想吃韩餐，随便推荐",
    mealPeriod: "dinner",
    useLlm: false,
    userId: "negated-cuisine",
  });
  assert.equal(result.status, "recommended");
  assert.ok(!result.item.cuisines.includes("韩餐"));
});
