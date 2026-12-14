"""Parallel AI Hedge Fund Council (inspired by virattt/ai-hedge-fund).

Runs completely independently of ``ai_report.py`` / ``cn_ai_report.py`` and
writes to its own ``hf_council`` table. For each focus stock (US and A-shares),
it first computes deterministic financial metrics (SEC XBRL + Piotroski F-Score
for US; Eastmoney datacenter financials for A-shares) plus technicals and
insider-buy context, then convenes 5 orthogonal investor personas + a Portfolio
Manager in a single structured Gemini call:

  1. 沃伦·巴菲特 (护城河与长期复利)
  2. 本杰明·格雷厄姆 (深度价值与安全边际)
  3. 彼得·林奇 (GARP 成长与赔率)
  4. 迈克尔·伯里 (逆向风控与排雷)
  5. 量化技术分析师 (趋势与动量买点)
  + 投资总监 (Portfolio Manager) 最终裁决

Usage:
    python -m scraper.hf_council                 # auto-select up to 15 focus US+CN stocks
    python -m scraper.hf_council NVDA 600519     # force-run specific symbol(s)
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta

import requests
from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.db import SessionLocal, init_db
from app.models import (
    AiScore,
    CnAiScore,
    CnCompany,
    CnTransaction,
    Company,
    HfCouncil,
    Transaction,
)
from scraper.cn_eastmoney import exchange_from_code, get_technicals as cn_technicals, latest_close as cn_latest_close
from scraper.cn_ingest import is_excluded_code
from scraper.cn_kline import use_stored_closes
from scraper.hf_fundamentals import cn_fundamentals, resolve_us_cik, us_fundamentals
from scraper.sanity import plausible_clause
from scraper.technicals import get_technicals as us_technicals

API_KEY = os.environ.get("GEMINI_API_KEY")
MODEL = os.environ.get("GEMINI_MODEL") or "gemini-3.7-flash"
FALLBACK_MODELS = [
    "gemini-3.7-flash",
    "gemini-3.1-flash-lite",
    "gemini-3.6-flash",
    "gemini-flash-latest",
]
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

MAX_PICKS = int(os.environ.get("HF_MAX_PICKS") or 15)
REFRESH_DAYS = int(os.environ.get("HF_REFRESH_DAYS") or 7)
LOOKBACK_DAYS = 7
US_MIN_MKTCAP = float(os.environ.get("AI_MIN_MARKET_CAP") or 1_000_000_000)
CN_MIN_MKTCAP = float(os.environ.get("CN_AI_MIN_MARKET_CAP") or 5_000_000_000)

SIGNALS = ("看多", "看空", "中性")

AGENTS = (
    ("buffett", "沃伦·巴菲特", "护城河与长期复利"),
    ("graham", "本杰明·格雷厄姆", "深度价值与安全边际"),
    ("lynch", "彼得·林奇", "GARP 成长与赔率"),
    ("burry", "迈克尔·伯里", "逆向风控与排雷"),
    ("technical", "量化技术分析师", "趋势与动量买点"),
)
_AGENT_META = {aid: (name, role) for aid, name, role in AGENTS}

_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "agents": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "signal": {"type": "STRING"},
                    "confidence": {"type": "INTEGER"},
                    "reasoning": {"type": "STRING"},
                },
                "required": ["id", "signal", "confidence", "reasoning"],
            },
        },
        "pm_confidence": {"type": "INTEGER"},
        "pm_verdict": {"type": "STRING"},
    },
    "required": ["agents", "pm_confidence", "pm_verdict"],
}

_INSTRUCTIONS = (
    "你正在主持一场华尔街级别的「AI 投委会」评审（灵感来自 ai-hedge-fund）。"
    "请严格依据提供的真实财务指标（`fundamentals`）、技术指标（`technicals`）与内部人买入数据（`insider`），"
    "用简体中文分别扮演以下 5 位风格迥异的评委独立表态，再由投资总监（PM）做最终裁决。\n"
    "重要纪律：\n"
    "1. 必须体现真实流派分歧，严禁 5 位评委异口同声说车轱辘话！\n"
    "2. 只能引用已给出的数字或你确信的公开事实；缺失指标直接说明，不要编造财报数字。\n"
    "3. 每位评委的 `signal` 必须恰好是 看多 / 看空 / 中性 三者之一；`confidence` 为 0-100 整数；"
    "`reasoning` 用 1-2 句犀利具体的中文说明该流派核心依据（60-110 字）。\n\n"
    "5 位评委的 `id` 与评审视角（必须全部返回）：\n"
    "- `buffett` 沃伦·巴菲特：只看商业护城河、长期高 ROE、自由现金流与盈利可预测性；平庸生意或周期股不给高分。\n"
    "- `graham` 本杰明·格雷厄姆：只看估值安全边际（PE/PB）、资产负债表稳健度、流动比率与 Piotroski F-Score；贵的一律警惕。\n"
    "- `lynch` 彼得·林奇：看营收/利润增速与估值是否匹配（GARP / PEG 思维）、成长弹性与业务可理解性。\n"
    "- `burry` 迈克尔·伯里：专职逆向风控与排雷！刻意寻找高杠杆、现金流背离、周期见顶、估值泡沫或价值陷阱；宁严勿宽。\n"
    "- `technical` 量化技术分析师：只看均线（MA50/MA200）、52 周区间位置、1M/3M 动量，判断当下是否为高胜率趋势/左侧买点。\n\n"
    "最后由投资总监给出：\n"
    "- `pm_confidence`：0-100 整数，代表综合 5 位评委分歧与内部人真金白银买入信号后的综合把握度（分歧越大把握度越低）。\n"
    "- `pm_verdict`：1-2 句简练中文裁决，点出核心共识、最大分歧以及内部人买入是否构成催化（不超过 120 字）。仅供参考，非投资建议。"
)


def derive_consensus(bull: int, bear: int, neutral: int) -> str:
    """Deterministic committee consensus from the 5 persona votes."""
    if bull >= 3 and bear <= 1:
        return "看多"
    if bear >= 3 and bull <= 1:
        return "看空"
    if (bull >= 2 and bear >= 1) or (bear >= 2 and bull >= 1) or (bull == 1 and bear == 1):
        return "分歧"
    return "中性"


def _clamp_int(v, default: int = 50) -> int:
    try:
        return max(0, min(100, round(float(v))))
    except (TypeError, ValueError, OverflowError):
        return default


def clean_council(raw: dict) -> dict:
    """Normalize model output into the exact row shape stored in hf_council."""
    by_id = {}
    for a in raw.get("agents") or []:
        if not isinstance(a, dict):
            continue
        aid = str(a.get("id") or "").strip().lower()
        if aid not in _AGENT_META or aid in by_id:
            continue
        name, role = _AGENT_META[aid]
        sig = a.get("signal") if a.get("signal") in SIGNALS else "中性"
        by_id[aid] = {
            "id": aid,
            "name": name,
            "role": role,
            "signal": sig,
            "confidence": _clamp_int(a.get("confidence"), 50),
            "reasoning": str(a.get("reasoning") or "").strip(),
        }

    # Preserve canonical persona order; fill any omitted seat safely as 中性.
    agents = []
    for aid, name, role in AGENTS:
        agents.append(
            by_id.get(
                aid,
                {"id": aid, "name": name, "role": role, "signal": "中性", "confidence": 50, "reasoning": ""},
            )
        )

    bull = sum(1 for a in agents if a["signal"] == "看多")
    bear = sum(1 for a in agents if a["signal"] == "看空")
    neutral = len(agents) - bull - bear
    consensus = derive_consensus(bull, bear, neutral)
    confidence = _clamp_int(raw.get("pm_confidence"), 50)
    verdict = str(raw.get("pm_verdict") or "").strip()

    return {
        "consensus": consensus,
        "confidence": confidence,
        "bull_count": bull,
        "bear_count": bear,
        "neutral_count": neutral,
        "verdict": verdict,
        "agents": agents,
    }


class QuotaExhausted(Exception):
    """All Gemini models returned 429; stop the batch early."""


def _call_gemini(dossier: dict) -> tuple[dict, str]:
    prompt = (
        _INSTRUCTIONS
        + "\n\n待评审标的资料 (JSON):\n"
        + json.dumps(dossier, ensure_ascii=False, default=str)
    )
    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": _RESPONSE_SCHEMA,
            "temperature": 0.35,
        },
    }
    models = list(dict.fromkeys([MODEL] + FALLBACK_MODELS))
    last_status = None
    for model in models:
        for attempt in range(3):
            try:
                resp = requests.post(
                    ENDPOINT.format(model=model),
                    headers={"x-goog-api-key": API_KEY},
                    json=body,
                    timeout=180,
                )
            except (requests.Timeout, requests.ConnectionError):
                last_status = None
                time.sleep(2**attempt * 4)
                continue
            last_status = resp.status_code
            if resp.status_code in (429, 500, 503):
                time.sleep(2**attempt * 4)
                continue
            if resp.status_code == 404:
                break  # model unavailable/deprecated; move to next fallback
            resp.raise_for_status()
            data = resp.json()
            cands = data.get("candidates") or []
            if not cands:
                break
            text = cands[0]["content"]["parts"][0]["text"]
            return json.loads(text), model
    if last_status == 429:
        raise QuotaExhausted()
    raise requests.RequestException(f"all Gemini models failed (last status {last_status})")


def _recently_reviewed(today: date, refresh_days: int = REFRESH_DAYS) -> set[tuple[str, str]]:
    cutoff = (today - timedelta(days=max(refresh_days, 1) - 1)).isoformat()
    with SessionLocal() as session:
        rows = session.execute(
            select(HfCouncil.symbol, HfCouncil.market).where(HfCouncil.as_of_date >= cutoff)
        ).all()
    return {(sym.upper(), mkt) for sym, mkt in rows}


def _us_candidates(skip: set[tuple[str, str]]) -> list[dict]:
    eff_cap = func.coalesce(Company.market_cap, func.max(Transaction.market_cap))
    with SessionLocal() as session:
        latest = session.scalar(select(func.max(Transaction.filing_date)))
        if not latest:
            return []
        start = latest - timedelta(days=LOOKBACK_DAYS - 1)
        stmt = (
            select(
                Transaction.ticker,
                func.max(Transaction.company_name),
                Transaction.issuer_cik,
                eff_cap,
                func.sum(Transaction.value),
                func.count(),
                func.count(func.distinct(Transaction.insider_name)),
                func.max(AiScore.score),
            )
            .outerjoin(Company, Company.cik == Transaction.issuer_cik)
            .outerjoin(
                AiScore,
                (AiScore.accession_no == Transaction.accession_no)
                & (AiScore.line_no == Transaction.line_no),
            )
            .where(Transaction.filing_date >= start)
            .where(Transaction.transaction_code == "P")
            .where(Transaction.ticker.is_not(None))
            .where(plausible_clause())
            .group_by(Transaction.issuer_cik)
            .having(eff_cap >= US_MIN_MKTCAP)
        )
        out = []
        for ticker, name, cik, mcap, val, buys, insiders, ai_score in session.execute(stmt):
            sym = (ticker or "").strip().upper()
            if not sym or (sym, "us") in skip:
                continue
            out.append(
                {
                    "symbol": sym,
                    "market": "us",
                    "company_name": name or sym,
                    "cik": cik,
                    "market_cap": mcap,
                    "insider": {
                        "total_value_usd": round(float(val or 0), 0),
                        "buy_count": int(buys or 0),
                        "insider_count": int(insiders or 0),
                    },
                    "existing_ai_score": ai_score,
                }
            )
    out.sort(
        key=lambda x: (
            1 if (x["existing_ai_score"] or 0) >= 70 else 0,
            x["existing_ai_score"] or 0,
            x["insider"]["total_value_usd"],
        ),
        reverse=True,
    )
    return out


def _cn_candidates(skip: set[tuple[str, str]]) -> list[dict]:
    eff_cap = func.coalesce(CnCompany.market_cap, func.max(CnTransaction.market_cap))
    with SessionLocal() as session:
        latest = session.scalar(select(func.max(CnTransaction.change_date)))
        if not latest:
            return []
        start = latest - timedelta(days=LOOKBACK_DAYS - 1)
        stmt = (
            select(
                CnTransaction.code,
                func.max(CnTransaction.company_name),
                func.max(CnTransaction.exchange),
                eff_cap,
                func.max(CnCompany.last_price),
                func.sum(CnTransaction.value),
                func.count(),
                func.count(func.distinct(CnTransaction.insider_name)),
                func.max(CnAiScore.score),
            )
            .outerjoin(CnCompany, CnCompany.code == CnTransaction.code)
            .outerjoin(CnAiScore, CnAiScore.change_id == CnTransaction.change_id)
            .where(CnTransaction.change_date >= start)
            .group_by(CnTransaction.code)
            .having(eff_cap >= CN_MIN_MKTCAP)
        )
        out = []
        for code, name, ex, mcap, last_px, val, buys, insiders, ai_score in session.execute(stmt):
            if not code or is_excluded_code(code) or (code, "cn") in skip:
                continue
            out.append(
                {
                    "symbol": code,
                    "market": "cn",
                    "company_name": name or code,
                    "exchange": ex or exchange_from_code(code),
                    "market_cap": mcap,
                    "last_price": last_px,
                    "insider": {
                        "total_value_cny": round(float(val or 0), 0),
                        "buy_count": int(buys or 0),
                        "insider_count": int(insiders or 0),
                    },
                    "existing_ai_score": ai_score,
                }
            )
    out.sort(
        key=lambda x: (
            1 if (x["existing_ai_score"] or 0) >= 70 else 0,
            x["existing_ai_score"] or 0,
            x["insider"]["total_value_cny"],
        ),
        reverse=True,
    )
    return out


def select_candidates(today: date | None = None, max_picks: int = MAX_PICKS) -> list[dict]:
    """Select balanced focus candidates across US and A-shares, skipping recent reviews."""
    skip = _recently_reviewed(today or date.today())
    us = _us_candidates(skip)
    cn = _cn_candidates(skip)
    # Interleave US and CN so both markets get balanced coverage.
    picked: list[dict] = []
    i = j = 0
    while len(picked) < max_picks and (i < len(us) or j < len(cn)):
        if i < len(us):
            picked.append(us[i])
            i += 1
        if len(picked) < max_picks and j < len(cn):
            picked.append(cn[j])
            j += 1
    return picked


def _manual_candidate(raw: str) -> dict | None:
    sym = re.sub(r"^(NYSE|NASDAQ|AMEX|NYSEARCA|BATS|ARCA):", "", raw.strip().upper())
    if re.fullmatch(r"\d{6}", sym):
        ex = exchange_from_code(sym)
        name, mcap, last_px = sym, None, None
        with SessionLocal() as session:
            co = session.get(CnCompany, sym)
            if co:
                name, mcap, last_px = co.name or sym, co.market_cap, co.last_price
        if last_px is None:
            last_px = cn_latest_close(sym, ex)
        return {
            "symbol": sym,
            "market": "cn",
            "company_name": name,
            "exchange": ex,
            "market_cap": mcap,
            "last_price": last_px,
            "insider": {},
            "existing_ai_score": None,
        }
    if re.fullmatch(r"[A-Z][A-Z0-9.\-]{0,9}", sym):
        cik, name, mcap = None, sym, None
        with SessionLocal() as session:
            co = session.scalars(select(Company).where(Company.ticker == sym).limit(1)).first()
            if co:
                cik, name, mcap = co.cik, co.name or sym, co.market_cap
        if not cik:
            cik = resolve_us_cik(sym)
        return {
            "symbol": sym,
            "market": "us",
            "company_name": name,
            "cik": cik,
            "market_cap": mcap,
            "insider": {},
            "existing_ai_score": None,
        }
    return None


def _build_dossier(c: dict) -> tuple[dict, dict]:
    """Assemble deterministic fundamentals + technicals for one candidate."""
    if c["market"] == "cn":
        tech = cn_technicals(c["symbol"], c.get("exchange"))
        last_px = c.get("last_price") or (tech or {}).get("last")
        fund = cn_fundamentals(c["symbol"], c.get("exchange"), last_price=last_px)
    else:
        yahoo_sym = c["symbol"].replace(".", "-")
        tech = us_technicals(yahoo_sym)
        fund = us_fundamentals(c.get("cik"), market_cap=c.get("market_cap"))

    metrics = {**fund}
    if tech:
        for k in ("last", "ma50", "ma200", "pct_from_52w_high", "ret_1m_pct", "ret_3m_pct"):
            if tech.get(k) is not None:
                metrics[k] = tech[k]

    dossier = {
        "symbol": c["symbol"],
        "market": "A股" if c["market"] == "cn" else "美股",
        "company_name": c["company_name"],
        "market_cap": c.get("market_cap"),
        "fundamentals": fund or "财报接口暂缺",
        "technicals": tech or "技术指标暂缺",
        "insider": c.get("insider") or "近期无本站内部人买入记录",
    }
    return dossier, metrics


def review_candidates(candidates: list[dict], today: date | None = None) -> int:
    """Run the Hedge Fund Council over ``candidates`` and upsert into hf_council."""
    if not API_KEY:
        print("GEMINI_API_KEY not set; skipping AI Hedge Fund Council.")
        return 0
    if not candidates:
        print("No candidates need a council review.")
        return 0

    init_db()
    day_str = (today or date.today()).isoformat()
    done = 0
    for c in candidates:
        dossier, metrics = _build_dossier(c)
        try:
            raw, used_model = _call_gemini(dossier)
        except QuotaExhausted:
            print("Gemini quota exhausted; remaining council reviews wait for next run.")
            break
        except (requests.RequestException, ValueError, KeyError, IndexError) as e:
            print(f"{c['symbol']} ({c['market']}): council skipped ({type(e).__name__}).")
            continue

        cleaned = clean_council(raw)
        now = datetime.utcnow()
        with SessionLocal() as session:
            session.execute(
                sqlite_insert(HfCouncil)
                .values(
                    symbol=c["symbol"],
                    market=c["market"],
                    company_name=c["company_name"],
                    as_of_date=day_str,
                    consensus=cleaned["consensus"],
                    confidence=cleaned["confidence"],
                    bull_count=cleaned["bull_count"],
                    bear_count=cleaned["bear_count"],
                    neutral_count=cleaned["neutral_count"],
                    verdict=cleaned["verdict"],
                    agents=json.dumps(cleaned["agents"], ensure_ascii=False),
                    metrics=json.dumps(metrics, ensure_ascii=False),
                    model=used_model,
                    created_at=now,
                )
                .on_conflict_do_update(
                    index_elements=["symbol", "market"],
                    set_={
                        "company_name": c["company_name"],
                        "as_of_date": day_str,
                        "consensus": cleaned["consensus"],
                        "confidence": cleaned["confidence"],
                        "bull_count": cleaned["bull_count"],
                        "bear_count": cleaned["bear_count"],
                        "neutral_count": cleaned["neutral_count"],
                        "verdict": cleaned["verdict"],
                        "agents": json.dumps(cleaned["agents"], ensure_ascii=False),
                        "metrics": json.dumps(metrics, ensure_ascii=False),
                        "model": used_model,
                        "created_at": now,
                    },
                )
            )
            session.commit()
        done += 1
        print(
            f"{c['symbol']} ({c['market']}): {cleaned['consensus']} "
            f"({cleaned['bull_count']}多/{cleaned['bear_count']}空/{cleaned['neutral_count']}中, "
            f"置信度 {cleaned['confidence']}%) [{used_model}]"
        )
    print(f"AI Hedge Fund Council: reviewed {done}/{len(candidates)} stock(s).")
    return done


def main(argv: list[str]) -> None:
    init_db()
    seeded = use_stored_closes()
    if seeded:
        print(f"seeded stored A-share closes for {seeded} code(s)")
    if argv:
        candidates = [c for sym in argv for c in [_manual_candidate(sym)] if c is not None]
    else:
        candidates = select_candidates()
    review_candidates(candidates)


if __name__ == "__main__":
    main(sys.argv[1:])
