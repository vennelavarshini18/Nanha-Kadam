from enum import Enum


class Role(str, Enum):
    AWW = "AWW"
    MUKHYA_SEVIKA = "MUKHYA_SEVIKA"
    ADMIN = "ADMIN"


class Sex(str, Enum):
    M = "M"
    F = "F"


class Tier(str, Enum):
    GREEN = "GREEN"
    YELLOW = "YELLOW"
    RED = "RED"


class L1Class(str, Enum):
    NORMAL = "NORMAL"
    MAM = "MAM"
    SAM = "SAM"


class L2Flag(str, Enum):
    FLATLINE = "FLATLINE"
    SILENT_DROPOFF = "SILENT_DROPOFF"
    MISSED_VACCINE = "MISSED_VACCINE"
    HCM_DROPOFF = "HCM_DROPOFF"


class MeasType(str, Enum):
    LENGTH = "LENGTH"
    HEIGHT = "HEIGHT"


class EntryMethod(str, Enum):
    VOICE = "VOICE"
    TYPED = "TYPED"


class ThrMissReason(str, Enum):
    STOCKOUT = "STOCKOUT"
    FAMILY_ABSENT = "FAMILY_ABSENT"
    MIGRATED = "MIGRATED"
    UNKNOWN = "UNKNOWN"


class IllnessType(str, Enum):
    FEVER = "FEVER"
    DIARRHOEA = "DIARRHOEA"
    COUGH = "COUGH"
    VOMITING = "VOMITING"
    LETHARGY = "LETHARGY"


class ImmunisationStatus(str, Enum):
    UPCOMING = "UPCOMING"
    DUE = "DUE"
    PENDING = "PENDING"
    GIVEN = "GIVEN"
    OVERDUE = "OVERDUE"
    UNKNOWN = "UNKNOWN"


class ImmunisationSource(str, Enum):
    CARD = "CARD"
    ASHA = "ASHA"
    ANM = "ANM"
    WORKER_REPORT = "WORKER_REPORT"
    UNKNOWN = "UNKNOWN"


class VisitType(str, Enum):
    HOME_VISIT = "HOME_VISIT"
    FOLLOW_UP = "FOLLOW_UP"
    NRC_CHECK = "NRC_CHECK"


class GpsStatus(str, Enum):
    VERIFIED = "VERIFIED"
    WEAK = "WEAK"
    UNVERIFIED = "UNVERIFIED"


class ActionStatus(str, Enum):
    OPEN = "OPEN"
    DONE = "DONE"
    RE_MEASURED = "RE_MEASURED"
    ESCALATED = "ESCALATED"


class ReferralStatus(str, Enum):
    GENERATED = "GENERATED"
    SENT = "SENT"
    ADMITTED = "ADMITTED"
    DISCHARGED = "DISCHARGED"


class TrainingStatus(str, Enum):
    NOT_STARTED = "NOT_STARTED"
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
