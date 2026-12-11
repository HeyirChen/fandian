import { getFoodCategories, getUserDishes } from "./db.mjs";
import { recommendDish } from "./decision.mjs";

function stableJitter(text) {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) | 0;
  return (Math.abs(value) % 1000) / 500;
}

function deriveNeeds(text) {
  return {
    warm: /冷|凉|暖和|热乎|热汤|火锅|砂锅|下雨|冬天/.test(text),
    social: /朋友|一起|聚餐|热闹|分享/.test(text),
    light: /清爽|清淡|轻食|减脂|不油|别太油|蔬菜/.test(text),
    full: /饿|饱|扎实|分量|满足/.test(text),
    comfort: /烦|累|难受|安慰|想吃点好的/.test(text),
    quick: /赶时间|快点|来不及|马上|不想排队/.test(text),
    solo: /一个人|自己吃|独食/.test(text),
    avoidNoodles: /不想吃面|不吃面|不要面/.test(text),
  };
}

function categoryMatchesIntent(category, needs, constraints) {
  let score = category.commonness * 2;
  const reasons = [`大众常见度 ${category.commonness}/5`];
  const required = constraints.requiredCategories || [];
  const requiredMatch =
    (required.includes("noodle") &&
      ["soup-noodle", "cold-noodle"].includes(category.id)) ||
    (required.includes("rice") &&
      ["rice-meal", "rice-noodle-home", "healthy-bowl"].includes(category.id)) ||
    (required.includes("light") &&
      ["light-meal", "healthy-bowl", "porridge"].includes(category.id));
  if (required.length) {
    score += requiredMatch ? 80 : -200;
    if (requiredMatch) reasons.push("符合你指定的饭/面/轻食类型");
  }
  const canonicalText = `${category.name} ${category.aliases.join(" ")}`;
  const explicit = category.aliases.some((alias) =>
    constraints.rawText.includes(alias),
  );
  if (explicit) {
    score += 60;
    reasons.push(`你明确提到了“${category.name}”`);
  }
  if (needs.warm && category.traits.includes("温暖")) {
    score += 18;
    reasons.push("符合你想吃热乎的需求");
  }
  if (needs.social && category.traits.includes("社交")) {
    score += 20;
    reasons.push("适合和朋友一起吃");
  }
  if (needs.light && (category.traits.includes("清爽") || category.traits.includes("轻盈"))) {
    score += 18;
    reasons.push("符合想吃清爽一点的需求");
  }
  if (needs.full && category.traits.includes("饱腹")) {
    score += 14;
    reasons.push("足够有饱腹感");
  }
  if (needs.comfort && category.traits.includes("舒适")) {
    score += 10;
    reasons.push("属于比较稳妥、有安慰感的品类");
  }
  if (needs.quick && category.traits.includes("快速")) {
    score += 14;
    reasons.push("出餐和选择通常更省时间");
  }
  if (needs.solo && category.traits.includes("独食")) {
    score += 8;
    reasons.push("适合一个人吃");
  }
  if (constraints.mood === "refreshing" && category.traits.includes("清爽")) {
    score += 10;
  }
  if (constraints.mood === "comfort" && category.traits.includes("舒适")) {
    score += 8;
  }
  if (Number.isFinite(constraints.budget)) {
    if (constraints.budget <= 15) {
      score += category.costLevel === 1 ? 10 : category.costLevel === 2 ? -4 : -18;
    } else if (constraints.budget <= 25) {
      score += category.costLevel <= 2 ? 5 : -5;
    } else if (constraints.budget >= 40 && !needs.quick) {
      score += category.costLevel === 3 ? 12 : category.costLevel === 2 ? 8 : 0;
      if (category.costLevel >= 2) {
        reasons.push("预算允许尝试更完整的一顿");
      }
    }
  }
  if (
    constraints.maxWait == null ||
    (Number.isFinite(constraints.maxWait) && constraints.maxWait > 30)
  ) {
    if (category.traits.includes("社交") || category.traits.includes("温暖")) {
      score += 5;
      reasons.push("时间比较宽裕，不必只选最快出餐的");
    }
  }
  if (needs.quick && category.traits.includes("快速")) {
    score += 5;
  }
  if (needs.avoidNoodles && /面|粉/.test(canonicalText)) {
    score -= 100;
    reasons.push("你明确不想吃面");
  }
  return { score: score + stableJitter(`${constraints.rawText}|${category.id}`), reasons, explicit };
}

function representativeDish(db, categoryId, userId, constraints) {
  const local = getUserDishes(db, userId).filter(
    (dish) => dish.categoryId === categoryId,
  );
  if (local.length) {
    const localResult = recommendDish(local, constraints, []);
    if (localResult.status === "recommended") {
      return {
        dish: localResult.dish,
        kind: "local-dish",
        rationale: localResult.rationale,
        scoreBreakdown: localResult.scoreBreakdown,
      };
    }
  }
  const excluded = constraints.avoidDishIds || [];
  const placeholders = excluded.map(() => "?").join(",");
  const globalDish = db
    .prepare(`
      SELECT * FROM dishes
      WHERE category_id = ? AND owner_user_id = 'global' AND available = 1
        ${excluded.length ? `AND id NOT IN (${placeholders})` : ""}
      ORDER BY price ASC
      LIMIT 1
    `)
    .get(categoryId, ...excluded);
  return {
    dish: globalDish ? dbRowForRepresentative(globalDish) : null,
    kind: "category",
    rationale: [],
    scoreBreakdown: [],
  };
}

function dbRowForRepresentative(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    categoryId: row.category_id,
    price: Number(row.price),
    waitMinutes: Number(row.wait_minutes),
  };
}

export function recommendCategory({ db, constraints, userId = "demo", events = [] }) {
  if (Number.isFinite(constraints.budget) && constraints.budget < 5) {
    const budget = Math.min(200, constraints.budget + 5);
    return {
      status: "no_match",
      dish: null,
      category: null,
      constraints,
      candidateCount: 0,
      rejectedCounts: { budget: 1 },
      relaxationOptions: [
        {
          type: "budget",
          value: budget,
          label: `把预算放宽到 ${budget} 元`,
        },
      ],
      rationale: `通用品类通常也有最低成本，${constraints.budget} 元暂时没有可靠建议。可以${`把预算放宽到 ${budget} 元`}。`,
    };
  }
  const needs = deriveNeeds(constraints.rawText || "");
  const categories = getFoodCategories(db).filter((category) =>
    category.mealPeriods.includes(constraints.mealPeriod) &&
    !constraints.excludedCategoryIds?.includes(category.id),
  );
  const ranked = categories
    .map((category) => ({ category, ...categoryMatchesIntent(category, needs, constraints) }))
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) {
    return {
      status: "no_match",
      dish: null,
      category: null,
      constraints,
      rationale: "当前没有适合这个餐次的通用品类。",
    };
  }
  let winner = ranked[0];
  let representative = representativeDish(db, winner.category.id, userId, constraints);
  for (const candidate of ranked) {
    const tested = representativeDish(db, candidate.category.id, userId, constraints);
    if (tested.dish) {
      winner = candidate;
      representative = tested;
      break;
    }
  }
  if (!representative.dish) {
    return {
      status: "no_match",
      dish: null,
      category: null,
      constraints,
      candidateCount: 0,
      relaxationOptions: [],
      rationale: "当前约束下没有可继续推荐的通用品类。",
    };
  }
  const recentCategories = new Set(
    events
      .map((event) => event.categoryId)
      .filter(Boolean),
  );
  const categoryRationale = [
    ...(winner.reasons.length ? winner.reasons : [winner.category.description]),
    ...(representative.rationale || []),
  ];
  if (recentCategories.has(winner.category.id)) {
    categoryRationale.push("最近吃过同类，但今天更匹配你的需求");
  }
  return {
    status: "recommended",
    recommendationKind: representative.kind,
    category: winner.category,
    examples: winner.category.examples,
    dish: representative.dish,
    score: Math.round(winner.score),
    rationale: categoryRationale,
    scoreBreakdown: representative.scoreBreakdown?.length
      ? representative.scoreBreakdown
      : categoryRationale.map((reason, index) => ({
          label: index === 0 ? "主要匹配" : "补充匹配",
          value: 0,
          reason,
        })),
    constraints,
    candidateCount: ranked.length,
  };
}
