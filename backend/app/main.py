import logging
import os
from typing import Union

from dotenv import find_dotenv, load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError, TimeoutError as PoolTimeoutError

from app.api.v1.router import api_router

load_dotenv(find_dotenv(usecwd=True))

app = FastAPI(title="Nanha Kadam API", version=os.getenv("SCHEMA_VERSION", "0.1.0"))
configured_origins = [origin.strip().rstrip("/") for origin in os.getenv("CORS_ALLOWED_ORIGINS", "").split(",")]
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin for origin in configured_origins if origin and origin != "*"],
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(api_router, prefix="/api/v1")


@app.exception_handler(OperationalError)
@app.exception_handler(PoolTimeoutError)
async def database_unavailable(request: Request, exc: Union[OperationalError, PoolTimeoutError]):
    sqlstate = getattr(getattr(exc, "orig", None), "sqlstate", None)
    logging.getLogger(__name__).warning(
        "Database unavailable during %s %s (%s)", request.method, request.url.path,
        sqlstate or type(exc).__name__,
    )
    return JSONResponse(
        status_code=503,
        content={"detail": "Database temporarily unavailable"},
        headers={"Retry-After": "30"},
    )


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "project": "nanha-kadam",
        "schema_version": os.getenv("SCHEMA_VERSION", "0.1.0"),
    }


@app.get("/about/ai")
def about_ai_root() -> dict[str, object]:
    from app.services.llm_gateway import get_about_ai_payload

    return get_about_ai_payload()
