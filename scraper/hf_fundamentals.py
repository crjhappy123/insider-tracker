"""Deterministic financial fundamentals for the AI Hedge Fund Council.

Replaces the paid financialdatasets.ai dependency of virattt/ai-hedge-fund with
two free, keyless public data sources already used by this repo:

* US stocks: SEC EDGAR XBRL ``companyfacts`` (computes ROE, margins, YoY growth,
  FCF, leverage, liquidity, approximate P/E & P/B, and Piotroski F-Score 0-9).
* A-shares: 东方财富 datacenter ``RPT_LICO_FN_CPD`` (primary financial indicators)
  plus optional live P/E & P/B from ``push2`` when reachable.

All network calls tolerate failure and return whatever subset of metrics could
be computed, so a single missing XBRL tag or API hiccup never breaks the batch.
"""
from __future__ import annotations

from datetime import date

import requests

from scraper.cn_eastmoney import _DATACENTER, _HEADERS as CN_HEADERS, _get_json, secid
from scraper.edgar import _get as edgar_get

# US-GAAP / DEI concept priority lists for each financial line item.
_US_FLOW_CONCEPTS = {
    "revenue": [
        ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"),
        ("us-gaap", "Revenues"),
        ("us-gaap", "SalesRevenueNet"),
        ("us-gaap", "SalesRevenueGoodsNet"),
    ],
    "gross_profit": [("us-gaap", "GrossProfit")],
    "net_income": [
        ("us-gaap", "NetIncomeLoss"),
        ("us-gaap", "ProfitLoss"),
    ],
    "ocf": [
        ("us-gaap", "NetCashProvidedByUsedInOperatingActivities"),
        ("us-gaap", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"),
    ],
    "capex": [
        ("us-gaap", "PaymentsToAcquirePropertyPlantAndEquipment"),
        ("us-gaap", "PaymentsToAcquireProductiveAssets"),
    ],
}

_US_STOCK_CONCEPTS = {
    "total_assets": [("us-gaap", "Assets")],
    "equity": [
        ("us-gaap", "StockholdersEquity"),
        ("us-gaap", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    ],
    "long_term_debt": [
        ("us-gaap", "LongTermDebtNoncurrent"),
        ("us-gaap", "LongTermDebt"),
        ("us-gaap", "LongTermDebtAndCapitalLeaseObligations"),
    ],
    "current_assets": [("us-gaap", "AssetsCurrent")],
    "current_liabilities": [("us-gaap", "LiabilitiesCurrent")],
    "shares": [
        ("dei", "EntityCommonStockSharesOutstanding"),
        ("us-gaap", "CommonStockSharesOutstanding"),
        ("us-gaap", "WeightedAverageNumberOfDilutedSharesOutstanding"),
    ],
}

_ANNUAL_FORMS = {"10-K", "10-K/A", "20-F", "20-F/A", "40-F"}
_PERIODIC_FORMS = _ANNUAL_FORMS | {"10-Q", "10-Q/A"}

_ticker_cik_cache: dict[str, str] | None = None
_facts_cache: dict[str, dict] = {}


def _iso_days(start: str | None, end: str | None) -> int | None:
    if not start or not end:
        return None
    try:
        return (date.fromisoformat(end[:10]) - date.fromisoformat(start[:10])).days
    except ValueError:
        return None


def _round(v: float | None, digits: int = 2) -> float | None:
    if v is None:
        return None
    return round(float(v), digits)


def _annual_pair(entries: list[dict]) -> tuple[tuple[str, float] | None, tuple[str, float] | None]:
    """Return ((end, val), (prior_end, prior_val)) for full-year flow entries."""
    by_end: dict[str, tuple[str, float]] = {}
    for e in entries:
        val = e.get("val")
        end = e.get("end")
        if val is None or not end:
            continue
        days = _iso_days(e.get("start"), end)
        form = (e.get("form") or "").upper()
        fp = (e.get("fp") or "").upper()
        is_annual = (days is not None and 300 <= days <= 400) or (
            days is None and fp == "FY" and form in _ANNUAL_FORMS
        )
        if not is_annual:
            continue
        filed = str(e.get("filed") or "")
        prev = by_end.get(end)
        if prev is None or filed >= prev[0]:
            by_end[end] = (filed, float(val))
    if not by_end:
        return None, None
    dates = sorted(by_end, reverse=True)
    latest = (dates[0], by_end[dates[0]][1])
    prior = None
    for d in dates[1:]:
        gap = _iso_days(d, latest[0])
        if gap is not None and 280 <= gap <= 460:
            prior = (d, by_end[d][1])
            break
    return latest, prior


def _stock_pair(entries: list[dict]) -> tuple[tuple[str, float] | None, tuple[str, float] | None]:
    """Return ((end, val), (prior_year_end, val)) for point-in-time balance sheet items."""
    by_end: dict[str, tuple[str, float]] = {}
    for e in entries:
        val = e.get("val")
        end = e.get("end")
        if val is None or not end:
            continue
        form = (e.get("form") or "").upper()
        if form and form not in _PERIODIC_FORMS:
            continue
        filed = str(e.get("filed") or "")
        prev = by_end.get(end)
        if prev is None or filed >= prev[0]:
            by_end[end] = (filed, float(val))
    if not by_end:
        return None, None
    dates = sorted(by_end, reverse=True)
    latest = (dates[0], by_end[dates[0]][1])
    prior = None
    for d in dates[1:]:
        gap = _iso_days(d, latest[0])
        if gap is not None and 280 <= gap <= 460:
            prior = (d, by_end[d][1])
            break
    return latest, prior


def _extract_pair(facts: dict, concepts: list[tuple[str, str]], is_flow: bool):
    """Find the first concept in priority order with usable data."""
    picker = _annual_pair if is_flow else _stock_pair
    for taxonomy, concept in concepts:
        units = facts.get(taxonomy, {}).get(concept, {}).get("units", {})
        # Prefer USD for monetary concepts, shares for share counts.
        ordered = []
        for pref in ("USD", "shares"):
            if pref in units:
                ordered.append(units[pref])
        for k, v in units.items():
            if k not in ("USD", "shares"):
                ordered.append(v)
        for entries in ordered:
            latest, prior = picker(entries)
            if latest is not None:
                return latest, prior
    return None, None


def compute_piotroski(cur: dict[str, float | None], prev: dict[str, float | None]) -> tuple[int | None, int]:
    """Compute Piotroski F-Score (0-9) over available criteria.

    Returns (score, checks_evaluated). Returns (None, 0) if fewer than 4 checks
    can be evaluated.
    """
    checks: list[bool] = []
    ni, ni0 = cur.get("net_income"), prev.get("net_income")
    ta, ta0 = cur.get("total_assets"), prev.get("total_assets")
    ocf = cur.get("ocf")
    ltd, ltd0 = cur.get("long_term_debt"), prev.get("long_term_debt")
    ca, ca0 = cur.get("current_assets"), prev.get("current_assets")
    cl, cl0 = cur.get("current_liabilities"), prev.get("current_liabilities")
    sh, sh0 = cur.get("shares"), prev.get("shares")
    rev, rev0 = cur.get("revenue"), prev.get("revenue")
    gp, gp0 = cur.get("gross_profit"), prev.get("gross_profit")

    # Profitability (4)
    if ni is not None and ta and ta > 0:
        checks.append((ni / ta) > 0)
        if ni0 is not None and ta0 and ta0 > 0:
            checks.append((ni / ta) > (ni0 / ta0))
    if ocf is not None:
        checks.append(ocf > 0)
        if ni is not None:
            checks.append(ocf > ni)

    # Leverage, liquidity & dilution (3)
    if ltd is not None and ltd0 is not None and ta and ta > 0 and ta0 and ta0 > 0:
        checks.append((ltd / ta) <= (ltd0 / ta0))
    if ca is not None and cl and cl > 0 and ca0 is not None and cl0 and cl0 > 0:
        checks.append((ca / cl) > (ca0 / cl0))
    if sh is not None and sh0 is not None:
        checks.append(sh <= sh0 * 1.01)

    # Operating efficiency (2)
    if gp is not None and rev and rev > 0 and gp0 is not None and rev0 and rev0 > 0:
        checks.append((gp / rev) > (gp0 / rev0))
    if rev is not None and ta and ta > 0 and rev0 is not None and ta0 and ta0 > 0:
        checks.append((rev / ta) > (rev0 / ta0))

    if len(checks) < 4:
        return None, len(checks)
    return sum(1 for c in checks if c), len(checks)


def extract_us_metrics(facts: dict, market_cap: float | None = None) -> dict:
    """Compute a compact deterministic metrics dict from SEC XBRL ``facts``."""
    cur: dict[str, float | None] = {}
    prev: dict[str, float | None] = {}
    fiscal_end: str | None = None

    for key, concepts in _US_FLOW_CONCEPTS.items():
        latest, prior = _extract_pair(facts, concepts, is_flow=True)
        cur[key] = latest[1] if latest else None
        prev[key] = prior[1] if prior else None
        if latest and (fiscal_end is None or latest[0] > fiscal_end):
            fiscal_end = latest[0]

    for key, concepts in _US_STOCK_CONCEPTS.items():
        latest, prior = _extract_pair(facts, concepts, is_flow=False)
        cur[key] = latest[1] if latest else None
        prev[key] = prior[1] if prior else None

    rev, rev0 = cur.get("revenue"), prev.get("revenue")
    ni, ni0 = cur.get("net_income"), prev.get("net_income")
    gp = cur.get("gross_profit")
    ocf, capex = cur.get("ocf"), cur.get("capex")
    eq, ltd = cur.get("equity"), cur.get("long_term_debt")
    ca, cl = cur.get("current_assets"), cur.get("current_liabilities")

    fcf = (ocf - abs(capex)) if (ocf is not None and capex is not None) else ocf
    roe = (ni / eq * 100) if (ni is not None and eq and eq > 0) else None
    net_margin = (ni / rev * 100) if (ni is not None and rev and rev > 0) else None
    gross_margin = (gp / rev * 100) if (gp is not None and rev and rev > 0) else None
    rev_growth = ((rev / rev0 - 1) * 100) if (rev is not None and rev0 and rev0 > 0) else None
    ni_growth = ((ni - ni0) / abs(ni0) * 100) if (ni is not None and ni0 and ni0 != 0) else None
    d_to_e = (ltd / eq) if (ltd is not None and eq and eq > 0) else None
    curr_ratio = (ca / cl) if (ca is not None and cl and cl > 0) else None
    pe = (market_cap / ni) if (market_cap and ni and ni > 0) else None
    pb = (market_cap / eq) if (market_cap and eq and eq > 0) else None
    f_score, f_max = compute_piotroski(cur, prev)

    out = {
        "fiscal_end": fiscal_end,
        "revenue": _round(rev, 0),
        "net_income": _round(ni, 0),
        "fcf": _round(fcf, 0),
        "roe_pct": _round(roe, 1),
        "gross_margin_pct": _round(gross_margin, 1),
        "net_margin_pct": _round(net_margin, 1),
        "rev_growth_pct": _round(rev_growth, 1),
        "ni_growth_pct": _round(ni_growth, 1),
        "debt_to_equity": _round(d_to_e, 2),
        "current_ratio": _round(curr_ratio, 2),
        "pe_approx": _round(pe, 1),
        "pb_approx": _round(pb, 2),
        "piotroski_f_score": f_score,
        "f_score_max": f_max if f_score is not None else None,
    }
    return {k: v for k, v in out.items() if v is not None}


def resolve_us_cik(ticker: str) -> str | None:
    """Resolve a US ticker to its SEC CIK via SEC's free company_tickers.json."""
    global _ticker_cik_cache
    sym = ticker.strip().upper()
    if _ticker_cik_cache is None:
        _ticker_cik_cache = {}
        try:
            data = edgar_get("https://www.sec.gov/files/company_tickers.json").json()
            for item in data.values():
                t = str(item.get("ticker") or "").upper()
                cik = item.get("cik_str")
                if t and cik is not None:
                    _ticker_cik_cache[t] = f"{int(cik):010d}"
        except (requests.RequestException, ValueError, KeyError):
            pass
    return _ticker_cik_cache.get(sym)


def us_fundamentals(cik: str | None, market_cap: float | None = None) -> dict:
    """Fetch SEC XBRL companyfacts for ``cik`` and compute deterministic metrics."""
    if not cik:
        return {}
    key = str(int(cik))
    if key not in _facts_cache:
        try:
            _facts_cache[key] = (
                edgar_get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{int(cik):010d}.json")
                .json()
                .get("facts", {})
            )
        except (requests.RequestException, ValueError, KeyError):
            _facts_cache[key] = {}
    facts = _facts_cache[key]
    return extract_us_metrics(facts, market_cap=market_cap) if facts else {}


# ---------- A-share (东方财富) fundamentals ----------

def _num(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) else None


def _annualize_factor(report_date: str | None) -> float:
    """Rough annualization factor for Q1/H1/Q3 cumulative EPS -> full year."""
    mm = (report_date or "")[5:7]
    return {"03": 4.0, "06": 2.0, "09": 4.0 / 3.0}.get(mm, 1.0)


def extract_cn_metrics(
    records: list[dict],
    last_price: float | None = None,
    quote: dict | None = None,
) -> dict:
    """Build deterministic A-share metrics from Eastmoney RPT_LICO_FN_CPD rows + quote."""
    rec = records[0] if records else {}
    q = quote or {}
    report_date = str(rec.get("REPORTDATE") or "")[:10] or None

    eps = _num(rec.get("BASIC_EPS"))
    bps = _num(rec.get("BPS"))
    roe = _num(rec.get("WEIGHTAVG_ROE"))
    gross_margin = _num(rec.get("XSMLL"))
    rev_growth = _num(rec.get("YSTZ"))
    ni_growth = _num(rec.get("SJLTZ"))
    revenue = _num(rec.get("TOTAL_OPERATE_INCOME"))
    net_income = _num(rec.get("PARENT_NETPROFIT"))
    net_margin = (net_income / revenue * 100) if (net_income is not None and revenue and revenue > 0) else None

    # Prefer live quote P/E & P/B if reachable; else approximate from price & EPS/BPS.
    pe = _num(q.get("pe_ttm"))
    if pe is None and last_price and eps and eps > 0:
        pe = last_price / (eps * _annualize_factor(report_date))
    pb = _num(q.get("pb"))
    if pb is None and last_price and bps and bps > 0:
        pb = last_price / bps

    out = {
        "fiscal_end": report_date,
        "revenue": _round(revenue, 0),
        "net_income": _round(net_income, 0),
        "roe_pct": _round(roe, 1),
        "gross_margin_pct": _round(gross_margin, 1),
        "net_margin_pct": _round(net_margin, 1),
        "rev_growth_pct": _round(rev_growth, 1),
        "ni_growth_pct": _round(ni_growth, 1),
        "debt_ratio_pct": _round(_num(q.get("debt_ratio_pct")), 1),
        "pe_approx": _round(pe, 1),
        "pb_approx": _round(pb, 2),
    }
    return {k: v for k, v in out.items() if v is not None}


def _cn_live_quote_metrics(code: str, exchange: str | None) -> dict:
    """Best-effort live P/E, P/B, debt ratio from push2; returns {} quickly on failure."""
    try:
        resp = requests.get(
            "https://push2.eastmoney.com/api/qt/stock/get",
            params={
                "secid": secid(code, exchange),
                # f162 动态/TTM PE(×100), f167 PB(×100), f188 资产负债率
                "fields": "f162,f167,f188",
            },
            headers=CN_HEADERS,
            timeout=6,
        )
        resp.raise_for_status()
        d = (resp.json() or {}).get("data") or {}
    except (requests.RequestException, ValueError):
        return {}
    out = {}
    if isinstance(d.get("f162"), (int, float)) and d["f162"] > 0:
        out["pe_ttm"] = d["f162"] / 100.0
    if isinstance(d.get("f167"), (int, float)) and d["f167"] > 0:
        out["pb"] = d["f167"] / 100.0
    if isinstance(d.get("f188"), (int, float)) and d["f188"] >= 0:
        out["debt_ratio_pct"] = float(d["f188"])
    return out


def cn_fundamentals(code: str, exchange: str | None = None, last_price: float | None = None) -> dict:
    """Fetch A-share financial summary from Eastmoney datacenter (+ optional live quote)."""
    if not code:
        return {}
    payload = _get_json(
        _DATACENTER,
        {
            "reportName": "RPT_LICO_FN_CPD",
            "columns": "SECURITY_CODE,REPORTDATE,BASIC_EPS,BPS,WEIGHTAVG_ROE,TOTAL_OPERATE_INCOME,YSTZ,PARENT_NETPROFIT,SJLTZ,XSMLL",
            "pageNumber": 1,
            "pageSize": 4,
            "sortColumns": "REPORTDATE",
            "sortTypes": -1,
            "filter": f'(SECURITY_CODE="{code}")',
            "source": "WEB",
            "client": "WEB",
        },
        tries=3,
    )
    records = ((payload or {}).get("result") or {}).get("data") or []
    quote = _cn_live_quote_metrics(code, exchange)
    return extract_cn_metrics(records, last_price=last_price, quote=quote)
