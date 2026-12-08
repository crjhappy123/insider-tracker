// The owner's 1–5 star ratings: what is accepted and what is stored.
// Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { handleWrite, loadRatings } from "../../functions/_ratings.js";

// A D1 stand-in that records each statement with its bound values.
function fakeDb(rows = []) {
  const runs = [];
  return {
    runs,
    prepare(sql) {
      let binds = [];
      const stmt = {
        bind: (...b) => ((binds = b), stmt),
        run: async () => (runs.push({ sql, binds }), {}),
        all: async () => ({ results: rows }),
      };
      return stmt;
    },
  };
}

const req = (body) =>
  new Request("https://x/api/ratings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("a rating is upserted by normalized symbol, and null clears it", async () => {
  const db = fakeDb();
  const now = new Date("2026-12-05T03:00:00Z");
  const set = await handleWrite(req({ symbol: "nyse:flg", stars: 4 }), { DB: db }, now);
  assert.deepEqual(await set.json(), { ok: true, symbol: "FLG", stars: 4, updated_at: "2026-12-05" });
  assert.match(db.runs[0].sql, /^CREATE TABLE IF NOT EXISTS owner_ratings/);
  assert.match(db.runs[1].sql, /ON CONFLICT\(symbol\) DO UPDATE/);
  assert.deepEqual(db.runs[1].binds, ["FLG", 4, "2026-12-05"]);

  const cleared = await handleWrite(req({ symbol: "600519", stars: null }), { DB: db }, now);
  assert.equal(cleared.status, 200);
  assert.match(db.runs[3].sql, /^DELETE FROM owner_ratings/);
  assert.deepEqual(db.runs[3].binds, ["600519"]);
});

test("out-of-range stars, junk symbols and bad JSON are rejected", async () => {
  const env = { DB: fakeDb() };
  for (const stars of [0, 6, 3.5, "x"]) {
    assert.equal((await handleWrite(req({ symbol: "NVDA", stars }), env)).status, 400, String(stars));
  }
  assert.equal((await handleWrite(req({ symbol: "英伟达", stars: 3 }), env)).status, 400);
  assert.equal((await handleWrite(req("{not json"), env)).status, 400);
  assert.equal(env.DB.runs.length, 0);
});

test("loadRatings maps rows by symbol and survives a missing table", async () => {
  const rows = [{ symbol: "NVDA", stars: 5, updated_at: "2026-12-05" }];
  assert.deepEqual(await loadRatings(fakeDb(rows)), { NVDA: { stars: 5, updated_at: "2026-12-05" } });
  const broken = { prepare: () => ({ all: async () => { throw new Error("no such table: owner_ratings"); } }) };
  assert.deepEqual(await loadRatings(broken), {});
});
