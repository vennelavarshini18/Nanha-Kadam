"""Pydantic schemas for Lactating Mothers (0-6 Months Postpartum) workflow."""

from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


DeliveryType = Literal["Normal", "C-Section"]
DeliveryPlace = Literal["Hospital", "Home"]
YesNo = Literal["Yes", "No"]
EbfStatus = Literal["Active", "Mixed feeding", "Stopped"]
ThrStatus = Literal["Received", "Pending", "Stockout"]
TriageStatus = Literal["Urgent", "Watch", "Healthy"]


class PncVisitEntry(BaseModel):
    completed: bool = False
    date: Optional[str] = None
    overdue: bool = False


class PncVisits(BaseModel):
    day1: PncVisitEntry = Field(default_factory=PncVisitEntry)
    day3: PncVisitEntry = Field(default_factory=PncVisitEntry)
    day7: PncVisitEntry = Field(default_factory=PncVisitEntry)
    day14: PncVisitEntry = Field(default_factory=PncVisitEntry)
    day21: PncVisitEntry = Field(default_factory=PncVisitEntry)
    day28: PncVisitEntry = Field(default_factory=PncVisitEntry)
    day42: PncVisitEntry = Field(default_factory=PncVisitEntry)


class PostpartumDangerSigns(BaseModel):
    heavy_bleeding_or_foul_discharge: bool = False
    high_fever: bool = False
    mastitis_breast_swelling: bool = False
    severe_dizziness_or_breathlessness: bool = False
    persistent_sadness_or_distress: bool = False


class LactatingMotherBase(BaseModel):
    id: str
    name: str
    name_hi: Optional[str] = None
    delivery_date: str
    postpartum_days: int
    delivery_type: DeliveryType
    delivery_place: DeliveryPlace
    linked_child_id: Optional[str] = None
    linked_child_name: Optional[str] = None
    linked_child_age_months: Optional[int] = None

    hb_g_dl: float
    weight_kg: float
    maternal_muac_cm: float
    bp_systolic: int
    bp_diastolic: int

    pnc_visits: PncVisits = Field(default_factory=PncVisits)

    early_initiation_1hr: YesNo = "Yes"
    ebf_status: EbfStatus = "Active"
    lactation_issues: list[str] = Field(default_factory=list)

    postpartum_ifa_adherent: bool = True
    postpartum_calcium_adherent: bool = True
    thr_status: ThrStatus = "Received"
    extra_meal_hydration_counselled: bool = True

    danger_signs: PostpartumDangerSigns = Field(default_factory=PostpartumDangerSigns)


class LactatingMotherResponse(LactatingMotherBase):
    postpartum_age_label: str
    triage_status: TriageStatus
    tier: Literal["RED", "YELLOW", "GREEN"]
    preview_en: str
    preview_hi: str


class LactatingMotherUpdate(BaseModel):
    hb_g_dl: Optional[float] = None
    weight_kg: Optional[float] = None
    maternal_muac_cm: Optional[float] = None
    bp_systolic: Optional[int] = None
    bp_diastolic: Optional[int] = None
    pnc_visits: Optional[PncVisits] = None
    early_initiation_1hr: Optional[YesNo] = None
    ebf_status: Optional[EbfStatus] = None
    lactation_issues: Optional[list[str]] = None
    postpartum_ifa_adherent: Optional[bool] = None
    postpartum_calcium_adherent: Optional[bool] = None
    thr_status: Optional[ThrStatus] = None
    extra_meal_hydration_counselled: Optional[bool] = None
    danger_signs: Optional[PostpartumDangerSigns] = None
