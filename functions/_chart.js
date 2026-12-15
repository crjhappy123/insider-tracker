// GET /api/chart?symbol=AAPL | 600519 — daily candles for the K-line panel
// (public/chart.js), plus what this site knows about the stock: its insider buys,
// its AI-leaderboard entry and the bloggers' calls on it.
//
// Candles come from two keyless sources with fallback: US tickers try Yahoo first,
// then 东方财富 (which lists US stocks under market 105/106/107); 6-digit A-share
// codes try 东方财富 first (前复权, the convention in Chinese apps), then Yahoo.
// Files prefixed with "_" are not routed by Cloudflare Pages.
import { plausible } from "./_query.js";
import { searchStocks } from "./_search.js";

const UA = { "User-Agent": "Mozilla/5.0 (rudystock chart)" };
const MAX_BARS = 400; // ~1.6 years of trading days: a year shown plus MA60 warm-up
const CALL_DAYS = 30; // blogger calls are kept 30 days anyway

// "NYSE:FLG" → FLG; 6 digits → A-share; else a US ticker, or null if not one.
export function parseSymbol(raw) {
  const s = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/^(NYSE|NASDAQ|AMEX|NYSEARCA|BATS|ARCA):/, "");
  if (/^\d{6}$/.test(s)) return { symbol: s, market: "cn" };
  if (/^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)) return { symbol: s, market: "us" };
  return null;
}

// 上交所 6xxxxx/9xxxxx; 北交所 4xxxxx/8xxxxx/92xxxx; everything else 深交所.
function cnExchange(code) {
  if (/^(92|4|8)/.test(code)) return "BJ";
  return /^[69]/.test(code) ? "SH" : "SZ";
}

const round = (v, d = 4) => Number(Number(v).toFixed(d));

async function getJson(url, headers = UA) {
  try {
    const r = await fetch(url, { headers });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function yahoo(symbol) {
  const d = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=2y&interval=1d`
  );
  const res = d && d.chart && d.chart.result && d.chart.result[0];
  if (!res || !res.timestamp) return null;
  const q = res.indicators.quote[0];
  const offset = res.meta.gmtoffset || 0;
  const bars = res.timestamp
    .map((t, i) => [
      new Date((t + offset) * 1000).toISOString().slice(0, 10),
      q.open[i], q.high[i], q.low[i], q.close[i], q.volume[i] || 0,
    ])
    .filter((b) => b.slice(1, 5).every((x) => x != null));
  if (!bars.length) return null;
  return {
    bars,
    name: res.meta.shortName || res.meta.longName || null,
    currency: res.meta.currency || null,
    source: "Yahoo Finance",
  };
}

async function eastmoney(secid) {
  const d = await getJson(
    "https://push2his.eastmoney.com/api/qt/stock/kline/get?klt=101&fqt=1&end=20500101" +
      `&lmt=${MAX_BARS}&fields1=f1,f2,f3&fields2=f51,f52,f53,f54,f55,f56&secid=${secid}`,
    { ...UA, Referer: "https://quote.eastmoney.com/" }
  );
  const data = d && d.data;
  if (!data || !data.klines || !data.klines.length) return null;
  // f51 date, f52 open, f53 close, f54 high, f55 low, f56 volume
  const bars = data.klines.map((line) => {
    const [date, o, c, h, l, v] = line.split(",");
    return [date, +o, +h, +l, +c, +v];
  });
  return { bars, name: data.name || null, currency: null, source: "东方财富" };
}

export async function fetchBars({ symbol, market }) {
  let got = null;
  if (market === "cn") {
    const ex = cnExchange(symbol);
    got =
      (await eastmoney(`${ex === "SH" ? 1 : 0}.${symbol}`)) ||
      (await yahoo(`${symbol}.${ex === "SH" ? "SS" : ex}`));
    if (got) got.currency = got.currency || "CNY";
  } else {
    got = await yahoo(symbol.replace(/\./g, "-"));
    for (const m of [105, 106, 107]) {
      if (got) break;
      got = await eastmoney(`${m}.${symbol.replace(/[.\-]/g, "_")}`);
    }
    if (got) got.currency = got.currency || "USD";
  }
  if (!got) return null;
  got.bars = got.bars
    .slice(-MAX_BARS)
    .map(([d, o, h, l, c, v]) => [d, round(o), round(h), round(l), round(c), Math.round(v)]);
  return got;
}

async function rows(db, sql, ...binds) {
  try {
    const { results } = await db.prepare(sql).bind(...binds).all();
    return results || [];
  } catch {
    return []; // table may not exist yet
  }
}

// What the site knows about the stock: insider buys (the retained window), its
// leaderboard entry (kept for a year) and bloggers' calls (last 30 days).
// "+published_at" sorts the few matches instead of walking ix_yt_published over
// every video; the date range then uses ix_yt_publish_date.
export async function queryEvents(db, { symbol, market }) {
  const cn = market === "cn";
  const [insider, board, videos, councilRows] = await Promise.all([
    rows(
      db,
      cn
        ? "SELECT change_date AS date, insider_name AS name, insider_title AS title, shares, price, value, company_name " +
            "FROM cn_transactions WHERE code = ? ORDER BY change_date"
        : "SELECT trade_date AS date, insider_name AS name, insider_title AS title, shares, price, value, company_name " +
            "FROM transactions WHERE ticker = ? AND " + plausible("transactions") + " ORDER BY trade_date",
      symbol
    ),
    rows(
      db,
      `SELECT first_added_date AS date, entry_price AS price, best_score AS score, best_rating AS rating, company_name ` +
        `FROM ${cn ? "cn_leaderboard" : "leaderboard"} WHERE ticker = ? LIMIT 1`,
      symbol
    ),
    rows(
      db,
      "SELECT channel_name, publish_date, video_id, stocks FROM yt_videos " +
        "WHERE stance IS NOT NULL AND stocks LIKE ? AND publish_date >= date('now', ?) ORDER BY +published_at",
      `%"${symbol}"%`,
      `-${CALL_DAYS} days`
    ),
    rows(
      db,
      "SELECT as_of_date, consensus, confidence, bull_count, bear_count, neutral_count, verdict, agents, company_name " +
        "FROM hf_council WHERE symbol = ? AND market = ? LIMIT 1",
      symbol,
      market
    ),
  ]);
  const calls = [];
  for (const v of videos) {
    let stocks = [];
    try {
      stocks = JSON.parse(v.stocks || "[]");
    } catch {
      continue;
    }
    for (const s of Array.isArray(stocks) ? stocks : []) {
      if (String(s.ticker || "").toUpperCase() !== symbol) continue;
      calls.push({
        date: v.publish_date,
        channel: v.channel_name,
        video_id: v.video_id,
        stance: s.stance || "中性",
        score: s.score ?? null,
        price_note: s.price_note || "",
        reason: s.reason || "",
        name: s.name || "",
      });
    }
  }
  let council = null;
  if (councilRows[0]) {
    const cr = councilRows[0];
    let agents = [];
    try {
      agents = JSON.parse(cr.agents || "[]");
    } catch {
      agents = [];
    }
    council = {
      date: cr.as_of_date,
      consensus: cr.consensus,
      confidence: cr.confidence,
      bull: cr.bull_count,
      bear: cr.bear_count,
      neutral: cr.neutral_count,
      verdict: cr.verdict || "",
      agents: Array.isArray(agents) ? agents : [],
    };
  }
  const strip = ({ company_name, ...r }) => r;
  return {
    insider: insider.map(strip),
    board: board[0] ? strip(board[0]) : null,
    calls,
    council,
    company:
      (insider[0] && insider[0].company_name) ||
      (board[0] && board[0].company_name) ||
      (councilRows[0] && councilRows[0].company_name) ||
      (calls[0] && calls[0].name) ||
      null,
  };
}

// 前复权 bars the A-share workflow stored (scraper/cn_kline.py), if fresh enough.
// 东方财富 doesn't answer Cloudflare, so for most A-share codes this is the only way
// to get adjusted prices; the live fetch below then falls back to unadjusted Yahoo.
const STORED_MAX_AGE_DAYS = 4; // the workflow runs twice a day; allow a long weekend

async function storedBars(db, symbol) {
  try {
    const row = await db.prepare("SELECT bars, updated_at FROM cn_kline WHERE code = ?").bind(symbol).first();
    if (!row || Date.now() - Date.parse(row.updated_at) > STORED_MAX_AGE_DAYS * 864e5) return null;
    const bars = JSON.parse(row.bars);
    return Array.isArray(bars) && bars.length
      ? { bars: bars.slice(-MAX_BARS), name: null, currency: "CNY", source: "东方财富" }
      : null;
  } catch {
    return null; // table may not exist yet
  }
}

const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ""));

export async function buildChart(db, sym) {
  const [bars, events] = await Promise.all([
    (async () => (sym.market === "cn" && (await storedBars(db, sym.symbol))) || fetchBars(sym))(),
    queryEvents(db, sym),
  ]);
  let name = (bars && bars.name) || events.company;
  if (sym.market === "cn") {
    if (hasCJK(events.company)) {
      name = events.company;
    } else if (!hasCJK(name)) {
      try {
        const hits = await searchStocks(db, sym.symbol);
        const exact = (hits || []).find((h) => h.symbol === sym.symbol && hasCJK(h.name));
        if (exact) name = exact.name;
      } catch {}
    }
  }
  return {
    symbol: sym.symbol,
    market: sym.market,
    exchange: sym.market === "cn" ? cnExchange(sym.symbol) : null,
    name,
    currency: bars ? bars.currency : null,
    source: bars ? bars.source : null,
    bars: bars ? bars.bars : [],
    insider: events.insider,
    board: events.board,
    calls: events.calls,
    council: events.council,
  };
}
