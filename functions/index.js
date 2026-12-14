// GET / — server-rendered filterable table + AI daily report, backed by D1 (edge-cached).
import { loadCouncilMap } from "./_council.js";
import {
  parseFilters,
  queryTickerRollup,
  latestReport,
  leaderboards,
  renderPage,
  serveCached,
} from "./_query.js";

export function onRequestGet(context) {
  const url = new URL(context.request.url);
  const filters = parseFilters(url);
  return serveCached(context, "text/html; charset=utf-8", async () => {
    const [rows, report, boards, council] = await Promise.all([
      queryTickerRollup(context.env.DB, filters),
      latestReport(context.env.DB),
      leaderboards(context.env.DB),
      loadCouncilMap(context.env.DB, "us"),
    ]);
    return renderPage(rows, filters, report, boards, council);
  });
}
