// On-demand edge runner for the AI Hedge Fund Council (POST /api/council).
// Lets any visitor ask the 5-persona + PM council about any US ticker or 6-digit
// A-share code right from /council or the K-line drawer (~5–10s), backed by a
// global D1 daily quota (default 15/day) to protect free-tier Gemini spend.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { buildChart, parseSymbol } from "./_chart.js";
import { searchStocks } from "./_search.js";

const DEFAULT_DAILY_LIMIT = 15;
const FALLBACK_MODELS = [
  "gemini-3.7-flash",
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
  "gemini-flash-latest",
];
const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent";
const SEC_UA = { "User-Agent": "rudystock-council contact@rudystock.com" };
const EM_UA = { "User-Agent": "Mozilla/5.0 (rudystock council)", Referer: "https://data.eastmoney.com/" };
const SIGNALS = new Set(["看多", "看空", "中性"]);

export const AGENTS = [
  ["buffett", "沃伦·巴菲特", "护城河与长期复利"],
  ["graham", "本杰明·格雷厄姆", "深度价值与安全边际"],
  ["lynch", "彼得·林奇", "GARP 成长与赔率"],
  ["burry", "迈克尔·伯里", "逆向风控与排雷"],
  ["technical", "量化技术分析师", "趋势与动量买点"],
];
const AGENT_META = Object.fromEntries(AGENTS.map(([id, name, role]) => [id, { name, role }]));

const CREATE_COUNCIL =
  "CREATE TABLE IF NOT EXISTS hf_council (" +
  "symbol TEXT NOT NULL, market TEXT NOT NULL, company_name TEXT, as_of_date TEXT NOT NULL, " +
  "consensus TEXT NOT NULL, confidence INTEGER NOT NULL, bull_count INTEGER NOT NULL DEFAULT 0, " +
  "bear_count INTEGER NOT NULL DEFAULT 0, neutral_count INTEGER NOT NULL DEFAULT 0, " +
  "verdict TEXT, agents TEXT NOT NULL, metrics TEXT, model TEXT, " +
  "created_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (symbol, market))";

const CREATE_USAGE =
  "CREATE TABLE IF NOT EXISTS hf_council_usage (" +
  "day TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0)";

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    agents: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          signal: { type: "STRING" },
          confidence: { type: "INTEGER" },
          reasoning: { type: "STRING" },
        },
        required: ["id", "signal", "confidence", "reasoning"],
      },
    },
    pm_confidence: { type: "INTEGER" },
    pm_verdict: { type: "STRING" },
  },
  required: ["agents", "pm_confidence", "pm_verdict"],
};

const INSTRUCTIONS =
  "你正在主持一场华尔街级别的「AI 投委会」评审（灵感来自 ai-hedge-fund）。" +
  "请严格依据提供的真实财务指标（`fundamentals`）、技术指标（`technicals`）与内部人买入数据（`insider`），" +
  "用简体中文分别扮演以下 5 位风格迥异的评委独立表态，再由投资总监（PM）做最终裁决。\n" +
  "重要纪律：\n" +
  "1. 必须体现真实流派分歧，严禁 5 位评委异口同声说车轱辘话！\n" +
  "2. 只能引用已给出的数字或你确信的公开事实；缺失指标直接说明，不要编造财报数字。\n" +
  "3. 每位评委的 `signal` 必须恰好是 看多 / 看空 / 中性 三者之一；`confidence` 为 0-100 整数；" +
  "`reasoning` 用 1-2 句犀利具体的中文说明该流派核心依据（60-110 字）。\n\n" +
  "5 位评委的 `id` 与评审视角（必须全部返回）：\n" +
  "- `buffett` 沃伦·巴菲特：只看商业护城河、长期高 ROE、自由现金流与盈利可预测性；平庸生意或周期股不给高分。\n" +
  "- `graham` 本杰明·格雷厄姆：只看估值安全边际（PE/PB）、资产负债表稳健度、流动比率与 Piotroski F-Score；贵的一律警惕。\n" +
  "- `lynch` 彼得·林奇：看营收/利润增速与估值是否匹配（GARP / PEG 思维）、成长弹性与业务可理解性。\n" +
  "- `burry` 迈克尔·伯里：专职逆向风控与排雷！刻意寻找高杠杆、现金流背离、周期见顶、估值泡沫或价值陷阱；宁严勿宽。\n" +
  "- `technical` 量化技术分析师：只看均线（MA50/MA200）、52 周区间位置、1M/3M 动量，判断当下是否为高胜率趋势/左侧买点。\n\n" +
  "最后由投资总监给出：\n" +
  "- `pm_confidence`：0-100 整数，代表综合 5 位评委分歧与内部人真金白银买入信号后的综合把握度（分歧越大把握度越低）。\n" +
  "- `pm_verdict`：1-2 句简练中文裁决，点出核心共识、最大分歧以及内部人买入是否构成催化（不超过 120 字）。仅供参考，非投资建议。";

const jsonResp = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const round = (v, d = 2) => (v == null || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(d)));
const clampInt = (v, fallback = 50) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
};

export function deriveConsensus(bull, bear, neutral) {
  if (bull >= 3 && bear <= 1) return "看多";
  if (bear >= 3 && bull <= 1) return "看空";
  if ((bull >= 2 && bear >= 1) || (bear >= 2 && bull >= 1) || (bull === 1 && bear === 1)) return "分歧";
  return "中性";
}

export function cleanCouncil(raw) {
  const byId = {};
  for (const a of (raw && Array.isArray(raw.agents) ? raw.agents : [])) {
    if (!a || typeof a !== "object") continue;
    const id = String(a.id || "").trim().toLowerCase();
    if (!AGENT_META[id] || byId[id]) continue;
    byId[id] = {
      id,
      name: AGENT_META[id].name,
      role: AGENT_META[id].role,
      signal: SIGNALS.has(a.signal) ? a.signal : "中性",
      confidence: clampInt(a.confidence, 50),
      reasoning: String(a.reasoning || "").trim(),
    };
  }
  const agents = AGENTS.map(
    ([id, name, role]) =>
      byId[id] || { id, name, role, signal: "中性", confidence: 50, reasoning: "" }
  );
  const bull = agents.filter((a) => a.signal === "看多").length;
  const bear = agents.filter((a) => a.signal === "看空").length;
  const neutral = agents.length - bull - bear;
  return {
    consensus: deriveConsensus(bull, bear, neutral),
    confidence: clampInt(raw && raw.pm_confidence, 50),
    bull_count: bull,
    bear_count: bear,
    neutral_count: neutral,
    verdict: String((raw && raw.pm_verdict) || "").trim(),
    agents,
  };
}

export function computeTechnicals(bars) {
  if (!Array.isArray(bars) || bars.length < 30) return null;
  const closes = bars.map((b) => Number(b[4])).filter((x) => Number.isFinite(x) && x > 0);
  if (closes.length < 30) return null;
  const last = closes[closes.length - 1];
  const win = closes.slice(-250);
  const hi = Math.max(...win);
  const lo = Math.min(...win);
  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  return {
    last: round(last, 2),
    ma50: round(mean(closes.slice(-50)), 2),
    ma200: closes.length >= 200 ? round(mean(closes.slice(-200)), 2) : null,
    pct_from_52w_high: round((last / hi - 1) * 100, 1),
    pct_from_52w_low: round((last / lo - 1) * 100, 1),
    ret_1m_pct: closes.length >= 21 ? round((last / closes[closes.length - 21] - 1) * 100, 1) : null,
    ret_3m_pct: closes.length >= 63 ? round((last / closes[closes.length - 63] - 1) * 100, 1) : null,
  };
}

// ---------- Best-effort live fundamentals (zero paid APIs) ----------

async function fetchJson(url, headers, timeoutMs = 4500, maxBytes = 12 * 1024 * 1024) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const len = Number(r.headers.get("content-length") || 0);
    if (len > maxBytes) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function resolveUsCik(db, ticker) {
  try {
    const row = await db
      .prepare("SELECT cik, name, market_cap FROM companies WHERE ticker = ? LIMIT 1")
      .bind(ticker)
      .first();
    if (row && row.cik) return row;
  } catch {}
  // Fallback: SEC's free company_tickers.json (edge-cached 24h when caches is available).
  let data = null;
  try {
    const req = new Request("https://www.sec.gov/files/company_tickers.json");
    const cached = typeof caches !== "undefined" && caches.default ? await caches.default.match(req) : null;
    if (cached) {
      data = await cached.json();
    } else {
      const r = await fetch(req, { headers: SEC_UA, signal: AbortSignal.timeout(4500) });
      if (r.ok) {
        if (typeof caches !== "undefined" && caches.default) {
          const put = new Response(r.clone().body, {
            headers: { "content-type": "application/json", "cache-control": "public, max-age=86400" },
          });
          await caches.default.put(req, put);
        }
        data = await r.json();
      }
    }
  } catch {}
  if (data && typeof data === "object") {
    for (const item of Object.values(data)) {
      if (String(item.ticker || "").toUpperCase() === ticker) {
        return {
          cik: String(item.cik_str).padStart(10, "0"),
          name: item.title || null,
          market_cap: null,
        };
      }
    }
  }
  return null;
}

function latestUsConcept(facts, concepts, isFlow) {
  const daysBetween = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) : null);
  for (const [tax, concept] of concepts) {
    const units = facts?.[tax]?.[concept]?.units || {};
    const entries = units.USD || units.shares || Object.values(units)[0];
    if (!Array.isArray(entries)) continue;
    const byEnd = new Map();
    for (const e of entries) {
      if (e.val == null || !e.end) continue;
      if (isFlow) {
        const d = daysBetween(e.start, e.end);
        const isAnn = (d != null && d >= 300 && d <= 400) || (d == null && e.fp === "FY");
        if (!isAnn) continue;
      }
      const prev = byEnd.get(e.end);
      if (!prev || String(e.filed || "") >= prev.filed) byEnd.set(e.end, { filed: String(e.filed || ""), val: Number(e.val) });
    }
    if (!byEnd.size) continue;
    const dates = [...byEnd.keys()].sort().reverse();
    const latest = { end: dates[0], val: byEnd.get(dates[0]).val };
    let prior = null;
    for (const d of dates.slice(1)) {
      const gap = daysBetween(d, latest.end);
      if (gap != null && gap >= 280 && gap <= 460) {
        prior = { end: d, val: byEnd.get(d).val };
        break;
      }
    }
    return { latest, prior };
  }
  return { latest: null, prior: null };
}

async function fetchUsFundamentals(db, ticker, lastPrice) {
  const info = await resolveUsCik(db, ticker);
  if (!info || !info.cik) return { fund: {}, companyName: null, marketCap: null };
  const cik10 = String(parseInt(info.cik, 10)).padStart(10, "0");
  const json = await fetchJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`, SEC_UA, 4500, 10 * 1024 * 1024);
  const facts = json && json.facts;
  if (!facts) return { fund: {}, companyName: info.name, marketCap: info.market_cap };

  const rev = latestUsConcept(facts, [["us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"], ["us-gaap", "Revenues"], ["us-gaap", "SalesRevenueNet"]], true);
  const gp = latestUsConcept(facts, [["us-gaap", "GrossProfit"]], true);
  const ni = latestUsConcept(facts, [["us-gaap", "NetIncomeLoss"], ["us-gaap", "ProfitLoss"]], true);
  const ocf = latestUsConcept(facts, [["us-gaap", "NetCashProvidedByUsedInOperatingActivities"]], true);
  const capex = latestUsConcept(facts, [["us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"]], true);
  const eq = latestUsConcept(facts, [["us-gaap", "StockholdersEquity"]], false);
  const ltd = latestUsConcept(facts, [["us-gaap", "LongTermDebtNoncurrent"], ["us-gaap", "LongTermDebt"]], false);
  const ca = latestUsConcept(facts, [["us-gaap", "AssetsCurrent"]], false);
  const cl = latestUsConcept(facts, [["us-gaap", "LiabilitiesCurrent"]], false);
  const sh = latestUsConcept(facts, [["dei", "EntityCommonStockSharesOutstanding"], ["us-gaap", "CommonStockSharesOutstanding"]], false);

  const mcap = info.market_cap || (sh.latest && lastPrice ? sh.latest.val * lastPrice : null);
  const r0 = rev.latest?.val, r1 = rev.prior?.val;
  const n0 = ni.latest?.val, n1 = ni.prior?.val;
  const e0 = eq.latest?.val;
  const fcf = ocf.latest ? ocf.latest.val - Math.abs(capex.latest?.val || 0) : null;

  const raw = {
    fiscal_end: rev.latest?.end || ni.latest?.end || null,
    roe_pct: n0 != null && e0 > 0 ? round((n0 / e0) * 100, 1) : null,
    gross_margin_pct: gp.latest && r0 > 0 ? round((gp.latest.val / r0) * 100, 1) : null,
    net_margin_pct: n0 != null && r0 > 0 ? round((n0 / r0) * 100, 1) : null,
    rev_growth_pct: r0 != null && r1 > 0 ? round((r0 / r1 - 1) * 100, 1) : null,
    ni_growth_pct: n0 != null && n1 ? round(((n0 - n1) / Math.abs(n1)) * 100, 1) : null,
    fcf: fcf != null ? round(fcf, 0) : null,
    debt_to_equity: ltd.latest && e0 > 0 ? round(ltd.latest.val / e0, 2) : null,
    current_ratio: ca.latest && cl.latest?.val > 0 ? round(ca.latest.val / cl.latest.val, 2) : null,
    pe_approx: mcap && n0 > 0 ? round(mcap / n0, 1) : null,
    pb_approx: mcap && e0 > 0 ? round(mcap / e0, 2) : null,
  };
  const fund = Object.fromEntries(Object.entries(raw).filter(([, v]) => v != null));
  return { fund, companyName: info.name, marketCap: mcap };
}

async function fetchCnFundamentals(db, code, lastPrice) {
  let companyName = null;
  let marketCap = null;
  let px = lastPrice;
  try {
    const row = await db
      .prepare("SELECT name, last_price, market_cap FROM cn_companies WHERE code = ? LIMIT 1")
      .bind(code)
      .first();
    if (row) {
      companyName = row.name || null;
      marketCap = row.market_cap || null;
      if (px == null) px = row.last_price;
    }
  } catch {}
  const url =
    "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_LICO_FN_CPD" +
    "&columns=SECURITY_CODE,SECURITY_NAME_ABBR,REPORTDATE,BASIC_EPS,BPS,WEIGHTAVG_ROE,TOTAL_OPERATE_INCOME,YSTZ,PARENT_NETPROFIT,SJLTZ,XSMLL" +
    `&pageNumber=1&pageSize=2&sortColumns=REPORTDATE&sortTypes=-1&filter=(SECURITY_CODE%3D%22${code}%22)&source=WEB&client=WEB`;
  const payload = await fetchJson(url, EM_UA, 4000);
  const rec = payload?.result?.data?.[0];
  if (!rec) return { fund: {}, companyName, marketCap };
  if (!companyName && rec.SECURITY_NAME_ABBR) companyName = rec.SECURITY_NAME_ABBR;
  const rd = String(rec.REPORTDATE || "").slice(0, 10) || null;
  const ann = { "03": 4, "06": 2, "09": 4 / 3 }[(rd || "").slice(5, 7)] || 1;
  const eps = typeof rec.BASIC_EPS === "number" ? rec.BASIC_EPS : null;
  const bps = typeof rec.BPS === "number" ? rec.BPS : null;
  const rev = typeof rec.TOTAL_OPERATE_INCOME === "number" ? rec.TOTAL_OPERATE_INCOME : null;
  const ni = typeof rec.PARENT_NETPROFIT === "number" ? rec.PARENT_NETPROFIT : null;
  const raw = {
    fiscal_end: rd,
    roe_pct: typeof rec.WEIGHTAVG_ROE === "number" ? round(rec.WEIGHTAVG_ROE, 1) : null,
    gross_margin_pct: typeof rec.XSMLL === "number" ? round(rec.XSMLL, 1) : null,
    net_margin_pct: ni != null && rev > 0 ? round((ni / rev) * 100, 1) : null,
    rev_growth_pct: typeof rec.YSTZ === "number" ? round(rec.YSTZ, 1) : null,
    ni_growth_pct: typeof rec.SJLTZ === "number" ? round(rec.SJLTZ, 1) : null,
    pe_approx: px && eps > 0 ? round(px / (eps * ann), 1) : null,
    pb_approx: px && bps > 0 ? round(px / bps, 2) : null,
  };
  const fund = Object.fromEntries(Object.entries(raw).filter(([, v]) => v != null));
  return { fund, companyName, marketCap };
}

// ---------- Gemini call (header auth, fallback models) ----------

export async function callGeminiCouncil(dossier, env) {
  const apiKey = String((env && env.GEMINI_API_KEY) || "").trim();
  if (!apiKey) throw new Error("NO_API_KEY");
  const primary = (env && env.GEMINI_MODEL) || FALLBACK_MODELS[0];
  const models = [...new Set([primary, ...FALLBACK_MODELS])];
  const body = {
    contents: [
      {
        parts: [
          {
            text: INSTRUCTIONS + "\n\n待评审标的资料 (JSON):\n" + JSON.stringify(dossier),
          },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
      temperature: 0.35,
    },
  };

  let lastStatus = 0;
  for (const model of models) {
    try {
      const resp = await fetch(GEMINI_ENDPOINT.replace("{model}", model), {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(25000),
      });
      lastStatus = resp.status;
      if (resp.status === 429 || resp.status === 500 || resp.status === 503 || resp.status === 404) {
        continue;
      }
      if (!resp.ok) continue;
      const data = await resp.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) continue;
      return { raw: JSON.parse(text), model };
    } catch {
      continue;
    }
  }
  throw new Error(`GEMINI_FAILED_${lastStatus}`);
}

// ---------- D1 Quota & Handler ----------

export function dailyLimitOf(env) {
  const n = Number(env && env.HF_DAILY_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_DAILY_LIMIT;
}

export async function readUsage(db, day) {
  try {
    const row = await db.prepare("SELECT count FROM hf_council_usage WHERE day = ?").bind(day).first();
    return row ? Number(row.count) || 0 : 0;
  } catch {
    return 0;
  }
}

export async function handleQuotaGet(env, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const limit = dailyLimitOf(env);
  const used = await readUsage(env.DB, day);
  return jsonResp({ day, limit, used, remaining: Math.max(0, limit - used) });
}

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ""));

async function pickCompanyName(sym, { resolvedName, companyName, chartName, db, searcher }) {
  if (sym.market !== "cn") {
    return chartName || companyName || resolvedName || sym.symbol;
  }
  for (const cand of [resolvedName, companyName, chartName]) {
    if (hasCJK(cand)) return cand.trim();
  }
  try {
    const hits = await searcher(db, sym.symbol);
    const exact = (hits || []).find((h) => h.symbol === sym.symbol && hasCJK(h.name));
    if (exact) return exact.name.trim();
    const any = (hits || []).find((h) => hasCJK(h.name));
    if (any) return any.name.trim();
  } catch {}
  return companyName || resolvedName || chartName || sym.symbol;
}

export async function handleCouncilPost(request, env, deps = {}) {
  const now = deps.now || new Date();
  const day = now.toISOString().slice(0, 10);
  const limit = dailyLimitOf(env);
  const db = env.DB;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ error: "请求格式不对" }, 400);
  }
  const rawInput = String((body && body.symbol) || "").trim();
  let sym = parseSymbol(rawInput);
  let resolvedName = null;
  if (!sym && rawInput) {
    const searcher = deps.searchStocks || searchStocks;
    const hits = await searcher(db, rawInput);
    if (hits && hits.length) {
      sym = { symbol: hits[0].symbol, market: hits[0].market };
      resolvedName = hits[0].name || null;
    }
  }
  if (!sym) {
    return jsonResp({ error: "未找到对应股票，请输入美股代码（如 NVDA）、6 位 A 股代码或中文名（如 贵州茅台）" }, 400);
  }

  // If already reviewed today, return immediately without spending Gemini or daily quota.
  try {
    const existing = await db
      .prepare("SELECT * FROM hf_council WHERE symbol = ? AND market = ? LIMIT 1")
      .bind(sym.symbol, sym.market)
      .first();
    if (existing && existing.as_of_date === day) {
      const used = await readUsage(db, day);
      let agents = [];
      try {
        agents = JSON.parse(existing.agents || "[]");
      } catch {}
      return jsonResp({
        ok: true,
        cached: true,
        day,
        limit,
        remaining: Math.max(0, limit - used),
        row: existing,
        council: {
          date: existing.as_of_date,
          consensus: existing.consensus,
          confidence: existing.confidence,
          bull: existing.bull_count,
          bear: existing.bear_count,
          neutral: existing.neutral_count,
          verdict: existing.verdict || "",
          agents,
        },
      });
    }
  } catch {
    // Table may not exist yet; created below.
  }

  if (!String((env && env.GEMINI_API_KEY) || "").trim()) {
    return jsonResp(
      { error: "尚未在 Cloudflare Pages 后台配置 GEMINI_API_KEY，请在 Pages → Settings → Environment variables 中添加后重试。" },
      503
    );
  }

  // Ensure tables exist and atomically reserve 1 daily quota slot.
  await db.prepare(CREATE_COUNCIL).run();
  await db.prepare(CREATE_USAGE).run();
  const reserve = await db
    .prepare(
      "INSERT INTO hf_council_usage (day, count) VALUES (?, 1) " +
        "ON CONFLICT(day) DO UPDATE SET count = count + 1 WHERE count < ?"
    )
    .bind(day, limit)
    .run();
  const changed = reserve?.meta?.changes ?? 1;
  if (changed === 0) {
    return jsonResp(
      { error: `今日全站额外点将额度（${limit} 次）已用完，明日 UTC 00:00 自动重置。`, remaining: 0, limit },
      429
    );
  }

  try {
    const chartLoader = deps.loadChart || buildChart;
    const chart = await chartLoader(db, sym);
    const tech = computeTechnicals(chart && chart.bars);
    const lastPrice = tech ? tech.last : null;

    const fundLoader =
      deps.loadFundamentals ||
      (sym.market === "cn"
        ? () => fetchCnFundamentals(db, sym.symbol, lastPrice)
        : () => fetchUsFundamentals(db, sym.symbol, lastPrice));
    const { fund, companyName, marketCap } = await fundLoader();

    const searcher = deps.searchStocks || searchStocks;
    const name = await pickCompanyName(sym, {
      resolvedName,
      companyName,
      chartName: chart && chart.name,
      db,
      searcher,
    });
    const insiderRows = (chart && chart.insider) || [];
    const insiderSummary = insiderRows.length
      ? {
          buy_count: insiderRows.length,
          total_value: Math.round(insiderRows.reduce((a, r) => a + (Number(r.value) || 0), 0)),
          latest_date: insiderRows[insiderRows.length - 1].date,
        }
      : "近期无本站内部人买入记录";

    const metrics = { ...(fund || {}) };
    if (tech) {
      for (const k of ["last", "ma50", "ma200", "pct_from_52w_high", "ret_1m_pct", "ret_3m_pct"]) {
        if (tech[k] != null) metrics[k] = tech[k];
      }
    }

    const dossier = {
      symbol: sym.symbol,
      market: sym.market === "cn" ? "A股" : "美股",
      company_name: name,
      market_cap: marketCap,
      fundamentals: Object.keys(fund || {}).length ? fund : "财报接口暂缺",
      technicals: tech || "技术指标暂缺",
      insider: insiderSummary,
    };

    const geminiCaller = deps.callGemini || callGeminiCouncil;
    const { raw, model } = await geminiCaller(dossier, env);
    const cleaned = cleanCouncil(raw);
    const agentsJson = JSON.stringify(cleaned.agents);
    const metricsJson = JSON.stringify(metrics);

    await db
      .prepare(
        "INSERT INTO hf_council " +
          "(symbol, market, company_name, as_of_date, consensus, confidence, bull_count, bear_count, neutral_count, verdict, agents, metrics, model, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(symbol, market) DO UPDATE SET " +
          "company_name = excluded.company_name, as_of_date = excluded.as_of_date, consensus = excluded.consensus, " +
          "confidence = excluded.confidence, bull_count = excluded.bull_count, bear_count = excluded.bear_count, " +
          "neutral_count = excluded.neutral_count, verdict = excluded.verdict, agents = excluded.agents, " +
          "metrics = excluded.metrics, model = excluded.model, created_at = excluded.created_at"
      )
      .bind(
        sym.symbol,
        sym.market,
        name,
        day,
        cleaned.consensus,
        cleaned.confidence,
        cleaned.bull_count,
        cleaned.bear_count,
        cleaned.neutral_count,
        cleaned.verdict,
        agentsJson,
        metricsJson,
        model,
        now.toISOString()
      )
      .run();

    const used = await readUsage(db, day);
    const row = {
      symbol: sym.symbol,
      market: sym.market,
      company_name: name,
      as_of_date: day,
      consensus: cleaned.consensus,
      confidence: cleaned.confidence,
      bull_count: cleaned.bull_count,
      bear_count: cleaned.bear_count,
      neutral_count: cleaned.neutral_count,
      verdict: cleaned.verdict,
      agents: agentsJson,
      metrics: metricsJson,
      model,
    };
    return jsonResp({
      ok: true,
      cached: false,
      day,
      limit,
      remaining: Math.max(0, limit - used),
      row,
      council: {
        date: day,
        consensus: cleaned.consensus,
        confidence: cleaned.confidence,
        bull: cleaned.bull_count,
        bear: cleaned.bear_count,
        neutral: cleaned.neutral_count,
        verdict: cleaned.verdict,
        agents: cleaned.agents,
      },
    });
  } catch (err) {
    // Refund the reserved slot if upstream failed.
    try {
      await db
        .prepare("UPDATE hf_council_usage SET count = MAX(0, count - 1) WHERE day = ?")
        .bind(day)
        .run();
    } catch {}
    const code = String((err && err.message) || "");
    return jsonResp(
      { error: `AI 投委会暂时繁忙或模型响应异常（${code || "timeout"}），请稍后再试（本次未扣额度）。` },
      502
    );
  }
}
