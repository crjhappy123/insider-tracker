// 博主汇总 page logic (functions/_yt.js): filters, stock aggregation, the
// recommendation board and the heat-map treemap.  Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { aggregate, buildBoard, parseFilters, squarify, weekStart } from "../../functions/_yt.js";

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
