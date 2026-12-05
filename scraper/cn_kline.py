"""Refresh the 前复权 daily bars behind the A-share K-line panel (table cn_kline).

The panel's API runs on Cloudflare, which 东方财富 doesn't answer, so the A-share
workflow fetches the bars here instead and pushes them to D1. Covers every code the
site links to: 增持 still in the retention window plus the durable leaderboard.
Each code's whole series is rewritten every run, because 前复权 rewrites past
prices after every dividend.

Run against a DB loaded from the D1 dump (see .github/workflows/cn-daily-ingest.yml).

    python -m scraper.cn_kline
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, union
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.db import SessionLocal, init_db
from app.models import CnKline, CnLeaderboard, CnTransaction
from scraper.cn_eastmoney import daily_bars, prime_history

# Bars refreshed this recently count as this run's. The AI step runs minutes after
# the refresh in the same job; the workflow runs twice a day, so older bars are a
# previous run's and the code is better fetched live.
FRESH_FOR = timedelta(hours=6)


def codes_to_refresh() -> list[tuple[str, str | None]]:
    """(code, exchange) for every code the site links to, exchange when known."""
    with SessionLocal() as session:
        exchanges = dict(
            session.execute(select(CnTransaction.code, CnTransaction.exchange).distinct()).all()
        )
        codes = session.scalars(
            union(select(CnTransaction.code), select(CnLeaderboard.ticker))
        ).all()
    return sorted((c, exchanges.get(c)) for c in codes if c)


def refresh() -> tuple[int, int]:
    """Fetch and store every code's bars. Returns (stored, failed)."""
    init_db()
    stored = failed = 0
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for code, exchange in codes_to_refresh():
        bars = daily_bars(code, exchange)
        if not bars:
            # Keep whatever was stored before: slightly stale bars beat none.
            failed += 1
            continue
        with SessionLocal() as session:
            session.execute(
                sqlite_insert(CnKline)
                .values(code=code, bars=json.dumps(bars, separators=(",", ":")), updated_at=now)
                .on_conflict_do_update(
                    index_elements=["code"],
                    set_={"bars": json.dumps(bars, separators=(",", ":")), "updated_at": now},
                )
            )
            session.commit()
        stored += 1
    return stored, failed


def use_stored_closes(fresh_for: timedelta = FRESH_FOR) -> int:
    """Hand freshly stored bars to cn_eastmoney as each code's close history.

    The AI step reads its technicals from these instead of asking 东方财富 for every
    code again right after the refresh's burst of requests. In CI those second
    requests mostly failed, and the comments came back with 技术面 "数据缺失".
    Codes with older or no bars are left alone, so they still fetch live.
    Returns how many codes were seeded.
    """
    cutoff = datetime.now(timezone.utc) - fresh_for
    seeded = 0
    with SessionLocal() as session:
        for row in session.scalars(select(CnKline)):
            try:
                if datetime.fromisoformat(row.updated_at) < cutoff:
                    continue
                closes = {b[0]: round(float(b[4]), 2) for b in json.loads(row.bars)}
            except (TypeError, ValueError, IndexError):
                continue  # unparseable timestamp or bars: let the code fetch live
            if closes:
                prime_history(row.code, closes)
                seeded += 1
    return seeded


def main(argv: list[str]) -> None:
    stored, failed = refresh()
    print(f"cn_kline: stored {stored} code(s), {failed} failed.")
    # A blip on a few codes is routine; nothing at all means 东方财富 is down for us.
    if failed and not stored:
        sys.exit("No A-share bars could be fetched.")


if __name__ == "__main__":
    main(sys.argv[1:])
