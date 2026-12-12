"""Deterministic wall-clock Chaos engine for Bombanana (Blackout & Overheat)."""

from __future__ import annotations

import json
import random
import time
from typing import Any

try:
    from . import config
    from .schemas import (
        BlackoutState,
        ChaosActionResponse,
        ChaosState,
        GameMode,
        MatchStatus,
        OverheatState,
        RandomDifficulty,
    )
except ImportError:  # pragma: no cover
    import config  # type: ignore[no-redef]
    from schemas import (  # type: ignore[no-redef]
        BlackoutState,
        ChaosActionResponse,
        ChaosState,
        GameMode,
        MatchStatus,
        OverheatState,
        RandomDifficulty,
    )

CHAOS_MIN_INTERVAL_SEC: float = 35.0
CHAOS_MAX_INTERVAL_SEC: float = 55.0
INITIAL_MIN_INTERVAL_SEC: float = 36.0
INITIAL_MAX_INTERVAL_SEC: float = 44.0
FOLLOWUP_MIN_INTERVAL_SEC: float = 36.0
FOLLOWUP_MAX_INTERVAL_SEC: float = 52.0

OVERHEAT_MIN_WINDOW_SEC: float = 12.0
OVERHEAT_MAX_WINDOW_SEC: float = 15.0
DEFAULT_OVERHEAT_MIN_WINDOW_SEC: float = 13.0
DEFAULT_OVERHEAT_MAX_WINDOW_SEC: float = 15.0

BLACKOUT_FLIPS_REQUIRED: int = 3
SCHEDULE_PREGEN_COUNT: int = 16


class ChaosError(Exception):
    """Base error raised by chaos hazard evaluation."""

    status_code: int = 400

    def __init__(self, message: str, *, state_mutated: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.state_mutated = state_mutated


class ChaosRoleForbiddenError(ChaosError):
    """Raised when a player without the required role invokes a chaos endpoint (HTTP 403)."""

    status_code: int = 403


class ChaosNotActiveError(ChaosError):
    """Raised when attempting to resolve a chaos hazard that is not active (HTTP 400)."""

    status_code: int = 400


def _lookup_config_chaos_flags(
    mode: GameMode,
    campaign_level: int | None,
    random_difficulty: RandomDifficulty | None,
) -> tuple[bool, bool] | None:
    """Try reading blackout/overheat flags from LevelPreset definitions in config.py."""
    preset_cls = getattr(config, "LevelPreset", None)
    if preset_cls is None:
        return None

    for value in vars(config).values():
        if not isinstance(value, dict) or not value:
            continue
        if mode == "campaign" and campaign_level in value:
            candidate = value[campaign_level]
            if isinstance(candidate, preset_cls):
                return bool(candidate.blackout_enabled), bool(candidate.overheat_enabled)
        if mode == "random" and random_difficulty in value:
            candidate = value[random_difficulty]
            if isinstance(candidate, preset_cls):
                return bool(candidate.blackout_enabled), bool(candidate.overheat_enabled)
    return None


def is_chaos_enabled_for_match(
    mode: GameMode,
    campaign_level: int | None = None,
    random_difficulty: RandomDifficulty | None = None,
) -> tuple[bool, bool]:
    """Return (blackout_enabled, overheat_enabled) for the requested mode and tier."""
    from_config = _lookup_config_chaos_flags(mode, campaign_level, random_difficulty)
    if from_config is not None:
        return from_config

    if mode == "campaign":
        level = campaign_level or 1
        if level == 3:
            return True, False
        if level == 4:
            return False, True
        if level >= 5:
            return True, True
        return False, False

    if mode == "random" and random_difficulty == "chaos":
        return True, True
    return False, False


def _build_planned_intervals(
    rng: random.Random,
    enabled_kinds: list[str],
    count: int = SCHEDULE_PREGEN_COUNT,
) -> list[dict[str, Any]]:
    """Pre-generate deterministic non-overlapping interval specs for a match."""
    if not enabled_kinds:
        return []

    order = list(enabled_kinds)
    if len(order) > 1 and rng.random() < 0.5:
        order.reverse()

    intervals: list[dict[str, Any]] = []
    for idx in range(count):
        kind = order[idx % len(order)]
        if idx == 0:
            gap_sec = round(rng.uniform(INITIAL_MIN_INTERVAL_SEC, INITIAL_MAX_INTERVAL_SEC), 2)
        else:
            gap_sec = round(rng.uniform(FOLLOWUP_MIN_INTERVAL_SEC, FOLLOWUP_MAX_INTERVAL_SEC), 2)
        window_sec = round(
            rng.uniform(DEFAULT_OVERHEAT_MIN_WINDOW_SEC, DEFAULT_OVERHEAT_MAX_WINDOW_SEC),
            2,
        )
        intervals.append(
            {
                "kind": kind,
                "gap_sec": gap_sec,
                "window_sec": window_sec,
            }
        )
    return intervals


def create_initial_chaos_state(
    *,
    mode: GameMode = "campaign",
    campaign_level: int | None = 1,
    random_difficulty: RandomDifficulty | None = "easy",
    blackout_enabled: bool | None = None,
    overheat_enabled: bool | None = None,
    started_at: float | None = None,
    seed: int | str | None = None,
    rng: random.Random | None = None,
) -> dict[str, Any]:
    """Create JSON-serializable initial chaos schedule and hazard state for a match."""
    if blackout_enabled is None or overheat_enabled is None:
        default_bo, default_oh = is_chaos_enabled_for_match(
            mode,
            campaign_level=campaign_level,
            random_difficulty=random_difficulty,
        )
        if blackout_enabled is None:
            blackout_enabled = default_bo
        if overheat_enabled is None:
            overheat_enabled = default_oh

    local_rng = rng if rng is not None else random.Random(seed)
    enabled_kinds: list[str] = []
    if blackout_enabled:
        enabled_kinds.append("blackout")
    if overheat_enabled:
        enabled_kinds.append("overheat")

    planned = _build_planned_intervals(local_rng, enabled_kinds)
    next_offset: float | None = planned[0]["gap_sec"] if planned else None
    next_trigger_at: float | None = (
        round(started_at + next_offset, 3)
        if (started_at is not None and next_offset is not None)
        else None
    )

    return {
        "blackout_enabled": bool(blackout_enabled),
        "overheat_enabled": bool(overheat_enabled),
        "active_event": None,
        "cursor": 0,
        "next_trigger_offset_sec": next_offset,
        "next_trigger_at": next_trigger_at,
        "planned_intervals": planned,
        "events_triggered": 0,
        "overheat_strikes_added": 0,
        "blackout": {
            "active": False,
            "flips_done": 0,
            "flips_required": BLACKOUT_FLIPS_REQUIRED,
            "started_at": None,
            "started_offset_sec": None,
        },
        "overheat": {
            "active": False,
            "started_at": None,
            "deadline_at": None,
            "remaining_sec": None,
            "window_sec": None,
            "started_offset_sec": None,
            "deadline_offset_sec": None,
        },
    }


def _schedule_next_offset(chaos_state: dict[str, Any], base_offset_sec: float, started_at: float) -> None:
    """Advance schedule cursor and set the next non-overlapping trigger offset."""
    planned: list[dict[str, Any]] = chaos_state.get("planned_intervals") or []
    if not planned:
        chaos_state["next_trigger_offset_sec"] = None
        chaos_state["next_trigger_at"] = None
        return

    next_cursor = int(chaos_state.get("cursor", 0)) + 1
    chaos_state["cursor"] = next_cursor
    spec = planned[next_cursor % len(planned)]
    gap_sec = float(spec.get("gap_sec", 42.0))
    next_offset = round(base_offset_sec + gap_sec, 3)
    chaos_state["next_trigger_offset_sec"] = next_offset
    chaos_state["next_trigger_at"] = round(started_at + next_offset, 3)


def _deactivate_hazards(chaos_state: dict[str, Any]) -> None:
    """Clear active hazard flags once a match finishes."""
    chaos_state["active_event"] = None
    blackout = chaos_state.setdefault("blackout", {})
    overheat = chaos_state.setdefault("overheat", {})
    blackout["active"] = False
    overheat["active"] = False
    overheat["remaining_sec"] = None


def advance_chaos(
    chaos_state: dict[str, Any],
    *,
    started_at: float,
    duration_sec: int,
    strikes: int,
    max_strikes: int,
    match_status: MatchStatus = "playing",
    now: float | None = None,
) -> dict[str, Any]:
    """Deterministically evaluate chaos triggers and overheat deadlines up to `now`."""
    current_now = time.time() if now is None else float(now)
    current_strikes = int(strikes)
    current_status: MatchStatus = match_status
    strikes_added = 0
    lost_at: float | None = None
    mutated = False

    if current_status != "playing":
        return {
            "chaos": chaos_state,
            "chaos_model": build_chaos_state_model(chaos_state, started_at=started_at, now=current_now),
            "strikes": current_strikes,
            "strikes_added": 0,
            "match_status": current_status,
            "lost_at": None,
            "mutated": False,
        }

    blackout_enabled = bool(chaos_state.get("blackout_enabled", False))
    overheat_enabled = bool(chaos_state.get("overheat_enabled", False))
    blackout = chaos_state.setdefault(
        "blackout",
        {
            "active": False,
            "flips_done": 0,
            "flips_required": BLACKOUT_FLIPS_REQUIRED,
            "started_at": None,
            "started_offset_sec": None,
        },
    )
    overheat = chaos_state.setdefault(
        "overheat",
        {
            "active": False,
            "started_at": None,
            "deadline_at": None,
            "remaining_sec": None,
            "window_sec": None,
            "started_offset_sec": None,
            "deadline_offset_sec": None,
        },
    )

    # Reconcile active_event if a test or caller toggled blackout/overheat directly.
    if blackout.get("active") and overheat.get("active"):
        # Enforce strict non-overlap invariant.
        overheat["active"] = False
        overheat["remaining_sec"] = None
        chaos_state["active_event"] = "blackout"
        mutated = True
    elif blackout.get("active"):
        chaos_state["active_event"] = "blackout"
    elif overheat.get("active"):
        chaos_state["active_event"] = "overheat"
    else:
        chaos_state["active_event"] = None

    if not blackout_enabled and not overheat_enabled and chaos_state["active_event"] is None:
        return {
            "chaos": chaos_state,
            "chaos_model": build_chaos_state_model(chaos_state, started_at=started_at, now=current_now),
            "strikes": current_strikes,
            "strikes_added": 0,
            "match_status": current_status,
            "lost_at": None,
            "mutated": mutated,
        }

    effective_now = min(current_now, float(started_at) + float(duration_sec))
    elapsed = max(0.0, effective_now - float(started_at))

    # Ensure planned intervals exist if chaos is enabled.
    if (blackout_enabled or overheat_enabled) and not chaos_state.get("planned_intervals"):
        enabled_kinds = []
        if blackout_enabled:
            enabled_kinds.append("blackout")
        if overheat_enabled:
            enabled_kinds.append("overheat")
        seed_val = int(round(float(started_at) * 1000)) ^ int(duration_sec)
        chaos_state["planned_intervals"] = _build_planned_intervals(random.Random(seed_val), enabled_kinds)
        if chaos_state.get("next_trigger_offset_sec") is None and chaos_state["active_event"] is None:
            chaos_state["next_trigger_offset_sec"] = chaos_state["planned_intervals"][0]["gap_sec"]
        mutated = True

    # Keep wall-clock next_trigger_at aligned with match started_at + relative offset.
    if chaos_state.get("next_trigger_offset_sec") is not None:
        expected_next_at = round(float(started_at) + float(chaos_state["next_trigger_offset_sec"]), 3)
        if chaos_state.get("next_trigger_at") != expected_next_at:
            chaos_state["next_trigger_at"] = expected_next_at

    safety_steps = 0
    while safety_steps < 32 and current_status == "playing":
        safety_steps += 1
        active_event = chaos_state.get("active_event")

        if active_event == "blackout":
            if blackout.get("started_offset_sec") is not None:
                blackout["started_at"] = round(float(started_at) + float(blackout["started_offset_sec"]), 3)
            elif blackout.get("started_at") is None:
                blackout["started_at"] = round(effective_now, 3)
                blackout["started_offset_sec"] = round(elapsed, 3)
            # Blackout stays active until Deaf completes 3 breaker flips.
            break

        if active_event == "overheat":
            window_sec = float(overheat.get("window_sec") or 14.0)
            if overheat.get("started_offset_sec") is not None:
                start_offset = float(overheat["started_offset_sec"])
                deadline_offset = float(overheat.get("deadline_offset_sec") or (start_offset + window_sec))
                start_ts = round(float(started_at) + start_offset, 3)
                deadline_ts = round(float(started_at) + deadline_offset, 3)
            else:
                start_ts = float(overheat.get("started_at") or effective_now)
                deadline_ts = float(overheat.get("deadline_at") or (start_ts + window_sec))
                start_offset = round(max(0.0, start_ts - float(started_at)), 3)
                deadline_offset = round(max(0.0, deadline_ts - float(started_at)), 3)
                overheat["started_offset_sec"] = start_offset
                overheat["deadline_offset_sec"] = deadline_offset

            overheat["started_at"] = start_ts
            overheat["deadline_at"] = deadline_ts
            overheat["window_sec"] = window_sec

            if effective_now >= deadline_ts:
                # Overheat expired without Blind venting -> +1 auto-strike.
                overheat["active"] = False
                overheat["remaining_sec"] = 0.0
                chaos_state["active_event"] = None
                chaos_state["overheat_strikes_added"] = int(chaos_state.get("overheat_strikes_added", 0)) + 1
                current_strikes += 1
                strikes_added += 1
                mutated = True

                if current_strikes >= int(max_strikes):
                    current_status = "lost"
                    lost_at = deadline_ts
                    _deactivate_hazards(chaos_state)
                    break

                _schedule_next_offset(chaos_state, deadline_offset, float(started_at))
                continue

            overheat["remaining_sec"] = round(max(0.0, deadline_ts - current_now), 3)
            break

        # No event currently active: check if next trigger offset has been reached.
        next_offset = chaos_state.get("next_trigger_offset_sec")
        planned = chaos_state.get("planned_intervals") or []
        if next_offset is None or not planned:
            break

        trigger_offset = float(next_offset)
        # Do not start a brand-new hazard at or after match timer expiration.
        if trigger_offset >= float(duration_sec) or elapsed < trigger_offset:
            break

        cursor = int(chaos_state.get("cursor", 0))
        spec = planned[cursor % len(planned)]
        kind = str(spec["kind"])
        if kind == "blackout" and not blackout_enabled:
            kind = "overheat"
        elif kind == "overheat" and not overheat_enabled:
            kind = "blackout"

        trigger_ts = round(float(started_at) + trigger_offset, 3)
        chaos_state["events_triggered"] = int(chaos_state.get("events_triggered", 0)) + 1
        chaos_state["next_trigger_offset_sec"] = None
        chaos_state["next_trigger_at"] = None
        mutated = True

        if kind == "blackout" and blackout_enabled:
            chaos_state["active_event"] = "blackout"
            blackout["active"] = True
            blackout["flips_done"] = 0
            blackout["flips_required"] = int(blackout.get("flips_required") or BLACKOUT_FLIPS_REQUIRED)
            blackout["started_offset_sec"] = round(trigger_offset, 3)
            blackout["started_at"] = trigger_ts
            overheat["active"] = False
            overheat["remaining_sec"] = None
            break

        if kind == "overheat" and overheat_enabled:
            window_sec = float(spec.get("window_sec", 14.0))
            deadline_offset = round(trigger_offset + window_sec, 3)
            deadline_ts = round(float(started_at) + deadline_offset, 3)
            chaos_state["active_event"] = "overheat"
            overheat["active"] = True
            overheat["started_offset_sec"] = round(trigger_offset, 3)
            overheat["deadline_offset_sec"] = deadline_offset
            overheat["started_at"] = trigger_ts
            overheat["deadline_at"] = deadline_ts
            overheat["window_sec"] = window_sec
            overheat["remaining_sec"] = round(max(0.0, deadline_ts - current_now), 3)
            blackout["active"] = False
            # Loop once more in case `effective_now` already passed `deadline_ts`.
            continue

        break

    if current_now >= float(started_at) + float(duration_sec) and current_status == "playing":
        current_status = "lost"
        lost_at = round(float(started_at) + float(duration_sec), 3)
        _deactivate_hazards(chaos_state)
        mutated = True

    return {
        "chaos": chaos_state,
        "chaos_model": build_chaos_state_model(chaos_state, started_at=started_at, now=current_now),
        "strikes": current_strikes,
        "strikes_added": strikes_added,
        "match_status": current_status,
        "lost_at": lost_at,
        "mutated": mutated,
    }


def build_chaos_state_model(
    chaos_state: dict[str, Any] | None,
    *,
    started_at: float | None = None,
    now: float | None = None,
) -> ChaosState:
    """Project raw chaos dict into a validated Pydantic ChaosState schema."""
    if not chaos_state:
        return ChaosState()

    current_now = time.time() if now is None else float(now)
    raw_bo = chaos_state.get("blackout") or {}
    raw_oh = chaos_state.get("overheat") or {}

    bo_active = bool(raw_bo.get("active", False))
    bo_started = raw_bo.get("started_at")
    if bo_started is None and started_at is not None and raw_bo.get("started_offset_sec") is not None:
        bo_started = round(float(started_at) + float(raw_bo["started_offset_sec"]), 3)

    oh_active = bool(raw_oh.get("active", False))
    oh_started = raw_oh.get("started_at")
    if oh_started is None and started_at is not None and raw_oh.get("started_offset_sec") is not None:
        oh_started = round(float(started_at) + float(raw_oh["started_offset_sec"]), 3)
    oh_deadline = raw_oh.get("deadline_at")
    if oh_deadline is None and started_at is not None and raw_oh.get("deadline_offset_sec") is not None:
        oh_deadline = round(float(started_at) + float(raw_oh["deadline_offset_sec"]), 3)

    oh_window = float(raw_oh["window_sec"]) if raw_oh.get("window_sec") is not None else None
    if oh_active and oh_deadline is not None:
        oh_remaining: float | None = round(max(0.0, float(oh_deadline) - current_now), 3)
    else:
        oh_remaining = None

    return ChaosState(
        blackout_enabled=bool(chaos_state.get("blackout_enabled", False)),
        overheat_enabled=bool(chaos_state.get("overheat_enabled", False)),
        blackout=BlackoutState(
            active=bo_active,
            flips_done=int(raw_bo.get("flips_done", 0)),
            flips_required=max(1, int(raw_bo.get("flips_required", BLACKOUT_FLIPS_REQUIRED))),
            started_at=float(bo_started) if (bo_active and bo_started is not None) else None,
        ),
        overheat=OverheatState(
            active=oh_active,
            started_at=float(oh_started) if (oh_active and oh_started is not None) else None,
            deadline_at=float(oh_deadline) if (oh_active and oh_deadline is not None) else None,
            remaining_sec=oh_remaining,
            window_sec=oh_window if oh_active else None,
        ),
    )


def _unwrap_match_state(match: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Extract mutable state dict from a DB match row or generated match payload."""
    if isinstance(match.get("state"), dict):
        return match["state"], False
    if isinstance(match.get("state_json"), str):
        parsed = json.loads(match["state_json"])
        match["state"] = parsed
        return parsed, True
    if isinstance(match.get("state_json"), dict):
        match["state"] = match["state_json"]
        return match["state"], False
    if "chaos" in match or "modules" in match:
        return match, False
    state: dict[str, Any] = {}
    match["state"] = state
    return state, False


def _sync_state_json_if_present(match: dict[str, Any], state: dict[str, Any], had_json_str: bool) -> None:
    if had_json_str or "state_json" in match:
        if isinstance(match.get("state_json"), str) or had_json_str:
            match["state_json"] = json.dumps(state, ensure_ascii=False)


def _reset_simon_progress_on_strike(state: dict[str, Any]) -> None:
    """Reset partial Simon progress whenever bomb strikes increase."""
    for mod in state.get("modules") or []:
        if isinstance(mod, dict) and mod.get("kind") == "simon" and not mod.get("solved"):
            mod["input_progress"] = 0
            mod["stage"] = 1


def flip_blackout_breaker(
    match: dict[str, Any],
    *,
    actor_role: str | None,
    now: float | None = None,
) -> ChaosActionResponse:
    """Handle Deaf flipping the blackout breaker (3 flips restore power)."""
    if actor_role != "deaf":
        raise ChaosRoleForbiddenError("Chỉ Khỉ Điếc mới được phép gạt cầu dao điện.")

    current_now = time.time() if now is None else float(now)
    state, had_json_str = _unwrap_match_state(match)
    started_at = float(match.get("started_at", current_now))
    duration_sec = int(match.get("duration_sec", 180))
    strikes = int(match.get("strikes", 0))
    max_strikes = int(match.get("max_strikes", 3))
    status: MatchStatus = match.get("status", "playing")

    if status != "playing":
        raise ChaosNotActiveError("Ván đấu không ở trạng thái đang chơi.")

    chaos_state = state.setdefault("chaos", create_initial_chaos_state(started_at=started_at))
    tick = advance_chaos(
        chaos_state,
        started_at=started_at,
        duration_sec=duration_sec,
        strikes=strikes,
        max_strikes=max_strikes,
        match_status=status,
        now=current_now,
    )
    if tick["strikes_added"] > 0:
        _reset_simon_progress_on_strike(state)
    match["strikes"] = tick["strikes"]
    match["status"] = tick["match_status"]
    if tick["lost_at"] is not None and match.get("ended_at") is None:
        match["ended_at"] = tick["lost_at"]
        match["elapsed_sec"] = round(min(float(duration_sec), max(0.0, tick["lost_at"] - started_at)), 3)
    _sync_state_json_if_present(match, state, had_json_str)

    if match["status"] != "playing":
        raise ChaosNotActiveError(
            "Ván đấu đã kết thúc trước khi gạt cầu dao.",
            state_mutated=bool(tick["mutated"]),
        )

    blackout = chaos_state.get("blackout") or {}
    if not blackout.get("active", False):
        raise ChaosNotActiveError(
            "Hiện không có sự cố Mất điện để gạt cầu dao.",
            state_mutated=bool(tick["mutated"]),
        )

    flips_required = max(1, int(blackout.get("flips_required", BLACKOUT_FLIPS_REQUIRED)))
    flips_done = int(blackout.get("flips_done", 0)) + 1
    blackout["flips_done"] = flips_done

    if flips_done >= flips_required:
        blackout["active"] = False
        chaos_state["active_event"] = None
        elapsed_offset = max(0.0, current_now - started_at)
        _schedule_next_offset(chaos_state, elapsed_offset, started_at)
        cleared = True
        message = "Đã bật cầu dao đủ 3 lần! Đèn khu vực gỡ bom đã sáng trở lại."
    else:
        cleared = False
        message = f"Đã gạt cầu dao ({flips_done}/{flips_required}). Tiếp tục gạt để mở điện!"

    _sync_state_json_if_present(match, state, had_json_str)
    return ChaosActionResponse(
        ok=True,
        event="blackout",
        cleared=cleared,
        flips_done=flips_done,
        flips_required=flips_required,
        strikes=int(match["strikes"]),
        max_strikes=max_strikes,
        match_status=match["status"],
        message=message,
    )


def vent_overheat(
    match: dict[str, Any],
    *,
    actor_role: str | None,
    now: float | None = None,
) -> ChaosActionResponse:
    """Handle Blind pressing the pressure release valve during Banana Overheat."""
    if actor_role != "blind":
        raise ChaosRoleForbiddenError("Chỉ Khỉ Mù mới được phép bấm van Xả Áp.")

    current_now = time.time() if now is None else float(now)
    state, had_json_str = _unwrap_match_state(match)
    started_at = float(match.get("started_at", current_now))
    duration_sec = int(match.get("duration_sec", 180))
    strikes = int(match.get("strikes", 0))
    max_strikes = int(match.get("max_strikes", 3))
    status: MatchStatus = match.get("status", "playing")

    if status != "playing":
        raise ChaosNotActiveError("Ván đấu không ở trạng thái đang chơi.")

    chaos_state = state.setdefault("chaos", create_initial_chaos_state(started_at=started_at))
    tick = advance_chaos(
        chaos_state,
        started_at=started_at,
        duration_sec=duration_sec,
        strikes=strikes,
        max_strikes=max_strikes,
        match_status=status,
        now=current_now,
    )
    if tick["strikes_added"] > 0:
        _reset_simon_progress_on_strike(state)
    match["strikes"] = tick["strikes"]
    match["status"] = tick["match_status"]
    if tick["lost_at"] is not None and match.get("ended_at") is None:
        match["ended_at"] = tick["lost_at"]
        match["elapsed_sec"] = round(min(float(duration_sec), max(0.0, tick["lost_at"] - started_at)), 3)
    _sync_state_json_if_present(match, state, had_json_str)

    if match["status"] != "playing":
        raise ChaosNotActiveError(
            "Ván đấu đã kết thúc hoặc quá hạn xả áp.",
            state_mutated=bool(tick["mutated"]),
        )

    overheat = chaos_state.get("overheat") or {}
    if not overheat.get("active", False):
        raise ChaosNotActiveError(
            "Hiện không có sự cố Chuối quá nhiệt để xả áp.",
            state_mutated=bool(tick["mutated"]),
        )

    overheat["active"] = False
    overheat["remaining_sec"] = None
    chaos_state["active_event"] = None
    elapsed_offset = max(0.0, current_now - started_at)
    _schedule_next_offset(chaos_state, elapsed_offset, started_at)
    _sync_state_json_if_present(match, state, had_json_str)

    return ChaosActionResponse(
        ok=True,
        event="overheat",
        cleared=True,
        flips_done=None,
        flips_required=None,
        strikes=int(match["strikes"]),
        max_strikes=max_strikes,
        match_status=match["status"],
        message="Đã xả áp kịp thời! Áp suất lò chuối trở về mức an toàn.",
    )
