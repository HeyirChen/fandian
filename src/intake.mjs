const KNOWN_TAGS = [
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

const KNOWN_INGREDIENTS = [
  "香菜",
  "花生",
  "芝麻",
  "牛肉",
  "猪肉",
  "鸡肉",
  "鱼",
  "虾",
  "鸡蛋",
  "豆腐",
  "牛奶",
  "乳制品",
  "面食",
  "小麦",
  "葱",
  "蒜",
  "蘑菇",
  "香菇",
  "木耳",
  "土豆",
  "番茄",
  "辣椒",
  "花椒",
  "大豆",
  "面条",
  "挂面",
  "面粉",
  "酸奶",
  "芝士",
  "豆浆",
  "豆干",
];

const TAG_HINTS = [
  ["热乎", ["热乎", "热汤", "暖胃", "想吃热的"]],
  ["清淡", ["清淡", "别太油", "不想太重口"]],
  ["饱腹", ["很饿", "吃饱", "饱腹", "扎实"]],
  ["高蛋白", ["高蛋白", "有肉", "吃肉"]],
  ["省钱", ["省钱", "便宜", "省点", "穷"]],
  ["米饭", ["米饭", "盖饭", "想吃米"]],
  ["面食", ["面食", "面条", "吃面", "粉"]],
  ["汤面", ["汤面", "带汤"]],
  ["清爽", ["清爽", "轻一点", "别太腻"]],
  ["轻食", ["轻食", "沙拉"]],
  ["快手", ["快手"]],
  ["下饭", ["下饭"]],
];

const FORM_HINTS = {
  米饭: ["米饭", "盖饭", "炒饭", "烧鸭饭", "烧鹅饭", "卤肉饭"],
  "面/粉": ["面条", "拉面", "米线", "米粉", "河粉", "螺蛳粉", "酸辣粉", "吃面"],
  锅物: ["火锅", "麻辣烫", "砂锅", "部队锅", "烤鱼"],
  烤类: ["烧烤", "烤肉", "烤鱼", "铁板烧"],
  "饺子/包子": ["饺子", "馄饨", "包子", "生煎", "锅贴"],
  轻食: ["轻食", "沙拉", "谷物碗"],
  汤: ["汤", "粥"],
  小吃: ["小吃", "煎饼", "肉夹馍", "加餐"],
  快餐: ["快餐", "汉堡", "炸鸡", "披萨"],
};

const CUISINE_HINTS = {
  中式: ["中餐", "中国菜", "中式"],
  日料: ["日料", "日本料理", "寿司", "拉面", "寿喜锅"],
  韩餐: ["韩餐", "韩国料理", "石锅拌饭", "部队锅", "韩式"],
  东南亚: ["东南亚", "泰餐", "越南菜", "冬阴功", "河粉"],
  西式: ["西餐", "西式", "牛排", "披萨", "意面"],
  外国料理: ["外国料理", "外国菜"],
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function hasPositiveMention(text, hint) {
  if (/^(不|别)/.test(hint)) {
    return text.includes(hint);
  }
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf(hint, from);
    if (index === -1) {
      return false;
    }
    const prefix = text.slice(Math.max(0, index - 5), index);
    if (!/(?:不|别|不要|不想|不能)(?:吃|要|想|很|太|是)?$/.test(prefix)) {
      return true;
    }
    from = index + hint.length;
  }
  return false;
}

export function inferMealPeriod(rawText, requestedMealPeriod, now = new Date()) {
  if (requestedMealPeriod === "lunch" || requestedMealPeriod === "dinner") {
    return requestedMealPeriod;
  }
  const text = String(rawText || "");
  if (/早饭|早餐|早上/.test(text)) {
    return "lunch";
  }
  if (/午饭|午餐|中午/.test(text)) {
    return "lunch";
  }
  if (/晚饭|晚餐|晚上|夜宵/.test(text)) {
    return "dinner";
  }
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Shanghai",
    }).format(now),
  );
  return hour >= 15 ? "dinner" : "lunch";
}

export function parseLocalRequest(rawText, { profile, mealPeriod }) {
  const text = String(rawText || "").trim();
  const constraints = {
    rawText: text,
    budget: Number(profile.defaultBudget),
    maxWait: Number(profile.defaultMaxWait),
    spicyLimit: Number(profile.spicyLimit),
    mealPeriod: mealPeriod === "dinner" ? "dinner" : "lunch",
    requestedTags: [],
    excludeIngredients: [...profile.avoidIngredients],
    avoidDishIds: [],
    mood: "ordinary",
    allowedCategories: ["rice", "noodle", "snack", "light"],
    explicitFields: [],
    requestedForms: [],
    requestedCuisines: [],
    servingMode: null,
    diningMode: null,
  };

  const budgetMatch = text.match(/(?:预算\s*)?(\d{1,3})\s*(?:元|块)(?:以内|以下)?/);
  if (/预算不限|不限预算/.test(text)) {
    constraints.budget = null;
    constraints.explicitFields.push("budget");
  } else if (budgetMatch) {
    constraints.budget = clamp(Number(budgetMatch[1]), 1, 200);
    constraints.explicitFields.push("budget");
  }

  if (/不限时间|时间不限|不赶时间/.test(text)) {
    constraints.maxWait = null;
    constraints.explicitFields.push("maxWait");
  } else {
    const waitMatch = text.match(/(?:排队|等待|等)?\s*(\d{1,2})\s*(?:分钟|min)/i);
    if (waitMatch) {
      constraints.maxWait = clamp(Number(waitMatch[1]), 1, 90);
      constraints.explicitFields.push("maxWait");
    }
    if (/不想排队|赶时间|来不及|马上上课|快点/.test(text)) {
      constraints.maxWait = Math.min(constraints.maxWait ?? 8, 8);
      constraints.explicitFields.push("maxWait");
    }
  }

  if (/不想吃辣|不吃辣|怕辣|不能吃辣|一点辣都不|不要辣/.test(text)) {
    constraints.spicyLimit = 0;
    constraints.explicitFields.push("spicyLimit");
  } else if (/微辣|一点辣|小辣|别太辣/.test(text)) {
    constraints.spicyLimit = Math.min(constraints.spicyLimit, 1);
    constraints.explicitFields.push("spicyLimit");
  } else if (/能吃辣|重辣|越辣越好/.test(text)) {
    constraints.spicyLimit = 2;
    constraints.explicitFields.push("spicyLimit");
  }

  for (const [tag, hints] of TAG_HINTS) {
    if (hints.some((hint) => hasPositiveMention(text, hint))) {
      constraints.requestedTags.push(tag);
    }
  }

  for (const ingredient of KNOWN_INGREDIENTS) {
    const patterns = [
      `不吃${ingredient}`,
      `不想吃${ingredient}`,
      `不要${ingredient}`,
      `不要吃${ingredient}`,
      `不能吃${ingredient}`,
      `别吃${ingredient}`,
      `忌口${ingredient}`,
      `${ingredient}过敏`,
    ];
    if (patterns.some((pattern) => text.includes(pattern))) {
      constraints.excludeIngredients.push(ingredient);
    }
  }
  if (/不想吃面|不吃面|不要吃面|别吃面/.test(text)) {
    constraints.excludeIngredients.push("面食");
  }

  if (/赶时间|来不及|马上上课|快点/.test(text)) {
    constraints.mood = "hurried";
    constraints.explicitFields.push("mood");
  } else if (
    ["烦", "累", "难受", "安慰", "想吃点好的"].some((hint) =>
      hasPositiveMention(text, hint),
    )
  ) {
    constraints.mood = "comfort";
    constraints.explicitFields.push("mood");
  } else if (/清爽|轻一点|健康|减脂/.test(text)) {
    constraints.mood = "refreshing";
    constraints.explicitFields.push("mood");
  } else if (["省钱", "穷", "便宜"].some((hint) => hasPositiveMention(text, hint))) {
    constraints.mood = "budget";
    constraints.explicitFields.push("mood");
  }

  constraints.requestedTags = unique(
    constraints.requestedTags.filter((tag) => KNOWN_TAGS.includes(tag)),
  );
  constraints.excludeIngredients = unique(constraints.excludeIngredients);
  for (const [form, hints] of Object.entries(FORM_HINTS)) {
    if (hints.some((hint) => hasPositiveMention(text, hint))) {
      constraints.requestedForms.push(form);
    }
  }
  for (const [cuisine, hints] of Object.entries(CUISINE_HINTS)) {
    if (hints.some((hint) => text.includes(hint))) {
      constraints.requestedCuisines.push(cuisine);
    }
  }
  if (/我一个人|自己吃|一个人吃|独食/.test(text)) constraints.servingMode = "一个人";
  else if (/两个人|两人|和对象|和伴侣/.test(text)) constraints.servingMode = "两个人";
  else if (/多人|朋友|聚餐|大家一起/.test(text)) constraints.servingMode = "多人";
  if (/自己做饭|想做饭|在家做|家常菜/.test(text)) constraints.diningMode = "cook";
  else if (/点外卖|出去吃|外食|不自己做饭/.test(text)) constraints.diningMode = "order";
  constraints.requestedForms = unique(constraints.requestedForms);
  constraints.requestedCuisines = unique(constraints.requestedCuisines);
  constraints.requiredCategories = unique(
    constraints.requestedTags
      .map((tag) => ({ 面食: "noodle", 米饭: "rice", 轻食: "light" })[tag])
      .filter(Boolean),
  );
  constraints.explicitFields = unique(constraints.explicitFields);
  return constraints;
}

export function mergeLlmConstraints(local, llm) {
  if (!llm || typeof llm !== "object") {
    return local;
  }
  const merged = { ...local };
  const explicitFields = new Set(local.explicitFields || []);

  if (
    !explicitFields.has("budget") &&
    Number.isFinite(Number(llm.budget))
  ) {
    merged.budget = Math.min(
      Number(local.budget),
      clamp(Number(llm.budget), 1, 200),
    );
  }
  if (
    !explicitFields.has("maxWait") &&
    Number.isFinite(Number(llm.maxWait))
  ) {
    merged.maxWait = Math.min(
      Number(local.maxWait),
      clamp(Number(llm.maxWait), 1, 90),
    );
  }
  if (
    !explicitFields.has("spicyLimit") &&
    [0, 1, 2].includes(Number(llm.spicyLimit))
  ) {
    merged.spicyLimit = Math.min(
      Number(local.spicyLimit),
      Number(llm.spicyLimit),
    );
  }
  if (Array.isArray(llm.requestedTags)) {
    merged.requestedTags = unique([
      ...merged.requestedTags,
      ...llm.requestedTags.filter((tag) => KNOWN_TAGS.includes(tag)),
    ]);
  }
  if (Array.isArray(llm.excludeIngredients)) {
    merged.excludeIngredients = unique([
      ...merged.excludeIngredients,
      ...llm.excludeIngredients.map(String),
    ]);
  }
  if (
    !explicitFields.has("mood") &&
    ["ordinary", "hurried", "comfort", "refreshing", "budget"].includes(llm.mood)
  ) {
    merged.mood = llm.mood;
  }
  return merged;
}

export { KNOWN_TAGS, KNOWN_INGREDIENTS };
