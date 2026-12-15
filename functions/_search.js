// GET /api/search?q=<query> — resolve Chinese A-share names/abbreviations
// (e.g. "茅台", "贵州茅台", "招商银行", "gzmt") as well as US tickers/company
// names into chartable symbols for Cmd+K and /council.
// Combines local D1 tables with keyless Tencent Smartbox (fast, Cloudflare-friendly)
// and Eastmoney Suggest fallback.
// Files prefixed with "_" are not routed by Cloudflare Pages.

const UA = { "User-Agent": "Mozilla/5.0 (rudystock search)" };

function decodeEscapes(s) {
  try {
    return JSON.parse('"' + s.replace(/\\/g, "\\").replace(/"/g, '\\"') + '"');
  } catch {
    return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }
}

// Parse Tencent Smartbox response:
//   v_hint="sh~600519~\u8d35\u5dde\u8305\u53f0~gzmt~GP-A^sz~000858~..."
export function parseTencentHint(text) {
  const m = /"([^"]*)"/.exec(String(text || ""));
  if (!m || !m[1]) return [];
  const raw = decodeEscapes(m[1]);
  const out = [];
  for (const row of raw.split("^")) {
    const [mkt, code, name, , kind] = row.split("~");
    if (!mkt || !code || !name) continue;
    const ex = mkt.toUpperCase();
    if ((ex === "SH" || ex === "SZ" || ex === "BJ") && /^\d{6}$/.test(code)) {
      if (kind && !/^GP/i.test(kind)) continue; // keep equities, drop indices/bonds
      out.push({ symbol: code, name: name.trim(), market: "cn", exchange: ex });
    }
  }
  return out;
}

// Parse Eastmoney Suggest JSON (type=14).
export function parseEastmoneySuggest(json) {
  const list = json?.QuotationCodeTable?.Data;
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const d of list) {
    const code = String(d.Code || "").trim();
    const name = String(d.Name || "").trim();
    if (!/^\d{6}$/.test(code) || !name) continue;
    if (d.Classify && d.Classify !== "AStock") continue;
    const ex = /^(92|4|8)/.test(code) ? "BJ" : /^[69]/.test(code) ? "SH" : "SZ";
    out.push({ symbol: code, name, market: "cn", exchange: ex });
  }
  return out;
}

async function fetchTencent(q) {
  try {
    const r = await fetch(
      `https://smartbox.gtimg.cn/s3/?v=2&t=gp&c=1&q=${encodeURIComponent(q)}`,
      { headers: UA, signal: AbortSignal.timeout(3000) }
    );
    return r.ok ? parseTencentHint(await r.text()) : [];
  } catch {
    return [];
  }
}

async function fetchEastmoney(q) {
  try {
    const r = await fetch(
      `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(q)}&type=14&count=8`,
      { headers: { ...UA, Referer: "https://quote.eastmoney.com/" }, signal: AbortSignal.timeout(3000) }
    );
    return r.ok ? parseEastmoneySuggest(await r.json()) : [];
  } catch {
    return [];
  }
}

async function searchD1(db, q) {
  if (!db) return [];
  const like = `%${q}%`;
  const upper = q.toUpperCase();
  const safeAll = async (sql, ...binds) => {
    try {
      const { results } = await db.prepare(sql).bind(...binds).all();
      return results || [];
    } catch {
      return [];
    }
  };
  const [cnCo, cnLb, usCo] = await Promise.all([
    safeAll(
      "SELECT code AS symbol, name, exchange FROM cn_companies WHERE code LIKE ? OR name LIKE ? LIMIT 8",
      like,
      like
    ),
    safeAll(
      "SELECT ticker AS symbol, company_name AS name FROM cn_leaderboard WHERE ticker LIKE ? OR company_name LIKE ? LIMIT 8",
      like,
      like
    ),
    safeAll(
      "SELECT ticker AS symbol, name FROM companies WHERE ticker IS NOT NULL AND (UPPER(ticker) LIKE ? OR UPPER(name) LIKE ?) LIMIT 6",
      `%${upper}%`,
      `%${upper}%`
    ),
  ]);
  const out = [];
  for (const r of cnCo) {
    if (r.symbol) out.push({ symbol: r.symbol, name: r.name || r.symbol, market: "cn", exchange: r.exchange || null });
  }
  for (const r of cnLb) {
    if (r.symbol) out.push({ symbol: r.symbol, name: r.name || r.symbol, market: "cn", exchange: null });
  }
  for (const r of usCo) {
    if (r.symbol) out.push({ symbol: String(r.symbol).toUpperCase(), name: r.name || r.symbol, market: "us", exchange: null });
  }
  return out;
}

function rankResults(items, q) {
  const lower = q.toLowerCase();
  const upper = q.toUpperCase();
  const score = (it) => {
    if (it.symbol === upper || it.name === q) return 0;
    if (it.name && it.name.toLowerCase().startsWith(lower)) return 1;
    if (it.symbol.startsWith(upper)) return 2;
    if (it.name && it.name.toLowerCase().includes(lower)) return 3;
    return 4;
  };
  const seen = new Set();
  const uniq = [];
  for (const it of items) {
    const key = `${it.market}:${it.symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(it);
  }
  uniq.sort((a, b) => score(a) - score(b));
  return uniq.slice(0, 8);
}

// Search D1 + live A-share directory (Tencent -> Eastmoney fallback).
export async function searchStocks(db, rawQ, deps = {}) {
  const q = String(rawQ || "").trim();
  if (!q || q.length > 40) return [];
  const tencent = deps.fetchTencent || fetchTencent;
  const eastmoney = deps.fetchEastmoney || fetchEastmoney;

  const [local, remote] = await Promise.all([searchD1(db, q), tencent(q)]);
  let extra = remote;
  if (!extra.length && (/[\u4e00-\u9fff]/.test(q) || /^\d{2,6}$/.test(q))) {
    extra = await eastmoney(q);
  }
  return rankResults([...extra, ...local], q);
}
