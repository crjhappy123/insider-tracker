"""US AI scoring: which buys get sent to Gemini (no network: technicals and the
model call are stubbed)."""
from datetime import date

import pytest

from app.db import SessionLocal, init_db
from app.models import AiScore, Company, DailyReport, Transaction
from scraper import ai_report


def _buy(acc, day, value=1_000_000, cap=2e9, code="P", ticker="AAA", cik="1"):
    return Transaction(
        accession_no=acc, line_no=0, filing_date=day, trade_date=day, ticker=ticker,
        company_name=f"{ticker} Inc", issuer_cik=cik, insider_name="Someone",
        insider_title="CEO", transaction_code=code, acquired_disposed="A",
        shares=1000, price=value / 1000, value=value, shares_owned_after=5000,
        market_cap=cap,
    )


@pytest.fixture()
def scoring_db(monkeypatch):
    init_db()
    with SessionLocal() as s:
        for model in (AiScore, DailyReport, Transaction, Company):
            s.query(model).delete()
        s.commit()
    monkeypatch.setattr(ai_report, "get_technicals", lambda ticker: None)
    monkeypatch.setattr(ai_report, "MIN_SCORE_MKTCAP", 1e9)
    monkeypatch.setattr(ai_report, "MAX_PICKS", 60)


def _ids(items):
    return [i["id"] for i in items]


def test_pending_covers_the_window_freshest_day_first(scoring_db):
    with SessionLocal() as s:
        s.add_all([
            _buy("old", date(2026, 11, 20), value=9e6),
            _buy("new-small", date(2026, 11, 24), value=1e5),
            _buy("new-big", date(2026, 11, 24), value=5e6),
            _buy("too-old", date(2026, 11, 10)),
        ])
        s.commit()
    items = ai_report._pending_buys(date(2026, 11, 24), lookback=7)
    assert _ids(items) == ["new-big:0", "new-small:0", "old:0"]


def test_pending_skips_scored_buys_and_sales(scoring_db):
    with SessionLocal() as s:
        s.add_all([_buy("scored", date(2026, 11, 24)), _buy("sale", date(2026, 11, 24), code="S"),
                   _buy("fresh", date(2026, 11, 24))])
        s.add(AiScore(accession_no="scored", line_no=0, score=70))
        s.commit()
    assert _ids(ai_report._pending_buys(date(2026, 11, 24))) == ["fresh:0"]


def test_pending_includes_1b_to_5b_caps_and_prefers_the_company_cap(scoring_db):
    with SessionLocal() as s:
        s.add_all([
            _buy("mid", date(2026, 11, 24), cap=1.5e9, cik="1"),
            _buy("tiny", date(2026, 11, 24), cap=5e8, cik="2", ticker="BBB"),
            # Row snapshot says small, but the weekly company cap says $3B.
            _buy("healed", date(2026, 11, 24), cap=1e8, cik="3", ticker="CCC"),
        ])
        s.add(Company(cik="3", ticker="CCC", name="CCC Inc", market_cap=3e9))
        s.commit()
    assert sorted(_ids(ai_report._pending_buys(date(2026, 11, 24)))) == ["healed:0", "mid:0"]


def test_generate_stores_only_scores_for_ids_it_sent(scoring_db, monkeypatch):
    with SessionLocal() as s:
        s.add(_buy("acc1", date(2026, 11, 24)))
        s.commit()
    monkeypatch.setattr(ai_report, "API_KEY", "k")
    picks = [{"id": "acc1:0", "score": 81, "rating": "强", "summary": "s"},
             {"id": "made-up:0", "score": 99}]
    monkeypatch.setattr(ai_report, "_call_gemini", lambda items: ({"report": "r", "picks": picks}, "m"))
    assert ai_report.generate(date(2026, 11, 24)) == 1
    with SessionLocal() as s:
        assert [(a.accession_no, a.score) for a in s.query(AiScore)] == [("acc1", 81)]
        assert s.get(DailyReport, "2026-11-24").summary == "r"
    # Everything in the window is scored now, so a second run makes no call.
    monkeypatch.setattr(ai_report, "_call_gemini", lambda items: pytest.fail("called"))
    assert ai_report.generate(date(2026, 11, 24)) == 0
