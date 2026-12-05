// The site owner's own confidence in a stock, 1–5 stars, set from the pages while
// browsing (public/ratings.js) and shown to every visitor beside the ticker.
// Anyone can read; writing needs OWNER_TOKEN, a Cloudflare Pages secret only the
// owner knows. One rating per symbol, so it shows wherever the stock appears.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { parseSymbol } from "./_chart.js";

export const RATINGS_PATH = "/api/ratings";
const MIN_TOKEN = 20; // refuse a guessable secret rather than accept it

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

// Constant-time comparison, so response timing doesn't leak how much matched.
export function tokenMatches(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

// POST {symbol, stars} sets a rating (stars null clears it); {action: "verify"}
// only checks the token, for signing in. Bearer token in the Authorization header.
export async function handleWrite(request, env, now = new Date()) {
  const expected = (env && env.OWNER_TOKEN) || "";
  if (expected.length < MIN_TOKEN) {
    return json({ error: `评分功能未开启：请在 Cloudflare 设置 OWNER_TOKEN（至少 ${MIN_TOKEN} 位）` }, 503);
  }
  const auth = request.headers.get("authorization") || "";
  if (!tokenMatches(auth.startsWith("Bearer ") ? auth.slice(7) : "", expected)) {
    return json({ error: "口令不对" }, 401);
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "请求格式不对" }, 400);
  }
  if (body && body.action === "verify") return json({ ok: true });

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
