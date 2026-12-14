// D1 query + HTML rendering for the US page (`/`): SEC Form 4 insider buys.
// Presentation shared with the A-share page lives in _shared.js; this module owns
// the US SQL and USD formatting.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { councilBadge } from "./_council.js";
import {
  aiCell,
  esc,
  loadBoards,
  mcapTier,
  num,
  renderBoards,
  renderKpis,
  renderReport,
  renderShell,
} from "./_shared.js";

export { parseFilters, serveCached } from "./_shared.js";

// Baseline market-cap floor for the table: hide companies with no market cap
// or below this. The "Min mkt cap" filter can only raise it, never lower it.
const MIN_DISPLAY_MKTCAP = 1e9; // $1B

// The table, KPIs and digest roll up the latest WINDOW_DAYS filing days. D1 keeps
// more history (see scraper/prune.py) for the K-line panel and the JSON API.
const WINDOW_DAYS = 7;
const IN_WINDOW = "t.filing_date >= date((SELECT MAX(filing_date) FROM transactions), ?)";

// Same rules as scraper/sanity.py: drop mistyped Form 4 rows (a $1.7M share
// price, a trade dated 20 years before its filing) that would swamp every total.
// The unary + keeps SQLite off ix_market_cap: "market_cap < 2e13" matches nearly
// every row, so planning around that index reads almost the whole table, and D1
// bills every row read.
export function plausible(alias = "t") {
  return `(+${alias}.market_cap IS NULL OR +${alias}.market_cap < 2e13) AND ` +
    `(${alias}.trade_date IS NULL OR ${alias}.trade_date >= date(${alias}.filing_date, '-365 days'))`;
}

// Descending [threshold, tier class]: mega ≥$200B, large ≥$10B, mid ≥$2B,
// small ≥$300M, else micro/unknown.
const MCAP_TIERS = [
  [200e9, "mc-mega"],
  [10e9, "mc-large"],
  [2e9, "mc-mid"],
  [300e6, "mc-small"],
];

// Run the filtered query against D1; returns an array of row objects.
export async function queryTransactions(db, f) {
  const where = [plausible()];
  const binds = [];
  if (f.ticker) {
    where.push("t.ticker = ?");
    binds.push(f.ticker.toUpperCase());
  }
  if (f.insider) {
    where.push("t.insider_name LIKE ?");
    binds.push(`%${f.insider}%`);
  }
  if (f.code) {
    where.push("t.transaction_code = ?");
    binds.push(f.code.toUpperCase());
  }
  if (f.minValue !== null) {
    where.push("t.value >= ?");
    binds.push(f.minValue);
  }
  if (f.minMarketCap !== null) {
    // Filter on the effective (company-level, else per-row) market cap.
    where.push("COALESCE(c.market_cap, t.market_cap) >= ?");
    binds.push(f.minMarketCap);
  }
  // The DB only holds open-market purchases (see scraper INGEST_CODES).
  // Prefer the weekly company-level market cap; fall back to the per-row estimate.
  // Also attach the AI score/comment when present.
  let sql =
    "SELECT t.*, COALESCE(c.market_cap, t.market_cap) AS eff_mktcap, " +
    "a.score AS ai_score, a.rating AS ai_rating, a.comment AS ai_comment " +
    "FROM transactions t " +
    "LEFT JOIN companies c ON c.cik = t.issuer_cik " +
    "LEFT JOIN ai_scores a ON a.accession_no = t.accession_no AND a.line_no = t.line_no";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY t.filing_date DESC, t.id DESC LIMIT ?";
  binds.push(f.limit);

  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all();
  return results || [];
}

// Aggregated ticker-rollup for the HTML table: one row per company (issuer_cik),
// summing buy value and buy count across the retention window. The JSON API
// stays per-transaction (queryTransactions); the page shows this rolled-up view.
export async function queryTickerRollup(db, f) {
  // Anchored on the newest filing day in the table, not today, so a weekend or a
  // stalled ingest still shows a full week.
  const where = [IN_WINDOW, plausible()];
  const having = [];
  const binds = [`-${WINDOW_DAYS - 1} days`];
  if (f.ticker) {
    where.push("t.ticker = ?");
    binds.push(f.ticker.toUpperCase());
  }
  if (f.insider) {
    where.push("t.insider_name LIKE ?");
    binds.push(`%${f.insider}%`);
  }
  if (f.code) {
    where.push("t.transaction_code = ?");
    binds.push(f.code.toUpperCase());
  }
  // Effective (company-level) market-cap floor: baseline $1B, raised by the
  // filter if higher. Applied on the aggregate so no-cap companies drop out too.
  const mcapFloor = Math.max(MIN_DISPLAY_MKTCAP, f.minMarketCap ?? 0);
  having.push("COALESCE(c.market_cap, MAX(t.market_cap)) >= ?");
  // min_value filters on the company's *total* bought here (rolled-up view).
  if (f.minValue !== null) {
    having.push("SUM(t.value) >= ?");
  }

  let sql =
    "SELECT MAX(t.filing_date) AS filing_date, MAX(t.trade_date) AS trade_date, " +
    "t.ticker AS ticker, MAX(t.company_name) AS company_name, t.issuer_cik AS issuer_cik, " +
    "COUNT(*) AS buy_count, COUNT(DISTINCT t.insider_name) AS insider_count, " +
    "SUM(t.shares) AS shares, SUM(t.value) AS value, " +
    "CASE WHEN SUM(t.shares) > 0 THEN SUM(t.value) / SUM(t.shares) END AS avg_price, " +
    "COALESCE(c.market_cap, MAX(t.market_cap)) AS eff_mktcap, " +
    "MAX(a.score) AS ai_score " +
    "FROM transactions t " +
    "LEFT JOIN companies c ON c.cik = t.issuer_cik " +
    "LEFT JOIN ai_scores a ON a.accession_no = t.accession_no AND a.line_no = t.line_no";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  // "+t.issuer_cik" (same value) keeps SQLite reading just the window through
  // ix_filing_date rather than walking another index over the whole table to group.
  sql += " GROUP BY +t.issuer_cik HAVING " + having.join(" AND ");
  binds.push(mcapFloor); // matches the first HAVING condition
  if (f.minValue !== null) binds.push(f.minValue);
  sql += " ORDER BY MAX(t.filing_date) DESC, SUM(t.value) DESC LIMIT ?";
  binds.push(f.limit);

  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all();
  const rows = results || [];
  await attachBestPicks(db, rows);
  return rows;
}

// The rating + comment behind each company's AI pill: its best-scored buy in the
// window. One pass over the window's scored rows, merged here. (It used to be two
// correlated subqueries per company, and each one re-read the whole table.)
async function attachBestPicks(db, rows) {
  if (!rows.some((r) => r.ai_score != null)) return;
  const { results } = await db
    .prepare(
      "SELECT t.issuer_cik, a.rating, a.comment FROM transactions t " +
        "JOIN ai_scores a ON a.accession_no = t.accession_no AND a.line_no = t.line_no " +
        `WHERE ${IN_WINDOW} AND ${plausible()} ORDER BY a.score DESC`
    )
    .bind(`-${WINDOW_DAYS - 1} days`)
    .all();
  const best = new Map();
  for (const p of results || []) if (!best.has(p.issuer_cik)) best.set(p.issuer_cik, p);
  for (const r of rows) {
    const p = best.get(r.issuer_cik);
    r.ai_rating = p ? p.rating : null;
    r.ai_comment = p ? p.comment : null;
  }
}

// AI leaderboards over four windows (daily / weekly / quarterly / yearly), read
// from the durable `leaderboard` table so quarterly/yearly survive the prune.
export function leaderboards(db) {
  return loadBoards(db, "leaderboard");
}

// Latest AI daily report — but ONLY if it covers the most recent data day.
// Otherwise (e.g. today ingested but the report was skipped) we hide it rather
// than fall back to a stale prior-day report.
export async function latestReport(db) {
  try {
    const row = await db
      .prepare("SELECT * FROM daily_reports ORDER BY report_date DESC LIMIT 1")
      .first();
    if (!row) return null;
    const latest = await db
      .prepare("SELECT MAX(filing_date) AS d FROM transactions")
      .first();
    if (latest && latest.d && row.report_date !== latest.d) return null; // stale
    const { results } = await db
      .prepare(
        "SELECT t.ticker, t.company_name, t.insider_name, t.value, " +
          "a.score, a.rating, a.comment " +
          "FROM ai_scores a " +
          "JOIN transactions t ON t.accession_no = a.accession_no AND t.line_no = a.line_no " +
          "WHERE t.filing_date = ? AND " + plausible() + " ORDER BY a.score DESC"
      )
      .bind(row.report_date)
      .all();
    // One block per company (dedupe by ticker; rows are score-desc ordered).
    const seen = new Set();
    row.picks = (results || []).filter((p) => {
      if (seen.has(p.ticker)) return false;
      seen.add(p.ticker);
      return true;
    });
    return row;
  } catch {
    return null; // tables may not exist yet
  }
}

// Market cap, always in billions: $45.31B, $0.22B.
export function bcap(v) {
  if (v === null || v === undefined) return "—";
  return `$${(Number(v) / 1e9).toFixed(2)}B`;
}

// Compact currency: $9.9M, $270K, $540.
export function money(v) {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function px(v) {
  return v == null ? "—" : `$${Number(v).toFixed(2)}`;
}

const FMT = { money, px };
const LABELS = {
  boardTitle: "AI 榜单",
  boardEmpty: "这个时间段还没有评分过的买入。",
  tabs: { daily: "日", weekly: "周", quarterly: "季", yearly: "年" },
  colTicker: "代码 / 公司",
  colEntry: "入选价 / 日期",
  colNow: "现价",
  colGain: "涨幅",
  colBought: "买入额",
  kpiTotal: "近 7 日买入总额",
  kpiTop: "最大单家买入",
  kpiAi: "最高 AI 评分",
  kpiCluster: "最密集买入",
};

// Newest data day among the rows, for the page subtitle.
function latestDay(rows) {
  return rows.reduce((m, r) => (r.filing_date > m ? r.filing_date : m), "");
}

// Render the full HTML page.
export function renderPage(rows, f, report, boards, council = {}) {
  const latest = latestDay(rows);
  const maxVal = rows.reduce((m, r) => Math.max(m, Number(r.value) || 0), 0);

  const bodyRows = rows.length
    ? rows
        .map((r) => {
          const val = Number(r.value) || 0;
          const bar = maxVal > 0 && val > 0 ? Math.min(100, Math.sqrt(val / maxVal) * 100).toFixed(1) : "0";
          const detail =
            r.ai_score != null && r.ai_comment
              ? `<tr class="detail" hidden><td colspan="9">` +
                `<span class="r">${esc(r.ai_rating || "AI")}</span>${esc(r.ai_comment)}</td></tr>`
              : "";
          return `<tr class="buy ${mcapTier(r.eff_mktcap, MCAP_TIERS)}">
            <td class="dt">${esc(r.filing_date)}</td>
            <td class="tk" data-v="${r.eff_mktcap ?? -1}">
              <span class="ticker">${esc(r.ticker || "—")}</span>
              <span class="mcap">${bcap(r.eff_mktcap)}</span>
            </td>
            <td class="co">${esc(r.company_name)}</td>
            <td class="n ic" data-v="${r.insider_count ?? 0}">${num(r.insider_count)}</td>
            <td class="n bc" data-v="${r.buy_count ?? 0}">${num(r.buy_count)}</td>
            <td class="aic" data-v="${r.ai_score ?? -1}">${aiCell(r)}${councilBadge(council[String(r.ticker || "").toUpperCase()], r.ticker || "")}</td>
            <td class="n px" data-v="${r.avg_price ?? -1}">${r.avg_price != null ? "$" + Number(r.avg_price).toFixed(2) : ""}</td>
            <td class="n qty" data-v="${r.shares ?? -1}">${num(r.shares)}</td>
            <td class="n val" data-v="${r.value ?? -1}" style="--bar:${bar}%">${r.value != null ? money(r.value) : ""}</td>
          </tr>${detail}`;
        })
        .join("")
    : `<tr><td colspan="9" class="empty">没有符合筛选条件的买入记录。放宽金额或市值条件再试试。</td></tr>`;

  const reportCard = report
    ? renderReport({
        title: "AI 今日点评",
        date: report.report_date,
        summary: report.summary,
        picks: (report.picks || []).map((p) => ({ ...p, name: p.company_name })),
        foot: `由 ${report.model || "Gemini"} 生成，仅供参考，不构成投资建议。`,
      })
    : "";

  const body = `
<div class="page-head">
  <h1>美股 Insider</h1>
  <span class="tag">SEC Form 4 披露的公开市场买入${latest ? `，数据截至 ${esc(latest)}` : ""}</span>
</div>

${renderKpis(rows, FMT, LABELS)}

${reportCard}

${renderBoards(boards, FMT, LABELS)}

<form class="filters" method="get" action="/">
  <label>代码<input name="ticker" value="${esc(f.ticker || "")}" placeholder="AAPL" size="8"></label>
  <label>内部人<input name="insider" value="${esc(f.insider || "")}" placeholder="姓名" size="12"></label>
  <label>最小金额（$）<input name="min_value" value="${f.minValue ?? ""}" placeholder="100000" size="10"></label>
  <label>最小市值（$）<input name="min_market_cap" value="${f.minMarketCap ?? ""}" placeholder="10000000000" size="12"></label>
  <label>条数<input name="limit" value="${f.limit}" size="5"></label>
  <button type="submit">筛选</button>
  <a class="reset" href="/">清除筛选</a>
</form>

<div class="legend">
  <span>左侧色条表示市值：</span>
  <span class="k"><span class="sw" style="background:var(--mc-mega)"></span>超大 ≥$200B</span>
  <span class="k"><span class="sw" style="background:var(--mc-large)"></span>大盘 ≥$10B</span>
  <span class="k"><span class="sw" style="background:var(--mc-mid)"></span>中盘 ≥$2B</span>
  <span class="k"><span class="sw" style="background:var(--mc-small)"></span>小盘 ≥$300M</span>
</div>
<div class="card tablecard"><table class="ins"><thead><tr>
<th data-type="text">最近申报</th><th data-type="num">代码 / 市值</th><th data-type="text">公司</th>
<th class="n" data-type="num">内部人</th><th class="n" data-type="num">笔数</th><th data-type="num">AI</th>
<th class="n" data-type="num">均价</th><th class="n qty" data-type="num">总股数</th><th class="n" data-type="num">买入总额</th>
</tr></thead><tbody>${bodyRows}</tbody></table></div>

<footer class="disclaimer">
  <b>免责声明</b>
  <p>本页数据来自美国 SEC EDGAR 系统公开的 <strong>Form 4</strong> 申报，仅供信息参考。Form 4 是法规要求公开的内部人交易披露，不属于任何内幕信息。</p>
  <p>本站所有内容，包括 AI 生成的评分、评级与点评，均不构成投资建议、推荐或任何证券的买卖要约，也不代表本站观点。市值等数据为估算值，可能存在延迟或误差，本站不对其准确性、完整性或及时性作任何保证。</p>
  <p>投资有风险，决策请自行研究并独立判断。本站与 SEC 及任何券商均无关联，不对因使用本站信息而产生的任何损失承担责任。</p>
</footer>`;
  return renderShell({ active: "us", title: "美股 Insider", market: "us", body });
}
