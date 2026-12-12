from pathlib import Path
import subprocess
import shutil
import pytest
from fastapi.testclient import TestClient

import app.backend.main as main_mod


REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "app" / "frontend"
MUTE_COCKPIT_PATH = FRONTEND_DIR / "src" / "components" / "MuteCockpit.tsx"
COMMS_DOCK_PATH = FRONTEND_DIR / "src" / "components" / "CommsDock.tsx"


def _extract_token(payload: dict) -> str:
    if isinstance(payload.get("session_token"), str):
        return payload["session_token"]
    for key in ("session", "player", "you", "data"):
        sub = payload.get(key)
        if isinstance(sub, dict) and isinstance(sub.get("session_token"), str):
            return sub["session_token"]
    raise AssertionError(f"session_token missing in response: {payload}")


@pytest.fixture()
def api_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_file = tmp_path / "bombanana_t10.sqlite3"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.setenv("HOST_PIN", "1234")
    create_fn = getattr(main_mod, "create_app", None)
    app_obj = create_fn() if callable(create_fn) else main_mod.app
    with TestClient(app_obj) as client:
        yield client


def _setup_three_player_four_module_match(client: TestClient) -> dict:
    tokens = {}
    names = {"blind": "KhiMu", "deaf": "KhiDiec", "mute": "KhiCam"}
    for seat, name in names.items():
        res = client.post("/api/lobby/seat", json={"display_name": name, "seat": seat})
        assert res.status_code == 200, res.text
        tokens[seat] = _extract_token(res.json())

    unlock = client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": tokens["mute"]},
        json={"pin": "1234"},
    )
    assert unlock.status_code == 200, unlock.text

    cfg = client.put(
        "/api/host/config",
        headers={"X-Session-Token": tokens["mute"]},
        json={"mode": "random", "random_difficulty": "medium", "demo_mode": False},
    )
    assert cfg.status_code == 200, cfg.text

    start = client.post(
        "/api/host/start",
        headers={"X-Session-Token": tokens["mute"]},
    )
    assert start.status_code in (200, 201), start.text
    return tokens


def test_t10_typescript_typecheck() -> None:
    assert MUTE_COCKPIT_PATH.is_file(), "MuteCockpit.tsx must exist"
    assert COMMS_DOCK_PATH.is_file(), "CommsDock.tsx must exist"

    tsc_js = FRONTEND_DIR / "node_modules" / "typescript" / "bin" / "tsc"
    node_bin = shutil.which("node")
    assert node_bin is not None, "node binary is required for TypeScript verification"
    assert tsc_js.is_file(), f"TypeScript compiler missing at {tsc_js}"

    proc = subprocess.run(
        [node_bin, str(tsc_js), "--noEmit"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    assert proc.returncode == 0, f"tsc --noEmit failed: {proc.stdout} {proc.stderr}"


def test_t10_mute_cockpit_structure_vi_a11y_and_security() -> None:
    src = MUTE_COCKPIT_PATH.read_text(encoding="utf-8")

    # Exported contract & constants
    for symbol in (
        "export const MUTE_GESTURE_COLORS",
        "export const MUTE_GESTURE_FINGERS",
        "export const MUTE_GESTURE_ACTIONS",
        "export const DRAWING_PAD_COLORS",
        "export const DRAWING_VIEWBOX_WIDTH = 320",
        "export const DRAWING_VIEWBOX_HEIGHT = 200",
        "export const MuteCockpit",
        "export default MuteCockpit",
    ):
        assert symbol in src, f"Missing expected export/symbol in MuteCockpit.tsx: {symbol}"

    # 4-tab 100% Vietnamese Bomb Defusal Manual coverage (wires, button, keypad+Braille, simon)
    for manual_marker in (
        "normalizeWiresManual",
        "normalizeButtonManual",
        "normalizeKeypadManual",
        "BrailleTactilePad",
        "JungleSymbolSvg",
        "ĐANG ÁP DỤNG",
        "Đèn nháy",
    ):
        assert manual_marker in src, f"Missing manual feature in MuteCockpit.tsx: {manual_marker}"

    # Gesture Wheel: 6 colors, 1-5 fingers, 5 actions (Cut/Press/Hold/Release/Wait)
    for color_vi in ("Đỏ", "Vàng", "Xanh dương", "Xanh lá", "Trắng", "Đen"):
        assert color_vi in src
    for finger_vi in ("1 ngón", "2 ngón", "3 ngón", "4 ngón", "5 ngón"):
        assert finger_vi in src
    for action_key, action_vi in (
        ("cut", "Cắt"),
        ("press", "Bấm"),
        ("hold", "Giữ"),
        ("release", "Thả"),
        ("wait", "Chờ"),
    ):
        assert f'value: "{action_key}"' in src
        assert f'labelVi: "{action_vi}"' in src

    # Freehand SVG Drawing Pad + Clear button + Slap Teammate button
    for ui_marker in (
        "BẢNG VẼ TAY SVG",
        "<svg",
        "<polyline",
        "onPointerDown={handleCanvasPointerDown}",
        "onPointerMove={handleCanvasPointerMove}",
        "onPointerUp={finalizeStroke}",
        "Xóa bảng vẽ",
        "TÁT ĐỒNG ĐỘI (BỐP!)",
        "playSlapBop",
        "sendSlap",
    ):
        assert ui_marker in src, f"Missing drawing/slap feature in MuteCockpit.tsx: {ui_marker}"

    # Accessibility & Security hygiene (zero XSS / eval / external assets)
    assert 'type="button"' in src
    assert "aria-label=" in src
    assert "focus-visible" in src
    for forbidden in ("dangerouslySetInnerHTML", ".innerHTML", "eval("):
        assert forbidden not in src
    cleaned = src.replace("http://www.w3.org/2000/svg", "")
    assert "http://" not in cleaned and "https://" not in cleaned


def test_t10_comms_dock_structure_vi_a11y_and_security() -> None:
    src = COMMS_DOCK_PATH.read_text(encoding="utf-8")

    for symbol in (
        "export const PTT_MIN_DURATION_MS = 300",
        "export const PTT_MAX_DURATION_MS = 10000",
        "export const PTT_MAX_BYTES = 524288",
        "export const QUICK_CHAT_MAX_LENGTH = 160",
        "export const DEFAULT_DEAF_QUICK_CHAT_PRESETS",
        "export function detectInitialMicEnvironment",
        "export const CommsDock",
        "export default CommsDock",
    ):
        assert symbol in src, f"Missing expected export/constant in CommsDock.tsx: {symbol}"

    # PTT hold (pointer + Spacebar when not typing) & hard lock for mute
    for ptt_marker in (
        'data-testid="comms-dock"',
        'data-testid="ptt-walkie-button"',
        "onPointerDown={handlePttPointerDown}",
        "onPointerUp={handlePttPointerRelease}",
        "isTypingOrInteractiveElement",
        "KHÓA CỨNG BỘ ĐÀM (KHỈ CÂM)",
        "GIỮ ĐỂ NÓI VỚI KHỈ MÙ",
        "GIỮ ĐỂ NÓI VỚI KHỈ CÂM",
        "/api/comms/voice",
        "X-Duration-Ms",
        "audio/webm",
    ):
        assert ptt_marker in src, f"Missing PTT feature in CommsDock.tsx: {ptt_marker}"

    # Live playback indicator, Deaf hard-mute, HTTP/no-mic banner, and Deaf quick-chat
    for comms_marker in (
        "Đang phát tiếng từ ",
        'data-testid="comms-playback-active"',
        'data-testid="comms-playback-deaf-muted"',
        "Loa bị khóa cứng (Vai Khỉ Điếc)",
        'data-testid="comms-mic-fallback-banner"',
        "insecure_http",
        "permission_denied",
        'htmlFor="comms-quick-chat-input"',
        'id="comms-quick-chat-input"',
        'data-testid="deaf-quick-chat-input"',
        'data-testid="deaf-quick-chat-submit"',
        "@media (max-width: 767px)",
        "focus-visible",
    ):
        assert comms_marker in src, f"Missing CommsDock UI/a11y marker: {comms_marker}"

    for forbidden in ("dangerouslySetInnerHTML", ".innerHTML", "eval("):
        assert forbidden not in src
    cleaned = src.replace("http://www.w3.org/2000/svg", "")
    assert "http://" not in cleaned and "https://" not in cleaned


def test_t10_mute_manual_gestures_drawing_and_slap_api_flow(api_client: TestClient) -> None:
    tokens = _setup_three_player_four_module_match(api_client)

    # 1. FR-04 & FR-06: Only mute receives the 4-module Bomb Defusal Manual
    mute_state_res = api_client.get("/api/state", headers={"X-Session-Token": tokens["mute"]})
    assert mute_state_res.status_code == 200
    mute_state = mute_state_res.json()
    mute_match = mute_state["match"]
    assert mute_match.get("role_view") == "mute"
    manual = mute_match.get("manual") or mute_state.get("manual")
    assert isinstance(manual, dict)
    for mod_key in ("wires", "button", "keypad", "simon"):
        assert mod_key in manual, f"Manual missing {mod_key} section: {manual.keys()}"

    for other_role in ("blind", "deaf"):
        other_state = api_client.get(
            "/api/state", headers={"X-Session-Token": tokens[other_role]}
        ).json()
        other_match = other_state["match"]
        assert other_match.get("manual") is None
        assert other_state.get("manual") is None

    # 2. FR-05 Happy Path: Mute sends Gesture Wheel signals (color, fingers, action), SVG strokes, and Slap
    for category, value in (("color", "red"), ("fingers", "3"), ("action", "cut")):
        g_res = api_client.post(
            "/api/comms/gesture",
            headers={"X-Session-Token": tokens["mute"]},
            json={"category": category, "value": value},
        )
        assert g_res.status_code == 200, g_res.text

    draw_res = api_client.post(
        "/api/comms/drawing",
        headers={"X-Session-Token": tokens["mute"]},
        json={
            "action": "add_stroke",
            "color": "#FACC15",
            "points": [[12.5, 24.0], [80.0, 95.5], [140.0, 110.0]],
        },
    )
    assert draw_res.status_code == 200, draw_res.text

    slap_res = api_client.post(
        "/api/comms/slap",
        headers={"X-Session-Token": tokens["mute"]},
    )
    assert slap_res.status_code == 200, slap_res.text

    # Deaf polling observes gestures, SVG strokes, and slap event
    deaf_poll = api_client.get("/api/state", headers={"X-Session-Token": tokens["deaf"]}).json()
    deaf_comms = deaf_poll["comms"]
    gestures = deaf_comms.get("mute_gestures", [])
    assert len(gestures) == 3
    assert [(g["category"], g["value"]) for g in gestures] == [
        ("color", "red"),
        ("fingers", "3"),
        ("action", "cut"),
    ]
    strokes = deaf_comms.get("svg_strokes", [])
    assert len(strokes) == 1
    assert strokes[0]["color"] == "#FACC15"
    assert len(deaf_comms.get("slap_events", [])) == 1

    # 3. Boundary & State-Integrity: Invalid gesture/drawing payloads rejected without corrupting state
    bad_gesture = api_client.post(
        "/api/comms/gesture",
        headers={"X-Session-Token": tokens["mute"]},
        json={"category": "invalid_cat", "value": ""},
    )
    assert bad_gesture.status_code in (400, 422)

    bad_draw = api_client.post(
        "/api/comms/drawing",
        headers={"X-Session-Token": tokens["mute"]},
        json={"action": "unknown_action"},
    )
    assert bad_draw.status_code in (400, 422)

    # Cross-role 403 checks & verify comms counts stayed unchanged
    for non_mute in ("blind", "deaf"):
        assert (
            api_client.post(
                "/api/comms/gesture",
                headers={"X-Session-Token": tokens[non_mute]},
                json={"category": "action", "value": "wait"},
            ).status_code
            == 403
        )
        assert (
            api_client.post(
                "/api/comms/drawing",
                headers={"X-Session-Token": tokens[non_mute]},
                json={"action": "clear"},
            ).status_code
            == 403
        )
        assert (
            api_client.post(
                "/api/comms/slap",
                headers={"X-Session-Token": tokens[non_mute]},
            ).status_code
            == 403
        )

    deaf_after_reject = api_client.get(
        "/api/state", headers={"X-Session-Token": tokens["deaf"]}
    ).json()["comms"]
    assert len(deaf_after_reject["mute_gestures"]) == 3
    assert len(deaf_after_reject["svg_strokes"]) == 1

    # Clear SVG canvas works for mute
    clear_res = api_client.post(
        "/api/comms/drawing",
        headers={"X-Session-Token": tokens["mute"]},
        json={"action": "clear"},
    )
    assert clear_res.status_code == 200
    deaf_after_clear = api_client.get(
        "/api/state", headers={"X-Session-Token": tokens["deaf"]}
    ).json()["comms"]
    assert deaf_after_clear["svg_strokes"] == []

    # Mute is strictly blocked (403) from defusing modules and strikes do not change
    blind_match_before = api_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    ).json()["match"]
    first_module_id = blind_match_before["modules"][0]["module_id"]
    strikes_before = blind_match_before["strikes"]

    mute_defuse = api_client.post(
        f"/api/game/modules/{first_module_id}/action",
        headers={"X-Session-Token": tokens["mute"]},
        json={"action_type": "cut_wire", "wire_index": 1},
    )
    assert mute_defuse.status_code == 403
    strikes_after = api_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    ).json()["match"]["strikes"]
    assert strikes_after == strikes_before


def test_t10_comms_dock_walkie_talkie_quick_chat_and_demo_role_flow(
    api_client: TestClient,
) -> None:
    tokens = _setup_three_player_four_module_match(api_client)
    sample_webm = bytes([0x1A, 0x45, 0xDF, 0xA3]) + (b"bombanana-opus-frame" * 12)

    # 1. Walkie-Talkie happy path: deaf -> blind and blind -> mute
    up_deaf = api_client.post(
        "/api/comms/voice",
        headers={
            "X-Session-Token": tokens["deaf"],
            "Content-Type": "audio/webm",
            "X-Duration-Ms": "1450",
        },
        content=sample_webm,
    )
    assert up_deaf.status_code in (200, 201), up_deaf.text

    blind_poll = api_client.get("/api/state", headers={"X-Session-Token": tokens["blind"]}).json()
    blind_clips = blind_poll["comms"].get("voice_clips", [])
    assert len(blind_clips) == 1
    deaf_clip_id = blind_clips[0]["clip_id"]

    # Blind downloads clip binary; Deaf is hard-blocked with 403; Mute is non-recipient (403)
    dl_blind = api_client.get(
        f"/api/comms/voice/{deaf_clip_id}",
        headers={"X-Session-Token": tokens["blind"]},
    )
    assert dl_blind.status_code == 200
    assert dl_blind.content == sample_webm

    assert (
        api_client.get(
            f"/api/comms/voice/{deaf_clip_id}",
            headers={"X-Session-Token": tokens["deaf"]},
        ).status_code
        == 403
    )
    assert (
        api_client.get(
            f"/api/comms/voice/{deaf_clip_id}",
            headers={"X-Session-Token": tokens["mute"]},
        ).status_code
        == 403
    )

    # Blind -> Mute voice clip
    up_blind = api_client.post(
        "/api/comms/voice",
        headers={
            "X-Session-Token": tokens["blind"],
            "Content-Type": "audio/webm",
            "X-Duration-Ms": "2100",
        },
        content=sample_webm,
    )
    assert up_blind.status_code in (200, 201), up_blind.text
    mute_clips = api_client.get(
        "/api/state", headers={"X-Session-Token": tokens["mute"]}
    ).json()["comms"].get("voice_clips", [])
    blind_clip_ids = [c["clip_id"] for c in mute_clips if c.get("sender_role") == "blind"]
    assert len(blind_clip_ids) == 1
    dl_mute = api_client.get(
        f"/api/comms/voice/{blind_clip_ids[0]}",
        headers={"X-Session-Token": tokens["mute"]},
    )
    assert dl_mute.status_code == 200
    assert dl_mute.content == sample_webm

    # 2. Walkie-Talkie boundary & RBAC rejections (mute 403, <300ms 400/422, >10000ms 400/422, >512KB 413, bad MIME 400)
    assert (
        api_client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": tokens["mute"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "1000",
            },
            content=sample_webm,
        ).status_code
        == 403
    )
    assert (
        api_client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "150",
            },
            content=sample_webm,
        ).status_code
        in (400, 422)
    )
    assert (
        api_client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "12000",
            },
            content=sample_webm,
        ).status_code
        in (400, 422)
    )
    assert (
        api_client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "text/plain",
                "X-Duration-Ms": "1000",
            },
            content=sample_webm,
        ).status_code
        == 400
    )
    oversized_webm = b"x" * (524288 + 64)
    assert (
        api_client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "3000",
            },
            content=oversized_webm,
        ).status_code
        == 413
    )

    # 3. Quick Chat (deaf -> blind): 1..160 chars happy path, boundaries 0 & 161 rejected, blind/mute 403
    chat_ok = api_client.post(
        "/api/comms/chat",
        headers={"X-Session-Token": tokens["deaf"]},
        json={"text": "Cắt dây vị trí số 2 ngay!"},
    )
    assert chat_ok.status_code in (200, 201), chat_ok.text

    for invalid_text in ("", "   ", "A" * 161):
        bad_chat = api_client.post(
            "/api/comms/chat",
            headers={"X-Session-Token": tokens["deaf"]},
            json={"text": invalid_text},
        )
        assert bad_chat.status_code in (400, 422)

    for forbidden_role in ("blind", "mute"):
        assert (
            api_client.post(
                "/api/comms/chat",
                headers={"X-Session-Token": tokens[forbidden_role]},
                json={"text": "Thử gửi trái quyền"},
            ).status_code
            == 403
        )

    blind_chats = api_client.get(
        "/api/state", headers={"X-Session-Token": tokens["blind"]}
    ).json()["comms"].get("quick_chats", [])
    assert len(blind_chats) == 1
    assert blind_chats[0]["text"] == "Cắt dây vị trí số 2 ngay!"

    # 4. Demo Mode X-Demo-Role perspective switching supported by MuteCockpit & CommsDock
    host_tok = tokens["mute"]
    assert api_client.post("/api/host/reset", headers={"X-Session-Token": host_tok}).status_code == 200
    assert (
        api_client.put(
            "/api/host/config",
            headers={"X-Session-Token": host_tok},
            json={"mode": "campaign", "campaign_level": 1, "demo_mode": True},
        ).status_code
        == 200
    )
    assert (
        api_client.post("/api/host/start", headers={"X-Session-Token": host_tok}).status_code
        in (200, 201)
    )

    # Host acting as mute via X-Demo-Role can send gesture, and acting as deaf can send quick chat
    demo_gesture = api_client.post(
        "/api/comms/gesture",
        headers={"X-Session-Token": host_tok, "X-Demo-Role": "mute"},
        json={"category": "action", "value": "hold"},
    )
    assert demo_gesture.status_code == 200

    demo_chat = api_client.post(
        "/api/comms/chat",
        headers={"X-Session-Token": host_tok, "X-Demo-Role": "deaf"},
        json={"text": "Nhấn giữ nút và chờ đèn LED!"},
    )
    assert demo_chat.status_code in (200, 201)
