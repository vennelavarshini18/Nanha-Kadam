import os

from dotenv import find_dotenv, load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.router import api_router

load_dotenv(find_dotenv(usecwd=True))

app = FastAPI(title="Nanha Kadam API", version=os.getenv("SCHEMA_VERSION", "0.1.0"))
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
