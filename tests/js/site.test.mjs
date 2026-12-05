// Shared site plumbing: edge-cache keys, symbol parsing for the K-line API, and the
// /digest document against an empty database.  Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { parseSymbol } from "../../functions/_chart.js";
import { buildDigest } from "../../functions/_digest.js";
import { cacheKey, commentGist, esc, parseFilters, renderReport, watchDb } from "../../functions/_shared.js";
import { queryTickerRollup } from "../../functions/_query.js";

test("cacheKey keeps known params in a fixed order and drops the rest", () => {
  const key = (url) => cacheKey(new Request(url)).url;
  assert.equal(key("https://x/yt?q=nvda&date=2026-11-17&utm=1&_=9"), "https://x/yt?date=2026-11-17&q=nvda");
  assert.equal(key("https://x/yt?date=2026-11-17&q=nvda"), "https://x/yt?date=2026-11-17&q=nvda");
  assert.equal(key("https://x/cn?ticker=&limit=50"), "https://x/cn?limit=50");
  assert.equal(key("https://x/api/chart?symbol=AAPL&t=123"), "https://x/api/chart?symbol=AAPL");
  assert.equal(key("https://x/?anything=1"), "https://x/");
});

test("esc escapes HTML metacharacters", () => {
  assert.equal(esc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(esc(null), "");
});

test("parseSymbol tells markets apart and rejects junk", () => {
  assert.deepEqual(parseSymbol("aapl"), { symbol: "AAPL", market: "us" });
  assert.deepEqual(parseSymbol("NYSE:FLG"), { symbol: "FLG", market: "us" });
  assert.deepEqual(parseSymbol(" BRK.B "), { symbol: "BRK.B", market: "us" });
  assert.deepEqual(parseSymbol("600519"), { symbol: "600519", market: "cn" });
  for (const bad of ["", "英伟达", "12345", "AAPL; DROP", "TOOLONGTICKER1"]) {
    assert.equal(parseSymbol(bad), null, bad);
  }
});

// A D1 stand-in where every table is empty.
const emptyDb = {
  prepare() {
    const stmt = {
      bind: () => stmt,
      all: async () => ({ results: [] }),
      first: async () => null,
    };
    return stmt;
  },
};

test("buildDigest renders every section even with no data", async () => {
  const md = await buildDigest(emptyDb, "https://www.rudystock.com");
  assert.match(md, /^# RudyStock 数据摘要/);
  assert.match(md, /## 1-2\. 博主观点\n（暂无数据）/);
  assert.match(md, /## 3\. 美股 Insider 买入（暂无数据）/);
  assert.match(md, /## 4\. A股 Insider 增持（暂无数据）/);
  assert.match(md, /网页：https:\/\/www\.rudystock\.com\/cn/);
  assert.match(md, /不构成投资建议/);
});

test("commentGist picks the first point of the verdict section", () => {
  const c = "【基本面】\n• 现金充足\n\n【总结】\n• 基本面脆弱。• 风险在现金流。";
  assert.equal(commentGist(c), "基本面脆弱。");
  assert.equal(commentGist("• 只有一点"), "只有一点");
  assert.equal(commentGist(null), "");
});

test("renderReport lists one collapsible line per pick and escapes text", () => {
  const html = renderReport({
    title: "AI 今日点评",
    date: "2026-11-27",
    summary: "<b>摘要</b>",
    picks: [{ ticker: "IESC", name: "IES", score: 78, comment: "【总结】\n• 稳健" }],
    foot: "仅供参考",
  });
  assert.match(html, /<details class="pick"><summary>/);
  assert.match(html, /<span class="pick-gist">稳健<\/span>/);
  assert.match(html, /&lt;b&gt;摘要/);
  assert.equal(renderReport({ title: "x", picks: [] }), "");
});

test("watchDb flags a failed query and still rejects", async () => {
  const ok = { prepare: () => ({ bind() { return this; }, all: async () => ({ results: [1] }), first: async () => 1 }) };
  const bad = { prepare: () => ({ bind() { return this; }, all: async () => { throw new Error("D1 limit"); } }) };
  const s1 = { failed: false };
  assert.deepEqual(await watchDb(ok, s1).prepare("x").bind(1).all(), { results: [1] });
  assert.equal(s1.failed, false);
  const s2 = { failed: false };
  await assert.rejects(watchDb(bad, s2).prepare("x").all(), /D1 limit/);
  assert.equal(s2.failed, true);
});

test("US rollup takes each company's best AI comment from one window query", async () => {
  const seen = [];
  const db = {
    prepare(sql) {
      seen.push(sql);
      const results = sql.includes("GROUP BY")
        ? [{ issuer_cik: "1", ai_score: 74 }, { issuer_cik: "2", ai_score: null }]
        : [{ issuer_cik: "1", rating: "强", comment: "best" }, { issuer_cik: "1", rating: "弱", comment: "lower" }];
      const stmt = { bind: () => stmt, all: async () => ({ results }) };
      return stmt;
    },
  };
  const rows = await queryTickerRollup(db, parseFilters(new URL("https://x/")));
  assert.equal(seen.length, 2);
  assert.ok(seen.every((sql) => !sql.includes("t2.")), "no per-company correlated subquery");
  assert.ok(seen.every((sql) => sql.includes("+t.market_cap")), "market-cap test kept off its index");
  assert.deepEqual([rows[0].ai_rating, rows[0].ai_comment], ["强", "best"]);
  assert.equal(rows[1].ai_comment, null);
});
