const ALLOWED_TAGS = [
  "热乎",
  "清淡",
  "饱腹",
  "高蛋白",
  "省钱",
  "米饭",
  "面食",
  "汤面",
  "清爽",
  "轻食",
  "微辣",
  "重口",
  "快手",
  "下饭",
];

function config() {
  return {
    apiKey: process.env.LLM_API_KEY || "",
    baseUrl: (process.env.LLM_BASE_URL || "https://api.deepseek.com/v1").replace(/\/+$/, ""),
    model: process.env.LLM_MODEL || "deepseek-chat",
  };
}

export function getLlmStatus() {
  const current = config();
  return {
    configured: Boolean(current.apiKey),
    provider: current.model,
    mode: current.apiKey ? "ai+local" : "local",
  };
}

function endpoint(baseUrl) {
  return baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl}/chat/completions`;
}

async function chat(messages, extra = {}) {
  const current = config();
  if (!current.apiKey) {
    throw new Error("未配置 LLM_API_KEY");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(endpoint(current.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${current.apiKey}`,
      },
      body: JSON.stringify({
        model: current.model,
        temperature: 0,
        messages,
        ...(current.model.startsWith("kimi-")
          ? { thinking: { type: "disabled" } }
          : {}),
        ...extra,
      }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error?.message || `模型接口返回 ${response.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

const constraintTool = {
  type: "function",
  function: {
    name: "submit_constraints",
    description: "把大学生的一顿饭需求整理成结构化约束。只理解需求，不推荐任何菜。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        budget: { type: "number", description: "总预算，单位元；未提及时省略" },
        maxWait: { type: "integer", description: "最长可接受等待分钟数；未提及时省略" },
        spicyLimit: {
          type: "integer",
          enum: [0, 1, 2],
          description: "0不吃辣，1能接受微辣，2能接受重辣",
        },
        mealPeriod: { type: "string", enum: ["lunch", "dinner"] },
        requestedTags: {
          type: "array",
          items: { type: "string", enum: ALLOWED_TAGS },
        },
        excludeIngredients: { type: "array", items: { type: "string" } },
        mood: {
          type: "string",
          enum: ["ordinary", "hurried", "comfort", "refreshing", "budget"],
        },
      },
      required: [],
    },
  },
};

export async function understandWithLlm(rawText, profile, mealPeriod) {
  const data = await chat(
    [
      {
        role: "system",
        content:
          "你是大学生饭点助手的需求整理工具。只提取用户明确表达的约束，不编造预算、忌口或菜品。用户档案中的忌口必须保留。调用 submit_constraints。",
      },
      {
        role: "user",
        content: JSON.stringify({
          request: rawText,
          mealPeriod,
          profile,
          allowedTags: ALLOWED_TAGS,
        }),
      },
    ],
    {
      tools: [constraintTool],
      tool_choice: {
        type: "function",
        function: { name: "submit_constraints" },
      },
    },
  );

  const message = data.choices?.[0]?.message;
  const args = message?.tool_calls?.[0]?.function?.arguments;
  if (!args) {
    return null;
  }
  const parsed = typeof args === "string" ? JSON.parse(args) : args;
  if (Array.isArray(profile.avoidIngredients)) {
    parsed.excludeIngredients = [
      ...(parsed.excludeIngredients || []),
      ...profile.avoidIngredients,
    ];
  }
  return parsed;
}

export async function writeNarration(result) {
  if (result.status !== "recommended") {
    return null;
  }
  const data = await chat([
    {
      role: "system",
      content:
        "你是一个轻松、有食欲、说话自然的饭点助手。用一到两句话推荐品类，总字数不超过90字。只能使用给定事实，不能新增或替换品类，不谈疾病或治疗。营养如果提到，必须注明估算。",
    },
    {
      role: "user",
      content: JSON.stringify({
        selectedCategory: result.category?.name || result.dish?.name,
        examples: result.category?.examples || [],
        selectedDish:
          result.recommendationKind === "local-dish" ? result.dish?.name : null,
        rationale: result.rationale,
        avoidedIngredients: result.constraints.excludeIngredients,
      }),
    },
  ]);
  const text = data.choices?.[0]?.message?.content;
  return typeof text === "string" ? text.trim().slice(0, 140) : null;
}
