// 博主汇总 page logic (functions/_yt.js): filters, stock aggregation, the
// recommendation board and the heat-map treemap.  Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { aggregate, buildBoard, parseFilters, parseStocks, squarify, weekStart } from "../../functions/_yt.js";

const video = (channel, date, stocks) => ({
  channel_name: channel,
  publish_date: date,
  stocks: JSON.stringify(stocks),
});
const call = (ticker, stance, score) => ({ ticker, name: ticker, stance, score, reason: "r" });

test("parseFilters accepts only ISO dates and the week range", () => {
  const f = (qs) => parseFilters(new URL(`https://x/yt?${qs}`));
  assert.equal(f("date=2026-11-17").date, "2026-11-17");
  assert.equal(f("date=bogus").date, null);
  assert.equal(f("date=2026-11-17%27--").date, null);
  assert.equal(f("range=w").range, "w");
  assert.equal(f("range=x").range, "d");
  assert.equal(f("q=%20nvda%20").q, "nvda");
});

test("weekStart is six days earlier, across a month boundary", () => {
  assert.equal(weekStart("2026-12-03"), "2026-11-27");
});

test("aggregate counts each creator once per stock, with their newest call", () => {
  // Rows arrive newest first, as the query returns them.
  const rows = [
    video("A", "2026-11-17", [call("NVDA", "看多", 90)]),
    video("B", "2026-11-17", [call("NVDA", "看空", 20), call("TSLA", "中性", 50)]),
    video("A", "2026-11-16", [call("NVDA", "看空", 10)]), // older, ignored for A
  ];
  const [nvda, tsla] = aggregate(rows);
  assert.equal(nvda.label, "NVDA");
  assert.equal(nvda.calls.length, 2);
  assert.deepEqual([nvda.bull, nvda.bear, nvda.flat], [1, 1, 0]);
  assert.equal(nvda.avgScore, 55);
  assert.equal(tsla.flat, 1);
});

test("aggregate survives bad JSON and unnamed stocks", () => {
  const rows = [{ channel_name: "A", publish_date: "2026-11-17", stocks: "{not json" },
    video("B", "2026-11-17", [{ ticker: "", name: "", stance: "看多" }])];
  assert.deepEqual(aggregate(rows), []);
});

test("buildBoard splits by majority and leaves neutral-only stocks off", () => {
  const stocks = aggregate([
    video("A", "2026-11-17", [call("UP", "看多"), call("DOWN", "看空"), call("TIE", "看多"), call("MEH", "中性")]),
    video("B", "2026-11-17", [call("TIE", "看空")]),
  ]);
  const board = buildBoard(stocks);
  assert.deepEqual(board.bull.map((s) => s.label), ["UP"]);
  assert.deepEqual(board.bear.map((s) => s.label), ["DOWN"]);
  assert.deepEqual(board.split.map((s) => s.label), ["TIE"]);
});

test("squarify tiles the whole box with one rect per weight", () => {
  const weights = [5, 3, 3, 2, 1, 1, 1];
  const rects = squarify(weights, 160, 100);
  assert.equal(rects.length, weights.length);
  const area = rects.reduce((a, r) => a + r.w * r.h, 0);
  assert.ok(Math.abs(area - 160 * 100) < 1e-6);
  for (const r of rects) {
    assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= 160 + 1e-6 && r.y + r.h <= 100 + 1e-6);
  }
  // Areas stay proportional to the weights.
  assert.ok(Math.abs(rects[0].w * rects[0].h - (5 / 16) * 16000) < 1e-6);
});

test("squarify of nothing is nothing", () => {
  assert.deepEqual(squarify([], 10, 10), []);
});

test("parseStocks merges a stock listed twice in one video", () => {
  const raw = JSON.stringify([
    { ticker: "XLK", stance: "看多", score: 70, price_note: "定投300", reason: "持续定投" },
    { ticker: "xlk", stance: "看多", score: 70, price_note: "150加仓", reason: "小加仓" },
    { ticker: "NVDA", stance: "看多", score: 80 },
  ]);
  const stocks = parseStocks(raw);
  assert.deepEqual(stocks.map((s) => s.ticker), ["XLK", "NVDA"]);
  assert.equal(stocks[0].price_note, "定投300；150加仓");
  assert.equal(stocks[0].reason, "持续定投；小加仓");
});

test("parseStocks fixes a mistyped code only when the name says so", () => {
  const fixed = parseStocks(JSON.stringify([{ ticker: "ANTH", name: "Anthropic" }, { ticker: "ANT", name: "Anthropic" }]));
  assert.deepEqual(fixed.map((s) => s.ticker), ["ANT"]);
  assert.equal(parseStocks(JSON.stringify([{ ticker: "ANTH", name: "Anthera" }]))[0].ticker, "ANTH");
  assert.deepEqual(parseStocks("{not json"), []);
});

test("heat map leaves tiles too small for a readable label blank", async () => {
  const { renderHeatPage } = await import("../../functions/_yt.js");
  // 40 stocks, the first called by 12 creators and the tail by one each.
  const videos = [];
  for (let c = 0; c < 12; c++) {
    const stocks = [];
    for (let i = 0; i < 40; i++) if (i < 12 - c || c === 0) stocks.push(call(`T${i}WWW`, "看多", 70));
    videos.push(video(`C${c}`, "2026-11-17", stocks));
  }
  const html = renderHeatPage({ f: { range: "w" }, dates: ["2026-11-17"], sel: "2026-11-17", start: "2026-11-11", videos });
  const sizes = [...html.matchAll(/class="ht-tk" style="font-size:(\d+)px"/g)].map((m) => Number(m[1]));
  const tiles = (html.match(/class="ht[ "]/g) || []).length;
  assert.ok(sizes.length > 0 && sizes.every((px) => px >= 10), "labels stay at 10px or more");
  assert.ok(sizes.length < tiles, "the smallest tiles carry no label");
});
