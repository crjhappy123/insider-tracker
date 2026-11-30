"""Plausibility rules for Form 4 rows.

Filers occasionally typo a price (SCHMID Group's CFO reported $1,731,429 a share)
or a year (a 2006 trade date on a 2026 filing). One such row swamps every total
on the site, so it is skipped at ingest and kept out of AI scoring and the
leaderboard. functions/_query.js applies the same rules to rows already in D1.
"""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import and_, func, or_

from app.models import Transaction

MAX_MARKET_CAP = 2e13  # $20T: above any listed company, so the price was mistyped
MAX_TRADE_AGE_DAYS = 365  # a trade more than a year before its filing date


def plausible(trade_date: date | None, filing_date: date | None, market_cap: float | None) -> bool:
    """False for a row whose implied market cap or trade date can't be right."""
    if market_cap is not None and market_cap >= MAX_MARKET_CAP:
        return False
    if trade_date and filing_date and trade_date < filing_date - timedelta(days=MAX_TRADE_AGE_DAYS):
        return False
    return True


def plausible_clause():
    """plausible() as a SQL condition on Transaction."""
    return and_(
        or_(Transaction.market_cap.is_(None), Transaction.market_cap < MAX_MARKET_CAP),
        or_(
            Transaction.trade_date.is_(None),
            Transaction.trade_date >= func.date(Transaction.filing_date, f"-{MAX_TRADE_AGE_DAYS} days"),
        ),
    )
