"""Server-enforced asymmetric RBAC, session guards, and role state projection.

Implements ADR-03, FR-03, FR-04, and NFR-04:
- Validates X-Session-Token against SQLite player_sessions.
- Auto-releases seats inactive >25s on every access.
- Enforces Host-only 403 guards and HOST_PIN verification.
- Resolves X-Demo-Role only for the Host when room.demo_mode is enabled.
- Projects match and ephemeral comms payloads strictly per role (blind, deaf, mute).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
import hmac
import json
from pathlib import Path
import time
from typing import Any

from fastapi import Header, HTTPException

from . import config, db, puzzle_engine
from .comms_store import CommsStore, get_comms_store
from .schemas import (
    BlindMatchView,
    CommsFeed,
    DeafMatchView,
    MuteMatchView,
    RoleMatchView,
    RoleViewType,
    RoomStateResponse,
    SeatRole,
    SpectatorMatchView,
    ViewerSessionInfo,
)

VALID_SEAT_ROLES: tuple[SeatRole, ...] = ("blind", "deaf", "mute")
VALID_ROLE_VIEWS: tuple[RoleViewType, ...] = ("blind", "deaf", "mute", "spectator")

_BLIND_FORBIDDEN_KEYS: frozenset[str] = frozenset(
    {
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
    }
)
_DEAF_FORBIDDEN_KEYS: frozenset[str] = frozenset({"manual"})
_MUTE_FORBIDDEN_MODULE_KEYS: frozenset[str] = frozenset(
    {
        "color",
        "color_label",
        "strip_color",
        "strip_color_label",
        "symbol_id",
        "symbol_label",
        "flash_sequence",
        "flash_indices",
    }
)

_AUTO_LOAD_MATCH = object()


class RBACError(HTTPException):
    """Base HTTP exception for authentication and authorization guards."""

    status_code: int = 403

    def __init__(self, detail: str, *, status_code: int | None = None) -> None:
        code = self.status_code if status_code is None else status_code
        super().__init__(status_code=code, detail=detail)
        self.message = detail


class SessionUnauthorizedError(RBACError):
    """Raised when X-Session-Token is missing, unknown, or expired (HTTP 401)."""

    status_code: int = 401


class HostForbiddenError(RBACError):
    """Raised when HOST_PIN is incorrect or Host privilege is required (HTTP 403)."""

    status_code: int = 403


class RoleForbiddenError(RBACError):
    """Raised when caller's effective role is forbidden from an action (HTTP 403)."""

    status_code: int = 403


class DemoRoleInvalidError(RBACError):
    """Raised when X-Demo-Role contains an invalid role identifier (HTTP 400)."""

    status_code: int = 400


@dataclass(frozen=True)
class ActorContext:
    """Resolved session identity, Host status, and effective role perspective."""

    authenticated: bool = False
    session_token: str | None = None
    display_name: str | None = None
    seat: SeatRole | None = None
    effective_role: SeatRole | None = None
    role_view: RoleViewType = "spectator"
    is_host: bool = False
    demo_mode: bool = False
    demo_role_override: SeatRole | None = None
    last_seen_at: float | None = None

    def to_viewer_info(self) -> ViewerSessionInfo:
        """Convert actor context to ViewerSessionInfo schema for GET /api/state."""
        return ViewerSessionInfo(
            authenticated=self.authenticated,
            display_name=self.display_name,
            seat=self.seat,
            effective_role=self.effective_role,
            is_host=self.is_host,
            demo_role_override=self.demo_role_override,
        )


def resolve_demo_role(
    demo_role: str | None,
    *,
    is_host: bool,
    demo_mode: bool,
) -> SeatRole | None:
    """Validate X-Demo-Role and honor it exclusively for Host when demo_mode=True."""
    if demo_role is None:
        return None
    if not isinstance(demo_role, str):
        raise DemoRoleInvalidError("Header X-Demo-Role không hợp lệ.")
    cleaned = demo_role.strip().lower()
    if not cleaned:
        return None
    if cleaned not in VALID_SEAT_ROLES:
        raise DemoRoleInvalidError(
            "X-Demo-Role không hợp lệ; chỉ chấp nhận blind, deaf hoặc mute."
        )
    if is_host and demo_mode:
        typed_role: SeatRole = (
            "blind" if cleaned == "blind" else ("deaf" if cleaned == "deaf" else "mute")
        )
        return typed_role
    return None


def resolve_actor_context(
    session_token: str | None = None,
    *,
    demo_role: str | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> ActorContext:
    """Validate session token against SQLite, auto-release >25s stale seats, and resolve role."""
    ts = time.time() if now is None else float(now)
    db.ensure_db(db_path)
    db.release_stale_seats(now=ts, db_path=db_path)
    room = db.get_room_config(db_path=db_path)
    demo_enabled = bool(room.demo_mode)

    clean_token = session_token.strip() if isinstance(session_token, str) else ""
    if not clean_token:
        # Still validate syntax of X-Demo-Role if passed, though non-host gets None.
        resolve_demo_role(demo_role, is_host=False, demo_mode=demo_enabled)
        return ActorContext(
            authenticated=False,
            demo_mode=demo_enabled,
            role_view="spectator",
        )

    session_row = db.get_session(
        clean_token,
        now=ts,
        auto_release_stale=True,
        db_path=db_path,
    )
    if session_row is None:
        resolve_demo_role(demo_role, is_host=False, demo_mode=demo_enabled)
        return ActorContext(
            authenticated=False,
            demo_mode=demo_enabled,
            role_view="spectator",
        )

    raw_seat = session_row.get("seat")
    seat: SeatRole | None = (
        raw_seat if raw_seat in VALID_SEAT_ROLES else None
    )
    is_host = bool(session_row.get("is_host", False))
    demo_override = resolve_demo_role(
        demo_role,
        is_host=is_host,
        demo_mode=demo_enabled,
    )
    effective_role: SeatRole | None = (
        demo_override if demo_override is not None else seat
    )
    role_view: RoleViewType = (
        effective_role if effective_role is not None else "spectator"
    )

    return ActorContext(
        authenticated=True,
        session_token=str(session_row["session_token"]),
        display_name=str(session_row["display_name"]),
        seat=seat,
        effective_role=effective_role,
        role_view=role_view,
        is_host=is_host,
        demo_mode=demo_enabled,
        demo_role_override=demo_override,
        last_seen_at=(float(session_row["last_seen_at"]) if session_row.get("last_seen_at") is not None else None),
    )


resolve_viewer_context = resolve_actor_context


def validate_session_token(
    session_token: str | None,
    *,
    demo_role: str | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> ActorContext:
    """Require a valid active X-Session-Token in SQLite player_sessions (else HTTP 401)."""
    ctx = resolve_actor_context(
        session_token,
        demo_role=demo_role,
        now=now,
        db_path=db_path,
    )
    if not ctx.authenticated:
        raise SessionUnauthorizedError("Thiếu hoặc sai mã phiên X-Session-Token.")
    return ctx


def verify_host_pin(pin: str | None, *, expected_pin: str | None = None) -> bool:
    """Constant-time check of submitted PIN against configured HOST_PIN."""
    if not isinstance(pin, str) or not pin:
        return False
    target = config.get_host_pin() if expected_pin is None else expected_pin
    return hmac.compare_digest(pin.encode("utf-8"), target.encode("utf-8"))


def require_valid_host_pin(pin: str | None, *, expected_pin: str | None = None) -> None:
    """Raise HostForbiddenError (HTTP 403) when submitted HOST_PIN does not match."""
    if not verify_host_pin(pin, expected_pin=expected_pin):
        raise HostForbiddenError("Mã PIN Chủ phòng không chính xác.")


def unlock_host_with_pin(
    pin: str | None,
    *,
    session_token: str | None = None,
    display_name: str = "Chủ Phòng",
    expected_pin: str | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Verify HOST_PIN (403 on mismatch) and grant Host privileges in SQLite."""
    require_valid_host_pin(pin, expected_pin=expected_pin)
    ts = time.time() if now is None else float(now)
    db.ensure_db(db_path)
    db.release_stale_seats(now=ts, db_path=db_path)
    return db.unlock_host_session(
        session_token=session_token,
        display_name=display_name,
        now=ts,
        db_path=db_path,
    )


def enforce_host(
    session_token_or_ctx: str | ActorContext | None,
    *,
    demo_role: str | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> ActorContext:
    """Enforce Host-only privilege, raising HTTP 403 for missing, invalid, or non-host sessions."""
    ctx = (
        session_token_or_ctx
        if isinstance(session_token_or_ctx, ActorContext)
        else resolve_actor_context(
            session_token_or_ctx,
            demo_role=demo_role,
            now=now,
            db_path=db_path,
        )
    )
    if not ctx.authenticated or not ctx.is_host:
        raise HostForbiddenError(
            "Chỉ Chủ phòng (Host) mới có quyền thực hiện thao tác điều khiển này."
        )
    return ctx


def _normalize_allowed_roles(allowed_roles: SeatRole | Iterable[SeatRole]) -> tuple[SeatRole, ...]:
    if isinstance(allowed_roles, str):
        roles_list = [allowed_roles]
    else:
        roles_list = list(allowed_roles)
    normalized: list[SeatRole] = []
    for role in roles_list:
        if role not in VALID_SEAT_ROLES:
            raise ValueError(f"Unsupported seat role in guard: {role!r}")
        normalized.append(role)
    if not normalized:
        raise ValueError("At least one allowed seat role must be specified.")
    return tuple(normalized)


def enforce_role(
    session_token_or_ctx: str | ActorContext | None,
    allowed_roles: SeatRole | Iterable[SeatRole],
    *,
    demo_role: str | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> ActorContext:
    """Enforce asymmetric role guard against caller's effective_role (HTTP 403 on mismatch)."""
    allowed = _normalize_allowed_roles(allowed_roles)
    ctx = (
        session_token_or_ctx
        if isinstance(session_token_or_ctx, ActorContext)
        else resolve_actor_context(
            session_token_or_ctx,
            demo_role=demo_role,
            now=now,
            db_path=db_path,
        )
    )
    if not ctx.authenticated or ctx.effective_role is None or ctx.effective_role not in allowed:
        allowed_label = ", ".join(allowed)
        raise RoleForbiddenError(
            f"Thao tác này bị chặn (403); yêu cầu vai trò: {allowed_label}."
        )
    return ctx


# ---------------------------------------------------------------------------
# FastAPI Header Dependencies
# ---------------------------------------------------------------------------


def get_actor_context(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> ActorContext:
    """FastAPI dependency resolving optional viewer context and auto-releasing stale seats."""
    return resolve_actor_context(x_session_token, demo_role=x_demo_role)


get_optional_session = get_actor_context


def require_session(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> ActorContext:
    """FastAPI dependency requiring an active session in SQLite (HTTP 401 otherwise)."""
    return validate_session_token(x_session_token, demo_role=x_demo_role)


def require_host(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> ActorContext:
    """FastAPI dependency requiring Host privileges (HTTP 403 otherwise)."""
    return enforce_host(x_session_token, demo_role=x_demo_role)


def require_roles(*allowed_roles: SeatRole) -> Callable[..., ActorContext]:
    """Factory creating a FastAPI dependency restricting an endpoint to specific seat roles."""
    allowed = _normalize_allowed_roles(allowed_roles)

    def _role_dependency(
        x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
        x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
    ) -> ActorContext:
        return enforce_role(x_session_token, allowed, demo_role=x_demo_role)

    return _role_dependency


require_role = require_roles
require_blind = require_roles("blind")
require_deaf = require_roles("deaf")
require_mute = require_roles("mute")
require_voice_sender = require_roles("deaf", "blind")
require_voice_listener = require_roles("blind", "mute")


# ---------------------------------------------------------------------------
# Asymmetric State & Comms Projection (FR-04 / ADR-03)
# ---------------------------------------------------------------------------


def _collect_dict_keys(obj: Any) -> set[str]:
    """Recursively collect all dictionary keys present in a serialized payload."""
    keys: set[str] = set()
    if isinstance(obj, dict):
        for k, v in obj.items():
            keys.add(str(k))
            keys.update(_collect_dict_keys(v))
    elif isinstance(obj, list):
        for item in obj:
            keys.update(_collect_dict_keys(item))
    return keys


def assert_role_projection_safe(
    match_view: RoleMatchView | None,
    comms_feed: CommsFeed | None = None,
) -> None:
    """Verify asymmetric role filtering invariants so forbidden fields can never leak."""
    if match_view is not None:
        dumped = match_view.model_dump()
        all_keys = _collect_dict_keys(dumped)
        if match_view.role_view == "blind":
            leaked = all_keys & _BLIND_FORBIDDEN_KEYS
            if leaked:
                raise RuntimeError(f"Blind projection leaked forbidden keys: {sorted(leaked)}")
            if not isinstance(match_view, BlindMatchView):
                raise RuntimeError("Expected BlindMatchView for blind role.")
        elif match_view.role_view == "deaf":
            leaked = all_keys & _DEAF_FORBIDDEN_KEYS
            if leaked:
                raise RuntimeError(f"Deaf projection leaked forbidden keys: {sorted(leaked)}")
            if not isinstance(match_view, DeafMatchView):
                raise RuntimeError("Expected DeafMatchView for deaf role.")
        elif match_view.role_view == "mute":
            if "serial_code" in dumped:
                raise RuntimeError("Mute projection must not expose serial_code.")
            module_keys = _collect_dict_keys(dumped.get("modules", []))
            leaked_mod = module_keys & _MUTE_FORBIDDEN_MODULE_KEYS
            if leaked_mod:
                raise RuntimeError(f"Mute modules leaked visual keys: {sorted(leaked_mod)}")
            if not isinstance(match_view, MuteMatchView) or not match_view.manual.title:
                raise RuntimeError("Mute projection must include full Vietnamese manual.")
        elif match_view.role_view == "spectator":
            if "serial_code" in all_keys or "manual" in all_keys:
                raise RuntimeError("Spectator projection leaked serial_code or manual.")
            if not isinstance(match_view, SpectatorMatchView):
                raise RuntimeError("Expected SpectatorMatchView for spectator role.")

    if comms_feed is not None and match_view is not None:
        if match_view.role_view == "deaf" and comms_feed.voice_clips:
            raise RuntimeError("Deaf comms projection must never include audio voice_clips.")
        if match_view.role_view == "blind" and (
            comms_feed.mute_gestures or comms_feed.svg_strokes
        ):
            raise RuntimeError("Blind comms projection must strip visual gestures and SVG strokes.")


def _normalize_match_dict(match: dict[str, Any]) -> dict[str, Any]:
    """Ensure match dict exposes decoded 'state' even if raw SQLite row had 'state_json'."""
    if "state" not in match and isinstance(match.get("state_json"), str):
        copied = dict(match)
        copied["state"] = json.loads(match["state_json"])
        return copied
    return match


def project_match_for_role(
    match: dict[str, Any] | None,
    role_view: RoleViewType | None,
    *,
    now: float | None = None,
) -> RoleMatchView | None:
    """Project authoritative match record into strict role-specific view schema."""
    if match is None:
        return None
    effective_view: RoleViewType = "spectator" if role_view is None else role_view
    if effective_view not in VALID_ROLE_VIEWS:
        raise ValueError(f"Invalid role_view for match projection: {role_view!r}")

    normalized = _normalize_match_dict(match)
    projected = puzzle_engine.project_match_for_role(
        normalized,
        effective_view,
        now=now,
    )
    assert_role_projection_safe(projected)
    return projected


def project_comms_for_role(
    role_view: RoleViewType | None,
    *,
    store: CommsStore | None = None,
    now: float | None = None,
) -> CommsFeed:
    """Project ephemeral communications feed strictly allowed for role_view."""
    target_store = get_comms_store() if store is None else store
    effective_view: RoleViewType = "spectator" if role_view is None else role_view
    if effective_view not in VALID_ROLE_VIEWS:
        raise ValueError(f"Invalid role_view for comms projection: {role_view!r}")
    return target_store.get_feed_for_role(effective_view, now=now)


def build_room_state_for_viewer(
    *,
    session_token: str | None = None,
    demo_role: str | None = None,
    actor: ActorContext | None = None,
    match: Any = _AUTO_LOAD_MATCH,
    store: CommsStore | None = None,
    now: float | None = None,
    db_path: str | Path | None = None,
) -> RoomStateResponse:
    """Assemble complete role-filtered GET /api/state payload for the caller."""
    ts = time.time() if now is None else float(now)
    ctx = (
        actor
        if actor is not None
        else resolve_actor_context(
            session_token,
            demo_role=demo_role,
            now=ts,
            db_path=db_path,
        )
    )
    room = db.get_room_config(db_path=db_path)
    seats = db.get_seats_map(
        viewer_token=ctx.session_token if ctx.authenticated else None,
        now=ts,
        auto_release_stale=False,
        db_path=db_path,
    )
    unlocked_levels = db.get_unlocked_levels(db_path=db_path)

    raw_match = (
        db.get_active_match(db_path=db_path)
        if match is _AUTO_LOAD_MATCH
        else match
    )
    projected_match = project_match_for_role(raw_match, ctx.role_view, now=ts)
    projected_comms = project_comms_for_role(ctx.role_view, store=store, now=ts)
    assert_role_projection_safe(projected_match, projected_comms)

    return RoomStateResponse(
        server_time=ts,
        room=room,
        seats=seats,
        viewer=ctx.to_viewer_info(),
        unlocked_levels=unlocked_levels,
        match=projected_match,
        comms=projected_comms,
    )
