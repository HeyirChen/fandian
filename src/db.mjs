import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const defaultSeedPath = resolve(moduleDir, "../data/seed_dishes.json");
const defaultTeaSeedPath = resolve(moduleDir, "../data/seed_tea_brands.json");
const defaultCategorySeedPath = resolve(
  moduleDir,
  "../data/seed_food_categories.json",
);
const defaultMealSeedPath = resolve(moduleDir, "../data/seed_meal_catalog.json");

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function serializeList(value) {
  return JSON.stringify(
    [...new Set((value || []).map((item) => String(item).trim()).filter(Boolean))],
  );
}

function nullableNumber(value) {
  if (value == null || value === "") {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

function dbRowToDish(row) {
  return {
    id: row.id,
    brand: row.brand || "",
    canteen: row.canteen || "",
    window: row.window_name || "",
    location: row.location || "",
    categoryId: row.category_id || "",
    ownerUserId: row.owner_user_id || "global",
    name: row.name,
    category: row.category,
    price: Number(row.price),
    waitMinutes: Number(row.wait_minutes),
    spicyLevel: Number(row.spicy_level),
    mealPeriods: parseJson(row.meal_periods, []),
    ingredients: parseJson(row.ingredients, []),
    tags: parseJson(row.tags, []),
    description: row.description,
    caloriesEstimate:
      row.calories_estimate == null ? null : Number(row.calories_estimate),
    sugarEstimate:
      row.sugar_estimate == null ? null : Number(row.sugar_estimate),
    source: row.source,
    available: Boolean(row.available),
  };
}

export function createDb({
  dbPath = ":memory:",
  seedPath = defaultSeedPath,
  teaSeedPath = defaultTeaSeedPath,
  categorySeedPath = defaultCategorySeedPath,
  mealSeedPath = defaultMealSeedPath,
} = {}) {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      brand TEXT NOT NULL DEFAULT '',
      canteen TEXT NOT NULL DEFAULT '',
      window_name TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL DEFAULT '',
      owner_user_id TEXT NOT NULL DEFAULT 'global',
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price REAL NOT NULL,
      wait_minutes INTEGER NOT NULL,
      spicy_level INTEGER NOT NULL,
      meal_periods TEXT NOT NULL,
      ingredients TEXT NOT NULL,
      tags TEXT NOT NULL,
      description TEXT NOT NULL,
      calories_estimate REAL,
      sugar_estimate REAL,
      source TEXT NOT NULL,
      available INTEGER NOT NULL DEFAULT 1,
      UNIQUE (brand, name)
    );

    CREATE TABLE IF NOT EXISTS profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      avoid_ingredients TEXT NOT NULL,
      spicy_limit INTEGER NOT NULL,
      default_budget REAL NOT NULL,
      default_max_wait INTEGER NOT NULL,
      preferences TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'demo',
      dish_id TEXT NOT NULL REFERENCES dishes(id),
      event_type TEXT NOT NULL,
      reason TEXT,
      request_text TEXT,
      meal_period TEXT,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tea_brands (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      display_order INTEGER NOT NULL,
      available INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS food_categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      aliases TEXT NOT NULL,
      traits TEXT NOT NULL,
      examples TEXT NOT NULL,
      cost_level INTEGER NOT NULL,
      commonness INTEGER NOT NULL,
      meal_periods TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS meal_catalog (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      cuisines TEXT NOT NULL,
      forms TEXT NOT NULL,
      traits TEXT NOT NULL,
      ingredients TEXT NOT NULL,
      serving_modes TEXT NOT NULL,
      meal_periods TEXT NOT NULL,
      time_level TEXT NOT NULL,
      cost_level INTEGER NOT NULL,
      commonness INTEGER NOT NULL,
      mode TEXT NOT NULL,
      source TEXT NOT NULL,
      license TEXT NOT NULL,
      available INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS tea_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'demo',
      brand_id TEXT NOT NULL REFERENCES tea_brands(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_profiles (
      user_id TEXT PRIMARY KEY,
      avoid_ingredients TEXT NOT NULL DEFAULT '[]',
      spicy_limit INTEGER NOT NULL DEFAULT 2,
      default_budget REAL NOT NULL DEFAULT 20,
      default_max_wait INTEGER NOT NULL DEFAULT 15,
      preferences TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS decision_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL DEFAULT 'demo',
      session_id TEXT,
      dish_id TEXT,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'demo',
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  ensureDishColumns(db);
  ensureProfileColumns(db);
  ensureUserColumns(db);
  migrateDishUniqueness(db);
  syncFoodCategories(db, categorySeedPath);
  syncMealCatalog(db, mealSeedPath);
  syncSeedDishes(db, seedPath);
  syncTeaBrands(db, teaSeedPath);
  hideLegacyDrinkItems(db);
  ensureDefaultProfile(db);
  ensureUserProfile(db, "demo");
  return db;
}

function ensureDishColumns(db) {
  const columns = db.prepare("PRAGMA table_info(dishes)").all();
  if (!columns.some((column) => column.name === "brand")) {
    db.exec("ALTER TABLE dishes ADD COLUMN brand TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === "canteen")) {
    db.exec("ALTER TABLE dishes ADD COLUMN canteen TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === "window_name")) {
    db.exec("ALTER TABLE dishes ADD COLUMN window_name TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === "location")) {
    db.exec("ALTER TABLE dishes ADD COLUMN location TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === "category_id")) {
    db.exec("ALTER TABLE dishes ADD COLUMN category_id TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === "owner_user_id")) {
    db.exec("ALTER TABLE dishes ADD COLUMN owner_user_id TEXT NOT NULL DEFAULT 'global'");
  }
}

function ensureProfileColumns(db) {
  const columns = db.prepare("PRAGMA table_info(profile)").all();
  if (!columns.some((column) => column.name === "preferences")) {
    db.exec("ALTER TABLE profile ADD COLUMN preferences TEXT NOT NULL DEFAULT '{}'");
  }
}

function ensureUserColumns(db) {
  for (const [table, column] of [
    ["events", "user_id"],
    ["tea_events", "user_id"],
    ["sessions", "user_id"],
  ]) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((item) => item.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT NOT NULL DEFAULT 'demo'`);
    }
  }
}

function ensureUserProfile(db, userId) {
  db.prepare(`
    INSERT OR IGNORE INTO user_profiles (
      user_id, avoid_ingredients, spicy_limit, default_budget,
      default_max_wait, preferences, updated_at
    ) VALUES (?, '[]', 2, 20, 15, '{}', ?)
  `).run(userId, new Date().toISOString());
}

function migrateDishUniqueness(db) {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = ? AND name = ?")
    .get("table", "dishes");
  if (
    !table?.sql ||
    (!/name\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(table.sql) &&
      !/calories_estimate\s+(?:INTEGER|REAL)\s+NOT\s+NULL/i.test(table.sql))
  ) {
    return;
  }

  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(`
      CREATE TABLE dishes_new (
        id TEXT PRIMARY KEY,
        brand TEXT NOT NULL DEFAULT '',
        canteen TEXT NOT NULL DEFAULT '',
        window_name TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        category_id TEXT NOT NULL DEFAULT '',
        owner_user_id TEXT NOT NULL DEFAULT 'global',
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        price REAL NOT NULL,
        wait_minutes INTEGER NOT NULL,
        spicy_level INTEGER NOT NULL,
        meal_periods TEXT NOT NULL,
        ingredients TEXT NOT NULL,
        tags TEXT NOT NULL,
        description TEXT NOT NULL,
        calories_estimate REAL,
        sugar_estimate REAL,
        source TEXT NOT NULL,
        available INTEGER NOT NULL DEFAULT 1,
        UNIQUE (brand, name)
      );

      INSERT INTO dishes_new (
        id, brand, canteen, window_name, location, category_id,
        owner_user_id, name, category,
        price, wait_minutes, spicy_level,
        meal_periods, ingredients, tags, description,
        calories_estimate, sugar_estimate, source, available
      )
      SELECT
        id, brand, canteen, window_name, location, category_id,
        owner_user_id, name, category,
        price, wait_minutes, spicy_level,
        meal_periods, ingredients, tags, description,
        calories_estimate, sugar_estimate, source, available
      FROM dishes;

      DROP TABLE dishes;
      ALTER TABLE dishes_new RENAME TO dishes;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
export function syncSeedDishes(db, seedPath = defaultSeedPath) {
  if (!existsSync(seedPath)) {
    throw new Error(`找不到种子菜单：${seedPath}`);
  }

  const dishes = JSON.parse(readFileSync(seedPath, "utf8"));
  const upsert = db.prepare(`
    INSERT INTO dishes (
      id, brand, canteen, window_name, location, category_id,
      owner_user_id, name, category,
      price, wait_minutes, spicy_level,
      meal_periods, ingredients, tags, description,
      calories_estimate, sugar_estimate, source, available
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      brand = excluded.brand,
      canteen = excluded.canteen,
      window_name = excluded.window_name,
      location = excluded.location,
      category_id = excluded.category_id,
      owner_user_id = excluded.owner_user_id,
      name = excluded.name,
      category = excluded.category,
      price = excluded.price,
      wait_minutes = excluded.wait_minutes,
      spicy_level = excluded.spicy_level,
      meal_periods = excluded.meal_periods,
      ingredients = excluded.ingredients,
      tags = excluded.tags,
      description = excluded.description,
      calories_estimate = excluded.calories_estimate,
      sugar_estimate = excluded.sugar_estimate,
      source = excluded.source,
      available = excluded.available
  `);

  db.exec("BEGIN");
  try {
    for (const dish of dishes) {
      validateDish(dish);
      upsert.run(
        dish.id,
        dish.brand || "",
        dish.canteen || "",
        dish.window || "",
        dish.location || "",
        inferCategoryId(dish),
        dish.ownerUserId || "global",
        dish.name,
        dish.category,
        dish.price,
        dish.waitMinutes,
        dish.spicyLevel,
        JSON.stringify(dish.mealPeriods),
        JSON.stringify(dish.ingredients),
        JSON.stringify(dish.tags),
        dish.description,
        dish.caloriesEstimate ?? null,
        dish.sugarEstimate ?? null,
        dish.source,
        dish.available === false ? 0 : 1,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function syncTeaBrands(db, seedPath = defaultTeaSeedPath) {
  if (!existsSync(seedPath)) {
    throw new Error(`找不到奶茶品牌种子：${seedPath}`);
  }
  const brands = JSON.parse(readFileSync(seedPath, "utf8"));
  const upsert = db.prepare(`
    INSERT INTO tea_brands (id, name, display_order, available, source)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      display_order = excluded.display_order,
      available = excluded.available,
      source = excluded.source
  `);
  db.exec("BEGIN");
  try {
    for (const brand of brands) {
      if (!brand.id || !brand.name || !brand.source) {
        throw new Error("奶茶品牌记录缺少 id、name 或 source");
      }
      upsert.run(
        String(brand.id),
        String(brand.name),
        Number(brand.displayOrder) || 0,
        brand.available === false ? 0 : 1,
        String(brand.source),
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function syncFoodCategories(db, seedPath = defaultCategorySeedPath) {
  if (!existsSync(seedPath)) {
    throw new Error(`找不到食物品类种子：${seedPath}`);
  }
  const categories = JSON.parse(readFileSync(seedPath, "utf8"));
  const upsert = db.prepare(`
    INSERT INTO food_categories (
      id, name, aliases, traits, examples, cost_level,
      commonness, meal_periods, description
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      aliases = excluded.aliases,
      traits = excluded.traits,
      examples = excluded.examples,
      cost_level = excluded.cost_level,
      commonness = excluded.commonness,
      meal_periods = excluded.meal_periods,
      description = excluded.description
  `);
  db.exec("BEGIN");
  try {
    for (const category of categories) {
      upsert.run(
        category.id,
        category.name,
        JSON.stringify(category.aliases),
        JSON.stringify(category.traits),
        JSON.stringify(category.examples),
        Number(category.costLevel),
        Number(category.commonness),
        JSON.stringify(category.mealPeriods),
        category.description,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getFoodCategories(db) {
  return db
    .prepare("SELECT * FROM food_categories ORDER BY commonness DESC, name")
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      aliases: parseJson(row.aliases, []),
      traits: parseJson(row.traits, []),
      examples: parseJson(row.examples, []),
      costLevel: Number(row.cost_level),
      commonness: Number(row.commonness),
      mealPeriods: parseJson(row.meal_periods, []),
      description: row.description,
    }));
}

export function getMealCatalog(db, { includeUnavailable = false } = {}) {
  const where = includeUnavailable ? "" : "WHERE available = 1";
  return db
    .prepare(`SELECT * FROM meal_catalog ${where} ORDER BY commonness DESC, name`)
    .all()
    .map((row) => ({
      id: row.id,
      dishId: `meal-${row.id}`,
      kind: row.kind,
      name: row.name,
      cuisines: parseJson(row.cuisines, []),
      forms: parseJson(row.forms, []),
      traits: parseJson(row.traits, []),
      ingredients: parseJson(row.ingredients, []),
      servingModes: parseJson(row.serving_modes, []),
      mealPeriods: parseJson(row.meal_periods, []),
      timeLevel: row.time_level,
      costLevel: Number(row.cost_level),
      commonness: Number(row.commonness),
      mode: row.mode,
      source: row.source,
      license: row.license,
      available: Boolean(row.available),
    }));
}

function legacyCategoryForMeal(item) {
  if (item.forms.some((form) => /米饭/.test(form))) return "rice";
  if (item.forms.some((form) => /面|粉/.test(form))) return "noodle";
  if (item.forms.some((form) => /轻食|蔬菜/.test(form))) return "light";
  return "snack";
}

function catalogCategoryIdForMeal(item) {
  if (item.forms.some((form) => /面|粉/.test(form))) return "soup-noodle";
  if (item.forms.some((form) => /米饭/.test(form))) return "rice-meal";
  if (item.forms.some((form) => /轻食/.test(form))) return "light-meal";
  if (item.forms.some((form) => /锅物/.test(form))) return "hot-pot";
  if (item.forms.some((form) => /烤类/.test(form))) return "bbq";
  if (item.forms.some((form) => /饺子/.test(form))) return "dumplings";
  if (item.forms.some((form) => /汤/.test(form))) return "porridge";
  return "snacks";
}

export function syncMealCatalog(db, seedPath = defaultMealSeedPath) {
  if (!existsSync(seedPath)) {
    throw new Error(`找不到通用餐食目录：${seedPath}`);
  }
  const items = JSON.parse(readFileSync(seedPath, "utf8"));
  const upsertItem = db.prepare(`
    INSERT INTO meal_catalog (
      id, kind, name, cuisines, forms, traits, ingredients,
      serving_modes, meal_periods, time_level, cost_level,
      commonness, mode, source, license, available
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      name = excluded.name,
      cuisines = excluded.cuisines,
      forms = excluded.forms,
      traits = excluded.traits,
      ingredients = excluded.ingredients,
      serving_modes = excluded.serving_modes,
      meal_periods = excluded.meal_periods,
      time_level = excluded.time_level,
      cost_level = excluded.cost_level,
      commonness = excluded.commonness,
      mode = excluded.mode,
      source = excluded.source,
      license = excluded.license,
      available = excluded.available
  `);
  const upsertDish = db.prepare(`
    INSERT INTO dishes (
      id, brand, canteen, window_name, location, category_id,
      owner_user_id, name, category, price, wait_minutes, spicy_level,
      meal_periods, ingredients, tags, description, calories_estimate,
      sugar_estimate, source, available
    ) VALUES (?, ?, '', '', '', ?, 'catalog', ?, ?, 0, 0, 0, ?, ?, ?, ?, NULL, NULL, '通用餐食目录', 0)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      category = excluded.category,
      category_id = excluded.category_id,
      meal_periods = excluded.meal_periods,
      ingredients = excluded.ingredients,
      tags = excluded.tags,
      description = excluded.description
  `);
  db.exec("BEGIN");
  try {
    for (const item of items) {
      upsertItem.run(
        item.id,
        item.kind,
        item.name,
        JSON.stringify(item.cuisines || []),
        JSON.stringify(item.forms || []),
        JSON.stringify(item.traits || []),
        JSON.stringify(item.ingredients || []),
        JSON.stringify(item.servingModes || ["一个人"]),
        JSON.stringify(item.mealPeriods || ["lunch", "dinner"]),
        item.timeLevel || "medium",
        Number(item.costLevel) || 2,
        Number(item.commonness) || 3,
        item.mode || "order",
        item.source || "项目人工整理",
        item.license || "项目原创",
        item.available === false ? 0 : 1,
      );
      const legacyCategory = legacyCategoryForMeal(item);
      upsertDish.run(
        `meal-${item.id}`,
        `通用目录-${item.id}`,
        catalogCategoryIdForMeal(item),
        item.name,
        legacyCategory,
        JSON.stringify(item.mealPeriods || ["lunch", "dinner"]),
        JSON.stringify(item.ingredients || []),
        JSON.stringify([...(item.traits || []), ...(item.forms || [])]),
        `${item.name}：通用餐食目录中的具体选择。`,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function inferCategoryId(dish) {
  if (dish.categoryId) return dish.categoryId;
  const text = [dish.name, ...(dish.tags || []), ...(dish.ingredients || [])].join(" ");
  if (/火锅|麻辣烫|砂锅|涮锅|麻辣香锅|麻辣拌/.test(text)) return "hot-pot";
  if (/烧烤|烤串|烤肉/.test(text)) return "bbq";
  if (/粥|稀饭/.test(text)) return "porridge";
  if (/饺子|馄饨|锅贴/.test(text)) return "dumplings";
  if (/沙拉|轻食/.test(text)) return "light-meal";
  if (/汉堡|炸鸡|薯条|鸡腿堡|牛肉堡/.test(text)) return "burgers-fast-food";
  if (/小吃|煎饼|灌饼|包子|肉夹馍/.test(text)) return "snacks";
  if (/凉面|凉皮|冷面/.test(text)) return "cold-noodle";
  if (/面食|面|粉|米线/.test(text)) return "soup-noodle";
  if (/米饭|盖饭|炒饭/.test(text)) return "rice-meal";
  if (dish.category === "light") return "light-meal";
  if (dish.category === "noodle") return "soup-noodle";
  if (dish.category === "snack") return "snacks";
  return "rice-meal";
}

function hideLegacyDrinkItems(db) {
  db.prepare(`
    UPDATE dishes
    SET available = 0
    WHERE category = 'drink'
      AND source LIKE '演示饮品记录%'
  `).run();
}

function ensureDefaultProfile(db) {
  db.prepare(`
    INSERT OR IGNORE INTO profile (
      id, avoid_ingredients, spicy_limit, default_budget, default_max_wait, updated_at
    ) VALUES (1, '[]', 2, 20, 15, ?)
  `).run(new Date().toISOString());
}

export function validateDish(dish) {
  const requiredStrings = ["id", "name", "category", "description", "source"];
  for (const key of requiredStrings) {
    if (typeof dish[key] !== "string" || !dish[key].trim()) {
      throw new Error(`菜品字段 ${key} 缺失或无效`);
    }
  }
  if (!Number.isFinite(Number(dish.price)) || Number(dish.price) < 0) {
    throw new Error(`菜品 ${dish.name} 的价格无效`);
  }
  if (!Number.isInteger(Number(dish.waitMinutes)) || Number(dish.waitMinutes) < 0) {
    throw new Error(`菜品 ${dish.name} 的等待时间无效`);
  }
  if (![0, 1, 2].includes(Number(dish.spicyLevel))) {
    throw new Error(`菜品 ${dish.name} 的辣度无效`);
  }
  for (const key of ["mealPeriods", "ingredients", "tags"]) {
    if (!Array.isArray(dish[key]) || dish[key].length === 0) {
      throw new Error(`菜品 ${dish.name} 的 ${key} 必须是非空数组`);
    }
  }
  if (dish.brand != null && typeof dish.brand !== "string") {
    throw new Error(`菜品 ${dish.name} 的品牌字段无效`);
  }
  for (const key of ["caloriesEstimate", "sugarEstimate"]) {
    if (
      dish[key] != null &&
      (!Number.isFinite(Number(dish[key])) || Number(dish[key]) < 0)
    ) {
      throw new Error(`菜品 ${dish.name} 的 ${key} 无效`);
    }
  }
  return true;
}

export function getAllDishes(db, { includeUnavailable = false } = {}) {
  const where = includeUnavailable ? "" : "WHERE available = 1";
  return db
    .prepare(`SELECT * FROM dishes ${where} ORDER BY category, name`)
    .all()
    .map(dbRowToDish);
}

export function getUserDishes(db, userId, { includeUnavailable = false } = {}) {
  const where = includeUnavailable ? "" : "AND available = 1";
  return db
    .prepare(`
      SELECT * FROM dishes
      WHERE owner_user_id = ? ${where}
      ORDER BY category, name
    `)
    .all(userId)
    .map(dbRowToDish);
}

export function getDishById(db, id) {
  const row = db.prepare("SELECT * FROM dishes WHERE id = ?").get(id);
  return row ? dbRowToDish(row) : null;
}

export function getTeaBrands(db, { includeUnavailable = false } = {}) {
  const where = includeUnavailable ? "" : "WHERE available = 1";
  return db
    .prepare(`SELECT * FROM tea_brands ${where} ORDER BY display_order, name`)
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name,
      displayOrder: Number(row.display_order),
      available: Boolean(row.available),
      source: row.source,
    }));
}

export function getTeaBrandById(db, id) {
  const row = db.prepare("SELECT * FROM tea_brands WHERE id = ?").get(id);
  return row
    ? {
        id: row.id,
        name: row.name,
        displayOrder: Number(row.display_order),
        available: Boolean(row.available),
        source: row.source,
      }
    : null;
}

export function getProfile(db, userId = "demo") {
  ensureUserProfile(db, userId);
  const row = db.prepare("SELECT * FROM user_profiles WHERE user_id = ?").get(userId);
  return {
    avoidIngredients: parseJson(row.avoid_ingredients, []),
    spicyLimit: Number(row.spicy_limit),
    defaultBudget: Number(row.default_budget),
    defaultMaxWait: Number(row.default_max_wait),
    preferences: parseJson(row.preferences, {}),
  };
}

export function saveProfile(db, profile, userId = "demo") {
  const current = getProfile(db, userId);
  const next = {
    avoidIngredients: Array.isArray(profile.avoidIngredients)
      ? profile.avoidIngredients
      : current.avoidIngredients,
    spicyLimit: [0, 1, 2].includes(Number(profile.spicyLimit))
      ? Number(profile.spicyLimit)
      : current.spicyLimit,
    defaultBudget: Math.max(1, Number(profile.defaultBudget) || current.defaultBudget),
    defaultMaxWait: Math.max(1, Number(profile.defaultMaxWait) || current.defaultMaxWait),
    preferences:
      profile.preferences && typeof profile.preferences === "object"
        ? { ...current.preferences, ...profile.preferences }
        : current.preferences,
  };

  db.prepare(`
    UPDATE user_profiles
    SET avoid_ingredients = ?, spicy_limit = ?, default_budget = ?,
        default_max_wait = ?, preferences = ?, updated_at = ?
    WHERE user_id = ?
  `).run(
    serializeList(next.avoidIngredients),
    next.spicyLimit,
    next.defaultBudget,
    next.defaultMaxWait,
    JSON.stringify(next.preferences),
    new Date().toISOString(),
    userId,
  );
  return next;
}

export function getSession(db, sessionId, userId = "demo") {
  if (!sessionId) {
    return null;
  }
  const row = db
    .prepare("SELECT * FROM sessions WHERE id = ? AND user_id = ?")
    .get(String(sessionId), userId);
  return row
    ? {
        id: row.id,
        state: parseJson(row.state_json, {}),
        updatedAt: row.updated_at,
      }
    : null;
}

export function saveSession(db, sessionId, state, userId = "demo") {
  const id = String(sessionId || crypto.randomUUID());
  db.prepare(`
    INSERT INTO sessions (id, user_id, state_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      user_id = excluded.user_id,
      state_json = excluded.state_json,
      updated_at = excluded.updated_at
  `).run(id, userId, JSON.stringify(state || {}), new Date().toISOString());
  return id;
}

export function addEvent(db, event) {
  const dish = getDishById(db, event.dishId);
  if (!dish) {
    throw new Error("不能记录数据库里不存在的菜品");
  }
  db.prepare(`
    INSERT INTO events (
      user_id, dish_id, event_type, reason, request_text,
      meal_period, is_demo, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.userId || "demo",
    event.dishId,
    event.eventType,
    event.reason || null,
    event.requestText || null,
    event.mealPeriod || null,
    event.isDemo ? 1 : 0,
    event.createdAt || new Date().toISOString(),
  );
}

export function listEvents(db, limit = 30, userId = "demo") {
  return db.prepare(`
    SELECT events.*, dishes.name, dishes.brand, dishes.category
    FROM events
    JOIN dishes ON dishes.id = events.dish_id
    WHERE events.user_id = ?
    ORDER BY events.created_at DESC
    LIMIT ?
  `).all(userId, limit).map((row) => ({
    id: row.id,
    userId: row.user_id,
    dishId: row.dish_id,
    dishName: row.name,
    brand: row.brand || "",
    category: row.category,
    eventType: row.event_type,
    reason: row.reason,
    requestText: row.request_text,
    mealPeriod: row.meal_period,
    isDemo: Boolean(row.is_demo),
    createdAt: row.created_at,
  }));
}

export function addTeaEvent(db, { brandId, userId = "demo", createdAt } = {}) {
  const brand = getTeaBrandById(db, brandId);
  if (!brand || !brand.available) {
    throw new Error("不能记录数据库里不存在的奶茶品牌");
  }
  db.prepare(`
    INSERT INTO tea_events (user_id, brand_id, created_at)
    VALUES (?, ?, ?)
  `).run(userId, brandId, createdAt || new Date().toISOString());
}

export function listTeaEvents(db, limit = 100, userId = "demo") {
  return db.prepare(`
    SELECT tea_events.id, tea_events.user_id, tea_events.brand_id,
           tea_events.created_at, tea_brands.name
    FROM tea_events
    JOIN tea_brands ON tea_brands.id = tea_events.brand_id
    WHERE tea_events.user_id = ?
    ORDER BY tea_events.created_at DESC
    LIMIT ?
  `).all(userId, limit).map((row) => ({
    id: row.id,
    userId: row.user_id,
    brandId: row.brand_id,
    brand: row.name,
    dishName: "",
    eventType: "tea",
    reason: null,
    createdAt: row.created_at,
  }));
}

export function addDecisionEvent(
  db,
  { userId = "demo", sessionId, dishId, status, durationMs },
) {
  db.prepare(`
    INSERT INTO decision_events (
      user_id, session_id, dish_id, status, duration_ms, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    sessionId || null,
    dishId || null,
    status,
    Math.max(0, Math.round(Number(durationMs) || 0)),
    new Date().toISOString(),
  );
}

export function getMetrics(db, userId = "demo") {
  const decisions = db.prepare(`
    SELECT COUNT(*) AS count,
           COUNT(DISTINCT dish_id) AS uniqueDishes,
           AVG(duration_ms) AS avgDurationMs
    FROM decision_events
    WHERE user_id = ? AND status = 'recommended'
  `).get(userId);
  const accepted = db.prepare(`
    SELECT COUNT(*) AS count FROM events
    WHERE user_id = ? AND event_type = 'accepted'
  `).get(userId).count;
  const rejected = db.prepare(`
    SELECT COUNT(*) AS count FROM events
    WHERE user_id = ? AND event_type = 'rejected'
  `).get(userId).count;
  const rated = db.prepare(`
    SELECT COUNT(*) AS count FROM events
    WHERE user_id = ? AND event_type = 'rated'
  `).get(userId).count;
  return {
    decisions: Number(decisions.count),
    uniqueDishCount: Number(decisions.uniqueDishes),
    diversity: decisions.count
      ? Number((decisions.uniqueDishes / decisions.count).toFixed(3))
      : 0,
    averageDecisionMs: Math.round(Number(decisions.avgDurationMs) || 0),
    accepted,
    rejected,
    rated,
    acceptanceRate: decisions.count
      ? Number((accepted / decisions.count).toFixed(3))
      : 0,
  };
}

export function loadDemoMemory(db, userId = "demo") {
  const marker = db
    .prepare("SELECT value FROM app_meta WHERE key = 'demo_memory_loaded'")
    .get();
  if (marker) {
    return false;
  }

  const now = Date.now();
  const daysAgo = (days) => new Date(now - days * 86400000).toISOString();
  const samples = [
    ["rice-spicy-pot", "rejected", "排队太久", 2],
    ["rice-tomato-egg", "accepted", null, 4],
    ["rice-chicken-leg", "accepted", null, 6],
    ["rice-spicy-pot", "accepted", null, 8],
    ["noodle-beef-lanzhou", "rejected", "不想吃香菜", 11],
  ];

  db.exec("BEGIN");
  try {
    for (const [dishId, eventType, reason, days] of samples) {
      addEvent(db, {
        userId,
        dishId,
        eventType,
        reason,
        requestText: "示例档案",
        mealPeriod: "lunch",
        isDemo: true,
        createdAt: daysAgo(days),
      });
    }
    db.prepare(`
      INSERT INTO app_meta (key, value) VALUES ('demo_memory_loaded', ?)
    `).run(new Date().toISOString());
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

export function addDish(db, input, userId = input.userId || "demo") {
  const dish = {
    id: `custom-${crypto.randomUUID()}`,
    brand: String(input.brand || "").trim(),
    canteen: String(input.canteen || "用户自建").trim(),
    window: String(input.window || "未标注窗口").trim(),
    location: String(input.location || "未标注位置").trim(),
    name: String(input.name || "").trim(),
    category: String(input.category || "rice"),
    price: Number(input.price),
    waitMinutes: Number(input.waitMinutes),
    spicyLevel: Number(input.spicyLevel || 0),
    mealPeriods: input.mealPeriods || ["lunch", "dinner"],
    ingredients: String(input.ingredientsText || "")
      .split(/[，,、\s]+/)
      .filter(Boolean),
    tags: String(input.tagsText || "")
      .split(/[，,、\s]+/)
      .filter(Boolean),
    description: String(input.description || "用户自行添加的菜单记录"),
    caloriesEstimate: nullableNumber(input.caloriesEstimate),
    sugarEstimate: nullableNumber(input.sugarEstimate),
    source: "用户手动添加",
    available: true,
  };
  dish.categoryId = inferCategoryId(dish);
  dish.ownerUserId = String(userId);
  validateDish(dish);
  const duplicate = db.prepare(`
    SELECT id FROM dishes WHERE brand = ? AND name = ?
  `).get(dish.brand, dish.name);
  if (duplicate) {
    throw new Error("同名菜品已存在");
  }

  db.prepare(`
    INSERT INTO dishes (
      id, brand, canteen, window_name, location, category_id,
      owner_user_id, name, category,
      price, wait_minutes, spicy_level,
      meal_periods, ingredients, tags, description,
      calories_estimate, sugar_estimate, source, available
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    dish.id,
    dish.brand,
    dish.canteen,
    dish.window,
    dish.location,
    dish.categoryId,
    dish.ownerUserId,
    dish.name,
    dish.category,
    dish.price,
    dish.waitMinutes,
    dish.spicyLevel,
    JSON.stringify(dish.mealPeriods),
    JSON.stringify(dish.ingredients),
    JSON.stringify(dish.tags),
    dish.description,
    dish.caloriesEstimate,
    dish.sugarEstimate,
    dish.source,
  );
  return dish;
}

export function setDishAvailability(db, id, available) {
  const dish = getDishById(db, id);
  if (!dish) {
    throw new Error("菜品不存在");
  }
  db.prepare("UPDATE dishes SET available = ? WHERE id = ?").run(
    available ? 1 : 0,
    id,
  );
  return getDishById(db, id);
}
