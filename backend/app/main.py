from contextlib import asynccontextmanager
import logging
import os
import re
from typing import Union

from dotenv import find_dotenv, load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError, ProgrammingError, TimeoutError as PoolTimeoutError

from app.api.v1.router import api_router
from app.services.rag import guideline_kb_chunk_count

load_dotenv(find_dotenv(usecwd=True))

@asynccontextmanager
async def lifespan(_app: FastAPI):
    guideline_kb_chunk_count()
    yield


app = FastAPI(title="Nanha Kadam API", version=os.getenv("SCHEMA_VERSION", "0.1.0"), lifespan=lifespan)
configured_origins = [origin for item in os.getenv("CORS_ALLOWED_ORIGINS", "").split(",")
                      if (origin := item.strip().rstrip("/")) and origin != "*"]
local_origin = re.compile(r"https?://(localhost|127\.0\.0\.1)(:\d+)?")
app.add_middleware(
    CORSMiddleware,
    allow_origins=configured_origins,
    allow_origin_regex=local_origin.pattern,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(api_router, prefix="/api/v1")


@app.exception_handler(Exception)
async def unexpected_api_error(request: Request, exc: Exception):
    # Starlette's outer error handler runs outside the CORS middleware.
    origin = request.headers.get("origin", "")
    headers = {"Vary": "Origin", "Cache-Control": "no-store"}
    if origin in configured_origins or local_origin.fullmatch(origin):
        headers.update({"Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true"})
    logging.getLogger(__name__).error("Unhandled API error (%s)", type(exc).__name__)
    return JSONResponse(status_code=500, content={"detail": "Internal server error"}, headers=headers)


@app.exception_handler(OperationalError)
@app.exception_handler(PoolTimeoutError)
async def database_unavailable(request: Request, exc: Union[OperationalError, ProgrammingError, PoolTimeoutError]):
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


@app.exception_handler(ProgrammingError)
async def database_schema_error(request: Request, exc: ProgrammingError):
    if getattr(exc.orig, "sqlstate", None) == "42P01":  # PostgreSQL undefined table
        return await database_unavailable(request, exc)
    return await unexpected_api_error(request, exc)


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
