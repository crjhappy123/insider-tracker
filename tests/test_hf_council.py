"""Unit tests for the parallel AI Hedge Fund Council (fundamentals + voting + storage)."""
from datetime import date

from app.db import SessionLocal, init_db
from app.models import CnCompany, CnTransaction, Company, HfCouncil, Transaction
from scraper.hf_council import clean_council, derive_consensus, select_candidates
from scraper.hf_fundamentals import compute_piotroski, extract_cn_metrics, extract_us_metrics


def _xbrl_entry(end: str, val: float, start: str | None = None, form: str = "10-K"):
    e = {"end": end, "val": val, "form": form, "filed": end}
    if start:
        e["start"] = start
    return e


def test_extract_us_metrics_and_piotroski():
    facts = {
        "us-gaap": {
            "Revenues": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 1_000_000_000, "2024-01-01"),
                        _xbrl_entry("2025-12-31", 1_250_000_000, "2025-01-01"),
                    ]
                }
            },
            "GrossProfit": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 400_000_000, "2024-01-01"),
                        _xbrl_entry("2025-12-31", 550_000_000, "2025-01-01"),
                    ]
                }
            },
            "NetIncomeLoss": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 150_000_000, "2024-01-01"),
                        _xbrl_entry("2025-12-31", 250_000_000, "2025-01-01"),
                    ]
                }
            },
            "NetCashProvidedByUsedInOperatingActivities": {
                "units": {"USD": [_xbrl_entry("2025-12-31", 300_000_000, "2025-01-01")]}
            },
            "PaymentsToAcquirePropertyPlantAndEquipment": {
                "units": {"USD": [_xbrl_entry("2025-12-31", 50_000_000, "2025-01-01")]}
            },
            "Assets": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 2_000_000_000),
                        _xbrl_entry("2025-12-31", 2_200_000_000),
                    ]
                }
            },
            "StockholdersEquity": {
                "units": {"USD": [_xbrl_entry("2025-12-31", 1_000_000_000)]}
            },
            "LongTermDebtNoncurrent": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 500_000_000),
                        _xbrl_entry("2025-12-31", 400_000_000),
                    ]
                }
            },
            "AssetsCurrent": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 600_000_000),
                        _xbrl_entry("2025-12-31", 800_000_000),
                    ]
                }
            },
            "LiabilitiesCurrent": {
                "units": {
                    "USD": [
                        _xbrl_entry("2024-12-31", 400_000_000),
                        _xbrl_entry("2025-12-31", 400_000_000),
                    ]
                }
            },
            "CommonStockSharesOutstanding": {
                "units": {
                    "shares": [
                        _xbrl_entry("2024-12-31", 100_000_000),
                        _xbrl_entry("2025-12-31", 98_000_000),
                    ]
                }
            },
        }
    }
    m = extract_us_metrics(facts, market_cap=5_000_000_000)
    assert m["roe_pct"] == 25.0
    assert m["rev_growth_pct"] == 25.0
    assert m["gross_margin_pct"] == 44.0
    assert m["net_margin_pct"] == 20.0
    assert m["fcf"] == 250_000_000
    assert m["debt_to_equity"] == 0.4
    assert m["current_ratio"] == 2.0
    assert m["pe_approx"] == 20.0
    assert m["pb_approx"] == 5.0
    assert m["piotroski_f_score"] == 9
    assert m["f_score_max"] == 9


def test_piotroski_returns_none_with_too_few_checks():
    score, evaluated = compute_piotroski({"net_income": 10}, {})
    assert score is None
    assert evaluated == 0


def test_extract_cn_metrics_computes_annualized_pe_and_pb():
    records = [
        {
            "REPORTDATE": "2026-06-30 00:00:00",
            "BASIC_EPS": 2.5,
            "BPS": 20.0,
            "WEIGHTAVG_ROE": 15.2,
            "XSMLL": 42.5,
            "YSTZ": 18.3,
            "SJLTZ": 22.1,
            "TOTAL_OPERATE_INCOME": 5_000_000_000,
            "PARENT_NETPROFIT": 1_000_000_000,
        }
    ]
    m = extract_cn_metrics(records, last_price=100.0, quote={"debt_ratio_pct": 31.4})
    assert m["fiscal_end"] == "2026-06-30"
    assert m["pe_approx"] == 20.0  # H1 EPS 2.5 annualized to 5.0 -> 100 / 5 = 20
    assert m["pb_approx"] == 5.0
    assert m["roe_pct"] == 15.2
    assert m["net_margin_pct"] == 20.0
    assert m["debt_ratio_pct"] == 31.4


def test_derive_consensus_and_clean_council():
    assert derive_consensus(4, 1, 0) == "看多"
    assert derive_consensus(3, 0, 2) == "看多"
    assert derive_consensus(0, 4, 1) == "看空"
    assert derive_consensus(3, 2, 0) == "分歧"
    assert derive_consensus(2, 2, 1) == "分歧"
    assert derive_consensus(1, 0, 4) == "中性"

    raw = {
        "agents": [
            {"id": "buffett", "signal": "看多", "confidence": 85, "reasoning": "护城河深厚"},
            {"id": "graham", "signal": "看多", "confidence": 70, "reasoning": "安全边际尚可"},
            {"id": "lynch", "signal": "看多", "confidence": 120, "reasoning": "增速匹配"},
            {"id": "burry", "signal": "看空", "confidence": 65, "reasoning": "周期高位"},
            {"id": "unknown", "signal": "看多", "confidence": 99, "reasoning": "ignored"},
        ],
        "pm_confidence": 78,
        "pm_verdict": "多数评委看好基本面，但需警惕 Burry 提示的周期波动。",
    }
    cleaned = clean_council(raw)
    assert cleaned["consensus"] == "看多"
    assert cleaned["bull_count"] == 3
    assert cleaned["bear_count"] == 1
    assert cleaned["neutral_count"] == 1  # missing technical filled as 中性
    assert cleaned["confidence"] == 78
    assert len(cleaned["agents"]) == 5
    assert cleaned["agents"][2]["confidence"] == 100  # clamped
    assert cleaned["agents"][4]["id"] == "technical"
    assert cleaned["agents"][4]["signal"] == "中性"


def test_select_candidates_interleaves_us_and_cn_and_skips_recent():
    init_db()
    with SessionLocal() as s:
        for model in (HfCouncil, Transaction, Company, CnTransaction, CnCompany):
            s.query(model).delete()
        s.add(
            Transaction(
                accession_no="hf-1", line_no=0, filing_date=date(2026, 12, 10),
                trade_date=date(2026, 12, 9), ticker="NVDA", company_name="NVIDIA",
                issuer_cik="1045810", insider_name="JENSEN", insider_title="CEO",
                transaction_code="P", acquired_disposed="A", shares=1000, price=150,
                value=150_000, market_cap=3_000_000_000_000,
            )
        )
        s.add(
            Transaction(
                accession_no="hf-2", line_no=0, filing_date=date(2026, 12, 10),
                trade_date=date(2026, 12, 9), ticker="SKIP", company_name="Already Reviewed",
                issuer_cik="999999", insider_name="BOB", insider_title="CFO",
                transaction_code="P", acquired_disposed="A", shares=1000, price=100,
                value=900_000, market_cap=5_000_000_000,
            )
        )
        s.add(
            CnTransaction(
                change_id="cn-hf-1", change_date=date(2026, 12, 10), code="600519",
                exchange="SH", company_name="贵州茅台", insider_name="张三",
                insider_title="董事长", change_reason="集中竞价", shares=1000, price=1500,
                value=1_500_000, market_cap=1_800_000_000_000,
            )
        )
        s.add(
            HfCouncil(
                symbol="SKIP", market="us", company_name="Already Reviewed",
                as_of_date="2026-12-09", consensus="看多", confidence=75,
                bull_count=3, bear_count=1, neutral_count=1, verdict="ok", agents="[]",
            )
        )
        s.commit()

    picked = select_candidates(today=date(2026, 12, 10), max_picks=10)
    assert [(p["symbol"], p["market"]) for p in picked] == [("NVDA", "us"), ("600519", "cn")]
