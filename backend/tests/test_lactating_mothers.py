"""Tests for Lactating Mothers (0-6 Months Postpartum) backend triage and service."""

from __future__ import annotations

from copy import deepcopy
from app.services.lactating_mothers import (
    SEED_LACTATING_MOTHERS,
    compute_lactating_triage,
    get_lactating_mother,
    list_lactating_mothers,
    update_lactating_mother,
)


def test_seed_covers_all_triage_states() -> None:
    rows = list_lactating_mothers()
    assert len(rows) >= 4
    statuses = {r["triage_status"] for r in rows}
    assert {"Urgent", "Watch", "Healthy"}.issubset(statuses)


def test_triage_escalation_and_update() -> None:
    healthy = deepcopy(next(m for m in SEED_LACTATING_MOTHERS if m["id"] == "lm-004"))
    assert compute_lactating_triage(healthy)["triage_status"] == "Healthy"

    healthy["ebf_status"] = "Stopped"
    assert compute_lactating_triage(healthy)["triage_status"] == "Urgent"

    updated = update_lactating_mother("lm-004", {"hb_g_dl": 6.5})
    assert updated is not None
    assert updated["triage_status"] == "Urgent"
    assert get_lactating_mother("lm-004")["hb_g_dl"] == 6.5

    # Restore seed value
    update_lactating_mother("lm-004", {"hb_g_dl": 11.6})
