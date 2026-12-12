from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.backend.main import create_app

FRONTEND_DIR = ROOT_DIR / "app" / "frontend"


@pytest.fixture(scope="module")
def built_frontend_dist() -> Path:
    npm_bin = shutil.which("npm")
    assert npm_bin is not None, "npm binary is required to run Vite production build"

    proc = subprocess.run(
        [npm_bin, "run", "build"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    assert proc.returncode == 0, (
        f"Frontend production build failed (exit {proc.returncode}):\n"
        f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )

    dist_dir = FRONTEND_DIR / "dist"
    assert (dist_dir / "index.html").is_file(), "Vite build did not produce app/frontend/dist/index.html"
    return dist_dir


def test_t06_package_json_tsconfig_and_index_html_zero_external_deps() -> None:
    pkg_path = FRONTEND_DIR / "package.json"
    pkg = json.loads(pkg_path.read_text(encoding="utf-8"))

    assert set(pkg.get("dependencies", {}).keys()) == {"react", "react-dom"}
    assert set(pkg.get("devDependencies", {}).keys()) == {
        "@types/react",
        "@types/react-dom",
        "@vitejs/plugin-react",
        "typescript",
        "vite",
    }
    assert not pkg.get("peerDependencies")
    assert not pkg.get("optionalDependencies")

    tsconfig = json.loads((FRONTEND_DIR / "tsconfig.json").read_text(encoding="utf-8"))
    compiler_opts = tsconfig.get("compilerOptions", {})
    assert compiler_opts.get("strict") is True
    assert compiler_opts.get("noEmit") is True
    assert compiler_opts.get("jsx") == "react-jsx"

    index_html = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
    assert '<html lang="vi">' in index_html
    assert "BOMBANANA!" in index_html
    assert "/src/main.tsx" in index_html
    assert "http://" not in index_html
    assert "https://" not in index_html


def test_t06_tokens_css_three_layer_theme_a11y_and_animations() -> None:
    css = (FRONTEND_DIR / "src" / "styles" / "tokens.css").read_text(encoding="utf-8")

    assert "http://" not in css
    assert "https://" not in css
    assert "@import" not in css

    for primitive_hex in (
        "#111613",
        "#1B231E",
        "#FACC15",
        "#4ADE80",
        "#F97316",
        "#EF4444",
        "#F8FAFC",
        "#94A3B8",
    ):
        assert primitive_hex.lower() in css.lower(), f"Missing primitive palette color {primitive_hex}"

    for token_name in (
        "--bg-canvas",
        "--bg-surface",
        "--brand-primary",
        "--brand-accent",
        "--status-success",
        "--status-warning",
        "--status-danger",
        "--focus-ring",
        "--led-digit-glow",
        "--blind-neutral-surface",
        "--blackout-mask",
        "--overheat-pulse",
    ):
        assert token_name in css, f"Missing required CSS token {token_name}"

    for rule_fragment in (
        ":focus-visible",
        "cursor: pointer",
        "@media (min-width: 1024px)",
        "@media (min-width: 768px) and (max-width: 1023px)",
        "@media (max-width: 767px)",
        "@media (prefers-reduced-motion: reduce)",
        ".led-digit-glow",
        "@keyframes led-critical-blink",
        ".blackout-mask",
        "@keyframes blackout-flicker",
        ".overheat-pulse",
        "@keyframes overheat-pulse-glow",
        ".slap-shake",
        "@keyframes slap-shake",
    ):
        assert rule_fragment in css, f"Missing required CSS rule or animation {rule_fragment}"


def test_t06_vite_proxy_api_client_and_types_contract_security() -> None:
    vite_cfg = (FRONTEND_DIR / "vite.config.ts").read_text(encoding="utf-8")
    assert '"/api"' in vite_cfg or "'/api'" in vite_cfg
    assert "8000" in vite_cfg
    assert 'outDir: "dist"' in vite_cfg or "outDir: 'dist'" in vite_cfg

    client_src = (FRONTEND_DIR / "src" / "api" / "client.ts").read_text(encoding="utf-8")
    types_src = (FRONTEND_DIR / "src" / "types" / "game.ts").read_text(encoding="utf-8")

    for forbidden in ("localStorage", "dangerouslySetInnerHTML", "innerHTML", "eval("):
        assert forbidden not in client_src, f"Forbidden browser/security pattern {forbidden} in client.ts"
        assert forbidden not in types_src, f"Forbidden browser/security pattern {forbidden} in game.ts"

    assert "window.sessionStorage" in client_src
    assert "POLL_INTERVAL_MS = 350" in client_src
    assert '"X-Session-Token"' in client_src
    assert '"X-Demo-Role"' in client_src
    assert '"X-Duration-Ms"' in client_src
    assert '"audio/webm"' in client_src

    for endpoint in (
        "/api/health",
        "/api/state",
        "/api/lobby/seat",
        "/api/lobby/heartbeat",
        "/api/host/unlock",
        "/api/host/config",
        "/api/host/start",
        "/api/host/reset",
        "/api/host/kick",
        "/api/game/modules/",
        "/api/game/chaos/blackout/breaker",
        "/api/game/chaos/overheat/vent",
        "/api/achievements",
        "/api/comms/voice",
        "/api/comms/chat",
        "/api/comms/gesture",
        "/api/comms/drawing",
        "/api/comms/slap",
    ):
        assert endpoint in client_src, f"API client is missing endpoint wrapper for {endpoint}"

    for type_name in (
        "BlindMatchView",
        "DeafMatchView",
        "MuteMatchView",
        "SpectatorMatchView",
        "RoomStateResponse",
        "AchievementsResponse",
        "VoiceUploadResponse",
    ):
        assert f"interface {type_name}" in types_src, f"Missing TypeScript interface {type_name}"


def test_t06_typescript_noemit_and_vite_dist_bundle(built_frontend_dist: Path) -> None:
    node_bin = shutil.which("node")
    tsc_script = FRONTEND_DIR / "node_modules" / "typescript" / "bin" / "tsc"
    assert node_bin is not None, "node runtime is required for tsc check"
    assert tsc_script.is_file(), f"TypeScript compiler missing at {tsc_script}"

    proc = subprocess.run(
        [node_bin, str(tsc_script), "--noEmit"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert proc.returncode == 0, (
        f"TypeScript check failed (exit {proc.returncode}):\n"
        f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )

    dist_index = (built_frontend_dist / "index.html").read_text(encoding="utf-8")
    assert "http://" not in dist_index
    assert "https://" not in dist_index

    assets_dir = built_frontend_dist / "assets"
    assert assets_dir.is_dir()
    js_files = list(assets_dir.glob("*.js"))
    assert len(js_files) >= 1, "Expected at least one compiled JS bundle in dist/assets/"


def test_t06_single_port_dist_serving_and_live_contract_alignment(
    built_frontend_dist: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_file = tmp_path / "t06_live_contract.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.setenv("HOST_PIN", "2468")

    app = create_app(dist_dir=built_frontend_dist)
    with TestClient(app) as client:
        root_res = client.get("/")
        assert root_res.status_code == 200
        assert "BOMBANANA!" in root_res.text

        asset_match = re.search(r'src="(/assets/[^"]+\.js)"', root_res.text)
        assert asset_match is not None, "Built index.html did not reference a /assets/*.js bundle"
        asset_res = client.get(asset_match.group(1))
        assert asset_res.status_code == 200
        assert len(asset_res.text) > 0

        spa_fallback_res = client.get("/sanh-phong")
        assert spa_fallback_res.status_code == 200
        assert "BOMBANANA!" in spa_fallback_res.text

        missing_api_res = client.get("/api/nonexistent-route")
        assert missing_api_res.status_code == 404

        bad_empty = client.post("/api/lobby/seat", json={"display_name": "   ", "seat": "blind"})
        assert bad_empty.status_code in (400, 422)
        bad_long = client.post("/api/lobby/seat", json={"display_name": "K" * 25, "seat": "blind"})
        assert bad_long.status_code in (400, 422)

        initial_state = client.get("/api/state").json()
        for role_key in ("blind", "deaf", "mute"):
            assert initial_state["seats"][role_key]["occupied"] is False

        claim_res = client.post(
            "/api/lobby/seat",
            json={"display_name": "  Khỉ Mù T06  ", "seat": "blind"},
        )
        assert claim_res.status_code == 200
        claim_body = claim_res.json()
        assert claim_body["display_name"] == "Khỉ Mù T06"
        assert claim_body["seat"] == "blind"
        token = claim_body["session_token"]
        auth_headers = {"X-Session-Token": token}

        dup_res = client.post(
            "/api/lobby/seat",
            json={"display_name": "Khỉ Khác", "seat": "blind"},
        )
        assert dup_res.status_code == 409

        bad_pin_res = client.post("/api/host/unlock", headers=auth_headers, json={"pin": "0000"})
        assert bad_pin_res.status_code == 403

        unlock_res = client.post("/api/host/unlock", headers=auth_headers, json={"pin": "2468"})
        assert unlock_res.status_code == 200
        assert unlock_res.json()["is_host"] is True

        hb_ok = client.post("/api/lobby/heartbeat", headers=auth_headers)
        assert hb_ok.status_code == 200
        hb_bad = client.post("/api/lobby/heartbeat", headers={"X-Session-Token": "invalid-token"})
        assert hb_bad.status_code in (401, 404)

        cfg_res = client.put(
            "/api/host/config",
            headers=auth_headers,
            json={"mode": "campaign", "campaign_level": 1, "demo_mode": True},
        )
        assert cfg_res.status_code == 200
        assert cfg_res.json()["room"]["demo_mode"] is True

        start_res = client.post("/api/host/start", headers=auth_headers)
        assert start_res.status_code == 201

        blind_state = client.get(
            "/api/state",
            headers={**auth_headers, "X-Demo-Role": "blind"},
        ).json()
        assert {
            "server_time",
            "room",
            "seats",
            "viewer",
            "unlocked_levels",
            "match",
            "comms",
        } <= set(blind_state.keys())
        blind_match = blind_state["match"]
        assert blind_match["role_view"] == "blind"
        assert "serial_code" not in blind_match
        assert "manual" not in blind_match
        blind_wires = next(m for m in blind_match["modules"] if m["kind"] == "wires")
        assert "color" not in blind_wires["wires"][0]

        deaf_match = client.get(
            "/api/state",
            headers={**auth_headers, "X-Demo-Role": "deaf"},
        ).json()["match"]
        assert deaf_match["role_view"] == "deaf"
        assert isinstance(deaf_match["serial_code"], str) and len(deaf_match["serial_code"]) > 0
        assert "manual" not in deaf_match
        deaf_wires = next(m for m in deaf_match["modules"] if m["kind"] == "wires")
        assert "color" in deaf_wires["wires"][0]

        mute_match = client.get(
            "/api/state",
            headers={**auth_headers, "X-Demo-Role": "mute"},
        ).json()["match"]
        assert mute_match["role_view"] == "mute"
        assert "serial_code" not in mute_match
        assert isinstance(mute_match["manual"]["sections"], list)

        raw_webm = b"\x1a\x45\xdf\xa3bombanana-voice-clip"
        upload_res = client.post(
            "/api/comms/voice",
            headers={
                **auth_headers,
                "X-Demo-Role": "deaf",
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "950",
            },
            content=raw_webm,
        )
        assert upload_res.status_code == 201
        clip_meta = upload_res.json()["clip"]
        assert clip_meta["mime_type"] == "audio/webm"
        assert clip_meta["target_role"] == "blind"

        deaf_dl = client.get(
            f"/api/comms/voice/{clip_meta['clip_id']}",
            headers={**auth_headers, "X-Demo-Role": "deaf"},
        )
        assert deaf_dl.status_code == 403

        blind_dl = client.get(
            f"/api/comms/voice/{clip_meta['clip_id']}",
            headers={**auth_headers, "X-Demo-Role": "blind"},
        )
        assert blind_dl.status_code == 200
        assert blind_dl.content == raw_webm
