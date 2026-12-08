import os

from dotenv import find_dotenv, load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

load_dotenv(find_dotenv(usecwd=True))

database_url = os.getenv("DATABASE_URL", "sqlite:///./nanha_kadam.db")
url = make_url(database_url)
if url.drivername in {"postgres", "postgresql"}:
    url = url.set(drivername="postgresql+psycopg")

engine_options = {"hide_parameters": True}
if url.get_backend_name() == "sqlite":
    engine_options["connect_args"] = {"check_same_thread": False}
elif url.get_driver_name() == "psycopg":
    # Probe pooled connections before using them, especially after idle periods.
    engine_options.update(
        pool_pre_ping=True,
        pool_recycle=300,
        connect_args={
            "connect_timeout": 8,
            "keepalives_idle": 20,
            "keepalives_interval": 5,
            "keepalives_count": 3,
        },
    )
engine = create_engine(url, **engine_options)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
