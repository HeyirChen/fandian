import { getProfile, listEvents } from "./db.mjs";
import { parseLocalRequest, mergeLlmConstraints } from "./intake.mjs";

function daysSince(isoDate) {
  return (Date.now() - new Date(isoDate).getTime()) / 86400000;
}

function stableJitter(text) {
  let hash = 2166136261;
  for (const char of text) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (Math.abs(hash) % 1000) / 400;
}

const INGREDIENT_ALIASES = {
  面条: "面食",
  挂面: "面食",
  面粉: "面食",
  酸奶: "乳制品",
  芝士: "乳制品",
  豆浆: "大豆",
  豆干: "大豆",
};

function normalizeIngredient(value) {
  const text = String(value || "").trim();
  return INGREDIENT_ALIASES[text] || text;
}

function isBlockedByIngredient(dish, excludeIngredients) {
  const excluded = excludeIngredients.map(normalizeIngredient);
  return dish.ingredients.some((ingredient) => {
    const normalizedDishIngredient = normalizeIngredient(ingredient);
    return excluded.some(
      (item) =>
        normalizedDishIngredient.includes(item) ||
        item.includes(normalizedDishIngredient),
    );
  });
}

function validateHardConstraints(constraints) {
  if (constraints.budget != null && !Number.isFinite(constraints.budget)) {
    throw new Error("硬约束 budget 数值无效");
  }
  if (!Number.isFinite(constraints.spicyLimit)) {
    throw new Error("硬约束 spicyLimit 数值无效");
  }
  if (constraints.maxWait != null && !Number.isFinite(constraints.maxWait)) {
    throw new Error("硬约束 maxWait 数值无效");
  }
}

export function checkHardConstraints(dish, constraints) {
  validateHardConstraints(constraints);
  const reasons = [];
  if (!constraints.allowedCategories.includes(dish.category)) {
    reasons.push("category");
  }
  if (
    constraints.requiredCategories?.length &&
    !constraints.requiredCategories.includes(dish.category)
  ) {
    reasons.push("requiredCategory");
  }
  if (constraints.excludedCategories?.includes(dish.category)) {
    reasons.push("excludedCategory");
  }
  if (!dish.mealPeriods.includes(constraints.mealPeriod)) {
    reasons.push("mealPeriod");
  }
  if (dish.price > constraints.budget) {
    reasons.push("budget");
  }
  if (
    constraints.maxWait != null &&
    dish.waitMinutes > constraints.maxWait
  ) {
    reasons.push("wait");
  }
  if (dish.spicyLevel > constraints.spicyLimit) {
    reasons.push("spicy");
  }
  if (isBlockedByIngredient(dish, constraints.excludeIngredients)) {
    reasons.push("ingredient");
  }
  if (constraints.avoidDishIds.includes(dish.id)) {
    reasons.push("excludedDish");
  }
  return reasons;
}

function scoreDish(dish, constraints, events) {
  const components = [];
  let score = 50;
  components.push({ label: "基础分", value: 50, reason: "候选菜品均来自本地菜单" });

  if (constraints.mood === "budget" && Number.isFinite(constraints.budget)) {
    const budgetScore = Math.round(
      clamp(((constraints.budget - dish.price) / constraints.budget) * 8, 0, 8),
    );
    score += budgetScore;
    components.push({
      label: "省钱偏好",
      value: budgetScore,
      reason: `${dish.price} 元，预算 ${constraints.budget} 元`,
    });
  }

  if (constraints.mood === "hurried") {
    const waitScore = Math.round(
      clamp(
        ((Math.max(1, constraints.maxWait || 15) - dish.waitMinutes) /
          Math.max(1, constraints.maxWait || 15)) *
          12,
        0,
        12,
      ),
    );
    score += waitScore;
    components.push({
      label: "赶时间",
      value: waitScore,
      reason: `预计 ${dish.waitMinutes} 分钟`,
    });
  }

  const matchingTags = constraints.requestedTags.filter((tag) => dish.tags.includes(tag));
  const tagScore = Math.min(12, matchingTags.length * 6);
  score += tagScore;
  if (matchingTags.length) {
    components.push({
      label: "偏好匹配",
      value: tagScore,
      reason: `对上你的“${matchingTags.join("、")}”`,
    });
  }

  const sameDishEvents = events.filter((event) => event.dishId === dish.id);
  const latest = sameDishEvents[0];
  if (latest) {
    const days = daysSince(latest.createdAt);
    if (days < 2) {
      score -= 14;
      components.push({
        label: "重复惩罚",
        value: -14,
        reason: "最近两天刚吃过，降低重复感",
      });
    } else if (days < 7) {
      score -= 7;
      components.push({
        label: "重复惩罚",
        value: -7,
        reason: `约 ${Math.max(1, Math.round(days))} 天前吃过`,
      });
    } else {
      components.push({
        label: "新鲜度",
        value: 0,
        reason: `上次吃已是约 ${Math.round(days)} 天前`,
      });
    }
  } else {
    score += 2;
    components.push({
      label: "新鲜度",
      value: 2,
      reason: "最近记录里还没吃过",
    });
  }

  const acceptedCount = sameDishEvents.filter((event) => event.eventType === "accepted").length;
  const rejectedCount = sameDishEvents.filter((event) => event.eventType === "rejected").length;
  const historyAdjustment = Math.min(6, acceptedCount * 2) - Math.min(8, rejectedCount * 3);
  if (historyAdjustment !== 0) {
    score += historyAdjustment;
    components.push({
      label: "历史反馈",
      value: historyAdjustment,
      reason: `接受 ${acceptedCount} 次，拒绝 ${rejectedCount} 次`,
    });
  }

  if (constraints.mood === "comfort" && dish.tags.includes("热乎")) {
    score += 5;
    components.push({ label: "状态权衡", value: 5, reason: "热乎的食物更适合今天的情绪" });
  }
  if (
    constraints.mood === "refreshing" &&
    ["清爽", "清淡", "轻食"].some((tag) => dish.tags.includes(tag))
  ) {
    score += 6;
    components.push({ label: "状态权衡", value: 6, reason: "符合想吃清爽一点的状态" });
  }
  if (constraints.mood === "budget" && dish.price <= constraints.budget * 0.7) {
    score += 4;
    components.push({ label: "状态权衡", value: 4, reason: "价格明显低于预算" });
  }
  if (constraints.mood === "hurried" && dish.waitMinutes <= 6) {
    score += 4;
    components.push({ label: "状态权衡", value: 4, reason: "出餐较快" });
  }

  if (
    Number.isFinite(constraints.priceTarget) &&
    dish.price > constraints.priceTarget
  ) {
    const penalty = Math.min(12, (dish.price - constraints.priceTarget) * 1.5);
    score -= penalty;
    components.push({
      label: "价格偏好",
      value: -penalty,
      reason: `希望比刚换掉的菜更便宜，目标约 ${constraints.priceTarget} 元`,
    });
  }
  if (
    Number.isFinite(constraints.waitTarget) &&
    dish.waitMinutes > constraints.waitTarget
  ) {
    const penalty = Math.min(12, (dish.waitMinutes - constraints.waitTarget) * 1.5);
    score -= penalty;
    components.push({
      label: "等待偏好",
      value: -penalty,
      reason: `希望比刚换掉的菜更快，目标约 ${constraints.waitTarget} 分钟`,
    });
  }

  const jitter = stableJitter(`${constraints.rawText}|${constraints.mealPeriod}|${dish.id}`);
  score += jitter;
  return { score, components };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function recommendDish(dishes, constraints, events) {
  const rejectedCounts = {
    budget: 0,
    wait: 0,
    spicy: 0,
    ingredient: 0,
    category: 0,
    requiredCategory: 0,
    excludedCategory: 0,
    mealPeriod: 0,
  };
  const candidates = [];

  for (const dish of dishes) {
    const failed = checkHardConstraints(dish, constraints);
    if (failed.length === 0) {
      candidates.push(dish);
    } else {
      for (const reason of failed) {
        rejectedCounts[reason] = (rejectedCounts[reason] || 0) + 1;
      }
    }
  }

  if (candidates.length === 0) {
    return buildNoMatchResult(constraints, rejectedCounts);
  }

  const ranked = candidates
    .map((dish) => ({ dish, ...scoreDish(dish, constraints, events) }))
    .sort((a, b) => b.score - a.score || a.dish.waitMinutes - b.dish.waitMinutes);
  const winner = ranked[0];
  const rationale = buildRationale(winner, constraints, rejectedCounts, events);

  return {
    status: "recommended",
    dish: winner.dish,
    score: Math.round(winner.score),
    scoreBreakdown: winner.components,
    rationale,
    constraints,
    candidateCount: candidates.length,
    rejectedCounts,
  };
}

function buildNoMatchResult(constraints, rejectedCounts) {
  const suggestions = [];
  const relaxationOptions = [];
  if (rejectedCounts.budget) {
    const budget = Math.min(200, Number(constraints.budget) + 5);
    suggestions.push(`预算从 ${constraints.budget} 元放宽到 ${budget} 元`);
    relaxationOptions.push({
      type: "budget",
      value: budget,
      label: `把预算放宽到 ${budget} 元`,
    });
  }
  if (rejectedCounts.wait) {
    const maxWait = Math.min(90, Number(constraints.maxWait) + 5);
    suggestions.push(`等待上限从 ${constraints.maxWait} 分钟放宽到 ${maxWait} 分钟`);
    relaxationOptions.push({
      type: "wait",
      value: maxWait,
      label: `把等待放宽到 ${maxWait} 分钟`,
    });
  }
  if (rejectedCounts.spicy && constraints.spicyLimit < 2) {
    const spicyLimit = Number(constraints.spicyLimit) + 1;
    suggestions.push(spicyLimit === 1 ? "放宽到可接受微辣" : "放宽到可以吃辣");
    relaxationOptions.push({
      type: "spicy",
      value: spicyLimit,
      label: spicyLimit === 1 ? "可以接受微辣" : "可以接受辣",
    });
  }
  if (rejectedCounts.ingredient) {
    suggestions.push("忌口不会自动放宽，可换一种菜或手动添加菜品");
  }

  return {
    status: "no_match",
    dish: null,
    constraints,
    candidateCount: 0,
    rejectedCounts,
    relaxationOptions,
    rationale: suggestions.length
      ? `当前菜单里没有同时满足条件的菜。可以${suggestions.join("；")}。`
      : "当前菜单里没有符合条件的菜，请添加一条真实菜品记录后再试。",
  };
}

function buildRationale(winner, constraints, rejectedCounts, events) {
  const { dish } = winner;
  const reasons = [
    `价格 ${dish.price} 元，没有超过本次预算 ${constraints.budget} 元`,
    `预计等待 ${dish.waitMinutes} 分钟，在 ${constraints.maxWait} 分钟上限内`,
  ];

  if (constraints.excludeIngredients.length) {
    reasons.push(`已避开你要忌口的：${constraints.excludeIngredients.join("、")}`);
  }
  const matchingTags = constraints.requestedTags.filter((tag) => dish.tags.includes(tag));
  if (matchingTags.length) {
    reasons.push(`口味记录与“${matchingTags.join("、")}”一致`);
  }

  const latest = events.find((event) => event.dishId === dish.id);
  if (latest) {
    const days = Math.max(1, Math.round(daysSince(latest.createdAt)));
    reasons.push(`上次相关记录在约 ${days} 天前，已纳入避免重复的权重`);
  } else {
    reasons.push("最近记录中没有吃过这道菜");
  }

  if (rejectedCounts.ingredient > 0) {
    reasons.push(`另外排除了 ${rejectedCounts.ingredient} 道触发忌口的候选`);
  }
  return reasons;
}

export function decide({
  dishes,
  db,
  rawText,
  mealPeriod,
  llmConstraints = null,
  overrides = {},
  userId = "demo",
}) {
  const profile = getProfile(db, userId);
  const local = parseLocalRequest(rawText, { profile, mealPeriod });
  const constraints = mergeLlmConstraints(local, llmConstraints);
  Object.assign(constraints, overrides);
  const events = listEvents(db, 100, userId);
  const result = recommendDish(dishes, constraints, events);
  return {
    ...result,
    memory: {
      avoidIngredients: constraints.excludeIngredients,
      recentDishIds: events.slice(0, 5).map((event) => event.dishId),
    },
  };
}
