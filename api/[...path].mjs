import { createDb } from "../src/db.mjs";
import { createRequestHandler } from "../server.mjs";

const accessToken = String(process.env.MOBILE_ACCESS_TOKEN || "").trim();
let handler;

function getHandler() {
  if (accessToken.length < 24) {
    throw new Error("MOBILE_ACCESS_TOKEN is missing or too short");
  }
  if (!handler) {
    const db = createDb({
      dbPath: process.env.DATABASE_PATH || "/tmp/fandian/app.db",
    });
    handler = createRequestHandler({
      db,
      accessToken,
      mobilePort: Number(process.env.PORT) || 3000,
    });
  }
  return handler;
}

export default async function vercelApi(req, res) {
  return getHandler()(req, res);
}

export const config = {
  maxDuration: 30,
};
