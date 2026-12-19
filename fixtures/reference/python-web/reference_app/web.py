from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from reference_app.domain import health

app = FastAPI(openapi_url=None)
app.get("/api/health")(health)
app.mount("/", StaticFiles(directory=Path(__file__).with_name("static"), html=True))
