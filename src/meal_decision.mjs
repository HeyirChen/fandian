import { getDishById, getMealCatalog } from "./db.mjs";

const INGREDIENT_ALIASES = {
  面条: "面食",
  挂面: "面食",
  面粉: "面食",
  酸奶: "乳制品",
  芝士: "乳制品",
  豆浆: "大豆",
  豆干: "大豆",
};

const FOREIGN_CUISINES = new Set([
  "西式",
  "日料",
  "韩餐",
  "东南亚",
  "外国料理",
  "其他外国料理",
]);

function normalize(value) {
  return INGREDIENT_ALIASES[value] || value;
}

function hasBlockedIngredient(item, constraints) {
  const excluded = (constraints.excludeIngredients || []).map(normalize);
  return (item.ingredients || []).some((ingredient) => {
    const current = normalize(ingredient);
    return excluded.some(
      (blocked) => current.includes(blocked) || blocked.includes(current),
    );
  });
}

function hasNegatedName(text, name) {
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf(name, from);
    if (index === -1) return false;
    const prefix = text.slice(Math.max(0, index - 7), index);
    if (/(?:不要|不想吃|不吃|别吃|排除|不要给我).{0,3}$/.test(prefix)) {
      return true;
    }
    from = index + name.length;
  }
  return false;
}

function deriveNeeds(text) {
  return {
    warm: /冷|凉|暖|热乎|热汤|下雨|冬天/.test(text),
    social: /朋友|一起|聚餐|热闹|分享/.test(text),
    light: /清爽|清淡|轻食|减脂|不油|别太油|蔬菜/.test(text),
    full: /饿|饱|扎实|分量|满足/.test(text),
    comfort: /烦|累|难受|安慰|想吃点好的/.test(text),
    quick: /赶时间|快点|来不及|马上|不想排队/.test(text),
    solo: /一个人|自己吃|独食/.test(text),
  };
}

function itemScore(item, constraints, needs, events) {
  let score = item.commonness * 3;
  const reasons = [
    item.commonness >= 5
      ? "大众接受度比较高"
      : item.commonness >= 4
        ? "是大家比较熟悉的选择"
        : "相对具体一点，不容易和别人重复",
  ];
  const text = constraints.rawText || "";
  if (text.includes(item.name)) {
    score += 100;
    reasons.push(`你明确提到了“${item.name}”`);
    if (item.kind === "brand") {
      reasons.push("这是你明确点名的品牌入口；系统不包含附近门店和排队数据");
    }
  }
  if (
    constraints.requestedForms?.length &&
    item.forms.some((form) => constraints.requestedForms.includes(form))
  ) {
    score += 30;
    reasons.push(`符合你想要的${constraints.requestedForms.join("、")}方向`);
  }
  if (constraints.requestedCuisines?.length) {
    const foreignRoot = constraints.requestedCuisines.includes("外国料理");
    const match = item.cuisines.some(
      (cuisine) =>
        constraints.requestedCuisines.includes(cuisine) ||
        (foreignRoot && FOREIGN_CUISINES.has(cuisine)),
    );
    score += match ? 28 : -100;
    if (match) reasons.push(`符合${constraints.requestedCuisines.join("、")}偏好`);
  }
  if (constraints.servingMode) {
    const match =
      item.servingModes.includes(constraints.servingMode) ||
      (constraints.servingMode === "多人" && item.servingModes.includes("两个人"));
    score += match ? 22 : -80;
    if (match) reasons.push(`适合${constraints.servingMode}`);
  }
  if (constraints.diningMode === "cook" && item.mode !== "cook") {
    score -= 120;
  }
  if (constraints.diningMode === "order" && item.kind === "dish" && item.mode === "cook") {
    score -= 4;
  }
  if (needs.warm && item.traits.includes("热乎")) {
    score += 20;
    reasons.push("符合你想吃热乎的需求");
  }
  if (needs.social && item.traits.includes("社交")) {
    score += 24;
    reasons.push("适合和朋友一起吃");
  }
  if (needs.light && /清爽|清淡|轻食/.test(item.traits.join(" "))) {
    score += 20;
    reasons.push("符合想吃清爽一点的需求");
  }
  if (needs.full && item.traits.includes("饱腹")) {
    score += 12;
    reasons.push("足够有饱腹感");
  }
  if (needs.quick && item.timeLevel === "quick") {
    score += 15;
    reasons.push("属于较快能解决的选择");
  }
  if (needs.comfort && /家常|温和|热乎|舒适/.test(item.traits.join(" "))) {
    score += 10;
  }
  if (Number.isFinite(constraints.budget)) {
    if (constraints.budget <= 15 && item.costLevel > 1) score -= 50;
    else if (constraints.budget <= 25 && item.costLevel > 2) score -= 35;
    else if (constraints.budget >= 40 && !needs.quick && item.costLevel >= 2) {
      score += item.costLevel === 3 ? 12 : 7;
      reasons.push("预算允许选择更完整的一餐");
    }
  }
  if (constraints.maxWait != null) {
    if (constraints.maxWait <= 10 && item.timeLevel !== "quick") score -= 80;
    else if (constraints.maxWait <= 20 && item.timeLevel === "long") score -= 45;
  }
  if (
    constraints.maxWait == null ||
    (Number.isFinite(constraints.maxWait) && constraints.maxWait > 30)
  ) {
    if (item.traits.includes("社交") || item.timeLevel === "long") {
      score += 6;
      reasons.push("时间宽裕，可以考虑坐下来吃的一顿");
    }
  }
  const recent = events.find((event) => event.dishId === item.dishId);
  if (recent) {
    score -= 18;
    reasons.push("最近吃过同类具体选择，因此降低重复");
  }
  score += stableJitter(`${constraints.rawText}|${item.id}`) * 2;
  return { score, reasons };
}

function stableJitter(text) {
  let value = 0;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) | 0;
  return (Math.abs(value) % 1000) / 1000;
}

function suggestionsFor(item) {
  if (
    item.kind === "dish" &&
    item.forms.some((form) => /热菜|荤菜|素菜/.test(form)) &&
    !item.forms.some((form) => /米饭|面\/粉|主食/.test(form))
  ) {
    return `${item.name} + 米饭`;
  }
  return item.name;
}

export function recommendMeal({ db, constraints, events = [] }) {
  if (Number.isFinite(constraints.budget) && constraints.budget < 5) {
    return {
      status: "no_match",
      dish: null,
      item: null,
      constraints,
      candidateCount: 0,
      rejectedCounts: { budget: 1 },
      relaxationOptions: [
        {
          type: "budget",
          value: 8,
          label: "把预算放宽到 8 元",
        },
      ],
      rationale: "当前预算低于通用目录的最低可靠成本，不硬推结果。",
    };
  }
  const needs = deriveNeeds(constraints.rawText || "");
  const explicitBrand = constraints.rawText || "";
  const candidates = getMealCatalog(db).filter((item) => {
    const text = constraints.rawText || "";
    if (hasNegatedName(text, item.name)) return false;
    if (/不想吃|不吃|不要/.test(text)) {
      const negatedCuisine = item.cuisines.find((cuisine) => {
        const aliases =
          cuisine === "韩餐" ? ["韩餐", "韩国料理", "韩式"] :
          cuisine === "日料" ? ["日料", "日本料理"] :
          cuisine === "西式" ? ["西餐", "西式"] :
          cuisine === "东南亚" ? ["东南亚", "泰餐", "越南菜"] :
          [cuisine];
        return aliases.some((alias) =>
          new RegExp(`(?:不想吃|不吃|不要).{0,3}${alias}`).test(text),
        );
      });
      if (negatedCuisine) return false;
    }
    if (constraints.avoidDishIds?.includes(item.dishId)) return false;
    if (
      constraints.excludedForms?.length &&
      item.forms.some((form) => constraints.excludedForms.includes(form))
    ) {
      return false;
    }
    if (!item.mealPeriods.includes(constraints.mealPeriod)) return false;
    if (item.kind === "brand" && !explicitBrand.includes(item.name)) return false;
    if (hasBlockedIngredient(item, constraints)) return false;
    if (constraints.spicyLimit === 0 && /辣椒|花椒/.test(item.ingredients.join(" "))) {
      return false;
    }
    if (constraints.servingMode && !item.servingModes.includes(constraints.servingMode)) {
      return false;
    }
    if (constraints.diningMode === "cook" && item.mode !== "cook") return false;
    if (constraints.maxWait != null && constraints.maxWait <= 10 && item.timeLevel !== "quick") {
      return false;
    }
    return true;
  });
  if (!candidates.length) {
    return {
      status: "no_match",
      dish: null,
      item: null,
      constraints,
      candidateCount: 0,
      relaxationOptions: [],
      rationale: "当前条件下没有数据库中的具体选择，不会临时编造菜品。",
    };
  }
  const ranked = candidates
    .map((item) => ({ item, ...itemScore(item, constraints, needs, events) }))
    .sort((a, b) => b.score - a.score);
  const winner = ranked[0];
  const dish = getDishById(db, winner.item.dishId);
  return {
    status: "recommended",
    recommendationKind: winner.item.kind,
    item: winner.item,
    suggestion: suggestionsFor(winner.item),
    dish,
    score: Math.round(winner.score),
    rationale: winner.reasons,
    scoreBreakdown: winner.reasons.map((reason, index) => ({
      label: index === 0 ? "大众程度" : "偏好匹配",
      value: 0,
      reason,
    })),
    constraints,
    candidateCount: candidates.length,
  };
}
