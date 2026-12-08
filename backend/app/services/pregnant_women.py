"""Read-only pregnancy profiles."""

from typing import Any, Optional

from sqlalchemy.orm import Session

from app.models.core import PregnantWoman


def _profile(row: PregnantWoman) -> dict[str, Any]:
    return {column.name: getattr(row, column.name) for column in row.__table__.columns}


def list_pregnant_women(db: Session) -> list[dict[str, Any]]:
    rows = (
        db.query(PregnantWoman)
        .filter(PregnantWoman.deleted_at.is_(None))
        .order_by(PregnantWoman.id)
        .all()
    )
    return [_profile(row) for row in rows]


def get_pregnant_woman(db: Session, woman_id: str) -> Optional[dict[str, Any]]:
    row = db.get(PregnantWoman, woman_id)
    return _profile(row) if row is not None and row.deleted_at is None else None
