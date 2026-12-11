import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  getLlmStatus,
  understandWithLlm,
  writeNarration,
} from "../src/llm.mjs";
import { createDb } from "../src/db.mjs";
import { runAgent } from "../src/agent.mjs";

test("OpenAI 兼容接口可返回约束工具参数和推荐文案", async (t) => {
  const mock = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    let message;
    if (request.tools) {
      message = {
        role: "assistant",
        tool_calls: [
          {
            id: "call_test",
            type: "function",
            function: {
              name: "submit_constraints",
              arguments: JSON.stringify({
                budget: 14,
                maxWait: 7,
                spicyLimit: 0,
                mealPeriod: "lunch",
                requestedTags: ["热乎"],
                excludeIngredients: ["香菜"],
                mood: "hurried",
              }),
            },
          },
        ],
      };
    } else {
      message = { role: "assistant", content: "今天就吃它。热乎、赶得上，也避开了香菜。" };
    }
    const body = JSON.stringify({ choices: [{ message }] });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  t.after(() => mock.close());

  const previous = {
    key: process.env.LLM_API_KEY,
    base: process.env.LLM_BASE_URL,
    model: process.env.LLM_MODEL,
  };
  t.after(() => {
    process.env.LLM_API_KEY = previous.key || "";
    process.env.LLM_BASE_URL = previous.base || "";
    process.env.LLM_MODEL = previous.model || "";
  });

  const { port } = mock.address();
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.LLM_MODEL = "mock-model";

  assert.equal(getLlmStatus().configured, true);
  const constraints = await understandWithLlm(
    "赶时间，14元，不吃辣，不吃香菜",
    { avoidIngredients: ["花生"] },
    "lunch",
  );
  assert.equal(constraints.budget, 14);
  assert.equal(constraints.maxWait, 7);
  assert.deepEqual(constraints.excludeIngredients, ["香菜", "花生"]);

  const narration = await writeNarration({
    status: "recommended",
    dish: { name: "番茄鸡蛋面", price: 12, waitMinutes: 6 },
    rationale: ["预算合适", "等待合适"],
    constraints: { excludeIngredients: ["香菜"] },
  });
  assert.match(narration, /今天就吃它/);
});

test("Phase 3 mock LLM 文案提到其他菜时回退本地模板", async (t) => {
  const mock = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const message = request.tools
      ? {
          role: "assistant",
          tool_calls: [{
            id: "call_wrong_narration",
            type: "function",
            function: {
              name: "submit_constraints",
              arguments: JSON.stringify({
                budget: 20,
                maxWait: 15,
                spicyLimit: 0,
                mealPeriod: "lunch",
                requestedTags: [],
                excludeIngredients: [],
                mood: "ordinary",
              }),
            },
          }],
        }
      : { role: "assistant", content: "不如去吃麻辣香锅。" };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message }] }));
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  t.after(() => mock.close());

  const previous = {
    key: process.env.LLM_API_KEY,
    base: process.env.LLM_BASE_URL,
    model: process.env.LLM_MODEL,
    narration: process.env.LLM_NARRATION,
  };
  t.after(() => {
    process.env.LLM_API_KEY = previous.key || "";
    process.env.LLM_BASE_URL = previous.base || "";
    process.env.LLM_MODEL = previous.model || "";
    process.env.LLM_NARRATION = previous.narration || "";
  });
  const { port } = mock.address();
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.LLM_MODEL = "mock-model";
  process.env.LLM_NARRATION = "true";

  const db = createDb({ dbPath: ":memory:" });
  const result = await runAgent({
    db,
    rawText: "20元以内，不吃辣",
    mealPeriod: "lunch",
    useLlm: true,
  });
  assert.equal(result.status, "recommended");
  assert.equal(result.narration, null);
  assert.match(
    result.trace.find((item) => item.tool === "生成推荐文案").detail,
    /未锁定所选品类/,
  );
});
