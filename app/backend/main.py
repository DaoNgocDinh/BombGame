"""FastAPI single-port entrypoint for Bombanana (/api/* + Vite dist SPA fallback)."""

from __future__ import annotations

import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import uvicorn
from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from app.backend.config import get_port
from app.backend.db import ensure_db, get_health_status
from app.backend.routers.comms import router as comms_router
from app.backend.routers.game import router as game_router
from app.backend.routers.lobby import router as lobby_router
from app.backend.schemas import HealthResponse

_DIST_DIR = Path(__file__).resolve().parents[1] / "frontend" / "dist"


@asynccontextmanager
async def _lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Ensure SQLite schema and PRAGMA foreign_keys=ON are ready on startup."""
    ensure_db()
    yield


def create_app(dist_dir: Path | str | None = None) -> FastAPI:
    """Build and configure the Bombanana FastAPI application."""
    application = FastAPI(
        title="Bombanana — Ba Con Khỉ Gỡ Bom Chuối",
        version="1.0.0",
        lifespan=_lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/api/health", response_model=HealthResponse, tags=["health"])
    def health() -> HealthResponse:
        ensure_db()
        report = get_health_status()
        if not report.sqlite_ready or not report.foreign_keys:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="SQLite chưa sẵn sàng hoặc foreign_keys chưa được bật.",
            )
        return report

    application.include_router(lobby_router)
    application.include_router(game_router)
    application.include_router(comms_router)

    def _resolve_dist_dir() -> Path:
        target = Path(dist_dir) if dist_dir is not None else Path(_DIST_DIR)
        return target.resolve()

    @application.get("/", include_in_schema=False)
    def serve_index() -> FileResponse:
        resolved_dist = _resolve_dist_dir()
        index_file = resolved_dist / "index.html"
        if not index_file.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Bản build giao diện app/frontend/dist chưa tồn tại.",
            )
        return FileResponse(index_file, media_type="text/html")

    @application.get("/{full_path:path}", include_in_schema=False)
    def serve_static_or_spa(full_path: str) -> FileResponse:
        normalized = full_path.lstrip("/")
        if normalized == "api" or normalized.startswith("api/"):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Không tìm thấy đường dẫn API.",
            )

        resolved_dist = _resolve_dist_dir()
        index_file = resolved_dist / "index.html"
        if not index_file.is_file():
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Bản build giao diện app/frontend/dist chưa tồn tại.",
            )

        if normalized:
            candidate = (resolved_dist / normalized).resolve()
            if not candidate.is_relative_to(resolved_dist):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Đường dẫn tài nguyên không hợp lệ.",
                )
            if candidate.is_file():
                return FileResponse(candidate)
            if normalized.startswith("assets/"):
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Không tìm thấy tài nguyên tĩnh.",
                )

        return FileResponse(index_file, media_type="text/html")

    return application


app = create_app()


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=get_port())
