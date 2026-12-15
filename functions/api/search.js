// GET /api/search?q=<query> — fast stock lookup supporting Chinese A-share names,
// pinyin, 6-digit codes, and US tickers/company names (edge-cached 10 minutes).
import { searchStocks } from "../_search.js";
import { serveCached } from "../_shared.js";

export function onRequestGet(context) {
  const q = (new URL(context.request.url).searchParams.get("q") || "").trim();
  if (!q) {
    return new Response(JSON.stringify({ results: [] }), {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" },
    });
  }
  return serveCached(
    context,
    "application/json; charset=utf-8",
    async () => {
      const results = await searchStocks(context.env.DB, q);
      return { body: JSON.stringify({ results }), sMaxAge: results.length ? 600 : 60 };
    },
    600
  );
}
