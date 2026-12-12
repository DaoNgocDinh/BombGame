"""Development tests for T02: puzzle_engine and chaos_engine (FR-06, FR-07, FR-08, FR-09)."""

from __future__ import annotations

import copy
import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from app.backend import chaos_engine, puzzle_engine

BASE_TS = 1_700_000_000.0


def _solve_single_module(match: dict[str, Any], mod: dict[str, Any], now: float) -> float:
    """Execute winning blind action(s) on `mod` using manual-derived solution and return updated `now`."""
    state = match["state"]
    derived = puzzle_engine.solve_module_from_manual(
        mod,
        state["manual"],
        match["serial_code"],
        strikes=match["strikes"],
    )
    mod_id = mod["module_id"]
    kind = mod["kind"]

    if kind == "wires":
        res = puzzle_engine.evaluate_module_action(
            match,
            mod_id,
            {"action_type": "cut_wire", "wire_index": derived["target_wire_index"]},
            actor_role="blind",
            now=now,
        )
        assert res.solved is True and res.strike_added is False
        return now + 0.5

    if kind == "button":
        if derived["mode"] == "tap":
            res = puzzle_engine.evaluate_module_action(
                match,
                mod_id,
                {"action_type": "button_tap"},
                actor_role="blind",
                now=now,
            )
            assert res.solved is True and res.strike_added is False
            return now + 0.5
        release_ts = puzzle_engine.find_matching_release_timestamp(
            match["started_at"],
            match["duration_sec"],
            int(derived["release_digit"]),
            should_match=True,
            min_elapsed_sec=max(1.0, now - match["started_at"] + 0.5),
        )
        hold_res = puzzle_engine.evaluate_module_action(
            match,
            mod_id,
            {"action_type": "button_hold"},
            actor_role="blind",
            now=release_ts - 0.25,
        )
        assert hold_res.is_held is True and hold_res.strike_added is False
        rel_res = puzzle_engine.evaluate_module_action(
            match,
            mod_id,
            {"action_type": "button_release"},
            actor_role="blind",
            now=release_ts,
        )
        assert rel_res.solved is True and rel_res.strike_added is False
        return release_ts + 0.2

    if kind == "keypad":
        for k_idx in derived["key_order"]:
            res = puzzle_engine.evaluate_module_action(
                match,
                mod_id,
                {"action_type": "press_keypad", "key_index": k_idx},
                actor_role="blind",
                now=now,
            )
            assert res.strike_added is False
            now += 0.1
        assert mod["solved"] is True
        return now

    if kind == "simon":
        for pad_idx in derived["pad_sequence"]:
            res = puzzle_engine.evaluate_module_action(
                match,
                mod_id,
                {"action_type": "press_simon", "simon_index": pad_idx},
                actor_role="blind",
                now=now,
            )
            assert res.strike_added is False
            now += 0.1
        assert mod["solved"] is True
        return now

    raise AssertionError(f"Unexpected module kind: {kind}")


def test_generator_solvability_invariant_across_all_tiers() -> None:
    """FR-06 / FR-09: Generate 110+ bombs across 5 Campaign levels and 3 Random difficulties and verify presets & solvability."""
    expected_campaign = {
        1: (2, 180, 3, False, False),
        2: (3, 200, 3, False, False),
        3: (3, 210, 3, True, False),
        4: (4, 225, 2, False, True),
        5: (4, 240, 2, True, True),
    }
    expected_random = {
        "easy": (3, 210, 3, False, False),
        "medium": (4, 225, 3, False, False),
        "chaos": (4, 240, 2, True, True),
    }

    generated_count = 0
    for level, (mod_count, dur, max_str, bo, oh) in expected_campaign.items():
        for seed_idx in range(14):
            payload = puzzle_engine.generate_match_payload(
                mode="campaign",
                campaign_level=level,
                started_at=BASE_TS,
                seed=f"camp-{level}-{seed_idx}",
            )
            generated_count += 1
            assert len(payload["serial_code"]) == 6 and payload["serial_code"][-1].isdigit()
            assert len(payload["state"]["modules"]) == mod_count
            assert payload["duration_sec"] == dur
            assert payload["max_strikes"] == max_str
            assert payload["state"]["chaos"]["blackout_enabled"] is bo
            assert payload["state"]["chaos"]["overheat_enabled"] is oh
            assert puzzle_engine.verify_bomb_solvable(payload) is True

    for diff, (mod_count, dur, max_str, bo, oh) in expected_random.items():
        for seed_idx in range(14):
            payload = puzzle_engine.generate_match_payload(
                mode="random",
                random_difficulty=diff,  # type: ignore[arg-type]
                started_at=BASE_TS,
                seed=f"rand-{diff}-{seed_idx}",
            )
            generated_count += 1
            assert len(payload["state"]["modules"]) == mod_count
            assert payload["duration_sec"] == dur
            assert payload["max_strikes"] == max_str
            assert payload["state"]["chaos"]["blackout_enabled"] is bo
            assert payload["state"]["chaos"]["overheat_enabled"] is oh
            assert puzzle_engine.verify_bomb_solvable(payload) is True

    assert generated_count >= 110

    # Tampering with a module's stored solution must trigger SolvabilityInvariantError
    tampered = copy.deepcopy(
        puzzle_engine.generate_match_payload(mode="campaign", campaign_level=1, started_at=BASE_TS, seed=99)
    )
    wires_mod = next(m for m in tampered["state"]["modules"] if m["kind"] == "wires")
    wires_mod["solution"]["target_wire_index"] = (wires_mod["solution"]["target_wire_index"] % wires_mod["wire_count"]) + 1
    with pytest.raises(puzzle_engine.SolvabilityInvariantError):
        puzzle_engine.verify_bomb_solvable(tampered)


def test_invalid_presets_and_role_action_guards() -> None:
    """FR-06 / NFR-04: Reject invalid presets (400) and non-blind defusal attempts (403) without mutating state."""
    with pytest.raises(puzzle_engine.InvalidActionError) as exc_mode:
        puzzle_engine.get_match_preset("survival")  # type: ignore[arg-type]
    assert exc_mode.value.status_code == 400

    with pytest.raises(puzzle_engine.InvalidActionError):
        puzzle_engine.get_match_preset("campaign", campaign_level=6)

    with pytest.raises(puzzle_engine.InvalidActionError):
        puzzle_engine.get_match_preset("random", random_difficulty="insane")  # type: ignore[arg-type]

    match = puzzle_engine.generate_match_payload(mode="campaign", campaign_level=1, started_at=BASE_TS, seed=7)
    before_snapshot = copy.deepcopy(match)
    mod_id = match["state"]["modules"][0]["module_id"]

    for forbidden_role in ("deaf", "mute", None):
        with pytest.raises(puzzle_engine.ActionRoleForbiddenError) as exc_info:
            puzzle_engine.evaluate_module_action(
                match,
                mod_id,
                {"action_type": "cut_wire", "wire_index": 1},
                actor_role=forbidden_role,
                now=BASE_TS + 2.0,
            )
        assert exc_info.value.status_code == 403

    assert match == before_snapshot

    with pytest.raises(puzzle_engine.ModuleNotFoundError) as exc_404:
        puzzle_engine.evaluate_module_action(
            match,
            "mod-does-not-exist",
            {"action_type": "button_tap"},
            actor_role="blind",
            now=BASE_TS + 2.0,
        )
    assert exc_404.value.status_code == 404


def test_wires_and_button_mechanics_and_boundaries() -> None:
    """FR-06: Verify wires cut rules, button tap vs hold_release clock digit matching, and boundary rejections."""
    # Find a seed producing button hold_release and another producing button tap
    hold_match: dict[str, Any] | None = None
    tap_match: dict[str, Any] | None = None
    for s in range(60):
        cand = puzzle_engine.generate_match_payload(mode="campaign", campaign_level=1, started_at=BASE_TS, seed=s)
        btn = next(m for m in cand["state"]["modules"] if m["kind"] == "button")
        if btn["solution"]["mode"] == "hold_release" and hold_match is None:
            hold_match = cand
        elif btn["solution"]["mode"] == "tap" and tap_match is None:
            tap_match = cand
        if hold_match and tap_match:
            break

    assert hold_match is not None and tap_match is not None

    # 1. Wires mechanics on hold_match
    wires_mod = next(m for m in hold_match["state"]["modules"] if m["kind"] == "wires")
    wire_count = wires_mod["wire_count"]
    assert 4 <= wire_count <= 6
    target_wire = wires_mod["solution"]["target_wire_index"]
    wrong_wire = 1 if target_wire != 1 else 2

    # Out-of-range wire index rejected without strike mutation
    with pytest.raises(puzzle_engine.InvalidActionError):
        puzzle_engine.evaluate_module_action(
            hold_match,
            wires_mod["module_id"],
            {"action_type": "cut_wire", "wire_index": wire_count + 1},
            actor_role="blind",
            now=BASE_TS + 1.0,
        )
    assert hold_match["strikes"] == 0

    # Wrong wire cut adds 1 strike and marks wire cut
    wrong_res = puzzle_engine.evaluate_module_action(
        hold_match,
        wires_mod["module_id"],
        {"action_type": "cut_wire", "wire_index": wrong_wire},
        actor_role="blind",
        now=BASE_TS + 1.5,
    )
    assert wrong_res.strike_added is True and wrong_res.solved is False and hold_match["strikes"] == 1

    # Re-cutting same wire raises 400 without adding another strike
    with pytest.raises(puzzle_engine.InvalidActionError):
        puzzle_engine.evaluate_module_action(
            hold_match,
            wires_mod["module_id"],
            {"action_type": "cut_wire", "wire_index": wrong_wire},
            actor_role="blind",
            now=BASE_TS + 1.6,
        )
    assert hold_match["strikes"] == 1

    # Correct wire cut solves module
    ok_wire = puzzle_engine.evaluate_module_action(
        hold_match,
        wires_mod["module_id"],
        {"action_type": "cut_wire", "wire_index": target_wire},
        actor_role="blind",
        now=BASE_TS + 2.0,
    )
    assert ok_wire.solved is True and ok_wire.strike_added is False

    # 2. Button hold_release mechanics
    btn_hold = next(m for m in hold_match["state"]["modules"] if m["kind"] == "button")
    target_digit = int(btn_hold["solution"]["release_digit"])

    # Releasing before holding raises 400
    with pytest.raises(puzzle_engine.InvalidActionError):
        puzzle_engine.evaluate_module_action(
            hold_match,
            btn_hold["module_id"],
            {"action_type": "button_release"},
            actor_role="blind",
            now=BASE_TS + 2.5,
        )

    # Wrongly tapping a hold_release button adds 1 strike (strikes: 1 -> 2)
    bad_tap = puzzle_engine.evaluate_module_action(
        hold_match,
        btn_hold["module_id"],
        {"action_type": "button_tap"},
        actor_role="blind",
        now=BASE_TS + 3.0,
    )
    assert bad_tap.strike_added is True and hold_match["strikes"] == 2

    # Hold and release on matching digit solves button and wins Campaign Level 1 -> unlocks Level 2
    good_ts = puzzle_engine.find_matching_release_timestamp(
        BASE_TS, hold_match["duration_sec"], target_digit, should_match=True, min_elapsed_sec=5.0
    )
    puzzle_engine.evaluate_module_action(
        hold_match,
        btn_hold["module_id"],
        {"action_type": "button_hold"},
        actor_role="blind",
        now=good_ts - 0.3,
    )
    # While held, Deaf view sees strip_color; Blind view never sees colors
    deaf_held = puzzle_engine.project_match_for_role(hold_match, "deaf", now=good_ts - 0.2)
    deaf_btn = next(m for m in deaf_held.modules if m.kind == "button")
    assert deaf_btn.strip_color == btn_hold["assigned_strip_color"]

    win_res = puzzle_engine.evaluate_module_action(
        hold_match,
        btn_hold["module_id"],
        {"action_type": "button_release"},
        actor_role="blind",
        now=good_ts,
    )
    assert win_res.solved is True and win_res.match_status == "won" and win_res.unlocked_next_level == 2

    # Further actions after match won raise MatchNotPlayingError (400)
    with pytest.raises(puzzle_engine.MatchNotPlayingError):
        puzzle_engine.evaluate_module_action(
            hold_match,
            btn_hold["module_id"],
            {"action_type": "button_tap"},
            actor_role="blind",
            now=good_ts + 1.0,
        )

    # 3. Button tap mode: holding + releasing adds strike; tapping solves
    btn_tap = next(m for m in tap_match["state"]["modules"] if m["kind"] == "button")
    puzzle_engine.evaluate_module_action(
        tap_match, btn_tap["module_id"], {"action_type": "button_hold"}, actor_role="blind", now=BASE_TS + 1.0
    )
    bad_rel = puzzle_engine.evaluate_module_action(
        tap_match, btn_tap["module_id"], {"action_type": "button_release"}, actor_role="blind", now=BASE_TS + 1.5
    )
    assert bad_rel.strike_added is True and tap_match["strikes"] == 1
    good_tap = puzzle_engine.evaluate_module_action(
        tap_match, btn_tap["module_id"], {"action_type": "button_tap"}, actor_role="blind", now=BASE_TS + 2.0
    )
    assert good_tap.solved is True and good_tap.strike_added is False


def test_keypad_braille_and_simon_strike_tier_reset() -> None:
    """FR-06: Verify keypad column order + Braille projection and Simon strike-tier remapping + progress reset."""
    match = puzzle_engine.generate_match_payload(
        mode="campaign",
        campaign_level=3,  # wires, keypad, simon, max_strikes=3
        started_at=BASE_TS,
        seed=42,
    )
    # Disable chaos during pure module mechanic check
    match["state"]["chaos"]["blackout_enabled"] = False
    match["state"]["chaos"]["next_trigger_offset_sec"] = None

    keypad_mod = next(m for m in match["state"]["modules"] if m["kind"] == "keypad")
    simon_mod = next(m for m in match["state"]["modules"] if m["kind"] == "simon")

    # Asymmetric projections check
    blind_view = puzzle_engine.project_match_for_role(match, "blind", now=BASE_TS + 1.0)
    blind_dump = blind_view.model_dump()
    assert "serial_code" not in blind_dump and "manual" not in blind_dump
    blind_kp = next(m for m in blind_dump["modules"] if m["kind"] == "keypad")
    assert all("braille_dots" in k and "symbol_label" not in k for k in blind_kp["keys"])

    mute_view = puzzle_engine.project_match_for_role(match, "mute", now=BASE_TS + 1.0)
    assert len(mute_view.manual.sections) == 4

    # Simon: enter 2 valid steps at strike=0, then make a wrong press -> strike becomes 1 and progress resets to 0
    seq_s0 = list(simon_mod["solution"]["sequences_by_strike"]["0"])
    r1 = puzzle_engine.evaluate_module_action(
        match, simon_mod["module_id"], {"action_type": "press_simon", "simon_index": seq_s0[0]}, actor_role="blind", now=BASE_TS + 1.0
    )
    assert r1.simon_progress == 1 and r1.strike_added is False

    wrong_pad = (seq_s0[1] % 4) + 1
    r_bad = puzzle_engine.evaluate_module_action(
        match, simon_mod["module_id"], {"action_type": "press_simon", "simon_index": wrong_pad}, actor_role="blind", now=BASE_TS + 1.2
    )
    assert r_bad.strike_added is True and r_bad.strikes == 1 and r_bad.simon_progress == 0 and r_bad.simon_stage == 1

    # Now complete Simon using the 1-strike mapped sequence
    seq_s1 = list(simon_mod["solution"]["sequences_by_strike"]["1"])
    for idx, pad in enumerate(seq_s1, start=1):
        res = puzzle_engine.evaluate_module_action(
            match, simon_mod["module_id"], {"action_type": "press_simon", "simon_index": pad}, actor_role="blind", now=BASE_TS + 1.5 + idx * 0.1
        )
        assert res.strike_added is False
    assert simon_mod["solved"] is True

    # Keypad: wrong key adds 1 strike without marking key pressed; right order solves; re-pressing pressed key raises 400
    order = list(keypad_mod["solution"]["key_order"])
    first_ok = puzzle_engine.evaluate_module_action(
        match, keypad_mod["module_id"], {"action_type": "press_keypad", "key_index": order[0]}, actor_role="blind", now=BASE_TS + 3.0
    )
    assert first_ok.strike_added is False

    with pytest.raises(puzzle_engine.InvalidActionError):
        puzzle_engine.evaluate_module_action(
            match, keypad_mod["module_id"], {"action_type": "press_keypad", "key_index": order[0]}, actor_role="blind", now=BASE_TS + 3.1
        )

    bad_kp = puzzle_engine.evaluate_module_action(
        match, keypad_mod["module_id"], {"action_type": "press_keypad", "key_index": order[2]}, actor_role="blind", now=BASE_TS + 3.2
    )
    assert bad_kp.strike_added is True and match["strikes"] == 2

    for k_idx in order[1:]:
        res = puzzle_engine.evaluate_module_action(
            match, keypad_mod["module_id"], {"action_type": "press_keypad", "key_index": k_idx}, actor_role="blind", now=BASE_TS + 3.5
        )
        assert res.strike_added is False
    assert keypad_mod["solved"] is True


def test_chaos_blackout_overheat_non_overlap_and_sqlite_state_persistence(tmp_path: Path) -> None:
    """FR-07 / FR-08: Verify Blackout 3-flip deaf guard, Overheat blind vent & auto-strike loss, non-overlap, and SQLite state_json persistence."""
    match = puzzle_engine.generate_match_payload(
        mode="campaign",
        campaign_level=5,  # max_strikes=2, blackout=True, overheat=True
        started_at=BASE_TS,
        seed=123,
    )
    chaos_state = match["state"]["chaos"]
    planned = chaos_state["planned_intervals"]
    assert len(planned) > 0
    for spec in planned:
        assert 35.0 <= spec["gap_sec"] <= 55.0
        assert 12.0 <= spec["window_sec"] <= 15.0

    # Force deterministic blackout first at +38s, then overheat at +38s after cleared
    planned[0] = {"kind": "blackout", "gap_sec": 38.0, "window_sec": 14.0}
    planned[1] = {"kind": "overheat", "gap_sec": 38.0, "window_sec": 13.5}
    planned[2] = {"kind": "overheat", "gap_sec": 38.0, "window_sec": 13.0}
    chaos_state["next_trigger_offset_sec"] = 38.0

    # Persist match row into an isolated SQLite DB with foreign_keys=ON to verify state_json round-trip
    db_path = tmp_path / "t02_state.sqlite3"
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute(
        """
        CREATE TABLE matches (
            match_id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            strikes INTEGER NOT NULL,
            max_strikes INTEGER NOT NULL,
            duration_sec INTEGER NOT NULL,
            started_at REAL NOT NULL,
            ended_at REAL NULL,
            elapsed_sec REAL NULL,
            serial_code TEXT NOT NULL,
            mode TEXT NOT NULL,
            campaign_level INTEGER NULL,
            state_json TEXT NOT NULL
        )
        """
    )
    conn.execute(
        "INSERT INTO matches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            match["match_id"],
            match["status"],
            match["strikes"],
            match["max_strikes"],
            match["duration_sec"],
            match["started_at"],
            match["ended_at"],
            match["elapsed_sec"],
            match["serial_code"],
            match["mode"],
            match["campaign_level"],
            json.dumps(match["state"], ensure_ascii=False),
        ),
    )
    conn.commit()

    row = dict(conn.execute("SELECT * FROM matches WHERE match_id = ?", (match["match_id"],)).fetchone())

    # Before +38s, breaker flip raises ChaosNotActiveError (400)
    with pytest.raises(chaos_engine.ChaosNotActiveError) as exc_inactive:
        chaos_engine.flip_blackout_breaker(row, actor_role="deaf", now=BASE_TS + 10.0)
    assert exc_inactive.value.status_code == 400

    # At +39s, Blackout is active (and Overheat is NOT active -> strict non-overlap)
    tick1 = puzzle_engine.evaluate_match_tick(row, now=BASE_TS + 39.0)
    assert tick1["status"] == "playing"
    reloaded_state = json.loads(row["state_json"])
    assert reloaded_state["chaos"]["blackout"]["active"] is True
    assert reloaded_state["chaos"]["overheat"]["active"] is False

    # Blind/mute forbidden from flipping breaker (403)
    for bad_role in ("blind", "mute", None):
        with pytest.raises(chaos_engine.ChaosRoleForbiddenError) as exc_403:
            chaos_engine.flip_blackout_breaker(row, actor_role=bad_role, now=BASE_TS + 39.5)
        assert exc_403.value.status_code == 403

    # Deaf flips breaker 3 times -> clears on 3rd flip
    f1 = chaos_engine.flip_blackout_breaker(row, actor_role="deaf", now=BASE_TS + 40.0)
    f2 = chaos_engine.flip_blackout_breaker(row, actor_role="deaf", now=BASE_TS + 40.5)
    f3 = chaos_engine.flip_blackout_breaker(row, actor_role="deaf", now=BASE_TS + 41.0)
    assert (f1.cleared, f2.cleared, f3.cleared) == (False, False, True)
    assert f3.flips_done == 3

    # Next event (Overheat #1) triggers at 41.0 + 38.0 = 79.0s with 13.5s window
    puzzle_engine.evaluate_match_tick(row, now=BASE_TS + 80.0)
    assert json.loads(row["state_json"])["chaos"]["overheat"]["active"] is True

    # Deaf/mute forbidden from venting overheat (403)
    for bad_role in ("deaf", "mute", None):
        with pytest.raises(chaos_engine.ChaosRoleForbiddenError) as exc_oh_403:
            chaos_engine.vent_overheat(row, actor_role=bad_role, now=BASE_TS + 81.0)
        assert exc_oh_403.value.status_code == 403

    # Blind vents safely before deadline -> 0 strikes
    v_ok = chaos_engine.vent_overheat(row, actor_role="blind", now=BASE_TS + 85.0)
    assert v_ok.cleared is True and v_ok.strikes == 0

    # Next Overheat #2 triggers at 85.0 + 38.0 = 123.0s (deadline 136.0s); let it expire twice or combine with 1 strike
    row["strikes"] = 1
    # Prime partial Simon progress to confirm overheat auto-strike resets Simon
    simon_mod = next(m for m in row["state"]["modules"] if m["kind"] == "simon")
    simon_mod["input_progress"] = 2
    simon_mod["stage"] = 3
    row["state_json"] = json.dumps(row["state"], ensure_ascii=False)

    # Advance past 136.0s deadline -> +1 auto-strike -> strikes == 2 == max_strikes -> match lost
    tick_lost = puzzle_engine.evaluate_match_tick(row, now=BASE_TS + 137.0)
    assert tick_lost["status"] == "lost" and tick_lost["strikes"] == 2

    # Save and reload from SQLite to confirm persisted state integrity
    conn.execute(
        "UPDATE matches SET status = ?, strikes = ?, ended_at = ?, elapsed_sec = ?, state_json = ? WHERE match_id = ?",
        (row["status"], row["strikes"], row["ended_at"], row["elapsed_sec"], row["state_json"], row["match_id"]),
    )
    conn.commit()
    persisted = dict(conn.execute("SELECT * FROM matches WHERE match_id = ?", (match["match_id"],)).fetchone())
    conn.close()

    assert persisted["status"] == "lost"
    assert persisted["strikes"] == 2
    persisted_state = json.loads(persisted["state_json"])
    persisted_simon = next(m for m in persisted_state["modules"] if m["kind"] == "simon")
    assert persisted_simon["input_progress"] == 0 and persisted_simon["stage"] == 1
    assert persisted_state["chaos"]["overheat"]["active"] is False


def test_timeout_loss_and_level5_win_unlock_behavior() -> None:
    """FR-08 / FR-09: Verify timeout transitions match to lost and winning Level 5 leaves unlocked_next_level=None."""
    m_timeout = puzzle_engine.generate_match_payload(mode="campaign", campaign_level=1, started_at=BASE_TS, seed=5)
    tick = puzzle_engine.evaluate_match_tick(m_timeout, now=BASE_TS + m_timeout["duration_sec"] + 0.5)
    assert tick["status"] == "lost" and tick["remaining_sec"] == 0.0
    assert m_timeout["ended_at"] == BASE_TS + m_timeout["duration_sec"]

    m_lvl5 = puzzle_engine.generate_match_payload(mode="campaign", campaign_level=5, started_at=BASE_TS, seed=11)
    m_lvl5["state"]["chaos"]["blackout_enabled"] = False
    m_lvl5["state"]["chaos"]["overheat_enabled"] = False
    m_lvl5["state"]["chaos"]["next_trigger_offset_sec"] = None

    cur_now = BASE_TS + 1.0
    for mod in m_lvl5["state"]["modules"]:
        cur_now = _solve_single_module(m_lvl5, mod, cur_now)

    assert m_lvl5["status"] == "won"
    assert m_lvl5["unlocked_next_level"] is None
