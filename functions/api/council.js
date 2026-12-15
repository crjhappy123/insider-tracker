// GET  /api/council — remaining global daily quota for on-demand council reviews.
// POST /api/council — convene the 5-persona AI Hedge Fund Council for any US
//                     ticker or 6-digit A-share code on demand (~5-10s).
import { handleCouncilPost, handleQuotaGet } from "../_council_live.js";
import { cacheKey } from "../_shared.js";

export function onRequestGet(context) {
  return handleQuotaGet(context.env);
}

export async function onRequestPost(context) {
  const resp = await handleCouncilPost(context.request, context.env);
  if (resp.ok) {
    try {
      const data = await resp.clone().json();
      if (data && data.row && data.row.symbol) {
        const origin = new URL(context.request.url).origin;
        const sym = encodeURIComponent(data.row.symbol);
        const drop = [
          cacheKey(new Request(`${origin}/council`)),
          cacheKey(new Request(`${origin}/council?market=cn`)),
          cacheKey(new Request(`${origin}/council?market=us`)),
          cacheKey(new Request(`${origin}/api/chart?symbol=${sym}`)),
        ];
        context.waitUntil(Promise.all(drop.map((k) => caches.default.delete(k))));
      }
    } catch {}
  }
  return resp;
}
