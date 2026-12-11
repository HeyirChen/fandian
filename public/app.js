function stableLocalId(storageKey, prefix) {
  let value = localStorage.getItem(storageKey);
  if (!value) {
    value = `${prefix}-${crypto.randomUUID()}`;
    localStorage.setItem(storageKey, value);
  }
  return value;
}

const state = {
  profile: null,
  dishes: [],
  events: [],
  currentDecision: null,
  currentRequest: "",
  currentMealPeriod: "lunch",
  teaChoice: null,
  userId: stableLocalId("fandian.userId", "user"),
  sessionId: localStorage.getItem("fandian.sessionId"),
  filters: { maxWait: "unlimited", budget: "unlimited" },
};

const $ = (selector) => document.querySelector(selector);
const resultArea = $("#result-area");
const toast = $("#toast");
const emptyTray = $("#empty-tray");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `请求失败：${response.status}`);
  }
  return data;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function formatDate(iso) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

function displayDishName(dish) {
  return [dish.brand, dish.name].filter(Boolean).join(" · ");
}

function renderTeaOptions() {
  const brands = state.teaBrands || [];
  $("#tea-options").innerHTML = brands
    .map((brand) => `<span class="tea-option"><b>${escapeHtml(brand.name)}</b></span>`)
    .join("");
}

function renderState(nextState) {
  state.profile = nextState.profile;
  state.dishes = nextState.dishes;
  state.teaBrands = nextState.teaBrands;
  state.events = nextState.events;
  $("#llm-status").textContent =
    "饭点今天在线";
  $("#dish-count-label").textContent = `${nextState.catalogCount || 0} 个常见选择`;
  $("#tea-week-count").textContent = `本周加餐 ${nextState.teaWeekCount}`;
  $("#avoid-input").value = nextState.profile.avoidIngredients.join("，");
  $("#spicy-input").value = String(nextState.profile.spicyLimit);
  renderHistory();
  renderTeaOptions();
  renderMenu();
}

function renderHistory() {
  const list = $("#history-list");
  if (!state.events.length) {
    list.innerHTML =
      '<p class="empty-state">还没有记录。吃一顿、换一顿，我才会慢慢记住你的口味。</p>';
    return;
  }

  const labels = {
    accepted: "已吃",
    rejected: "换掉",
    tea: "加餐",
  };
  const reasonLabels = {
    expensive: "太贵",
    wait: "不想排队",
    tired: "吃腻了",
    taste: "口味不合适",
  };
  list.innerHTML = state.events
    .slice(0, 8)
    .map(
      (event) => `
        <div class="history-item">
          <span class="history-dish">${escapeHtml(
            [event.brand, event.dishName].filter(Boolean).join(" · "),
          )}</span>
          <span class="history-type">${labels[event.eventType] || escapeHtml(event.eventType)}</span>
          <span class="history-meta">
            ${formatDate(event.createdAt)}
            ${event.reason ? ` · ${escapeHtml(reasonLabels[event.reason] || event.reason)}` : ""}
            ${event.isDemo ? '<span class="demo-tag">演示档案</span>' : ""}
          </span>
        </div>
      `,
    )
    .join("");
}

function renderMenu() {
  const list = $("#menu-list");
  if (!list) return;
  list.innerHTML = state.dishes
    .map(
      (dish) => `
        <div class="history-item">
          <span class="history-dish">${escapeHtml(dish.name)}</span>
          <button class="reason-button" data-sold-id="${escapeHtml(dish.id)}" data-sold-value="${dish.available ? "false" : "true"}">
            ${dish.available ? "售罄" : "恢复"}
          </button>
          <span class="history-meta">
            ¥${dish.price} · 约 ${dish.waitMinutes} 分钟 · ${escapeHtml(dish.tags.slice(0, 2).join(" / "))}
          </span>
        </div>
      `,
    )
    .join("");
  list.querySelectorAll("[data-sold-id]").forEach((button) => {
    button.addEventListener("click", () =>
      toggleSoldOut(button.dataset.soldId, button.dataset.soldValue === "true"),
    );
  });
}

async function toggleSoldOut(dishId, available) {
  try {
    const data = await api(`/api/dishes/${encodeURIComponent(dishId)}/sold-out`, {
      method: "POST",
      body: JSON.stringify({ userId: state.userId, available }),
    });
    renderState(data.state);
    showToast(available ? "菜品已恢复供应。" : "菜品已标记售罄，退出推荐池。");
  } catch (error) {
    showToast(error.message);
  }
}

async function loadState() {
  try {
    renderState(
      await api(`/api/state?userId=${encodeURIComponent(state.userId)}`),
    );
  } catch (error) {
    showToast(error.message);
  }
}

function setDecideLoading(loading) {
  const button = $("#decide-button");
  button.disabled = loading;
  button.querySelector("span").textContent = loading ? "翻菜单中…" : "帮我定一份";
}

async function decide() {
  const rawRequest = $("#request-input").value.trim();
  const casualOnly = /^(随便|你定|听你的)$/.test(rawRequest);
  if (casualOnly) {
    document.querySelectorAll(".filter-chip.active").forEach((chip) => {
      chip.classList.remove("active");
    });
  }
  const filters = casualOnly
    ? { maxWait: null, budget: null }
    : buildFilters();
  const request =
    rawRequest ||
    (Object.keys(filters).length ? "按筛选条件帮我定" : "");
  if (!request) {
    showToast("先告诉我：预算、时间和今天的状态");
    $("#request-input").focus();
    return;
  }

  state.currentRequest = request;
  state.currentMealPeriod = $("#meal-period").value;
  if (emptyTray) emptyTray.hidden = true;
  setDecideLoading(true);
  try {
    const result = await api("/api/decide", {
      method: "POST",
      body: JSON.stringify({
        request,
        mealPeriod: state.currentMealPeriod,
        userId: state.userId,
        sessionId: state.sessionId,
        filters,
      }),
    });
    if (result.sessionId) {
      state.sessionId = result.sessionId;
      localStorage.setItem("fandian.sessionId", state.sessionId);
    }
    state.currentDecision = result;
    renderDecision(result);
    resultArea.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    if (emptyTray && !state.currentDecision) emptyTray.hidden = false;
    showToast(error.message);
  } finally {
    setDecideLoading(false);
  }
}

function buildFilters() {
  const filters = {};
  const { servingMode, form, cuisine, maxWait, budget } = state.filters;
  if (servingMode) filters.servingMode = servingMode;
  if (form) filters.requestedForms = [form];
  if (cuisine) filters.requestedCuisines = [cuisine];
  if (maxWait === "unlimited") filters.maxWait = null;
  else if (maxWait) filters.maxWait = Number(maxWait);
  if (budget === "unlimited") filters.budget = null;
  else if (budget) filters.budget = Number(budget);
  return filters;
}

function renderDecision(result) {
  if (emptyTray) emptyTray.hidden = true;
  resultArea.hidden = false;
  if (result.status === "needs_clarification") {
    resultArea.innerHTML = `
      <article class="no-match">
        <p class="kicker">再确认一句</p>
        <h2>${escapeHtml(result.question || "我需要再确认一下")}</h2>
        <div class="reason-panel" id="clarification-options">
          ${(result.options || [])
            .map(
              (option, index) =>
                `<button class="reason-button" data-option-index="${index}">${escapeHtml(option.label)}</button>`,
            )
            .join("")}
        </div>
      </article>
    `;
    $("#clarification-options")
      ?.querySelectorAll("[data-option-index]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          submitClarificationOption(result.options[Number(button.dataset.optionIndex)]);
        });
      });
    return;
  }
  if (result.status === "no_match") {
    resultArea.innerHTML = `
      <article class="no-match">
        <p class="kicker">今天先不硬推</p>
        <h2>这几个条件凑不到一块</h2>
        <p>${escapeHtml(result.rationale)}</p>
        <p>我不会随便糊弄一道。可以松一个条件，或者去小店抽屉添一道菜。</p>
        <div class="reason-panel">
          ${(result.relaxationOptions || [])
            .map(
              (option, index) =>
                `<button class="reason-button" data-relax-index="${index}">${escapeHtml(option.label)}</button>`,
            )
            .join("")}
        </div>
      </article>
    `;
    resultArea.querySelectorAll("[data-relax-index]").forEach((button) => {
      button.addEventListener("click", () => {
        applyRelaxation(result.relaxationOptions[Number(button.dataset.relaxIndex)]);
      });
    });
    return;
  }

  const dish = result.dish;
  const item = result.item;
  const displayTitle = result.suggestion || item?.name || dish?.name || "今日推荐";
  const isUserMenu = dish?.source === "用户手动添加";
  const reasonButtons = [
    ["expensive", "太贵了"],
    ["wait", "不想排队"],
    ["tired", "吃腻了"],
    ["taste", "口味不合适"],
  ];
  resultArea.innerHTML = `
    <article class="verdict">
      <div class="verdict-heading">
        <h2>今 日 饭 票</h2>
        <span>${state.currentMealPeriod === "dinner" ? "晚饭" : "午饭"} · ${new Date().toLocaleDateString("zh-CN")}</span>
      </div>
      ${
        result.rejudgeReason
          ? `<p class="kicker">因为“${escapeHtml(reasonLabel(result.rejudgeReason))}”，换了一顿</p>`
          : ""
      }
      <h1 class="dish-name">${escapeHtml(displayTitle)}</h1>
      <div class="dish-meta">
        <span>${escapeHtml(item?.cuisines?.join(" · ") || "")}</span>
        <span>${escapeHtml(item?.forms?.join(" · ") || "")}</span>
        <span>${escapeHtml(item?.traits?.slice(0, 3).join(" · ") || "")}</span>
        ${isUserMenu ? `<span>你的菜单：${escapeHtml(dish.name)} · ¥${dish.price}</span>` : ""}
      </div>
      <div class="meal-badge" aria-hidden="true">今天<br />吃这顿</div>
      <blockquote class="narration">
        ${escapeHtml(
          result.narration ||
            item
              ? `今天就吃${result.suggestion}吧，热乎的刚好。`
              : `今天试试${dish.name}吧。${dish.description}`,
        )}
      </blockquote>
      <p class="evidence-title">为什么是它</p>
      <ol class="evidence-list">
        ${result.rationale.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}
      </ol>
      <div class="verdict-actions">
        <button class="accept-button" id="accept-button">就这份！</button>
        <button class="rejudge-button" id="rejudge-button">换一个嘛</button>
      </div>
      <div id="reason-panel"></div>
      <div id="rating-panel"></div>
    </article>
  `;

  $("#accept-button").addEventListener("click", acceptDecision);
  $("#rejudge-button").addEventListener("click", () => {
    const panel = $("#reason-panel");
    panel.innerHTML = `
      <div class="reason-panel">
        <span>哪里不合口味？</span>
        ${reasonButtons
          .map(
            ([value, label]) =>
              `<button class="reason-button" data-reason="${value}">${label}</button>`,
          )
          .join("")}
      </div>
    `;
    panel.querySelectorAll("[data-reason]").forEach((button) => {
      button.addEventListener("click", () => rejudge(button.dataset.reason));
    });
  });
}

function reasonLabel(reason) {
  return {
    expensive: "太贵",
    wait: "不想排队",
    tired: "吃腻了",
    taste: "口味不合适",
  }[reason] || reason;
}

async function acceptDecision() {
  if (!state.currentDecision?.dish) return;
  try {
    const data = await api("/api/accept", {
      method: "POST",
      body: JSON.stringify({
        dishId: state.currentDecision.dish.id,
        sessionId: state.currentDecision.sessionId || state.sessionId,
        userId: state.userId,
        request: state.currentRequest,
        mealPeriod: state.currentMealPeriod,
      }),
    });
    renderState(data.state);
    $("#accept-button").disabled = true;
    $("#accept-button").textContent = "已经记下，开饭吧";
    const rating = $("#rating-panel");
    if (rating) {
      rating.innerHTML = `
        <div class="reason-panel">
          <span>吃完怎么样？</span>
          <button class="reason-button" data-rating="liked">好吃</button>
          <button class="reason-button" data-rating="average">一般</button>
          <button class="reason-button" data-rating="never_again">下次不</button>
        </div>
      `;
      rating.querySelectorAll("[data-rating]").forEach((button) => {
        button.addEventListener("click", () => submitRating(button.dataset.rating));
      });
    }
    showToast("已记入最近饮食。下次我会记得这一顿。");
  } catch (error) {
    showToast(error.message);
  }
}

async function submitRating(rating) {
  if (!state.currentDecision?.dish) return;
  try {
    await api("/api/rating", {
      method: "POST",
      body: JSON.stringify({
        userId: state.userId,
        sessionId: state.currentDecision.sessionId || state.sessionId,
        dishId: state.currentDecision.dish.id,
        rating,
        request: state.currentRequest,
        mealPeriod: state.currentMealPeriod,
      }),
    });
    $("#rating-panel").innerHTML = '<p class="field-help">评价已记录。</p>';
  } catch (error) {
    showToast(error.message);
  }
}

async function rejudge(reason) {
  if (!state.currentDecision?.dish) return;
  setDecideLoading(true);
  try {
    const result = await api("/api/rejudge", {
      method: "POST",
      body: JSON.stringify({
        request: state.currentRequest,
        mealPeriod: state.currentMealPeriod,
        userId: state.userId,
        sessionId: state.currentDecision.sessionId || state.sessionId,
        dish: state.currentDecision.dish,
        reason,
        useLlm: false,
      }),
    });
    state.currentDecision = result;
    renderDecision(result);
    await loadState();
    resultArea.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    showToast(error.message);
  } finally {
    setDecideLoading(false);
  }
}

async function submitClarificationOption(option) {
  if (!option) return;
  try {
    const payload = {
      userId: state.userId,
      sessionId: state.sessionId,
      request: option.type ? "按刚才追问的选项来" : option.label,
    };
    if (option.id === "use-profile-defaults") {
      payload.answer = "use-profile-defaults";
    } else if (option.type) {
      payload.answer = option;
    }
    const result = await api("/api/decide", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (result.sessionId) {
      state.sessionId = result.sessionId;
      localStorage.setItem("fandian.sessionId", state.sessionId);
    }
    state.currentDecision = result;
    renderDecision(result);
    await loadState();
  } catch (error) {
    showToast(error.message);
  }
}

async function applyRelaxation(option) {
  if (!option) return;
  try {
    const result = await api("/api/decide", {
      method: "POST",
      body: JSON.stringify({
        userId: state.userId,
        sessionId: state.sessionId,
        request: "按放宽选项继续",
        relaxation: option,
        useLlm: false,
      }),
    });
    state.currentDecision = result;
    renderDecision(result);
    await loadState();
  } catch (error) {
    showToast(error.message);
  }
}

async function saveProfile(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const data = await api("/api/profile", {
      method: "POST",
      body: JSON.stringify({
        userId: state.userId,
        avoidIngredients: String(form.get("avoidIngredients") || "")
          .split(/[，,、\s]+/)
          .filter(Boolean),
        spicyLimit: Number(form.get("spicyLimit")),
      }),
    });
    renderState(data.state);
    showToast("记忆已更新。硬忌口会直接参与下一轮过滤。");
  } catch (error) {
    showToast(error.message);
  }
}

async function addDish(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const data = await api("/api/dishes", {
      method: "POST",
      body: JSON.stringify({
        ...Object.fromEntries(form.entries()),
        userId: state.userId,
      }),
    });
    renderState(data.state);
    event.currentTarget.reset();
    showToast(`已将“${displayDishName(data.dish)}”录入本地菜单。`);
  } catch (error) {
    showToast(error.message);
  }
}

async function loadDemoMemory() {
  try {
    const data = await api("/api/demo-memory", {
      method: "POST",
      body: JSON.stringify({ userId: state.userId }),
    });
    renderState(data.state);
    showToast(
      data.added
        ? "演示记忆已载入；这些记录在最近列表中会明确标注。"
        : "演示记忆已经载入过了。",
    );
  } catch (error) {
    showToast(error.message);
  }
}

async function spinTea() {
  const button = $("#tea-button");
  const wheel = $("#tea-wheel");
  const teaCup = $(".tea-cup");
  const nameDisplay = $("#tea-rolling-name");
  const brands = state.teaBrands || [];
  if (!brands.length) {
    showToast("品牌库里还没有可用的奶茶品牌。");
    return;
  }

  button.disabled = true;
  button.textContent = "杯子转动中…";
  wheel.classList.add("spinning");
  teaCup?.classList.add("spinning");
  let cursor = 0;
  const rolling = setInterval(() => {
    const brand = brands[cursor % brands.length];
    nameDisplay.textContent = brand.name;
    cursor += 1;
  }, 70);

  try {
    const startedAt = Date.now();
    const result = await api("/api/tea/decide", {
      method: "POST",
      body: JSON.stringify({ userId: state.userId }),
    });
    const remaining = Math.max(0, 1150 - (Date.now() - startedAt));
    await new Promise((resolve) => setTimeout(resolve, remaining));
    clearInterval(rolling);
    wheel.classList.remove("spinning");
    teaCup?.classList.remove("spinning");
    state.teaChoice = result.brand;
    nameDisplay.textContent = result.brand.name;
    const box = $("#tea-result");
    box.hidden = false;
    box.innerHTML = `
      <p class="kicker">今天喝这家</p>
      <span class="tea-result-brand">品牌已选</span>
      <strong>${escapeHtml(result.brand.name)}</strong>
      <p>${escapeHtml(result.reminder)}</p>
      <button class="secondary-button" id="tea-accept">就喝这家</button>
    `;
    $("#tea-accept").addEventListener("click", acceptTeaChoice);
  } catch (error) {
    clearInterval(rolling);
    wheel.classList.remove("spinning");
    teaCup?.classList.remove("spinning");
    showToast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "再转一下";
  }
}

async function acceptTeaChoice() {
  if (!state.teaChoice) return;
  try {
    const data = await api("/api/tea/accept", {
      method: "POST",
      body: JSON.stringify({
        brandId: state.teaChoice.id,
        userId: state.userId,
      }),
    });
    renderState(data.state);
    $("#tea-accept").disabled = true;
    $("#tea-accept").textContent = "已记录";
    showToast(`记下了，本周第 ${data.weekCount} 次加餐。`);
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelectorAll("[data-prompt]").forEach((chip) => {
  chip.addEventListener("click", () => {
    $("#request-input").value = chip.dataset.prompt || "";
    $("#request-input").focus();
  });
});

document.querySelectorAll(".filter-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const group = chip.dataset.filterGroup;
    document
      .querySelectorAll(`[data-filter-group="${group}"]`)
      .forEach((item) => item.classList.remove("active"));
    chip.classList.add("active");
    state.filters[group] = chip.dataset.filterValue || "";
  });
});

$("#decide-button").addEventListener("click", decide);
$("#request-input").addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    decide();
  }
});
$("#memory-form").addEventListener("submit", saveProfile);
$("#dish-form").addEventListener("submit", addDish);
$("#demo-memory-button").addEventListener("click", loadDemoMemory);
$("#tea-button").addEventListener("click", spinTea);

loadState();
