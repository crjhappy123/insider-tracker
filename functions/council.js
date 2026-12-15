// GET /council — parallel AI Hedge Fund Council page (short 60s edge cache so
// newly summoned reviews and tab switches stay fresh).
import { parseFilters, queryCouncil, renderCouncilPage, serveCached } from "./_council.js";

export function onRequestGet(context) {
  const f = parseFilters(new URL(context.request.url));
  return serveCached(
    context,
    "text/html; charset=utf-8",
    async () => {
      const rows = await queryCouncil(context.env.DB, f);
      return renderCouncilPage(rows, f);
    },
    60
  );
}
