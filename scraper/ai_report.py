"""Generate an AI daily report + per-transaction scores with Google Gemini.

Runs in the pipeline (never per web request). It takes every open-market BUY from
the last AI_LOOKBACK_DAYS that has no score yet, asks Gemini for a conviction score +
comment per pick and a short buy-opinion report for the freshest day, and stores both.

Requires GEMINI_API_KEY. If unset, generate() is a no-op (pipeline still succeeds).
Model is configurable via GEMINI_MODEL (default gemini-3.6-flash).

    python -m scraper.ai_report 2026-09-02      # unscored buys filed 08-27..09-02
    python -m scraper.ai_report 2026-09-02 1    # …only that filing day
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import date, datetime, timedelta

import requests
from dateutil import parser as dateparser
from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.db import SessionLocal, init_db
from app.models import AiScore, Company, DailyReport, Transaction
from scraper.sanity import plausible_clause
from scraper.technicals import get_technicals

API_KEY = os.environ.get("GEMINI_API_KEY")
# `or` (not a default arg) so an empty env value from CI falls back too.
MODEL = os.environ.get("GEMINI_MODEL") or "gemini-3.7-flash"
# Try these in order when the primary model is overloaded (503). Gemini models
# get transiently overloaded, so falling back keeps the daily report flowing.
FALLBACK_MODELS = [
    "gemini-3.7-flash",
    "gemini-3.1-flash-lite",
    "gemini-3.6-flash",
    "gemini-flash-latest",
]
# Score every open-market purchase (code P) in a company at/above this market cap.
# $1B matches the / page's MIN_DISPLAY_MKTCAP, so everything the page shows gets a
# score (a higher floor left visible rows unscored forever, as /cn once did).
MIN_SCORE_MKTCAP = float(os.environ.get("AI_MIN_MARKET_CAP") or 1_000_000_000)  # $1B
MAX_PICKS = int(os.environ.get("AI_MAX_PICKS") or 60)  # hard cap to bound cost
# Filing days back to look for still-unscored buys: a run that failed (Gemini outage,
# quota) or a company whose market cap only became known later would otherwise
# never be scored. 7 matches the page's window.
LOOKBACK_DAYS = int(os.environ.get("AI_LOOKBACK_DAYS") or 7)
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "report": {"type": "STRING"},
        "picks": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "score": {"type": "INTEGER"},
                    "rating": {"type": "STRING"},
                    # Four separate analysis sections, each a bullet list.
                    "fundamental": {"type": "STRING"},
                    "technical": {"type": "STRING"},
                    "capital": {"type": "STRING"},
                    "summary": {"type": "STRING"},
                },
                "required": [
                    "id", "score", "rating",
                    "fundamental", "technical", "capital", "summary",
                ],
            },
        },
    },
    "required": ["report", "picks"],
}

_INSTRUCTIONS = (
    "These are U.S. companies where a corporate insider made an open-market "
    "purchase (SEC Form 4, code P). You are a fundamental equity analyst. "
    "Respond in SIMPLIFIED CHINESE (简体中文) for the `report` and every section.\n"
    "For EACH company return a 0-100 `score` for INVESTMENT ATTRACTIVENESS based "
    "ONLY on FUNDAMENTALS and INDUSTRY/SECTOR (valuation, revenue/earnings growth, "
    "profitability & margins, balance-sheet health, competitive moat, industry "
    "outlook). Do NOT let the insider purchase, its size, or the buyer's title "
    "affect the score. If you don't know the company well, score conservatively "
    "and say so. `rating` must be exactly one of 强 / 中等 / 弱.\n"
    "Then write FOUR separate sections. Each MUST be formatted as bullet points — "
    "one point per line, each line starting with '• '. Keep each section to 2-3 "
    "concise bullets:\n"
    "- `fundamental` 基本面: valuation, growth, margins, balance sheet, moat, "
    "industry outlook (this is the basis for the score).\n"
    "- `technical` 技术面: read the provided `technicals` — price vs 50/200-day MA, "
    "position in the 52-week range, 1M/3M momentum. If technicals are missing, say "
    "数据缺失.\n"
    "- `capital` 资金面: interpret the insider open-market buy as a capital-flow "
    "signal — the buy size (`buy_value`), the buyer's role (`insider_title`), and "
    "recent momentum as a flow proxy. Context/timing only, NOT part of the score.\n"
    "- `summary` 总结: 1-2 bullets with the overall take and the key risk.\n"
    "Then write `report`: a SHORT 1-2 sentence Chinese intro summarizing the day's "
    "fundamentally strongest names.\n"
    "仅供参考，非投资建议。"
)


def _format_comment(p: dict) -> str:
    """Assemble the four returned sections into one labeled, bulleted comment."""
    sections = [
        ("基本面", p.get("fundamental")),
        ("技术面", p.get("technical")),
        ("资金面", p.get("capital")),
        ("总结", p.get("summary")),
    ]
    blocks = [
        f"【{title}】\n{body.strip()}"
        for title, body in sections
        if body and body.strip()
    ]
    return "\n\n".join(blocks)


def _pending_buys(day: date, lookback: int = LOOKBACK_DAYS) -> list[dict]:
    """Unscored open-market buys (code P) >= MIN_SCORE_MKTCAP filed in the window.

    Freshest filing day first, then biggest buy, so MAX_PICKS truncates the least
    interesting tail. Technicals cost a request each, so only the picks get them.
    """
    start = day - timedelta(days=max(lookback, 1) - 1)
    eff_mktcap = func.coalesce(Company.market_cap, Transaction.market_cap)
    unscored = ~(
        select(AiScore.accession_no)
        .where(AiScore.accession_no == Transaction.accession_no)
        .where(AiScore.line_no == Transaction.line_no)
        .exists()
    )
    stmt = (
        select(Transaction, eff_mktcap)
        .outerjoin(Company, Company.cik == Transaction.issuer_cik)
        .where(Transaction.filing_date.between(start, day))
        .where(Transaction.transaction_code == "P")
        .where(eff_mktcap >= MIN_SCORE_MKTCAP)
        .where(plausible_clause())
        .where(unscored)
        .order_by(Transaction.filing_date.desc(), Transaction.value.desc().nullslast())
        .limit(MAX_PICKS)
    )
    items = []
    with SessionLocal() as session:
        for t, mktcap in session.execute(stmt):
            items.append(
                {
                    "id": f"{t.accession_no}:{t.line_no}",
                    "ticker": t.ticker,
                    "company": t.company_name,
                    "market_cap": mktcap,
                    "filing_date": str(t.filing_date),
                    # Insider-buy context for the 资金面 (capital-flow) section.
                    "buy_value": t.value,
                    "insider_title": t.insider_title,
                }
            )
    for i in items:
        i["technicals"] = get_technicals(i["ticker"])
    return items


def _call_gemini(items: list[dict]) -> dict:
    prompt = (
        _INSTRUCTIONS
        + "\n\nTransactions (JSON):\n"
        + json.dumps(items, default=str)
        + "\n\nReturn one score object per transaction id."
    )
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": _RESPONSE_SCHEMA,
            "temperature": 0.4,
        },
    }
    # Try each model with a short backoff; move to the next on overload/timeout.
    models = list(dict.fromkeys([MODEL] + FALLBACK_MODELS))  # primary first, deduped
    last_exc = None
    for model in models:
        for attempt in range(3):
            try:
                resp = requests.post(
                    ENDPOINT.format(model=model),
                    params={"key": API_KEY},
                    json=body,
                    timeout=300,
                )
            except (requests.Timeout, requests.ConnectionError) as e:
                last_exc = e
                time.sleep(2 ** attempt * 4)
                continue
            if resp.status_code in (429, 500, 503):
                last_exc = requests.HTTPError(f"{resp.status_code} from {model}")
                time.sleep(2 ** attempt * 4)  # 4s, 8s, 16s
                continue
            resp.raise_for_status()
            text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
            return json.loads(text), model
    raise last_exc


def generate(day: date, lookback: int = LOOKBACK_DAYS) -> int:
    """Score the window's unscored buys and store the report under `day`.

    Returns how many picks were scored.
    """
    if not API_KEY:
        print("GEMINI_API_KEY not set; skipping AI report.")
        return 0

    init_db()
    items = _pending_buys(day, lookback)
    if not items:
        print(f"{day}: no unscored code-P buys >= threshold in the last {lookback} day(s).")
        return 0
    print(f"{day}: scoring {len(items)} unscored buy(s) from the last {lookback} day(s)…")

    try:
        result, used_model = _call_gemini(items)
    except (requests.HTTPError, requests.RequestException, ValueError, KeyError) as e:
        # Don't fail the pipeline on a transient AI outage; skip today's report.
        print(f"{day}: AI report skipped ({e}).")
        return 0
    # Map returned scores back to (accession_no, line_no) via the id we passed in,
    # keeping only ids we sent: a hallucinated id would be an orphan score row.
    sent = {i["id"] for i in items}
    by_id = {p["id"]: p for p in result.get("picks", []) if p.get("id") in sent}
    if len(by_id) < len(items):
        # Not fatal: the misses have no score row, so the next run retries them.
        print(f"model returned {len(by_id)}/{len(items)} picks; the rest retry next run.")

    with SessionLocal() as session:
        session.execute(
            sqlite_insert(DailyReport)
            .values(
                report_date=day.isoformat(),
                summary=result.get("report", ""),
                model=used_model,
                created_at=datetime.utcnow(),
            )
            .on_conflict_do_update(
                index_elements=["report_date"],
                set_={"summary": result.get("report", ""), "model": used_model},
            )
        )
        for pid, p in by_id.items():
            accession, _, line = pid.rpartition(":")
            if not accession:
                continue
            session.execute(
                sqlite_insert(AiScore)
                .values(
                    accession_no=accession,
                    line_no=int(line),
                    score=p.get("score"),
                    rating=p.get("rating"),
                    comment=_format_comment(p),
                    created_at=datetime.utcnow(),
                )
                .on_conflict_do_update(
                    index_elements=["accession_no", "line_no"],
                    set_={
                        "score": p.get("score"),
                        "rating": p.get("rating"),
                        "comment": _format_comment(p),
                    },
                )
            )
        session.commit()
    print(f"{day}: scored {len(by_id)} picks; report stored.")
    return len(by_id)


def main(argv: list[str]) -> None:
    """``python -m scraper.ai_report [YYYY-MM-DD] [lookback_days]``."""
    day = dateparser.parse(argv[0]).date() if argv else date.today()
    lookback = int(argv[1]) if len(argv) > 1 else LOOKBACK_DAYS
    generate(day, lookback)


if __name__ == "__main__":
    main(sys.argv[1:])
