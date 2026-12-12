from __future__ import annotations

import inspect
import re
import shutil
import sqlite3
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "app" / "frontend"
HEADER_BAR_PATH = FRONTEND_DIR / "src" / "components" / "HeaderBar.tsx"
LOBBY_VIEW_PATH = FRONTEND_DIR / "src" / "components" / "LobbyView.tsx"

RAW_EMOJI_RE = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF]")
EXTERNAL_URL_RE = re.compile(r"https?://(?!www\.w3\.org/2000/svg)", re.IGNORECASE)
UNSAFE_DOM_RE = re.compile(r"\b(?:dangerouslySetInnerHTML|innerHTML|eval)\b")


def test_t08_typescript_compiles_cleanly() -> None:
    """Verify HeaderBar.tsx and LobbyView.tsx typecheck cleanly via local TypeScript compiler."""
    node_bin = shutil.which("node")
    tsc_bin = FRONTEND_DIR / "node_modules" / "typescript" / "bin" / "tsc"
    tsconfig = FRONTEND_DIR / "tsconfig.json"

    assert node_bin is not None, "node binary must be available in PATH"
    assert tsc_bin.is_file(), f"TypeScript compiler missing at {tsc_bin}"
    assert HEADER_BAR_PATH.is_file(), "HeaderBar.tsx must exist"
    assert LOBBY_VIEW_PATH.is_file(), "LobbyView.tsx must exist"

    proc = subprocess.run(
        [node_bin, str(tsc_bin), "--noEmit", "-p", str(tsconfig)],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert proc.returncode == 0, (
        f"tsc --noEmit failed (exit {proc.returncode}):\n{proc.stdout}\n{proc.stderr}"
    )


def test_t08_header_bar_contract_accessibility_and_security() -> None:
    """Verify HeaderBar.tsx satisfies T08 done conditions, a11y, NFR-01, NFR-03, and XSS hygiene."""
    src = HEADER_BAR_PATH.read_text(encoding="utf-8")

    # Exports & core primitives (emblem, 7-seg LED timer, strike LEDs, role monkey icons)
    assert "export interface HeaderBarProps" in src
    assert "export const HeaderBar" in src
    assert "export default HeaderBar" in src
    assert "<BombananaEmblem" in src
    assert "<LedCountdownTimer" in src
    assert "<StrikeIndicatorsSvg" in src
    assert "<RoleMonkeyIcon" in src

    # Active role badge, deaf-locked Web Audio toggle, Host PIN & Achievements modal triggers
    assert 'data-testid="active-role-badge"' in src
    assert 'data-testid="audio-toggle-btn"' in src
    assert "VolumeLockedDeafSvg" in src
    assert "Khóa Tắt Loa (Khỉ Điếc)" in src
    assert 'effectiveRole === "deaf"' in src
    assert 'data-testid="open-host-pin-btn"' in src
    assert 'data-testid="open-achievements-btn"' in src

    # Demo 3-role quick-switcher bar when demo_mode=true
    assert 'data-testid="demo-role-switcher"' in src
    assert "demo-switch-${role}" in src
    assert "setDemoRole(nextRole)" in src

    # KPI & 3-seat presence strip with Host kick buttons
    assert 'data-testid="module-progress-pill"' in src
    assert 'data-testid="seat-presence-strip"' in src
    assert "presence-seat-${occupant.seat}" in src
    assert "host-kick-${occupant.seat}" in src
    assert "kickSeat(" in src

    # Semantic <header>, explicit button types, zero raw emojis, zero external assets, zero unsafe DOM
    assert "<header" in src
    button_tags = re.findall(r"<button\b", src)
    typed_buttons = re.findall(
        r'<button\b(?:\s+key=\{[^}]+\})?\s+type="(?:button|submit)"', src
    )
    assert len(button_tags) >= 7
    assert len(typed_buttons) == len(button_tags), "Every <button> in HeaderBar.tsx must declare type"
    assert RAW_EMOJI_RE.search(src) is None, "HeaderBar.tsx must use crisp inline SVGs, not raw emojis"
    assert EXTERNAL_URL_RE.search(src) is None, "HeaderBar.tsx must not reference external URLs/CDNs"
    assert UNSAFE_DOM_RE.search(src) is None, "HeaderBar.tsx must not use unsafe DOM sinks"


def test_t08_lobby_view_contract_validation_accessibility_and_security() -> None:
    """Verify LobbyView.tsx satisfies FR-01, FR-03, FR-09, a11y, NFR-01, NFR-03, and XSS hygiene."""
    src = LOBBY_VIEW_PATH.read_text(encoding="utf-8")

    # Exports & 1-24 char trimmed display_name inline validation
    assert "export interface LobbyViewProps" in src
    assert "export const LobbyView" in src
    assert "export default LobbyView" in src
    assert "export const DISPLAY_NAME_MIN_LEN = 1" in src
    assert "export const DISPLAY_NAME_MAX_LEN = 24" in src
    assert "rawValue.trim()" in src
    assert 'htmlFor="lobby-display-name-input"' in src
    assert 'id="lobby-display-name-input"' in src
    assert 'data-testid="display-name-input"' in src
    assert 'data-testid="display-name-error"' in src
    assert "window.sessionStorage" in src

    # 3 interactive seat cards (occupancy, claim, switch, leave, locked, host kick)
    assert "seat-card-${role}" in src
    assert "seat-occupant-${role}" in src
    assert "seat-claim-${role}" in src
    assert "seat-switch-${role}" in src
    assert "seat-leave-${role}" in src
    assert "seat-locked-${role}" in src
    assert "lobby-kick-${role}" in src
    for api_fn in ("claimSeat", "leaveSeat", "kickSeat", "updateHostConfig", "startMatch", "resetRoom"):
        assert api_fn in src, f"LobbyView.tsx should integrate API client helper {api_fn}"

    # Host Control Panel: 5 Campaign levels with lock icon, 3 Random difficulties, Demo switch, Start & Reset
    assert 'data-testid="host-control-panel"' in src
    assert 'data-testid="lobby-unlock-host-btn"' in src
    assert "campaign-level-${lvl.level}" in src
    for level_num, duration_sec in ((1, 180), (2, 200), (3, 210), (4, 225), (5, 240)):
        assert f"level: {level_num}" in src
        assert f"durationSec: {duration_sec}" in src
    assert "LockClosedSvg" in src
    assert "!isHost || !isUnlocked" in src
    assert "random-difficulty-${diff.id}" in src
    for diff_id in ('"easy"', '"medium"', '"chaos"'):
        assert f"id: {diff_id}" in src
    assert 'role="switch"' in src
    assert 'data-testid="host-demo-toggle"' in src
    assert 'data-testid="host-start-btn"' in src
    assert 'data-testid="host-reset-btn"' in src

    # Semantic form/buttons, zero raw emojis, zero external URLs, zero unsafe DOM
    assert "<form" in src
    button_tags = re.findall(r"<button\b", src)
    typed_buttons = re.findall(
        r'<button\b(?:\s+key=\{[^}]+\})?\s+type="(?:button|submit)"', src
    )
    assert len(button_tags) >= 14
    assert len(typed_buttons) == len(button_tags), "Every <button> in LobbyView.tsx must declare type"
    assert RAW_EMOJI_RE.search(src) is None, "LobbyView.tsx must use crisp inline SVGs, not raw emojis"
    assert EXTERNAL_URL_RE.search(src) is None, "LobbyView.tsx must not reference external URLs/CDNs"
    assert UNSAFE_DOM_RE.search(src) is None, "LobbyView.tsx must not use unsafe DOM sinks"


@pytest.fixture()
def isolated_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Provide an isolated FastAPI TestClient + temporary SQLite DB for T08 UI-backed API flows."""
    db_path = tmp_path / "t08_lobby_header.sqlite3"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_path))
    monkeypatch.setenv("HOST_PIN", "1234")

    import app.backend.config as config_mod
    import app.backend.db as db_mod
    import app.backend.main as main_mod

    for mod in (config_mod, db_mod):
        for attr in ("BOMBANANA_DB_PATH", "DB_PATH", "DEFAULT_DB_PATH"):
            if hasattr(mod, attr) and isinstance(getattr(mod, attr), (str, Path)):
                monkeypatch.setattr(
                    mod,
                    attr,
                    db_path if isinstance(getattr(mod, attr), Path) else str(db_path),
                )
        if hasattr(mod, "HOST_PIN") and isinstance(getattr(mod, "HOST_PIN"), str):
            monkeypatch.setattr(mod, "HOST_PIN", "1234")

    target_app = main_mod.app
    if hasattr(main_mod, "create_app") and callable(main_mod.create_app):
        sig = inspect.signature(main_mod.create_app)
        required = [
            p
            for p in sig.parameters.values()
            if p.default is inspect.Parameter.empty
            and p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
        ]
        if not required:
            target_app = main_mod.create_app()

    with TestClient(target_app) as client:
        yield client, db_path


def _extract_token(payload: dict) -> str:
    token = payload.get("session_token") or (payload.get("viewer") or {}).get("session_token")
    assert isinstance(token, str) and len(token) > 0
    return token


def test_t08_fr01_fr02_lobby_seat_boundaries_and_stale_heartbeat_release(
    isolated_client: tuple[TestClient, Path],
) -> None:
    """Exercise FR-01 & FR-02 flows backing LobbyView & HeaderBar presence strip."""
    client, db_path = isolated_client

    # Invalid display_name boundaries: empty, whitespace-only, and >24 trimmed chars
    for bad_name in ("", "    ", "K" * 25):
        resp = client.post("/api/lobby/seat", json={"display_name": bad_name, "seat": "blind"})
        assert resp.status_code in (400, 422), f"Expected 400/422 for {bad_name!r}, got {resp.status_code}"

    # State-integrity check: rejected seat claims must leave zero seated rows in SQLite
    with sqlite3.connect(db_path) as conn:
        seated_count = conn.execute(
            "SELECT COUNT(*) FROM player_sessions WHERE seat IS NOT NULL"
        ).fetchone()[0]
    assert seated_count == 0

    # Boundary happy paths: 1-char trimmed name & 24-char trimmed name
    r1 = client.post("/api/lobby/seat", json={"display_name": "  A  ", "seat": "blind"})
    assert r1.status_code == 200
    tok_p1 = _extract_token(r1.json())

    # Occupied seat returns 409 for a second tab
    r_conflict = client.post("/api/lobby/seat", json={"display_name": "Khỉ Hai", "seat": "blind"})
    assert r_conflict.status_code == 409

    # Seat switch frees old seat immediately and updates display_name (24-char max boundary)
    max_name = "Khỉ Chuối Rừng Xanh 1234"  # 24 chars
    assert len(max_name) == 24
    r_switch = client.post(
        "/api/lobby/seat",
        headers={"X-Session-Token": tok_p1},
        json={"display_name": f"  {max_name}  ", "seat": "deaf"},
    )
    assert r_switch.status_code == 200
    state = client.get("/api/state", headers={"X-Session-Token": tok_p1}).json()
    assert state["seats"]["blind"]["occupied"] is False
    assert state["seats"]["deaf"]["occupied"] is True
    assert state["seats"]["deaf"]["display_name"] == max_name

    # FR-02: valid heartbeat -> 200; unknown token -> 401/404
    assert client.post("/api/lobby/heartbeat", headers={"X-Session-Token": tok_p1}).status_code == 200
    assert (
        client.post("/api/lobby/heartbeat", headers={"X-Session-Token": "nonexistent-token"}).status_code
        in (401, 404)
    )

    # Age session past 25s heartbeat timeout and verify next state poll auto-releases seat
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "UPDATE player_sessions SET last_seen_at = last_seen_at - 30.0 WHERE session_token = ?",
            (tok_p1,),
        )
        conn.commit()

    after_timeout = client.get("/api/state").json()
    assert after_timeout["seats"]["deaf"]["occupied"] is False

    # Another player can claim the auto-released seat and then explicitly leave it
    r2 = client.post("/api/lobby/seat", json={"display_name": "Khỉ Mới", "seat": "deaf"})
    assert r2.status_code == 200
    tok_p2 = _extract_token(r2.json())
    r_leave = client.delete("/api/lobby/seat", headers={"X-Session-Token": tok_p2})
    assert r_leave.status_code == 200
    assert client.get("/api/state").json()["seats"]["deaf"]["occupied"] is False


def test_t08_fr03_fr09_host_controls_demo_switcher_kick_and_locked_levels(
    isolated_client: tuple[TestClient, Path],
) -> None:
    """Exercise FR-03 & FR-09 Host Control Panel, Demo 3-role switcher, kick, and Campaign locks."""
    client, db_path = isolated_client

    host_claim = client.post("/api/lobby/seat", json={"display_name": "Chủ Phòng", "seat": "blind"})
    assert host_claim.status_code == 200
    host_token = _extract_token(host_claim.json())

    guest_claim = client.post("/api/lobby/seat", json={"display_name": "Khách Treo", "seat": "mute"})
    assert guest_claim.status_code == 200
    guest_token = _extract_token(guest_claim.json())

    # Non-host actions and wrong PIN must return 403 and leave room_state unchanged
    assert (
        client.post(
            "/api/host/unlock",
            headers={"X-Session-Token": host_token},
            json={"pin": "0000"},
        ).status_code
        == 403
    )
    assert (
        client.put(
            "/api/host/config",
            headers={"X-Session-Token": guest_token},
            json={"demo_mode": True},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/host/kick",
            headers={"X-Session-Token": guest_token},
            json={"seat": "blind"},
        ).status_code
        == 403
    )

    with sqlite3.connect(db_path) as conn:
        mode, level, demo_mode = conn.execute(
            "SELECT mode, campaign_level, demo_mode FROM room_state WHERE id = 1"
        ).fetchone()
    assert (mode, level, demo_mode) == ("campaign", 1, 0)

    # Unlock Host with valid HOST_PIN
    unlock_resp = client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": host_token},
        json={"pin": "1234"},
    )
    assert unlock_resp.status_code == 200

    # FR-09: Selecting locked Campaign level 2 is rejected (400/403) and does not mutate SQLite
    locked_resp = client.put(
        "/api/host/config",
        headers={"X-Session-Token": host_token},
        json={"mode": "campaign", "campaign_level": 2},
    )
    assert locked_resp.status_code in (400, 403)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT campaign_level FROM room_state WHERE id = 1").fetchone()[0] == 1

    # FR-03: Starting normal match with <3 players is rejected with 400
    assert client.post("/api/host/start", headers={"X-Session-Token": host_token}).status_code == 400

    # Host kicks occupied mute seat -> 200 and terminates guest session
    kick_resp = client.post(
        "/api/host/kick",
        headers={"X-Session-Token": host_token},
        json={"seat": "mute"},
    )
    assert kick_resp.status_code == 200
    assert (
        client.post("/api/lobby/heartbeat", headers={"X-Session-Token": guest_token}).status_code
        in (401, 404)
    )

    # Configure Random mode + Demo mode, start solo match, and test HeaderBar X-Demo-Role switcher
    cfg_resp = client.put(
        "/api/host/config",
        headers={"X-Session-Token": host_token},
        json={"mode": "random", "random_difficulty": "medium", "demo_mode": True},
    )
    assert cfg_resp.status_code == 200

    start_resp = client.post("/api/host/start", headers={"X-Session-Token": host_token})
    assert start_resp.status_code in (200, 201)

    for demo_role in ("blind", "deaf", "mute"):
        st = client.get(
            "/api/state",
            headers={"X-Session-Token": host_token, "X-Demo-Role": demo_role},
        )
        assert st.status_code == 200
        body = st.json()
        assert body["room"]["status"] == "playing"
        assert body["room"]["demo_mode"] is True
        assert body["match"]["role_view"] == demo_role
        if demo_role in ("blind", "deaf"):
            assert body["match"].get("manual") is None
        else:
            assert body["match"].get("manual") is not None

    # Achievements endpoint & Host Reset back to lobby
    ach_resp = client.get("/api/achievements")
    assert ach_resp.status_code == 200
    reset_resp = client.post("/api/host/reset", headers={"X-Session-Token": host_token})
    assert reset_resp.status_code == 200
    assert client.get("/api/state").json()["room"]["status"] == "lobby"
