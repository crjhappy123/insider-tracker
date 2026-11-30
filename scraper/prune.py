"""Prune data outside the rolling retention window.

Anything older than RETENTION_DAYS (default 90) is dropped — from the transactions
table, the AI scores tied to them, and the daily reports. The pages only roll up the
latest 7 days (they window their own queries); the longer history backs the K-line
panel's insider markers and the JSON API. 90 days is a few thousand rows, so D1
stays small and cheap.
The durable leaderboard tables are not pruned by age; they back the quarterly/yearly
boards. The A-share side additionally drops 股票代码 on boards we don't follow
(``cn_ingest.EXCLUDED_CODE_PREFIXES``), leaderboard rows included.

    python -m scraper.prune                      # prune US tables in local SQLite
    python -m scraper.prune --market cn          # prune the A-share tables
    python -m scraper.prune --market all --print-sql   # emit DELETEs for D1
"""
from __future__ import annotations

import argparse
import os
import sys
from datetime import date, timedelta

from sqlalchemy import text

from app.db import SessionLocal, init_db
from scraper.cn_ingest import EXCLUDED_CODE_PREFIXES

# `or` so an empty env value from CI falls back to the default too.
RETENTION_DAYS = int(os.environ.get("RETENTION_DAYS") or 90)

MARKETS = ("us", "cn")

# cn_kline rows nothing on the site links to any more. Must run after the
# cn_transactions delete in the same batch so just-pruned codes count as unused.
_UNUSED_KLINE = (
    "code NOT IN (SELECT code FROM cn_transactions) "
    "AND code NOT IN (SELECT ticker FROM cn_leaderboard)"
)


def cutoff_date(today: date | None = None) -> date:
    """Oldest filing_date to keep (inclusive)."""
    return (today or date.today()) - timedelta(days=RETENTION_DAYS - 1)


def _excluded_code_sql(column: str) -> str:
    """SQL predicate matching 股票代码 on a board we don't follow, or "" if none.

    Ingest already drops these (``cn_ingest.EXCLUDED_CODE_PREFIXES``); pruning them
    too clears out whatever a pre-exclusion run — or a widened prefix list — left
    behind, including the durable leaderboard rows the retention window never touches.
    """
    if not EXCLUDED_CODE_PREFIXES:
        return ""
    return " OR ".join(f"{column} LIKE '{p}%'" for p in EXCLUDED_CODE_PREFIXES)


# Ordered so AI rows go before the transactions they reference.
def _market_statements(market: str, cutoff: str) -> list[str]:
    if market == "cn":
        excluded = _excluded_code_sql("code")
        # Out of the window OR on an unfollowed board.
        stale = f"change_date < '{cutoff}'" + (f" OR {excluded}" if excluded else "")
        stmts = [
            # AI scores whose 增持 record is stale.
            "DELETE FROM cn_ai_scores WHERE change_id IN ("
            f"SELECT change_id FROM cn_transactions WHERE {stale})",
            f"DELETE FROM cn_transactions WHERE {stale}",
            f"DELETE FROM cn_daily_reports WHERE report_date < '{cutoff}'",
            # Bars for codes the site no longer shows (no 增持 left, not on the board).
            f"DELETE FROM cn_kline WHERE {_UNUSED_KLINE}",
        ]
        if excluded:
            stmts += [
                f"DELETE FROM cn_companies WHERE {excluded}",
                # The leaderboard is otherwise never pruned, but a board we don't
                # follow shouldn't keep ranking in the quarterly/yearly boards.
                f"DELETE FROM cn_leaderboard WHERE {_excluded_code_sql('ticker')}",
            ]
        return stmts
    return [
        # AI scores whose transaction falls outside the window.
        "DELETE FROM ai_scores WHERE accession_no IN ("
        f"SELECT accession_no FROM transactions WHERE filing_date < '{cutoff}')",
        f"DELETE FROM transactions WHERE filing_date < '{cutoff}'",
        f"DELETE FROM daily_reports WHERE report_date < '{cutoff}'",
    ]


def _delete_statements(cutoff: str, markets: tuple[str, ...] = ("us",)) -> list[str]:
    return [s for m in markets for s in _market_statements(m, cutoff)]


# label -> (COUNT query template) for the pre-delete tally, per market.
def _count_queries(market: str, cutoff: str) -> dict[str, str]:
    if market == "cn":
        excluded = _excluded_code_sql("code")
        stale = f"change_date < '{cutoff}'" + (f" OR {excluded}" if excluded else "")
        counts = {
            "cn_ai_scores": "SELECT count(*) FROM cn_ai_scores WHERE change_id IN "
            f"(SELECT change_id FROM cn_transactions WHERE {stale})",
            "cn_transactions": f"SELECT count(*) FROM cn_transactions WHERE {stale}",
            "cn_daily_reports": f"SELECT count(*) FROM cn_daily_reports WHERE report_date < '{cutoff}'",
            "cn_kline": f"SELECT count(*) FROM cn_kline WHERE {_UNUSED_KLINE}",
        }
        if excluded:
            counts["cn_leaderboard"] = (
                f"SELECT count(*) FROM cn_leaderboard WHERE {_excluded_code_sql('ticker')}"
            )
        return counts
    return {
        "ai_scores": "SELECT count(*) FROM ai_scores WHERE accession_no IN "
        f"(SELECT accession_no FROM transactions WHERE filing_date < '{cutoff}')",
        "transactions": f"SELECT count(*) FROM transactions WHERE filing_date < '{cutoff}'",
        "daily_reports": f"SELECT count(*) FROM daily_reports WHERE report_date < '{cutoff}'",
    }


def prune(today: date | None = None, markets: tuple[str, ...] = ("us",)) -> dict:
    """Delete out-of-window rows from the local DB; returns rows removed per table."""
    init_db()
    cutoff = cutoff_date(today).isoformat()
    removed = {}
    with SessionLocal() as session:
        for market in markets:
            for label, query in _count_queries(market, cutoff).items():
                removed[label] = session.execute(text(query)).scalar() or 0
        for stmt in _delete_statements(cutoff, markets):
            session.execute(text(stmt))
        session.commit()
    return {"cutoff": cutoff, **removed}


def main(argv: list[str]) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--market",
        choices=[*MARKETS, "all"],
        default="us",
        help="which market's tables to prune (default: us)",
    )
    ap.add_argument(
        "--print-sql",
        action="store_true",
        help="print the DELETE statements (for `wrangler d1 execute --file`)",
    )
    args = ap.parse_args(argv)
    markets = MARKETS if args.market == "all" else (args.market,)

    cutoff = cutoff_date().isoformat()
    if args.print_sql:
        for stmt in _delete_statements(cutoff, markets):
            print(stmt + ";")
        return

    result = prune(markets=markets)
    counts = ", ".join(
        f"{n} {label}" for label, n in result.items() if label != "cutoff"
    )
    print(
        f"Pruned data before {result['cutoff']} "
        f"(keeping {RETENTION_DAYS} days): {counts} removed."
    )


if __name__ == "__main__":
    main(sys.argv[1:])
