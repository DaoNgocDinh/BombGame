from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "app" / "frontend"
BLIND_COCKPIT_PATH = FRONTEND_DIR / "src" / "components" / "BlindCockpit.tsx"
DEAF_COCKPIT_PATH = FRONTEND_DIR / "src" / "components" / "DeafCockpit.tsx"


def _run_frontend_typecheck() -> subprocess.CompletedProcess[str]:
    tsc_js = FRONTEND_DIR / "node_modules" / "typescript" / "bin" / "tsc"
    node_bin = shutil.which("node")
    if node_bin and tsc_js.is_file():
        cmd = [node_bin, str(tsc_js), "--noEmit"]
    else:
        npm_bin = shutil.which("npm")
        assert npm_bin is not None, "Neither node+tsc nor npm found in PATH"
        cmd = [npm_bin, "exec", "--", "tsc", "--noEmit"]
    return subprocess.run(
        cmd,
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )


def test_t09_frontend_typescript_compiles_cleanly() -> None:
    assert BLIND_COCKPIT_PATH.is_file(), "Missing BlindCockpit.tsx"
    assert DEAF_COCKPIT_PATH.is_file(), "Missing DeafCockpit.tsx"
    result = _run_frontend_typecheck()
    assert result.returncode == 0, (
        f"TypeScript check failed (exit {result.returncode}):\n"
        f"STDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
    )


def test_t09_blind_cockpit_neutral_controls_security_and_a11y() -> None:
    src = BLIND_COCKPIT_PATH.read_text(encoding="utf-8")

    # Exports & core dependencies
    assert "export default BlindCockpit" in src
    assert "executeModuleAction" in src
    assert "ventOverheat" in src
    assert "BrailleTactilePad" in src
    assert "syncOverheatSiren" in src

    # All 4 neutral modules + action types (FR-06)
    for action_type in (
        '"cut_wire"',
        '"button_tap"',
        '"button_hold"',
        '"button_release"',
        '"press_keypad"',
        '"press_simon"',
    ):
        assert action_type in src, f"BlindCockpit missing action {action_type}"

    # Required tactile UI landmarks, Overheat gauge + Vent button, and Deaf quick-chat feed
    for marker in (
        "blind-cockpit",
        "blind-cockpit-loading",
        "blind-overheat-panel",
        "blind-overheat-vent-btn",
        "blind-module-wires-",
        "blind-wire-btn-",
        "blind-module-button-",
        "blind-neutral-dome-btn",
        "blind-button-clock-readout",
        "blind-module-keypad-",
        "blind-keypad-key-",
        "blind-module-simon-",
        "blind-quick-chat-feed",
        "blind-quick-chat-empty",
        "KHỈ MÙ",
        "XẢ ÁP NGAY",
        "Chỉ Đạo Từ Khỉ Điếc",
    ):
        assert marker in src, f"BlindCockpit missing required UI marker: {marker}"

    # Asymmetric view isolation (FR-04): Blind must never render serial, colors, jungle symbols, or manual
    for forbidden in (
        "serial_code",
        "flipBlackoutBreaker",
        "JungleSymbolArtwork",
        "BOMB_COLOR_PALETTE",
        "led_color",
    ):
        assert forbidden not in src, f"BlindCockpit leaked non-blind token: {forbidden}"

    # Security & Zero-external-asset hygiene (OWASP + NFR-01)
    for unsafe in ("dangerouslySetInnerHTML", "innerHTML", "eval(", "http://", "https://"):
        assert unsafe not in src, f"Unsafe or external reference in BlindCockpit: {unsafe}"

    # Semantic button type check
    button_tags = re.findall(r"<button\b[^>]*>", src, flags=re.DOTALL)
    assert len(button_tags) >= 6
    for tag in button_tags:
        assert 'type="button"' in tag or 'type="submit"' in tag


def test_t09_deaf_cockpit_visual_bomb_blackout_mute_viewer_and_hard_mute() -> None:
    src = DEAF_COCKPIT_PATH.read_text(encoding="utf-8")

    # Exports & breaker API
    assert "export default DeafCockpit" in src
    assert "flipBlackoutBreaker" in src

    # Hard-muted audio & RBAC action isolation for Deaf (FR-04)
    assert "deaf-hard-muted-badge" in src
    assert "Loa đã khóa cứng" in src
    for forbidden in (
        "sfxEngine",
        "walkieTalkie",
        "executeModuleAction",
        "ventOverheat",
    ):
        assert forbidden not in src, f"DeafCockpit must not import audio/defusal module: {forbidden}"

    # Full-color bomb chassis, serial plate, LED hold strip, Blackout breaker & Mute signals viewer
    for marker in (
        "deaf-cockpit",
        "deaf-cockpit-loading",
        "deaf-bomb-chassis",
        "deaf-serial-code",
        "deaf-module-wires-",
        "deaf-module-button-",
        "deaf-button-dome",
        "deaf-button-led-strip",
        "DẢI ĐÈN LED",
        "BlackoutBreakerOverlay",
        "MuteSignalsViewer",
        "FingersCountSvg",
    ):
        assert marker in src, f"DeafCockpit missing required visual marker: {marker}"

    # All 6 wire colors & all 8 jungle keypad symbols in Vietnamese (FR-06, NFR-03)
    for color_vi in ("Đỏ", "Vàng", "Xanh dương", "Xanh lá", "Trắng", "Đen"):
        assert color_vi in src, f"DeafCockpit missing wire color label: {color_vi}"

    for symbol_vi in ("Chuối", "Dừa", "Khỉ", "Lửa", "Sấm", "Vương miện", "Lá", "Bom"):
        assert symbol_vi in src, f"DeafCockpit missing jungle symbol: {symbol_vi}"

    # Security & Zero-external-asset hygiene (OWASP + NFR-01)
    for unsafe in ("dangerouslySetInnerHTML", "innerHTML", "eval(", "http://", "https://"):
        assert unsafe not in src, f"Unsafe or external reference in DeafCockpit: {unsafe}"

    button_tags = re.findall(r"<button\b[^>]*>", src, flags=re.DOTALL)
    assert len(button_tags) >= 2
    for tag in button_tags:
        assert 'type="button"' in tag or 'type="submit"' in tag


@pytest.fixture()
def isolated_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "t09_bombanana.sqlite3"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.setenv("HOST_PIN", "1234")

    import app.backend.config as backend_config
    import app.backend.db as backend_db
    from app.backend.main import app

    for mod in (backend_config, backend_db):
        for attr in ("BOMBANANA_DB_PATH", "DB_PATH"):
            if hasattr(mod, attr):
                cur = getattr(mod, attr)
                monkeypatch.setattr(
                    mod, attr, Path(db_file) if isinstance(cur, Path) else str(db_file)
                )
        if hasattr(mod, "HOST_PIN"):
            monkeypatch.setattr(mod, "HOST_PIN", "1234")
        if hasattr(mod, "get_settings") and hasattr(mod.get_settings, "cache_clear"):
            mod.get_settings.cache_clear()

    if hasattr(backend_db, "init_db"):
        try:
            backend_db.init_db()
        except TypeError:
            backend_db.init_db(str(db_file))

    with TestClient(app) as client:
        yield client


def _claim_seat(client: TestClient, display_name: str, seat: str) -> str:
    resp = client.post(
        "/api/lobby/seat",
        json={"display_name": display_name, "seat": seat},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    token = body.get("session_token") or body.get("session", {}).get("session_token")
    assert isinstance(token, str) and len(token) > 0
    return token


def _setup_chaos_match_with_three_roles(client: TestClient) -> dict[str, str]:
    tokens = {
        "blind": _claim_seat(client, "KhiMu", "blind"),
        "deaf": _claim_seat(client, "KhiDiec", "deaf"),
        "mute": _claim_seat(client, "KhiCam", "mute"),
    }
    unlock_resp = client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": tokens["blind"]},
        json={"pin": "1234"},
    )
    assert unlock_resp.status_code == 200, unlock_resp.text

    cfg_resp = client.put(
        "/api/host/config",
        headers={"X-Session-Token": tokens["blind"]},
        json={"mode": "random", "random_difficulty": "chaos", "demo_mode": False},
    )
    assert cfg_resp.status_code == 200, cfg_resp.text

    start_resp = client.post(
        "/api/host/start",
        headers={"X-Session-Token": tokens["blind"]},
    )
    assert start_resp.status_code in (200, 201), start_resp.text
    return tokens


def test_t09_asymmetric_blind_and_deaf_payloads_and_live_comms_contract(
    isolated_client: TestClient,
) -> None:
    tokens = _setup_chaos_match_with_three_roles(isolated_client)

    # 1. Verify Blind state payload matches BlindCockpit neutral contract (FR-04, FR-06)
    blind_resp = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    )
    assert blind_resp.status_code == 200
    blind_state = blind_resp.json()
    blind_match = blind_state["match"]
    assert blind_match["role_view"] == "blind"
    assert not blind_match.get("serial_code")
    assert not blind_match.get("manual")

    blind_by_kind: dict[str, dict[str, Any]] = {
        m["kind"]: m for m in blind_match["modules"]
    }
    assert set(blind_by_kind.keys()) == {"wires", "button", "keypad", "simon"}
    for w in blind_by_kind["wires"]["wires"]:
        assert "wire_index" in w and "is_cut" in w
        assert "color" not in w
    assert "color" not in blind_by_kind["button"]
    assert "label" not in blind_by_kind["button"]
    for k in blind_by_kind["keypad"]["keys"]:
        assert isinstance(k.get("braille_dots"), list)
        assert "symbol" not in k

    # 2. Verify Deaf state payload matches DeafCockpit full-color contract without manual (FR-04, FR-06)
    deaf_resp = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["deaf"]}
    )
    assert deaf_resp.status_code == 200
    deaf_state = deaf_resp.json()
    deaf_match = deaf_state["match"]
    assert deaf_match["role_view"] == "deaf"
    assert isinstance(deaf_match.get("serial_code"), str) and len(deaf_match["serial_code"]) >= 4
    assert not deaf_match.get("manual")

    deaf_by_kind: dict[str, dict[str, Any]] = {
        m["kind"]: m for m in deaf_match["modules"]
    }
    assert set(deaf_by_kind.keys()) == {"wires", "button", "keypad", "simon"}
    for w in deaf_by_kind["wires"]["wires"]:
        assert isinstance(w.get("color"), str) and len(w["color"]) > 0
    assert isinstance(deaf_by_kind["button"].get("color"), str)
    assert isinstance(deaf_by_kind["button"].get("label"), str)

    # 3. Blind holds neutral button -> Deaf sees live is_held + LED strip color
    button_id = blind_by_kind["button"]["module_id"]
    hold_resp = isolated_client.post(
        f"/api/game/modules/{button_id}/action",
        headers={"X-Session-Token": tokens["blind"]},
        json={"action_type": "button_hold"},
    )
    assert hold_resp.status_code == 200, hold_resp.text

    deaf_after_hold = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["deaf"]}
    ).json()["match"]
    deaf_btn_after = next(
        m for m in deaf_after_hold["modules"] if m["kind"] == "button"
    )
    if deaf_btn_after.get("is_held"):
        assert any(
            deaf_btn_after.get(field)
            for field in (
                "led_color",
                "strip_color",
                "hold_led_color",
                "hold_color",
                "led_strip_color",
            )
        )

    # 4. Deaf quick-chat -> Blind feed; Mute gesture + SVG stroke -> Deaf viewer
    chat_resp = isolated_client.post(
        "/api/comms/chat",
        headers={"X-Session-Token": tokens["deaf"]},
        json={"text": "Cắt dây số 1 hoặc thả nút ở giây số 4!"},
    )
    assert chat_resp.status_code in (200, 201), chat_resp.text

    gesture_resp = isolated_client.post(
        "/api/comms/gesture",
        headers={"X-Session-Token": tokens["mute"]},
        json={"category": "fingers", "value": "4"},
    )
    assert gesture_resp.status_code == 200, gesture_resp.text

    stroke_resp = isolated_client.post(
        "/api/comms/drawing",
        headers={"X-Session-Token": tokens["mute"]},
        json={
            "action": "add_stroke",
            "color": "#FACC15",
            "points": [[12, 18], [48, 64], [90, 30]],
        },
    )
    assert stroke_resp.status_code == 200, stroke_resp.text

    blind_comms = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    ).json()["comms"]
    assert any(
        "giây số 4" in item.get("text", "")
        for item in blind_comms.get("quick_chats", [])
    )

    deaf_comms = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["deaf"]}
    ).json()["comms"]
    gestures = deaf_comms.get("mute_gestures") or deaf_comms.get("gestures") or []
    strokes = (
        deaf_comms.get("svg_strokes")
        or deaf_comms.get("strokes")
        or deaf_comms.get("drawing_strokes")
        or []
    )
    assert any(g.get("value") == "4" for g in gestures)
    assert len(strokes) >= 1


def test_t09_cross_role_403_invalid_bounds_and_state_integrity(
    isolated_client: TestClient,
) -> None:
    tokens = _setup_chaos_match_with_three_roles(isolated_client)

    before = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    ).json()["match"]
    strikes_before = before["strikes"]
    solved_before = before["solved_count"]
    wires_mod = next(m for m in before["modules"] if m["kind"] == "wires")
    wires_id = wires_mod["module_id"]

    # Cross-role forbidden actions must return 403 (FR-04, FR-07)
    assert (
        isolated_client.post(
            f"/api/game/modules/{wires_id}/action",
            headers={"X-Session-Token": tokens["deaf"]},
            json={"action_type": "cut_wire", "wire_index": 1},
        ).status_code
        == 403
    )
    assert (
        isolated_client.post(
            "/api/game/chaos/overheat/vent",
            headers={"X-Session-Token": tokens["deaf"]},
        ).status_code
        == 403
    )
    assert (
        isolated_client.post(
            "/api/game/chaos/blackout/breaker",
            headers={"X-Session-Token": tokens["blind"]},
        ).status_code
        == 403
    )
    assert (
        isolated_client.post(
            "/api/comms/chat",
            headers={"X-Session-Token": tokens["blind"]},
            json={"text": "Blind không được nhắn quick chat"},
        ).status_code
        == 403
    )

    # Out-of-range wire_index rejected with 400/422
    bad_wire_resp = isolated_client.post(
        f"/api/game/modules/{wires_id}/action",
        headers={"X-Session-Token": tokens["blind"]},
        json={"action_type": "cut_wire", "wire_index": 99},
    )
    assert bad_wire_resp.status_code in (400, 422)

    # Inactive chaos actions rejected with 400 for authorized roles
    chaos_info = before.get("chaos") or {}
    if not (chaos_info.get("overheat") or {}).get("active"):
        assert (
            isolated_client.post(
                "/api/game/chaos/overheat/vent",
                headers={"X-Session-Token": tokens["blind"]},
            ).status_code
            == 400
        )
    if not (chaos_info.get("blackout") or {}).get("active"):
        assert (
            isolated_client.post(
                "/api/game/chaos/blackout/breaker",
                headers={"X-Session-Token": tokens["deaf"]},
            ).status_code
            == 400
        )

    # State integrity: rejected mutations must not alter strikes, solved_count, or wire cuts
    after = isolated_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    ).json()["match"]
    assert after["strikes"] == strikes_before
    assert after["solved_count"] == solved_before
    wires_after = next(m for m in after["modules"] if m["kind"] == "wires")
    assert all(w["is_cut"] is False for w in wires_after["wires"])
