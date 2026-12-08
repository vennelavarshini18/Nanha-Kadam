from datetime import date

import pytest

from app.services import impact_story as story


def october(day: int) -> date:
    return date(2026, 10, day)


def evidence() -> dict:
    return {
        "names": {"a": ("आशा", "Asha"), "b": ("रवि", "Ravi")},
        "households": {"a": "hh-a", "b": "hh-b"},
        "measurements": [
            {"child_id": "a", "date": october(8), "weight_kg": 7},
            {"child_id": "b", "date": october(10), "weight_kg": 6},
        ],
        "risks": [
            {"child_id": "a", "asof": october(7), "tier": "YELLOW", "l1_class": "MAM", "l2_flags": []},
            {"child_id": "a", "asof": october(12), "tier": "GREEN", "l1_class": "NORMAL", "l2_flags": []},
            {"child_id": "b", "asof": october(8), "tier": "YELLOW", "l1_class": "NORMAL", "l2_flags": ["FLATLINE"]},
            {"child_id": "b", "asof": october(14), "tier": "YELLOW", "l1_class": "MAM", "l2_flags": []},
        ],
        "work": [
            {"child_id": "a", "date": october(9), "kind": "HOME_VISIT"},
            {"child_id": "b", "date": october(10), "kind": "REMEASURE"},
        ],
        "actions": [
            {"child_id": "b", "created": october(7), "due": october(15), "resolved": october(10),
             "status": "DONE", "overridden": False, "trigger": "FLATLINE"},
            {"child_id": "b", "created": october(14), "due": october(20), "resolved": None,
             "status": "OPEN", "overridden": False, "trigger": "MISSED_VACCINE"},
            {"child_id": "a", "created": october(12), "due": october(21), "resolved": None,
             "status": "OPEN", "overridden": False, "trigger": "FLATLINE"},
        ],
        "attendance": [october(9), october(10)],
        "supply_gaps": [(october(8), "LATE_DELIVERY")],
    }


def fallback(selection: story.StorySelection, variant: int = 0) -> tuple[dict[str, str], dict[str, str]]:
    pairs = story._praise_options(selection)
    step = story._next_options(selection)
    draft = dict(zip(story._FIELDS, (*pairs[variant], *step)))
    return draft, story._render_story_text(draft, selection, pairs, step)


def test_story_uses_evidence_priority_and_each_fallback_is_bilingual():
    rows = evidence()
    end = october(20)
    for expected in ("RECOVERY", "EARLY_CATCH", "FOLLOW_THROUGH", "EFFORT_UNDER_CONSTRAINT", "STEADY_WORK", "FRESH_START"):
        selected = story.select_impact_story(rows, end)
        assert selected.kind == expected
        for index, _ in enumerate(story._praise_options(selected)):
            draft, rendered = fallback(selected, index)
            assert all(rendered[key] for key in story._FIELDS)
            assert all(not story._banned().search(text) and "{" not in text for text in rendered.values())
        if expected == "RECOVERY":
            assert selected.facts == {"child": "{child_1}", "activity": "HOME_VISIT", "outcome": "TIER"}
            assert selected.next_child == "{child_2}"
            assert selected.next_step == "VACCINATION"
            assert "Asha" in rendered["praise_en"] and "Ravi" in rendered["next_step_en"]
            rows["risks"] = [row for row in rows["risks"] if row["child_id"] != "a"]
        elif expected == "EARLY_CATCH":
            assert selected.facts["days"] == 6
            rows["risks"] = []
        elif expected == "FOLLOW_THROUGH":
            assert selected.facts["n"] == 1
            rows["actions"] = [row for row in rows["actions"] if not row["resolved"]]
        elif expected == "EFFORT_UNDER_CONSTRAINT":
            assert selected.facts["supply_gap"] == "LATE_DELIVERY"
            rows["supply_gaps"] = []
        elif expected == "STEADY_WORK":
            rows["attendance"] = []
        else:
            assert not selected.facts
            assert "0" not in rendered["praise_hi"] + rendered["praise_en"]


def test_story_requires_work_before_an_outcome_and_uses_a_real_weight_rebound():
    rows = evidence()
    rows["risks"] = [row for row in rows["risks"] if row["child_id"] == "a"]
    rows["work"] = [{"child_id": "a", "date": october(13), "kind": "HOME_VISIT"}]
    assert story.select_impact_story(rows, october(20)).kind == "FOLLOW_THROUGH"
    rows["measurements"] = [
        {"child_id": "a", "date": october(day), "weight_kg": weight}
        for day, weight in [(2, 7), (8, 7), (15, 7.3)]
    ]
    selected = story.select_impact_story(rows, october(20))
    assert selected.kind == "RECOVERY" and selected.facts["outcome"] == "WEIGHT_GAIN"


@pytest.mark.parametrize(("field", "text"), [
    ("praise_hi", "{child_1} के ९९ फॉलो-अप हुए।"),
    ("praise_en", "{child_3} gained weight."),
    ("praise_en", "Someone Else gained weight."),
    ("praise_hi", "यह सबसे अच्छी कार्यकर्ता हैं।"),
    ("praise_en", "You are behind and your streak failed."),
    ("praise_hi", "राशन न पहुँचने में आपकी गलती थी।"),
    ("praise_en", "You must do more."),
    ("praise_en", "One sentence. Another sentence. A third sentence."),
    ("next_step_en", "Check the card. Record a visit."),
    ("praise_en", "x" * 301),
    ("praise_hi", "{child_1} के घर में महामारी दर्ज है।"),
])
def test_story_validator_rejects_new_claims_placeholders_or_disallowed_tone(field, text):
    selection = story.select_impact_story(evidence(), october(20))
    draft, _ = fallback(selection)
    with pytest.raises(ValueError):
        story._render_story_text({**draft, field: text}, selection, story._praise_options(selection), story._next_options(selection))


def test_story_effort_counts_families_once_and_excludes_work_before_the_gap():
    rows = evidence()
    rows["risks"] = []
    rows["actions"] = []
    rows["households"]["b"] = rows["households"]["a"]
    rows["work"] = [
        {"child_id": "b", "date": october(7), "kind": "HOME_VISIT"},
        {"child_id": "a", "date": october(9), "kind": "COUNSELLING"},
        {"child_id": "b", "date": october(10), "kind": "COUNSELLING"},
    ]
    selected = story.select_impact_story(rows, october(20))
    assert selected.facts == {"n": 1, "work": "COUNSELLING", "supply_gap": "LATE_DELIVERY"}
