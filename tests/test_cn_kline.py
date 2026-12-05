"""A-share K-line bars (cn_kline): which codes get refreshed, and failure handling.
No network: 东方财富 is stubbed."""
import json
from datetime import date

import pytest

from app.db import SessionLocal, init_db
from app.models import CnKline, CnLeaderboard, CnTransaction
from scraper import cn_kline


def _txn(change_id, code, exchange="SH"):
    return CnTransaction(
        change_id=change_id, change_date=date(2026, 11, 27), code=code, exchange=exchange,
        company_name="公司", insider_name="某人", shares=100, price=10, value=1000,
    )


@pytest.fixture()
def kline_db():
    init_db()
    with SessionLocal() as s:
        for model in (CnKline, CnLeaderboard, CnTransaction):
            s.query(model).delete()
        s.add_all([_txn("1", "600519"), _txn("2", "600519"), _txn("3", "002738", "SZ")])
        s.add(CnLeaderboard(ticker="601615", company_name="明阳智能"))
        s.commit()


def test_refreshes_every_linked_code_once_with_its_exchange(kline_db, monkeypatch):
    asked = []

    def fake_bars(code, exchange=None):
        asked.append((code, exchange))
        return [["2026-11-27", 1.0, 2.0, 0.5, 1.5, 100]]

    monkeypatch.setattr(cn_kline, "daily_bars", fake_bars)
    assert cn_kline.refresh() == (3, 0)
    assert asked == [("002738", "SZ"), ("600519", "SH"), ("601615", None)]
    with SessionLocal() as s:
        row = s.get(CnKline, "600519")
        assert json.loads(row.bars) == [["2026-11-27", 1.0, 2.0, 0.5, 1.5, 100]]


def test_a_failed_fetch_keeps_the_previous_bars(kline_db, monkeypatch):
    with SessionLocal() as s:
        s.add(CnKline(code="600519", bars="[[\"old\"]]", updated_at="2026-11-26T00:00:00+00:00"))
        s.commit()
    monkeypatch.setattr(cn_kline, "daily_bars", lambda code, exchange=None: None)
    assert cn_kline.refresh() == (0, 3)
    with SessionLocal() as s:
        assert s.get(CnKline, "600519").bars == "[[\"old\"]]"
    with pytest.raises(SystemExit):
        cn_kline.main([])


def test_fresh_stored_bars_feed_the_technicals_without_a_request(kline_db, monkeypatch):
    """The AI step reuses the bars the refresh just stored; stale rows fetch live."""
    from datetime import datetime, timedelta, timezone

    from scraper import cn_eastmoney

    monkeypatch.setattr(cn_eastmoney, "_history_cache", {})
    monkeypatch.setattr(cn_eastmoney, "_technicals_cache", {})
    now = datetime.now(timezone.utc)
    bars = [[f"2026-{1 + i // 28:02d}-{1 + i % 28:02d}", 1, 1, 1, 10 + i * 0.123, 1] for i in range(60)]
    with SessionLocal() as s:
        s.add(CnKline(code="600519", bars=json.dumps(bars), updated_at=now.isoformat()))
        s.add(CnKline(code="002738", bars=json.dumps(bars), updated_at=(now - timedelta(days=1)).isoformat()))
        s.commit()

    assert cn_kline.use_stored_closes() == 1
    monkeypatch.setattr(cn_eastmoney, "_get_json", lambda *a, **k: pytest.fail("no request expected"))
    tech = cn_eastmoney.get_technicals("600519", "SH")
    assert tech["last"] == round(10 + 59 * 0.123, 2)
    assert "002738" not in cn_eastmoney._history_cache  # stale: left to fetch live


def test_bars_fall_back_to_tencent_and_stop_asking_a_dead_eastmoney(monkeypatch):
    """东方财富 refuses GitHub's servers: after a few failures in a row it is skipped
    and 腾讯's 前复权 bars (same row order, 手 volume) are used."""
    from scraper import cn_eastmoney

    asked = []

    def fake_get_json(url, params, tries=5):
        asked.append(url)
        if "eastmoney" in url:
            return None
        rows = [["2026-12-03", "16.46", "16.44", "16.72", "16.36", "530330.000"],
                ["2026-12-04", "16.49", "15.90", "16.49", "15.80", "601346.000", {"fh": "x"}]]
        return {"code": 0, "data": {params["param"].split(",")[0]: {"qfqday": rows}}}

    monkeypatch.setattr(cn_eastmoney, "_get_json", fake_get_json)
    monkeypatch.setattr(cn_eastmoney, "_kline_failures", 0)
    monkeypatch.setattr(cn_eastmoney.time, "sleep", lambda s: None)
    for code in ("600188", "000766", "601058", "603202"):
        bars = cn_eastmoney.daily_bars(code)
        assert bars[-1] == ["2026-12-04", 16.49, 16.49, 15.8, 15.9, 601346]
    assert sum("eastmoney" in u for u in asked) == cn_eastmoney._KLINE_GIVE_UP
