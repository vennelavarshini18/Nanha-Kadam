"""Authenticated encryption for persisted application data."""

import base64
import binascii
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy import JSON, Text, TypeDecorator

PREFIX = "enc:v1:"


class DataEncryptionError(RuntimeError):
    """A storage encryption error whose message contains no input data."""


def load_key():
    try:
        key = base64.b64decode(os.environ.get("DATA_ENCRYPTION_KEY", ""), validate=True)
    except (ValueError, binascii.Error):
        key = b""
    if len(key) != 32:
        raise DataEncryptionError("DATA_ENCRYPTION_KEY must be a Base64-encoded 32-byte key")
    return key


def encrypt_text(value, context, *, key=None):
    if value is None:
        return None
    nonce = os.urandom(12)
    data = AESGCM(load_key() if key is None else key).encrypt(
        nonce, value.encode("utf-8"), context.encode("utf-8")
    )
    return PREFIX + base64.b64encode(nonce + data).decode("ascii")


def decrypt_text(value, context, *, key=None):
    if value is None or not value.startswith("enc:"):
        return value
    try:
        if not value.startswith(PREFIX):
            raise ValueError
        data = base64.b64decode(value[len(PREFIX):], validate=True)
        return AESGCM(load_key() if key is None else key).decrypt(
            data[:12], data[12:], context.encode("utf-8")
        ).decode("utf-8")
    except (ValueError, InvalidTag, binascii.Error):
        raise DataEncryptionError("Stored field authentication failed") from None


class EncryptedText(TypeDecorator):
    impl = Text
    cache_ok = True

    def __init__(self, context):
        self.context = context
        super().__init__()

    def process_bind_param(self, value, dialect):
        return encrypt_text(value, self.context)

    def process_result_value(self, value, dialect):
        return decrypt_text(value, self.context)


class EncryptedJsonText(TypeDecorator):
    """Encrypt string members of a list, or one named member of a JSON object."""

    impl = JSON
    cache_ok = True

    def __init__(self, context, member=None):
        self.context = context
        self.member = member
        super().__init__()

    def transform(self, value, transform):
        if value is None:
            return None
        if self.member is None:
            return [transform(item, self.context) for item in value]
        if self.member in value:
            return {**value, self.member: transform(value[self.member], self.context)}
        return value

    def process_bind_param(self, value, dialect):
        return self.transform(value, encrypt_text)

    def process_result_value(self, value, dialect):
        return self.transform(value, decrypt_text)
