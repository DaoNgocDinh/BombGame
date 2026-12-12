"""Ephemeral communications router: Walkie-Talkie voice, quick chat, gestures, SVG drawing, and slap."""

from __future__ import annotations

import inspect
import math
from collections.abc import Callable
from typing import Any, TypeVar

from fastapi import APIRouter, Header, HTTPException, Request, Response, status
from pydantic import BaseModel, ValidationError

from ..comms_store import (
    ALLOWED_VOICE_MIME,
    DEFAULT_STROKE_COLOR,
    MAX_STROKE_COLOR_LEN,
    MAX_STROKE_POINTS,
    MAX_VOICE_CLIP_BYTES,
    CommsStore,
    get_comms_store,
    normalize_voice_mime,
    parse_voice_duration_ms,
)
from ..rbac import ActorContext, SessionUnauthorizedError, enforce_role
from ..schemas import (
    DrawingRequest,
    DrawingResponse,
    GestureRequest,
    GestureResponse,
    QuickChatRequest,
    QuickChatResponse,
    SeatRole,
    SlapEvent,
    SlapResponse,
    VoiceUploadResponse,
)

router = APIRouter(tags=["comms"])

_ModelT = TypeVar("_ModelT", bound=BaseModel)


def _require_comms_role(
    session_token: str | None,
    allowed_roles: tuple[SeatRole, ...],
    *,
    demo_role: str | None = None,
) -> ActorContext:
    """Enforce seat/demo role for comms endpoints, mapping unauthenticated callers to 403."""
    try:
        return enforce_role(session_token, allowed_roles, demo_role=demo_role)
    except SessionUnauthorizedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc.detail),
        ) from exc


async def _parse_json_model(request: Request, model_cls: type[_ModelT]) -> _ModelT:
    """Parse request JSON into a Pydantic schema, returning HTTP 400 on malformed payloads."""
    try:
        raw_data = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Payload JSON không hợp lệ.",
        ) from exc

    if not isinstance(raw_data, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Payload JSON phải là một đối tượng.",
        )

    try:
        return model_cls.model_validate(raw_data)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Dữ liệu yêu cầu không hợp lệ.",
        ) from exc


def _call_with_supported_args(fn: Callable[..., Any], **candidates: Any) -> Any:
    """Invoke a store method passing only parameters accepted by its signature."""
    sig = inspect.signature(fn)
    accepts_var_kw = any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )
    pos_args: list[Any] = []
    kw_args: dict[str, Any] = {}
    for name, param in sig.parameters.items():
        if param.kind == inspect.Parameter.POSITIONAL_ONLY:
            if name in candidates:
                pos_args.append(candidates[name])
        elif param.kind in (
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
            inspect.Parameter.KEYWORD_ONLY,
        ):
            if name in candidates:
                kw_args[name] = candidates[name]
    if accepts_var_kw:
        for key, val in candidates.items():
            if key not in kw_args:
                kw_args[key] = val
    return fn(*pos_args, **kw_args)


def _validate_drawing_payload(payload: DrawingRequest) -> tuple[str, list[list[float]] | None]:
    """Validate drawing color and coordinate list, returning normalized (color, points)."""
    if payload.color is None:
        normalized_color = DEFAULT_STROKE_COLOR
    else:
        normalized_color = payload.color.strip()
        if not normalized_color or len(normalized_color) > MAX_STROKE_COLOR_LEN:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Màu nét vẽ SVG không hợp lệ.",
            )

    if payload.action == "clear":
        return normalized_color, None

    if not payload.points or len(payload.points) > MAX_STROKE_POINTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nét vẽ SVG phải chứa từ 1 đến 2000 tọa độ điểm.",
        )

    cleaned_points: list[list[float]] = []
    for pt in payload.points:
        if not isinstance(pt, list) or len(pt) != 2:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Mỗi điểm trong nét vẽ SVG phải có đúng 2 tọa độ [x, y].",
            )
        x_val, y_val = float(pt[0]), float(pt[1])
        if not (math.isfinite(x_val) and math.isfinite(y_val)):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Tọa độ điểm SVG phải là số hữu hạn.",
            )
        cleaned_points.append([x_val, y_val])

    return normalized_color, cleaned_points


def _apply_store_drawing(
    store: CommsStore,
    payload: DrawingRequest,
    *,
    color: str,
    points: list[list[float]] | None,
    sender_role: str | None,
    sender_name: str,
) -> DrawingResponse:
    """Update Mute SVG canvas strokes through CommsStore."""
    for combined_name in ("apply_drawing", "update_drawing", "handle_drawing", "process_drawing"):
        method = getattr(store, combined_name, None)
        if callable(method):
            result = _call_with_supported_args(
                method,
                action=payload.action,
                color=color,
                points=points,
                sender_role=sender_role,
                sender_name=sender_name,
                request=payload,
                payload=payload,
            )
            if isinstance(result, DrawingResponse):
                return result
            strokes = store.svg_strokes()
            return DrawingResponse(
                ok=True,
                action=payload.action,
                stroke_count=len(strokes),
                strokes=strokes,
            )

    if payload.action == "clear":
        for clear_name in ("clear_svg_strokes", "clear_strokes", "clear_drawing"):
            method = getattr(store, clear_name, None)
            if callable(method):
                _call_with_supported_args(
                    method,
                    sender_role=sender_role,
                    sender_name=sender_name,
                )
                strokes = store.svg_strokes()
                return DrawingResponse(
                    ok=True,
                    action="clear",
                    stroke_count=len(strokes),
                    strokes=strokes,
                )
    else:
        for add_name in ("add_svg_stroke", "add_stroke", "append_svg_stroke", "append_stroke"):
            method = getattr(store, add_name, None)
            if callable(method):
                _call_with_supported_args(
                    method,
                    points=points,
                    color=color,
                    sender_role=sender_role,
                    sender_name=sender_name,
                )
                strokes = store.svg_strokes()
                return DrawingResponse(
                    ok=True,
                    action="add_stroke",
                    stroke_count=len(strokes),
                    strokes=strokes,
                )

    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Bộ nhớ bảng vẽ SVG chưa sẵn sàng.",
    )


def _record_store_slap(
    store: CommsStore,
    *,
    sender_role: str | None,
    sender_name: str,
) -> SlapResponse:
    """Record a Mute teammate Slap event through CommsStore."""
    for slap_name in ("add_slap", "add_slap_event", "trigger_slap", "record_slap"):
        method = getattr(store, slap_name, None)
        if callable(method):
            result = _call_with_supported_args(
                method,
                sender_role=sender_role,
                sender_name=sender_name,
            )
            if isinstance(result, SlapResponse):
                return result
            if isinstance(result, SlapEvent):
                return SlapResponse(ok=True, slap=result)
            events = store.slap_events()
            if events:
                return SlapResponse(ok=True, slap=events[-1])

    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Bộ nhớ sự kiện tát đồng đội chưa sẵn sàng.",
    )


@router.post(
    "/api/comms/voice",
    response_model=VoiceUploadResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_voice_clip(
    request: Request,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
    x_duration_ms: str | None = Header(default=None, alias="X-Duration-Ms"),
) -> VoiceUploadResponse:
    """Accept raw audio/webm binary push-to-talk clip (deaf->blind or blind->mute)."""
    actor = _require_comms_role(
        x_session_token,
        ("deaf", "blind"),
        demo_role=x_demo_role,
    )

    audio_bytes = await request.body()
    if len(audio_bytes) > MAX_VOICE_CLIP_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Clip thoại vượt quá giới hạn tối đa 512 KB.",
        )

    raw_content_type = request.headers.get("content-type")
    if raw_content_type is None or not raw_content_type.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Thiếu header Content-Type: audio/webm.",
        )
    normalized_mime = normalize_voice_mime(raw_content_type)
    if normalized_mime != ALLOWED_VOICE_MIME:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Định dạng âm thanh không hợp lệ (chỉ chấp nhận audio/webm).",
        )

    if x_duration_ms is None or not str(x_duration_ms).strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Thiếu header X-Duration-Ms (300..10000 ms).",
        )
    duration_ms = parse_voice_duration_ms(x_duration_ms)

    if len(audio_bytes) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Dữ liệu clip thoại audio/webm không được rỗng.",
        )

    default_name = "Khỉ Điếc" if actor.effective_role == "deaf" else "Khỉ Mù"
    sender_name = actor.display_name or default_name
    store = get_comms_store()
    stored = store.add_voice_clip(
        actor.effective_role,
        sender_name=sender_name,
        audio_bytes=audio_bytes,
        duration_ms=duration_ms,
        mime_type=normalized_mime,
    )
    return VoiceUploadResponse(ok=True, clip=stored.to_meta())


@router.get("/api/comms/voice/{clip_id}")
def download_voice_clip(
    clip_id: str,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> Response:
    """Stream raw audio/webm binary to the authorized target role only (deaf always 403)."""
    actor = _require_comms_role(
        x_session_token,
        ("blind", "mute"),
        demo_role=x_demo_role,
    )
    store = get_comms_store()
    stored = store.get_voice_clip_for_role(clip_id, actor.effective_role)
    return Response(
        content=stored.audio_bytes,
        media_type=stored.mime_type,
        headers={
            "Cache-Control": "no-store",
            "X-Duration-Ms": str(stored.duration_ms),
            "X-Sender-Role": stored.sender_role,
        },
    )


@router.post(
    "/api/comms/chat",
    response_model=QuickChatResponse,
    status_code=status.HTTP_201_CREATED,
)
async def post_quick_chat(
    request: Request,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> QuickChatResponse:
    """Queue fallback text instruction from Deaf to Blind."""
    actor = _require_comms_role(
        x_session_token,
        ("deaf",),
        demo_role=x_demo_role,
    )
    payload = await _parse_json_model(request, QuickChatRequest)
    store = get_comms_store()
    message = store.add_quick_chat(
        payload.text,
        sender_role=actor.effective_role,
        sender_name=actor.display_name or "Khỉ Điếc",
    )
    return QuickChatResponse(ok=True, message=message)


@router.post("/api/comms/gesture", response_model=GestureResponse)
async def post_mute_gesture(
    request: Request,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> GestureResponse:
    """Broadcast a Mute gesture/emote (color, 1-5 fingers, or action) to Deaf."""
    actor = _require_comms_role(
        x_session_token,
        ("mute",),
        demo_role=x_demo_role,
    )
    payload = await _parse_json_model(request, GestureRequest)
    store = get_comms_store()
    gesture = store.add_gesture(
        payload.category,
        payload.value,
        sender_role=actor.effective_role,
        sender_name=actor.display_name or "Khỉ Câm",
    )
    return GestureResponse(ok=True, gesture=gesture)


@router.post("/api/comms/drawing", response_model=DrawingResponse)
async def post_mute_drawing(
    request: Request,
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> DrawingResponse:
    """Append a freehand SVG stroke or clear the Mute drawing canvas visible to Deaf."""
    actor = _require_comms_role(
        x_session_token,
        ("mute",),
        demo_role=x_demo_role,
    )
    payload = await _parse_json_model(request, DrawingRequest)
    color, points = _validate_drawing_payload(payload)
    store = get_comms_store()
    return _apply_store_drawing(
        store,
        payload,
        color=color,
        points=points,
        sender_role=actor.effective_role,
        sender_name=actor.display_name or "Khỉ Câm",
    )


@router.post("/api/comms/slap", response_model=SlapResponse)
def post_mute_slap(
    x_session_token: str | None = Header(default=None, alias="X-Session-Token"),
    x_demo_role: str | None = Header(default=None, alias="X-Demo-Role"),
) -> SlapResponse:
    """Trigger a Mute Slap alert shaking screens and playing BOP SFX (muted for Deaf)."""
    actor = _require_comms_role(
        x_session_token,
        ("mute",),
        demo_role=x_demo_role,
    )
    store = get_comms_store()
    return _record_store_slap(
        store,
        sender_role=actor.effective_role,
        sender_name=actor.display_name or "Khỉ Câm",
    )
