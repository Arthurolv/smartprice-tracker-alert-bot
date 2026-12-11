"""API de consulta ao histórico de preços do SmartPrice."""

from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta
import logging
import os
from pathlib import Path
import sqlite3
from typing import Annotated
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Path as PathParam, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import pandas as pd
from pydantic import BaseModel, Field
import requests

from .analysis import analyze, moving_average_30d
from .sources import Product, StoreResult, collect_steam, search_steam
from .storage import open_database, read_history, save_quotes
from .transform import clean_quotes


ROOT = Path(__file__).resolve().parent.parent
DASHBOARD = ROOT / "frontend"
LOG = logging.getLogger(__name__)
AppId = Annotated[int, PathParam(gt=0, le=2**32 - 1)]

PRODUCT_SNAPSHOTS = """
    SELECT p.app_id, p.name, p.currency, p.url, p.target_cents,
           h.day AS observed_on, h.price_cents AS current_price_cents,
           h.price_cents <= p.target_cents AS target_reached
    FROM products p
    LEFT JOIN price_history h
        ON h.app_id = p.app_id AND h.day = (
            SELECT MAX(day) FROM price_history WHERE app_id = p.app_id
        )
"""


class Health(BaseModel):
    status: str


class WatchRequest(BaseModel):
    app_id: int = Field(gt=0, le=2**32 - 1, strict=True)
    target_cents: int = Field(ge=0, le=2**31 - 1, strict=True)


class ProductSnapshot(BaseModel):
    app_id: int
    name: str
    currency: str
    url: str
    target_cents: int
    observed_on: date | None
    current_price_cents: int | None
    target_reached: bool | None


class ProductDetails(ProductSnapshot):
    min_price_cents: int | None = None
    mean_30d_cents: float | None = None
    samples_30d: int = 0
    classification: str | None = None


class PricePoint(BaseModel):
    day: date
    price_cents: int
    mean_30d_cents: float | None


class PriceHistory(BaseModel):
    app_id: int
    currency: str
    start: date | None = None
    end: date | None = None
    points: list[PricePoint]


@contextmanager
def read_database(path: Path) -> Iterator[sqlite3.Connection]:
    # Abre um snapshot de leitura por requisição e acompanha as gravações do ETL.
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=5)) as connection:
        connection.row_factory = sqlite3.Row
        connection.execute("BEGIN")
        yield connection


def get_product(connection: sqlite3.Connection, app_id: int) -> ProductSnapshot:
    row = connection.execute(PRODUCT_SNAPSHOTS + " WHERE p.app_id = ?", (app_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Produto não encontrado.")
    return ProductSnapshot.model_validate(dict(row))


def create_app(database_path: Path | None = None) -> FastAPI:
    load_dotenv(ROOT / ".env")
    database = (database_path or ROOT / os.getenv("SMARTPRICE_DB_PATH", "data/prices.sqlite3")).resolve()
    app = FastAPI(
        title="SmartPrice Tracker API",
        version="1.0.0",
        description="Catálogo, preços observados e histórico da Steam Brasil.",
    )
    origins = [origin.strip() for origin in os.getenv("SMARTPRICE_CORS_ORIGINS", "").split(",") if origin.strip()]
    if origins:
        app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET"])
    app.mount("/assets", StaticFiles(directory=DASHBOARD), name="dashboard-assets")

    @app.get("/", include_in_schema=False)
    def dashboard() -> FileResponse:
        return FileResponse(DASHBOARD / "index.html")

    @app.exception_handler(sqlite3.Error)
    @app.exception_handler(pd.errors.DatabaseError)
    async def database_error(_request: Request, exc: sqlite3.Error | pd.errors.DatabaseError) -> JSONResponse:
        LOG.warning("Falha ao consultar o SQLite: %s", exc)
        return JSONResponse(status_code=503, content={"detail": "Histórico de preços indisponível."})

    @app.get("/health", summary="Verificar acesso ao banco")
    def health() -> Health:
        with read_database(database) as connection:
            connection.execute(PRODUCT_SNAPSHOTS + " LIMIT 0")
        return Health(status="ok")

    @app.get("/api/v1/steam/search", summary="Pesquisar o catálogo da Steam Brasil")
    def search_store(q: Annotated[str, Query(min_length=2, max_length=100)]) -> list[StoreResult]:
        query = q.strip()
        if len(query) < 2:
            raise HTTPException(status_code=422, detail="Digite pelo menos dois caracteres.")
        try:
            return search_steam(query)
        except (requests.RequestException, ValueError) as exc:
            raise HTTPException(status_code=502, detail="A Steam está indisponível para busca. Tente novamente.") from exc

    @app.post("/api/v1/products", status_code=201, summary="Cadastrar um jogo pelo painel local")
    def watch_product(payload: WatchRequest, request: Request) -> ProductSnapshot:
        loopback = {"localhost", "127.0.0.1", "::1"}
        if (
            request.client is None
            or request.client.host not in loopback
            or request.url.hostname not in loopback
            or request.headers.get("origin") != str(request.base_url).rstrip("/")
        ):
            raise HTTPException(status_code=403, detail="Cadastre jogos pelo painel aberto no endereço local.")
        product = Product(payload.app_id, payload.target_cents)
        day = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
        quotes, failures = collect_steam([product], day, games_only=True)
        cleaned, _ = clean_quotes(quotes)
        if cleaned.empty:
            reason = failures.get(product.app_id)
            if reason and reason.startswith("requisição Steam falhou"):
                raise HTTPException(status_code=502, detail="Falha ao consultar o jogo na Steam. Tente novamente.")
            raise HTTPException(status_code=422, detail="Escolha um jogo base com preço de compra publicado em reais.")
        with closing(open_database(database)) as connection:
            # Mantém a verificação de duplicidade e a gravação na mesma transação.
            connection.execute("BEGIN IMMEDIATE")
            if connection.execute("SELECT 1 FROM products WHERE app_id = ?", (product.app_id,)).fetchone():
                raise HTTPException(status_code=409, detail="Este jogo já está no histórico do SmartPrice.")
            save_quotes(connection, cleaned, [product], dashboard_app_id=product.app_id)
            connection.row_factory = sqlite3.Row
            return get_product(connection, product.app_id)

    @app.get("/api/v1/products", summary="Listar produtos e preços observados")
    def list_products() -> list[ProductSnapshot]:
        with read_database(database) as connection:
            rows = connection.execute(PRODUCT_SNAPSHOTS + " ORDER BY p.name COLLATE NOCASE, p.app_id")
            return [ProductSnapshot.model_validate(dict(row)) for row in rows]

    @app.get("/api/v1/products/{app_id}", summary="Consultar preço e análise de um produto")
    def product_details(app_id: AppId) -> ProductDetails:
        with read_database(database) as connection:
            product = get_product(connection, app_id)
            if product.observed_on is None:
                return ProductDetails(**product.model_dump())
            history = read_history(connection, app_id, product.observed_on.isoformat())

        result, _ = analyze(history, product.target_cents)
        return ProductDetails(
            **product.model_dump(),
            min_price_cents=result.minimum,
            mean_30d_cents=result.mean_30d,
            samples_30d=result.samples_30d,
            classification=result.classification,
        )

    @app.get("/api/v1/products/{app_id}/history", summary="Consultar série diária de preços")
    def product_history(
        app_id: AppId,
        days: Annotated[int, Query(ge=1, le=365, description="Dias até a última observação")] = 30,
    ) -> PriceHistory:
        with read_database(database) as connection:
            product = get_product(connection, app_id)
            end = product.observed_on
            if end is None:
                return PriceHistory(app_id=app_id, currency=product.currency, points=[])
            start = end - timedelta(days=days - 1)
            # Inclui a janela anterior ao primeiro ponto para preservar a média.
            history = read_history(connection, app_id, end.isoformat(), (start - timedelta(days=30)).isoformat())

        averages = moving_average_30d(history["price_cents"])
        visible = history.loc[start.isoformat():, "price_cents"]
        points = [
            PricePoint(day=day.date(), price_cents=int(price), mean_30d_cents=None if pd.isna(mean) else float(mean))
            for (day, price), mean in zip(visible.items(), averages.loc[visible.index], strict=True)
        ]
        return PriceHistory(app_id=app_id, currency=product.currency, start=start, end=end, points=points)

    return app


app = create_app()
