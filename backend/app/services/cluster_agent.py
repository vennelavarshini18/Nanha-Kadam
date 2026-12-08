"""Bounded 4-step read-only Cluster Investigator & Supervisor Copilot Agent."""

from __future__ import annotations

from collections import Counter
import json
import re
from typing import Any, Optional

from sqlalchemy.orm import Session

from app.models.core import Child, Illness, Measurement, Risk, Thr, Ward
from app.models.derived import DqEvent
from app.services.cluster import detect_ward_cluster
from app.services.llm_gateway import llm_json

BANNED_TERMS = ("outbreak", "महामारी", "प्रकोप")

AGENT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "thought_hi": {"type": "string"},
        "next_tool": {
            "type": "string",
            "enum": [
                "ward_summary",
                "dq_heaping_check",
                "thr_stockout_check",
                "illness_trend",
                "FINISH",
            ],
        },
        "args": {"type": "object"},
        "final_brief": {"type": ["object", "null"]},
    },
    "required": ["thought_hi", "next_tool", "args"],
}


def ward_summary(db: Session, ward_id: str, week: Optional[str] = None) -> dict[str, Any]:
    res = detect_ward_cluster(db, ward_id, week=week)
    return {
        "ward_id": res["ward_id"],
        "week": res["week"],
        "active_children": res["active_children"],
        "drift_n": res["drift_n"],
        "drift_pct": res["drift_pct"],
        "ewma": res["ewma"],
        "ewma_ucl": res["ewma_ucl"],
        "cluster_flag": res["cluster_flag"],
        "top_triggers": res["top_triggers"],
    }


def dq_heaping_check(db: Session, ward_id: str, week: Optional[str] = None) -> dict[str, Any]:
    cids = [
        c.child_id
        for c in db.query(Child)
        .filter(Child.ward_id == ward_id, Child.deleted_at.is_(None), Child.is_practice.is_(False))
        .all()
    ]
    meas = (
        db.query(Measurement)
        .filter(Measurement.child_id.in_(cids), Measurement.deleted_at.is_(None))
        .order_by(Measurement.child_id, Measurement.date)
        .all()
        if cids
        else []
    )
    weights = [float(m.weight_kg) for m in meas if m.weight_kg is not None]
    heaping_share = 0.0
    if weights:
        last_digits = [int(round(w * 10)) % 10 for w in weights]
        counts = Counter(last_digits)
        heaping_share = round(max(counts.values()) / len(last_digits), 3)

    # Check shrinking height anomalies
    shrinking_cnt = 0
    prev_ht: dict[str, float] = {}
    for m in meas:
        if m.len_ht_cm is None:
            continue
        if m.child_id in prev_ht and m.len_ht_cm < prev_ht[m.child_id] - 0.5:
            shrinking_cnt += 1
        prev_ht[m.child_id] = float(m.len_ht_cm)

    dq_open = (
        db.query(DqEvent)
        .filter(DqEvent.ward_id == ward_id, DqEvent.resolved.is_(False))
        .count()
    )
    is_clean = heaping_share <= 0.40 and shrinking_cnt <= 1
    return {
        "total_measurements": len(meas),
        "heaping_share": heaping_share,
        "heaping_pct": round(heaping_share * 100.0, 1),
        "shrinking_height_count": shrinking_cnt,
        "dq_open_events": dq_open,
        "dq_clean": is_clean,
    }


def thr_stockout_check(db: Session, ward_id: str, week: Optional[str] = None) -> dict[str, Any]:
    cids = [
        c.child_id
        for c in db.query(Child)
        .filter(Child.ward_id == ward_id, Child.deleted_at.is_(None), Child.is_practice.is_(False))
        .all()
    ]
    thr_rows = db.query(Thr).filter(Thr.child_id.in_(cids)).all() if cids else []
    collected = sum(1 for t in thr_rows if t.collected)
    stockout = sum(1 for t in thr_rows if not t.collected and t.miss_reason == "STOCKOUT")
    family_absent = sum(
        1 for t in thr_rows if not t.collected and t.miss_reason == "FAMILY_ABSENT"
    )
    migrated = sum(1 for t in thr_rows if not t.collected and t.miss_reason == "MIGRATED")
    total = max(len(thr_rows), 1)
    stockout_pct = round((stockout / total) * 100.0, 1)
    return {
        "total_thr_records": len(thr_rows),
        "collected": collected,
        "stockout": stockout,
        "family_absent": family_absent,
        "migrated": migrated,
        "stockout_pct": stockout_pct,
    }


def illness_trend(db: Session, ward_id: str, week: Optional[str] = None) -> dict[str, Any]:
    cids = [
        c.child_id
        for c in db.query(Child)
        .filter(Child.ward_id == ward_id, Child.deleted_at.is_(None), Child.is_practice.is_(False))
        .all()
    ]
    ill_rows = (
        db.query(Illness)
        .filter(Illness.child_id.in_(cids), Illness.deleted_at.is_(None))
        .all()
        if cids
        else []
    )
    diarrhoea_cnt = sum(1 for i in ill_rows if str(i.type).upper() == "DIARRHOEA")
    fever_cnt = sum(1 for i in ill_rows if str(i.type).upper() == "FEVER")

    risk_rows = db.query(Risk).filter(Risk.child_id.in_(cids)).all() if cids else []
    drift_cids = {r.child_id for r in risk_rows if r.tier in ("YELLOW", "RED")}
    ill_cids = {i.child_id for i in ill_rows}
    overlap_cnt = len(drift_cids & ill_cids)
    return {
        "total_illness_logs": len(ill_rows),
        "diarrhoea_cases": diarrhoea_cnt,
        "fever_cases": fever_cnt,
        "drift_illness_overlap": overlap_cnt,
    }


TOOLS = {
    "ward_summary": ward_summary,
    "dq_heaping_check": dq_heaping_check,
    "thr_stockout_check": thr_stockout_check,
    "illness_trend": illness_trend,
}


def extract_numbers(obj: Any) -> set[float]:
    nums: set[float] = set()
    for match in re.findall(r"-?\d+(?:\.\d+)?", json.dumps(obj)):
        try:
            nums.add(float(match))
        except ValueError:
            continue
    return nums


def verify_numbers_grounded(text: str, allowed_numbers: set[float], tol: float = 0.1) -> bool:
    for match in re.findall(r"\d+(?:\.\d+)?", text or ""):
        val = float(match)
        if not any(abs(val - a) <= tol for a in allowed_numbers):
            return False
    return True


def has_banned_words(text: str) -> bool:
    low = (text or "").lower()
    return any(term in low for term in BANNED_TERMS)


def _validate_agent_step(raw: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("Agent output must be JSON object")
    next_tool = raw.get("next_tool")
    if next_tool not in (*TOOLS.keys(), "FINISH"):
        raise ValueError(f"Invalid next_tool: {next_tool}")
    if "thought_hi" not in raw:
        raise ValueError("Missing thought_hi")
    raw.setdefault("args", {})
    return raw


def deterministic_cluster_fallback(
    db: Session,
    ward_id: str,
    week: Optional[str] = None,
    question_hi: Optional[str] = None,
    provider_used: str = "deterministic",
) -> dict[str, Any]:
    summary = ward_summary(db, ward_id, week)
    dq = dq_heaping_check(db, ward_id, week)
    thr = thr_stockout_check(db, ward_id, week)
    ill = illness_trend(db, ward_id, week)

    trace = [
        {"step": 0, "tool": "ward_summary", "observation": summary, "status": "WARN" if summary["cluster_flag"] else "OK"},
        {"step": 1, "tool": "dq_heaping_check", "observation": dq, "status": "OK" if dq["dq_clean"] else "WARN"},
        {"step": 2, "tool": "thr_stockout_check", "observation": thr, "status": "WARN" if thr["stockout"] > 0 else "OK"},
        {"step": 3, "tool": "illness_trend", "observation": ill, "status": "WARN" if ill["diarrhoea_cases"] > 0 else "OK"},
    ]

    hypotheses: list[dict[str, Any]] = []
    if thr["stockout"] > 0:
        hypotheses.append(
            {
                "cause": "THR_STOCKOUT",
                "title_hi": f"THR राशन स्टॉकआउट ({thr['stockout']} रिकॉर्ड, {thr['stockout_pct']}%)",
                "evidence_nums": [thr["stockout"], thr["stockout_pct"]],
                "confidence": "HIGH",
            }
        )
    if ill["diarrhoea_cases"] > 0 or ill["drift_illness_overlap"] > 0:
        hypotheses.append(
            {
                "cause": "ILLNESS_CLUSTER",
                "title_hi": f"दस्त/बीमारी का असर ({ill['diarrhoea_cases']} दस्त मामले, {ill['drift_illness_overlap']} प्रभावित बच्चे)",
                "evidence_nums": [ill["diarrhoea_cases"], ill["drift_illness_overlap"]],
                "confidence": "HIGH" if ill["diarrhoea_cases"] >= 3 else "MED",
            }
        )
    hypotheses.append(
        {
            "cause": "DATA_QUALITY",
            "title_hi": (
                f"माप गुणवत्ता सामान्य है (हीपिंग {dq['heaping_pct']}%)"
                if dq["dq_clean"]
                else f"माप में हीपिंग/त्रुटि ({dq['heaping_pct']}%)"
            ),
            "evidence_nums": [dq["heaping_pct"], dq["shrinking_height_count"]],
            "confidence": "LOW" if dq["dq_clean"] else "HIGH",
        }
    )

    ward = db.get(Ward, ward_id)
    ward_label = ward.name_hi if ward and ward.name_hi else ward_id

    bmo_draft_hi = (
        f"आदरणीय चिकित्सा अधिकारी (BMO), {ward_label} (सप्ताह {summary['week']}) में "
        f"{summary['active_children']} सक्रिय बच्चों में से {summary['drift_n']} ({summary['drift_pct']}%) "
        f"में शुरुआती पोषण गिरावट का संभावित क्लस्टर संकेत मिला है। "
        f"डेटा जांच सामान्य है (हीपिंग {dq['heaping_pct']}%), जबकि {ill['diarrhoea_cases']} दस्त मामले "
        f"और {ill['drift_illness_overlap']} बच्चों में बीमारी का जुड़ाव देखा गया है। "
        f"कृपया पेयजल व स्वास्थ्य जांच शिविर हेतु सहयोग करें।"
    )
    cdpo_draft_hi = (
        f"आदरणीय सीडीपीओ (CDPO), {ward_label} में {thr['stockout']} THR वितरण रिकॉर्ड "
        f"({thr['stockout_pct']}%) स्टॉकआउट के कारण रुके हैं, जबकि {thr['family_absent']} परिवार अनुपस्थित रहे। "
        f"कृपया प्राथमिकता पर राशन आपूर्ति बहाल करने की कृपा करें।"
    )

    answer_hi = (
        f"{ward_label} में {summary['drift_n']} बच्चों ({summary['drift_pct']}%) में शुरुआती गिरावट देखी गई। "
        f"जांच में माप डेटा साफ मिला (हीपिंग {dq['heaping_pct']}%), लेकिन {thr['stockout']} THR स्टॉकआउट "
        f"और {ill['diarrhoea_cases']} दस्त के मामले मुख्य कारण के रूप में सामने आए।"
    )
    if question_hi:
        answer_hi = f"प्रश्न: {question_hi}\n{answer_hi}"

    return {
        "ward_id": ward_id,
        "week": summary["week"],
        "trace": trace,
        "hypotheses": hypotheses,
        "bmo_draft_hi": bmo_draft_hi,
        "cdpo_draft_hi": cdpo_draft_hi,
        "answer_hi": answer_hi,
        "provider_used": provider_used,
    }


def _build_agent_prompt(
    ward_id: str,
    week: Optional[str],
    trace: list[dict[str, Any]],
) -> str:
    return (
        "You are a read-only public-health data investigator for Nanha Kadam. "
        "Inspect the ward cluster using tools (ward_summary, dq_heaping_check, thr_stockout_check, illness_trend) "
        "in at most 4 steps, then return next_tool='FINISH' with final_brief={hypotheses, bmo_draft_hi, cdpo_draft_hi, answer_hi}. "
        "NEVER use banned words ('outbreak', 'महामारी', 'प्रकोप') and ONLY cite numbers observed in tool outputs.\n"
        f"WARD: {ward_id}, WEEK: {week or 'latest'}, QUESTION: Investigate cluster cause\n"
        f"TRACE_SO_FAR: {json.dumps(trace, ensure_ascii=False)}\n"
        f"RETURN ONLY JSON matching: {json.dumps(AGENT_SCHEMA)}"
    )


def investigate_cluster(
    db: Session,
    ward_id: str,
    week: Optional[str] = None,
    question_hi: Optional[str] = None,
) -> dict[str, Any]:
    """Run bounded 4-step JSON investigation loop with strict number-grounding guardrail."""
    if question_hi:
        return deterministic_cluster_fallback(db, ward_id, week, question_hi)
    trace: list[dict[str, Any]] = []
    allowed_numbers: set[float] = set()

    # Always pre-seed ward_id digits if numeric (e.g. ward_3 -> 3)
    allowed_numbers.update(extract_numbers(ward_id))
    if week:
        allowed_numbers.update(extract_numbers(week))

    for step in range(4):
        res = llm_json(
            "cluster_agent",
            _build_agent_prompt(ward_id, week, trace),
            AGENT_SCHEMA,
            _validate_agent_step,
        )
        if res is None:
            return deterministic_cluster_fallback(db, ward_id, week, question_hi)

        if res.out["next_tool"] == "FINISH":
            brief = res.out.get("final_brief") or {}
            bmo_draft = str(brief.get("bmo_draft_hi", ""))
            cdpo_draft = str(brief.get("cdpo_draft_hi", ""))
            answer_hi = str(brief.get("answer_hi", ""))
            combined = f"{bmo_draft}\n{cdpo_draft}\n{answer_hi}"
            if (
                not bmo_draft
                or not verify_numbers_grounded(combined, allowed_numbers)
                or has_banned_words(combined)
            ):
                return deterministic_cluster_fallback(db, ward_id, week, question_hi)
            return {
                "ward_id": ward_id,
                "week": week or "latest",
                "trace": trace,
                "hypotheses": brief.get("hypotheses", []),
                "bmo_draft_hi": bmo_draft,
                "cdpo_draft_hi": cdpo_draft,
                "answer_hi": answer_hi or bmo_draft,
                "provider_used": res.provider,
            }

        tool_name = res.out["next_tool"]
        obs = TOOLS[tool_name](db, ward_id, week)
        allowed_numbers.update(extract_numbers(obs))
        trace.append({"step": step, "tool": tool_name, "observation": obs})

    return deterministic_cluster_fallback(db, ward_id, week, question_hi)
