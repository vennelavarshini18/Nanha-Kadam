from datetime import date, datetime, timedelta, timezone

from app.models.core import Illness, Measurement, Thr, ThrStock
from app.services.data_integrity import contextual_gain_warning, rapid_entry_batches
from app.services.ward_integrity import _thr_mismatch, _uniform_growth


def test_gain_despite_thr_illness_boundaries():
    day = date(2026, 10, 15)
    previous = Measurement(date=day - timedelta(days=35), weight_kg=7.4)
    thr = [
        Thr(period="2026-08", collected=False, miss_reason="FAMILY_ABSENT"),
        Thr(period="2026-09", collected=False, miss_reason="FAMILY_ABSENT"),
    ]
    advice = contextual_gain_warning(day, 8.0, previous, thr, [])
    assert advice == {
        "code": "GAIN_DESPITE_THR_ILLNESS",
        "message_en": "Unusual weight gain inconsistent with illness/THR log",
        "message_hi": "असामान्य वजन वृद्धि — बीमारी/राशन रिकॉर्ड से मेल नहीं खाती",
    }
    assert contextual_gain_warning(day, 7.9, previous, thr, []) is None
    assert contextual_gain_warning(day + timedelta(days=1), 8.0, previous, thr, []) is None
    thr[1].miss_reason = "STOCKOUT"
    assert contextual_gain_warning(day, 8.0, previous, thr, []) is None
    illness = Illness(start=day - timedelta(days=14), type="DIARRHOEA", severity="MILD")
    assert contextual_gain_warning(day, 8.0, previous, thr, [illness]) == advice
    illness.start = day + timedelta(days=1)
    assert contextual_gain_warning(day, 8.0, previous, thr, [illness]) is None


def test_rapid_entry_uses_a_rolling_window_and_distinct_children():
    start = datetime(2026, 10, 15, 5, 12, 57, tzinfo=timezone.utc)
    entries = [(start + timedelta(seconds=i * 20), "aww", f"chd_{i}") for i in range(10)]
    batch, = rapid_entry_batches(reversed(entries))
    assert batch["child_count"] == 10
    assert batch["end"] - batch["start"] == timedelta(minutes=3)
    assert not rapid_entry_batches(entries[:-1] + [(entries[-1][0], "aww", "chd_0")])
    assert not rapid_entry_batches(entries[:-1] + [(entries[-1][0], "other_worker", "chd_9")])
    assert not rapid_entry_batches(entries[:-1] + [(entries[-1][0] + timedelta(seconds=1), "aww", "chd_9")])
    rollover = datetime(2026, 10, 15, 18, 29, tzinfo=timezone.utc)
    assert not rapid_entry_batches(
        (rollover + timedelta(seconds=i * 20), "aww", f"chd_{i}") for i in range(10)
    )


def test_ward_uniform_growth_requires_same_increment_at_80_percent():
    def readings(weights):
        return [Measurement(date=date(2026, month, 1), weight_kg=weight) for month, weight in zip((8, 9, 10), weights)]

    smooth = [readings((6.3, 6.5, 6.7)) for _ in range(4)]
    varied = [readings((6.3, 6.1, 6.8))]
    assert _uniform_growth(smooth + varied) == {
        "weight_increment_kg": 0.2, "matching_children": 4, "eligible_children": 5,
    }
    assert _uniform_growth(smooth + varied * 2) is None
    same_month = [Measurement(date=date(2026, 8, day), weight_kg=6.3) for day in (1, 2, 3)]
    assert _uniform_growth(smooth + varied + [same_month]) is None
    assert _uniform_growth([readings((6.3, 6.3, 6.3))]) is None


def test_thr_reconciliation_uses_allocated_stock_and_open_stockout_logs():
    stock = ThrStock(opening_packets=10, received=15, issued=26)
    assert _thr_mismatch(stock, [], False)["allocated_packets"] == 25
    stock.issued = 24
    assert _thr_mismatch(stock, [], True) is None
    collected = [Thr(collected=True, packets_given=12), Thr(collected=True, packets_given=12)]
    assert _thr_mismatch(stock, collected, True)["open_stockout"]
    assert _thr_mismatch(stock, collected, False) is None
