import test from "node:test";
import assert from "node:assert/strict";
import {
  createDb,
  getProfile,
  getSession,
  saveProfile,
} from "../src/db.mjs";
import {
  inferMealPeriod,
  parseLocalRequest,
} from "../src/intake.mjs";
import { rejudge, runAgent } from "../src/agent.mjs";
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

test("2.1 模糊输入先追问，不泄露默认推荐", async () => {
  await withServer(async ({ base }) => {
    const response = await post(base, "/api/decide", {
      request: "今天吃什么",
      useLlm: false,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "needs_clarification");
    assert.equal(body.dish, null);
    assert.ok(body.sessionId);
    assert.ok(body.options.length >= 2);
  });
});

test("2.1 随便会明确说明采用了哪些默认值", async () => {
  await withServer(async ({ base }) => {
    const response = await post(base, "/api/decide", {
      request: "随便",
      useLlm: false,
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.status, "recommended");
    assert.ok(body.assumptions.length >= 2);
  });
});

test("2.1 同一 session 的换一个会排除上一道菜", async () => {
  await withServer(async ({ base }) => {
    const firstResponse = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    });
    const first = await firstResponse.json();
    assert.equal(first.status, "recommended");

    const secondResponse = await post(base, "/api/decide", {
      request: "换一个",
      sessionId: first.sessionId,
      useLlm: false,
    });
    const second = await secondResponse.json();
    assert.equal(second.status, "recommended");
    assert.notEqual(second.dish.id, first.dish.id);
  });
});

test("2.1 太贵了和不想吃面可以沿同一会话继续", async () => {
  await withServer(async ({ base }) => {
    const first = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    }).then((response) => response.json());
    const expensive = await post(base, "/api/decide", {
      request: "太贵了",
      sessionId: first.sessionId,
      useLlm: false,
    }).then((response) => response.json());
    assert.equal(expensive.status, "recommended");
    assert.notEqual(expensive.dish.id, first.dish.id);

    const noodleFirst = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    }).then((response) => response.json());
    const noNoodle = await post(base, "/api/decide", {
      request: "不想吃面",
      sessionId: noodleFirst.sessionId,
      useLlm: false,
    }).then((response) => response.json());
    assert.equal(noNoodle.status, "recommended");
    assert.notEqual(noNoodle.dish.category, "noodle");
    assert.ok(noNoodle.constraints.excludeIngredients.includes("面食"));
  });
});

test("2.1 无匹配时返回具体可执行放宽选项", async () => {
  await withServer(async ({ base }) => {
    const response = await post(base, "/api/decide", {
      request: "3元以内，15分钟，不吃辣，不吃香菜",
      mealPeriod: "lunch",
      useLlm: false,
    });
    const body = await response.json();
    assert.equal(body.status, "no_match");
    assert.ok(body.relaxationOptions.some((option) => option.type === "budget"));
    assert.ok(body.relaxationOptions.every((option) => option.label));

    const budgetOption = body.relaxationOptions.find(
      (option) => option.type === "budget",
    );
    const relaxedResponse = await post(base, "/api/decide", {
      request: "按预算选项放宽",
      sessionId: body.sessionId,
      relaxation: { type: "budget", value: budgetOption.value },
      useLlm: false,
    });
    const relaxed = await relaxedResponse.json();
    assert.equal(relaxed.status, "recommended");
    assert.equal(relaxed.constraints.budget, budgetOption.value);
  });
});

test("2.2 否定表达优先于正向关键词", () => {
  const db = createDb({ dbPath: ":memory:" });
  const profile = getProfile(db);
  const parse = (text) => parseLocalRequest(text, { profile, mealPeriod: "lunch" });

  const noSpicy = parse("不想吃辣");
  assert.equal(noSpicy.spicyLimit, 0);

  const noNoodle = parse("不想吃面");
  assert.ok(noNoodle.excludeIngredients.includes("面食"));
  assert.ok(!noNoodle.requestedTags.includes("面食"));

  const noCilantro = parse("不想吃香菜");
  assert.ok(noCilantro.excludeIngredients.includes("香菜"));

  assert.equal(parse("不累").mood, "ordinary");
  assert.equal(parse("不便宜").mood, "ordinary");
});

test("2.3 只想吃面会成为类别硬约束", async () => {
  await withServer(async ({ base }) => {
    const response = await post(base, "/api/decide", {
      request: "只想吃面，20元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    });
    const body = await response.json();
    assert.equal(body.status, "recommended");
    assert.equal(body.dish.category, "noodle");
    assert.ok(body.constraints.requiredCategories.includes("noodle"));
  });
});

test("2.3 餐次未指定时按当前时间推断", () => {
  assert.equal(
    inferMealPeriod("今天吃什么", undefined, new Date("2026-12-10T02:00:00Z")),
    "lunch",
  );
  assert.equal(
    inferMealPeriod("今天吃什么", undefined, new Date("2026-12-10T11:30:00Z")),
    "dinner",
  );
});

test("2.3 吃腻会换掉当前类别", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const first = await runAgent({
    db,
    rawText: "20元以内，不吃辣",
    mealPeriod: "lunch",
    useLlm: false,
  });
  const second = await rejudge({
    db,
    rawText: "20元以内，不吃辣",
    mealPeriod: "lunch",
    rejectedDish: { id: first.dish.id },
    reason: "tired",
  });
  assert.equal(second.status, "recommended");
  assert.notEqual(second.dish.category, first.dish.category);
});

test("2.3 口味不合适会追问而不是机械重算", async () => {
  const db = createDb({ dbPath: ":memory:" });
  const first = await runAgent({
    db,
    rawText: "20元以内，不吃辣",
    mealPeriod: "lunch",
    useLlm: false,
  });
  const taste = await rejudge({
    db,
    rawText: "20元以内，不吃辣",
    mealPeriod: "lunch",
    rejectedDish: { id: first.dish.id },
    reason: "taste",
  });
  assert.equal(taste.status, "needs_clarification");
  assert.ok(taste.options.length >= 2);
});

test("2.3 餐后评价会和 accepted 分开写入 events", async () => {
  await withServer(async ({ db, base }) => {
    const decisionResponse = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    });
    const decision = await decisionResponse.json();

    const ratingResponse = await post(base, "/api/rating", {
      dishId: decision.dish.id,
      sessionId: decision.sessionId,
      rating: "average",
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
    });
    assert.equal(ratingResponse.status, 200);
    const ratingEvent = db
      .prepare("SELECT * FROM events WHERE event_type = 'rated'")
      .get();
    assert.equal(ratingEvent.reason, "average");
  });
});

test("2.3 用户目标与口味偏好可以保存", () => {
  const db = createDb({ dbPath: ":memory:" });
  saveProfile(db, {
    preferences: {
      goal: "省钱",
      tastes: ["清淡", "热乎"],
      cuisines: ["米饭"],
    },
  });
  const profile = getProfile(db);
  assert.equal(profile.preferences.goal, "省钱");
  assert.deepEqual(profile.preferences.tastes, ["清淡", "热乎"]);
});

test("2.1 session 会持久化上一道推荐", async () => {
  await withServer(async ({ db, base }) => {
    const response = await post(base, "/api/decide", {
      request: "20元以内，不吃辣",
      mealPeriod: "lunch",
      useLlm: false,
    });
    const body = await response.json();
    const session = getSession(db, body.sessionId);
    assert.equal(session.state.lastDishId, body.dish.id);
  });
});
