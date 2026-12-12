from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.backend import config, db
from app.backend.main import create_app


def _extract_token(payload: dict[str, Any]) -> str:
    if isinstance(payload.get("session_token"), str):
        return payload["session_token"]
    for value in payload.values():
        if isinstance(value, dict) and isinstance(value.get("session_token"), str):
            return value["session_token"]
    raise AssertionError(f"session_token missing in payload: {payload}")


def test_health_sqlite_foreign_keys_and_seed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "smoke_bombanana.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.delenv("PORT", raising=False)
    monkeypatch.delenv("HOST_PIN", raising=False)

    settings = config.get_settings()
    assert settings.port == 8000
    assert settings.host_pin == "1234"
    assert Path(settings.db_path) == db_file

    health = db.get_health_status()
    assert health.status == "ok"
    assert health.foreign_keys is True
    assert health.sqlite_ready is True
    assert db_file.is_file()


def test_single_port_entrypoint_health_static_and_demo_smoke(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "smoke_app.db"
    dist_dir = tmp_path / "dist"
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text(
        "<!doctype html><html><body>Bombanana SPA</body></html>",
        encoding="utf-8",
    )
    (dist_dir / "assets" / "main.js").write_text(
        "console.log('bombanana');",
        encoding="utf-8",
    )

    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.setenv("HOST_PIN", "1234")

    application = create_app(dist_dir=dist_dir)
    with TestClient(application) as client:
        health_res = client.get("/api/health")
        assert health_res.status_code == 200
        health_body = health_res.json()
        assert health_body["status"] == "ok"
        assert health_body["foreign_keys"] is True
        assert health_body["sqlite_ready"] is True

        root_res = client.get("/")
        assert root_res.status_code == 200
        assert "Bombanana SPA" in root_res.text

        seat_res = client.post(
            "/api/lobby/seat",
            json={"display_name": "Khỉ Chủ Phòng", "seat": "blind"},
        )
        assert seat_res.status_code == 200
        token = _extract_token(seat_res.json())
        headers = {"X-Session-Token": token}

        hb_res = client.post("/api/lobby/heartbeat", headers=headers)
        assert hb_res.status_code == 200

        unlock_res = client.post(
            "/api/host/unlock",
            headers=headers,
            json={"pin": "1234"},
        )
        assert unlock_res.status_code == 200

        cfg_res = client.put(
            "/api/host/config",
            headers=headers,
            json={
                "mode": "campaign",
                "campaign_level": 1,
                "random_difficulty": "easy",
                "demo_mode": True,
            },
        )
        assert cfg_res.status_code == 200

        start_res = client.post("/api/host/start", headers=headers)
        assert start_res.status_code == 201

        state_res = client.get("/api/state", headers=headers)
        assert state_res.status_code == 200

        ach_res = client.get("/api/achievements")
        assert ach_res.status_code == 200

        leave_res = client.delete("/api/lobby/seat", headers=headers)
        assert leave_res.status_code == 200
