// Parallel AI Hedge Fund Council page & badges (functions/_council.js).
// Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { councilBadge, loadCouncilMap, parseFilters, renderCouncilPage } from "../../functions/_council.js";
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
