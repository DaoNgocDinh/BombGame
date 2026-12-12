from __future__ import annotations

import copy
import json
import sys
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.backend import config, db, puzzle_engine
from app.backend.comms_store import get_comms_store
from app.backend.routers import game_router, lobby_router
from app.backend.schemas import ModuleActionRequest, RoomStateResponse


class FakeClock:
    def __init__(self, initial: float = 1_700_000_000.0) -> None:
        self.current = float(initial)

    def __call__(self) -> float:
        return self.current

    def advance(self, seconds: float) -> float:
        self.current += float(seconds)
        return self.current


@pytest.fixture()
def env_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> tuple[TestClient, FakeClock, Path]:
    db_path = tmp_path / "t04_routers.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_path))
    monkeypatch.setenv("HOST_PIN", "1234")
    if hasattr(config.get_settings, "cache_clear"):
        config.get_settings.cache_clear()

    clock = FakeClock()
    monkeypatch.setattr(time, "time", clock)
    get_comms_store().clear()
    db.ensure_db()

    app = FastAPI()
    app.include_router(lobby_router)
    app.include_router(game_router)
    client = TestClient(app)
    return client, clock, db_path


def _contains_non_null_key(obj: Any, target_key: str) -> bool:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k == target_key and v is not None:
                return True
            if _contains_non_null_key(v, target_key):
                return True
    elif isinstance(obj, list):
        return any(_contains_non_null_key(item, target_key) for item in obj)
    return False


def _extract_module_ids(match: dict[str, Any]) -> list[str]:
    state = match.get("state")
    if not isinstance(state, dict):
        state = json.loads(str(match.get("state_json") or "{}"))
    raw_modules = state.get("modules")
    if isinstance(raw_modules, dict):
        return [str(k) for k in raw_modules.keys()]
    if isinstance(raw_modules, list):
        ids: list[str] = []
        for item in raw_modules:
            if isinstance(item, dict):
                mid = item.get("module_id") or item.get("id")
                if mid:
                    ids.append(str(mid))
        return ids
    return []


def _find_winning_steps_for_module(
    match: dict[str, Any], module_id: str, now: float
) -> list[tuple[float, dict[str, Any]]]:
    base_strikes = int(match.get("strikes", 0))

    for wire_idx in range(1, 7):
        trial = copy.deepcopy(match)
        req = ModuleActionRequest(action_type="cut_wire", wire_index=wire_idx)
        try:
            puzzle_engine.evaluate_module_action(
                trial, module_id, req, actor_role="blind", now=now
            )
        except puzzle_engine.PuzzleEngineError:
            continue
        if int(trial.get("strikes", 0)) == base_strikes:
            return [(0.0, {"action_type": "cut_wire", "wire_index": wire_idx})]

    trial_tap = copy.deepcopy(match)
    try:
        puzzle_engine.evaluate_module_action(
            trial_tap,
            module_id,
            ModuleActionRequest(action_type="button_tap"),
            actor_role="blind",
            now=now,
        )
        if int(trial_tap.get("strikes", 0)) == base_strikes:
            return [(0.0, {"action_type": "button_tap"})]
    except puzzle_engine.PuzzleEngineError:
        pass

    trial_hold = copy.deepcopy(match)
    try:
        puzzle_engine.evaluate_module_action(
            trial_hold,
            module_id,
            ModuleActionRequest(action_type="button_hold"),
            actor_role="blind",
            now=now,
        )
    except puzzle_engine.PuzzleEngineError:
        trial_hold = None  # type: ignore[assignment]

    if trial_hold is not None and int(trial_hold.get("strikes", 0)) == base_strikes:
        for step in range(1, 56):
            delta = step * 0.25
            trial_rel = copy.deepcopy(trial_hold)
            try:
                puzzle_engine.evaluate_module_action(
                    trial_rel,
                    module_id,
                    ModuleActionRequest(action_type="button_release"),
                    actor_role="blind",
                    now=now + delta,
                )
            except puzzle_engine.PuzzleEngineError:
                continue
            if int(trial_rel.get("strikes", 0)) == base_strikes:
                return [
                    (0.0, {"action_type": "button_hold"}),
                    (delta, {"action_type": "button_release"}),
                ]

    raise AssertionError(f"Could not find winning steps for module {module_id}")


def _find_wrong_wire_action(
    match: dict[str, Any], now: float
) -> tuple[str, dict[str, Any]]:
    base_strikes = int(match.get("strikes", 0))
    for module_id in _extract_module_ids(match):
        for wire_idx in range(1, 7):
            trial = copy.deepcopy(match)
            req = ModuleActionRequest(action_type="cut_wire", wire_index=wire_idx)
            try:
                puzzle_engine.evaluate_module_action(
                    trial, module_id, req, actor_role="blind", now=now
                )
            except puzzle_engine.PuzzleEngineError:
                continue
            if int(trial.get("strikes", 0)) > base_strikes:
                return module_id, {"action_type": "cut_wire", "wire_index": wire_idx}
    raise AssertionError("Expected at least one wrong wire cut in Campaign Level 1")


def test_lobby_seat_claim_trim_validation_conflict_switch_and_leave(
    env_client: tuple[TestClient, FakeClock, Path],
) -> None:
    client, _, _ = env_client

    for bad_payload in (
        {"display_name": "", "seat": "blind"},
        {"display_name": "   ", "seat": "blind"},
        {"display_name": "K" * 25, "seat": "blind"},
        {"display_name": "Khỉ Một", "seat": "hacker"},
    ):
        bad_res = client.post("/api/lobby/seat", json=bad_payload)
        assert bad_res.status_code in (400, 422)

    with db.transaction() as conn:
        count_after_invalid = conn.execute(
            "SELECT COUNT(*) AS c FROM player_sessions"
        ).fetchone()["c"]
    assert count_after_invalid == 0

    claim_res = client.post(
        "/api/lobby/seat",
        json={"display_name": "  Khỉ Mù Một  ", "seat": "blind"},
    )
    assert claim_res.status_code == 200
    claim_data = claim_res.json()
    assert claim_data["display_name"] == "Khỉ Mù Một"
    assert claim_data["seat"] == "blind"
    token_1 = claim_data["session_token"]

    conflict_res = client.post(
        "/api/lobby/seat",
        json={"display_name": "Khỉ Tranh Ghế", "seat": "blind"},
    )
    assert conflict_res.status_code == 409
    assert db.get_seated_players()["blind"] == "Khỉ Mù Một"

    switch_res = client.post(
        "/api/lobby/seat",
        headers={"X-Session-Token": token_1},
        json={"display_name": "Khỉ Mù Một", "seat": "deaf"},
    )
    assert switch_res.status_code == 200
    assert switch_res.json()["seat"] == "deaf"
    assert "blind" not in db.get_seated_players()
    assert db.get_seated_players()["deaf"] == "Khỉ Mù Một"

    claim_freed = client.post(
        "/api/lobby/seat",
        json={"display_name": "Khỉ Mới", "seat": "blind"},
    )
    assert claim_freed.status_code == 200

    assert client.delete("/api/lobby/seat").status_code == 401
    assert (
        client.delete(
            "/api/lobby/seat", headers={"X-Session-Token": "nonexistent-token"}
        ).status_code
        == 401
    )

    leave_res = client.delete(
        "/api/lobby/seat", headers={"X-Session-Token": token_1}
    )
    assert leave_res.status_code == 200
    assert leave_res.json()["released"] is True
    assert "deaf" not in db.get_seated_players()


def test_heartbeat_and_25s_stale_seat_auto_release(
    env_client: tuple[TestClient, FakeClock, Path],
) -> None:
    client, clock, _ = env_client

    assert client.post("/api/lobby/heartbeat").status_code == 401
    assert (
        client.post(
            "/api/lobby/heartbeat", headers={"X-Session-Token": "missing-session"}
        ).status_code
        == 404
    )

    claim = client.post(
        "/api/lobby/seat", json={"display_name": "Khỉ Canh Giờ", "seat": "mute"}
    ).json()
    token = claim["session_token"]

    clock.advance(15.0)
    hb_res = client.post("/api/lobby/heartbeat", headers={"X-Session-Token": token})
    assert hb_res.status_code == 200
    assert hb_res.json()["last_seen_at"] == pytest.approx(clock.current)

    clock.advance(24.0)
    state_before = client.get("/api/state")
    assert state_before.status_code == 200
    assert db.get_seated_players().get("mute") == "Khỉ Canh Giờ"

    clock.advance(2.0)
    state_after = client.get("/api/state")
    assert state_after.status_code == 200
    assert "mute" not in db.get_seated_players()

    reclaim = client.post(
        "/api/lobby/seat", json={"display_name": "Khỉ Thế Chỗ", "seat": "mute"}
    )
    assert reclaim.status_code == 200


def test_host_unlock_rbac_config_locked_level_start_reset_and_kick(
    env_client: tuple[TestClient, FakeClock, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, _ = env_client

    p1 = client.post(
        "/api/lobby/seat", json={"display_name": "Khỉ Chủ", "seat": "blind"}
    ).json()
    p2 = client.post(
        "/api/lobby/seat", json={"display_name": "Khỉ Khách", "seat": "deaf"}
    ).json()
    host_token = p1["session_token"]
    guest_token = p2["session_token"]

    for bad_pin in ("9999", ""):
        bad_unlock = client.post(
            "/api/host/unlock",
            headers={"X-Session-Token": host_token},
            json={"pin": bad_pin},
        )
        assert bad_unlock.status_code == 403

    for method, path, body in (
        ("PUT", "/api/host/config", {"demo_mode": True}),
        ("POST", "/api/host/start", None),
        ("POST", "/api/host/reset", None),
        ("POST", "/api/host/kick", {"seat": "deaf"}),
    ):
        no_host_res = client.request(
            method,
            path,
            headers={"X-Session-Token": guest_token},
            json=body,
        )
        assert no_host_res.status_code == 403
        anon_res = client.request(method, path, json=body)
        assert anon_res.status_code == 403

    ok_unlock = client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": host_token},
        json={"pin": "1234"},
    )
    assert ok_unlock.status_code == 200
    assert ok_unlock.json()["is_host"] is True

    locked_cfg = client.put(
        "/api/host/config",
        headers={"X-Session-Token": host_token},
        json={"mode": "campaign", "campaign_level": 2},
    )
    assert locked_cfg.status_code == 403
    assert db.get_room_config().campaign_level == 1

    short_start = client.post(
        "/api/host/start", headers={"X-Session-Token": host_token}
    )
    assert short_start.status_code == 400
    with db.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) AS c FROM matches").fetchone()["c"] == 0

    kick_empty = client.post(
        "/api/host/kick",
        headers={"X-Session-Token": host_token},
        json={"seat": "mute"},
    )
    assert kick_empty.status_code == 404

    kick_ok = client.post(
        "/api/host/kick",
        headers={"X-Session-Token": host_token},
        json={"seat": "deaf"},
    )
    assert kick_ok.status_code == 200
    assert kick_ok.json()["kicked_seat"] == "deaf"
    assert "deaf" not in db.get_seated_players()
    assert (
        client.post(
            "/api/lobby/heartbeat", headers={"X-Session-Token": guest_token}
        ).status_code
        == 404
    )

    store = get_comms_store()
    clear_calls: list[int] = []
    orig_clear = store.clear

    def _spy_clear() -> None:
        clear_calls.append(1)
        orig_clear()

    monkeypatch.setattr(store, "clear", _spy_clear)

    cfg_demo = client.put(
        "/api/host/config",
        headers={"X-Session-Token": host_token},
        json={"demo_mode": True},
    )
    assert cfg_demo.status_code == 200
    assert cfg_demo.json()["room"]["demo_mode"] is True

    start_res = client.post(
        "/api/host/start", headers={"X-Session-Token": host_token}
    )
    assert start_res.status_code == 201
    assert len(clear_calls) == 1

    reset_res = client.post(
        "/api/host/reset", headers={"X-Session-Token": host_token}
    )
    assert reset_res.status_code == 200
    assert reset_res.json()["room"]["status"] == "lobby"
    assert len(clear_calls) == 2


def test_asymmetric_state_projection_and_demo_perspective_rbac(
    env_client: tuple[TestClient, FakeClock, Path],
) -> None:
    client, _, _ = env_client

    blind = client.post(
        "/api/lobby/seat", json={"display_name": "Mù", "seat": "blind"}
    ).json()
    deaf = client.post(
        "/api/lobby/seat", json={"display_name": "Điếc", "seat": "deaf"}
    ).json()
    mute = client.post(
        "/api/lobby/seat", json={"display_name": "Câm", "seat": "mute"}
    ).json()
    client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": blind["session_token"]},
        json={"pin": "1234"},
    )

    start_res = client.post(
        "/api/host/start", headers={"X-Session-Token": blind["session_token"]}
    )
    assert start_res.status_code == 201
    match_id = start_res.json()["match_id"]
    auth_match = db.get_match(match_id)
    assert auth_match is not None
    serial_code = str(auth_match["serial_code"])

    blind_state = client.get(
        "/api/state", headers={"X-Session-Token": blind["session_token"]}
    )
    deaf_state = client.get(
        "/api/state", headers={"X-Session-Token": deaf["session_token"]}
    )
    mute_state = client.get(
        "/api/state", headers={"X-Session-Token": mute["session_token"]}
    )
    assert blind_state.status_code == 200
    assert deaf_state.status_code == 200
    assert mute_state.status_code == 200

    RoomStateResponse.model_validate(blind_state.json())
    RoomStateResponse.model_validate(deaf_state.json())
    RoomStateResponse.model_validate(mute_state.json())

    blind_raw = json.dumps(blind_state.json(), ensure_ascii=False)
    deaf_raw = json.dumps(deaf_state.json(), ensure_ascii=False)

    assert serial_code not in blind_raw
    assert serial_code in deaf_raw
    assert not _contains_non_null_key(blind_state.json(), "manual")
    assert not _contains_non_null_key(deaf_state.json(), "manual")
    assert _contains_non_null_key(mute_state.json(), "manual")

    client.post("/api/host/reset", headers={"X-Session-Token": blind["session_token"]})
    client.put(
        "/api/host/config",
        headers={"X-Session-Token": blind["session_token"]},
        json={"demo_mode": True},
    )
    demo_start = client.post(
        "/api/host/start", headers={"X-Session-Token": blind["session_token"]}
    )
    assert demo_start.status_code == 201
    demo_match = db.get_match(demo_start.json()["match_id"])
    assert demo_match is not None
    demo_serial = str(demo_match["serial_code"])

    demo_deaf_json = client.get(
        "/api/state",
        headers={
            "X-Session-Token": blind["session_token"],
            "X-Demo-Role": "deaf",
        },
    ).json()
    demo_mute_json = client.get(
        "/api/state",
        headers={
            "X-Session-Token": blind["session_token"],
            "X-Demo-Role": "mute",
        },
    ).json()
    assert demo_serial in json.dumps(demo_deaf_json, ensure_ascii=False)
    assert not _contains_non_null_key(demo_deaf_json, "manual")
    assert _contains_non_null_key(demo_mute_json, "manual")

    first_mod = _extract_module_ids(demo_match)[0]
    spoof_attempt = client.post(
        f"/api/game/modules/{first_mod}/action",
        headers={
            "X-Session-Token": deaf["session_token"],
            "X-Demo-Role": "blind",
        },
        json={"action_type": "button_tap"},
    )
    assert spoof_attempt.status_code == 403


def test_module_defusal_campaign_win_unlocks_next_level_and_persists_achievements(
    env_client: tuple[TestClient, FakeClock, Path],
) -> None:
    client, clock, _ = env_client

    blind = client.post(
        "/api/lobby/seat", json={"display_name": "Tay Mù", "seat": "blind"}
    ).json()
    deaf = client.post(
        "/api/lobby/seat", json={"display_name": "Mắt Điếc", "seat": "deaf"}
    ).json()
    mute = client.post(
        "/api/lobby/seat", json={"display_name": "Não Câm", "seat": "mute"}
    ).json()
    client.post(
        "/api/host/unlock",
        headers={"X-Session-Token": blind["session_token"]},
        json={"pin": "1234"},
    )
    start = client.post(
        "/api/host/start", headers={"X-Session-Token": blind["session_token"]}
    )
    assert start.status_code == 201
    match_id = start.json()["match_id"]

    current_match = db.get_match(match_id)
    assert current_match is not None
    module_ids = _extract_module_ids(current_match)
    assert len(module_ids) == 2

    for forbidden_token in (deaf["session_token"], mute["session_token"]):
        res_403 = client.post(
            f"/api/game/modules/{module_ids[0]}/action",
            headers={"X-Session-Token": forbidden_token},
            json={"action_type": "cut_wire", "wire_index": 1},
        )
        assert res_403.status_code == 403
    assert int(db.get_match(match_id)["strikes"]) == 0  # type: ignore[index]

    not_found_res = client.post(
        "/api/game/modules/nonexistent_mod/action",
        headers={"X-Session-Token": blind["session_token"]},
        json={"action_type": "button_tap"},
    )
    assert not_found_res.status_code == 404

    clock.advance(12.0)
    last_action_json: dict[str, Any] = {}
    for mod_id in module_ids:
        live_match = db.get_match(match_id)
        assert live_match is not None
        steps = _find_winning_steps_for_module(live_match, mod_id, clock.current)
        for delta, action_payload in steps:
            if delta > 0:
                clock.advance(delta)
            act_res = client.post(
                f"/api/game/modules/{mod_id}/action",
                headers={"X-Session-Token": blind["session_token"]},
                json=action_payload,
            )
            assert act_res.status_code == 200
            last_action_json = act_res.json()

    assert last_action_json.get("unlocked_next_level") == 2
    won_match = db.get_match(match_id)
    assert won_match is not None
    assert won_match["status"] == "won"
    assert db.get_room_config().status == "won"
    assert db.is_campaign_level_unlocked(2) is True

    cfg_lvl2 = client.put(
        "/api/host/config",
        headers={"X-Session-Token": blind["session_token"]},
        json={"mode": "campaign", "campaign_level": 2},
    )
    assert cfg_lvl2.status_code == 200

    ach_res = client.get("/api/achievements")
    assert ach_res.status_code == 200
    ach = ach_res.json()
    assert len(ach["campaign_progress"]) == 5
    assert ach["unlocked_levels"] == [1, 2]
    lvl1 = next(item for item in ach["campaign_progress"] if item["level"] == 1)
    assert lvl1["wins_count"] == 1
    assert lvl1["best_time_sec"] is not None and lvl1["best_time_sec"] >= 12.0
    assert len(ach["leaderboard"]) == 1
    assert ach["leaderboard"][0]["match_id"] == match_id
    assert len(ach["match_history"]) == 1
    assert ach["match_history"][0]["outcome"] == "won"


def test_match_loss_on_max_strikes_and_timeout_persists_without_unlock(
    env_client: tuple[TestClient, FakeClock, Path],
) -> None:
    client, clock, _ = env_client

    host = client.post(
        "/api/lobby/seat", json={"display_name": "SoloHost", "seat": "blind"}
    ).json()
    token = host["session_token"]
    client.post(
        "/api/host/unlock", headers={"X-Session-Token": token}, json={"pin": "1234"}
    )
    client.put(
        "/api/host/config",
        headers={"X-Session-Token": token},
        json={"mode": "campaign", "campaign_level": 1, "demo_mode": True},
    )

    start_1 = client.post("/api/host/start", headers={"X-Session-Token": token}).json()
    match_1_id = start_1["match_id"]
    assert start_1["max_strikes"] == 3

    for expected_strike in (1, 2, 3):
        live = db.get_match(match_1_id)
        assert live is not None
        mod_id, wrong_payload = _find_wrong_wire_action(live, clock.current)
        res = client.post(
            f"/api/game/modules/{mod_id}/action",
            headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
            json=wrong_payload,
        )
        assert res.status_code == 200
        after = db.get_match(match_1_id)
        assert after is not None
        assert int(after["strikes"]) == expected_strike

    lost_match = db.get_match(match_1_id)
    assert lost_match is not None
    assert lost_match["status"] == "lost"
    assert db.is_campaign_level_unlocked(2) is False

    post_end = client.post(
        f"/api/game/modules/{mod_id}/action",
        headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
        json=wrong_payload,
    )
    assert post_end.status_code == 400

    client.post("/api/host/reset", headers={"X-Session-Token": token})
    start_2 = client.post("/api/host/start", headers={"X-Session-Token": token}).json()
    match_2_id = start_2["match_id"]
    clock.advance(float(start_2["duration_sec"]) + 5.0)

    poll_res = client.get("/api/state", headers={"X-Session-Token": token})
    assert poll_res.status_code == 200
    timed_out = db.get_match(match_2_id)
    assert timed_out is not None
    assert timed_out["status"] == "lost"

    ach = client.get("/api/achievements").json()
    assert len(ach["leaderboard"]) == 0
    outcomes = {item["match_id"]: item["outcome"] for item in ach["match_history"]}
    assert outcomes[match_1_id] == "lost"
    assert outcomes[match_2_id] == "lost"


def test_chaos_blackout_and_overheat_role_guards_recovery_and_overdue_strike(
    env_client: tuple[TestClient, FakeClock, Path],
) -> None:
    client, clock, _ = env_client

    with db.transaction() as conn:
        conn.execute(
            "UPDATE campaign_progress SET unlocked = 1 WHERE level IN (3, 4)"
        )

    host = client.post(
        "/api/lobby/seat", json={"display_name": "ChaosHost", "seat": "blind"}
    ).json()
    token = host["session_token"]
    client.post(
        "/api/host/unlock", headers={"X-Session-Token": token}, json={"pin": "1234"}
    )

    client.put(
        "/api/host/config",
        headers={"X-Session-Token": token},
        json={"mode": "campaign", "campaign_level": 3, "demo_mode": True},
    )
    client.post("/api/host/start", headers={"X-Session-Token": token})

    for wrong_role in ("blind", "mute"):
        r_403 = client.post(
            "/api/game/chaos/blackout/breaker",
            headers={"X-Session-Token": token, "X-Demo-Role": wrong_role},
        )
        assert r_403.status_code == 403

    inactive_breaker = client.post(
        "/api/game/chaos/blackout/breaker",
        headers={"X-Session-Token": token, "X-Demo-Role": "deaf"},
    )
    assert inactive_breaker.status_code == 400

    first_flip_ok = False
    for _ in range(20):
        clock.advance(5.0)
        client.get(
            "/api/state",
            headers={"X-Session-Token": token, "X-Demo-Role": "deaf"},
        )
        flip_1 = client.post(
            "/api/game/chaos/blackout/breaker",
            headers={"X-Session-Token": token, "X-Demo-Role": "deaf"},
        )
        if flip_1.status_code == 200:
            first_flip_ok = True
            break
    assert first_flip_ok is True

    flip_2 = client.post(
        "/api/game/chaos/blackout/breaker",
        headers={"X-Session-Token": token, "X-Demo-Role": "deaf"},
    )
    flip_3 = client.post(
        "/api/game/chaos/blackout/breaker",
        headers={"X-Session-Token": token, "X-Demo-Role": "deaf"},
    )
    flip_4 = client.post(
        "/api/game/chaos/blackout/breaker",
        headers={"X-Session-Token": token, "X-Demo-Role": "deaf"},
    )
    assert flip_2.status_code == 200
    assert flip_3.status_code == 200
    assert flip_4.status_code == 400

    client.post("/api/host/reset", headers={"X-Session-Token": token})
    client.put(
        "/api/host/config",
        headers={"X-Session-Token": token},
        json={"mode": "campaign", "campaign_level": 4, "demo_mode": True},
    )
    overheat_match_1 = client.post(
        "/api/host/start", headers={"X-Session-Token": token}
    ).json()["match_id"]

    for wrong_role in ("deaf", "mute"):
        v_403 = client.post(
            "/api/game/chaos/overheat/vent",
            headers={"X-Session-Token": token, "X-Demo-Role": wrong_role},
        )
        assert v_403.status_code == 403

    assert (
        client.post(
            "/api/game/chaos/overheat/vent",
            headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
        ).status_code
        == 400
    )

    vented = False
    for _ in range(25):
        clock.advance(4.0)
        client.get(
            "/api/state",
            headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
        )
        vent_res = client.post(
            "/api/game/chaos/overheat/vent",
            headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
        )
        if vent_res.status_code == 200:
            vented = True
            break
    assert vented is True
    assert int(db.get_match(overheat_match_1)["strikes"]) == 0  # type: ignore[index]
    assert (
        client.post(
            "/api/game/chaos/overheat/vent",
            headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
        ).status_code
        == 400
    )

    client.post("/api/host/reset", headers={"X-Session-Token": token})
    overheat_match_2 = client.post(
        "/api/host/start", headers={"X-Session-Token": token}
    ).json()["match_id"]
    for _ in range(30):
        clock.advance(3.0)
        client.get(
            "/api/state",
            headers={"X-Session-Token": token, "X-Demo-Role": "blind"},
        )
        if int(db.get_match(overheat_match_2)["strikes"]) >= 1:  # type: ignore[index]
            break
    assert int(db.get_match(overheat_match_2)["strikes"]) >= 1  # type: ignore[index]
