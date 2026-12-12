"""Bounded in-memory ephemeral communications ring store for Bombanana.

Manages match-scoped push-to-talk Walkie-Talkie clips (audio/webm, <=512 KB,
300-10000ms, max 20 clips, 60s TTL), Deaf->Blind quick text chat (max 30,
1-160 chars), Mute->Deaf gestures (max 20), Mute->Deaf freehand SVG strokes
(max 40), and Mute teammate Slap alerts (max 10). Cleared on match start/reset.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
import math
import threading
import time
from typing import Any
import uuid

from fastapi import HTTPException

from .schemas import (
    CommsFeed,
    DrawingAction,
    DrawingResponse,
    GestureCategory,
    MuteGestureEvent,
    QuickChatMessage,
    RoleViewType,
    SlapEvent,
    SvgStroke,
    VoiceClipMeta,
    VoiceSenderRole,
    VoiceTargetRole,
)

ALLOWED_VOICE_MIME = "audio/webm"
MAX_VOICE_CLIP_BYTES = 512 * 1024  # 524,288 bytes (512 KB)
MIN_VOICE_DURATION_MS = 300
MAX_VOICE_DURATION_MS = 10_000
MAX_VOICE_CLIPS = 20
VOICE_CLIP_TTL_SEC = 60.0

MAX_QUICK_CHATS = 30
MIN_QUICK_CHAT_LEN = 1
MAX_QUICK_CHAT_LEN = 160

MAX_MUTE_GESTURES = 20
ALLOWED_GESTURE_CATEGORIES: tuple[GestureCategory, ...] = ("color", "fingers", "action")
MAX_GESTURE_VALUE_LEN = 32
VALID_FINGER_VALUES: frozenset[str] = frozenset(
    {
        "1",
        "2",
        "3",
        "4",
        "5",
        "1 ngón",
        "2 ngón",
        "3 ngón",
        "4 ngón",
        "5 ngón",
        "finger_1",
        "finger_2",
        "finger_3",
        "finger_4",
        "finger_5",
        "fingers_1",
        "fingers_2",
        "fingers_3",
        "fingers_4",
        "fingers_5",
    }
)

MAX_SVG_STROKES = 40
DEFAULT_STROKE_COLOR = "#FFD60A"
MAX_STROKE_COLOR_LEN = 32
MAX_STROKE_POINTS = 2_000

MAX_SLAP_EVENTS = 10

VOICE_ROUTING_MAP: dict[VoiceSenderRole, VoiceTargetRole] = {
    "deaf": "blind",
    "blind": "mute",
}


def _can_role_hear_clip(clip: "StoredVoiceClip", viewer_role: str | None) -> bool:
    """Return True if viewer_role is allowed to receive/play the voice clip.

    - blind: hears Deaf's voice clips.
    - mute:  hears BOTH Deaf's and Blind's voice clips (so Deaf can describe the bomb to Mute!).
    - deaf / spectator / None: always False (Deaf is permanently deafened).
    """
    if viewer_role == "blind":
        return clip.sender_role == "deaf" or clip.target_role == "blind"
    if viewer_role == "mute":
        return clip.sender_role in ("deaf", "blind") or clip.target_role == "mute"
    return False

_UNSET = object()


class CommsError(HTTPException):
    """Base error for ephemeral communications validation and role guards."""

    status_code: int = 400

    def __init__(self, detail: str, *, status_code: int | None = None) -> None:
        code = self.status_code if status_code is None else status_code
        super().__init__(status_code=code, detail=detail)
        self.message = detail


class CommsValidationError(CommsError):
    """Raised on invalid MIME type, duration, chat text, gesture, or stroke payload (HTTP 400)."""

    status_code: int = 400


class CommsRoleForbiddenError(CommsError):
    """Raised when a role attempts an unauthorized communications action (HTTP 403)."""

    status_code: int = 403


class VoiceClipNotFoundError(CommsError):
    """Raised when a requested voice clip does not exist or has expired (HTTP 404)."""

    status_code: int = 404


class VoicePayloadTooLargeError(CommsError):
    """Raised when an uploaded audio/webm clip exceeds 512 KB (HTTP 413)."""

    status_code: int = 413


@dataclass(frozen=True)
class StoredVoiceClip:
    """In-memory voice clip entry storing raw audio/webm bytes and metadata."""

    clip_id: str
    sender_role: VoiceSenderRole
    target_role: VoiceTargetRole
    sender_name: str
    mime_type: str
    size_bytes: int
    duration_ms: int
    created_at: float
    audio_bytes: bytes
    url: str

    def to_meta(self) -> VoiceClipMeta:
        """Project clip record to public metadata excluding raw binary payload."""
        return VoiceClipMeta(
            clip_id=self.clip_id,
            sender_role=self.sender_role,
            target_role=self.target_role,
            sender_name=self.sender_name,
            mime_type=self.mime_type,
            size_bytes=self.size_bytes,
            duration_ms=self.duration_ms,
            created_at=self.created_at,
            url=self.url,
        )


def normalize_voice_mime(mime_type: str | None) -> str:
    """Validate Content-Type header and normalize audio/webm parameters."""
    if not isinstance(mime_type, str) or not mime_type.strip():
        raise CommsValidationError("Thiếu hoặc sai định dạng âm thanh; yêu cầu audio/webm.")
    base_mime = mime_type.split(";", 1)[0].strip().lower()
    if base_mime != ALLOWED_VOICE_MIME:
        raise CommsValidationError(
            f"Định dạng '{base_mime}' không hợp lệ; chỉ chấp nhận {ALLOWED_VOICE_MIME}."
        )
    return ALLOWED_VOICE_MIME


def parse_voice_duration_ms(duration_ms: int | str | None) -> int:
    """Parse and validate X-Duration-Ms within 300..10000ms inclusive."""
    if duration_ms is None or isinstance(duration_ms, bool):
        raise CommsValidationError("Thiếu thời lượng clip thoại (300-10000ms).")
    if isinstance(duration_ms, int):
        parsed = duration_ms
    elif isinstance(duration_ms, str):
        raw = duration_ms.strip()
        if not raw:
            raise CommsValidationError("Thời lượng clip thoại không được để trống.")
        try:
            parsed = int(raw)
        except ValueError as exc:
            raise CommsValidationError("Thời lượng clip thoại phải là số nguyên (ms).") from exc
    else:
        raise CommsValidationError("Thời lượng clip thoại không hợp lệ.")

    if parsed < MIN_VOICE_DURATION_MS or parsed > MAX_VOICE_DURATION_MS:
        raise CommsValidationError(
            f"Thời lượng clip thoại phải từ {MIN_VOICE_DURATION_MS} đến {MAX_VOICE_DURATION_MS}ms."
        )
    return parsed


def _normalize_sender_name(sender_name: str | None, fallback: str) -> str:
    if isinstance(sender_name, str):
        cleaned = sender_name.strip()
        if cleaned:
            return cleaned[:24]
    return fallback


class CommsStore:
    """Thread-safe in-memory bounded ring store for match communications."""

    def __init__(
        self,
        *,
        max_voice_clips: int = MAX_VOICE_CLIPS,
        voice_ttl_sec: float = VOICE_CLIP_TTL_SEC,
        max_quick_chats: int = MAX_QUICK_CHATS,
        max_mute_gestures: int = MAX_MUTE_GESTURES,
        max_svg_strokes: int = MAX_SVG_STROKES,
        max_slap_events: int = MAX_SLAP_EVENTS,
    ) -> None:
        self.max_voice_clips = max_voice_clips
        self.voice_ttl_sec = float(voice_ttl_sec)
        self.max_quick_chats = max_quick_chats
        self.max_mute_gestures = max_mute_gestures
        self.max_svg_strokes = max_svg_strokes
        self.max_slap_events = max_slap_events

        self._lock = threading.RLock()
        self._voice_clips: deque[StoredVoiceClip] = deque()
        self._quick_chats: deque[QuickChatMessage] = deque(maxlen=max_quick_chats)
        self._mute_gestures: deque[MuteGestureEvent] = deque(maxlen=max_mute_gestures)
        self._svg_strokes: deque[SvgStroke] = deque(maxlen=max_svg_strokes)
        self._slap_events: deque[SlapEvent] = deque(maxlen=max_slap_events)

    @staticmethod
    def _resolve_now(now: float | None) -> float:
        return time.time() if now is None else float(now)

    def clear(self) -> None:
        """Clear all ephemeral communications buffers on match start or room reset."""
        with self._lock:
            self._voice_clips.clear()
            self._quick_chats.clear()
            self._mute_gestures.clear()
            self._svg_strokes.clear()
            self._slap_events.clear()

    def reset(self) -> None:
        """Alias for clear() called during room/match lifecycle resets."""
        self.clear()

    # ------------------------------------------------------------------
    # Snapshot Properties
    # ------------------------------------------------------------------

    @property
    def voice_clips(self) -> list[StoredVoiceClip]:
        with self._lock:
            self._prune_voice_clips_unlocked(self._resolve_now(None))
            return list(self._voice_clips)

    @property
    def quick_chats(self) -> list[QuickChatMessage]:
        with self._lock:
            return list(self._quick_chats)

    @property
    def mute_gestures(self) -> list[MuteGestureEvent]:
        with self._lock:
            return list(self._mute_gestures)

    @property
    def svg_strokes(self) -> list[SvgStroke]:
        with self._lock:
            return list(self._svg_strokes)

    @property
    def slap_events(self) -> list[SlapEvent]:
        with self._lock:
            return list(self._slap_events)

    # ------------------------------------------------------------------
    # Walkie-Talkie Voice Clips (audio/webm, <=512 KB, 300-10000ms, max 20, 60s TTL)
    # ------------------------------------------------------------------

    def _prune_voice_clips_unlocked(self, ts: float) -> int:
        before = len(self._voice_clips)
        kept = [
            clip
            for clip in self._voice_clips
            if (ts - clip.created_at) <= self.voice_ttl_sec
        ]
        if len(kept) > self.max_voice_clips:
            kept = kept[-self.max_voice_clips :]
        self._voice_clips = deque(kept)
        return before - len(self._voice_clips)

    def prune_voice_clips(self, *, now: float | None = None) -> int:
        """Remove voice clips older than 60s TTL or exceeding max 20 ring capacity."""
        ts = self._resolve_now(now)
        with self._lock:
            return self._prune_voice_clips_unlocked(ts)

    def add_voice_clip(
        self,
        sender_role: str | None,
        sender_name: str = "Người chơi",
        audio_bytes: bytes = b"",
        duration_ms: int | str | None = None,
        *,
        mime_type: str | None = ALLOWED_VOICE_MIME,
        now: float | None = None,
    ) -> StoredVoiceClip:
        """Validate and store a directed Walkie-Talkie clip (deaf->blind or blind->mute)."""
        if sender_role not in VOICE_ROUTING_MAP:
            raise CommsRoleForbiddenError(
                "Chỉ Khỉ Điếc hoặc Khỉ Mù mới được phép gửi clip bộ đàm."
            )
        typed_sender: VoiceSenderRole = "deaf" if sender_role == "deaf" else "blind"
        target_role: VoiceTargetRole = VOICE_ROUTING_MAP[typed_sender]

        if not isinstance(audio_bytes, (bytes, bytearray, memoryview)):
            raise CommsValidationError("Dữ liệu âm thanh phải là chuỗi byte nhị phân.")
        raw_bytes = bytes(audio_bytes)
        size_bytes = len(raw_bytes)
        if size_bytes > MAX_VOICE_CLIP_BYTES:
            raise VoicePayloadTooLargeError(
                f"Clip thoại vượt giới hạn tối đa {MAX_VOICE_CLIP_BYTES} byte (512 KB)."
            )
        if size_bytes == 0:
            raise CommsValidationError("Clip thoại rỗng.")

        normalized_mime = normalize_voice_mime(mime_type)
        validated_duration = parse_voice_duration_ms(duration_ms)
        ts = self._resolve_now(now)
        clip_id = f"vc_{uuid.uuid4().hex[:12]}"
        fallback_label = "Khỉ Điếc" if typed_sender == "deaf" else "Khỉ Mù"

        clip = StoredVoiceClip(
            clip_id=clip_id,
            sender_role=typed_sender,
            target_role=target_role,
            sender_name=_normalize_sender_name(sender_name, fallback_label),
            mime_type=normalized_mime,
            size_bytes=size_bytes,
            duration_ms=validated_duration,
            created_at=ts,
            audio_bytes=raw_bytes,
            url=f"/api/comms/voice/{clip_id}",
        )

        with self._lock:
            self._prune_voice_clips_unlocked(ts)
            self._voice_clips.append(clip)
            while len(self._voice_clips) > self.max_voice_clips:
                self._voice_clips.popleft()
        return clip

    def get_voice_clip_for_role(
        self,
        clip_id: str,
        viewer_role: str | None,
        *,
        now: float | None = None,
    ) -> StoredVoiceClip:
        """Fetch a voice clip strictly for its authorized target recipient (deaf always 403)."""
        if viewer_role == "deaf" or viewer_role not in ("blind", "mute"):
            raise CommsRoleForbiddenError(
                "Vai trò hiện tại không có quyền nghe clip bộ đàm này."
            )
        ts = self._resolve_now(now)
        with self._lock:
            self._prune_voice_clips_unlocked(ts)
            found: StoredVoiceClip | None = None
            for clip in self._voice_clips:
                if clip.clip_id == clip_id:
                    found = clip
                    break

        if found is None:
            raise VoiceClipNotFoundError("Clip thoại không tồn tại hoặc đã hết hạn 60 giây.")
        if not _can_role_hear_clip(found, viewer_role):
            raise CommsRoleForbiddenError(
                "Clip thoại này không dành cho vai trò của bạn."
            )
        return found

    def get_voice_clip(
        self,
        clip_id: str,
        *,
        viewer_role: Any = _UNSET,
        now: float | None = None,
    ) -> StoredVoiceClip | None:
        """Lookup clip by ID; enforces recipient RBAC when viewer_role is supplied."""
        if viewer_role is not _UNSET:
            return self.get_voice_clip_for_role(clip_id, viewer_role, now=now)
        ts = self._resolve_now(now)
        with self._lock:
            self._prune_voice_clips_unlocked(ts)
            for clip in self._voice_clips:
                if clip.clip_id == clip_id:
                    return clip
        return None

    def list_voice_clips(
        self,
        *,
        target_role: VoiceTargetRole | None = None,
        now: float | None = None,
    ) -> list[VoiceClipMeta]:
        """Return non-expired voice clip metadata, optionally filtered by target_role."""
        ts = self._resolve_now(now)
        with self._lock:
            self._prune_voice_clips_unlocked(ts)
            items = [
                clip.to_meta()
                for clip in self._voice_clips
                if target_role is None or _can_role_hear_clip(clip, target_role)
            ]
        return items

    # ------------------------------------------------------------------
    # Quick Fallback Chat (deaf -> blind, max 30, 1..160 chars)
    # ------------------------------------------------------------------

    def add_quick_chat(
        self,
        text: str,
        *,
        sender_role: str | None = "deaf",
        sender_name: str = "Khỉ Điếc",
        now: float | None = None,
    ) -> QuickChatMessage:
        """Queue a fallback instruction chat message from Deaf to Blind."""
        if sender_role != "deaf":
            raise CommsRoleForbiddenError(
                "Chỉ Khỉ Điếc mới được gửi tin nhắn chỉ đạo nhanh."
            )
        if not isinstance(text, str):
            raise CommsValidationError("Nội dung tin nhắn phải là chuỗi ký tự.")
        cleaned = text.strip()
        if len(cleaned) < MIN_QUICK_CHAT_LEN or len(cleaned) > MAX_QUICK_CHAT_LEN:
            raise CommsValidationError(
                f"Tin nhắn phải có độ dài từ {MIN_QUICK_CHAT_LEN} đến {MAX_QUICK_CHAT_LEN} ký tự."
            )
        ts = self._resolve_now(now)
        msg = QuickChatMessage(
            msg_id=f"qc_{uuid.uuid4().hex[:12]}",
            sender_role="deaf",
            sender_name=_normalize_sender_name(sender_name, "Khỉ Điếc"),
            text=cleaned,
            created_at=ts,
        )
        with self._lock:
            self._quick_chats.append(msg)
        return msg

    def list_quick_chats(self) -> list[QuickChatMessage]:
        with self._lock:
            return list(self._quick_chats)

    # ------------------------------------------------------------------
    # Mute Gestures / Emotes (mute -> deaf, max 20)
    # ------------------------------------------------------------------

    def add_gesture(
        self,
        category: str,
        value: str,
        *,
        sender_role: str | None = "mute",
        sender_name: str = "Khỉ Câm",
        now: float | None = None,
    ) -> MuteGestureEvent:
        """Broadcast a Mute gesture/emote (color, 1-5 fingers, or action) to Deaf."""
        if sender_role != "mute":
            raise CommsRoleForbiddenError("Chỉ Khỉ Câm mới được gửi cử chỉ/emote.")
        if category not in ALLOWED_GESTURE_CATEGORIES:
            raise CommsValidationError(
                "Nhóm cử chỉ không hợp lệ; chỉ chấp nhận color, fingers hoặc action."
            )
        if not isinstance(value, str):
            raise CommsValidationError("Giá trị cử chỉ phải là chuỗi ký tự.")
        cleaned_value = value.strip()
        if not cleaned_value or len(cleaned_value) > MAX_GESTURE_VALUE_LEN:
            raise CommsValidationError(
                f"Giá trị cử chỉ phải từ 1 đến {MAX_GESTURE_VALUE_LEN} ký tự."
            )
        if category == "fingers" and cleaned_value.lower() not in VALID_FINGER_VALUES:
            raise CommsValidationError(
                "Cử chỉ số ngón tay chỉ chấp nhận từ 1 đến 5 ngón."
            )

        typed_cat: GestureCategory = (
            "color"
            if category == "color"
            else ("fingers" if category == "fingers" else "action")
        )
        ts = self._resolve_now(now)
        gesture = MuteGestureEvent(
            gesture_id=f"gs_{uuid.uuid4().hex[:12]}",
            category=typed_cat,
            value=cleaned_value,
            sender_name=_normalize_sender_name(sender_name, "Khỉ Câm"),
            created_at=ts,
        )
        with self._lock:
            self._mute_gestures.append(gesture)
        return gesture

    add_mute_gesture = add_gesture

    def list_mute_gestures(self) -> list[MuteGestureEvent]:
        with self._lock:
            return list(self._mute_gestures)

    # ------------------------------------------------------------------
    # Mute Freehand SVG Strokes (mute -> deaf, max 40)
    # ------------------------------------------------------------------

    def add_svg_stroke(
        self,
        points: list[list[float]] | None,
        *,
        color: str | None = DEFAULT_STROKE_COLOR,
        sender_role: str | None = "mute",
        now: float | None = None,
    ) -> SvgStroke:
        """Validate and append a freehand SVG polyline stroke from Mute."""
        if sender_role != "mute":
            raise CommsRoleForbiddenError("Chỉ Khỉ Câm mới được vẽ trên bảng SVG.")

        raw_color = DEFAULT_STROKE_COLOR if color is None else color
        if not isinstance(raw_color, str):
            raise CommsValidationError("Mã màu nét vẽ không hợp lệ.")
        cleaned_color = raw_color.strip()
        if not cleaned_color or len(cleaned_color) > MAX_STROKE_COLOR_LEN:
            raise CommsValidationError(
                f"Mã màu nét vẽ phải từ 1 đến {MAX_STROKE_COLOR_LEN} ký tự."
            )

        if not isinstance(points, (list, tuple)) or len(points) == 0:
            raise CommsValidationError("Nét vẽ SVG phải chứa ít nhất 1 tọa độ điểm.")
        if len(points) > MAX_STROKE_POINTS:
            raise CommsValidationError(
                f"Nét vẽ SVG vượt quá giới hạn {MAX_STROKE_POINTS} điểm."
            )

        normalized_points: list[list[float]] = []
        for pt in points:
            if not isinstance(pt, (list, tuple)) or len(pt) != 2:
                raise CommsValidationError("Mỗi điểm vẽ SVG phải là cặp tọa độ [x, y].")
            raw_x, raw_y = pt[0], pt[1]
            if (
                isinstance(raw_x, bool)
                or isinstance(raw_y, bool)
                or not isinstance(raw_x, (int, float))
                or not isinstance(raw_y, (int, float))
            ):
                raise CommsValidationError("Tọa độ điểm vẽ SVG phải là số thực hợp lệ.")
            fx, fy = float(raw_x), float(raw_y)
            if not (math.isfinite(fx) and math.isfinite(fy)):
                raise CommsValidationError("Tọa độ điểm vẽ SVG phải là số hữu hạn.")
            normalized_points.append([fx, fy])

        ts = self._resolve_now(now)
        stroke = SvgStroke(
            stroke_id=f"st_{uuid.uuid4().hex[:12]}",
            color=cleaned_color,
            points=normalized_points,
            created_at=ts,
        )
        with self._lock:
            self._svg_strokes.append(stroke)
        return stroke

    def clear_svg_strokes(self, *, sender_role: str | None = "mute") -> list[SvgStroke]:
        """Clear all freehand SVG strokes on the Mute canvas."""
        if sender_role != "mute":
            raise CommsRoleForbiddenError("Chỉ Khỉ Câm mới được xóa bảng vẽ SVG.")
        with self._lock:
            self._svg_strokes.clear()
            return []

    def apply_drawing(
        self,
        action: str,
        *,
        points: list[list[float]] | None = None,
        color: str | None = DEFAULT_STROKE_COLOR,
        sender_role: str | None = "mute",
        now: float | None = None,
    ) -> DrawingResponse:
        """Execute an add_stroke or clear drawing command from Mute."""
        if sender_role != "mute":
            raise CommsRoleForbiddenError("Chỉ Khỉ Câm mới được thao tác bảng vẽ SVG.")
        if action == "add_stroke":
            self.add_svg_stroke(points, color=color, sender_role=sender_role, now=now)
            typed_action: DrawingAction = "add_stroke"
        elif action == "clear":
            self.clear_svg_strokes(sender_role=sender_role)
            typed_action = "clear"
        else:
            raise CommsValidationError(
                "Hành động bảng vẽ không hợp lệ; chỉ chấp nhận add_stroke hoặc clear."
            )
        strokes = self.list_svg_strokes()
        return DrawingResponse(
            ok=True,
            action=typed_action,
            stroke_count=len(strokes),
            strokes=strokes,
        )

    def list_svg_strokes(self) -> list[SvgStroke]:
        with self._lock:
            return list(self._svg_strokes)

    # ------------------------------------------------------------------
    # Mute Slap Teammate Events (mute only, max 10)
    # ------------------------------------------------------------------

    def add_slap(
        self,
        sender_name: str = "Khỉ Câm",
        *,
        sender_role: str | None = "mute",
        now: float | None = None,
    ) -> SlapEvent:
        """Broadcast a Slap alert from Mute (shakes teammate screens + BOP SFX)."""
        if sender_role != "mute":
            raise CommsRoleForbiddenError("Chỉ Khỉ Câm mới được dùng nút Tát Đồng Đội.")
        ts = self._resolve_now(now)
        slap = SlapEvent(
            slap_id=f"sl_{uuid.uuid4().hex[:12]}",
            sender_name=_normalize_sender_name(sender_name, "Khỉ Câm"),
            created_at=ts,
        )
        with self._lock:
            self._slap_events.append(slap)
        return slap

    add_slap_event = add_slap

    def list_slap_events(self) -> list[SlapEvent]:
        with self._lock:
            return list(self._slap_events)

    # ------------------------------------------------------------------
    # Asymmetric Role Comms Projection
    # ------------------------------------------------------------------

    def get_feed_for_role(
        self,
        viewer_role: RoleViewType | None,
        *,
        now: float | None = None,
    ) -> CommsFeed:
        """Project ephemeral communications strictly allowed for viewer_role.

        - blind: receives deaf->blind voice clips, deaf->blind quick chats, and slap events.
                 Strictly strips mute_gestures and svg_strokes (prevents color/visual leaks).
        - deaf:  receives quick chats, mute gestures, SVG strokes, and slap events.
                 Strictly strips all voice_clips (deaf cannot hear audio).
        - mute:  receives blind->mute voice clips, own gestures, own SVG strokes, and slaps.
        - spectator/None: empty CommsFeed.
        """
        ts = self._resolve_now(now)
        with self._lock:
            self._prune_voice_clips_unlocked(ts)
            if viewer_role == "blind":
                return CommsFeed(
                    voice_clips=[
                        clip.to_meta()
                        for clip in self._voice_clips
                        if clip.target_role == "blind"
                    ],
                    quick_chats=list(self._quick_chats),
                    mute_gestures=[],
                    svg_strokes=[],
                    slap_events=list(self._slap_events),
                )
            if viewer_role == "deaf":
                return CommsFeed(
                    voice_clips=[],
                    quick_chats=list(self._quick_chats),
                    mute_gestures=list(self._mute_gestures),
                    svg_strokes=list(self._svg_strokes),
                    slap_events=list(self._slap_events),
                )
            if viewer_role == "mute":
                return CommsFeed(
                    voice_clips=[
                        clip.to_meta()
                        for clip in self._voice_clips
                        if _can_role_hear_clip(clip, "mute")
                    ],
                    quick_chats=list(self._quick_chats),
                    mute_gestures=list(self._mute_gestures),
                    svg_strokes=list(self._svg_strokes),
                    slap_events=list(self._slap_events),
                )
            return CommsFeed()

    project_for_role = get_feed_for_role


_DEFAULT_COMMS_STORE = CommsStore()


def get_comms_store() -> CommsStore:
    """Return the process-wide ephemeral communications ring store."""
    return _DEFAULT_COMMS_STORE


def reset_comms_store() -> None:
    """Clear all ephemeral communications in the process-wide store."""
    _DEFAULT_COMMS_STORE.clear()


comms_store = _DEFAULT_COMMS_STORE
