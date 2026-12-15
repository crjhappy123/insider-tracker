// Parallel AI Hedge Fund Council page & badges (functions/_council.js).
// Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { councilBadge, loadCouncilMap, parseFilters, queryCouncil, renderCouncilPage } from "../../functions/_council.js";
import {
  cleanCouncil,
  computeTechnicals,
  deriveConsensus,
  handleCouncilPost,
  handleQuotaGet,
} from "../../functions/_council_live.js";
import { parseEastmoneySuggest, parseTencentHint, searchStocks } from "../../functions/_search.js";
import { cacheKey } from "../../functions/_shared.js";

test("council parseFilters validates market and verdict params", () => {
  const f = (qs) => parseFilters(new URL(`https://x/council?${qs}`));
  assert.deepEqual(f("market=us&verdict=看多&q=%20nvda%20"), { market: "us", verdict: "看多", q: "nvda" });
  assert.deepEqual(f("market=hk&verdict=bogus"), { market: null, verdict: null, q: null });
});

test("cacheKey preserves council market and verdict params", () => {
  const url = cacheKey(new Request("https://x/council?verdict=分歧&market=cn&utm=1")).url;
  assert.equal(url, "https://x/council?market=cn&verdict=%E5%88%86%E6%AD%A7");
});

test("councilBadge renders compact vote tag and returns empty when missing", () => {
  assert.equal(councilBadge(null, "NVDA"), "");
  const html = councilBadge(
    { consensus: "看多", confidence: 82, bull_count: 4, bear_count: 1, neutral_count: 0 },
    "NVDA"
  );
  assert.match(html, /class="hf-tag bull"/);
  assert.match(html, />4多1空<\/a>/);
  assert.match(html, /href="\/council\?q=NVDA"/);
});

test("loadCouncilMap survives a missing hf_council table", async () => {
  const broken = { prepare: () => ({ bind: () => ({ all: async () => { throw new Error("no such table"); } }) }) };
  assert.deepEqual(await loadCouncilMap(broken, "us"), {});
});

test("renderCouncilPage renders council cards, hard metrics, and persona debate safely", () => {
  const rows = [
    {
      symbol: "NVDA",
      market: "us",
      company_name: "NVIDIA <Corp>",
      as_of_date: "2026-12-13",
      consensus: "分歧",
      confidence: 68,
      bull_count: 3,
      bear_count: 2,
      neutral_count: 0,
      verdict: "基本面强劲但估值存在分歧。",
      agents: JSON.stringify([
        { id: "buffett", name: "沃伦·巴菲特", role: "护城河", signal: "看多", confidence: 88, reasoning: "高 ROE" },
        { id: "burry", name: "迈克尔·伯里", role: "逆向排雷", signal: "看空", confidence: 72, reasoning: "周期高点" },
      ]),
      metrics: JSON.stringify({ piotroski_f_score: 8, f_score_max: 9, roe_pct: 62.4, pe_approx: 38.5 }),
      model: "gemini-3.7-flash",
    },
  ];
  const html = renderCouncilPage(rows, { market: null, verdict: null, q: null });
  assert.match(html, /<h1>AI 投委会<\/h1>/);
  assert.match(html, /NVIDIA &lt;Corp&gt;/);
  assert.match(html, /F-Score <b>8\/9<\/b>/);
  assert.match(html, /巴菲特 <em>看多88<\/em>/);
  assert.match(html, /伯里 <em>看空72<\/em>/);
  assert.match(html, /基本面强劲但估值存在分歧/);
});

test("live council deriveConsensus, cleanCouncil, and computeTechnicals", () => {
  assert.equal(deriveConsensus(4, 1, 0), "看多");
  assert.equal(deriveConsensus(1, 3, 1), "看空");
  assert.equal(deriveConsensus(2, 2, 1), "分歧");
  assert.equal(deriveConsensus(0, 0, 5), "中性");

  const cleaned = cleanCouncil({
    agents: [
      { id: "buffett", signal: "看多", confidence: 86, reasoning: "高 ROE" },
      { id: "graham", signal: "看多", confidence: 72, reasoning: "低 PE" },
      { id: "lynch", signal: "看多", confidence: 80, reasoning: "成长匹配" },
      { id: "burry", signal: "看空", confidence: 65, reasoning: "周期高点" },
    ],
    pm_confidence: 76,
    pm_verdict: "多数看多，留意周期风险。",
  });
  assert.equal(cleaned.consensus, "看多");
  assert.equal(cleaned.bull_count, 3);
  assert.equal(cleaned.bear_count, 1);
  assert.equal(cleaned.neutral_count, 1);
  assert.equal(cleaned.agents.length, 5);

  const bars = Array.from({ length: 65 }, (_, i) => [`2026-01-${String((i % 28) + 1).padStart(2, "0")}`, 100, 102, 99, 100 + i, 1000]);
  const tech = computeTechnicals(bars);
  assert.equal(tech.last, 164);
  assert.equal(tech.pct_from_52w_high, 0);
  assert.ok(tech.ret_3m_pct > 0);
});

test("handleCouncilPost enforces daily quota, serves same-day cache, and upserts reviews", async () => {
  const store = { rows: {}, usage: {} };
  const fakeDb = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => ((binds = b), stmt),
        async first() {
          if (sql.includes("FROM hf_council WHERE")) return store.rows[`${binds[0]}:${binds[1]}`] || null;
          if (sql.includes("FROM hf_council_usage")) {
            const c = store.usage[binds[0]];
            return c != null ? { count: c } : null;
          }
          return null;
        },
        async run() {
          if (sql.startsWith("INSERT INTO hf_council_usage")) {
            const [day, lim] = binds;
            const cur = store.usage[day] || 0;
            if (cur >= lim) return { meta: { changes: 0 } };
            store.usage[day] = cur + 1;
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("UPDATE hf_council_usage")) {
            const [day] = binds;
            store.usage[day] = Math.max(0, (store.usage[day] || 0) - 1);
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("INSERT INTO hf_council ")) {
            const [symbol, market, company_name, as_of_date, consensus, confidence, bull_count, bear_count, neutral_count, verdict, agents, metrics, model] = binds;
            store.rows[`${symbol}:${market}`] = {
              symbol, market, company_name, as_of_date, consensus, confidence,
              bull_count, bear_count, neutral_count, verdict, agents, metrics, model,
            };
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };

  const now = new Date("2026-12-15T02:00:00Z");
  const env = { DB: fakeDb, GEMINI_API_KEY: "test-key", HF_DAILY_LIMIT: "1" };
  const req = (body) =>
    new Request("https://x/api/council", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  // Invalid symbol rejected when search returns nothing
  assert.equal(
    (await handleCouncilPost(req({ symbol: "无效股票" }), env, { now, searchStocks: async () => [] })).status,
    400
  );

  // First live request succeeds and consumes the 1 daily slot
  let geminiCalls = 0;
  const deps = {
    now,
    loadChart: async () => ({ name: "Palantir", bars: [], insider: [] }),
    loadFundamentals: async () => ({ fund: { roe_pct: 18.2 }, companyName: "Palantir", marketCap: 1e11 }),
    callGemini: async () => {
      geminiCalls += 1;
      return {
        model: "gemini-3.7-flash",
        raw: {
          agents: [
            { id: "buffett", signal: "看多", confidence: 80, reasoning: "粘性强" },
            { id: "graham", signal: "看空", confidence: 75, reasoning: "估值偏贵" },
            { id: "lynch", signal: "看多", confidence: 85, reasoning: "高成长" },
            { id: "burry", signal: "看空", confidence: 70, reasoning: "泡沫风险" },
            { id: "technical", signal: "看多", confidence: 78, reasoning: "趋势强劲" },
          ],
          pm_confidence: 64,
          pm_verdict: "成长与估值存在明显分歧。",
        },
      };
    },
  };

  const r1 = await handleCouncilPost(req({ symbol: "pltr" }), env, deps);
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.cached, false);
  assert.equal(j1.row.consensus, "分歧");
  assert.equal(j1.remaining, 0);
  assert.equal(geminiCalls, 1);

  // Asking the same stock again today hits same-day cache without spending quota
  const r2 = await handleCouncilPost(req({ symbol: "PLTR" }), env, deps);
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).cached, true);
  assert.equal(geminiCalls, 1);

  // Asking a DIFFERENT stock after quota is exhausted returns 429
  const r3 = await handleCouncilPost(req({ symbol: "AAPL" }), env, deps);
  assert.equal(r3.status, 429);

  // GET /api/council reflects 0 remaining
  const q = await (await handleQuotaGet(env, now)).json();
  assert.deepEqual({ limit: q.limit, used: q.used, remaining: q.remaining }, { limit: 1, used: 1, remaining: 0 });
});

test("parseTencentHint and parseEastmoneySuggest extract A-share Chinese names cleanly", async () => {
  const hint = 'v_hint="sh~600519~\\u8d35\\u5dde\\u8305\\u53f0~gzmt~GP-A^sh~000001~\\u4e0a\\u8bc1\\u6307\\u6570~szzs~ZS"';
  assert.deepEqual(parseTencentHint(hint), [
    { symbol: "600519", name: "贵州茅台", market: "cn", exchange: "SH" },
  ]);

  const em = {
    QuotationCodeTable: {
      Data: [
        { Code: "600036", Name: "招商银行", Classify: "AStock" },
        { Code: "000300", Name: "沪深300", Classify: "Index" },
      ],
    },
  };
  assert.deepEqual(parseEastmoneySuggest(em), [
    { symbol: "600036", name: "招商银行", market: "cn", exchange: "SH" },
  ]);

  const res = await searchStocks(null, "茅台", {
    fetchTencent: async () => [{ symbol: "600519", name: "贵州茅台", market: "cn", exchange: "SH" }],
    fetchEastmoney: async () => [],
  });
  assert.equal(res[0].symbol, "600519");
  assert.equal(res[0].name, "贵州茅台");
});

test("handleCouncilPost resolves Chinese A-share name to 6-digit code", async () => {
  const store = { rows: {}, usage: {} };
  const fakeDb = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => ((binds = b), stmt),
        async first() {
          if (sql.includes("FROM hf_council WHERE")) return store.rows[`${binds[0]}:${binds[1]}`] || null;
          if (sql.includes("FROM hf_council_usage")) return { count: store.usage[binds[0]] || 0 };
          return null;
        },
        async run() {
          if (sql.startsWith("INSERT INTO hf_council_usage")) {
            store.usage[binds[0]] = (store.usage[binds[0]] || 0) + 1;
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
  const req = new Request("https://x/api/council", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ symbol: "贵州茅台" }),
  });
  const resp = await handleCouncilPost(
    req,
    { DB: fakeDb, GEMINI_API_KEY: "test-key" },
    {
      now: new Date("2026-12-15T02:00:00Z"),
      searchStocks: async () => [{ symbol: "600519", name: "贵州茅台", market: "cn" }],
      loadChart: async () => ({ name: "KWEICHOW MOUTAI CO LTD", bars: [], insider: [] }),
      loadFundamentals: async () => ({ fund: { roe_pct: 32.1 }, companyName: null, marketCap: 1.8e12 }),
      callGemini: async () => ({
        model: "gemini-3.7-flash",
        raw: {
          agents: [
            { id: "buffett", signal: "看多", confidence: 90, reasoning: "顶级消费护城河" },
            { id: "graham", signal: "看多", confidence: 72, reasoning: "估值回落至合理区间" },
            { id: "lynch", signal: "看多", confidence: 76, reasoning: "稳健增长" },
            { id: "burry", signal: "中性", confidence: 55, reasoning: "留意白酒周期" },
            { id: "technical", signal: "中性", confidence: 50, reasoning: "震荡筑底" },
          ],
          pm_confidence: 78,
          pm_verdict: "护城河与现金流获多数认可。",
        },
      }),
    }
  );
  assert.equal(resp.status, 200);
  const j = await resp.json();
  assert.equal(j.row.symbol, "600519");
  assert.equal(j.row.market, "cn");
  assert.equal(j.row.company_name, "贵州茅台");
});

test("queryCouncil self-heals A-share rows stored with English names", async () => {
  const updates = [];
  const fakeDb = {
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => ((binds = b), stmt),
        async all() {
          return {
            results: [
              { symbol: "603883", market: "cn", company_name: "LBX PHARMACY CHAIN JOINT STOCK" },
              { symbol: "NVDA", market: "us", company_name: "NVIDIA" },
            ],
          };
        },
        async run() {
          updates.push({ sql, binds });
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
  const rows = await queryCouncil(fakeDb, {}, {
    searchStocks: async () => [{ symbol: "603883", name: "老百姓", market: "cn" }],
  });
  assert.equal(rows[0].company_name, "老百姓");
  assert.equal(rows[1].company_name, "NVIDIA");
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].binds, ["老百姓", "603883"]);
});
