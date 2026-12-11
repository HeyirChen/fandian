import {
  addEvent,
  getMealCatalog,
  getProfile,
  getDishById,
  getUserDishes,
  listEvents,
} from "./db.mjs";
import { recommendMeal } from "./meal_decision.mjs";
import { recommendDish } from "./decision.mjs";
import { mergeLlmConstraints, parseLocalRequest } from "./intake.mjs";
import {
  getLlmStatus,
  understandWithLlm,
  writeNarration,
} from "./llm.mjs";

export function isNarrationSafe(narration, selectedDish, allDishes) {
  if (!narration || !selectedDish?.name || !narration.includes(selectedDish.name)) {
    return false;
  }
  return !allDishes
    .filter((dish) => dish.id !== selectedDish.id)
    .some((dish) => narration.includes(dish.name));
}

export async function runAgent({
  db,
  rawText,
  mealPeriod = "lunch",
  useLlm = true,
  overrides = {},
  userId = "demo",
}) {
  const trace = [
    { tool: "读取用户记忆", detail: "忌口、预算、最近记录", state: "ok" },
  ];
  const profile = getProfile(db, userId);
  const narrationEnabled = !["0", "false", "off"].includes(
    String(process.env.LLM_NARRATION || "").toLowerCase(),
  );
  let llmConstraints = null;
  let llmError = null;
  let llmFailed = false;

  if (useLlm && getLlmStatus().configured) {
    try {
      llmConstraints = await understandWithLlm(rawText, profile, mealPeriod);
      trace.push({
        tool: "理解自然语言",
        detail: llmConstraints ? "模型已把需求整理为约束" : "模型未返回有效工具参数",
        state: llmConstraints ? "ok" : "fallback",
      });
    } catch (error) {
      llmError = error.message;
      llmFailed = true;
      trace.push({
        tool: "理解自然语言",
        detail: `模型不可用，切换本地规则：${error.message}`,
        state: "fallback",
      });
    }
  } else {
    trace.push({
      tool: "理解自然语言",
      detail: "未配置模型，本地规则接管",
      state: "local",
    });
  }

  const local = parseLocalRequest(rawText, { profile, mealPeriod });
  const constraints = mergeLlmConstraints(local, llmConstraints);
  Object.assign(constraints, overrides);
  const events = listEvents(db, 100, userId);
  let result;
  const localDishes = getUserDishes(db, userId);
  const localMatch =
    localDishes.length &&
    (constraints.diningMode === "cook" ||
      localDishes.some((dish) => constraints.rawText.includes(dish.name)));
  if (localMatch) {
    const localResult = recommendDish(localDishes, constraints, events);
    if (localResult.status === "recommended") {
      result = {
        ...localResult,
        recommendationKind: "local-dish",
        item: {
          id: `local-${localResult.dish.id}`,
          name: localResult.dish.name,
          kind: "local-dish",
          cuisines: ["用户菜单"],
          forms: [localResult.dish.category],
          traits: localResult.dish.tags,
          ingredients: localResult.dish.ingredients,
        },
        suggestion: localResult.dish.name,
      };
    }
  }
  result ??= recommendMeal({ db, constraints, events });
  result.constraints = constraints;
  result.memory = {
    avoidIngredients: constraints.excludeIngredients,
    recentDishIds: events.slice(0, 5).map((event) => event.dishId),
  };

  trace.push({
    tool: "匹配具体餐食",
    detail: `根据场景、形态、菜系和具体菜名比较 ${result.candidateCount || 0} 个选择`,
    state: "ok",
  });

  if (result.status === "recommended") {
    trace.push({
      tool: "锁定选择",
      detail: `${result.suggestion || result.item.name}（${result.item.id}），后续文案不能换选择`,
      state: "ok",
    });
  } else {
    trace.push({
      tool: "停止推荐",
      detail: "没有合法候选，拒绝编造菜品",
      state: "blocked",
    });
  }

  let narration = null;
  if (
    result.status === "recommended" &&
    useLlm &&
    getLlmStatus().configured &&
    narrationEnabled &&
    !llmFailed
  ) {
    try {
      narration = await writeNarration(result);
      const catalog = getMealCatalog(db);
      if (!isNarrationSafe(narration, result.item, catalog)) {
        narration = null;
      }
      trace.push({
        tool: "生成推荐文案",
        detail: narration
          ? "文案已通过品类锁定校验"
          : "文案未锁定所选品类，已回退本地模板",
        state: narration ? "ok" : "fallback",
      });
    } catch (error) {
      trace.push({
        tool: "生成推荐文案",
        detail: `模型不可用，使用本地文案：${error.message}`,
        state: "fallback",
      });
    }
  } else if (
    result.status === "recommended" &&
    getLlmStatus().configured &&
    !narrationEnabled
  ) {
    trace.push({
      tool: "生成推荐文案",
      detail: "模型只负责整理需求，文案由本地模板生成以缩短等待",
      state: "local",
    });
  }

  return {
    ...result,
    narration,
    trace,
    llm: {
      ...getLlmStatus(),
      error: llmError,
    },
  };
}

export async function rejudge({
  db,
  rawText,
  mealPeriod,
  rejectedDish,
  reason,
  userId = "demo",
  useLlm = false,
  baseOverrides = {},
}) {
  if (!rejectedDish?.id) {
    throw new Error("缺少需要替换的菜品");
  }
  const allowedReasons = ["expensive", "wait", "tired", "taste", "another"];
  if (!allowedReasons.includes(reason)) {
    throw new Error("无法识别更换原因");
  }
  const storedDish = getDishById(db, String(rejectedDish.id));
  if (!storedDish) {
    throw new Error("要更换的菜品不存在");
  }
  if (
    !Number.isFinite(storedDish.price) ||
    !Number.isFinite(storedDish.waitMinutes)
  ) {
    throw new Error("菜品价格或等待时间无效");
  }

  addEvent(db, {
    userId,
    dishId: storedDish.id,
    eventType: "rejected",
    reason,
    requestText: rawText,
    mealPeriod,
  });

  const overrides = {
    ...baseOverrides,
    avoidDishIds: [storedDish.id],
  };
  const catalogItem = getMealCatalog(db).find(
    (item) => item.dishId === storedDish.id,
  );
  if (reason === "expensive") {
    overrides.priceTarget = Math.max(1, storedDish.price - 1);
  }
  if (reason === "wait") {
    overrides.waitTarget = Math.max(1, storedDish.waitMinutes - 1);
  }
  if (reason === "tired") {
    overrides.excludedCategories = [storedDish.category];
    overrides.excludedCategoryIds = [storedDish.categoryId];
    if (catalogItem) overrides.excludedForms = catalogItem.forms;
  }
  if (reason === "another") {
    overrides.excludedCategoryIds = [storedDish.categoryId];
  }
  if (reason === "taste") {
    return {
      status: "needs_clarification",
      question: "是口味不合适，还是想换一种类型的饭？",
      options: [
        { type: "tag", value: "清淡", label: "想吃清淡一点" },
        { type: "tag", value: "热乎", label: "想吃热乎一点" },
        { type: "change", value: "tired", label: "换个类型" },
      ],
      previousDishId: storedDish.id,
      rejudgeReason: reason,
    };
  }

  const result = await runAgent({
    db,
    rawText,
    mealPeriod,
    useLlm,
    overrides,
    userId,
  });
  return {
    ...result,
    rejudgeReason: reason,
    previousDishId: storedDish.id,
  };
}
