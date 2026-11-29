// GET /api/chart?symbol=AAPL | 600519 — daily candles plus this site's insider buys
// and blogger calls for one stock, as JSON (see _chart.js). Edge-cached for 30 min
// when candles came back, 2 min when every source failed (so a blip heals fast).
import { buildChart, parseSymbol } from "../_chart.js";
import { serveCached } from "../_shared.js";

export function onRequestGet(context) {
  const sym = parseSymbol(new URL(context.request.url).searchParams.get("symbol"));
  if (!sym) {
    return new Response(JSON.stringify({ error: "symbol must be a US ticker or a 6-digit A-share code" }), {
      status: 400,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  return serveCached(context, "application/json; charset=utf-8", async () => {
    const data = await buildChart(context.env.DB, sym);
    return { body: JSON.stringify(data), sMaxAge: data.bars.length ? 1800 : 120 };
  });
}
