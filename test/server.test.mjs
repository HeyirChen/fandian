import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "../src/db.mjs";
import { createAppServer } from "../server.mjs";

test("HTTP 接口能返回页面状态，并完成一次无模型推荐", async (t) => {
  const db = createDb({ dbPath: ":memory:" });
  const server = createAppServer({ db });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /饭点/);

  const stateResponse = await fetch(`${base}/api/state`);
  const state = await stateResponse.json();
  assert.equal(stateResponse.status, 200);
  assert.ok(state.dishes.length >= 15);
  assert.ok(state.teaBrands.length >= 8);
  assert.equal(state.llm.mode, "local");

  const decisionResponse = await fetch(`${base}/api/decide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "今天很烦，想吃热乎能吃饱的，预算20元，不吃辣。",
      mealPeriod: "dinner",
    }),
  });
  const decision = await decisionResponse.json();
  assert.equal(decisionResponse.status, 200);
  assert.equal(decision.status, "recommended");
  assert.ok(decision.item);
  assert.ok(decision.rationale.length >= 3);

  const rejudgeResponse = await fetch(`${base}/api/rejudge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      request: "今天很烦，想吃热乎能吃饱的，预算20元，不吃辣。",
      mealPeriod: "dinner",
      dish: decision.dish,
      reason: "tired",
    }),
  });
  const redecision = await rejudgeResponse.json();
  assert.equal(rejudgeResponse.status, 200);
  assert.equal(redecision.status, "recommended");
  assert.notEqual(redecision.dish.id, decision.dish.id);

  const acceptResponse = await fetch(`${base}/api/accept`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      dishId: redecision.dish.id,
      sessionId: redecision.sessionId,
      request: "今天很烦，想吃热乎能吃饱的，预算20元，不吃辣。",
      mealPeriod: "dinner",
    }),
  });
  const accepted = await acceptResponse.json();
  assert.equal(acceptResponse.status, 200);
  assert.ok(accepted.state.events.some((event) => event.eventType === "accepted"));
  assert.ok(accepted.state.events.some((event) => event.eventType === "rejected"));

  const teaResponse = await fetch(`${base}/api/tea/decide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const tea = await teaResponse.json();
  assert.equal(teaResponse.status, 200);
  assert.ok(tea.brand.name);
  assert.equal(tea.dish, undefined);
});
