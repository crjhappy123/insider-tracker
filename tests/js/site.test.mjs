// Shared site plumbing: edge-cache keys, symbol parsing for the K-line API, and the
// /digest document against an empty database.  Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { parseSymbol } from "../../functions/_chart.js";
import { buildDigest } from "../../functions/_digest.js";
import { cacheKey, esc } from "../../functions/_shared.js";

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
