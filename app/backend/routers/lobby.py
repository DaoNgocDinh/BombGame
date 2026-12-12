"""Lobby, session heartbeat, host control, and 350ms room state polling routes."""

from __future__ import annotations

import time
import uuid
from typing import Any

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import Field

from .. import chaos_engine, db, puzzle_engine, rbac
from ..comms_store import get_comms_store
from ..schemas import (
    HeartbeatResponse,
    HostConfigResponse,
    HostConfigUpdateRequest,
    HostKickRequest,
    HostKickResponse,
    HostResetResponse,
    HostStartResponse,
    HostUnlockResponse,
    RoomStateResponse,
    SeatClaimRequest,
    SeatClaimResponse,
    SeatReleaseResponse,
    SeatRole,
    StrictSchema,
)
from .game import sync_active_match_tick

router = APIRouter(tags=["lobby"])

_ALL_SEATS: tuple[SeatRole, ...] = ("blind", "deaf", "mute")


class _HostUnlockPayload(StrictSchema):
    """Host unlock payload accepting non-empty or empty PIN strings so wrong PIN yields 403."""

    pin: str = Field(..., max_length=64)


def _normalize_token(raw_token: str | None) -> str | None:
    if raw_token is None:
        return None
    cleaned = raw_token.strip()
    return cleaned if cleaned else None


def _require_host_actor(
    x_session_token: str | None,
    x_demo_role: str | None = None,
    *,
    now: float,
) -> rbac.ActorContext:
    """Verify caller holds Host privileges, returning HTTP 403 when missing or unauthorized."""
    token = _normalize_token(x_session_token)
    if token is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cần quyền Chủ phòng (Host) để thực hiện thao tác này.",
        )
    try:
        return rbac.enforce_host(token, demo_role=x_demo_role, now=now)
    except rbac.SessionUnauthorizedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cần quyền Chủ phòng (Host) để thực hiện thao tác này.",
        ) from exc


@router.get("/api/state", response_model=RoomStateResponse)
def get_room_state(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> RoomStateResponse:
    """Poll full room seats, config, comms feed, and asymmetric role-filtered match state."""
    db.ensure_db()
    now = time.time()
    db.release_stale_seats(now=now)

    token = _normalize_token(x_session_token)
    demo_role = _normalize_token(x_demo_role)
    match = sync_active_match_tick(now=now)

    return rbac.build_room_state_for_viewer(
        session_token=token,
        demo_role=demo_role,
        match=match,
        store=get_comms_store(),
        now=now,
    )


@router.post("/api/lobby/seat", response_model=SeatClaimResponse)
def claim_or_switch_seat(
    payload: SeatClaimRequest,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> SeatClaimResponse:
    """Claim an empty seat or switch seats with a trimmed 1-24 char display_name."""
    db.ensure_db()
    now = time.time()
    token = _normalize_token(x_session_token)

    try:
        row = db.claim_or_switch_seat(
            payload.display_name,
            payload.seat,
            session_token=token,
            now=now,
        )
    except db.SessionNotFoundError:
        try:
            row = db.claim_or_switch_seat(
                payload.display_name,
                payload.seat,
                session_token=None,
                now=now,
            )
        except db.SeatOccupiedError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc) or "Ghế này đã có người ngồi.",
            ) from exc
        except db.ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(exc) or "Thông tin chọn ghế không hợp lệ.",
            ) from exc
    except db.SeatOccupiedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc) or "Ghế này đã có người ngồi.",
        ) from exc
    except db.ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc) or "Thông tin chọn ghế không hợp lệ.",
        ) from exc

    return SeatClaimResponse(
        ok=True,
        session_token=str(row["session_token"]),
        seat=row["seat"],
        display_name=str(row["display_name"]),
        is_host=bool(row.get("is_host", False)),
    )


@router.delete("/api/lobby/seat", response_model=SeatReleaseResponse)
def leave_seat(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> SeatReleaseResponse:
    """Release the caller's current seat immediately."""
    db.ensure_db()
    now = time.time()
    token = _normalize_token(x_session_token)
    if token is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Thiếu mã phiên X-Session-Token.",
        )

    try:
        result = db.release_seat(token, now=now)
    except db.SessionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc) or "Phiên không tồn tại hoặc đã hết hạn.",
        ) from exc
    except db.SeatEmptyError:
        return SeatReleaseResponse(
            ok=True,
            released=False,
            previous_seat=None,
            session_token=token,
        )

    return SeatReleaseResponse(
        ok=True,
        released=bool(result.get("released", True)),
        previous_seat=result.get("previous_seat"),
        session_token=str(result.get("session_token", token)),
    )


@router.post("/api/lobby/heartbeat", response_model=HeartbeatResponse)
def post_heartbeat(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> HeartbeatResponse:
    """Refresh session last_seen_at to prevent 25s stale seat release."""
    db.ensure_db()
    now = time.time()
    token = _normalize_token(x_session_token)
    if token is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Thiếu mã phiên X-Session-Token.",
        )

    try:
        row = db.heartbeat_session(token, now=now)
    except db.SessionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc) or "Không tìm thấy phiên người chơi.",
        ) from exc

    return HeartbeatResponse(
        ok=True,
        session_token=str(row["session_token"]),
        seat=row.get("seat"),
        display_name=str(row["display_name"]),
        is_host=bool(row.get("is_host", False)),
        last_seen_at=float(row["last_seen_at"]),
    )


@router.post("/api/host/unlock", response_model=HostUnlockResponse)
def unlock_host(
    payload: _HostUnlockPayload,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> HostUnlockResponse:
    """Grant Host privileges to an existing or new session when HOST_PIN matches."""
    db.ensure_db()
    now = time.time()
    token = _normalize_token(x_session_token)

    if not payload.pin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Mã PIN Chủ phòng không chính xác.",
        )

    row = rbac.unlock_host_with_pin(
        payload.pin,
        session_token=token,
        now=now,
    )
    return HostUnlockResponse(
        ok=True,
        session_token=str(row["session_token"]),
        display_name=str(row["display_name"]),
        seat=row.get("seat"),
        is_host=bool(row.get("is_host", True)),
    )


@router.put("/api/host/config", response_model=HostConfigResponse)
def update_host_config(
    payload: HostConfigUpdateRequest,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> HostConfigResponse:
    """Host-only update of game mode, campaign level, random difficulty, or demo_mode."""
    db.ensure_db()
    now = time.time()
    _require_host_actor(x_session_token, now=now)

    if payload.campaign_level is not None and not db.is_campaign_level_unlocked(
        payload.campaign_level
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Màn Chiến dịch {payload.campaign_level} chưa được mở khóa.",
        )

    try:
        room = db.update_room_config(
            mode=payload.mode,
            campaign_level=payload.campaign_level,
            random_difficulty=payload.random_difficulty,
            demo_mode=payload.demo_mode,
            now=now,
        )
    except db.LevelLockedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc) or "Màn Chiến dịch chưa được mở khóa.",
        ) from exc
    except db.ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc) or "Cấu hình phòng không hợp lệ.",
        ) from exc

    return HostConfigResponse(ok=True, room=room)


@router.post(
    "/api/host/start",
    response_model=HostStartResponse,
    status_code=status.HTTP_201_CREATED,
)
def start_match(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> HostStartResponse:
    """Host-only start of a new solver-verified match and dynamic Vietnamese manual."""
    db.ensure_db()
    now = time.time()
    actor = _require_host_actor(x_session_token, now=now)
    db.release_stale_seats(now=now)

    room = db.get_room_config()
    campaign_level = room.campaign_level if room.mode == "campaign" else None
    random_difficulty = room.random_difficulty if room.mode == "random" else None

    if room.mode == "campaign" and campaign_level is not None:
        if not db.is_campaign_level_unlocked(campaign_level):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Màn Chiến dịch {campaign_level} chưa được mở khóa.",
            )

    seated_players = db.get_seated_players(now=now)
    if not room.demo_mode:
        if len(seated_players) < 3 or any(seat not in seated_players for seat in _ALL_SEATS):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Cần đủ 3 người chơi ngồi vào 3 ghế (Khỉ Mù, Khỉ Điếc, Khỉ Câm) hoặc bật Chế độ Demo 1 người.",
            )

    players: dict[str, str] = {str(k): str(v) for k, v in seated_players.items()}
    if room.demo_mode:
        host_label = actor.display_name or "Chủ Phòng"
        for role in _ALL_SEATS:
            players.setdefault(role, host_label)

    generated = puzzle_engine.generate_match_payload(
        mode=room.mode,
        campaign_level=campaign_level,
        random_difficulty=random_difficulty,
        demo_mode=bool(room.demo_mode),
        started_at=now,
    )
    preset = puzzle_engine.get_match_preset(
        room.mode,
        campaign_level=campaign_level,
        random_difficulty=random_difficulty,
    )

    match_id = str(generated.get("match_id") or f"match_{uuid.uuid4().hex[:12]}")
    raw_state = generated.get("state")
    if isinstance(raw_state, dict):
        state_dict: dict[str, Any] = dict(raw_state)
    else:
        excluded_top_keys = {
            "match_id",
            "mode",
            "campaign_level",
            "random_difficulty",
            "demo_mode",
            "status",
            "serial_code",
            "duration_sec",
            "max_strikes",
            "strikes",
            "started_at",
            "ended_at",
            "elapsed_sec",
            "players",
            "players_json",
        }
        state_dict = {k: v for k, v in generated.items() if k not in excluded_top_keys}

    serial_code = str(
        generated.get("serial_code")
        or state_dict.get("serial_code")
        or puzzle_engine.generate_serial_code()
    )
    duration_sec = int(generated.get("duration_sec") or preset.duration_sec)
    max_strikes = int(generated.get("max_strikes") or preset.max_strikes)
    started_at = float(generated.get("started_at") or now)

    if "chaos" not in state_dict and "chaos_state" not in state_dict:
        state_dict["chaos"] = chaos_engine.create_initial_chaos_state(
            mode=room.mode,
            campaign_level=campaign_level,
            random_difficulty=random_difficulty,
            started_at=started_at,
        )

    try:
        db.create_match(
            match_id=match_id,
            mode=room.mode,
            campaign_level=campaign_level,
            random_difficulty=random_difficulty,
            demo_mode=bool(room.demo_mode),
            serial_code=serial_code,
            duration_sec=duration_sec,
            max_strikes=max_strikes,
            players=players,
            state=state_dict,
            started_at=started_at,
        )
    except (db.LevelLockedError, db.ValidationError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc) or "Không thể bắt đầu ván đấu với cấu hình hiện tại.",
        ) from exc

    room_after = db.get_room_config()
    if room_after.status != "playing" or room_after.active_match_id != match_id:
        db.update_room_config(
            status="playing",
            active_match_id=match_id,
            now=started_at,
        )

    get_comms_store().clear()

    return HostStartResponse(
        ok=True,
        match_id=match_id,
        status="playing",
        mode=room.mode,
        campaign_level=campaign_level,
        random_difficulty=random_difficulty,
        demo_mode=bool(room.demo_mode),
        duration_sec=duration_sec,
        max_strikes=max_strikes,
    )


@router.post("/api/host/reset", response_model=HostResetResponse)
def reset_room(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> HostResetResponse:
    """Host-only reset of room back to lobby and clear ephemeral communications."""
    db.ensure_db()
    now = time.time()
    _require_host_actor(x_session_token, now=now)

    room = db.reset_room_to_lobby(now=now)
    get_comms_store().clear()
    return HostResetResponse(ok=True, room=room)


@router.post("/api/host/kick", response_model=HostKickResponse)
def kick_occupant(
    payload: HostKickRequest,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
) -> HostKickResponse:
    """Host-only kick of a seated player and termination of their session."""
    db.ensure_db()
    now = time.time()
    _require_host_actor(x_session_token, now=now)
    db.release_stale_seats(now=now)

    try:
        result = db.kick_seat(payload.seat, now=now)
    except db.SeatEmptyError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc) or "Ghế này hiện đang trống.",
        ) from exc

    kicked_token = result.get("session_token") or result.get("kicked_session_token")
    if isinstance(kicked_token, str) and kicked_token:
        if db.get_session(kicked_token, auto_release_stale=False) is not None:
            with db.transaction() as conn:
                conn.execute(
                    "DELETE FROM player_sessions WHERE session_token = ?",
                    (kicked_token,),
                )

    kicked_name = result.get("kicked_name") or result.get("display_name")
    kicked_seat = result.get("kicked_seat") or result.get("seat") or payload.seat
    return HostKickResponse(
        ok=True,
        kicked_seat=kicked_seat,
        kicked_name=str(kicked_name) if kicked_name is not None else None,
    )
