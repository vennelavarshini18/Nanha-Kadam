"""Prepare the Render database before starting the API."""

from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db.session import engine
from app.services.auth import is_demo_mode_enabled
from app.services.seed_db import seed_database_from_village


def main() -> None:
    if engine.dialect.name != "postgresql":
        raise SystemExit("Render startup requires a PostgreSQL DATABASE_URL.")

    with engine.begin() as connection:
        # Serialize overlapping starts against the same database, including first-time seeding.
        connection.execute(text("SELECT pg_advisory_xact_lock(6809542809355402383)"))
        migration_config = Config("backend/alembic.ini")
        migration_config.attributes["connection"] = connection
        command.upgrade(migration_config, "head")

        if is_demo_mode_enabled():
            with Session(bind=connection, join_transaction_mode="rollback_only") as db:
                result = seed_database_from_village(db, demo_bundle=True)
            print(f"Demo database: {result}", flush=True)


if __name__ == "__main__":
    main()
