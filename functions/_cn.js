// D1 query + HTML rendering for the A-share page (`/cn`): 董监高增持 (mainland
// China directors/supervisors/senior-management share purchases, from 东方财富).
//
// Reads its own `cn_*` tables and owns its own CNY formatting + Chinese copy, so
// nothing here can change what the US page (`/`) shows. Only the theme/CSS and
// the market-agnostic leaderboard machinery are shared, via _shared.js.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { councilBadge } from "./_council.js";
import {
  aiCell,
  esc,
  loadBoards,
  mcapTier,
  num,
  renderBoards,
  renderReport,
  renderShell,
  renderWorkflowBar,
} from "./_shared.js";

export { parseFilters, serveCached } from "./_shared.js";

// Baseline market-cap floor for the table: hide companies below this (or with no
// cap). The 最小市值 filter can only raise it, never lower it. ¥50亿 ≈ $700M —
// scaled to the A-share cap distribution rather than copying the US $1B.
const MIN_DISPLAY_MKTCAP = 5e9; // ¥50亿

// The table, KPIs, report picks and digest cover the latest WINDOW_DAYS 变动日期.
// D1 keeps more history (see scraper/prune.py) for the K-line panel and the API.
const WINDOW_DAYS = 7;
const IN_WINDOW = "date((SELECT MAX(change_date) FROM cn_transactions), ?)";

// Descending [threshold, tier class]. Thresholds are the US ones converted at a
// rough ¥7/$ and rounded to the round numbers A-share investors actually use:
// 超大 ≥¥1万亿, 大 ≥¥500亿, 中 ≥¥100亿, 小 ≥¥30亿, else 微型/未知.
const MCAP_TIERS = [
  [1e12, "mc-mega"],
  [5e10, "mc-large"],
  [1e10, "mc-mid"],
  [3e9, "mc-small"],
];

// Per-transaction rows for the JSON API. `ticker` here is the 6-digit 股票代码.
export async function queryTransactions(db, f) {
  const where = [];
  const binds = [];
  if (f.ticker) {
    if (/^\d{6}$/.test(f.ticker)) {
      where.push("t.code = ?");
      binds.push(f.ticker);
    } else {
      where.push("(t.code LIKE ? OR t.company_name LIKE ?)");
      binds.push(`%${f.ticker}%`, `%${f.ticker}%`);
    }
  }
  if (f.insider) {
    where.push("t.insider_name LIKE ?");
    binds.push(`%${f.insider}%`);
  }
  if (f.minValue !== null) {
    where.push("t.value >= ?");
    binds.push(f.minValue);
  }
  if (f.minMarketCap !== null) {
    where.push("COALESCE(c.market_cap, t.market_cap) >= ?");
    binds.push(f.minMarketCap);
  }
  let sql =
    "SELECT t.*, COALESCE(c.market_cap, t.market_cap) AS eff_mktcap, " +
    "a.score AS ai_score, a.rating AS ai_rating, a.comment AS ai_comment " +
    "FROM cn_transactions t " +
    "LEFT JOIN cn_companies c ON c.code = t.code " +
    "LEFT JOIN cn_ai_scores a ON a.change_id = t.change_id";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  sql += " ORDER BY t.change_date DESC, t.value DESC LIMIT ?";
  binds.push(f.limit);

  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all();
  return results || [];
}

// Per-company rollup for the HTML table: one row per 股票代码, summing 增持金额
// and 增持笔数 across the retention window (mirrors the US page's rolled-up view).
export async function queryTickerRollup(db, f) {
  const where = [`t.change_date >= ${IN_WINDOW}`];
  const having = [];
  const binds = [`-${WINDOW_DAYS - 1} days`];
  if (f.ticker) {
    // Accept a code fragment or a company-name fragment — A-share users search
    // by name at least as often as by code.
    where.push("(t.code LIKE ? OR t.company_name LIKE ?)");
    binds.push(`%${f.ticker}%`, `%${f.ticker}%`);
  }
  if (f.insider) {
    where.push("t.insider_name LIKE ?");
    binds.push(`%${f.insider}%`);
  }
  const mcapFloor = Math.max(MIN_DISPLAY_MKTCAP, f.minMarketCap ?? 0);
  having.push("COALESCE(c.market_cap, MAX(t.market_cap)) >= ?");
  if (f.minValue !== null) having.push("SUM(t.value) >= ?");

  let sql =
    "SELECT MAX(t.change_date) AS change_date, " +
    "t.code AS code, MAX(t.company_name) AS company_name, MAX(t.exchange) AS exchange, " +
    "COUNT(*) AS buy_count, COUNT(DISTINCT t.insider_name) AS insider_count, " +
    "SUM(t.shares) AS shares, SUM(t.value) AS value, " +
    "CASE WHEN SUM(t.shares) > 0 THEN SUM(t.value) / SUM(t.shares) END AS avg_price, " +
    "COALESCE(c.market_cap, MAX(t.market_cap)) AS eff_mktcap, " +
    "MAX(a.score) AS ai_score " +
    "FROM cn_transactions t " +
    "LEFT JOIN cn_companies c ON c.code = t.code " +
    "LEFT JOIN cn_ai_scores a ON a.change_id = t.change_id";
  if (where.length) sql += " WHERE " + where.join(" AND ");
  // "+t.code" (same value) stops SQLite from walking ix_cn_code over the whole
  // table to group, so it reads only the window via ix_cn_change_date.
  sql += " GROUP BY +t.code HAVING " + having.join(" AND ");
  binds.push(mcapFloor); // matches the first HAVING condition
  if (f.minValue !== null) binds.push(f.minValue);
  sql += " ORDER BY MAX(t.change_date) DESC, SUM(t.value) DESC LIMIT ?";
  binds.push(f.limit);

  const { results } = await db
    .prepare(sql)
    .bind(...binds)
    .all();
  const rows = results || [];
  await attachBestPicks(db, rows);
  return rows;
}

// The rating + comment behind each company's AI pill: its best-scored record in
// the window, from one pass over the window's scored rows.
async function attachBestPicks(db, rows) {
  if (!rows.some((r) => r.ai_score != null)) return;
  const { results } = await db
    .prepare(
      "SELECT t.code, a.rating, a.comment FROM cn_transactions t " +
        "JOIN cn_ai_scores a ON a.change_id = t.change_id " +
        `WHERE t.change_date >= ${IN_WINDOW} ORDER BY a.score DESC`
    )
    .bind(`-${WINDOW_DAYS - 1} days`)
    .all();
  const best = new Map();
  for (const p of results || []) if (!best.has(p.code)) best.set(p.code, p);
  for (const r of rows) {
    const p = best.get(r.code);
    r.ai_rating = p ? p.rating : null;
    r.ai_comment = p ? p.comment : null;
  }
}

export function leaderboards(db) {
  return loadBoards(db, "cn_leaderboard");
}

// A report older than this many days behind the freshest data day is dropped, so a
// prolonged AI outage shows nothing rather than stale commentary. One day of slack
// is needed regardless: the pre-open run's freshest 变动日期 is usually yesterday's.
const REPORT_MAX_AGE_DAYS = 3;
const REPORT_MAX_PICKS = 12;

// Latest AI daily report, with the best-scored pick per company as its picks.
//
// The picks span the page's 7-day window rather than the report's own day:
// scoring is windowed (see scraper/cn_ai_report.py), so a record disclosed late is
// scored under a later report_date than its 变动日期 — keying the picks to
// report_date would hide exactly those records.
export async function latestReport(db) {
  try {
    const row = await db
      .prepare("SELECT * FROM cn_daily_reports ORDER BY report_date DESC LIMIT 1")
      .first();
    if (!row) return null;
    const latest = await db
      .prepare("SELECT MAX(change_date) AS d FROM cn_transactions")
      .first();
    if (latest && latest.d) {
      const ageDays = (Date.parse(latest.d) - Date.parse(row.report_date)) / 864e5;
      if (ageDays > REPORT_MAX_AGE_DAYS) return null; // stale
    }
    const { results } = await db
      .prepare(
        "SELECT t.code, t.company_name, t.insider_name, t.value, t.change_date, " +
          "a.score, a.rating, a.comment " +
          "FROM cn_ai_scores a " +
          "JOIN cn_transactions t ON t.change_id = a.change_id " +
          `WHERE a.score IS NOT NULL AND t.change_date >= ${IN_WINDOW} ` +
          "ORDER BY a.score DESC, t.change_date DESC, t.value DESC"
      )
      .bind(`-${WINDOW_DAYS - 1} days`)
      .all();
    // One block per company (dedupe by code; rows are score-desc ordered).
    const seen = new Set();
    row.picks = (results || [])
      .filter((p) => {
        if (seen.has(p.code)) return false;
        seen.add(p.code);
        return true;
      })
      .slice(0, REPORT_MAX_PICKS);
    return row;
  } catch {
    return null; // tables may not exist yet
  }
}

// 市值: ¥1.53万亿 / ¥56.70亿. Always 亿元 or above, matching A-share convention.
export function bcap(v) {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  if (Math.abs(n) >= 1e12) return `¥${(n / 1e12).toFixed(2)}万亿`;
  return `¥${(n / 1e8).toFixed(2)}亿`;
}

// 金额: ¥7.71亿 / ¥1234.5万 / ¥7,710.
export function money(v) {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e12) return `${sign}¥${(abs / 1e12).toFixed(2)}万亿`;
  if (abs >= 1e8) return `${sign}¥${(abs / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${sign}¥${(abs / 1e4).toFixed(1)}万`;
  return `${sign}¥${num(abs)}`;
}

function px(v) {
  return v == null ? "—" : `¥${Number(v).toFixed(2)}`;
}

const FMT = { money, px };
const LABELS = {
  boardTitle: "AI 榜单",
  boardEmpty: "这个时间段还没有评分过的增持。",
  tabs: { daily: "日", weekly: "周", quarterly: "季", yearly: "年" },
  colTicker: "代码 / 名称",
  colEntry: "入选价 / 日期",
  colNow: "现价",
  colGain: "涨幅",
  colBought: "增持额",
};

// Newest data day among the rows, for the page subtitle.
function latestDay(rows) {
  return rows.reduce((m, r) => (r.change_date > m ? r.change_date : m), "");
}

// Render the full A-share page.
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
            <td class="dt">${esc(r.change_date)}</td>
            <td class="tk" data-v="${r.eff_mktcap ?? -1}">
              <span class="ticker">${esc(r.code || "—")}</span>
              <span class="mcap">${bcap(r.eff_mktcap)}</span>
            </td>
            <td class="co">${esc(r.company_name)}</td>
            <td class="n ic" data-v="${r.insider_count ?? 0}">${num(r.insider_count)}</td>
            <td class="n bc" data-v="${r.buy_count ?? 0}">${num(r.buy_count)}</td>
            <td class="aic" data-v="${r.ai_score ?? -1}">${aiCell(r)}${councilBadge(council[String(r.code || "").toUpperCase()], r.code || "")}</td>
            <td class="n px" data-v="${r.avg_price ?? -1}">${r.avg_price != null ? "¥" + Number(r.avg_price).toFixed(2) : ""}</td>
            <td class="n qty" data-v="${r.shares ?? -1}">${num(r.shares)}</td>
            <td class="n val" data-v="${r.value ?? -1}" style="--bar:${bar}%">${r.value != null ? money(r.value) : ""}</td>
          </tr>${detail}`;
        })
        .join("")
    : `<tr><td colspan="9" class="empty">没有符合筛选条件的增持记录。放宽金额或市值条件再试试。</td></tr>`;

  const reportCard = report
    ? renderReport({
        title: "AI 每日复盘",
        date: report.report_date,
        summary: report.summary,
        picks: (report.picks || []).map((p) => ({ ...p, ticker: p.code, name: p.company_name, date: p.change_date })),
        foot: `由 ${report.model || "Gemini"} 生成，仅供参考，不构成投资建议。`,
      })
    : "";

  const body = `
<div class="page-head">
  <h1>A股 Insider</h1>
  <span class="tag">董监高在二级市场的增持${latest ? `，数据截至 ${esc(latest)}` : ""}</span>
</div>

${renderWorkflowBar("cn")}

${reportCard}

${renderBoards(boards, FMT, LABELS)}

<form class="filters" method="get" action="/cn">
  <label>代码 / 名称<input name="ticker" value="${esc(f.ticker || "")}" placeholder="600826 或 兰生" size="12"></label>
  <label>增持人<input name="insider" value="${esc(f.insider || "")}" placeholder="姓名" size="10"></label>
  <label>最小金额（元）<input name="min_value" value="${f.minValue ?? ""}" placeholder="1000000" size="12"></label>
  <label>最小市值（元）<input name="min_market_cap" value="${f.minMarketCap ?? ""}" placeholder="5000000000" size="14"></label>
  <label>条数<input name="limit" value="${f.limit}" size="5"></label>
  <button type="submit">筛选</button>
  <a class="reset" href="/cn">清除筛选</a>
</form>

<div class="legend">
  <span>左侧色条表示市值：</span>
  <span class="k"><span class="sw" style="background:var(--mc-mega)"></span>超大 ≥¥1万亿</span>
  <span class="k"><span class="sw" style="background:var(--mc-large)"></span>大盘 ≥¥500亿</span>
  <span class="k"><span class="sw" style="background:var(--mc-mid)"></span>中盘 ≥¥100亿</span>
  <span class="k"><span class="sw" style="background:var(--mc-small)"></span>小盘 ≥¥30亿</span>
  <span class="k"><span class="sw" style="background:var(--mc-micro)"></span>微盘或未知</span>
</div>
<div class="card tablecard"><table class="ins"><thead><tr>
<th data-type="text">最近变动</th><th data-type="num">代码 / 市值</th><th data-type="text">公司</th>
<th class="n" data-type="num">增持人数</th><th class="n" data-type="num">笔数</th><th data-type="num">AI</th>
<th class="n" data-type="num">均价</th><th class="n qty" data-type="num">总股数</th><th class="n" data-type="num">增持总额</th>
</tr></thead><tbody>${bodyRows}</tbody></table></div>

<footer class="disclaimer">
  <b>免责声明</b>
  <p>本页数据来自公开的 A 股上市公司<strong>董监高持股变动</strong>披露（经东方财富数据接口聚合），仅供信息参考。此类披露是依法定要求公开的信息，不属于任何内幕信息。</p>
  <p>本站所有内容，包括 AI 生成的评分、评级与点评，均不构成投资建议、推荐或任何证券的买卖要约，也不代表本站观点。市值等数据为估算值，可能存在延迟或误差，本站不对其准确性、完整性或及时性作任何保证。</p>
  <p>投资有风险，决策请自行研究并独立判断。本站与中国证监会、交易所及任何券商均无关联，不对因使用本站信息而产生的任何损失承担责任。</p>
</footer>`;
  return renderShell({ active: "cn", title: "A股 Insider", market: "cn", body });
}
