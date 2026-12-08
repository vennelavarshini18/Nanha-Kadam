"""Backfill or rotate encrypted columns with the API stopped."""

import argparse
import base64
from getpass import getpass
from pathlib import Path
import sys

from sqlalchemy import MetaData, Table, and_, select, update

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db.base import Base
from app.db.session import engine
from app import models
from app.utils.crypto import EncryptedJsonText, EncryptedText, decrypt_text, encrypt_text, load_key


def backfill(connection, key, replacement=None):
    def convert(value, context):
        if value is None:
            return None
        plain = decrypt_text(value, context, key=key)
        if replacement is None and value.startswith("enc:"):
            return value
        return encrypt_text(plain, context, key=key if replacement is None else replacement)

    count = 0
    metadata = MetaData()
    for model in Base.metadata.sorted_tables:
        protected = [column for column in model.columns
                     if isinstance(column.type, (EncryptedText, EncryptedJsonText))]
        if not protected:
            continue
        raw = Table(model.name, metadata, autoload_with=connection)
        keys = list(raw.primary_key.columns)
        columns = [raw.c[column.name] for column in protected]
        rows = connection.execute(select(*keys, *columns)).mappings()
        for row in rows:
            changes = {}
            for column in protected:
                old = row[column.name]
                kind = column.type
                new = (kind.transform(old, convert) if isinstance(kind, EncryptedJsonText)
                       else convert(old, kind.context))
                if new != old:
                    changes[column.name] = new
            if changes:
                where = and_(*(key == row[key.name] for key in keys))
                connection.execute(update(raw).where(where).values(**changes))
                count += 1
    return count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rotate", action="store_true")
    args = parser.parse_args()
    try:
        key = load_key()
        replacement = None
        if args.rotate:
            replacement = base64.b64decode(getpass("New Base64 key: "), validate=True)
            if len(replacement) != 32 or replacement == key:
                raise ValueError
        with engine.begin() as connection:
            count = backfill(connection, key, replacement)
    except Exception:
        print("Encryption migration failed. Changes were rolled back.", file=sys.stderr)
        return 1
    print(f"Updated {count} rows.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
