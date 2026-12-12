"""T07 verification suite: Web Audio SFX engine, Walkie-Talkie PTT & playback, and pure inline SVG primitives."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "app" / "frontend"
SFX_FILE = FRONTEND_DIR / "src" / "audio" / "sfxEngine.ts"
WALKIE_FILE = FRONTEND_DIR / "src" / "audio" / "walkieTalkie.ts"
SVG_FILE = FRONTEND_DIR / "src" / "components" / "SvgPrimitives.tsx"


def test_t07_files_exist_and_typescript_compiles() -> None:
    """All T07 TypeScript/TSX modules must exist and pass real tsc --noEmit typechecking."""
    for path in (SFX_FILE, WALKIE_FILE, SVG_FILE):
        assert path.is_file(), f"Missing required T07 file: {path}"

    tsc_js = FRONTEND_DIR / "node_modules" / "typescript" / "bin" / "tsc"
    node_bin = shutil.which("node")
    if node_bin and tsc_js.is_file():
        cmd = [node_bin, str(tsc_js), "--noEmit"]
    else:
        npm_bin = shutil.which("npm")
        assert npm_bin is not None, "Neither node+tsc nor npm executable available"
        cmd = [npm_bin, "exec", "--", "tsc", "--noEmit"]

    proc = subprocess.run(
        cmd,
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        timeout=90,
        check=False,
    )
    assert proc.returncode == 0, (
        f"TypeScript check failed (exit {proc.returncode}):\n"
        f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )


def test_t07_zero_external_assets_and_security_hygiene() -> None:
    """Verify ADR-05 / NFR-01 zero external media/CDN assets and OWASP DOM XSS hygiene."""
    forbidden_patterns = [
        r"dangerouslySetInnerHTML",
        r"\.innerHTML\s*=",
        r"\beval\s*\(",
        r"<img\b",
        r"\.(?:mp3|wav|ogg|aac|m4a|png|jpe?g|webp|gif|woff2?)\b",
    ]
    for path in (SFX_FILE, WALKIE_FILE, SVG_FILE):
        source = path.read_text(encoding="utf-8")
        for pat in forbidden_patterns:
            assert re.search(pat, source, flags=re.IGNORECASE) is None, (
                f"Forbidden pattern {pat!r} found in {path.name}"
            )

        urls = re.findall(r"https?://[^\s\"'`>]+", source)
        allowed_urls = {"http://www.w3.org/2000/svg"}
        unexpected_urls = set(urls) - allowed_urls
        assert not unexpected_urls, (
            f"External URLs forbidden by NFR-01/ADR-05 in {path.name}: {unexpected_urls}"
        )


def test_t07_sfx_engine_synthesizes_all_8_sfx_and_enforces_deaf_hard_mute() -> None:
    """FR-07 & FR-08: sfxEngine.ts synthesizes 8 procedural Web Audio SFX, UI mute toggle, and deaf hard-mute."""
    source = SFX_FILE.read_text(encoding="utf-8")

    required_sfx_ids = [
        "countdown_tick",
        "wire_snip",
        "button_click",
        "slap_bop",
        "blackout",
        "overheat_siren",
        "boom",
        "victory",
    ]
    for sfx_id in required_sfx_ids:
        assert f'"{sfx_id}"' in source, f"Missing SFX identifier {sfx_id!r} in sfxEngine.ts"
        assert f'case "{sfx_id}":' in source, f"Dispatcher missing case for {sfx_id!r}"

    web_audio_primitives = [
        "AudioContext",
        "createOscillator",
        "createGain",
        "createBiquadFilter",
        "createBuffer",
        "createBufferSource",
    ]
    for primitive in web_audio_primitives:
        assert primitive in source, f"Expected Web Audio API primitive {primitive} in sfxEngine.ts"

    assert "URGENT_COUNTDOWN_THRESHOLD_SEC = 30" in source
    assert "computeCountdownTickIntervalMs" in source
    assert "toggleMute" in source
    assert "setUserMuted" in source
    assert 'effectiveRole === "deaf"' in source or 'resolvedRole === "deaf"' in source
    assert "isHardMuted" in source
    assert "useSfxEngine" in source


def test_t07_walkie_talkie_constraints_ptt_autoplay_and_fallbacks() -> None:
    """FR-05 & ADR-02: walkieTalkie.ts enforces MediaRecorder audio/webm (0.3-10s, <=512KB), PTT, auto-play, and Vi fallbacks."""
    source = WALKIE_FILE.read_text(encoding="utf-8")

    assert 'WALKIE_MIME_TYPE = "audio/webm"' in source
    assert "WALKIE_MIN_DURATION_MS = 300" in source
    assert "WALKIE_MAX_DURATION_MS = 10000" in source
    assert "WALKIE_MAX_BYTES = 512 * 1024" in source

    assert "MediaRecorder" in source
    assert "getUserMedia" in source
    assert "onPointerDown" in source and "onPointerUp" in source
    assert 'event.code === "Space"' in source
    assert "isEditableTypingElement" in source
    for tag in ("INPUT", "TEXTAREA", "SELECT"):
        assert f'"{tag}"' in source
    assert "isContentEditable" in source

    assert 'role === "deaf" || role === "blind"' in source
    assert 'role === "blind" || role === "mute"' in source
    assert 'effectiveRole === "mute"' in source
    assert "Đang phát tiếng từ" in source
    assert "uploadVoiceClip" in source
    assert "downloadVoiceClip" in source

    assert "isSecureContext" in source
    assert "HTTPS" in source
    assert "NotAllowedError" in source
    assert "Chat chỉ đạo nhanh" in source


def test_t07_svg_primitives_led_jungle_symbols_braille_and_emblem() -> None:
    """ADR-05 & Done Condition 3: SvgPrimitives.tsx renders 7-segment LED, 8 jungle symbols, Braille pads, and BOMBANANA emblem."""
    source = SVG_FILE.read_text(encoding="utf-8")

    for seg in ("a", "b", "c", "d", "e", "f", "g"):
        assert re.search(rf"\b{seg}\s*:\s*\"[0-9,\s]+\"", source), (
            f"Missing 7-segment polygon definition for segment {seg!r}"
        )
    for digit in "0123456789":
        assert f'"{digit}":' in source, f"Missing 7-segment mapping for digit {digit}"
    assert "LedSevenSegmentDigit" in source
    assert "LedCountdownTimer" in source
    assert 'role="timer"' in source

    canonical_symbols = [
        "banana",
        "coconut",
        "monkey_paw",
        "jungle_leaf",
        "tribal_totem",
        "coiled_snake",
        "hibiscus",
        "skull_idol",
    ]
    assert "JUNGLE_KEYPAD_SYMBOLS" in source
    for sym in canonical_symbols:
        assert f'id: "{sym}"' in source, f"Missing canonical jungle symbol {sym!r}"
        assert f'case "{sym}":' in source, f"Missing inline SVG glyph branch for {sym!r}"
    assert "JungleSymbolSvg" in source

    assert re.search(r"export\s+(?:const|function)\s+\w*Braille\w*", source), (
        "Expected exported Braille tactile dot pad component/helper in SvgPrimitives.tsx"
    )
    assert re.search(r"export\s+(?:const|function)\s+\w*Emblem\w*", source), (
        "Expected exported BOMBANANA emblem component in SvgPrimitives.tsx"
    )
    assert "BOMBANANA!" in source
    assert source.count("<svg") >= 6


def test_t07_walkie_talkie_constants_match_backend_voice_api_boundaries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Integration check: frontend walkieTalkie.ts boundary constants align with FastAPI /api/comms/voice enforcement."""
    walkie_src = WALKIE_FILE.read_text(encoding="utf-8")
    min_ms = int(re.search(r"WALKIE_MIN_DURATION_MS\s*=\s*(\d+)", walkie_src).group(1))
    max_ms = int(re.search(r"WALKIE_MAX_DURATION_MS\s*=\s*(\d+)", walkie_src).group(1))
    mime = re.search(r'WALKIE_MIME_TYPE\s*=\s*"([^"]+)"', walkie_src).group(1)
    assert (min_ms, max_ms, mime) == (300, 10000, "audio/webm")
    max_bytes = 512 * 1024

    db_file = tmp_path / "t07_walkie_integration.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.setenv("HOST_PIN", "1234")

    import app.backend.config as backend_config
    from app.backend.main import app

    for attr in ("BOMBANANA_DB_PATH", "DB_PATH"):
        if hasattr(backend_config, attr):
            cur = getattr(backend_config, attr)
            monkeypatch.setattr(
                backend_config,
                attr,
                Path(db_file) if isinstance(cur, Path) else str(db_file),
            )
    if hasattr(backend_config, "HOST_PIN"):
        monkeypatch.setattr(backend_config, "HOST_PIN", "1234")

    webm_sample = b"\x1a\x45\xdf\xa3" + b"\x01\x02\x03\x04" * 32

    with TestClient(app) as client:
        tokens: dict[str, str] = {}
        for role, name in (("blind", "KhiMu"), ("deaf", "KhiDiec"), ("mute", "KhiCam")):
            res = client.post("/api/lobby/seat", json={"display_name": name, "seat": role})
            assert res.status_code == 200, res.text
            tokens[role] = res.json()["session_token"]

        unlock = client.post(
            "/api/host/unlock",
            headers={"X-Session-Token": tokens["blind"]},
            json={"pin": "1234"},
        )
        assert unlock.status_code == 200, unlock.text

        start = client.post(
            "/api/host/start",
            headers={"X-Session-Token": tokens["blind"]},
        )
        assert start.status_code in (200, 201), start.text

        try:
            # 1. Happy path at exact WALKIE_MIN_DURATION_MS (300ms): deaf -> blind
            ok_min = client.post(
                "/api/comms/voice",
                headers={
                    "X-Session-Token": tokens["deaf"],
                    "Content-Type": mime,
                    "X-Duration-Ms": str(min_ms),
                },
                content=webm_sample,
            )
            assert ok_min.status_code in (200, 201), ok_min.text
            clip_meta = ok_min.json()["clip"]
            clip_id = clip_meta["clip_id"]
            assert clip_meta["sender_role"] == "deaf"
            assert clip_meta["target_role"] == "blind"

            # 2. Authorized recipient (blind) downloads clip; deaf is strictly 403 hard-muted
            dl_blind = client.get(
                f"/api/comms/voice/{clip_id}",
                headers={"X-Session-Token": tokens["blind"]},
            )
            assert dl_blind.status_code == 200
            assert dl_blind.content == webm_sample

            dl_deaf = client.get(
                f"/api/comms/voice/{clip_id}",
                headers={"X-Session-Token": tokens["deaf"]},
            )
            assert dl_deaf.status_code == 403

            # 3. Out-of-range durations (<300ms and >10000ms) and >512KB payload rejected
            too_short = client.post(
                "/api/comms/voice",
                headers={
                    "X-Session-Token": tokens["blind"],
                    "Content-Type": mime,
                    "X-Duration-Ms": str(min_ms - 1),
                },
                content=webm_sample,
            )
            assert too_short.status_code in (400, 422)

            too_long = client.post(
                "/api/comms/voice",
                headers={
                    "X-Session-Token": tokens["blind"],
                    "Content-Type": mime,
                    "X-Duration-Ms": str(max_ms + 1),
                },
                content=webm_sample,
            )
            assert too_long.status_code in (400, 422)

            too_large = client.post(
                "/api/comms/voice",
                headers={
                    "X-Session-Token": tokens["blind"],
                    "Content-Type": mime,
                    "X-Duration-Ms": "1500",
                },
                content=b"\x00" * (max_bytes + 1),
            )
            assert too_large.status_code == 413

            # 4. Mute role is strictly forbidden from uploading voice clips (403) and state stays clean
            mute_forbidden = client.post(
                "/api/comms/voice",
                headers={
                    "X-Session-Token": tokens["mute"],
                    "Content-Type": mime,
                    "X-Duration-Ms": "1200",
                },
                content=webm_sample,
            )
            assert mute_forbidden.status_code == 403

            blind_state = client.get(
                "/api/state",
                headers={"X-Session-Token": tokens["blind"]},
            )
            assert blind_state.status_code == 200
            deaf_state = client.get(
                "/api/state",
                headers={"X-Session-Token": tokens["deaf"]},
            )
            assert deaf_state.status_code == 200
            assert deaf_state.json().get("comms", {}).get("voice_clips", []) == []
        finally:
            client.post(
                "/api/host/reset",
                headers={"X-Session-Token": tokens["blind"]},
            )
