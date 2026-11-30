"""Plausibility rules that keep mistyped Form 4 rows off the site."""
from datetime import date

from app.db import SessionLocal, init_db
from app.models import Transaction
from scraper.sanity import plausible, plausible_clause


def test_mistyped_price_or_year_is_implausible():
    filed = date(2026, 11, 25)
    assert plausible(date(2026, 11, 21), filed, 6.65e9)
    assert plausible(None, filed, None)
    assert not plausible(date(2026, 11, 21), filed, 7.46e13)  # $1.7M a share
    assert not plausible(date(2006, 11, 25), filed, 1e9)  # year typo
    assert plausible(date(2025, 12, 1), filed, 1e9)  # late, but within a year


def test_clause_matches_the_python_rule():
    init_db()
    with SessionLocal() as s:
        s.query(Transaction).filter(Transaction.accession_no.like("sanity-%")).delete()
        rows = [
            ("sanity-ok", date(2026, 11, 21), 6.65e9),
            ("sanity-cap", date(2026, 11, 21), 7.46e13),
            ("sanity-year", date(2006, 11, 25), 1e9),
            ("sanity-null", None, None),
        ]
        for acc, trade, cap in rows:
            s.add(Transaction(accession_no=acc, line_no=0, filing_date=date(2026, 11, 25),
                              trade_date=trade, ticker="X", company_name="X", issuer_cik="0",
                              insider_name="X", insider_title="Dir", transaction_code="P",
                              market_cap=cap))
        s.commit()
        kept = {t.accession_no for t in s.query(Transaction)
                .filter(Transaction.accession_no.like("sanity-%")).filter(plausible_clause())}
        s.query(Transaction).filter(Transaction.accession_no.like("sanity-%")).delete()
        s.commit()
    assert kept == {"sanity-ok", "sanity-null"}
