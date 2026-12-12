from __future__ import annotations

import dataclasses
import inspect
import json
import math
from pathlib import Path
import random
import sqlite3
import sys
import time
from typing import Any

from fastapi import Depends, FastAPI, Header, Request, Response
from fastapi.testclient import TestClient
import pytest

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.backend import comms_store as comms_module
from app.backend import config, db, puzzle_engine, rbac
from app.backend.comms_store import CommsStore, MAX_VOICE_CLIP_BYTES
from app.backend.schemas import BlindMatchView, DeafMatchView, MuteMatchView, SpectatorMatchView

BASE_TS = 1_700_000_000.0


def _seed_session(
    db_file: Path,
    *,
    token: str,
    display_name: str,
    seat: str | None,
    is_host: int = 0,
    last_seen_at: float,
) -> None:
    db.ensure_db(db_file)
    conn = sqlite3.connect(db_file)
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute(
            """
            INSERT INTO player_sessions (
                session_token, display_name, seat, is_host, last_seen_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (token, display_name, seat, is_host, last_seen_at, last_seen_at),
        )
        conn.commit()
    finally:
        conn.close()


def _set_demo_mode(db_file: Path, enabled: bool, *, now: float = BASE_TS) -> None:
    db.ensure_db(db_file)
    conn = sqlite3.connect(db_file)
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute(
            "UPDATE room_state SET demo_mode = ?, updated_at = ? WHERE id = 1",
            (1 if enabled else 0, now),
        )
        conn.commit()
    finally:
        conn.close()


def _query_one(db_file: Path, sql: str, params: tuple[Any, ...] = ()) -> Any:
    conn = sqlite3.connect(db_file)
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        row = conn.execute(sql, params).fetchone()
        return row[0] if row is not None else None
    finally:
        conn.close()


def _collect_keys(obj: Any) -> set[str]:
    keys: set[str] = set()
    if isinstance(obj, dict):
        for k, v in obj.items():
            keys.add(str(k))
            keys.update(_collect_keys(v))
    elif isinstance(obj, list):
        for item in obj:
            keys.update(_collect_keys(item))
    return keys


def _to_jsonable(obj: Any) -> Any:
    if obj is None or isinstance(obj, (str, int, float, bool)):
        return obj
    if hasattr(obj, "model_dump") and callable(obj.model_dump):
        return _to_jsonable(obj.model_dump())
    if dataclasses.is_dataclass(obj) and not isinstance(obj, type):
        return _to_jsonable(dataclasses.asdict(obj))
    if isinstance(obj, dict):
        return {str(k): _to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set, frozenset)):
        return [_to_jsonable(item) for item in obj]
    if hasattr(obj, "value"):
        return _to_jsonable(obj.value)
    return obj


def _resolve_level5_preset() -> Any:
    for mod in (config, puzzle_engine):
        for attr in ("CAMPAIGN_PRESETS", "LEVEL_PRESETS", "CAMPAIGN_LEVELS", "CAMPAIGN_CONFIGS"):
            mapping = getattr(mod, attr, None)
            if isinstance(mapping, dict) and 5 in mapping:
                return mapping[5]
        for fn_name in (
            "get_campaign_preset",
            "get_level_preset",
            "get_match_preset",
            "resolve_match_preset",
            "get_preset",
            "resolve_preset",
        ):
            fn = getattr(mod, fn_name, None)
            if not callable(fn):
                continue
            for call_args, call_kwargs in (
                ((5,), {}),
                ((), {"level": 5}),
                ((), {"mode": "campaign", "campaign_level": 5}),
                (("campaign", 5), {}),
            ):
                try:
                    res = fn(*call_args, **call_kwargs)
                    if res is not None:
                        return res
                except TypeError:
                    continue
                except Exception:
                    break
    return None


def _normalize_match_candidate(raw: Any, *, now: float) -> dict[str, Any] | None:
    if isinstance(raw, tuple):
        for item in raw:
            normalized_item = _normalize_match_candidate(item, now=now)
            if normalized_item is not None:
                return normalized_item
        return None

    data = _to_jsonable(raw)
    if not isinstance(data, dict):
        return None

    players = {"blind": "Khỉ Mù", "deaf": "Khỉ Điếc", "mute": "Khỉ Câm"}
    if "state" not in data and isinstance(data.get("state_json"), str):
        try:
            data = dict(data)
            data["state"] = json.loads(data["state_json"])
        except Exception:
            return None

    if isinstance(data.get("state"), dict):
        candidate = dict(data)
        state_dict = candidate["state"]
    elif "modules" in data and "manual" in data:
        state_dict = data
        candidate = {"state": state_dict}
    else:
        return None

    candidate.setdefault("match_id", "match_t03_level5")
    candidate.setdefault("mode", "campaign")
    candidate.setdefault("campaign_level", 5)
    candidate.setdefault("random_difficulty", None)
    candidate.setdefault("demo_mode", False)
    candidate.setdefault("status", "playing")
    candidate.setdefault("serial_code", state_dict.get("serial_code", "AB12K4"))
    candidate.setdefault("duration_sec", state_dict.get("duration_sec", 240))
    candidate.setdefault("max_strikes", state_dict.get("max_strikes", 2))
    candidate.setdefault("strikes", 0)
    candidate.setdefault("started_at", now)
    candidate.setdefault("ended_at", None)
    candidate.setdefault("elapsed_sec", None)
    candidate.setdefault("players", players)
    candidate.setdefault("players_json", json.dumps(players, ensure_ascii=False))
    return candidate


def _build_real_level5_match(
    now: float = BASE_TS,
    db_file: Path | None = None,
) -> dict[str, Any]:
    excluded_prefixes = (
        "_",
        "project_",
        "apply_",
        "evaluate_",
        "execute_",
        "process_",
        "handle_",
        "validate_",
        "verify_",
        "assert_",
        "check_",
        "tick_",
        "advance_",
        "finalize_",
        "is_",
    )
    subcomponent_tokens = (
        "wire",
        "button",
        "keypad",
        "simon",
        "serial",
        "braille",
        "manual",
        "chaos",
        "schedule",
    )
    high_signal_tokens = (
        "match",
        "bomb",
        "puzzle",
        "solvable",
        "campaign",
        "game",
        "state",
        "record",
        "payload",
    )

    callables: list[tuple[int, str, Any]] = []
    for name, member in inspect.getmembers(puzzle_engine):
        if name.startswith(excluded_prefixes):
            continue
        if inspect.isfunction(member) and getattr(member, "__module__", "") == puzzle_engine.__name__:
            low = name.lower()
            score = 0
            if low.startswith(("generate_", "create_", "build_", "new_", "make_", "start_", "init_")):
                score += 20
            score += sum(10 for tok in high_signal_tokens if tok in low)
            score -= sum(15 for tok in subcomponent_tokens if tok in low)
            callables.append((score, name, member))
        elif inspect.isclass(member) and getattr(member, "__module__", "") == puzzle_engine.__name__:
            targets: list[Any] = [member]
            try:
                targets.append(member())
            except Exception:
                pass
            for target in targets:
                for m_name, m_fn in inspect.getmembers(target):
                    if m_name.startswith(excluded_prefixes) or not callable(m_fn) or inspect.isclass(m_fn):
                        continue
                    low = m_name.lower()
                    if low.startswith(("generate", "create", "build", "new", "start")):
                        callables.append((5, f"{name}.{m_name}", m_fn))

    callables.sort(key=lambda item: (-item[0], item[1]))

    level5_preset = _resolve_level5_preset()
    room_cfg = None
    if db_file is not None:
        try:
            db.ensure_db(db_file)
            room_cfg = db.get_room_config(db_path=db_file).model_copy(
                update={"mode": "campaign", "campaign_level": 5, "demo_mode": False}
            )
        except Exception:
            room_cfg = None

    players = {"blind": "Khỉ Mù", "deaf": "Khỉ Điếc", "mute": "Khỉ Câm"}
    errors: list[str] = []

    for _, fn_name, gen_fn in callables:
        try:
            sig = inspect.signature(gen_fn)
        except (TypeError, ValueError):
            continue

        param_names = set(sig.parameters.keys())
        has_mode_or_level = bool(param_names & {"mode", "campaign_level", "level"})
        is_random_only = "random" in fn_name.lower() and "campaign" not in fn_name.lower()

        preferred: dict[str, Any] = {
            "mode": "random" if is_random_only else "campaign",
            "campaign_level": None if is_random_only else 5,
            "level": 5,
            "now": now,
            "started_at": now,
            "start_time": now,
            "created_at": now,
            "timestamp": now,
            "ts": now,
            "seed": 42,
            "rng_seed": 42,
            "random_seed": 42,
        }
        if is_random_only:
            preferred["random_difficulty"] = "chaos"
            preferred["difficulty"] = "chaos"
        if level5_preset is not None and not has_mode_or_level:
            for k in ("preset", "match_preset", "level_preset", "level_config", "spec"):
                preferred[k] = level5_preset

        required_fallbacks: dict[str, Any] = {
            "random_difficulty": "chaos" if is_random_only else None,
            "difficulty": "chaos" if is_random_only else None,
            "demo_mode": False,
            "players": players,
            "player_names": players,
            "seated_players": players,
            "seats": players,
            "team": players,
            "players_json": json.dumps(players, ensure_ascii=False),
            "match_id": "match_t03_level5",
            "duration_sec": 240,
            "max_strikes": 2,
            "rng": random.Random(42),
        }
        if level5_preset is not None:
            for k in ("preset", "match_preset", "level_preset", "level_config", "spec"):
                required_fallbacks[k] = level5_preset
        if room_cfg is not None:
            for k in ("room", "room_config", "config"):
                required_fallbacks[k] = room_cfg
        if db_file is not None:
            required_fallbacks["db_path"] = db_file

        pos_args: list[Any] = []
        kwargs: dict[str, Any] = {}
        missing_required = False

        for p_name, param in sig.parameters.items():
            if param.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD):
                continue
            if p_name == "self":
                missing_required = True
                break
            has_val = False
            val: Any = None
            if p_name in preferred:
                has_val = True
                val = preferred[p_name]
            elif param.default is inspect.Parameter.empty and p_name in required_fallbacks:
                has_val = True
                val = required_fallbacks[p_name]

            if param.kind == inspect.Parameter.POSITIONAL_ONLY:
                if has_val:
                    pos_args.append(val)
                elif param.default is not inspect.Parameter.empty:
                    pos_args.append(param.default)
                else:
                    missing_required = True
                    break
            else:
                if has_val:
                    kwargs[p_name] = val
                elif param.default is inspect.Parameter.empty:
                    missing_required = True
                    break

        if missing_required:
            continue

        try:
            raw = gen_fn(*pos_args, **kwargs)
            candidate = _normalize_match_candidate(raw, now=now)
            if candidate is None:
                continue
            b_view = rbac.project_match_for_role(candidate, "blind", now=now)
            d_view = rbac.project_match_for_role(candidate, "deaf", now=now)
            m_view = rbac.project_match_for_role(candidate, "mute", now=now)
            s_view = rbac.project_match_for_role(candidate, None, now=now)
            if (
                isinstance(b_view, BlindMatchView)
                and isinstance(d_view, DeafMatchView)
                and isinstance(m_view, MuteMatchView)
                and isinstance(s_view, SpectatorMatchView)
                and "color" in _collect_keys(d_view.model_dump())
                and bool(m_view.manual.title)
            ):
                json.dumps(candidate["state"])
                return candidate
        except Exception as exc:
            errors.append(f"{fn_name}: {type(exc).__name__}: {exc}")

    available = [name for _, name, _ in callables]
    raise AssertionError(
        f"Could not build match via puzzle_engine callables {available}; errors={errors}"
    )


def _create_rbac_comms_app(
    db_file: Path,
    store: CommsStore,
    match_holder: dict[str, Any],
) -> FastAPI:
    app = FastAPI()

    @app.get("/api/state")
    def get_state(
        actor: rbac.ActorContext = Depends(rbac.get_actor_context),
    ) -> Any:
        return rbac.build_room_state_for_viewer(
            actor=actor,
            match=match_holder.get("match"),
            store=store,
            db_path=db_file,
        )

    @app.post("/api/lobby/heartbeat")
    def heartbeat(
        actor: rbac.ActorContext = Depends(rbac.require_session),
    ) -> dict[str, Any]:
        return {"ok": True, "token": actor.session_token}

    @app.post("/api/host/unlock")
    def host_unlock(
        payload: dict[str, Any],
        x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    ) -> dict[str, Any]:
        return rbac.unlock_host_with_pin(
            payload.get("pin"),
            session_token=x_session_token,
            db_path=db_file,
        )

    @app.post("/api/host/control")
    def host_control(
        actor: rbac.ActorContext = Depends(rbac.require_host),
    ) -> dict[str, Any]:
        return {"ok": True, "is_host": actor.is_host}

    @app.post("/api/game/defuse")
    def defuse_action(
        actor: rbac.ActorContext = Depends(rbac.require_blind),
    ) -> dict[str, Any]:
        return {"ok": True, "role": actor.effective_role}

    @app.post("/api/game/breaker")
    def breaker_action(
        actor: rbac.ActorContext = Depends(rbac.require_deaf),
    ) -> dict[str, Any]:
        return {"ok": True, "role": actor.effective_role}

    @app.post("/api/comms/voice", status_code=201)
    async def upload_voice(
        request: Request,
        actor: rbac.ActorContext = Depends(rbac.require_voice_sender),
        x_duration_ms: str | None = Header(default=None, alias="X-Duration-Ms"),
    ) -> Any:
        body = await request.body()
        clip = store.add_voice_clip(
            actor.effective_role,
            actor.display_name or "Người chơi",
            body,
            x_duration_ms,
            mime_type=request.headers.get("content-type"),
        )
        return clip.to_meta()

    @app.get("/api/comms/voice/{clip_id}")
    def download_voice(
        clip_id: str,
        actor: rbac.ActorContext = Depends(rbac.get_actor_context),
    ) -> Response:
        clip = store.get_voice_clip_for_role(clip_id, actor.effective_role)
        return Response(content=clip.audio_bytes, media_type=clip.mime_type)

    @app.post("/api/comms/chat", status_code=201)
    def post_chat(
        payload: dict[str, Any],
        actor: rbac.ActorContext = Depends(rbac.require_deaf),
    ) -> Any:
        return store.add_quick_chat(
            payload.get("text"),
            sender_role=actor.effective_role,
            sender_name=actor.display_name or "Khỉ Điếc",
        )

    @app.post("/api/comms/gesture")
    def post_gesture(
        payload: dict[str, Any],
        actor: rbac.ActorContext = Depends(rbac.require_mute),
    ) -> Any:
        return store.add_gesture(
            payload.get("category", ""),
            payload.get("value", ""),
            sender_role=actor.effective_role,
            sender_name=actor.display_name or "Khỉ Câm",
        )

    @app.post("/api/comms/drawing")
    def post_drawing(
        payload: dict[str, Any],
        actor: rbac.ActorContext = Depends(rbac.require_mute),
    ) -> Any:
        return store.apply_drawing(
            payload.get("action", ""),
            points=payload.get("points"),
            color=payload.get("color"),
            sender_role=actor.effective_role,
        )

    @app.post("/api/comms/slap")
    def post_slap(
        actor: rbac.ActorContext = Depends(rbac.require_mute),
    ) -> Any:
        return store.add_slap(
            actor.display_name or "Khỉ Câm",
            sender_role=actor.effective_role,
        )

    return app


def test_rbac_host_pin_guards_demo_role_and_persistence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "t03_rbac_host.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    monkeypatch.setenv("HOST_PIN", "4321")

    now = time.time()
    _seed_session(
        db_file,
        token="tok_host_candidate",
        display_name="Đội Trưởng",
        seat="blind",
        is_host=0,
        last_seen_at=now,
    )
    _seed_session(
        db_file,
        token="tok_regular_deaf",
        display_name="Trinh Sát",
        seat="deaf",
        is_host=0,
        last_seen_at=now,
    )

    store = CommsStore()
    match_holder: dict[str, Any] = {"match": _build_real_level5_match(now=now, db_file=db_file)}
    client = TestClient(_create_rbac_comms_app(db_file, store, match_holder))

    # Missing token on session-required endpoint -> 401; on host endpoint -> 403
    assert client.post("/api/lobby/heartbeat").status_code == 401
    assert client.post("/api/lobby/heartbeat", headers={"X-Session-Token": "unknown"}).status_code == 401
    assert client.post("/api/host/control").status_code == 403
    assert client.post("/api/host/control", headers={"X-Session-Token": "tok_host_candidate"}).status_code == 403

    # Wrong or empty PIN -> 403 and SQLite is_host remains 0 (state-integrity check)
    assert (
        client.post(
            "/api/host/unlock",
            headers={"X-Session-Token": "tok_host_candidate"},
            json={"pin": "1234"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/host/unlock",
            headers={"X-Session-Token": "tok_host_candidate"},
            json={"pin": ""},
        ).status_code
        == 403
    )
    assert (
        _query_one(
            db_file,
            "SELECT is_host FROM player_sessions WHERE session_token = ?",
            ("tok_host_candidate",),
        )
        == 0
    )

    # Correct PIN -> 200, marks is_host=1 in SQLite and persists across fresh lookup
    unlock_resp = client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": "tok_host_candidate"},
        json={"pin": "4321"},
    )
    assert unlock_resp.status_code == 200
    assert (
        _query_one(
            db_file,
            "SELECT is_host FROM player_sessions WHERE session_token = ?",
            ("tok_host_candidate",),
        )
        == 1
    )
    assert (
        client.post(
            "/api/host/control",
            headers={"X-Session-Token": "tok_host_candidate"},
        ).status_code
        == 200
    )

    # Invalid X-Demo-Role syntax -> 400
    assert (
        client.get(
            "/api/state",
            headers={"X-Session-Token": "tok_host_candidate", "X-Demo-Role": "hacker"},
        ).status_code
        == 400
    )

    # When demo_mode=False, even Host cannot override perspective via X-Demo-Role
    _set_demo_mode(db_file, False, now=now)
    state_no_demo = client.get(
        "/api/state",
        headers={"X-Session-Token": "tok_host_candidate", "X-Demo-Role": "mute"},
    )
    assert state_no_demo.status_code == 200
    assert state_no_demo.json()["viewer"]["effective_role"] == "blind"
    assert state_no_demo.json()["viewer"]["demo_role_override"] is None
    assert (
        client.post(
            "/api/comms/slap",
            headers={"X-Session-Token": "tok_host_candidate", "X-Demo-Role": "mute"},
        ).status_code
        == 403
    )

    # When demo_mode=True, Host can switch across blind / deaf / mute, while non-host X-Demo-Role is ignored
    _set_demo_mode(db_file, True, now=now)
    non_host_try = client.get(
        "/api/state",
        headers={"X-Session-Token": "tok_regular_deaf", "X-Demo-Role": "mute"},
    )
    assert non_host_try.status_code == 200
    assert non_host_try.json()["viewer"]["effective_role"] == "deaf"
    assert "manual" not in _collect_keys(non_host_try.json()["match"])

    for demo_role in ("blind", "deaf", "mute"):
        resp = client.get(
            "/api/state",
            headers={"X-Session-Token": "tok_host_candidate", "X-Demo-Role": demo_role},
        )
        assert resp.status_code == 200
        payload = resp.json()
        assert payload["viewer"]["effective_role"] == demo_role
        assert payload["viewer"]["demo_role_override"] == demo_role
        assert payload["match"]["role_view"] == demo_role

    assert (
        client.post(
            "/api/game/breaker",
            headers={"X-Session-Token": "tok_host_candidate", "X-Demo-Role": "deaf"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/comms/slap",
            headers={"X-Session-Token": "tok_host_candidate", "X-Demo-Role": "mute"},
        ).status_code
        == 200
    )


def test_rbac_stale_seat_auto_release_25s_boundary(tmp_path: Path) -> None:
    db_file = tmp_path / "t03_stale.db"
    _seed_session(
        db_file,
        token="tok_stale_blind",
        display_name="Khỉ Mù",
        seat="blind",
        is_host=0,
        last_seen_at=BASE_TS,
    )

    # Exact 25.0s boundary: seat is still active and retained
    ctx_at_25 = rbac.resolve_actor_context(
        "tok_stale_blind",
        now=BASE_TS + 25.0,
        db_path=db_file,
    )
    assert ctx_at_25.authenticated is True
    assert ctx_at_25.seat == "blind"
    assert ctx_at_25.effective_role == "blind"
    assert _query_one(db_file, "SELECT COUNT(*) FROM player_sessions WHERE seat = 'blind'") == 1

    # >25.0s (25.05s): accessing state even as an unauthenticated viewer auto-releases the stale seat
    anon_ctx = rbac.resolve_actor_context(
        None,
        now=BASE_TS + 25.05,
        db_path=db_file,
    )
    assert anon_ctx.authenticated is False
    assert _query_one(db_file, "SELECT COUNT(*) FROM player_sessions WHERE seat = 'blind'") == 0

    after_ctx = rbac.resolve_actor_context(
        "tok_stale_blind",
        now=BASE_TS + 25.1,
        db_path=db_file,
    )
    assert after_ctx.seat is None
    assert after_ctx.effective_role is None
    assert after_ctx.role_view == "spectator"
    with pytest.raises(rbac.RoleForbiddenError) as exc_info:
        rbac.enforce_role("tok_stale_blind", "blind", now=BASE_TS + 25.1, db_path=db_file)
    assert exc_info.value.status_code == 403


def test_projection_asymmetric_views_and_role_action_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "t03_projection.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    now = time.time()
    _seed_session(db_file, token="t_blind", display_name="Mù", seat="blind", last_seen_at=now)
    _seed_session(db_file, token="t_deaf", display_name="Điếc", seat="deaf", last_seen_at=now)
    _seed_session(db_file, token="t_mute", display_name="Câm", seat="mute", last_seen_at=now)

    store = CommsStore()
    clip_for_blind = store.add_voice_clip("deaf", "Điếc", b"WEBM_DEAF_TO_BLIND", 600, now=now)
    clip_for_mute = store.add_voice_clip("blind", "Mù", b"WEBM_BLIND_TO_MUTE", 750, now=now)
    store.add_quick_chat("Cắt dây thứ 2 nhé!", sender_role="deaf", sender_name="Điếc", now=now)
    store.add_gesture("fingers", "2 ngón", sender_role="mute", sender_name="Câm", now=now)
    store.add_svg_stroke([[10.0, 20.0], [30.5, 40.25]], color="#FF3B30", sender_role="mute", now=now)
    store.add_slap("Câm", sender_role="mute", now=now)

    match = _build_real_level5_match(now=now, db_file=db_file)
    client = TestClient(_create_rbac_comms_app(db_file, store, {"match": match}))

    # 1) BLIND view: strictly strips colors, serial_code, jungle symbols, flash sequences, manual, gestures & strokes
    blind_resp = client.get("/api/state", headers={"X-Session-Token": "t_blind"})
    assert blind_resp.status_code == 200
    blind_json = blind_resp.json()
    blind_match_keys = _collect_keys(blind_json["match"])
    for forbidden in (
        "serial_code",
        "manual",
        "color",
        "color_label",
        "strip_color",
        "strip_color_label",
        "symbol_id",
        "symbol_label",
        "flash_sequence",
        "flash_indices",
    ):
        assert forbidden not in blind_match_keys
    assert len(blind_json["match"]["modules"]) >= 2
    assert [c["clip_id"] for c in blind_json["comms"]["voice_clips"]] == [clip_for_blind.clip_id]
    assert len(blind_json["comms"]["quick_chats"]) == 1
    assert blind_json["comms"]["mute_gestures"] == []
    assert blind_json["comms"]["svg_strokes"] == []
    assert len(blind_json["comms"]["slap_events"]) == 1

    # 2) DEAF view: gets serial_code, colors, symbols, gestures & strokes, but NEVER manual or voice_clips
    deaf_resp = client.get("/api/state", headers={"X-Session-Token": "t_deaf"})
    assert deaf_resp.status_code == 200
    deaf_json = deaf_resp.json()
    deaf_match_keys = _collect_keys(deaf_json["match"])
    assert "serial_code" in deaf_json["match"]
    assert "color" in deaf_match_keys
    assert "manual" not in deaf_match_keys
    assert deaf_json["comms"]["voice_clips"] == []
    assert len(deaf_json["comms"]["mute_gestures"]) == 1
    assert len(deaf_json["comms"]["svg_strokes"]) == 1

    # Deaf forbidden from defusal and voice clip GET -> 403
    assert client.post("/api/game/defuse", headers={"X-Session-Token": "t_deaf"}).status_code == 403
    assert (
        client.get(
            f"/api/comms/voice/{clip_for_blind.clip_id}",
            headers={"X-Session-Token": "t_deaf"},
        ).status_code
        == 403
    )
    assert (
        client.get(
            f"/api/comms/voice/{clip_for_mute.clip_id}",
            headers={"X-Session-Token": "t_deaf"},
        ).status_code
        == 403
    )

    # 3) MUTE view: gets full Vietnamese manual and blind->mute voice clips, no serial_code or visual module colors
    mute_resp = client.get("/api/state", headers={"X-Session-Token": "t_mute"})
    assert mute_resp.status_code == 200
    mute_json = mute_resp.json()
    assert "serial_code" not in mute_json["match"]
    assert mute_json["match"]["manual"]["title"]
    mute_mod_keys = _collect_keys(mute_json["match"].get("modules", []))
    for forbidden_mod in ("color", "symbol_id", "flash_sequence"):
        assert forbidden_mod not in mute_mod_keys
    assert [c["clip_id"] for c in mute_json["comms"]["voice_clips"]] == [clip_for_mute.clip_id]
    assert mute_json["comms"]["quick_chats"] == []

    # Mute forbidden from defusal, chat POST, and voice POST -> 403
    assert client.post("/api/game/defuse", headers={"X-Session-Token": "t_mute"}).status_code == 403
    assert (
        client.post(
            "/api/comms/chat",
            headers={"X-Session-Token": "t_mute"},
            json={"text": "Không được chat"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": "t_mute",
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "500",
            },
            content=b"WEBM_DATA",
        ).status_code
        == 403
    )

    # 4) SPECTATOR view & raw SQLite state_json normalization
    spec_resp = client.get("/api/state")
    assert spec_resp.status_code == 200
    spec_json = spec_resp.json()
    assert spec_json["match"]["role_view"] == "spectator"
    assert "serial_code" not in _collect_keys(spec_json["match"])
    assert "manual" not in _collect_keys(spec_json["match"])
    assert spec_json["comms"]["voice_clips"] == []
    assert spec_json["comms"]["slap_events"] == []

    sqlite_row_shaped = dict(match)
    raw_state = sqlite_row_shaped.pop("state")
    sqlite_row_shaped["state_json"] = json.dumps(raw_state)
    assert isinstance(rbac.project_match_for_role(sqlite_row_shaped, "blind", now=now), BlindMatchView)
    assert isinstance(rbac.project_match_for_role(sqlite_row_shaped, "deaf", now=now), DeafMatchView)
    assert isinstance(rbac.project_match_for_role(sqlite_row_shaped, "mute", now=now), MuteMatchView)
    assert isinstance(rbac.project_match_for_role(sqlite_row_shaped, None, now=now), SpectatorMatchView)

    # Safety assertion rejects cross-role comms leak
    deaf_view = rbac.project_match_for_role(match, "deaf", now=now)
    blind_comms_with_voice = store.get_feed_for_role("blind", now=now)
    with pytest.raises(RuntimeError):
        rbac.assert_role_projection_safe(deaf_view, blind_comms_with_voice)


def test_comms_store_voice_clip_limits_routing_ring_and_ttl(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "t03_voice.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    now = time.time()
    _seed_session(db_file, token="t_blind", display_name="Mù", seat="blind", last_seen_at=now)
    _seed_session(db_file, token="t_deaf", display_name="Điếc", seat="deaf", last_seen_at=now)
    _seed_session(db_file, token="t_mute", display_name="Câm", seat="mute", last_seen_at=now)

    store = CommsStore()
    client = TestClient(_create_rbac_comms_app(db_file, store, {"match": None}))

    # Happy path at exact min duration (300ms) with codec parameter and exact max size (512 KB, 10000ms)
    r_min = client.post(
        "/api/comms/voice",
        headers={
            "X-Session-Token": "t_deaf",
            "Content-Type": "audio/webm; codecs=opus",
            "X-Duration-Ms": "300",
        },
        content=b"OPUS_FRAME_1",
    )
    assert r_min.status_code == 201
    clip1_id = r_min.json()["clip_id"]
    assert r_min.json()["target_role"] == "blind"
    assert r_min.json()["mime_type"] == "audio/webm"

    exact_512kb = b"X" * MAX_VOICE_CLIP_BYTES
    r_max = client.post(
        "/api/comms/voice",
        headers={
            "X-Session-Token": "t_blind",
            "Content-Type": "audio/webm",
            "X-Duration-Ms": "10000",
        },
        content=exact_512kb,
    )
    assert r_max.status_code == 201
    clip2_id = r_max.json()["clip_id"]
    assert r_max.json()["target_role"] == "mute"
    assert r_max.json()["size_bytes"] == MAX_VOICE_CLIP_BYTES

    # Recipient download RBAC checks
    dl_blind = client.get(f"/api/comms/voice/{clip1_id}", headers={"X-Session-Token": "t_blind"})
    assert dl_blind.status_code == 200
    assert dl_blind.content == b"OPUS_FRAME_1"
    assert (
        client.get(f"/api/comms/voice/{clip1_id}", headers={"X-Session-Token": "t_mute"}).status_code
        == 403
    )
    dl_mute = client.get(f"/api/comms/voice/{clip2_id}", headers={"X-Session-Token": "t_mute"})
    assert dl_mute.status_code == 200
    assert len(dl_mute.content) == MAX_VOICE_CLIP_BYTES
    assert (
        client.get(f"/api/comms/voice/{clip2_id}", headers={"X-Session-Token": "t_blind"}).status_code
        == 403
    )

    # Boundary & invalid rejections preserve existing clip count (2 clips)
    assert (
        client.post(
            "/api/comms/voice",
            headers={
                "X-Session-Token": "t_deaf",
                "Content-Type": "audio/webm",
                "X-Duration-Ms": "1000",
            },
            content=b"Y" * (MAX_VOICE_CLIP_BYTES + 1),
        ).status_code
        == 413
    )
    for bad_mime, bad_dur, bad_body in (
        ("audio/mpeg", "500", b"MP3"),
        ("audio/webm", "299", b"TOO_SHORT"),
        ("audio/webm", "10001", b"TOO_LONG"),
        ("audio/webm", "not_int", b"BAD_DUR"),
        ("audio/webm", "500", b""),
    ):
        assert (
            client.post(
                "/api/comms/voice",
                headers={
                    "X-Session-Token": "t_deaf",
                    "Content-Type": bad_mime,
                    "X-Duration-Ms": bad_dur,
                },
                content=bad_body,
            ).status_code
            == 400
        )
    with pytest.raises(comms_module.CommsValidationError):
        store.add_voice_clip("deaf", "Điếc", b"BOOL_DUR", True)
    assert len(store.voice_clips) == 2

    # Ring capacity max 20 clips & 60s TTL pruning
    ring_store = CommsStore()
    created_ids: list[str] = []
    for idx in range(25):
        clip = ring_store.add_voice_clip(
            "deaf",
            "Điếc",
            f"CLIP_{idx}".encode("utf-8"),
            500,
            now=BASE_TS + idx * 0.5,
        )
        created_ids.append(clip.clip_id)

    kept_at_12s = ring_store.list_voice_clips(now=BASE_TS + 12.0)
    assert [c.clip_id for c in kept_at_12s] == created_ids[-20:]
    with pytest.raises(comms_module.VoiceClipNotFoundError) as missing_exc:
        ring_store.get_voice_clip_for_role(created_ids[0], "blind", now=BASE_TS + 12.0)
    assert missing_exc.value.status_code == 404

    # 60.0s exact boundary kept; 60.01s expired
    first_kept_ts = BASE_TS + 5 * 0.5
    assert (
        ring_store.get_voice_clip_for_role(
            created_ids[5], "blind", now=first_kept_ts + 60.0
        ).clip_id
        == created_ids[5]
    )
    with pytest.raises(comms_module.VoiceClipNotFoundError):
        ring_store.get_voice_clip_for_role(
            created_ids[5], "blind", now=first_kept_ts + 60.01
        )


def test_comms_store_chat_gestures_svg_slaps_bounds_and_reset() -> None:
    store = CommsStore()

    # 1) Quick chat: deaf only, 1..160 trimmed chars, max 30
    with pytest.raises(comms_module.CommsRoleForbiddenError):
        store.add_quick_chat("Hello", sender_role="blind")
    with pytest.raises(comms_module.CommsRoleForbiddenError):
        store.add_quick_chat("Hello", sender_role="mute")
    with pytest.raises(comms_module.CommsValidationError):
        store.add_quick_chat("   ", sender_role="deaf")
    with pytest.raises(comms_module.CommsValidationError):
        store.add_quick_chat("a" * 161, sender_role="deaf")
    assert len(store.quick_chats) == 0

    assert store.add_quick_chat("A", sender_role="deaf", now=BASE_TS).text == "A"
    assert len(store.add_quick_chat("b" * 160, sender_role="deaf", now=BASE_TS).text) == 160
    for i in range(35):
        store.add_quick_chat(f"msg-{i}", sender_role="deaf", now=BASE_TS + i)
    assert len(store.quick_chats) == 30
    assert store.quick_chats[0].text == "msg-5"
    assert store.quick_chats[-1].text == "msg-34"

    # 2) Mute gestures: mute only, category in color|fingers|action, fingers 1..5, max 20
    with pytest.raises(comms_module.CommsRoleForbiddenError):
        store.add_gesture("color", "Đỏ", sender_role="deaf")
    for bad_cat, bad_val in (
        ("invalid", "Đỏ"),
        ("fingers", "0"),
        ("fingers", "6"),
        ("action", "   "),
        ("action", "x" * 33),
    ):
        with pytest.raises(comms_module.CommsValidationError):
            store.add_gesture(bad_cat, bad_val, sender_role="mute")
    assert len(store.mute_gestures) == 0

    for idx in range(25):
        finger_val = str((idx % 5) + 1)
        store.add_gesture("fingers", finger_val, sender_role="mute", now=BASE_TS + idx)
    assert len(store.mute_gestures) == 20

    # 3) SVG strokes: mute only, valid finite [x, y] points, max 40, clear action
    with pytest.raises(comms_module.CommsRoleForbiddenError):
        store.add_svg_stroke([[1, 2]], sender_role="blind")
    with pytest.raises(comms_module.CommsRoleForbiddenError):
        store.clear_svg_strokes(sender_role="deaf")
    for bad_points in (
        [],
        [[1.0]],
        [[True, 2.0]],
        [[math.nan, 1.0]],
        [[1.0, math.inf]],
        [[0.0, 0.0]] * 2001,
    ):
        with pytest.raises(comms_module.CommsValidationError):
            store.add_svg_stroke(bad_points, sender_role="mute")  # type: ignore[arg-type]
    with pytest.raises(comms_module.CommsValidationError):
        store.apply_drawing("unknown_op", sender_role="mute")
    assert len(store.svg_strokes) == 0

    for idx in range(45):
        store.apply_drawing(
            "add_stroke",
            points=[[float(idx), 1.0], [float(idx) + 1.0, 2.0]],
            color="#FFD60A",
            sender_role="mute",
            now=BASE_TS + idx,
        )
    assert len(store.svg_strokes) == 40
    assert store.svg_strokes[0].points[0][0] == 5.0
    cleared = store.apply_drawing("clear", sender_role="mute")
    assert cleared.stroke_count == 0
    assert len(store.svg_strokes) == 0
    store.add_svg_stroke([[5.0, 6.0]], sender_role="mute", now=BASE_TS)

    # 4) Slap events: mute only, max 10
    with pytest.raises(comms_module.CommsRoleForbiddenError):
        store.add_slap("Điếc", sender_role="deaf")
    assert len(store.slap_events) == 0
    for idx in range(15):
        store.add_slap(f"Câm-{idx}", sender_role="mute", now=BASE_TS + idx)
    assert len(store.slap_events) == 10
    assert store.slap_events[0].sender_name == "Câm-5"

    # 5) Match start/reset clears all buffers (both instance and module singleton)
    store.add_voice_clip("deaf", "Điếc", b"WEBM", 500, now=BASE_TS)
    store.reset()
    assert store.voice_clips == []
    assert store.quick_chats == []
    assert store.mute_gestures == []
    assert store.svg_strokes == []
    assert store.slap_events == []

    default_store = comms_module.get_comms_store()
    default_store.add_slap("Câm", sender_role="mute", now=BASE_TS)
    assert len(default_store.slap_events) >= 1
    comms_module.reset_comms_store()
    assert default_store.slap_events == []
