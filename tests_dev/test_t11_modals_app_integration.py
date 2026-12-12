from __future__ import annotations

import importlib
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "app" / "frontend"
SRC_DIR = FRONTEND_DIR / "src"
DIST_DIR = FRONTEND_DIR / "dist"


def _run_cmd(cmd: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )


@pytest.fixture(scope="module")
def built_frontend_dist() -> Path:
    """Run real TypeScript check and Vite production build once for T11."""
    node_bin = shutil.which("node")
    npm_bin = shutil.which("npm")
    assert node_bin is not None, "node binary must be available to validate frontend build"
    assert npm_bin is not None, "npm binary must be available to validate frontend build"

    tsc_js = FRONTEND_DIR / "node_modules" / "typescript" / "bin" / "tsc"
    if tsc_js.exists():
        tsc_cmd = [node_bin, str(tsc_js), "--noEmit"]
    else:
        tsc_cmd = [npm_bin, "exec", "--", "tsc", "--noEmit"]

    tsc_res = _run_cmd(tsc_cmd, FRONTEND_DIR)
    assert tsc_res.returncode == 0, (
        f"TypeScript check failed (exit={tsc_res.returncode}):\n"
        f"STDOUT:\n{tsc_res.stdout}\nSTDERR:\n{tsc_res.stderr}"
    )

    build_res = _run_cmd([npm_bin, "run", "build"], FRONTEND_DIR)
    assert build_res.returncode == 0, (
        f"Vite production build failed (exit={build_res.returncode}):\n"
        f"STDOUT:\n{build_res.stdout}\nSTDERR:\n{build_res.stderr}"
    )
    assert (DIST_DIR / "index.html").is_file(), "Production build must emit app/frontend/dist/index.html"
    return DIST_DIR


@pytest.fixture()
def isolated_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, built_frontend_dist: Path):
    """Create an isolated FastAPI TestClient backed by a fresh SQLite DB and built dist/."""
    assert built_frontend_dist.is_dir()
    db_path = tmp_path / "t11_integration.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_path))
    monkeypatch.setenv("HOST_PIN", "1234")

    import app.backend.config as config_mod
    import app.backend.db as db_mod
    import app.backend.main as main_mod

    importlib.reload(config_mod)
    importlib.reload(db_mod)
    importlib.reload(main_mod)

    fastapi_app = main_mod.create_app() if hasattr(main_mod, "create_app") else main_mod.app
    with TestClient(fastapi_app) as client:
        yield client


def test_t11_legacy_jsx_removed_and_dist_built(built_frontend_dist: Path) -> None:
    """Ensure legacy App.jsx/main.jsx are removed and dist assets are emitted cleanly."""
    assert not (SRC_DIR / "App.jsx").exists(), "Legacy App.jsx should be deleted"
    assert not (SRC_DIR / "main.jsx").exists(), "Legacy main.jsx should be deleted"
    assert (SRC_DIR / "App.tsx").is_file()
    assert (SRC_DIR / "main.tsx").is_file()
    assert (SRC_DIR / "components" / "Modals.tsx").is_file()

    assets_dir = built_frontend_dist / "assets"
    assert assets_dir.is_dir(), "Vite build must emit app/frontend/dist/assets"
    js_files = list(assets_dir.glob("*.js"))
    css_files = list(assets_dir.glob("*.css"))
    assert js_files, "Built dist/assets must contain at least one JS bundle"
    assert css_files, "Built dist/assets must contain at least one CSS bundle"


def test_t11_single_port_spa_and_health_serving(isolated_client: TestClient) -> None:
    """FR-10: FastAPI serves app/frontend/dist at /, built assets, SPA fallback, and /api/health."""
    health = isolated_client.get("/api/health")
    assert health.status_code == 200
    health_json = health.json()
    assert health_json.get("status") in {"ok", "healthy"} or health_json.get("ok") is True

    root = isolated_client.get("/")
    assert root.status_code == 200
    assert "text/html" in root.headers.get("content-type", "")
    assert 'id="root"' in root.text

    asset_match = re.search(r'src="(/assets/[^"]+\.js)"', root.text)
    assert asset_match is not None, f"Expected Vite JS asset link in index.html: {root.text[:300]}"
    asset_resp = isolated_client.get(asset_match.group(1))
    assert asset_resp.status_code == 200
    assert len(asset_resp.content) > 100

    spa_fallback = isolated_client.get("/campaign/overview")
    assert spa_fallback.status_code == 200
    assert 'id="root"' in spa_fallback.text

    missing_api = isolated_client.get("/api/does-not-exist")
    assert missing_api.status_code == 404


def test_t11_end_to_end_host_demo_polling_heartbeat_and_achievements(
    isolated_client: TestClient,
) -> None:
    """Verify backend API flows orchestrated by App.tsx and Modals.tsx."""
    # Claim seat + invalid heartbeat check
    bad_hb = isolated_client.post("/api/lobby/heartbeat", headers={"X-Session-Token": "invalid-token"})
    assert bad_hb.status_code in (401, 404)

    seat_res = isolated_client.post(
        "/api/lobby/seat",
        json={"display_name": "ChuPhong", "seat": "blind"},
    )
    assert seat_res.status_code == 200
    token = seat_res.json()["session_token"]
    auth = {"X-Session-Token": token}

    hb_res = isolated_client.post("/api/lobby/heartbeat", headers=auth)
    assert hb_res.status_code == 200

    # Host PIN modal flow: wrong PIN -> 403, valid PIN -> 200
    wrong_pin = isolated_client.post("/api/host/unlock", headers=auth, json={"pin": "0000"})
    assert wrong_pin.status_code == 403

    ok_pin = isolated_client.post("/api/host/unlock", headers=auth, json={"pin": "1234"})
    assert ok_pin.status_code == 200

    # Enable Demo mode and start solo match
    cfg_res = isolated_client.put(
        "/api/host/config",
        headers=auth,
        json={"mode": "campaign", "campaign_level": 1, "demo_mode": True},
    )
    assert cfg_res.status_code == 200

    start_res = isolated_client.post("/api/host/start", headers=auth)
    assert start_res.status_code == 201

    # 350ms polling with X-Demo-Role perspective switching preserves asymmetric filtering
    blind_state = isolated_client.get("/api/state", headers={**auth, "X-Demo-Role": "blind"})
    deaf_state = isolated_client.get("/api/state", headers={**auth, "X-Demo-Role": "deaf"})
    mute_state = isolated_client.get("/api/state", headers={**auth, "X-Demo-Role": "mute"})
    assert blind_state.status_code == 200
    assert deaf_state.status_code == 200
    assert mute_state.status_code == 200

    blind_match = blind_state.json().get("match") or {}
    deaf_match = deaf_state.json().get("match") or {}
    mute_match = mute_state.json().get("match") or {}
    assert "manual" not in blind_match or blind_match.get("manual") is None
    assert "manual" not in deaf_match or deaf_match.get("manual") is None
    assert mute_match.get("manual") is not None

    # Slap trigger allowed for mute, rejected for deaf
    slap_deaf = isolated_client.post("/api/comms/slap", headers={**auth, "X-Demo-Role": "deaf"})
    assert slap_deaf.status_code == 403
    slap_mute = isolated_client.post("/api/comms/slap", headers={**auth, "X-Demo-Role": "mute"})
    assert slap_mute.status_code == 200

    # Reset room back to lobby + fetch achievements modal payload
    reset_res = isolated_client.post("/api/host/reset", headers=auth)
    assert reset_res.status_code == 200

    ach_res = isolated_client.get("/api/achievements")
    assert ach_res.status_code == 200
    ach_body = ach_res.json()
    assert len(ach_body.get("campaign_progress", [])) == 5
    assert "leaderboard" in ach_body
    assert "match_history" in ach_body or "history" in ach_body


def test_t11_source_contracts_security_and_a11y() -> None:
    """Verify Modals.tsx, App.tsx, main.tsx contracts, deaf mute lock, and security hygiene."""
    main_src = (SRC_DIR / "main.tsx").read_text(encoding="utf-8")
    modals_src = (SRC_DIR / "components" / "Modals.tsx").read_text(encoding="utf-8")
    app_src = (SRC_DIR / "App.tsx").read_text(encoding="utf-8")

    # main.tsx mounts React app at #root
    assert 'getElementById("root")' in main_src
    assert "createRoot" in main_src
    assert "<App" in main_src

    # Modals.tsx exports and core flows
    for symbol in ("HostPinModal", "AchievementsModal", "MatchSummaryModal", "Modals"):
        assert symbol in modals_src, f"Modals.tsx must define/export {symbol}"
    assert 'role="dialog"' in modals_src
    assert 'aria-modal="true"' in modals_src
    assert "unlockHost" in modals_src
    assert "getAchievements" in modals_src
    assert "resetRoom" in modals_src
    assert "startMatch" in modals_src

    # App.tsx orchestration: 350ms polling, heartbeat, demo switching, deaf mute lock, slap shake, toasts
    assert "STATE_POLL_INTERVAL_MS = 350" in app_src
    assert "HEARTBEAT_INTERVAL_MS" in app_src
    assert "/api/state" in app_src
    assert "/api/lobby/heartbeat" in app_src
    assert "X-Demo-Role" in app_src
    assert 'role === "deaf"' in app_src
    assert "bm-app-root--slap-shake" in app_src
    for cockpit in ("BlindCockpit", "DeafCockpit", "MuteCockpit", "LobbyView", "HeaderBar", "Modals"):
        assert cockpit in app_src, f"App.tsx must integrate {cockpit}"
    for code in ("400", "403", "409"):
        assert code in app_src, f"App.tsx must handle HTTP {code} error toasts"

    # Security hygiene & zero external CDN/assets (NFR-01)
    for filename, content in (
        ("main.tsx", main_src),
        ("Modals.tsx", modals_src),
        ("App.tsx", app_src),
    ):
        assert "dangerouslySetInnerHTML" not in content, f"{filename} must not use dangerouslySetInnerHTML"
        assert "innerHTML" not in content, f"{filename} must not use innerHTML"
        assert "eval(" not in content, f"{filename} must not use eval()"
        assert "http://" not in content and "https://" not in content, (
            f"{filename} must not reference external URLs/CDNs (NFR-01)"
        )
