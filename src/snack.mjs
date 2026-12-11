import { addTeaEvent, getTeaBrands, listTeaEvents } from "./db.mjs";

function weekStart() {
  const date = new Date();
  const day = date.getDay() || 7;
  date.setDate(date.getDate() - day + 1);
  date.setHours(0, 0, 0, 0);
  return date;
}

function hash(text) {
  let value = 0;
  for (const char of text) {
    value = (value * 31 + char.charCodeAt(0)) | 0;
  }
  return Math.abs(value);
}

export function teaWeekCount(db, userId = "demo") {
  const start = weekStart().toISOString();
  return listTeaEvents(db, 500, userId).filter(
    (event) => event.createdAt >= start,
  ).length;
}

export function chooseTea(db, { userId = "demo" } = {}) {
  const brands = getTeaBrands(db);
  if (!brands.length) {
    throw new Error("品牌库里还没有可用的奶茶品牌");
  }
  const seed = `${new Date().toISOString().slice(0, 10)}-${Date.now()}-${brands.length}`;
  const brand = brands[hash(seed) % brands.length];
  const count = teaWeekCount(db, userId);
  return {
    brand,
    weekCount: count,
    reminder:
      count >= 3
        ? `本周已经记录 ${count} 次奶茶品牌选择。这里只统计记录次数，不代表实际摄入。`
        : "这里只记录你选择奶茶品牌的次数，不估算具体糖量或实际摄入。",
  };
}

export function acceptTea(db, brandId, userId = "demo") {
  addTeaEvent(db, { brandId, userId });
  return teaWeekCount(db, userId);
}
