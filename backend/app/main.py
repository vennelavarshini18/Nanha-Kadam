import logging
import os
from contextlib import asynccontextmanager
from typing import Union

from dotenv import find_dotenv, load_dotenv
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError, TimeoutError as PoolTimeoutError

from app.api.v1.router import api_router
from app.utils.crypto import load_key

load_dotenv(find_dotenv(usecwd=True))

@asynccontextmanager
async def lifespan(app: FastAPI):
    load_key()
    logging.getLogger("uvicorn.access").disabled = True
    yield


app = FastAPI(title="Nanha Kadam API", version=os.getenv("SCHEMA_VERSION", "0.1.0"), lifespan=lifespan)


@app.middleware("http")
async def protect_responses(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception:
        logging.getLogger(__name__).error("Request failed")
        response = JSONResponse({"detail": "Request failed"}, status_code=500)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    return JSONResponse({"detail": "Invalid request"}, status_code=422)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://127.0.0.1:5174",
    ],
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(api_router, prefix="/api/v1")


@app.exception_handler(OperationalError)
@app.exception_handler(PoolTimeoutError)
async def database_unavailable(request: Request, exc: Union[OperationalError, PoolTimeoutError]):
    logging.getLogger(__name__).warning("Database unavailable")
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
