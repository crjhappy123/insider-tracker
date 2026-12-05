// GET  /api/ratings — the site owner's 1–5 star confidence per stock, for every
//      visitor ({ratings: {SYMBOL: {stars, updated_at}}}). Edge-cached 5 minutes:
//      every page view asks for it, and the table is tiny, so D1 sees one read of a
//      few rows per region every 5 minutes at most.
// POST /api/ratings — set or clear one (owner only; see _ratings.js).
import { handleWrite, loadRatings, RATINGS_PATH } from "../_ratings.js";
import { cacheKey, serveCached } from "../_shared.js";

export function onRequestGet(context) {
  return serveCached(context, "application/json; charset=utf-8", async () => ({
    body: JSON.stringify({ ratings: await loadRatings(context.env.DB) }),
    sMaxAge: 300,
  }));
}

export async function onRequestPost(context) {
  const resp = await handleWrite(context.request, context.env);
  if (resp.ok) {
    // Drop this region's cached copy so the owner's next page load shows the change;
    // other regions catch up within the 5-minute TTL.
    const key = cacheKey(new Request(new URL(RATINGS_PATH, context.request.url)));
    context.waitUntil(caches.default.delete(key));
  }
  return resp;
}
