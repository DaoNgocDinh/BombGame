from __future__ import annotations

import re
import sqlite3
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError as PydanticValidationError

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app.backend import config, db, schemas


def test_nfr01_allowed_python_requirements() -> None:
    req_path = ROOT_DIR / "app" / "requirements.txt"
    assert req_path.is_file()
    packages: set[str] = set()
    for raw_line in req_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if not line:
            continue
        match = re.match(r"^([A-Za-z0-9_.-]+)", line)
        assert match is not None, f"Unparseable requirement line: {raw_line}"
        packages.add(match.group(1).lower())
    assert packages == {"fastapi", "uvicorn", "pydantic"}


def test_config_env_defaults_overrides_and_presets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("PORT", raising=False)
    monkeypatch.delenv("HOST_PIN", raising=False)
    monkeypatch.delenv("BOMBANANA_DB_PATH", raising=False)

    defaults = config.get_settings()
    assert defaults.port == 8000
    assert defaults.host_pin == "1234"
    assert defaults.db_path.endswith("bombanana.db")

    custom_db = tmp_path / "custom.db"
    monkeypatch.setenv("PORT", "9123")
    monkeypatch.setenv("HOST_PIN", "9988")
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(custom_db))
    overridden = config.get_settings()
    assert overridden.port == 9123
    assert overridden.host_pin == "9988"
    assert overridden.db_path == str(custom_db)

    for bad_port in ("not-a-number", "0", "-5", "70000"):
        monkeypatch.setenv("PORT", bad_port)
        assert config.get_port() == 8000

    assert set(config.CAMPAIGN_PRESETS.keys()) == {1, 2, 3, 4, 5}
    assert config.CAMPAIGN_PRESETS[1].module_count == 2
    assert config.CAMPAIGN_PRESETS[1].duration_sec == 180
    assert config.CAMPAIGN_PRESETS[1].max_strikes == 3
    assert config.CAMPAIGN_PRESETS[5].module_count == 4
    assert config.CAMPAIGN_PRESETS[5].duration_sec == 240
    assert config.CAMPAIGN_PRESETS[5].max_strikes == 2
    assert config.CAMPAIGN_PRESETS[5].blackout_enabled is True
    assert config.CAMPAIGN_PRESETS[5].overheat_enabled is True
    assert set(config.RANDOM_PRESETS.keys()) == {"easy", "medium", "chaos"}


def test_db_init_foreign_keys_and_schema_constraints(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db_file = tmp_path / "schema_fk.db"
    monkeypatch.setenv("BOMBANANA_DB_PATH", str(db_file))
    db.init_db()

    conn = db.get_connection()
    try:
        assert db.is_foreign_keys_enabled(conn) is True

        room_rows = conn.execute("SELECT * FROM room_state;").fetchall()
        assert len(room_rows) == 1
        assert room_rows[0]["id"] == 1
        assert room_rows[0]["status"] == "lobby"

        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO room_state (id, mode, updated_at) VALUES (2, 'campaign', 1.0);"
            )
        assert conn.execute("SELECT COUNT(*) FROM room_state;").fetchone()[0] == 1

        levels = conn.execute(
            "SELECT level, unlocked FROM campaign_progress ORDER BY level ASC;"
        ).fetchall()
        assert [(r["level"], r["unlocked"]) for r in levels] == [
            (1, 1),
            (2, 0),
            (3, 0),
            (4, 0),
            (5, 0),
        ]

        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                """
                INSERT INTO match_history (
                    match_id, mode, level_or_difficulty, outcome, elapsed_sec,
                    remaining_sec, strikes, max_strikes, demo_mode, players_json, finished_at
                )
                VALUES ('missing-match', 'campaign', '1', 'won', 10.0, 170.0, 0, 3, 0, '{}', 100.0);
                """
            )
        assert conn.execute("SELECT COUNT(*) FROM match_history;").fetchone()[0] == 0
    finally:
        conn.close()

    db.create_match(
        match_id="m-cascade",
        mode="campaign",
        campaign_level=1,
        random_difficulty=None,
        demo_mode=True,
        serial_code="BN-1234",
        duration_sec=180,
        max_strikes=3,
        players={"blind": "Khỉ Mù"},
        state={"modules": []},
        started_at=100.0,
        db_path=db_file,
    )
    db.finalize_match(
        "m-cascade",
        outcome="lost",
        strikes=3,
        finished_at=150.0,
        db_path=db_file,
    )
    with db.transaction(db_file) as conn:
        assert conn.execute("SELECT COUNT(*) FROM match_history;").fetchone()[0] == 1
        conn.execute("DELETE FROM matches WHERE match_id = ?;", ("m-cascade",))

    with db.transaction(db_file) as conn:
        assert conn.execute("SELECT COUNT(*) FROM match_history;").fetchone()[0] == 0
        assert db.get_room_config(conn=conn).active_match_id is None


def test_db_transaction_rollback_preserves_state(tmp_path: Path) -> None:
    db_file = tmp_path / "rollback.db"
    db.init_db(db_file, now=10.0)
    claimed = db.claim_or_switch_seat("Khỉ Chuối", "blind", now=11.0, db_path=db_file)

    with pytest.raises(RuntimeError, match="boom"):
        with db.transaction(db_file) as conn:
            conn.execute("UPDATE room_state SET demo_mode = 1 WHERE id = 1;")
            conn.execute("DELETE FROM player_sessions WHERE session_token = ?;", (claimed["session_token"],))
            raise RuntimeError("boom")

    room = db.get_room_config(db_path=db_file)
    assert room.demo_mode is False
    fetched = db.get_session(claimed["session_token"], now=12.0, db_path=db_file)
    assert fetched is not None
    assert fetched["seat"] == "blind"
    assert fetched["display_name"] == "Khỉ Chuối"


def test_db_seat_claim_switch_release_and_input_boundaries(tmp_path: Path) -> None:
    db_file = tmp_path / "lobby.db"
    db.init_db(db_file, now=100.0)

    for invalid_name in ("", "   ", "a" * 25):
        with pytest.raises(db.ValidationError):
            db.claim_or_switch_seat(invalid_name, "blind", now=100.0, db_path=db_file)

    with pytest.raises(db.ValidationError):
        db.claim_or_switch_seat("Khỉ", "hacker", now=100.0, db_path=db_file)  # type: ignore[arg-type]

    with db.transaction(db_file) as conn:
        assert conn.execute("SELECT COUNT(*) FROM player_sessions;").fetchone()[0] == 0

    p1 = db.claim_or_switch_seat("  " + ("K" * 24) + "  ", "blind", now=101.0, db_path=db_file)
    assert p1["display_name"] == "K" * 24
    assert p1["seat"] == "blind"

    with pytest.raises(db.SeatOccupiedError):
        db.claim_or_switch_seat("Người Khác", "blind", now=102.0, db_path=db_file)

    switched = db.claim_or_switch_seat(
        "A",
        "deaf",
        session_token=p1["session_token"],
        now=103.0,
        db_path=db_file,
    )
    assert switched["session_token"] == p1["session_token"]
    assert switched["seat"] == "deaf"
    assert switched["display_name"] == "A"

    seats = db.get_seats_map(viewer_token=p1["session_token"], now=103.5, db_path=db_file)
    assert seats["blind"].occupied is False
    assert seats["deaf"].occupied is True
    assert seats["deaf"].is_self is True

    rel = db.release_seat(p1["session_token"], now=104.0, db_path=db_file)
    assert rel["released"] is True
    assert rel["previous_seat"] == "deaf"
    assert db.get_seats_map(now=104.0, db_path=db_file)["deaf"].occupied is False

    with pytest.raises(db.SessionNotFoundError):
        db.heartbeat_session("unknown-token", now=105.0, db_path=db_file)


def test_stale_seat_auto_release_boundary_and_heartbeat(tmp_path: Path) -> None:
    db_file = tmp_path / "stale.db"
    db.init_db(db_file, now=1000.0)

    p1 = db.claim_or_switch_seat("Khỉ Mù", "blind", now=1000.0, db_path=db_file)

    # Exactly 25.0s elapsed is NOT strictly > 25s, so seat stays occupied.
    seats_at_25 = db.get_seats_map(now=1025.0, db_path=db_file)
    assert seats_at_25["blind"].occupied is True

    # Heartbeat at 1020.0 extends activity window to 1045.0.
    hb = db.heartbeat_session(p1["session_token"], now=1020.0, db_path=db_file)
    assert hb["last_seen_at"] == 1020.0
    assert db.get_seats_map(now=1045.0, db_path=db_file)["blind"].occupied is True

    # At 1045.05 (>25s without heartbeat), seat is automatically freed for a new player.
    p2 = db.claim_or_switch_seat("Khỉ Mới", "blind", now=1045.05, db_path=db_file)
    assert p2["session_token"] != p1["session_token"]
    assert p2["seat"] == "blind"

    old_session = db.get_session(p1["session_token"], now=1045.1, db_path=db_file)
    assert old_session is not None
    assert old_session["seat"] is None


def test_db_campaign_unlock_records_and_persistence_across_reload(tmp_path: Path) -> None:
    db_file = tmp_path / "campaign.db"
    db.init_db(db_file, now=500.0)

    with pytest.raises(db.LevelLockedError):
        db.update_room_config(campaign_level=2, now=501.0, db_path=db_file)
    assert db.get_room_config(db_path=db_file).campaign_level == 1

    with pytest.raises(db.LevelLockedError):
        db.create_match(
            match_id="locked-m2",
            mode="campaign",
            campaign_level=2,
            random_difficulty=None,
            demo_mode=False,
            serial_code="BN-LOCK",
            duration_sec=200,
            max_strikes=3,
            players={"blind": "A", "deaf": "B", "mute": "C"},
            state={},
            started_at=502.0,
            db_path=db_file,
        )

    team = {"blind": "Mù", "deaf": "Điếc", "mute": "Câm"}
    db.create_match(
        match_id="win-m1-slow",
        mode="campaign",
        campaign_level=1,
        random_difficulty=None,
        demo_mode=False,
        serial_code="BN-0001",
        duration_sec=180,
        max_strikes=3,
        players=team,
        state={"modules": []},
        started_at=600.0,
        db_path=db_file,
    )
    res1 = db.finalize_match(
        "win-m1-slow",
        outcome="won",
        strikes=1,
        finished_at=680.0,
        db_path=db_file,
    )
    assert res1["unlocked_next_level"] == 2
    assert db.get_unlocked_levels(db_path=db_file) == [1, 2]

    # Second win on level 1 with slower time increments wins_count without overwriting best_time_sec.
    db.create_match(
        match_id="win-m1-slower",
        mode="campaign",
        campaign_level=1,
        random_difficulty=None,
        demo_mode=False,
        serial_code="BN-0002",
        duration_sec=180,
        max_strikes=3,
        players=team,
        state={"modules": []},
        started_at=700.0,
        db_path=db_file,
    )
    db.finalize_match(
        "win-m1-slower",
        outcome="won",
        strikes=0,
        finished_at=810.0,
        db_path=db_file,
    )

    # Faster win updates best_time_sec.
    db.create_match(
        match_id="win-m1-fast",
        mode="campaign",
        campaign_level=1,
        random_difficulty=None,
        demo_mode=False,
        serial_code="BN-0003",
        duration_sec=180,
        max_strikes=3,
        players=team,
        state={"modules": []},
        started_at=900.0,
        db_path=db_file,
    )
    db.finalize_match(
        "win-m1-fast",
        outcome="won",
        strikes=0,
        finished_at=945.5,
        db_path=db_file,
    )

    # Reload from SQLite file and inspect persisted achievements.
    ach = db.get_achievements(db_path=db_file)
    assert ach.unlocked_levels == [1, 2]
    lvl1 = ach.campaign_progress[0]
    assert lvl1.level == 1
    assert lvl1.unlocked is True
    assert lvl1.wins_count == 3
    assert lvl1.best_time_sec == 45.5
    assert lvl1.best_team == team
    assert ach.leaderboard[0].match_id == "win-m1-fast"
    assert len(ach.match_history) == 3

    updated_cfg = db.update_room_config(campaign_level=2, now=950.0, db_path=db_file)
    assert updated_cfg.campaign_level == 2


def test_pydantic_schemas_validation_and_asymmetric_views() -> None:
    claim = schemas.SeatClaimRequest(display_name="  Khỉ Vàng  ", seat="mute")
    assert claim.display_name == "Khỉ Vàng"

    with pytest.raises(PydanticValidationError):
        schemas.SeatClaimRequest(display_name="   ", seat="mute")

    with pytest.raises(PydanticValidationError):
        schemas.SeatClaimRequest(display_name="Khỉ", seat="mute", extra_field=1)  # type: ignore[call-arg]

    with pytest.raises(PydanticValidationError):
        schemas.QuickChatRequest(text="   ")

    with pytest.raises(PydanticValidationError):
        schemas.VoiceClipMeta(
            clip_id="c1",
            sender_role="deaf",
            target_role="blind",
            sender_name="Điếc",
            size_bytes=600_000,
            duration_ms=1000,
            created_at=1.0,
            url="/api/comms/voice/c1",
        )

    base_kwargs = dict(
        match_id="m1",
        mode="campaign",
        campaign_level=1,
        status="playing",
        duration_sec=180,
        remaining_sec=175.0,
        elapsed_sec=5.0,
        strikes=0,
        max_strikes=3,
        solved_count=0,
        total_modules=2,
        started_at=100.0,
    )

    blind_view = schemas.BlindMatchView(
        **base_kwargs,
        modules=[
            schemas.BlindWiresModuleView(
                module_id="mod-1",
                wire_count=3,
                wires=[schemas.BlindWireItem(wire_index=1, is_cut=False)],
            )
        ],
    ).model_dump()
    assert "serial_code" not in blind_view
    assert "manual" not in blind_view
    assert "color" not in blind_view["modules"][0]["wires"][0]

    deaf_view = schemas.DeafMatchView(
        **base_kwargs,
        serial_code="BN-9999",
        modules=[],
    ).model_dump()
    assert deaf_view["serial_code"] == "BN-9999"
    assert "manual" not in deaf_view

    mute_view = schemas.MuteMatchView(
        **base_kwargs,
        modules=[schemas.MuteModuleSummaryView(module_id="mod-1", kind="wires")],
        manual=schemas.BombManual(edition="v1"),
    ).model_dump()
    assert "serial_code" not in mute_view
    assert mute_view["manual"]["edition"] == "v1"
