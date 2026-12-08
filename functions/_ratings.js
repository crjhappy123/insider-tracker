// The site owner's own confidence in a stock, 1–5 stars, set from the pages while
// browsing (public/ratings.js) and shown to every visitor beside the ticker.
// One rating per symbol, so it shows wherever the stock appears.
// Writes need no password: the owner chose that (2026-12-05). The star editor only
// appears in owner mode (#owner), so visitors see the ratings read-only.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { parseSymbol } from "./_chart.js";

export const RATINGS_PATH = "/api/ratings";

// Same table as schema.sql. Writes create it, so the feature works before the next
// workflow run applies the schema.
const CREATE =
  "CREATE TABLE IF NOT EXISTS owner_ratings (symbol TEXT PRIMARY KEY, " +
  "stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), updated_at TEXT NOT NULL)";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

// {symbol: {stars, updated_at}} for every rated stock; {} before the first rating.
export async function loadRatings(db) {
  try {
    const { results } = await db.prepare("SELECT symbol, stars, updated_at FROM owner_ratings").all();
    const out = {};
    for (const r of results || []) out[r.symbol] = { stars: r.stars, updated_at: r.updated_at };
    return out;
  } catch {
    return {}; // table not created yet
  }
}

// POST {symbol, stars} sets a rating; stars null clears it.
export async function handleWrite(request, env, now = new Date()) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "请求格式不对" }, 400);
  }
  const sym = parseSymbol(body && body.symbol);
  if (!sym) return json({ error: "代码须为美股代码或 6 位 A股代码" }, 400);
  const stars = body.stars == null ? null : Number(body.stars);
  if (stars !== null && !(Number.isInteger(stars) && stars >= 1 && stars <= 5)) {
    return json({ error: "星级须为 1–5，或 null 表示清除" }, 400);
  }

  const db = env.DB;
  await db.prepare(CREATE).run();
  const updated = now.toISOString().slice(0, 10);
  if (stars === null) {
    await db.prepare("DELETE FROM owner_ratings WHERE symbol = ?").bind(sym.symbol).run();
  } else {
    await db
      .prepare(
        "INSERT INTO owner_ratings (symbol, stars, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(symbol) DO UPDATE SET stars = excluded.stars, updated_at = excluded.updated_at"
      )
      .bind(sym.symbol, stars, updated)
      .run();
  }
  return json({ ok: true, symbol: sym.symbol, stars, updated_at: stars === null ? null : updated });
}
