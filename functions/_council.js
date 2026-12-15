// D1 queries + HTML for the parallel AI Hedge Fund Council page (/council),
// inspired by virattt/ai-hedge-fund: 5 orthogonal investor personas + a
// Portfolio Manager verdict per focus stock, backed by deterministic SEC XBRL
// (US) and Eastmoney (A-share) financials. Completely independent of ai_scores.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { searchStocks } from "./_search.js";
import { esc, renderShell, renderWorkflowBar } from "./_shared.js";

export { serveCached } from "./_shared.js";

const CONSENSUS_CLASS = { 看多: "bull", 看空: "bear", 分歧: "split", 中性: "flat" };
const SIGNAL_CLASS = { 看多: "bull", 看空: "bear", 中性: "flat" };
const SHORT_NAME = {
  buffett: "巴菲特",
  graham: "格雷厄姆",
  lynch: "林奇",
  burry: "伯里",
  technical: "技术面",
};

const COUNCIL_CSS = `
.cc-bar{display:flex;flex-wrap:wrap;gap:.65rem;align-items:center;margin:0 0 1rem}
.cc-seg{display:inline-flex;gap:.2rem;padding:.2rem;background:var(--surface);border:1px solid var(--border);border-radius:10px}
.cc-seg a{padding:.38rem .8rem;border-radius:8px;font-size:.82rem;color:var(--ink2);text-decoration:none;white-space:nowrap;
  transition:background .15s,color .15s}
.cc-seg a:hover{color:var(--ink)}
.cc-seg a.on{background:var(--accent);color:#fff;font-weight:600}
.cc-search{height:38px;flex:1 1 200px;min-width:0}
.cc-stats{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1.1rem;margin:0 0 .9rem;font-size:.82rem;color:var(--ink2)}
.cc-stats b{font-family:var(--font-mono);color:var(--ink);font-size:.94rem}
.cc-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}
@media (max-width:960px){.cc-grid{grid-template-columns:1fr}}
.cc{padding:1.1rem 1.25rem;display:flex;flex-direction:column;gap:.68rem;position:relative;overflow:hidden;
  transition:border-color .15s}
.cc:hover{border-color:color-mix(in srgb,var(--accent) 34%,var(--border))}
.cc.mood-bull{background:radial-gradient(420px 140px at 0% 0%,color-mix(in srgb,var(--buy) 14%,transparent),transparent 70%),var(--surface)}
.cc.mood-bear{background:radial-gradient(420px 140px at 0% 0%,color-mix(in srgb,var(--sell) 14%,transparent),transparent 70%),var(--surface)}
.cc.mood-split{background:radial-gradient(420px 140px at 0% 0%,color-mix(in srgb,var(--own) 15%,transparent),transparent 70%),var(--surface)}
.cc.mood-flat{background:radial-gradient(420px 140px at 0% 0%,color-mix(in srgb,var(--accent) 11%,transparent),transparent 70%),var(--surface)}
.cc-head{display:flex;align-items:center;gap:.55rem;flex-wrap:wrap}
.cc-head .ticker{display:inline-block;font-size:1.15rem}
.cc-co{font-size:.94rem;color:var(--ink);font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:16rem}
.cc-mkt{padding:.06rem .42rem;border-radius:6px;font-size:.68rem;font-weight:700;color:var(--accent);background:var(--accent-soft)}
.cc-right{margin-left:auto;display:flex;align-items:center;gap:.45rem}
.cc-cons{padding:.14rem .52rem;border-radius:7px;font-size:.74rem;font-weight:800}
.cc-cons.bull{color:var(--buy);background:color-mix(in srgb,var(--buy) 16%,transparent)}
.cc-cons.bear{color:var(--sell);background:color-mix(in srgb,var(--sell) 16%,transparent)}
.cc-cons.split{color:var(--own);background:var(--own-soft)}
.cc-cons.flat{color:var(--ink2);background:var(--glass);border:1px solid var(--border)}
.cc-conf{font-family:var(--font-mono);font-size:.75rem;font-weight:700;color:var(--ink2)}
.cc-votes{display:flex;align-items:center;gap:.65rem}
.cc-vbar{flex:1;display:flex;gap:2px;height:7px;border-radius:999px;overflow:hidden;background:var(--glass)}
.cc-vbar i{display:block;height:100%}
.cc-vbar .b{background:var(--buy)}
.cc-vbar .f{background:var(--muted);opacity:.4}
.cc-vbar .s{background:var(--sell)}
.cc-vtxt{font-family:var(--font-mono);font-size:.72rem;color:var(--muted);white-space:nowrap}
.cc-verdict{margin:0;padding:.6rem .8rem;border-radius:10px;background:var(--glass);border:1px solid var(--border);
  font-size:.84rem;line-height:1.6;color:var(--ink)}
.cc-verdict b{color:var(--accent);font-size:.76rem;margin-right:.35rem}
.cc-metrics{display:flex;flex-wrap:wrap;gap:.32rem .45rem}
.cc-m{padding:.12rem .46rem;border-radius:6px;font-family:var(--font-mono);font-size:.7rem;color:var(--ink2);
  background:var(--plane);border:1px solid var(--border)}
.cc-m b{color:var(--ink);font-weight:700}
.cc-seats{display:flex;flex-wrap:wrap;gap:.35rem}
.cc-seat{display:inline-flex;align-items:center;gap:.28rem;padding:.16rem .48rem;border-radius:7px;
  font-size:.72rem;font-weight:600;border:1px solid var(--border);background:var(--surface)}
.cc-seat.bull{color:var(--buy);border-color:color-mix(in srgb,var(--buy) 30%,var(--border));
  background:color-mix(in srgb,var(--buy) 9%,transparent)}
.cc-seat.bear{color:var(--sell);border-color:color-mix(in srgb,var(--sell) 30%,var(--border));
  background:color-mix(in srgb,var(--sell) 9%,transparent)}
.cc-seat.flat{color:var(--muted);background:var(--glass)}
.cc-seat em{font-style:normal;font-family:var(--font-mono);font-size:.68rem;opacity:.85}
.cc-debate{border-top:1px solid var(--border);padding-top:.45rem}
.cc-debate>summary{font-size:.78rem;font-weight:600;color:var(--accent);cursor:pointer;list-style:none;
  display:flex;align-items:center;justify-content:space-between}
.cc-debate>summary::-webkit-details-marker{display:none}
.cc-debate>summary::after{content:"展开 5 位评委意见 ›";font-weight:500;color:var(--muted)}
.cc-debate[open]>summary::after{content:"收起 ▴"}
.cc-alist{display:flex;flex-direction:column;gap:.5rem;margin-top:.55rem}
.cc-ag{padding:.52rem .68rem;border-radius:9px;background:var(--glass);font-size:.8rem;line-height:1.55}
.cc-ag-h{display:flex;align-items:center;gap:.45rem;flex-wrap:wrap;margin-bottom:.2rem}
.cc-ag-h b{color:var(--ink);font-size:.82rem}
.cc-ag-h small{color:var(--muted);font-size:.72rem}
.cc-ag-h .cc-cons{margin-left:auto;font-size:.68rem;padding:.06rem .4rem}
.cc-ag p{margin:0;color:var(--ink2)}
.cc-foot{display:flex;align-items:center;justify-content:space-between;font-size:.7rem;color:var(--muted);
  font-family:var(--font-mono);margin-top:auto}
.cc-empty{padding:3rem 1.5rem;text-align:center;color:var(--muted);font-size:.95rem}
.cc-ask{padding:1rem 1.2rem;margin:0 0 1rem;display:flex;flex-direction:column;gap:.6rem;
  background:radial-gradient(600px 160px at 8% -30%,color-mix(in srgb,var(--accent) 16%,transparent),transparent 72%),var(--surface)}
.cc-ask-head{display:flex;align-items:baseline;justify-content:space-between;gap:.6rem;flex-wrap:wrap}
.cc-ask-head b{font-size:.94rem;color:var(--ink)}
.cc-ask-quota{font-family:var(--font-mono);font-size:.74rem;color:var(--muted)}
.cc-ask-form{display:flex;gap:.55rem;flex-wrap:wrap;align-items:center;position:relative}
.cc-ask-wrap{position:relative;flex:1 1 260px;min-width:0}
.cc-ask-wrap input{width:100%;height:40px}
.cc-suggest{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:25;padding:.3rem;
  border-radius:11px;background:var(--surface);border:1px solid var(--border);
  box-shadow:var(--card-rim),0 14px 36px rgba(0,0,0,.22)}
.cc-suggest[hidden]{display:none}
.cc-sug-item{width:100%;display:flex;align-items:center;justify-content:space-between;gap:.6rem;
  padding:.46rem .65rem;border:none;border-radius:8px;background:transparent;color:var(--ink);
  font-size:.84rem;font-weight:500;text-align:left;cursor:pointer}
.cc-sug-item:hover,.cc-sug-item.on{background:var(--accent-soft);filter:none}
.cc-sug-item b{font-family:var(--font-mono);color:var(--accent);margin-right:.45rem}
.cc-sug-item small{font-size:.7rem;color:var(--muted)}
.cc-ask-form button[type=submit]{height:40px;white-space:nowrap;padding:0 1.15rem}
.cc-ask-form button[type=submit]:disabled{opacity:.6;cursor:wait}
.cc-ask-msg{font-size:.8rem;color:var(--ink2);min-height:1.1em}
.cc-ask-msg.err{color:var(--sell)}
.cc-ask-msg.ok{color:var(--buy)}
.cc.cc-new{animation:cc-flash .8s ease-out}
@keyframes cc-flash{from{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}to{}}
`;

function parseJson(raw, fallback) {
  try {
    return JSON.parse(raw || "") ?? fallback;
  } catch {
    return fallback;
  }
}

export function parseFilters(url) {
  const g = (k) => (url.searchParams.get(k) || "").trim() || null;
  const market = g("market");
  const verdict = g("verdict");
  return {
    market: market === "us" || market === "cn" ? market : null,
    verdict: verdict && verdict in CONSENSUS_CLASS ? verdict : null,
    q: g("q"),
  };
}

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ""));

// Query all latest council reviews, newest & highest confidence first.
// Self-heals any A-share row whose company_name was stored as English/code.
export async function queryCouncil(db, f = {}, deps = {}) {
  try {
    const where = [];
    const binds = [];
    if (f.market) {
      where.push("market = ?");
      binds.push(f.market);
    }
    if (f.verdict) {
      where.push("consensus = ?");
      binds.push(f.verdict);
    }
    let sql = "SELECT * FROM hf_council";
    if (where.length) sql += " WHERE " + where.join(" AND ");
    sql += " ORDER BY as_of_date DESC, confidence DESC, bull_count DESC LIMIT 200";
    const stmt = db.prepare(sql);
    const { results } = await (binds.length ? stmt.bind(...binds) : stmt).all();
    const rows = results || [];

    const needName = rows.filter((r) => r.market === "cn" && !hasCJK(r.company_name)).slice(0, 10);
    if (needName.length) {
      const searcher = deps.searchStocks || searchStocks;
      await Promise.all(
        needName.map(async (r) => {
          try {
            const hits = await searcher(db, r.symbol);
            const match = (hits || []).find((h) => h.symbol === r.symbol && hasCJK(h.name));
            if (!match) return;
            r.company_name = match.name.trim();
            await db
              .prepare("UPDATE hf_council SET company_name = ? WHERE symbol = ? AND market = 'cn'")
              .bind(r.company_name, r.symbol)
              .run();
          } catch {}
        })
      );
    }
    return rows;
  } catch {
    return []; // table may not exist yet
  }
}

// Lightweight symbol -> summary lookup for attaching parallel badges to / and /cn.
export async function loadCouncilMap(db, market) {
  try {
    const { results } = await db
      .prepare(
        "SELECT symbol, consensus, confidence, bull_count, bear_count, neutral_count " +
          "FROM hf_council WHERE market = ?"
      )
      .bind(market)
      .all();
    const map = {};
    for (const r of results || []) map[String(r.symbol).toUpperCase()] = r;
    return map;
  } catch {
    return {};
  }
}

// Compact parallel micro-badge rendered beside the original AI pill in / and /cn.
export function councilBadge(c, symbol) {
  if (!c) return "";
  const cls = CONSENSUS_CLASS[c.consensus] || "flat";
  const label = `${c.bull_count}多${c.bear_count}空`;
  const title = `AI 投委会：${c.consensus}（${c.bull_count}看多 / ${c.bear_count}看空 / ${c.neutral_count}中性，置信度 ${c.confidence}%）`;
  return (
    `<a class="hf-tag ${cls}" href="/council?q=${encodeURIComponent(symbol)}" ` +
    `title="${esc(title)}">${esc(label)}</a>`
  );
}

function formatMetrics(m) {
  if (!m || typeof m !== "object") return [];
  const pills = [];
  if (m.piotroski_f_score != null) {
    pills.push(["F-Score", `${m.piotroski_f_score}/${m.f_score_max || 9}`]);
  }
  if (m.pe_approx != null) pills.push(["PE", `${m.pe_approx}x`]);
  if (m.pb_approx != null) pills.push(["PB", `${m.pb_approx}x`]);
  if (m.roe_pct != null) pills.push(["ROE", `${m.roe_pct}%`]);
  if (m.gross_margin_pct != null) pills.push(["毛利率", `${m.gross_margin_pct}%`]);
  if (m.net_margin_pct != null) pills.push(["净利率", `${m.net_margin_pct}%`]);
  if (m.rev_growth_pct != null) pills.push(["营收同比", `${m.rev_growth_pct > 0 ? "+" : ""}${m.rev_growth_pct}%`]);
  if (m.ni_growth_pct != null) pills.push(["净利同比", `${m.ni_growth_pct > 0 ? "+" : ""}${m.ni_growth_pct}%`]);
  if (m.debt_to_equity != null) pills.push(["负债/权益", `${m.debt_to_equity}`]);
  if (m.debt_ratio_pct != null) pills.push(["负债率", `${m.debt_ratio_pct}%`]);
  if (m.current_ratio != null) pills.push(["流动比", `${m.current_ratio}`]);
  return pills.slice(0, 7);
}

function href(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `/council?${s}` : "/council";
}

function renderCard(row) {
  const cls = CONSENSUS_CLASS[row.consensus] || "flat";
  const agents = parseJson(row.agents, []);
  const metrics = formatMetrics(parseJson(row.metrics, {}));
  const seats = (Array.isArray(agents) ? agents : [])
    .map((a) => {
      const sc = SIGNAL_CLASS[a.signal] || "flat";
      const nm = SHORT_NAME[a.id] || a.name || a.id;
      return `<span class="cc-seat ${sc}">${esc(nm)} <em>${esc(a.signal)}${a.confidence ?? ""}</em></span>`;
    })
    .join("");
  const details = (Array.isArray(agents) ? agents : [])
    .map((a) => {
      const sc = SIGNAL_CLASS[a.signal] || "flat";
      return `<div class="cc-ag">
        <div class="cc-ag-h">
          <b>${esc(a.name || a.id)}</b>
          ${a.role ? `<small>${esc(a.role)}</small>` : ""}
          <span class="cc-cons ${sc}">${esc(a.signal)} · ${esc(a.confidence ?? 50)}%</span>
        </div>
        <p>${esc(a.reasoning || "无补充说明。")}</p>
      </div>`;
    })
    .join("");
  const barSeg = (k, n) => (n > 0 ? `<i class="${k}" style="flex:${n}"></i>` : "");
  const metricHtml = metrics.length
    ? `<div class="cc-metrics">${metrics.map(([k, v]) => `<span class="cc-m">${esc(k)} <b>${esc(v)}</b></span>`).join("")}</div>`
    : "";

  return `<article class="card cc mood-${cls}" data-sym="${esc(row.symbol)}">
    <div class="cc-head">
      <span class="ticker">${esc(row.symbol)}</span>
      <span class="cc-co">${esc(row.company_name || "")}</span>
      <span class="cc-mkt">${row.market === "cn" ? "A股" : "美股"}</span>
      <div class="cc-right">
        <span class="cc-cons ${cls}">${esc(row.consensus)}</span>
        <span class="cc-conf">${esc(row.confidence)}%</span>
      </div>
    </div>
    <div class="cc-votes">
      <div class="cc-vbar" role="img" aria-label="看多 ${row.bull_count}，中性 ${row.neutral_count}，看空 ${row.bear_count}">
        ${barSeg("b", row.bull_count)}${barSeg("f", row.neutral_count)}${barSeg("s", row.bear_count)}
      </div>
      <span class="cc-vtxt">${row.bull_count}多 · ${row.bear_count}空${row.neutral_count ? ` · ${row.neutral_count}中` : ""}</span>
    </div>
    ${row.verdict ? `<p class="cc-verdict"><b>PM 裁决</b>${esc(row.verdict)}</p>` : ""}
    ${metricHtml}
    ${seats ? `<div class="cc-seats">${seats}</div>` : ""}
    ${details ? `<details class="cc-debate"><summary><span>${esc(row.as_of_date || "")} 评审记录</span></summary><div class="cc-alist">${details}</div></details>` : ""}
    <div class="cc-foot"><span>${esc(row.as_of_date || "")}</span><span>${esc(row.model || "Gemini")}</span></div>
  </article>`;
}

export function renderCouncilPage(rows, f = {}) {
  const needle = (f.q || "").toLowerCase();
  const filtered = needle
    ? rows.filter((r) => `${r.symbol || ""} ${r.company_name || ""}`.toLowerCase().includes(needle))
    : rows;

  const tally = { 看多: 0, 分歧: 0, 看空: 0, 中性: 0 };
  for (const r of filtered) if (r.consensus in tally) tally[r.consensus] += 1;

  const mLink = (m, label) =>
    `<a href="${esc(href({ market: m, verdict: f.verdict, q: f.q }))}"${
      (f.market || null) === m ? ' class="on" aria-current="true"' : ""
    }>${label}</a>`;
  const vLink = (v, label) =>
    `<a href="${esc(href({ market: f.market, verdict: v, q: f.q }))}"${
      (f.verdict || null) === v ? ' class="on" aria-current="true"' : ""
    }>${label}</a>`;

  const body = `
<div class="page-head">
  <h1>AI 投委会</h1>
  <span class="tag">5 位风格迥异的大师评委 + 投资总监并行评审（基于 SEC XBRL 与东方财富真实财报）</span>
</div>

${renderWorkflowBar("council")}

<section class="card cc-ask" id="ccAsk">
  <div class="cc-ask-head">
    <b>临时点将 · 问 AI 投委会</b>
    <span class="cc-ask-quota" id="ccQuota">全站每日免费点将额度 15 次</span>
  </div>
  <form class="cc-ask-form" id="ccAskForm">
    <div class="cc-ask-wrap">
      <input id="ccAskIn" type="text" placeholder="输入美股代码、6 位 A 股代码或中文名（如 NVDA、贵州茅台、招商银行）" autocomplete="off" spellcheck="false" required>
      <div class="cc-suggest" id="ccSuggest" hidden></div>
    </div>
    <button type="submit" id="ccAskBtn">召唤 AI 投委会</button>
  </form>
  <div class="cc-ask-msg" id="ccAskMsg" role="status"></div>
</section>

<form class="cc-bar" method="get" action="/council">
  ${f.market ? `<input type="hidden" name="market" value="${esc(f.market)}">` : ""}
  ${f.verdict ? `<input type="hidden" name="verdict" value="${esc(f.verdict)}">` : ""}
  <div class="cc-seg" role="group" aria-label="市场">
    ${mLink(null, "全部市场")}${mLink("us", "美股")}${mLink("cn", "A股")}
  </div>
  <div class="cc-seg" role="group" aria-label="结论">
    ${vLink(null, "全部结论")}${vLink("看多", "看多")}${vLink("分歧", "多空分歧")}${vLink("看空", "看空")}${vLink("中性", "中性")}
  </div>
  <input type="search" name="q" class="cc-search" value="${esc(f.q || "")}" placeholder="搜代码或公司名…" aria-label="搜代码或公司名">
</form>

${
  filtered.length
    ? `<div class="cc-stats">
        <span>共 <b>${filtered.length}</b> 只焦点标的</span>
        <span>看多 <b>${tally.看多}</b></span>
        <span>多空分歧 <b>${tally.分歧}</b></span>
        <span>看空 <b>${tally.看空}</b></span>
        <span>中性 <b>${tally.中性}</b></span>
      </div>
      <section class="cc-grid" id="ccGrid">${filtered.map(renderCard).join("")}</section>`
    : `<section class="cc-grid" id="ccGrid"></section><div class="card cc-empty" id="ccEmpty">当前筛选下还没有 AI 投委会评审记录。可以在上方输入任意股票代码立刻召唤 5 位大师评审。</div>`
}

<footer class="disclaimer">
  <b>免责声明</b>
  <p>AI 投委会灵感来自开源项目 <code>virattt/ai-hedge-fund</code>，与本站原有 AI 评分并行独立运行。5 位投资流派评委与投资总监的观点均由 AI 依据公开财务数据（SEC EDGAR XBRL / 东方财富）与技术指标生成，仅供多角度研究参考，不构成任何投资建议。</p>
</footer>
<script src="/council.js?v=3" defer></script>`;

  return renderShell({
    active: "council",
    title: "AI 投委会",
    market: f.market === "cn" ? "cn" : "us",
    css: COUNCIL_CSS,
    body,
  });
}
