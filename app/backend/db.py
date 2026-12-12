"""SQLite persistence layer for Bombanana (single-room state, sessions, matches, and records)."""

from __future__ import annotations

import json
import secrets
import sqlite3
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast

if __package__:
    from .config import (
        CAMPAIGN_PRESETS,
        SEAT_ROLES,
        STALE_SEAT_TIMEOUT_SEC,
        get_db_path,
    )
    from .schemas import (
        AchievementsResponse,
        CampaignLevelProgress,
        GameMode,
        HealthResponse,
        LeaderboardEntry,
        MatchHistoryItem,
        MatchOutcome,
        MatchStatus,
        RandomDifficulty,
        RoomConfig,
        RoomStatus,
        SeatOccupant,
        SeatRole,
    )
else:  # pragma: no cover
    from config import (  # type: ignore[no-redef]
        CAMPAIGN_PRESETS,
        SEAT_ROLES,
        STALE_SEAT_TIMEOUT_SEC,
        get_db_path,
    )
    from schemas import (  # type: ignore[no-redef]
        AchievementsResponse,
        CampaignLevelProgress,
        GameMode,
        HealthResponse,
        LeaderboardEntry,
        MatchHistoryItem,
        MatchOutcome,
        MatchStatus,
        RandomDifficulty,
        RoomConfig,
        RoomStatus,
        SeatOccupant,
        SeatRole,
    )

_UNSET: Any = object()
_INITIALIZED_DB_SIGNATURES: dict[str, tuple[int, int]] = {}

SCHEMA_STATEMENTS: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS matches (
        match_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL CHECK (mode IN ('campaign', 'random')),
        campaign_level INTEGER NULL CHECK (campaign_level IS NULL OR (campaign_level BETWEEN 1 AND 5)),
        random_difficulty TEXT NULL CHECK (random_difficulty IS NULL OR random_difficulty IN ('easy', 'medium', 'chaos')),
        demo_mode INTEGER NOT NULL DEFAULT 0 CHECK (demo_mode IN (0, 1)),
        status TEXT NOT NULL CHECK (status IN ('playing', 'won', 'lost')),
        serial_code TEXT NOT NULL,
        duration_sec INTEGER NOT NULL CHECK (duration_sec > 0),
        max_strikes INTEGER NOT NULL CHECK (max_strikes IN (2, 3)),
        strikes INTEGER NOT NULL DEFAULT 0 CHECK (strikes >= 0),
        started_at REAL NOT NULL,
        ended_at REAL NULL,
        elapsed_sec REAL NULL,
        players_json TEXT NOT NULL,
        state_json TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS room_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mode TEXT NOT NULL DEFAULT 'campaign' CHECK (mode IN ('campaign', 'random')),
        campaign_level INTEGER NOT NULL DEFAULT 1 CHECK (campaign_level BETWEEN 1 AND 5),
        random_difficulty TEXT NOT NULL DEFAULT 'easy' CHECK (random_difficulty IN ('easy', 'medium', 'chaos')),
        demo_mode INTEGER NOT NULL DEFAULT 0 CHECK (demo_mode IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'lobby' CHECK (status IN ('lobby', 'playing', 'won', 'lost')),
        active_match_id TEXT NULL REFERENCES matches(match_id) ON DELETE SET NULL,
        updated_at REAL NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS player_sessions (
        session_token TEXT PRIMARY KEY,
        display_name TEXT NOT NULL CHECK (
            length(trim(display_name)) BETWEEN 1 AND 24
            AND length(display_name) <= 24
        ),
        seat TEXT NULL UNIQUE CHECK (seat IS NULL OR seat IN ('blind', 'deaf', 'mute')),
        is_host INTEGER NOT NULL DEFAULT 0 CHECK (is_host IN (0, 1)),
        last_seen_at REAL NOT NULL,
        created_at REAL NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS campaign_progress (
        level INTEGER PRIMARY KEY CHECK (level BETWEEN 1 AND 5),
        unlocked INTEGER NOT NULL CHECK (unlocked IN (0, 1)),
        best_time_sec REAL NULL CHECK (best_time_sec IS NULL OR best_time_sec >= 0),
        best_team_json TEXT NULL,
        wins_count INTEGER NOT NULL DEFAULT 0 CHECK (wins_count >= 0),
        updated_at REAL NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS match_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL UNIQUE REFERENCES matches(match_id) ON DELETE CASCADE,
        mode TEXT NOT NULL CHECK (mode IN ('campaign', 'random')),
        level_or_difficulty TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('won', 'lost')),
        elapsed_sec REAL NOT NULL CHECK (elapsed_sec >= 0),
        remaining_sec REAL NOT NULL CHECK (remaining_sec >= 0),
        strikes INTEGER NOT NULL CHECK (strikes >= 0),
        max_strikes INTEGER NOT NULL CHECK (max_strikes IN (2, 3)),
        demo_mode INTEGER NOT NULL DEFAULT 0 CHECK (demo_mode IN (0, 1)),
        players_json TEXT NOT NULL,
        finished_at REAL NOT NULL
    );
    """,
    "CREATE INDEX IF NOT EXISTS idx_player_sessions_last_seen ON player_sessions(last_seen_at);",
    "CREATE INDEX IF NOT EXISTS idx_match_history_finished_at ON match_history(finished_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_match_history_outcome_elapsed ON match_history(outcome, elapsed_sec ASC);",
)


class DatabaseError(Exception):
    """Base exception for Bombanana SQLite repository operations."""


class ValidationError(DatabaseError):
    """Raised when domain validation fails (maps to HTTP 400)."""


class SeatOccupiedError(DatabaseError):
    """Raised when attempting to claim an already occupied seat (maps to HTTP 409)."""


class SessionNotFoundError(DatabaseError):
    """Raised when a session token does not exist (maps to HTTP 401/404)."""


class SeatEmptyError(DatabaseError):
    """Raised when attempting to kick an empty seat (maps to HTTP 404)."""


class LevelLockedError(DatabaseError):
    """Raised when selecting or starting a locked Campaign level (maps to HTTP 400/403)."""


class MatchNotFoundError(DatabaseError):
    """Raised when a referenced match does not exist (maps to HTTP 404)."""


def resolve_db_path(db_path: str | Path | None = None) -> str:
    """Resolve target SQLite database path from argument or BOMBANANA_DB_PATH env var."""
    raw = str(db_path).strip() if db_path is not None else get_db_path().strip()
    if raw == ":memory:":
        return raw
    return str(Path(raw).expanduser().resolve())


def get_connection(db_path: str | Path | None = None) -> sqlite3.Connection:
    """Open a SQLite connection with Row factory and PRAGMA foreign_keys = ON enforced."""
    target = resolve_db_path(db_path)
    if target != ":memory:":
        Path(target).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(target, timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


connect = get_connection


def is_foreign_keys_enabled(conn: sqlite3.Connection) -> bool:
    """Return True when PRAGMA foreign_keys is active (1) on the given connection."""
    row = conn.execute("PRAGMA foreign_keys;").fetchone()
    return bool(row is not None and int(row[0]) == 1)


@contextmanager
def transaction(
    db_path: str | Path | None = None,
    conn: sqlite3.Connection | None = None,
) -> Iterator[sqlite3.Connection]:
    """Execute SQLite operations atomically, rolling back on any exception."""
    owns_conn = conn is None
    active_conn = get_connection(db_path) if owns_conn else conn
    assert active_conn is not None
    if not is_foreign_keys_enabled(active_conn):
        active_conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield active_conn
        if owns_conn:
            active_conn.commit()
    except Exception:
        active_conn.rollback()
        raise
    finally:
        if owns_conn:
            active_conn.close()


def _init_schema_on_conn(conn: sqlite3.Connection, now_ts: float) -> None:
    """Create tables, indexes, singleton room_state, and 5 campaign_progress levels."""
    for statement in SCHEMA_STATEMENTS:
        conn.execute(statement)

    conn.execute(
        """
        INSERT OR IGNORE INTO room_state (
            id, mode, campaign_level, random_difficulty, demo_mode, status, active_match_id, updated_at
        )
        VALUES (1, 'campaign', 1, 'easy', 0, 'lobby', NULL, ?);
        """,
        (now_ts,),
    )

    for level in range(1, 6):
        unlocked = 1 if level == 1 else 0
        conn.execute(
            """
            INSERT OR IGNORE INTO campaign_progress (
                level, unlocked, best_time_sec, best_team_json, wins_count, updated_at
            )
            VALUES (?, ?, NULL, NULL, 0, ?);
            """,
            (level, unlocked, now_ts),
        )


def init_db(db_path: str | Path | None = None, *, now: float | None = None) -> str:
    """Initialize SQLite schema and seed data idempotently at BOMBANANA_DB_PATH."""
    target = resolve_db_path(db_path)
    now_ts = time.time() if now is None else float(now)
    with transaction(target) as conn:
        _init_schema_on_conn(conn, now_ts)

    if target != ":memory:":
        file_path = Path(target)
        if file_path.is_file():
            stat = file_path.stat()
            _INITIALIZED_DB_SIGNATURES[target] = (stat.st_ino, stat.st_ctime_ns)
    return target


def ensure_db(db_path: str | Path | None = None) -> str:
    """Ensure target SQLite database file exists and has initialized tables and seed rows."""
    target = resolve_db_path(db_path)
    if target == ":memory:":
        return init_db(target)

    file_path = Path(target)
    if file_path.is_file():
        stat = file_path.stat()
        sig = (stat.st_ino, stat.st_ctime_ns)
        if stat.st_size > 0 and _INITIALIZED_DB_SIGNATURES.get(target) == sig:
            return target
    return init_db(target)


def get_health_status(db_path: str | Path | None = None) -> HealthResponse:
    """Verify SQLite readiness, singleton room_state presence, and PRAGMA foreign_keys = ON."""
    target = ensure_db(db_path)
    with transaction(target) as conn:
        fk_enabled = is_foreign_keys_enabled(conn)
        room_row = conn.execute("SELECT id FROM room_state WHERE id = 1;").fetchone()
        levels_row = conn.execute("SELECT COUNT(*) AS cnt FROM campaign_progress;").fetchone()
        ready = bool(
            fk_enabled
            and room_row is not None
            and int(room_row["id"]) == 1
            and levels_row is not None
            and int(levels_row["cnt"]) == 5
        )
    return HealthResponse(status="ok", foreign_keys=fk_enabled, sqlite_ready=ready)


# ---------------------------------------------------------------------------
# Validation & Serialization Helpers
# ---------------------------------------------------------------------------


def validate_display_name(display_name: str) -> str:
    """Trim and validate player display_name (1..24 characters)."""
    if not isinstance(display_name, str):
        raise ValidationError("Tên hiển thị không hợp lệ.")
    trimmed = display_name.strip()
    if not (1 <= len(trimmed) <= 24):
        raise ValidationError("Tên hiển thị phải từ 1 đến 24 ký tự.")
    return trimmed


def validate_seat_role(seat: str) -> SeatRole:
    """Validate seat identifier against ('blind', 'deaf', 'mute')."""
    if seat not in SEAT_ROLES:
        raise ValidationError("Ghế đã chọn không hợp lệ.")
    return cast(SeatRole, seat)


def _row_to_session_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "session_token": str(row["session_token"]),
        "display_name": str(row["display_name"]),
        "seat": cast(SeatRole | None, row["seat"]),
        "is_host": bool(row["is_host"]),
        "last_seen_at": float(row["last_seen_at"]),
        "created_at": float(row["created_at"]),
    }


def _row_to_room_config(row: sqlite3.Row) -> RoomConfig:
    return RoomConfig(
        mode=cast(GameMode, row["mode"]),
        campaign_level=int(row["campaign_level"]),
        random_difficulty=cast(RandomDifficulty, row["random_difficulty"]),
        demo_mode=bool(row["demo_mode"]),
        status=cast(RoomStatus, row["status"]),
        active_match_id=str(row["active_match_id"]) if row["active_match_id"] is not None else None,
        updated_at=float(row["updated_at"]),
    )


def _row_to_match_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "match_id": str(row["match_id"]),
        "mode": cast(GameMode, row["mode"]),
        "campaign_level": int(row["campaign_level"]) if row["campaign_level"] is not None else None,
        "random_difficulty": (
            cast(RandomDifficulty, row["random_difficulty"])
            if row["random_difficulty"] is not None
            else None
        ),
        "demo_mode": bool(row["demo_mode"]),
        "status": cast(MatchStatus, row["status"]),
        "serial_code": str(row["serial_code"]),
        "duration_sec": int(row["duration_sec"]),
        "max_strikes": int(row["max_strikes"]),
        "strikes": int(row["strikes"]),
        "started_at": float(row["started_at"]),
        "ended_at": float(row["ended_at"]) if row["ended_at"] is not None else None,
        "elapsed_sec": float(row["elapsed_sec"]) if row["elapsed_sec"] is not None else None,
        "players": json.loads(row["players_json"]),
        "state": json.loads(row["state_json"]),
    }


# ---------------------------------------------------------------------------
# Stale-Seat (>25s) Auto-Release & Player Sessions
# ---------------------------------------------------------------------------


def release_stale_seats(
    conn: sqlite3.Connection | None = None,
    now: float | None = None,
    timeout_sec: float = STALE_SEAT_TIMEOUT_SEC,
    *,
    db_path: str | Path | None = None,
) -> list[str]:
    """Release any occupied seats whose last_seen_at is strictly older than timeout_sec (>25s)."""
    now_ts = time.time() if now is None else float(now)
    threshold = float(timeout_sec)

    def _release(active_conn: sqlite3.Connection) -> list[str]:
        stale_rows = active_conn.execute(
            """
            SELECT session_token, seat
            FROM player_sessions
            WHERE seat IS NOT NULL AND (? - last_seen_at) > ?
            ORDER BY seat ASC;
            """,
            (now_ts, threshold),
        ).fetchall()
        if not stale_rows:
            return []
        released = [str(r["seat"]) for r in stale_rows if r["seat"] is not None]
        active_conn.execute(
            """
            UPDATE player_sessions
            SET seat = NULL
            WHERE seat IS NOT NULL AND (? - last_seen_at) > ?;
            """,
            (now_ts, threshold),
        )
        return released

    if conn is not None:
        return _release(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _release(active_conn)


cleanup_stale_seats = release_stale_seats


def get_session(
    session_token: str,
    *,
    conn: sqlite3.Connection | None = None,
    now: float | None = None,
    auto_release_stale: bool = True,
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Fetch a session record by token, optionally auto-releasing stale seats first."""
    token = (session_token or "").strip()
    if not token:
        return None

    def _fetch(active_conn: sqlite3.Connection) -> dict[str, Any] | None:
        if auto_release_stale:
            release_stale_seats(active_conn, now=now)
        row = active_conn.execute(
            """
            SELECT session_token, display_name, seat, is_host, last_seen_at, created_at
            FROM player_sessions
            WHERE session_token = ?;
            """,
            (token,),
        ).fetchone()
        return _row_to_session_dict(row) if row is not None else None

    if conn is not None:
        return _fetch(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _fetch(active_conn)


def claim_or_switch_seat(
    display_name: str,
    seat: SeatRole,
    *,
    session_token: str | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Atomically release stale seats, validate input, and claim or switch to an empty seat."""
    trimmed_name = validate_display_name(display_name)
    valid_seat = validate_seat_role(seat)
    now_ts = time.time() if now is None else float(now)
    target = ensure_db(db_path)

    with transaction(target) as conn:
        release_stale_seats(conn, now=now_ts)

        existing_session_row: sqlite3.Row | None = None
        candidate_token = (session_token or "").strip()
        if candidate_token:
            existing_session_row = conn.execute(
                """
                SELECT session_token, display_name, seat, is_host, last_seen_at, created_at
                FROM player_sessions
                WHERE session_token = ?;
                """,
                (candidate_token,),
            ).fetchone()

        occupant_row = conn.execute(
            "SELECT session_token, display_name FROM player_sessions WHERE seat = ?;",
            (valid_seat,),
        ).fetchone()

        if occupant_row is not None:
            if (
                existing_session_row is None
                or str(occupant_row["session_token"]) != str(existing_session_row["session_token"])
            ):
                raise SeatOccupiedError(
                    f"Ghế '{valid_seat}' đang có người ngồi ({occupant_row['display_name']})."
                )

        try:
            if existing_session_row is not None:
                active_token = str(existing_session_row["session_token"])
                conn.execute(
                    """
                    UPDATE player_sessions
                    SET display_name = ?, seat = ?, last_seen_at = ?
                    WHERE session_token = ?;
                    """,
                    (trimmed_name, valid_seat, now_ts, active_token),
                )
            else:
                active_token = secrets.token_urlsafe(24)
                conn.execute(
                    """
                    INSERT INTO player_sessions (
                        session_token, display_name, seat, is_host, last_seen_at, created_at
                    )
                    VALUES (?, ?, ?, 0, ?, ?);
                    """,
                    (active_token, trimmed_name, valid_seat, now_ts, now_ts),
                )
        except sqlite3.IntegrityError as exc:
            raise SeatOccupiedError(f"Ghế '{valid_seat}' đã có người chọn.") from exc

        updated = conn.execute(
            """
            SELECT session_token, display_name, seat, is_host, last_seen_at, created_at
            FROM player_sessions
            WHERE session_token = ?;
            """,
            (active_token,),
        ).fetchone()
        assert updated is not None
        return _row_to_session_dict(updated)


def release_seat(
    session_token: str,
    *,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Release the caller's current seat immediately while keeping the session valid."""
    token = (session_token or "").strip()
    if not token:
        raise SessionNotFoundError("Thiếu mã phiên người chơi.")

    now_ts = time.time() if now is None else float(now)
    target = ensure_db(db_path)

    with transaction(target) as conn:
        release_stale_seats(conn, now=now_ts)
        row = conn.execute(
            "SELECT session_token, seat FROM player_sessions WHERE session_token = ?;",
            (token,),
        ).fetchone()
        if row is None:
            raise SessionNotFoundError("Phiên người chơi không tồn tại hoặc đã bị kết thúc.")

        previous_seat = cast(SeatRole | None, row["seat"])
        conn.execute(
            "UPDATE player_sessions SET seat = NULL, last_seen_at = ? WHERE session_token = ?;",
            (now_ts, token),
        )
        return {
            "session_token": token,
            "previous_seat": previous_seat,
            "released": True,
        }


def heartbeat_session(
    session_token: str,
    *,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Refresh last_seen_at for a valid session after auto-releasing stale (>25s) seats."""
    token = (session_token or "").strip()
    if not token:
        raise SessionNotFoundError("Thiếu mã phiên người chơi.")

    now_ts = time.time() if now is None else float(now)
    target = ensure_db(db_path)

    with transaction(target) as conn:
        release_stale_seats(conn, now=now_ts)
        row = conn.execute(
            """
            SELECT session_token, display_name, seat, is_host, last_seen_at, created_at
            FROM player_sessions
            WHERE session_token = ?;
            """,
            (token,),
        ).fetchone()
        if row is None:
            raise SessionNotFoundError("Phiên người chơi không tồn tại hoặc đã hết hạn.")

        conn.execute(
            "UPDATE player_sessions SET last_seen_at = ? WHERE session_token = ?;",
            (now_ts, token),
        )
        refreshed = conn.execute(
            """
            SELECT session_token, display_name, seat, is_host, last_seen_at, created_at
            FROM player_sessions
            WHERE session_token = ?;
            """,
            (token,),
        ).fetchone()
        assert refreshed is not None
        return _row_to_session_dict(refreshed)


def get_seats_map(
    *,
    viewer_token: str | None = None,
    conn: sqlite3.Connection | None = None,
    now: float | None = None,
    auto_release_stale: bool = True,
    db_path: str | Path | None = None,
) -> dict[SeatRole, SeatOccupant]:
    """Return occupancy map for blind, deaf, and mute seats."""
    caller_token = (viewer_token or "").strip() or None

    def _query(active_conn: sqlite3.Connection) -> dict[SeatRole, SeatOccupant]:
        if auto_release_stale:
            release_stale_seats(active_conn, now=now)
        rows = active_conn.execute(
            """
            SELECT session_token, display_name, seat, is_host, last_seen_at
            FROM player_sessions
            WHERE seat IS NOT NULL;
            """
        ).fetchall()
        by_seat: dict[str, sqlite3.Row] = {
            str(r["seat"]): r for r in rows if r["seat"] is not None
        }
        result: dict[SeatRole, SeatOccupant] = {}
        for role in SEAT_ROLES:
            occ = by_seat.get(role)
            if occ is None:
                result[role] = SeatOccupant(
                    seat=role,
                    occupied=False,
                    display_name=None,
                    is_host=False,
                    is_self=False,
                    last_seen_at=None,
                )
            else:
                result[role] = SeatOccupant(
                    seat=role,
                    occupied=True,
                    display_name=str(occ["display_name"]),
                    is_host=bool(occ["is_host"]),
                    is_self=bool(
                        caller_token is not None and str(occ["session_token"]) == caller_token
                    ),
                    last_seen_at=float(occ["last_seen_at"]),
                )
        return result

    if conn is not None:
        return _query(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _query(active_conn)


def get_seated_players(
    *,
    conn: sqlite3.Connection | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, str]:
    """Return {seat_role: display_name} for all currently occupied seats."""
    seats = get_seats_map(conn=conn, now=now, auto_release_stale=True, db_path=db_path)
    return {
        role: occupant.display_name
        for role, occupant in seats.items()
        if occupant.occupied and occupant.display_name is not None
    }


# ---------------------------------------------------------------------------
# Host Controls & Singleton Room State
# ---------------------------------------------------------------------------


def unlock_host_session(
    *,
    session_token: str | None = None,
    display_name: str = "Chủ Phòng",
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Grant is_host=1 to an existing session or create a new Host session if unseated."""
    now_ts = time.time() if now is None else float(now)
    fallback_name = validate_display_name(display_name)
    candidate_token = (session_token or "").strip()
    target = ensure_db(db_path)

    with transaction(target) as conn:
        release_stale_seats(conn, now=now_ts)
        row: sqlite3.Row | None = None
        if candidate_token:
            row = conn.execute(
                "SELECT session_token FROM player_sessions WHERE session_token = ?;",
                (candidate_token,),
            ).fetchone()

        if row is not None:
            active_token = str(row["session_token"])
            conn.execute(
                "UPDATE player_sessions SET is_host = 1, last_seen_at = ? WHERE session_token = ?;",
                (now_ts, active_token),
            )
        else:
            active_token = secrets.token_urlsafe(24)
            conn.execute(
                """
                INSERT INTO player_sessions (
                    session_token, display_name, seat, is_host, last_seen_at, created_at
                )
                VALUES (?, ?, NULL, 1, ?, ?);
                """,
                (active_token, fallback_name, now_ts, now_ts),
            )

        updated = conn.execute(
            """
            SELECT session_token, display_name, seat, is_host, last_seen_at, created_at
            FROM player_sessions
            WHERE session_token = ?;
            """,
            (active_token,),
        ).fetchone()
        assert updated is not None
        return _row_to_session_dict(updated)


def kick_seat(
    seat: SeatRole,
    *,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Kick occupant from a seat and terminate their session row."""
    valid_seat = validate_seat_role(seat)
    now_ts = time.time() if now is None else float(now)
    target = ensure_db(db_path)

    with transaction(target) as conn:
        release_stale_seats(conn, now=now_ts)
        row = conn.execute(
            "SELECT session_token, display_name FROM player_sessions WHERE seat = ?;",
            (valid_seat,),
        ).fetchone()
        if row is None:
            raise SeatEmptyError(f"Ghế '{valid_seat}' hiện đang trống.")

        kicked_token = str(row["session_token"])
        kicked_name = str(row["display_name"])
        conn.execute(
            "DELETE FROM player_sessions WHERE session_token = ?;",
            (kicked_token,),
        )
        return {
            "kicked_seat": valid_seat,
            "kicked_name": kicked_name,
            "kicked_token": kicked_token,
        }


def get_room_config(
    *,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> RoomConfig:
    """Fetch singleton room_state configuration (id=1)."""

    def _fetch(active_conn: sqlite3.Connection) -> RoomConfig:
        row = active_conn.execute(
            """
            SELECT id, mode, campaign_level, random_difficulty, demo_mode, status, active_match_id, updated_at
            FROM room_state
            WHERE id = 1;
            """
        ).fetchone()
        if row is None:
            _init_schema_on_conn(active_conn, time.time())
            row = active_conn.execute(
                """
                SELECT id, mode, campaign_level, random_difficulty, demo_mode, status, active_match_id, updated_at
                FROM room_state
                WHERE id = 1;
                """
            ).fetchone()
        assert row is not None
        return _row_to_room_config(row)

    if conn is not None:
        return _fetch(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _fetch(active_conn)


def is_campaign_level_unlocked(
    level: int,
    *,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> bool:
    """Return True when the given Campaign level (1..5) is unlocked in SQLite."""
    if not (1 <= int(level) <= 5):
        return False

    def _check(active_conn: sqlite3.Connection) -> bool:
        row = active_conn.execute(
            "SELECT unlocked FROM campaign_progress WHERE level = ?;",
            (int(level),),
        ).fetchone()
        return bool(row is not None and int(row["unlocked"]) == 1)

    if conn is not None:
        return _check(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _check(active_conn)


def get_unlocked_levels(
    *,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> list[int]:
    """Return sorted list of unlocked Campaign levels (1..5)."""

    def _fetch(active_conn: sqlite3.Connection) -> list[int]:
        rows = active_conn.execute(
            "SELECT level FROM campaign_progress WHERE unlocked = 1 ORDER BY level ASC;"
        ).fetchall()
        levels = [int(r["level"]) for r in rows]
        return levels or [1]

    if conn is not None:
        return _fetch(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _fetch(active_conn)


def update_room_config(
    *,
    mode: GameMode | None = None,
    campaign_level: int | None = None,
    random_difficulty: RandomDifficulty | None = None,
    demo_mode: bool | None = None,
    status: RoomStatus | None = None,
    active_match_id: Any = _UNSET,
    now: float | None = None,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> RoomConfig:
    """Update singleton room_state configuration, verifying Campaign level unlock status."""
    now_ts = time.time() if now is None else float(now)

    def _update(active_conn: sqlite3.Connection) -> RoomConfig:
        current = get_room_config(conn=active_conn)
        next_mode: GameMode = mode if mode is not None else current.mode
        next_level: int = campaign_level if campaign_level is not None else current.campaign_level
        next_diff: RandomDifficulty = (
            random_difficulty if random_difficulty is not None else current.random_difficulty
        )
        next_demo: int = int(demo_mode if demo_mode is not None else current.demo_mode)
        next_status: RoomStatus = status if status is not None else current.status
        next_match_id: str | None = (
            current.active_match_id if active_match_id is _UNSET else active_match_id
        )

        if next_mode not in ("campaign", "random"):
            raise ValidationError("Chế độ chơi không hợp lệ.")
        if not (1 <= int(next_level) <= 5):
            raise ValidationError("Màn Chiến dịch phải từ 1 đến 5.")
        if next_diff not in ("easy", "medium", "chaos"):
            raise ValidationError("Độ khó Ngẫu nhiên không hợp lệ.")

        if campaign_level is not None or (mode == "campaign" and next_mode == "campaign"):
            if not is_campaign_level_unlocked(next_level, conn=active_conn):
                raise LevelLockedError(f"Màn {next_level} chưa được mở khóa.")

        active_conn.execute(
            """
            UPDATE room_state
            SET mode = ?,
                campaign_level = ?,
                random_difficulty = ?,
                demo_mode = ?,
                status = ?,
                active_match_id = ?,
                updated_at = ?
            WHERE id = 1;
            """,
            (
                next_mode,
                int(next_level),
                next_diff,
                next_demo,
                next_status,
                next_match_id,
                now_ts,
            ),
        )
        return get_room_config(conn=active_conn)

    if conn is not None:
        return _update(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _update(active_conn)


def reset_room_to_lobby(
    *,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> RoomConfig:
    """Reset room_state back to lobby and detach any active match."""
    return update_room_config(
        status="lobby",
        active_match_id=None,
        now=now,
        db_path=db_path,
    )


# ---------------------------------------------------------------------------
# Match Lifecycle, Campaign Unlocking & Achievements
# ---------------------------------------------------------------------------


def create_match(
    *,
    match_id: str,
    mode: GameMode,
    campaign_level: int | None,
    random_difficulty: RandomDifficulty | None,
    demo_mode: bool,
    serial_code: str,
    duration_sec: int,
    max_strikes: int,
    players: dict[str, str],
    state: dict[str, Any],
    started_at: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Persist a newly generated solvable match and switch room_state to 'playing'."""
    start_ts = time.time() if started_at is None else float(started_at)
    target = ensure_db(db_path)

    with transaction(target) as conn:
        if mode == "campaign":
            if campaign_level is None or not (1 <= int(campaign_level) <= 5):
                raise ValidationError("Thiếu thông tin màn Chiến dịch hợp lệ.")
            if not is_campaign_level_unlocked(campaign_level, conn=conn):
                raise LevelLockedError(f"Màn {campaign_level} chưa được mở khóa.")
        elif mode == "random":
            if random_difficulty not in ("easy", "medium", "chaos"):
                raise ValidationError("Thiếu độ khó Ngẫu nhiên hợp lệ.")
        else:
            raise ValidationError("Chế độ chơi không hợp lệ.")

        players_json = json.dumps(players, ensure_ascii=False)
        state_json = json.dumps(state, ensure_ascii=False)

        conn.execute(
            """
            INSERT INTO matches (
                match_id, mode, campaign_level, random_difficulty, demo_mode,
                status, serial_code, duration_sec, max_strikes, strikes,
                started_at, ended_at, elapsed_sec, players_json, state_json
            )
            VALUES (?, ?, ?, ?, ?, 'playing', ?, ?, ?, 0, ?, NULL, NULL, ?, ?);
            """,
            (
                match_id,
                mode,
                int(campaign_level) if campaign_level is not None else None,
                random_difficulty,
                int(bool(demo_mode)),
                serial_code,
                int(duration_sec),
                int(max_strikes),
                start_ts,
                players_json,
                state_json,
            ),
        )

        current_room = get_room_config(conn=conn)
        conn.execute(
            """
            UPDATE room_state
            SET mode = ?,
                campaign_level = ?,
                random_difficulty = ?,
                demo_mode = ?,
                status = 'playing',
                active_match_id = ?,
                updated_at = ?
            WHERE id = 1;
            """,
            (
                mode,
                int(campaign_level) if campaign_level is not None else current_room.campaign_level,
                random_difficulty if random_difficulty is not None else current_room.random_difficulty,
                int(bool(demo_mode)),
                match_id,
                start_ts,
            ),
        )

        row = conn.execute(
            "SELECT * FROM matches WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        assert row is not None
        return _row_to_match_dict(row)


def get_match(
    match_id: str,
    *,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Fetch a match record by match_id with decoded JSON state and players."""

    def _fetch(active_conn: sqlite3.Connection) -> dict[str, Any] | None:
        row = active_conn.execute(
            "SELECT * FROM matches WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        return _row_to_match_dict(row) if row is not None else None

    if conn is not None:
        return _fetch(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _fetch(active_conn)


def get_active_match(
    *,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Fetch the match currently referenced by room_state.active_match_id, if any."""

    def _fetch(active_conn: sqlite3.Connection) -> dict[str, Any] | None:
        room = get_room_config(conn=active_conn)
        if not room.active_match_id:
            return None
        return get_match(room.active_match_id, conn=active_conn)

    if conn is not None:
        return _fetch(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _fetch(active_conn)


def update_match_state(
    match_id: str,
    *,
    strikes: int | None = None,
    state: dict[str, Any] | None = None,
    status: MatchStatus | None = None,
    ended_at: float | None = None,
    elapsed_sec: float | None = None,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Update mutable fields of an active match in SQLite."""

    def _update(active_conn: sqlite3.Connection) -> dict[str, Any]:
        existing = active_conn.execute(
            "SELECT * FROM matches WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        if existing is None:
            raise MatchNotFoundError(f"Không tìm thấy trận đấu '{match_id}'.")

        next_strikes = int(existing["strikes"]) if strikes is None else int(strikes)
        next_state_json = (
            str(existing["state_json"])
            if state is None
            else json.dumps(state, ensure_ascii=False)
        )
        next_status = str(existing["status"]) if status is None else status
        next_ended_at = existing["ended_at"] if ended_at is None else float(ended_at)
        next_elapsed_sec = existing["elapsed_sec"] if elapsed_sec is None else float(elapsed_sec)

        active_conn.execute(
            """
            UPDATE matches
            SET strikes = ?,
                state_json = ?,
                status = ?,
                ended_at = ?,
                elapsed_sec = ?
            WHERE match_id = ?;
            """,
            (
                next_strikes,
                next_state_json,
                next_status,
                next_ended_at,
                next_elapsed_sec,
                match_id,
            ),
        )

        if status is not None:
            active_conn.execute(
                """
                UPDATE room_state
                SET status = ?, updated_at = ?
                WHERE id = 1 AND active_match_id = ?;
                """,
                (next_status, float(ended_at or time.time()), match_id),
            )

        refreshed = active_conn.execute(
            "SELECT * FROM matches WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        assert refreshed is not None
        return _row_to_match_dict(refreshed)

    if conn is not None:
        return _update(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _update(active_conn)


def finalize_match(
    match_id: str,
    *,
    outcome: MatchOutcome,
    strikes: int,
    state: dict[str, Any] | None = None,
    finished_at: float | None = None,
    conn: sqlite3.Connection | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Atomically record win/loss, persist match_history, and unlock Campaign level k+1 on win."""
    if outcome not in ("won", "lost"):
        raise ValidationError("Kết quả trận đấu không hợp lệ.")
    finish_ts = time.time() if finished_at is None else float(finished_at)

    def _finalize(active_conn: sqlite3.Connection) -> dict[str, Any]:
        row = active_conn.execute(
            "SELECT * FROM matches WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        if row is None:
            raise MatchNotFoundError(f"Không tìm thấy trận đấu '{match_id}'.")

        existing_history = active_conn.execute(
            "SELECT id FROM match_history WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        if row["status"] in ("won", "lost") and existing_history is not None:
            parsed = _row_to_match_dict(row)
            parsed["unlocked_next_level"] = parsed.get("state", {}).get("unlocked_next_level")
            return parsed

        duration_sec = int(row["duration_sec"])
        started_at = float(row["started_at"])
        raw_elapsed = max(0.0, finish_ts - started_at)
        elapsed_sec = round(min(float(duration_sec), raw_elapsed), 3)
        remaining_sec = round(max(0.0, float(duration_sec) - elapsed_sec), 3)
        final_strikes = max(0, int(strikes))
        max_strikes = int(row["max_strikes"])
        mode = cast(GameMode, row["mode"])
        campaign_level = int(row["campaign_level"]) if row["campaign_level"] is not None else None
        random_difficulty = (
            str(row["random_difficulty"]) if row["random_difficulty"] is not None else "easy"
        )
        demo_mode = int(row["demo_mode"])
        players_json = str(row["players_json"])

        unlocked_next_level: int | None = None
        if outcome == "won" and mode == "campaign" and campaign_level is not None:
            prog_row = active_conn.execute(
                "SELECT best_time_sec, wins_count FROM campaign_progress WHERE level = ?;",
                (campaign_level,),
            ).fetchone()
            prev_best = (
                float(prog_row["best_time_sec"])
                if prog_row is not None and prog_row["best_time_sec"] is not None
                else None
            )
            is_new_best = prev_best is None or elapsed_sec < prev_best
            if is_new_best:
                active_conn.execute(
                    """
                    UPDATE campaign_progress
                    SET unlocked = 1,
                        best_time_sec = ?,
                        best_team_json = ?,
                        wins_count = wins_count + 1,
                        updated_at = ?
                    WHERE level = ?;
                    """,
                    (elapsed_sec, players_json, finish_ts, campaign_level),
                )
            else:
                active_conn.execute(
                    """
                    UPDATE campaign_progress
                    SET unlocked = 1,
                        wins_count = wins_count + 1,
                        updated_at = ?
                    WHERE level = ?;
                    """,
                    (finish_ts, campaign_level),
                )

            if campaign_level < 5:
                next_level = campaign_level + 1
                next_row = active_conn.execute(
                    "SELECT unlocked FROM campaign_progress WHERE level = ?;",
                    (next_level,),
                ).fetchone()
                was_locked = bool(next_row is not None and int(next_row["unlocked"]) == 0)
                active_conn.execute(
                    """
                    UPDATE campaign_progress
                    SET unlocked = 1, updated_at = ?
                    WHERE level = ?;
                    """,
                    (finish_ts, next_level),
                )
                if was_locked:
                    unlocked_next_level = next_level

        state_obj: dict[str, Any] = (
            json.loads(str(row["state_json"])) if state is None else dict(state)
        )
        if unlocked_next_level is not None:
            state_obj["unlocked_next_level"] = unlocked_next_level
        next_state_json = json.dumps(state_obj, ensure_ascii=False)

        active_conn.execute(
            """
            UPDATE matches
            SET status = ?,
                strikes = ?,
                ended_at = ?,
                elapsed_sec = ?,
                state_json = ?
            WHERE match_id = ?;
            """,
            (outcome, final_strikes, finish_ts, elapsed_sec, next_state_json, match_id),
        )

        active_conn.execute(
            """
            UPDATE room_state
            SET status = ?, updated_at = ?
            WHERE id = 1 AND active_match_id = ?;
            """,
            (outcome, finish_ts, match_id),
        )

        level_or_difficulty = (
            str(campaign_level) if mode == "campaign" and campaign_level is not None else random_difficulty
        )
        active_conn.execute(
            """
            INSERT OR IGNORE INTO match_history (
                match_id, mode, level_or_difficulty, outcome, elapsed_sec,
                remaining_sec, strikes, max_strikes, demo_mode, players_json, finished_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
            """,
            (
                match_id,
                mode,
                level_or_difficulty,
                outcome,
                elapsed_sec,
                remaining_sec,
                final_strikes,
                max_strikes,
                demo_mode,
                players_json,
                finish_ts,
            ),
        )

        updated_row = active_conn.execute(
            "SELECT * FROM matches WHERE match_id = ?;",
            (match_id,),
        ).fetchone()
        assert updated_row is not None
        result = _row_to_match_dict(updated_row)
        result["remaining_sec"] = remaining_sec
        result["unlocked_next_level"] = unlocked_next_level
        return result

    if conn is not None:
        return _finalize(conn)

    target = ensure_db(db_path)
    with transaction(target) as active_conn:
        return _finalize(active_conn)


def get_achievements(
    *,
    leaderboard_limit: int = 20,
    history_limit: int = 50,
    db_path: str | Path | None = None,
) -> AchievementsResponse:
    """Load persisted Campaign unlock progress, best records, leaderboard, and match history."""
    target = ensure_db(db_path)
    with transaction(target) as conn:
        progress_rows = conn.execute(
            """
            SELECT level, unlocked, best_time_sec, best_team_json, wins_count, updated_at
            FROM campaign_progress
            ORDER BY level ASC;
            """
        ).fetchall()

        campaign_items: list[CampaignLevelProgress] = []
        unlocked_levels: list[int] = []
        for r in progress_rows:
            lvl = int(r["level"])
            is_unlocked = bool(r["unlocked"])
            if is_unlocked:
                unlocked_levels.append(lvl)
            preset = CAMPAIGN_PRESETS.get(lvl)
            best_team = (
                cast(dict[str, str], json.loads(str(r["best_team_json"])))
                if r["best_team_json"] is not None
                else None
            )
            campaign_items.append(
                CampaignLevelProgress(
                    level=lvl,
                    title_vi=preset.title_vi if preset is not None else f"Màn {lvl}",
                    unlocked=is_unlocked,
                    best_time_sec=(
                        float(r["best_time_sec"]) if r["best_time_sec"] is not None else None
                    ),
                    best_team=best_team,
                    wins_count=int(r["wins_count"]),
                    updated_at=float(r["updated_at"]),
                )
            )

        leaderboard_rows = conn.execute(
            """
            SELECT match_id, mode, level_or_difficulty, elapsed_sec, remaining_sec,
                   strikes, max_strikes, demo_mode, players_json, finished_at
            FROM match_history
            WHERE outcome = 'won'
            ORDER BY elapsed_sec ASC, strikes ASC, finished_at ASC
            LIMIT ?;
            """,
            (int(leaderboard_limit),),
        ).fetchall()

        leaderboard: list[LeaderboardEntry] = [
            LeaderboardEntry(
                rank=idx,
                match_id=str(r["match_id"]),
                mode=cast(GameMode, r["mode"]),
                level_or_difficulty=str(r["level_or_difficulty"]),
                elapsed_sec=float(r["elapsed_sec"]),
                remaining_sec=float(r["remaining_sec"]),
                strikes=int(r["strikes"]),
                max_strikes=int(r["max_strikes"]),
                demo_mode=bool(r["demo_mode"]),
                players=cast(dict[str, str], json.loads(str(r["players_json"]))),
                finished_at=float(r["finished_at"]),
            )
            for idx, r in enumerate(leaderboard_rows, start=1)
        ]

        history_rows = conn.execute(
            """
            SELECT id, match_id, mode, level_or_difficulty, outcome, elapsed_sec,
                   remaining_sec, strikes, max_strikes, demo_mode, players_json, finished_at
            FROM match_history
            ORDER BY finished_at DESC, id DESC
            LIMIT ?;
            """,
            (int(history_limit),),
        ).fetchall()

        history: list[MatchHistoryItem] = [
            MatchHistoryItem(
                id=int(r["id"]),
                match_id=str(r["match_id"]),
                mode=cast(GameMode, r["mode"]),
                level_or_difficulty=str(r["level_or_difficulty"]),
                outcome=cast(MatchOutcome, r["outcome"]),
                elapsed_sec=float(r["elapsed_sec"]),
                remaining_sec=float(r["remaining_sec"]),
                strikes=int(r["strikes"]),
                max_strikes=int(r["max_strikes"]),
                demo_mode=bool(r["demo_mode"]),
                players=cast(dict[str, str], json.loads(str(r["players_json"]))),
                finished_at=float(r["finished_at"]),
            )
            for r in history_rows
        ]

        return AchievementsResponse(
            campaign_progress=campaign_items,
            unlocked_levels=unlocked_levels or [1],
            leaderboard=leaderboard,
            match_history=history,
        )
