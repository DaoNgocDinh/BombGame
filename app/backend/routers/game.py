"""Gameplay defusal actions, Chaos hazard recovery, match lifecycle persistence, and achievements."""

from __future__ import annotations

import inspect
import json
import time
from typing import Any

from fastapi import APIRouter, Header, HTTPException, status

from .. import chaos_engine, db, puzzle_engine, rbac
from ..schemas import (
    AchievementsResponse,
    CampaignLevelProgress,
    ChaosActionResponse,
    LeaderboardEntry,
    MatchHistoryItem,
    ModuleActionRequest,
    ModuleActionResponse,
    SeatRole,
)

router = APIRouter(tags=["game"])


def _normalize_token(raw_token: str | None) -> str | None:
    if raw_token is None:
        return None
    cleaned = raw_token.strip()
    return cleaned if cleaned else None


def _require_effective_role(
    allowed_role: SeatRole,
    x_session_token: str | None,
    x_demo_role: str | None,
    *,
    now: float,
) -> rbac.ActorContext:
    """Enforce asymmetric role guard (returning 403 for unauthorized or wrong-role callers)."""
    token = _normalize_token(x_session_token)
    demo_role = _normalize_token(x_demo_role)
    if token is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Chỉ vai trò {allowed_role} mới được phép thực hiện thao tác này.",
        )
    try:
        actor = rbac.enforce_role(
            token,
            (allowed_role,),
            demo_role=demo_role,
            now=now,
        )
    except rbac.SessionUnauthorizedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Chỉ vai trò {allowed_role} mới được phép thực hiện thao tác này.",
        ) from exc

    if actor.effective_role != allowed_role:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Chỉ vai trò {allowed_role} mới được phép thực hiện thao tác này.",
        )
    return actor


def _extract_state_dict(match: dict[str, Any]) -> dict[str, Any]:
    state = match.get("state")
    if isinstance(state, dict):
        return state
    raw = match.get("state_json")
    if isinstance(raw, str) and raw:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            match["state"] = parsed
            return parsed
    fresh: dict[str, Any] = {}
    match["state"] = fresh
    return fresh


def _extract_players_dict(match: dict[str, Any]) -> dict[str, str]:
    players = match.get("players")
    if isinstance(players, dict):
        return {str(k): str(v) for k, v in players.items()}
    raw = match.get("players_json")
    if isinstance(raw, str) and raw:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return {str(k): str(v) for k, v in parsed.items()}
    return {}


def _snapshot_match(match: dict[str, Any]) -> tuple[Any, int, Any, str]:
    state_dict = _extract_state_dict(match)
    return (
        match.get("status"),
        int(match.get("strikes", 0)),
        match.get("ended_at"),
        json.dumps(state_dict, sort_keys=True, ensure_ascii=False),
    )


def _load_current_match() -> dict[str, Any] | None:
    """Load active match or most recent un-reset room match from SQLite."""
    match = db.get_active_match()
    if match is not None:
        return match
    room = db.get_room_config()
    if room.active_match_id:
        return db.get_match(room.active_match_id)
    return None


def _apply_tick_in_memory(match: dict[str, Any], *, now: float) -> dict[str, Any]:
    """Advance countdown expiration and scheduled Chaos events in memory."""
    tick_result = puzzle_engine.evaluate_match_tick(match, now=now)
    if (
        isinstance(tick_result, dict)
        and "match_id" in tick_result
        and ("state" in tick_result or "serial_code" in tick_result)
    ):
        return tick_result
    return match


def _persist_playing_match(
    match_id: str,
    *,
    strikes: int,
    state_dict: dict[str, Any],
    now: float,
) -> None:
    sig = inspect.signature(db.update_match_state)
    kwargs: dict[str, Any] = {}
    candidate_values: dict[str, Any] = {
        "strikes": strikes,
        "state": state_dict,
        "status": "playing",
        "now": now,
    }
    for name in sig.parameters:
        if name == "match_id":
            continue
        if name in candidate_values:
            kwargs[name] = candidate_values[name]
    db.update_match_state(match_id, **kwargs)


def _try_db_finalize_helper(
    *,
    match_id: str,
    outcome: str,
    strikes: int,
    state_dict: dict[str, Any],
    finished_at: float,
    elapsed_sec: float,
    remaining_sec: float,
    players: dict[str, str],
) -> None:
    for helper_name in ("finalize_match", "complete_match", "finish_match"):
        helper = getattr(db, helper_name, None)
        if not callable(helper):
            continue
        sig = inspect.signature(helper)
        available: dict[str, Any] = {
            "match_id": match_id,
            "outcome": outcome,
            "status": outcome,
            "strikes": strikes,
            "state": state_dict,
            "ended_at": finished_at,
            "finished_at": finished_at,
            "now": finished_at,
            "elapsed_sec": elapsed_sec,
            "remaining_sec": remaining_sec,
            "players": players,
        }
        pos_args: list[Any] = []
        kw_args: dict[str, Any] = {}
        can_invoke = True
        for param_name, param in sig.parameters.items():
            if param.kind == inspect.Parameter.POSITIONAL_ONLY:
                if param_name in available:
                    pos_args.append(available[param_name])
                elif param.default is inspect.Parameter.empty:
                    can_invoke = False
                    break
            elif param.kind in (
                inspect.Parameter.POSITIONAL_OR_KEYWORD,
                inspect.Parameter.KEYWORD_ONLY,
            ):
                if param_name in available:
                    kw_args[param_name] = available[param_name]
                elif param.default is inspect.Parameter.empty:
                    can_invoke = False
                    break
        if can_invoke:
            helper(*pos_args, **kw_args)
            return


def _ensure_finalized_in_sqlite(
    match: dict[str, Any],
    *,
    outcome: str,
    strikes: int,
    state_dict: dict[str, Any],
    finished_at: float,
    elapsed_sec: float,
    remaining_sec: float,
    players: dict[str, str],
) -> None:
    """Idempotently ensure matches, room_state, match_history, and campaign_progress are updated."""
    match_id = str(match["match_id"])
    mode = str(match["mode"])
    campaign_level = match.get("campaign_level")
    random_difficulty = match.get("random_difficulty")
    max_strikes = int(match["max_strikes"])
    demo_mode_int = 1 if bool(match.get("demo_mode", False)) else 0
    state_json = json.dumps(state_dict, ensure_ascii=False)
    players_json = json.dumps(players, ensure_ascii=False)

    if mode == "campaign":
        level_or_difficulty = str(int(campaign_level or 1))
    else:
        level_or_difficulty = str(random_difficulty or "easy")

    with db.transaction() as conn:
        conn.execute(
            """
            UPDATE matches
            SET status = ?, strikes = ?, ended_at = ?, elapsed_sec = ?, state_json = ?
            WHERE match_id = ?
            """,
            (
                outcome,
                strikes,
                finished_at,
                round(elapsed_sec, 3),
                state_json,
                match_id,
            ),
        )
        conn.execute(
            """
            UPDATE room_state
            SET status = ?, updated_at = ?
            WHERE id = 1
            """,
            (outcome, finished_at),
        )

        existing_history = conn.execute(
            "SELECT id FROM match_history WHERE match_id = ?",
            (match_id,),
        ).fetchone()

        if existing_history is None:
            conn.execute(
                """
                INSERT INTO match_history (
                    match_id,
                    mode,
                    level_or_difficulty,
                    outcome,
                    elapsed_sec,
                    remaining_sec,
                    strikes,
                    max_strikes,
                    demo_mode,
                    players_json,
                    finished_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    match_id,
                    mode,
                    level_or_difficulty,
                    outcome,
                    round(max(0.0, elapsed_sec), 3),
                    round(max(0.0, remaining_sec), 3),
                    max(0, strikes),
                    max_strikes,
                    demo_mode_int,
                    players_json,
                    finished_at,
                ),
            )

            if outcome == "won" and mode == "campaign" and campaign_level is not None:
                lvl = int(campaign_level)
                prog_row = conn.execute(
                    "SELECT best_time_sec, best_team_json, wins_count FROM campaign_progress WHERE level = ?",
                    (lvl,),
                ).fetchone()
                rounded_elapsed = round(max(0.0, elapsed_sec), 3)
                if prog_row is not None:
                    prev_best = prog_row["best_time_sec"]
                    if prev_best is None or rounded_elapsed < float(prev_best):
                        new_best = rounded_elapsed
                        new_team = players_json
                    else:
                        new_best = float(prev_best)
                        new_team = prog_row["best_team_json"]
                    new_wins = int(prog_row["wins_count"]) + 1
                    conn.execute(
                        """
                        UPDATE campaign_progress
                        SET unlocked = 1,
                            best_time_sec = ?,
                            best_team_json = ?,
                            wins_count = ?,
                            updated_at = ?
                        WHERE level = ?
                        """,
                        (new_best, new_team, new_wins, finished_at, lvl),
                    )

        if outcome == "won" and mode == "campaign" and campaign_level is not None:
            lvl = int(campaign_level)
            if 1 <= lvl < 5:
                conn.execute(
                    """
                    UPDATE campaign_progress
                    SET unlocked = 1, updated_at = ?
                    WHERE level = ? AND unlocked = 0
                    """,
                    (finished_at, lvl + 1),
                )


def persist_match_after_mutation(
    match: dict[str, Any],
    *,
    prev_snapshot: tuple[Any, int, Any, str] | None,
    now: float,
) -> int | None:
    """Persist in-progress match state or finalize win/loss in SQLite; return unlocked level k+1 on win."""
    curr_snapshot = _snapshot_match(match)
    if prev_snapshot is not None and curr_snapshot == prev_snapshot:
        return None

    match_id = str(match["match_id"])
    match_status = str(match.get("status", "playing"))
    strikes = max(0, int(match.get("strikes", 0)))
    state_dict = _extract_state_dict(match)

    if match_status == "playing":
        _persist_playing_match(
            match_id,
            strikes=strikes,
            state_dict=state_dict,
            now=now,
        )
        return None

    started_at = float(match["started_at"])
    duration_sec = int(match["duration_sec"])
    finished_at = float(match.get("ended_at") or now)
    raw_elapsed = match.get("elapsed_sec")
    if raw_elapsed is not None:
        elapsed_sec = min(float(duration_sec), max(0.0, float(raw_elapsed)))
    else:
        elapsed_sec = min(float(duration_sec), max(0.0, finished_at - started_at))
    remaining_sec = max(0.0, float(duration_sec) - elapsed_sec)

    match["ended_at"] = finished_at
    match["elapsed_sec"] = elapsed_sec

    unlocked_next_level: int | None = None
    mode = str(match.get("mode", "campaign"))
    campaign_level = match.get("campaign_level")
    if match_status == "won" and mode == "campaign" and campaign_level is not None:
        lvl = int(campaign_level)
        if 1 <= lvl < 5:
            unlocked_next_level = lvl + 1
            state_dict.setdefault("unlocked_next_level", unlocked_next_level)

    players = _extract_players_dict(match)

    _try_db_finalize_helper(
        match_id=match_id,
        outcome=match_status,
        strikes=strikes,
        state_dict=state_dict,
        finished_at=finished_at,
        elapsed_sec=elapsed_sec,
        remaining_sec=remaining_sec,
        players=players,
    )
    _ensure_finalized_in_sqlite(
        match,
        outcome=match_status,
        strikes=strikes,
        state_dict=state_dict,
        finished_at=finished_at,
        elapsed_sec=elapsed_sec,
        remaining_sec=remaining_sec,
        players=players,
    )
    return unlocked_next_level


def sync_active_match_tick(*, now: float | None = None) -> dict[str, Any] | None:
    """Load current room match, evaluate time/chaos tick if playing, and persist transitions."""
    ts = time.time() if now is None else now
    match = _load_current_match()
    if match is None:
        return None
    if match.get("status") == "playing":
        prev = _snapshot_match(match)
        match = _apply_tick_in_memory(match, now=ts)
        persist_match_after_mutation(match, prev_snapshot=prev, now=ts)
    return match


def _query_achievements_fallback() -> AchievementsResponse:
    """Query 5-level Campaign progress, leaderboard, and match history directly from SQLite."""
    with db.transaction() as conn:
        prog_rows = conn.execute(
            """
            SELECT level, unlocked, best_time_sec, best_team_json, wins_count, updated_at
            FROM campaign_progress
            ORDER BY level ASC
            """
        ).fetchall()
        history_rows = conn.execute(
            """
            SELECT id, match_id, mode, level_or_difficulty, outcome, elapsed_sec,
                   remaining_sec, strikes, max_strikes, demo_mode, players_json, finished_at
            FROM match_history
            ORDER BY finished_at DESC, id DESC
            LIMIT 50
            """
        ).fetchall()
        leader_rows = conn.execute(
            """
            SELECT match_id, mode, level_or_difficulty, elapsed_sec, remaining_sec,
                   strikes, max_strikes, demo_mode, players_json, finished_at
            FROM match_history
            WHERE outcome = 'won'
            ORDER BY elapsed_sec ASC, strikes ASC, finished_at ASC
            LIMIT 20
            """
        ).fetchall()

    campaign_progress: list[CampaignLevelProgress] = []
    unlocked_levels: list[int] = []
    for row in prog_rows:
        lvl = int(row["level"])
        is_unlocked = bool(row["unlocked"])
        if is_unlocked:
            unlocked_levels.append(lvl)
        preset = puzzle_engine.get_match_preset("campaign", campaign_level=lvl)
        raw_team = row["best_team_json"]
        best_team = json.loads(raw_team) if isinstance(raw_team, str) and raw_team else None
        campaign_progress.append(
            CampaignLevelProgress(
                level=lvl,
                title_vi=preset.title_vi,
                unlocked=is_unlocked,
                best_time_sec=float(row["best_time_sec"])
                if row["best_time_sec"] is not None
                else None,
                best_team=best_team,
                wins_count=int(row["wins_count"]),
                updated_at=float(row["updated_at"]),
            )
        )

    leaderboard: list[LeaderboardEntry] = []
    for idx, row in enumerate(leader_rows, start=1):
        raw_players = row["players_json"]
        players = json.loads(raw_players) if isinstance(raw_players, str) and raw_players else {}
        leaderboard.append(
            LeaderboardEntry(
                rank=idx,
                match_id=str(row["match_id"]),
                mode=row["mode"],
                level_or_difficulty=str(row["level_or_difficulty"]),
                elapsed_sec=float(row["elapsed_sec"]),
                remaining_sec=float(row["remaining_sec"]),
                strikes=int(row["strikes"]),
                max_strikes=int(row["max_strikes"]),
                demo_mode=bool(row["demo_mode"]),
                players=players,
                finished_at=float(row["finished_at"]),
            )
        )

    match_history: list[MatchHistoryItem] = []
    for row in history_rows:
        raw_players = row["players_json"]
        players = json.loads(raw_players) if isinstance(raw_players, str) and raw_players else {}
        match_history.append(
            MatchHistoryItem(
                id=int(row["id"]),
                match_id=str(row["match_id"]),
                mode=row["mode"],
                level_or_difficulty=str(row["level_or_difficulty"]),
                outcome=row["outcome"],
                elapsed_sec=float(row["elapsed_sec"]),
                remaining_sec=float(row["remaining_sec"]),
                strikes=int(row["strikes"]),
                max_strikes=int(row["max_strikes"]),
                demo_mode=bool(row["demo_mode"]),
                players=players,
                finished_at=float(row["finished_at"]),
            )
        )

    return AchievementsResponse(
        campaign_progress=campaign_progress,
        unlocked_levels=unlocked_levels,
        leaderboard=leaderboard,
        match_history=match_history,
    )


@router.post(
    "/api/game/modules/{module_id}/action",
    response_model=ModuleActionResponse,
)
def execute_module_action(
    module_id: str,
    payload: ModuleActionRequest,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> ModuleActionResponse:
    """Execute a bomb defusal action on wires, button, keypad, or simon (Blind only)."""
    db.ensure_db()
    now = time.time()
    actor = _require_effective_role("blind", x_session_token, x_demo_role, now=now)

    match = _load_current_match()
    if match is None or match.get("status") != "playing":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hiện không có ván đấu nào đang diễn ra.",
        )

    prev_snapshot = _snapshot_match(match)
    match = _apply_tick_in_memory(match, now=now)
    if match.get("status") != "playing":
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ván đấu đã kết thúc do hết giờ hoặc quá số lỗi cho phép.",
        )

    try:
        result = puzzle_engine.evaluate_module_action(
            match,
            module_id,
            payload,
            actor_role=actor.effective_role,
            now=now,
        )
    except puzzle_engine.PuzzleEngineError as exc:
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=getattr(exc, "status_code", status.HTTP_400_BAD_REQUEST),
            detail=str(exc),
        ) from exc
    except chaos_engine.ChaosError as exc:
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=getattr(exc, "status_code", status.HTTP_400_BAD_REQUEST),
            detail=str(exc),
        ) from exc

    unlocked_next = persist_match_after_mutation(
        match,
        prev_snapshot=prev_snapshot,
        now=now,
    )
    if unlocked_next is not None and result.unlocked_next_level is None:
        result = result.model_copy(update={"unlocked_next_level": unlocked_next})
    return result


@router.post(
    "/api/game/chaos/blackout/breaker",
    response_model=ChaosActionResponse,
)
def flip_blackout_breaker(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> ChaosActionResponse:
    """Flip the blackout circuit breaker (Deaf only; 3 flips restore lights)."""
    db.ensure_db()
    now = time.time()
    actor = _require_effective_role("deaf", x_session_token, x_demo_role, now=now)

    match = _load_current_match()
    if match is None or match.get("status") != "playing":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hiện không có ván đấu nào đang diễn ra.",
        )

    prev_snapshot = _snapshot_match(match)
    match = _apply_tick_in_memory(match, now=now)
    if match.get("status") != "playing":
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ván đấu đã kết thúc.",
        )

    try:
        result = chaos_engine.flip_blackout_breaker(
            match,
            actor_role=actor.effective_role,
            now=now,
        )
    except chaos_engine.ChaosError as exc:
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=getattr(exc, "status_code", status.HTTP_400_BAD_REQUEST),
            detail=str(exc),
        ) from exc

    persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
    return result


@router.post(
    "/api/game/chaos/overheat/vent",
    response_model=ChaosActionResponse,
)
def vent_overheat_valve(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> ChaosActionResponse:
    """Press pressure release valve during Overheat hazard (Blind only)."""
    db.ensure_db()
    now = time.time()
    actor = _require_effective_role("blind", x_session_token, x_demo_role, now=now)

    match = _load_current_match()
    if match is None or match.get("status") != "playing":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hiện không có ván đấu nào đang diễn ra.",
        )

    prev_snapshot = _snapshot_match(match)
    match = _apply_tick_in_memory(match, now=now)
    if match.get("status") != "playing":
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ván đấu đã kết thúc.",
        )

    try:
        result = chaos_engine.vent_overheat(
            match,
            actor_role=actor.effective_role,
            now=now,
        )
    except chaos_engine.ChaosError as exc:
        persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
        raise HTTPException(
            status_code=getattr(exc, "status_code", status.HTTP_400_BAD_REQUEST),
            detail=str(exc),
        ) from exc

    persist_match_after_mutation(match, prev_snapshot=prev_snapshot, now=now)
    return result


@router.get("/api/achievements", response_model=AchievementsResponse)
def get_achievements() -> AchievementsResponse:
    """Return 5-level Campaign unlock progress, level records, leaderboard, and match history."""
    db.ensure_db()
    db_getter = getattr(db, "get_achievements", None)
    if callable(db_getter):
        raw = db_getter()
        if isinstance(raw, AchievementsResponse):
            return raw
        if isinstance(raw, dict):
            return AchievementsResponse.model_validate(raw)
    return _query_achievements_fallback()
