// The owner's 1–5 star ratings: who may write, what is accepted, what is stored.
// Run: node --test tests/js
import assert from "node:assert/strict";
import test from "node:test";

import { handleWrite, loadRatings, tokenMatches } from "../../functions/_ratings.js";

const TOKEN = "a-long-enough-owner-secret-1234";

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

const req = (body, token = TOKEN) =>
  new Request("https://x/api/ratings", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

test("tokenMatches needs the exact secret", () => {
  assert.equal(tokenMatches(TOKEN, TOKEN), true);
  assert.equal(tokenMatches(TOKEN.slice(0, -1), TOKEN), false);
  assert.equal(tokenMatches(TOKEN + "x", TOKEN), false);
  assert.equal(tokenMatches("", ""), false);
  assert.equal(tokenMatches(undefined, TOKEN), false);
});

test("writes are refused without a configured, long enough OWNER_TOKEN", async () => {
  const db = fakeDb();
  assert.equal((await handleWrite(req({ symbol: "NVDA", stars: 4 }), { DB: db })).status, 503);
  assert.equal((await handleWrite(req({ symbol: "NVDA", stars: 4 }, "short"), { DB: db, OWNER_TOKEN: "short" })).status, 503);
  assert.equal(db.runs.length, 0);
});

test("a wrong or missing token gets 401 and writes nothing", async () => {
  const db = fakeDb();
  const env = { DB: db, OWNER_TOKEN: TOKEN };
  assert.equal((await handleWrite(req({ symbol: "NVDA", stars: 4 }, "wrong-token-wrong-token-xx"), env)).status, 401);
  assert.equal((await handleWrite(req({ symbol: "NVDA", stars: 4 }, null), env)).status, 401);
  assert.equal(db.runs.length, 0);
});

test("verify only checks the token", async () => {
  const db = fakeDb();
  const res = await handleWrite(req({ action: "verify" }), { DB: db, OWNER_TOKEN: TOKEN });
  assert.equal(res.status, 200);
  assert.equal(db.runs.length, 0);
});

test("a rating is upserted by normalized symbol, and null clears it", async () => {
  const db = fakeDb();
  const env = { DB: db, OWNER_TOKEN: TOKEN };
  const now = new Date("2026-12-05T03:00:00Z");
  const set = await handleWrite(req({ symbol: "nyse:flg", stars: 4 }), env, now);
  assert.deepEqual(await set.json(), { ok: true, symbol: "FLG", stars: 4, updated_at: "2026-12-05" });
  assert.match(db.runs[1].sql, /ON CONFLICT\(symbol\) DO UPDATE/);
  assert.deepEqual(db.runs[1].binds, ["FLG", 4, "2026-12-05"]);

  const cleared = await handleWrite(req({ symbol: "600519", stars: null }), env, now);
  assert.equal(cleared.status, 200);
  assert.match(db.runs[3].sql, /^DELETE FROM owner_ratings/);
  assert.deepEqual(db.runs[3].binds, ["600519"]);
});

test("out-of-range stars and junk symbols are rejected", async () => {
  const env = { DB: fakeDb(), OWNER_TOKEN: TOKEN };
  for (const stars of [0, 6, 3.5, "x"]) {
    assert.equal((await handleWrite(req({ symbol: "NVDA", stars }), env)).status, 400, String(stars));
  }
  assert.equal((await handleWrite(req({ symbol: "英伟达", stars: 3 }), env)).status, 400);
  assert.equal(env.DB.runs.length, 0);
});

test("loadRatings maps rows by symbol and survives a missing table", async () => {
  const rows = [{ symbol: "NVDA", stars: 5, updated_at: "2026-12-05" }];
  assert.deepEqual(await loadRatings(fakeDb(rows)), { NVDA: { stars: 5, updated_at: "2026-12-05" } });
  const broken = { prepare: () => ({ all: async () => { throw new Error("no such table: owner_ratings"); } }) };
  assert.deepEqual(await loadRatings(broken), {});
});
