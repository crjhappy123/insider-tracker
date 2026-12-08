"""Maintain the durable A-share AI leaderboard (run each pipeline cycle).

The A-share mirror of ``scraper.leaderboard``: ``cn_leaderboard`` is an accumulator
that outlives the rolling prune window, so it can back the quarterly and yearly
boards. Each run it:

  1. Rolls up the currently-scored 增持 (cn_ai_scores ⋈ cn_transactions) into one
     entry per 股票代码: best AI score, the date range it was seen, summed 增持额.
  2. Inserts newly-picked codes, stamping first_added_date + entry_price
     (东方财富 前复权 close on that date). Existing rows keep their first_added_date
     / entry_price; only last_seen_date, best_score, and total_value move forward.
  3. Refreshes current_price for EVERY tracked code, so 涨幅 since entry stays live.

Run against a DB that already holds the current cn_transactions + cn_ai_scores AND
the existing cn_leaderboard rows (in CI, reconstructed from a D1 dump — see
.github/workflows/cn-leaderboard.yml). Safe to re-run; it is idempotent.

    python -m scraper.cn_leaderboard
"""
from __future__ import annotations

import sys
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.db import SessionLocal, init_db
from app.models import CnAiScore, CnLeaderboard, CnTransaction
from scraper.cn_ai_report import lacks_technicals
from scraper.cn_eastmoney import close_on, latest_close


def _current_picks() -> dict[str, dict]:
    """Roll up currently-scored 增持 into one dict per 股票代码."""
    stmt = (
        select(
            CnTransaction.code,
            CnTransaction.company_name,
            CnTransaction.exchange,
            CnTransaction.change_date,
            CnTransaction.value,
            CnAiScore.score,
            CnAiScore.rating,
            CnAiScore.comment,
        )
        .join(CnAiScore, CnAiScore.change_id == CnTransaction.change_id)
        .where(CnAiScore.score.is_not(None))
    )
    picks: dict[str, dict] = {}
    with SessionLocal() as session:
        for code, name, exchange, cdate, value, score, rating, comment in session.execute(stmt):
            if not code:
                continue
            cdate = cdate.isoformat() if hasattr(cdate, "isoformat") else str(cdate)
            p = picks.get(code)
            if p is None:
                p = picks[code] = {
                    "code": code,
                    "company_name": name,
                    "exchange": exchange,
                    "first": cdate,
                    "last": cdate,
                    "best_score": score,
                    "best_rating": rating,
                    "best_comment": comment,
                    "value": 0.0,
                }
            p["first"] = min(p["first"], cdate)
            p["last"] = max(p["last"], cdate)
            p["value"] += float(value or 0)
            if score is not None and (p["best_score"] is None or score > p["best_score"]):
                p["best_score"], p["best_rating"], p["best_comment"] = score, rating, comment
    return picks


def maintain() -> dict:
    """Upsert current picks, then refresh every tracked code's price."""
    init_db()
    picks = _current_picks()
    now = datetime.utcnow().isoformat(timespec="seconds")
    added = updated = 0

    with SessionLocal() as session:
        existing = {row.ticker: row for row in session.scalars(select(CnLeaderboard))}
        # The price API needs an exchange, which cn_leaderboard doesn't store, so
        # map every known 股票代码 -> exchange for the price-refresh pass below.
        # Codes whose transactions have already been pruned fall back to the
        # code-range heuristic inside secid().
        exchanges = dict(
            session.execute(
                select(CnTransaction.code, CnTransaction.exchange).distinct()
            ).all()
        )

        for code, p in picks.items():
            ex = existing.get(code)
            if ex is None:
                # New pick: stamp the first-added date + entry price (set once).
                entry = close_on(code, p["first"], p["exchange"])
                session.execute(
                    sqlite_insert(CnLeaderboard).values(
                        ticker=code,
                        company_name=p["company_name"],
                        first_added_date=p["first"],
                        last_seen_date=p["last"],
                        entry_price=entry,
                        best_score=p["best_score"],
                        best_rating=p["best_rating"],
                        best_comment=p["best_comment"],
                        total_value=p["value"],
                        updated_at=datetime.utcnow(),
                    )
                )
                added += 1
            else:
                # Existing: preserve first_added_date/entry_price; move the rest forward.
                ex.company_name = p["company_name"] or ex.company_name
                ex.last_seen_date = max(ex.last_seen_date or "", p["last"])
                ex.total_value = max(ex.total_value or 0, p["value"])
                # A best score given without technicals is superseded by a re-score
                # that had them, even a lower one: it judged less of the picture.
                blind = (
                    lacks_technicals(ex.best_comment)
                    and bool(p["best_comment"])
                    and not lacks_technicals(p["best_comment"])
                )
                if p["best_score"] is not None and (
                    ex.best_score is None or p["best_score"] > ex.best_score or blind
                ):
                    ex.best_score = p["best_score"]
                    ex.best_rating = p["best_rating"]
                    ex.best_comment = p["best_comment"]
                # Backfill entry price if a past run couldn't fetch it.
                if ex.entry_price is None and ex.first_added_date:
                    ex.entry_price = close_on(code, ex.first_added_date, p["exchange"])
                ex.updated_at = datetime.utcnow()
                updated += 1

        session.commit()

        # Refresh current price for EVERY tracked code (keeps老成员的涨幅 live).
        priced = 0
        rows = list(session.scalars(select(CnLeaderboard)))
        for row in rows:
            px = latest_close(row.ticker, exchanges.get(row.ticker))
            if px is not None:
                row.current_price = px
                row.price_updated_at = now
                priced += 1
        session.commit()

    return {"added": added, "updated": updated, "priced": priced, "total": len(existing) + added}


if __name__ == "__main__":
    # Positional date arg accepted for symmetry with the other scrapers; unused
    # (the leaderboard is derived from whatever scored 增持 are present).
    _ = sys.argv[1:]
    result = maintain()
    print(
        f"CN leaderboard: {result['added']} added, {result['updated']} updated, "
        f"{result['priced']} priced ({result['total']} total)."
    )
