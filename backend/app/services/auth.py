"""JWT authentication and role-based access control helpers."""

from __future__ import annotations

import hashlib
import bcrypt
from functools import lru_cache
from hmac import compare_digest, digest
import os
from secrets import token_urlsafe
from datetime import datetime, timedelta, timezone
from typing import Optional, Any

from fastapi import Depends, HTTPException, status
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwk, jwt
from sqlalchemy.orm import Session

from app.db.session import SessionLocal
from app.models.core import User
from app.models.schema_meta import SchemaMeta

JWT_ALGORITHM = os.getenv("JWT_ALGORITHM", "HS256")
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24
OFFLINE_ACCESS_DAYS = 7
_PIN_HASH_SCHEME = "pbkdf2-sha256-600000"
_DEMO_SIGNING_KEY = token_urlsafe(32)

_DEMO_ACCOUNTS = {
    **{f"usr_aww_{ward}": ("AWW", f"ward_{ward}") for ward in range(1, 6)},
    "usr_sup_01": ("MUKHYA_SEVIKA", None),
}

_bearer_scheme = HTTPBearer(auto_error=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def is_demo_mode_enabled() -> bool:
    return os.getenv("DEMO_MODE", "").strip().lower() in {"1", "true", "yes"}


def _jwt_signing_key() -> str:
    key = os.getenv("JWT_SECRET_KEY", "").strip()
    if len(key.encode("utf-8")) >= 32:
        return key
    if is_demo_mode_enabled():
        # Single-process demos can start without a configured secret.
        return _DEMO_SIGNING_KEY
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication signing key is not configured",
    )


def create_access_token(data: dict[str, Any], expires_delta: Optional[timedelta] = None) -> str:
    to_encode = dict(data)
    expire = datetime.now(timezone.utc) + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode["exp"] = expire
    to_encode["demo_mode"] = is_demo_mode_enabled()
    return jwt.encode(to_encode, _jwt_signing_key(), algorithm=JWT_ALGORITHM)


@lru_cache(maxsize=1)
def _offline_signing_key(secret: str) -> ec.EllipticCurvePrivateKey:
    # Derive a separate key for offline grants. The API signing secret stays on the server.
    p256_order = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
    seed = digest(secret.encode(), b"nanha-kadam/offline-access/v1", "sha256")
    return ec.derive_private_key(int.from_bytes(seed, "big") % (p256_order - 1) + 1, ec.SECP256R1())


def create_offline_access(profile: dict[str, Any]) -> dict[str, Any]:
    key = _offline_signing_key(_jwt_signing_key())
    now = datetime.now(timezone.utc)
    claims = {
        **profile,
        "aud": "nanha-kadam-offline",
        "iat": now,
        "exp": now + timedelta(days=OFFLINE_ACCESS_DAYS),
    }
    return {
        "grant": jwt.encode(claims, key, algorithm="ES256"),
        "public_key": jwk.construct(key.public_key(), algorithm="ES256").to_dict(),
    }


def _hash_pin(pin: str, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt, 600_000).hex()


def _matches_pin(pin: str, stored: str) -> bool:
    if stored.startswith("$2"):
        try:
            return bcrypt.checkpw(pin.encode("utf-8"), stored.encode("ascii"))
        except (ValueError, UnicodeError):
            return False
    if "$" not in stored:
        # Existing accounts can continue to sign in with their previously provisioned PIN.
        return compare_digest(stored, hashlib.sha256(pin.encode("utf-8")).hexdigest())
    try:
        scheme, salt, digest = stored.split("$", 2)
        if scheme != _PIN_HASH_SCHEME:
            return False
        return compare_digest(digest, _hash_pin(pin, bytes.fromhex(salt)))
    except ValueError:
        return False


def set_user_pin(db: Session, user_id: str, pin: str) -> None:
    db.merge(
        SchemaMeta(
            key=f"user_pin:{user_id}",
            value=bcrypt.hashpw(pin.encode("utf-8"), bcrypt.gensalt()).decode("ascii"),
            applied_at=datetime.now(timezone.utc),
        )
    )


def authenticate_user(db: Session, user_id: str, pin: str) -> Optional[User]:
    user = db.get(User, user_id)
    if user is None:
        return None
    pin_row = db.get(SchemaMeta, f"user_pin:{user_id}")
    if pin_row is not None:
        if not _matches_pin(pin, pin_row.value):
            return None
        if not pin_row.value.startswith("$2"):
            set_user_pin(db, user_id, pin)
            db.commit()
        return user
    if is_demo_mode_enabled() and _DEMO_ACCOUNTS.get(user_id) == (user.role, user.ward_id):
        return user if pin in {"1234", "0000", "2026"} else None
    return None


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing bearer token",
        )
    try:
        payload = jwt.decode(
            credentials.credentials, _jwt_signing_key(),
            algorithms=[JWT_ALGORITHM], options={"verify_exp": False},
        )
        user_id: Optional[str] = payload.get("sub")
        expires_at = payload.get("exp")
        if not user_id or type(expires_at) is not int or payload.get("demo_mode") is not is_demo_mode_enabled():
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token payload")
    except JWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired token") from exc

    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found")
    if (payload.get("role"), payload.get("ward_id")) != (user.role, user.ward_id):
        raise HTTPException(status_code=401, detail="Account scope changed")
    # Check the account first so only a still-valid account can keep its offline grant after API expiry.
    if expires_at <= datetime.now(timezone.utc).timestamp():
        raise HTTPException(status_code=401, detail="Session expired")
    return user


def enforce_ward_scope(user: User, requested_ward_id: Optional[str]) -> Optional[str]:
    """Restrict AWW users to their assigned ward; allow MUKHYA_SEVIKA/ADMIN sector-wide."""
    if user.role == "AWW":
        if not user.ward_id:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="AWW has no assigned ward")
        if requested_ward_id and requested_ward_id != user.ward_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="AWW cannot access another ward",
            )
        return user.ward_id
    return requested_ward_id
