(() => {
  const nativeFetch = window.fetch.bind(window);
  const STORAGE_KEY = "fandian.static.v1";
  const FOREIGN_CUISINES = new Set([
    "西式",
    "日料",
    "韩餐",
    "东南亚",
    "外国料理",
    "其他外国料理",
  ]);
  const INGREDIENT_ALIASES = {
    面条: "面食",
    挂面: "面食",
    面粉: "面食",
    酸奶: "乳制品",
    芝士: "乳制品",
    豆浆: "大豆",
    豆干: "大豆",
  };

  const datasets = {};
  const initialized = (async () => {
    const base = new URL("./data/", document.baseURI);
    const load = (name) => nativeFetch(new URL(name, base)).then((res) => res.json());
    const [dishes, categories, catalog, teaBrands] = await Promise.all([
      load("seed_dishes.json"),
      load("seed_food_categories.json"),
      load("seed_meal_catalog.json"),
      load("seed_tea_brands.json"),
    ]);
    Object.assign(datasets, { dishes, categories, catalog, teaBrands });
  })();

  function defaultStore() {
    return {
      profiles: {},
      events: [],
      customDishes: [],
      sessions: {},
      unavailable: [],
      teaEvents: [],
      demoLoaded: [],
    };
  }

  function readStore() {
    try {
      return { ...defaultStore(), ...JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") };
    } catch {
      return defaultStore();
    }
  }

  function writeStore(store) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  }

  function profileFor(store, userId) {
    return (
      store.profiles[userId] || {
        avoidIngredients: [],
        spicyLimit: 2,
        defaultBudget: 20,
        defaultMaxWait: 15,
        preferences: {},
      }
    );
  }

  function unique(values) {
    return [...new Set(values.filter(Boolean))];
  }

  function normalize(value) {
    return INGREDIENT_ALIASES[value] || value;
  }

  function stableJitter(text) {
    let value = 0;
    for (const char of text) value = (value * 31 + char.charCodeAt(0)) | 0;
    return (Math.abs(value) % 1000) / 1000;
  }

  function hasPositiveMention(text, hint) {
    let from = 0;
    while (from < text.length) {
      const index = text.indexOf(hint, from);
      if (index === -1) return false;
      const prefix = text.slice(Math.max(0, index - 6), index);
      if (!/(?:不|别|不要|不想|不能)(?:吃|要|想|很|太|是)?$/.test(prefix)) {
        return true;
      }
      from = index + hint.length;
    }
    return false;
  }

  function parseText(text, profile, mealPeriod, filters = {}) {
    const constraints = {
      budget:
        filters.budget === null
          ? null
          : Number.isFinite(filters.budget)
            ? filters.budget
            : profile.defaultBudget,
      maxWait:
        filters.maxWait === null
          ? null
          : Number.isFinite(filters.maxWait)
            ? filters.maxWait
            : profile.defaultMaxWait,
      spicyLimit: profile.spicyLimit,
      mealPeriod: mealPeriod === "dinner" ? "dinner" : "lunch",
      requestedForms: filters.requestedForms || [],
      requestedCuisines: filters.requestedCuisines || [],
      servingMode: filters.servingMode || null,
      excludeIngredients: [...profile.avoidIngredients],
      avoidDishIds: [],
    };
    const budgetMatch = text.match(/(?:预算\s*)?(\d{1,3})\s*(?:元|块)(?:以内|以下)?/);
    if (/预算不限|不限预算/.test(text)) constraints.budget = null;
    else if (budgetMatch) constraints.budget = Math.min(200, Number(budgetMatch[1]));

    const waitMatch = text.match(/(?:排队|等待|等)?\s*(\d{1,2})\s*(?:分钟|min)/i);
    if (/不限时间|时间不限|不赶时间/.test(text)) constraints.maxWait = null;
    else if (waitMatch) constraints.maxWait = Math.min(90, Number(waitMatch[1]));
    else if (/不想排队|赶时间|来不及|快点/.test(text)) {
      constraints.maxWait = Math.min(constraints.maxWait ?? 8, 8);
    }

    if (/不想吃辣|不吃辣|怕辣|不能吃辣|不要辣/.test(text)) constraints.spicyLimit = 0;
    else if (/微辣|一点辣|小辣|别太辣/.test(text)) {
      constraints.spicyLimit = Math.min(constraints.spicyLimit, 1);
    } else if (/能吃辣|重辣|越辣越好/.test(text)) constraints.spicyLimit = 2;

    const ingredients = [
      "香菜", "花生", "芝麻", "牛肉", "猪肉", "鸡肉", "鱼", "虾", "鸡蛋",
      "豆腐", "牛奶", "乳制品", "面食", "小麦", "葱", "蒜", "蘑菇", "香菇",
      "木耳", "土豆", "番茄", "辣椒", "花椒", "大豆",
    ];
    for (const ingredient of ingredients) {
      const patterns = [
        `不吃${ingredient}`,
        `不想吃${ingredient}`,
        `不要${ingredient}`,
        `别吃${ingredient}`,
        `${ingredient}过敏`,
      ];
      if (patterns.some((pattern) => text.includes(pattern))) {
        constraints.excludeIngredients.push(ingredient);
      }
    }
    if (/不想吃面|不吃面|不要吃面|别吃面/.test(text)) {
      constraints.excludeIngredients.push("面食");
    }

    if (!constraints.servingMode) {
      if (/我一个人|自己吃|一个人吃|独食/.test(text)) constraints.servingMode = "一个人";
      else if (/两个人|两人|和对象|和伴侣/.test(text)) constraints.servingMode = "两个人";
      else if (/多人|朋友|聚餐|大家一起/.test(text)) constraints.servingMode = "多人";
    }
    if (!constraints.requestedForms.length) {
      const forms = [
        ["米饭", ["米饭", "盖饭", "炒饭", "吃米"]],
        ["面/粉", ["面条", "拉面", "米线", "米粉", "吃面"]],
        ["锅物", ["火锅", "麻辣烫", "砂锅"]],
        ["烤类", ["烧烤", "烤肉", "烤鱼"]],
        ["轻食", ["轻食", "沙拉"]],
        ["快餐", ["汉堡", "炸鸡", "快餐", "披萨"]],
      ];
      for (const [form, hints] of forms) {
        if (hints.some((hint) => hasPositiveMention(text, hint))) {
          constraints.requestedForms.push(form);
        }
      }
    }
    if (!constraints.requestedCuisines.length) {
      const cuisines = [
        ["中式", ["中餐", "中国菜", "中式"]],
        ["日料", ["日料", "日本料理", "寿司"]],
        ["韩餐", ["韩餐", "韩国料理", "韩式"]],
        ["东南亚", ["东南亚", "泰餐", "越南菜"]],
        ["西式", ["西餐", "西式", "牛排", "披萨", "意面"]],
        ["外国料理", ["外国料理", "外国菜"]],
      ];
      for (const [cuisine, hints] of cuisines) {
        if (hints.some((hint) => text.includes(hint))) {
          constraints.requestedCuisines.push(cuisine);
        }
      }
    }
    constraints.excludeIngredients = unique(constraints.excludeIngredients.map(normalize));
    constraints.requestedForms = unique(constraints.requestedForms);
    constraints.requestedCuisines = unique(constraints.requestedCuisines);
    constraints.rawText = text;
    return constraints;
  }

  function blockedIngredient(item, constraints) {
    return (item.ingredients || []).some((ingredient) => {
      const current = normalize(ingredient);
      return constraints.excludeIngredients.some(
        (blocked) => current.includes(blocked) || blocked.includes(current),
      );
    });
  }

  function deriveNeeds(text) {
    return {
      warm: /冷|凉|暖|热乎|热汤|下雨|冬天|火锅|砂锅/.test(text),
      social: /朋友|一起|聚餐|热闹|分享/.test(text),
      light: /清爽|清淡|轻食|减脂|不油|别太油|蔬菜/.test(text),
      full: /饿|饱|扎实|分量|满足/.test(text),
      comfort: /烦|累|难受|安慰|想吃点好的/.test(text),
      quick: /赶时间|快点|来不及|马上|不想排队/.test(text),
    };
  }

  function scoreItem(item, constraints, needs, store, userId) {
    let score = item.commonness * 3;
    const reasons = [
      item.commonness >= 4 ? "是大家比较熟悉的选择" : "相对具体，不容易和别人重复",
    ];
    if (constraints.rawText.includes(item.name)) {
      score += 100;
      reasons.push(`你明确提到了“${item.name}”`);
    }
    if (constraints.requestedForms.length) {
      const match = item.forms.some((form) => constraints.requestedForms.includes(form));
      score += match ? 30 : -100;
      if (match) reasons.push(`符合${constraints.requestedForms.join("、")}方向`);
    }
    if (constraints.requestedCuisines.length) {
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
      score += item.servingModes.includes(constraints.servingMode) ? 22 : -80;
    }
    if (needs.warm && item.traits.includes("热乎")) {
      score += 20;
      reasons.push("符合你想吃热乎的需求");
    }
    if (needs.social && item.traits.includes("社交")) {
      score += 20;
      reasons.push("适合和朋友一起吃");
    }
    if (needs.light && /清爽|清淡|轻食/.test(item.traits.join(" "))) {
      score += 20;
      reasons.push("符合想吃清爽一点的需求");
    }
    if (needs.full && item.traits.includes("饱腹")) {
      score += 14;
      reasons.push("足够有饱腹感");
    }
    if (needs.comfort && /家常|温和|热乎|舒适/.test(item.traits.join(" "))) {
      score += 10;
    }
    if (needs.quick && item.timeLevel === "quick") {
      score += 15;
      reasons.push("属于较快能解决的选择");
    }
    if (Number.isFinite(constraints.budget)) {
      if (constraints.budget <= 15 && item.costLevel > 1) score -= 45;
      else if (constraints.budget <= 25 && item.costLevel > 2) score -= 30;
      else if (constraints.budget >= 40 && item.costLevel >= 2) {
        score += 10;
        reasons.push("预算允许选择更完整的一餐");
      }
    }
    if (constraints.maxWait != null) {
      if (constraints.maxWait <= 10 && item.timeLevel !== "quick") score -= 70;
      else if (constraints.maxWait <= 20 && item.timeLevel === "long") score -= 45;
    }
    const recent = store.events
      .filter((event) => event.userId === userId)
      .slice(0, 12)
      .some((event) => event.itemId === item.id);
    if (recent) {
      score -= 18;
      reasons.push("最近选过相近口味，因此降低重复");
    }
    return {
      score: score + stableJitter(`${constraints.rawText}|${item.id}`) * 2,
      reasons,
    };
  }

  function resultFromItem(item, candidates, constraints, reasons, score) {
    const approximatePrice = Math.min(60, Math.max(8, item.costLevel * 9));
    const waitMinutes = item.timeLevel === "quick" ? 6 : item.timeLevel === "long" ? 25 : 12;
    return {
      status: "recommended",
      recommendationKind: item.kind,
      item,
      suggestion: item.name,
      dish: {
        id: item.id,
        brand: "",
        name: item.name,
        category: item.forms.includes("米饭") ? "rice" : item.forms.includes("面/粉") ? "noodle" : "snack",
        price: approximatePrice,
        waitMinutes,
        spicyLevel: item.ingredients.some((value) => /辣椒|花椒/.test(value)) ? 2 : 0,
        mealPeriods: item.mealPeriods,
        ingredients: item.ingredients,
        tags: item.traits,
        description: item.cuisines.join(" · "),
        source: "GitHub Pages 静态版",
        available: true,
      },
      score: Math.round(score),
      rationale: reasons,
      scoreBreakdown: reasons.map((reason, index) => ({
        label: index === 0 ? "大众程度" : "偏好匹配",
        value: 0,
        reason,
      })),
      constraints,
      candidateCount: candidates.length,
    };
  }

  function chooseItem(text, profile, mealPeriod, filters, store, userId, excludedIds = []) {
    const constraints = parseText(text, profile, mealPeriod, filters);
    constraints.avoidDishIds = excludedIds;
    if (Number.isFinite(constraints.budget) && constraints.budget < 5) {
      return {
        status: "no_match",
        dish: null,
        item: null,
        constraints,
        candidateCount: 0,
        relaxationOptions: [
          { type: "budget", value: 8, label: "把预算放宽到 8 元" },
        ],
        rationale: "当前预算低于静态版演示数据的最低可靠成本。",
      };
    }
    const needs = deriveNeeds(text);
    const candidates = datasets.catalog.filter((item) => {
      if (!item.available || !item.mealPeriods.includes(constraints.mealPeriod)) return false;
      if (excludedIds.includes(item.id)) return false;
      if (constraints.requestedForms.length &&
          !item.forms.some((form) => constraints.requestedForms.includes(form))) return false;
      if (constraints.requestedCuisines.length) {
        const foreignRoot = constraints.requestedCuisines.includes("外国料理");
        if (!item.cuisines.some((cuisine) =>
          constraints.requestedCuisines.includes(cuisine) ||
          (foreignRoot && FOREIGN_CUISINES.has(cuisine)))) return false;
      }
      if (constraints.servingMode && !item.servingModes.includes(constraints.servingMode)) {
        return false;
      }
      if (blockedIngredient(item, constraints)) return false;
      if (constraints.spicyLimit === 0 && item.ingredients.some((value) => /辣椒|花椒/.test(value))) {
        return false;
      }
      if (constraints.maxWait != null && constraints.maxWait <= 10 && item.timeLevel !== "quick") {
        return false;
      }
      if (/不想吃|不吃|不要/.test(text)) {
        const negated = item.cuisines.find((cuisine) =>
          new RegExp(`(?:不想吃|不吃|不要).{0,3}${cuisine}`).test(text));
        if (negated) return false;
      }
      return true;
    });
    if (!candidates.length) {
      const options = [];
      if (Number.isFinite(constraints.budget)) {
        options.push({
          type: "budget",
          value: Math.min(200, constraints.budget + 5),
          label: `把预算放宽到 ${Math.min(200, constraints.budget + 5)} 元`,
        });
      }
      if (constraints.maxWait != null) {
        options.push({ type: "wait", value: 30, label: "把等待放宽到 30 分钟" });
      }
      if (constraints.spicyLimit === 0) {
        options.push({ type: "spicy", value: 1, label: "允许微辣" });
      }
      return {
        status: "no_match",
        dish: null,
        item: null,
        constraints,
        candidateCount: 0,
        relaxationOptions: options,
        rationale: "当前条件下没有静态目录中的具体选择，不会临时编造菜品。",
      };
    }
    const ranked = candidates
      .map((item) => ({ item, ...scoreItem(item, constraints, needs, store, userId) }))
      .sort((a, b) => b.score - a.score);
    return resultFromItem(
      ranked[0].item,
      candidates,
      constraints,
      ranked[0].reasons,
      ranked[0].score,
    );
  }

  function decorateEvent(store, event) {
    const item = datasets.catalog.find((entry) => entry.id === event.itemId);
    const dish = [...datasets.dishes, ...store.customDishes].find(
      (entry) => entry.id === event.itemId,
    );
    return {
      ...event,
      dishName: event.dishName || item?.name || dish?.name || "未知选择",
      brand: event.brand || dish?.brand || "",
      category: event.category || dish?.category || "",
    };
  }

  function publicState(store, userId) {
    const teaSince = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return {
      profile: profileFor(store, userId),
      dishes: [...datasets.dishes, ...store.customDishes].filter(
        (dish) => !store.unavailable.includes(dish.id),
      ),
      catalogCount: datasets.catalog.length,
      teaBrands: datasets.teaBrands.filter((brand) => brand.available),
      events: store.events
        .filter((event) => event.userId === userId)
        .slice(0, 30)
        .map((event) => decorateEvent(store, event)),
      teaWeekCount: store.teaEvents.filter(
        (event) => event.userId === userId && new Date(event.createdAt).getTime() >= teaSince,
      ).length,
      llm: { configured: false, provider: "浏览器静态引擎", mode: "local-static" },
      dataNote: "GitHub Pages 静态演示：记忆保存在当前浏览器，不跨设备同步。",
    };
  }

  function addEvent(store, event) {
    store.events.unshift({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      ...event,
    });
    store.events = store.events.slice(0, 200);
  }

  function getSession(store, sessionId, userId) {
    return store.sessions[sessionId]?.userId === userId
      ? store.sessions[sessionId]
      : null;
  }

  function saveSession(store, sessionId, userId, state) {
    store.sessions[sessionId] = { userId, ...state };
  }

  async function handleApi(path, method, body, url) {
    const store = readStore();
    const input = body && typeof body === "object" ? body : {};
    const userId = String(input.userId || url.searchParams.get("userId") || "demo");

    if (path === "/api/state" && method === "GET") {
      return [200, publicState(store, userId)];
    }
    if (path === "/api/health" && method === "GET") {
      return [200, { ok: true, llm: "local-static", dishes: datasets.dishes.length, catalog: datasets.catalog.length }];
    }
    if (path === "/api/decide" && method === "POST") {
      const text = String(input.request || "").trim();
      if (!text) return [400, { error: "请先说一句你现在想吃什么。" }];
      const sessionId = String(input.sessionId || crypto.randomUUID());
      const previous = getSession(store, sessionId, userId) || {};
      const mealPeriod = input.mealPeriod || previous.mealPeriod || "lunch";
      const filters = Object.prototype.hasOwnProperty.call(input, "filters")
        ? input.filters || {}
        : previous.filters || {};
      let result;
      if (input.relaxation && previous.request) {
        const nextFilters = { ...filters };
        if (input.relaxation.type === "budget") nextFilters.budget = Number(input.relaxation.value);
        if (input.relaxation.type === "wait") nextFilters.maxWait = Number(input.relaxation.value);
        result = chooseItem(
          previous.request,
          profileFor(store, userId),
          previous.mealPeriod || mealPeriod,
          nextFilters,
          store,
          userId,
          previous.lastItemId ? [previous.lastItemId] : [],
        );
      } else {
        result = chooseItem(
          text,
          profileFor(store, userId),
          mealPeriod,
          filters,
          store,
          userId,
          [],
        );
      }
      result.sessionId = sessionId;
      saveSession(store, sessionId, userId, {
        request: text,
        mealPeriod,
        filters,
        lastItemId: result.item?.id || null,
        lastDishId: result.dish?.id || null,
        lastStatus: result.status,
      });
      writeStore(store);
      return [200, result];
    }
    if (path === "/api/rejudge" && method === "POST") {
      const sessionId = String(input.sessionId || crypto.randomUUID());
      const previous = getSession(store, sessionId, userId) || {};
      const rejectedId = input.dish?.id || previous.lastItemId;
      if (!rejectedId) return [400, { error: "缺少需要替换的菜品" }];
      addEvent(store, {
        userId,
        itemId: rejectedId,
        eventType: "rejected",
        reason: input.reason || "another",
        requestText: String(input.request || previous.request || ""),
        mealPeriod: input.mealPeriod || previous.mealPeriod || "lunch",
      });
      const result = chooseItem(
        String(input.request || previous.request || ""),
        profileFor(store, userId),
        input.mealPeriod || previous.mealPeriod || "lunch",
        previous.filters || {},
        store,
        userId,
        [...(previous.lastItemId ? [previous.lastItemId] : []), rejectedId],
      );
      result.sessionId = sessionId;
      saveSession(store, sessionId, userId, {
        ...previous,
        lastItemId: result.item?.id || null,
        lastDishId: result.dish?.id || null,
        lastStatus: result.status,
      });
      writeStore(store);
      return [200, result];
    }
    if (path === "/api/accept" && method === "POST") {
      const session = getSession(store, input.sessionId, userId);
      if (!session || session.lastStatus !== "recommended" || session.lastItemId !== input.dishId) {
        return [400, { error: "只能接受当前会话最近一次推荐" }];
      }
      addEvent(store, {
        userId,
        itemId: input.dishId,
        eventType: "accepted",
        requestText: input.request || session.request || "",
        mealPeriod: input.mealPeriod || session.mealPeriod || "lunch",
      });
      writeStore(store);
      return [200, { ok: true, state: publicState(store, userId) }];
    }
    if (path === "/api/rating" && method === "POST") {
      addEvent(store, {
        userId,
        itemId: input.dishId,
        eventType: "rated",
        reason: input.rating,
        requestText: input.request || "",
        mealPeriod: input.mealPeriod || "lunch",
      });
      writeStore(store);
      return [200, { ok: true, state: publicState(store, userId) }];
    }
    if (path === "/api/profile" && method === "POST") {
      const current = profileFor(store, userId);
      store.profiles[userId] = {
        ...current,
        avoidIngredients: Array.isArray(input.avoidIngredients)
          ? input.avoidIngredients
          : current.avoidIngredients,
        spicyLimit: [0, 1, 2].includes(Number(input.spicyLimit))
          ? Number(input.spicyLimit)
          : current.spicyLimit,
        preferences: input.preferences || current.preferences,
      };
      writeStore(store);
      return [200, { ok: true, profile: store.profiles[userId], state: publicState(store, userId) }];
    }
    if (path === "/api/dishes" && method === "POST") {
      if (!String(input.name || "").trim()) return [400, { error: "菜名不能为空" }];
      if (store.customDishes.some((dish) => dish.name === input.name)) {
        return [400, { error: "同名菜品已存在" }];
      }
      const dish = {
        id: `static-${crypto.randomUUID()}`,
        brand: "",
        name: String(input.name).trim(),
        category: String(input.category || "rice"),
        price: Number(input.price) || 12,
        waitMinutes: Number(input.waitMinutes) || 10,
        spicyLevel: Number(input.spicyLevel) || 0,
        mealPeriods: ["lunch", "dinner"],
        ingredients: String(input.ingredientsText || "").split(/[，,、\s]+/).filter(Boolean),
        tags: String(input.tagsText || "").split(/[，,、\s]+/).filter(Boolean),
        description: "当前浏览器保存的自定义菜品",
        source: "GitHub Pages 浏览器菜单",
        available: true,
      };
      store.customDishes.push(dish);
      writeStore(store);
      return [201, { ok: true, dish, state: publicState(store, userId) }];
    }
    const soldOutMatch = path.match(/^\/api\/dishes\/([^/]+)\/sold-out$/);
    if (soldOutMatch && method === "POST") {
      const id = decodeURIComponent(soldOutMatch[1]);
      store.unavailable = input.available
        ? store.unavailable.filter((value) => value !== id)
        : unique([...store.unavailable, id]);
      writeStore(store);
      return [200, { ok: true, state: publicState(store, userId) }];
    }
    if (path === "/api/demo-memory" && method === "POST") {
      const alreadyLoaded = store.demoLoaded.includes(userId);
      if (!alreadyLoaded) {
        const sample = datasets.dishes.slice(0, 2);
        for (const dish of sample) {
          addEvent(store, {
            userId,
            itemId: dish.id,
            eventType: "rated",
            reason: "average",
            requestText: "演示记录",
            mealPeriod: "lunch",
            isDemo: true,
          });
        }
        store.demoLoaded.push(userId);
        writeStore(store);
      }
      return [200, { ok: true, added: !alreadyLoaded, state: publicState(store, userId) }];
    }
    if (path === "/api/tea/decide" && method === "POST") {
      const brands = datasets.teaBrands.filter((brand) => brand.available);
      const brand = brands[Math.floor(Math.random() * brands.length)];
      return [200, {
        brand,
        reminder: "品牌选择只记录次数，不估算糖量或实际摄入。",
      }];
    }
    if (path === "/api/tea/accept" && method === "POST") {
      const brand = datasets.teaBrands.find((entry) => entry.id === input.brandId);
      if (!brand) return [400, { error: "奶茶品牌不存在" }];
      store.teaEvents.unshift({
        id: crypto.randomUUID(),
        userId,
        brandId: brand.id,
        brandName: brand.name,
        createdAt: new Date().toISOString(),
      });
      writeStore(store);
      const state = publicState(store, userId);
      return [200, { ok: true, weekCount: state.teaWeekCount, state }];
    }
    if (path === "/api/metrics" && method === "GET") {
      const events = store.events.filter((event) => event.userId === userId);
      return [200, {
        decisions: events.filter((event) => event.eventType === "accepted" || event.eventType === "rejected").length,
        accepted: events.filter((event) => event.eventType === "accepted").length,
        rejected: events.filter((event) => event.eventType === "rejected").length,
        diversity: new Set(events.map((event) => event.itemId)).size,
        averageDecisionMs: 0,
      }];
    }
    return [404, { error: "静态接口不存在" }];
  }

  window.fetch = async (resource, options = {}) => {
    const requestUrl = new URL(
      typeof resource === "string" ? resource : resource.url,
      document.baseURI,
    );
    if (!requestUrl.pathname.includes("/api/")) {
      return nativeFetch(resource, options);
    }
    await initialized;
    try {
      const body = options.body ? JSON.parse(options.body) : {};
      const [status, payload] = await handleApi(
        requestUrl.pathname,
        String(options.method || "GET").toUpperCase(),
        body,
        requestUrl,
      );
      return new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      return new Response(JSON.stringify({ error: error.message || "静态引擎出错" }), {
        status: 500,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
  };
})();
