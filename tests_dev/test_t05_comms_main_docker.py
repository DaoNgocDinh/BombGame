from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.backend.comms_store import MAX_VOICE_CLIP_BYTES, get_comms_store
from app.backend.main import create_app

SAMPLE_WEBM = b"\x1a\x45\xdf\xa3" + b"\x9f\x42\x86\x81\x01" * 32


def _extract_token(payload: dict[str, Any]) -> str:
    if isinstance(payload.get("session_token"), str):
        return payload["session_token"]
    for value in payload.values():
        if isinstance(value, dict) and isinstance(value.get("session_token"), str):
            return value["session_token"]
    raise AssertionError(f"Could not find session_token in {payload}")


def _store_items(store: Any, attr_name: str) -> list[Any]:
    attr = getattr(store, attr_name)
    value = attr() if callable(attr) else attr
    return list(value)


def _reset_store() -> None:
    store = get_comms_store()
    for name in ("reset", "clear", "clear_all"):
        fn = getattr(store, name, None)
        if callable(fn):
            fn()
            return


@pytest.fixture()
def t05_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[TestClient, Path, Path]:
    db_path = tmp_path / "t05_bombanana.db"
    dist_dir = tmp_path / "frontend_dist"
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text(
        "<!doctype html><html lang='vi'><body><div id='root'>Bombanana</div></body></html>",
        encoding="utf-8",
    )
    (dist_dir / "assets" / "index-t05.js").write_text(
        "export const READY = true;",
        encoding="utf-8",
    )
    (dist_dir / "manifest.json").write_text(
        '{"name":"Bombanana"}',
        encoding="utf-8",
    )

    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_path))
    monkeypatch.setenv("HOST_PIN", "4321")
    monkeypatch.setenv("PORT", "8123")
    _reset_store()

    application = create_app(dist_dir=dist_dir)
    with TestClient(application) as client:
        yield client, db_path, dist_dir
    _reset_store()


def _claim_three_seats(client: TestClient) -> dict[str, str]:
    tokens: dict[str, str] = {}
    names = {
        "blind": "Khỉ Mù",
        "deaf": "Khỉ Điếc",
        "mute": "Khỉ Câm",
    }
    for seat, display_name in names.items():
        res = client.post(
            "/api/lobby/seat",
            json={"display_name": display_name, "seat": seat},
        )
        assert res.status_code == 200, res.text
        tokens[seat] = _extract_token(res.json())
    return tokens


def test_walkie_talkie_voice_upload_download_rbac_boundaries_and_pruning(
    t05_client: tuple[TestClient, Path, Path],
) -> None:
    client, _, _ = t05_client
    tokens = _claim_three_seats(client)

    # 1. Deaf -> Blind valid upload (with codecs parameter on audio/webm)
    up_deaf = client.post(
        "/api/comms/voice",
        content=SAMPLE_WEBM,
        headers={
            "X-Session-Token": tokens["deaf"],
            "Content-Type": "audio/webm;codecs=opus",
            "X-Duration-Ms": "1450",
        },
    )
    assert up_deaf.status_code == 201, up_deaf.text
    clip_meta = up_deaf.json()["clip"]
    deaf_clip_id = clip_meta["clip_id"]
    assert clip_meta["sender_role"] == "deaf"
    assert clip_meta["target_role"] == "blind"
    assert clip_meta["duration_ms"] == 1450

    # Blind (authorized target) fetches raw binary audio/webm
    dl_blind = client.get(
        f"/api/comms/voice/{deaf_clip_id}",
        headers={"X-Session-Token": tokens["blind"]},
    )
    assert dl_blind.status_code == 200
    assert dl_blind.headers["content-type"].startswith("audio/webm")
    assert dl_blind.headers["X-Duration-Ms"] == "1450"
    assert dl_blind.headers["X-Sender-Role"] == "deaf"
    assert dl_blind.content == SAMPLE_WEBM

    # Deaf (always 403), Mute (non-recipient -> 403), and anonymous (403) cannot fetch
    assert (
        client.get(
            f"/api/comms/voice/{deaf_clip_id}",
            headers={"X-Session-Token": tokens["deaf"]},
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"/api/comms/voice/{deaf_clip_id}",
            headers={"X-Session-Token": tokens["mute"]},
        ).status_code
        == 403
    )
    assert client.get(f"/api/comms/voice/{deaf_clip_id}").status_code == 403

    # 2. Blind -> Mute valid upload at exact 300ms lower boundary and 512 KB exact boundary
    max_payload = b"\x1a\x45\xdf\xa3" + b"\x00" * (MAX_VOICE_CLIP_BYTES - 4)
    up_blind = client.post(
        "/api/comms/voice",
        content=max_payload,
        headers={
            "X-Session-Token": tokens["blind"],
            "Content-Type": "audio/webm",
            "X-Duration-Ms": "300",
        },
    )
    assert up_blind.status_code == 201, up_blind.text
    blind_clip_id = up_blind.json()["clip"]["clip_id"]
    assert up_blind.json()["clip"]["target_role"] == "mute"

    dl_mute = client.get(
        f"/api/comms/voice/{blind_clip_id}",
        headers={"X-Session-Token": tokens["mute"]},
    )
    assert dl_mute.status_code == 200
    assert len(dl_mute.content) == MAX_VOICE_CLIP_BYTES

    # Blind (sender/non-recipient) and Deaf cannot fetch Blind -> Mute clip
    assert (
        client.get(
            f"/api/comms/voice/{blind_clip_id}",
            headers={"X-Session-Token": tokens["blind"]},
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"/api/comms/voice/{blind_clip_id}",
            headers={"X-Session-Token": tokens["deaf"]},
        ).status_code
        == 403
    )

    # 3. Mute & unauthenticated/unseated upload attempts -> 403
    assert (
        client.post(
            "/api/comms/voice",
            content=SAMPLE_WEBM,
            headers={
                "X-Session-Token": tokens["mute"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "1000",
            },
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/comms/voice",
            content=SAMPLE_WEBM,
            headers={
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "1000",
            },
        ).status_code
        == 403
    )

    # 4. Size > 512 KB -> 413; invalid MIME, empty body, or invalid duration -> 400; missing clip -> 404
    assert (
        client.post(
            "/api/comms/voice",
            content=b"x" * (MAX_VOICE_CLIP_BYTES + 1),
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "1000",
            },
        ).status_code
        == 413
    )
    assert (
        client.post(
            "/api/comms/voice",
            content=b"",
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "1000",
            },
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/comms/voice",
            content=SAMPLE_WEBM,
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/mp3",
                "X-Duration-Ms": "1000",
            },
        ).status_code
        == 400
    )
    for bad_duration in ("299", "10001", "abc", ""):
        assert (
            client.post(
                "/api/comms/voice",
                content=SAMPLE_WEBM,
                headers={
                    "X-Session-Token": tokens["deaf"],
                    "Content-Type": "audio/webm",
                    "X-Duration-Ms": bad_duration,
                },
            ).status_code
            == 400
        )

    assert (
        client.get(
            "/api/comms/voice/missing-clip-id",
            headers={"X-Session-Token": tokens["blind"]},
        ).status_code
        == 404
    )

    # 5. Bounded 20-clip ring store auto-prunes oldest clips
    uploaded_ids: list[str] = []
    for idx in range(22):
        res = client.post(
            "/api/comms/voice",
            content=SAMPLE_WEBM + bytes([idx]),
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "10000",
            },
        )
        assert res.status_code == 201
        uploaded_ids.append(res.json()["clip"]["clip_id"])

    # First 2 of the 22 batch (plus earlier clips) were pruned; latest 20 remain accessible
    for pruned_id in uploaded_ids[:2]:
        assert (
            client.get(
                f"/api/comms/voice/{pruned_id}",
                headers={"X-Session-Token": tokens["blind"]},
            ).status_code
            == 404
        )
    for retained_id in uploaded_ids[2:]:
        assert (
            client.get(
                f"/api/comms/voice/{retained_id}",
                headers={"X-Session-Token": tokens["blind"]},
            ).status_code
            == 200
        )


def test_quick_chat_gesture_drawing_slap_rbac_validation_and_state_integrity(
    t05_client: tuple[TestClient, Path, Path],
) -> None:
    client, _, _ = t05_client
    tokens = _claim_three_seats(client)
    store = get_comms_store()

    # --- Quick Chat (deaf -> blind only, 201) ---
    chat_ok = client.post(
        "/api/comms/chat",
        headers={"X-Session-Token": tokens["deaf"]},
        json={"text": "Cắt dây thứ 3 tính từ trên xuống!"},
    )
    assert chat_ok.status_code == 201, chat_ok.text
    assert chat_ok.json()["ok"] is True
    assert "Cắt dây thứ 3" in chat_ok.json()["message"]["text"]

    blind_poll = client.get("/api/state", headers={"X-Session-Token": tokens["blind"]})
    assert blind_poll.status_code == 200
    assert "Cắt dây thứ 3" in blind_poll.text

    for forbidden_role in ("blind", "mute"):
        assert (
            client.post(
                "/api/comms/chat",
                headers={"X-Session-Token": tokens[forbidden_role]},
                json={"text": "Không được phép"},
            ).status_code
            == 403
        )
    assert client.post("/api/comms/chat", json={"text": "Ẩn danh"}).status_code == 403

    for invalid_body in ({"text": ""}, {"text": "   "}, {"text": "x" * 161}, {}):
        assert (
            client.post(
                "/api/comms/chat",
                headers={"X-Session-Token": tokens["deaf"]},
                json=invalid_body,
            ).status_code
            == 400
        )
    assert (
        client.post(
            "/api/comms/chat",
            headers={
                "X-Session-Token": tokens["deaf"],
                "Content-Type": "application/json",
            },
            content=b"{not-valid-json",
        ).status_code
        == 400
    )
    assert len(_store_items(store, "quick_chats")) == 1

    # --- Mute Gesture (mute only, 200) ---
    for category, value in (
        ("color", "red"),
        ("fingers", "3"),
        ("action", "cut"),
    ):
        g_res = client.post(
            "/api/comms/gesture",
            headers={"X-Session-Token": tokens["mute"]},
            json={"category": category, "value": value},
        )
        assert g_res.status_code == 200, g_res.text
        assert g_res.json()["gesture"]["category"] == category

    for forbidden_role in ("blind", "deaf"):
        assert (
            client.post(
                "/api/comms/gesture",
                headers={"X-Session-Token": tokens[forbidden_role]},
                json={"category": "fingers", "value": "2"},
            ).status_code
            == 403
        )
    for bad_gesture in (
        {"category": "unknown", "value": "1"},
        {"category": "fingers", "value": ""},
        {"category": "action", "value": "v" * 40},
    ):
        assert (
            client.post(
                "/api/comms/gesture",
                headers={"X-Session-Token": tokens["mute"]},
                json=bad_gesture,
            ).status_code
            == 400
        )

    # --- Mute SVG Drawing (mute only, 200) + State Integrity on Rejected Mutations ---
    draw_ok = client.post(
        "/api/comms/drawing",
        headers={"X-Session-Token": tokens["mute"]},
        json={
            "action": "add_stroke",
            "color": "#FFD166",
            "points": [[12.0, 24.5], [48.25, 96.0], [120.0, 140.0]],
        },
    )
    assert draw_ok.status_code == 200, draw_ok.text
    assert draw_ok.json()["stroke_count"] == 1
    assert len(_store_items(store, "svg_strokes")) == 1

    deaf_poll = client.get("/api/state", headers={"X-Session-Token": tokens["deaf"]})
    assert deaf_poll.status_code == 200

    # Rejected role & malformed/overlong strokes MUST NOT mutate svg_strokes
    for forbidden_role in ("blind", "deaf"):
        assert (
            client.post(
                "/api/comms/drawing",
                headers={"X-Session-Token": tokens[forbidden_role]},
                json={"action": "clear"},
            ).status_code
            == 403
        )
    for bad_drawing in (
        {"action": "add_stroke", "color": "#FFD166", "points": []},
        {"action": "add_stroke", "color": "   ", "points": [[1, 2]]},
        {"action": "add_stroke", "color": "#" + "F" * 40, "points": [[1, 2]]},
        {"action": "add_stroke", "points": [[1.0]]},
        {"action": "add_stroke", "points": [[float(i), 1.0] for i in range(2001)]},
        {"action": "unknown_action", "points": [[1.0, 2.0]]},
    ):
        assert (
            client.post(
                "/api/comms/drawing",
                headers={"X-Session-Token": tokens["mute"]},
                json=bad_drawing,
            ).status_code
            == 400
        )
    retained_strokes = _store_items(store, "svg_strokes")
    assert len(retained_strokes) == 1
    assert not math.isnan(retained_strokes[0].points[0][0])

    clear_ok = client.post(
        "/api/comms/drawing",
        headers={"X-Session-Token": tokens["mute"]},
        json={"action": "clear"},
    )
    assert clear_ok.status_code == 200
    assert clear_ok.json()["stroke_count"] == 0
    assert len(_store_items(store, "svg_strokes")) == 0

    # --- Mute Slap (mute only, 200) + State Integrity ---
    slap_ok = client.post(
        "/api/comms/slap",
        headers={"X-Session-Token": tokens["mute"]},
    )
    assert slap_ok.status_code == 200, slap_ok.text
    assert slap_ok.json()["ok"] is True
    assert len(_store_items(store, "slap_events")) == 1

    for forbidden_role in ("blind", "deaf"):
        assert (
            client.post(
                "/api/comms/slap",
                headers={"X-Session-Token": tokens[forbidden_role]},
            ).status_code
            == 403
        )
    assert client.post("/api/comms/slap").status_code == 403
    assert len(_store_items(store, "slap_events")) == 1


def test_demo_mode_comms_perspective_switching_and_host_reset_clears_ephemeral_store(
    t05_client: tuple[TestClient, Path, Path],
) -> None:
    client, _, _ = t05_client

    host_seat = client.post(
        "/api/lobby/seat",
        json={"display_name": "Host Demo", "seat": "blind"},
    )
    assert host_seat.status_code == 200
    host_token = _extract_token(host_seat.json())

    guest_seat = client.post(
        "/api/lobby/seat",
        json={"display_name": "Khách", "seat": "deaf"},
    )
    assert guest_seat.status_code == 200
    guest_token = _extract_token(guest_seat.json())

    unlock_res = client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": host_token},
        json={"pin": "4321"},
    )
    assert unlock_res.status_code == 200

    cfg_res = client.put(
        "/api/host/config",
        headers={"X-Session-Token": host_token},
        json={
            "mode": "campaign",
            "campaign_level": 1,
            "random_difficulty": "easy",
            "demo_mode": True,
        },
    )
    assert cfg_res.status_code == 200

    # Host can switch perspective via X-Demo-Role across deaf -> blind -> mute
    voice_res = client.post(
        "/api/comms/voice",
        content=SAMPLE_WEBM,
        headers={
            "X-Session-Token": host_token,
            "X-Demo-Role": "deaf",
            "Content-Type": "audio/webm",
            "X-Duration-Ms": "900",
        },
    )
    assert voice_res.status_code == 201
    clip_id = voice_res.json()["clip"]["clip_id"]

    # Host viewing as deaf still gets 403 on audio playback (backend filtering preserved)
    assert (
        client.get(
            f"/api/comms/voice/{clip_id}",
            headers={"X-Session-Token": host_token, "X-Demo-Role": "deaf"},
        ).status_code
        == 403
    )
    # Host viewing as blind can download deaf->blind clip
    assert (
        client.get(
            f"/api/comms/voice/{clip_id}",
            headers={"X-Session-Token": host_token, "X-Demo-Role": "blind"},
        ).status_code
        == 200
    )
    # Host viewing as mute can slap & draw, while non-host attempting X-Demo-Role gets 403
    assert (
        client.post(
            "/api/comms/slap",
            headers={"X-Session-Token": host_token, "X-Demo-Role": "mute"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/comms/slap",
            headers={"X-Session-Token": guest_token, "X-Demo-Role": "mute"},
        ).status_code
        == 403
    )

    # Host reset clears ephemeral comms
    reset_res = client.post(
        "/api/host/reset",
        headers={"X-Session-Token": host_token},
    )
    assert reset_res.status_code == 200
    assert len(_store_items(get_comms_store(), "slap_events")) == 0
    assert (
        client.get(
            f"/api/comms/voice/{clip_id}",
            headers={"X-Session-Token": host_token, "X-Demo-Role": "blind"},
        ).status_code
        == 404
    )


def test_main_health_single_port_static_spa_fallback_and_traversal_guard(
    t05_client: tuple[TestClient, Path, Path],
    tmp_path: Path,
) -> None:
    client, db_path, _ = t05_client

    # Health endpoint confirms SQLite ready + PRAGMA foreign_keys=ON
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"
    assert health.json()["sqlite_ready"] is True
    assert health.json()["foreign_keys"] is True
    assert db_path.is_file()

    # Root & built static assets served on the same application instance
    index_res = client.get("/")
    assert index_res.status_code == 200
    assert "text/html" in index_res.headers["content-type"]
    assert "Bombanana" in index_res.text

    js_res = client.get("/assets/index-t05.js")
    assert js_res.status_code == 200
    assert "export const READY = true;" in js_res.text

    manifest_res = client.get("/manifest.json")
    assert manifest_res.status_code == 200
    assert manifest_res.json()["name"] == "Bombanana"

    # SPA client route falls back to index.html
    spa_res = client.get("/cockpit/demo")
    assert spa_res.status_code == 200
    assert "text/html" in spa_res.headers["content-type"]
    assert "Bombanana" in spa_res.text

    # Missing asset under /assets/* and unknown /api/* routes return 404 (never index.html)
    missing_asset = client.get("/assets/nonexistent.js")
    assert missing_asset.status_code == 404

    unknown_api = client.get("/api/unknown-endpoint")
    assert unknown_api.status_code == 404
    assert "text/html" not in unknown_api.headers.get("content-type", "")

    # Path traversal outside dist_dir is rejected
    secret_file = tmp_path / "secret.txt"
    secret_file.write_text("TOP_SECRET", encoding="utf-8")
    traversal_res = client.get("/..%2Fsecret.txt")
    assert traversal_res.status_code == 404
    assert "TOP_SECRET" not in traversal_res.text

    # When dist/ directory has not been built yet, / returns clean 404 while /api/health still works
    missing_dist_app = create_app(dist_dir=tmp_path / "no_dist_here")
    with TestClient(missing_dist_app) as no_dist_client:
        assert no_dist_client.get("/api/health").status_code == 200
        assert no_dist_client.get("/").status_code == 404
        assert no_dist_client.get("/lobby").status_code == 404


def test_dockerfile_multistage_single_port_packaging_contract() -> None:
    dockerfile = ROOT_DIR / "app" / "Dockerfile"
    assert dockerfile.is_file()
    text = dockerfile.read_text(encoding="utf-8")

    assert "FROM node:" in text
    assert "npm run build" in text
    assert "FROM python:" in text
    assert "COPY --from=frontend-build" in text
    assert "/srv/app/frontend/dist" in text
    assert "PORT=" in text
    assert "BOMBANANA_DB_PATH=" in text
    assert "HOST_PIN=" in text
    assert "uvicorn app.backend.main:app" in text
    assert "${PORT" in text
