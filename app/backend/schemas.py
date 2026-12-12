"""Pydantic v2 request and response schemas for Bombanana API."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

SeatRole = Literal["blind", "deaf", "mute"]
RoleViewType = Literal["blind", "deaf", "mute", "spectator"]
GameMode = Literal["campaign", "random"]
RandomDifficulty = Literal["easy", "medium", "chaos"]
RoomStatus = Literal["lobby", "playing", "won", "lost"]
MatchStatus = Literal["playing", "won", "lost"]
MatchOutcome = Literal["won", "lost"]
ModuleKind = Literal["wires", "button", "keypad", "simon"]
ModuleActionType = Literal[
    "cut_wire",
    "button_tap",
    "button_hold",
    "button_release",
    "press_keypad",
    "press_simon",
]
GestureCategory = Literal["color", "fingers", "action"]
DrawingAction = Literal["add_stroke", "clear"]
VoiceSenderRole = Literal["deaf", "blind"]
VoiceTargetRole = Literal["blind", "mute"]


class StrictSchema(BaseModel):
    """Base schema forbidding unexpected extra fields where appropriate."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------


class HealthResponse(BaseModel):
    """Health and SQLite foreign_keys readiness payload."""

    status: Literal["ok"] = "ok"
    foreign_keys: bool = True
    sqlite_ready: bool = True


# ---------------------------------------------------------------------------
# Lobby & Session Schemas
# ---------------------------------------------------------------------------


class SeatClaimRequest(StrictSchema):
    """Claim or switch to one of the 3 monkey seats with a trimmed display name."""

    display_name: str = Field(..., min_length=1, max_length=24)
    seat: SeatRole

    @field_validator("display_name", mode="before")
    @classmethod
    def _trim_display_name(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value


class SeatOccupant(BaseModel):
    """Public state of a single room seat (blind, deaf, or mute)."""

    seat: SeatRole
    occupied: bool = False
    display_name: str | None = None
    is_host: bool = False
    is_self: bool = False
    last_seen_at: float | None = None


class SeatClaimResponse(BaseModel):
    """Response after claiming or switching seats."""

    ok: bool = True
    session_token: str
    seat: SeatRole
    display_name: str
    is_host: bool = False


class SeatReleaseResponse(BaseModel):
    """Response after leaving the current seat."""

    ok: bool = True
    released: bool = True
    previous_seat: SeatRole | None = None
    session_token: str


class HeartbeatResponse(BaseModel):
    """Response confirming session heartbeat renewal."""

    ok: bool = True
    session_token: str
    seat: SeatRole | None = None
    display_name: str
    is_host: bool = False
    last_seen_at: float


# ---------------------------------------------------------------------------
# Host Control & Room Configuration Schemas
# ---------------------------------------------------------------------------


class HostUnlockRequest(StrictSchema):
    """Authenticate session as Host using HOST_PIN."""

    pin: str = Field(..., min_length=1, max_length=64)


class HostUnlockResponse(BaseModel):
    """Response granting Host privileges to the session."""

    ok: bool = True
    session_token: str
    display_name: str
    seat: SeatRole | None = None
    is_host: bool = True


class RoomConfig(BaseModel):
    """Singleton room configuration persisted in SQLite."""

    mode: GameMode = "campaign"
    campaign_level: int = Field(default=1, ge=1, le=5)
    random_difficulty: RandomDifficulty = "easy"
    demo_mode: bool = False
    status: RoomStatus = "lobby"
    active_match_id: str | None = None
    updated_at: float


class HostConfigUpdateRequest(StrictSchema):
    """Partial or full room configuration update by Host."""

    mode: GameMode | None = None
    campaign_level: int | None = Field(default=None, ge=1, le=5)
    random_difficulty: RandomDifficulty | None = None
    demo_mode: bool | None = None


class HostConfigResponse(BaseModel):
    """Updated room configuration response."""

    ok: bool = True
    room: RoomConfig


class HostKickRequest(StrictSchema):
    """Host request to kick an occupant from a seat and terminate their session."""

    seat: SeatRole


class HostKickResponse(BaseModel):
    """Result of kicking a seated player."""

    ok: bool = True
    kicked_seat: SeatRole
    kicked_name: str | None = None


class HostResetResponse(BaseModel):
    """Result of resetting the room back to lobby."""

    ok: bool = True
    room: RoomConfig


class HostStartResponse(BaseModel):
    """Result of starting a new solvable match."""

    ok: bool = True
    match_id: str
    status: MatchStatus = "playing"
    mode: GameMode
    campaign_level: int | None = None
    random_difficulty: RandomDifficulty | None = None
    demo_mode: bool = False
    duration_sec: int
    max_strikes: int


# ---------------------------------------------------------------------------
# Chaos & Defusal Action Schemas
# ---------------------------------------------------------------------------


class BlackoutState(BaseModel):
    """Current status of a Blackout chaos event."""

    active: bool = False
    flips_done: int = Field(default=0, ge=0)
    flips_required: int = Field(default=3, ge=1)
    started_at: float | None = None


class OverheatState(BaseModel):
    """Current status of an Overheat chaos event."""

    active: bool = False
    started_at: float | None = None
    deadline_at: float | None = None
    remaining_sec: float | None = None
    window_sec: float | None = None


class ChaosState(BaseModel):
    """Combined Chaos hazard state for the active match."""

    blackout_enabled: bool = False
    overheat_enabled: bool = False
    blackout: BlackoutState = Field(default_factory=BlackoutState)
    overheat: OverheatState = Field(default_factory=OverheatState)


class ChaosActionResponse(BaseModel):
    """Outcome of a blackout breaker flip or overheat pressure vent."""

    ok: bool = True
    event: Literal["blackout", "overheat"]
    cleared: bool
    flips_done: int | None = None
    flips_required: int | None = None
    strikes: int = Field(..., ge=0)
    max_strikes: int
    match_status: MatchStatus
    message: str = ""


class ModuleActionRequest(StrictSchema):
    """Blind monkey action payload targeting a specific bomb module."""

    action_type: ModuleActionType
    wire_index: int | None = Field(default=None, ge=1, le=6)
    key_index: int | None = Field(default=None, ge=0, le=3)
    simon_index: int | None = Field(default=None, ge=1, le=4)


class ModuleActionResponse(BaseModel):
    """Evaluated result of a bomb defusal action."""

    ok: bool = True
    module_id: str
    module_kind: ModuleKind
    action_type: ModuleActionType
    solved: bool
    strike_added: bool = False
    strikes: int = Field(..., ge=0)
    max_strikes: int
    match_status: MatchStatus
    is_held: bool = False
    simon_stage: int | None = None
    simon_progress: int | None = None
    unlocked_next_level: int | None = None
    message: str = ""


# ---------------------------------------------------------------------------
# Asymmetric Role Module & Manual Views (ADR-03)
# ---------------------------------------------------------------------------


class BlindWireItem(BaseModel):
    """Tactile wire projection for Blind (no color information)."""

    wire_index: int = Field(..., ge=1, le=6)
    is_cut: bool = False


class BlindWiresModuleView(BaseModel):
    """Blind view of the Wires module."""

    module_id: str
    kind: Literal["wires"] = "wires"
    solved: bool = False
    wire_count: int = Field(..., ge=3, le=6)
    wires: list[BlindWireItem]


class BlindButtonModuleView(BaseModel):
    """Blind view of the Big Button module (no color/label/strip color)."""

    module_id: str
    kind: Literal["button"] = "button"
    solved: bool = False
    is_held: bool = False


class BlindKeypadKeyItem(BaseModel):
    """Tactile keypad button for Blind (raised Braille dots only, no symbol)."""

    key_index: int = Field(..., ge=0, le=3)
    pressed: bool = False
    braille_dots: list[int] = Field(default_factory=list)


class BlindKeypadModuleView(BaseModel):
    """Blind view of the Keypad module."""

    module_id: str
    kind: Literal["keypad"] = "keypad"
    solved: bool = False
    keys: list[BlindKeypadKeyItem]


class BlindSimonPadItem(BaseModel):
    """Tactile numbered pad for Blind Simon module (no color)."""

    simon_index: int = Field(..., ge=1, le=4)


class BlindSimonModuleView(BaseModel):
    """Blind view of the Simon Banana module (no colors or visual flashes)."""

    module_id: str
    kind: Literal["simon"] = "simon"
    solved: bool = False
    stage: int = Field(default=1, ge=1)
    total_stages: int = Field(default=3, ge=1)
    input_progress: int = Field(default=0, ge=0)
    pads: list[BlindSimonPadItem]


BlindModuleView = Annotated[
    BlindWiresModuleView
    | BlindButtonModuleView
    | BlindKeypadModuleView
    | BlindSimonModuleView,
    Field(discriminator="kind"),
]


class DeafWireItem(BaseModel):
    """Visual wire projection for Deaf (includes color & Vietnamese label)."""

    wire_index: int = Field(..., ge=1, le=6)
    color: str
    color_label: str
    is_cut: bool = False


class DeafWiresModuleView(BaseModel):
    """Deaf visual view of the Wires module."""

    module_id: str
    kind: Literal["wires"] = "wires"
    solved: bool = False
    wire_count: int = Field(..., ge=3, le=6)
    wires: list[DeafWireItem]


class DeafButtonModuleView(BaseModel):
    """Deaf visual view of the Big Button module (color, text label, hold strip)."""

    module_id: str
    kind: Literal["button"] = "button"
    solved: bool = False
    color: str
    color_label: str
    label: str
    is_held: bool = False
    strip_color: str | None = None
    strip_color_label: str | None = None


class DeafKeypadKeyItem(BaseModel):
    """Visual keypad button for Deaf (jungle symbol + Braille dots)."""

    key_index: int = Field(..., ge=0, le=3)
    symbol_id: str
    symbol_label: str
    braille_dots: list[int] = Field(default_factory=list)
    pressed: bool = False


class DeafKeypadModuleView(BaseModel):
    """Deaf visual view of the Keypad module."""

    module_id: str
    kind: Literal["keypad"] = "keypad"
    solved: bool = False
    keys: list[DeafKeypadKeyItem]


class DeafSimonPadItem(BaseModel):
    """Visual colored pad for Deaf Simon module."""

    simon_index: int = Field(..., ge=1, le=4)
    color: str
    color_label: str


class DeafSimonModuleView(BaseModel):
    """Deaf visual view of the Simon Banana module including current flash sequence."""

    module_id: str
    kind: Literal["simon"] = "simon"
    solved: bool = False
    stage: int = Field(default=1, ge=1)
    total_stages: int = Field(default=3, ge=1)
    input_progress: int = Field(default=0, ge=0)
    pads: list[DeafSimonPadItem]
    flash_sequence: list[str] = Field(default_factory=list)
    flash_indices: list[int] = Field(default_factory=list)


DeafModuleView = Annotated[
    DeafWiresModuleView
    | DeafButtonModuleView
    | DeafKeypadModuleView
    | DeafSimonModuleView,
    Field(discriminator="kind"),
]


class MuteModuleSummaryView(BaseModel):
    """Non-visual progress summary of a module for Mute."""

    module_id: str
    kind: ModuleKind
    solved: bool = False


class ManualRuleItem(BaseModel):
    """Single conditional rule entry in the Vietnamese bomb manual."""

    condition: str
    instruction: str


class ManualSection(BaseModel):
    """Module-specific section in the dynamically generated bomb manual."""

    kind: ModuleKind
    title: str
    summary: str = ""
    rules: list[ManualRuleItem] = Field(default_factory=list)
    extra: dict[str, Any] = Field(default_factory=dict)


class BombManual(BaseModel):
    """Full Vietnamese defusal manual accessible exclusively to Mute."""

    edition: str
    title: str = "Cẩm Nang Gỡ Bom Chuối"
    sections: list[ManualSection] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class BaseMatchProjection(BaseModel):
    """Shared non-sensitive match fields across role projections."""

    match_id: str
    mode: GameMode
    campaign_level: int | None = None
    random_difficulty: RandomDifficulty | None = None
    demo_mode: bool = False
    status: MatchStatus
    duration_sec: int
    remaining_sec: float
    elapsed_sec: float
    strikes: int = Field(..., ge=0)
    max_strikes: int
    solved_count: int = Field(..., ge=0)
    total_modules: int = Field(..., ge=1)
    started_at: float
    ended_at: float | None = None
    unlocked_next_level: int | None = None
    chaos: ChaosState = Field(default_factory=ChaosState)


class BlindMatchView(BaseMatchProjection):
    """Match payload for Blind: strictly omits serial_code, colors, symbols, and manual."""

    role_view: Literal["blind"] = "blind"
    modules: list[BlindModuleView] = Field(default_factory=list)


class DeafMatchView(BaseMatchProjection):
    """Match payload for Deaf: includes serial_code and full visual modules, omits manual."""

    role_view: Literal["deaf"] = "deaf"
    serial_code: str
    modules: list[DeafModuleView] = Field(default_factory=list)


class MuteMatchView(BaseMatchProjection):
    """Match payload for Mute: includes full dynamic manual, omits bomb visuals/serial."""

    role_view: Literal["mute"] = "mute"
    modules: list[MuteModuleSummaryView] = Field(default_factory=list)
    manual: BombManual


class SpectatorMatchView(BaseMatchProjection):
    """Match payload for unseated lobby observers (no spoilers or manual)."""

    role_view: Literal["spectator"] = "spectator"
    modules: list[MuteModuleSummaryView] = Field(default_factory=list)


RoleMatchView = Annotated[
    BlindMatchView | DeafMatchView | MuteMatchView | SpectatorMatchView,
    Field(discriminator="role_view"),
]


# ---------------------------------------------------------------------------
# Ephemeral Communications Schemas (Walkie-Talkie, Chat, Gesture, SVG, Slap)
# ---------------------------------------------------------------------------


class VoiceClipMeta(BaseModel):
    """Metadata for an ephemeral audio/webm push-to-talk clip."""

    clip_id: str
    sender_role: VoiceSenderRole
    target_role: VoiceTargetRole
    sender_name: str
    mime_type: str = "audio/webm"
    size_bytes: int = Field(..., ge=1, le=524288)
    duration_ms: int = Field(..., ge=300, le=10000)
    created_at: float
    url: str


class VoiceUploadResponse(BaseModel):
    """Response returned on 201 Created after uploading a voice clip."""

    ok: bool = True
    clip: VoiceClipMeta


class QuickChatRequest(StrictSchema):
    """Deaf -> Blind fallback text instruction request."""

    text: str = Field(..., min_length=1, max_length=160)

    @field_validator("text", mode="before")
    @classmethod
    def _trim_text(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value


class QuickChatMessage(BaseModel):
    """Deaf -> Blind instruction message item."""

    msg_id: str
    sender_role: Literal["deaf"] = "deaf"
    sender_name: str
    text: str
    created_at: float


class QuickChatResponse(BaseModel):
    """Response returned on 201 Created after queueing a quick chat message."""

    ok: bool = True
    message: QuickChatMessage


class GestureRequest(StrictSchema):
    """Mute -> Deaf gesture/emote payload."""

    category: GestureCategory
    value: str = Field(..., min_length=1, max_length=32)

    @field_validator("value", mode="before")
    @classmethod
    def _trim_value(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value


class MuteGestureEvent(BaseModel):
    """Broadcast gesture item from Mute to Deaf."""

    gesture_id: str
    category: GestureCategory
    value: str
    sender_name: str = ""
    created_at: float


class GestureResponse(BaseModel):
    """Response confirming gesture dispatch."""

    ok: bool = True
    gesture: MuteGestureEvent


class DrawingRequest(StrictSchema):
    """Mute -> Deaf freehand SVG canvas update request."""

    action: DrawingAction
    color: str | None = Field(default="#FFD60A", max_length=32)
    points: list[list[float]] | None = None


class SvgStroke(BaseModel):
    """Single freehand SVG polyline stroke."""

    stroke_id: str
    color: str
    points: list[list[float]]
    created_at: float


class DrawingResponse(BaseModel):
    """Response after appending a stroke or clearing the Mute SVG canvas."""

    ok: bool = True
    action: DrawingAction
    stroke_count: int = Field(..., ge=0)
    strokes: list[SvgStroke] = Field(default_factory=list)


class SlapEvent(BaseModel):
    """Mute teammate alert event triggering screen shake and BOP SFX."""

    slap_id: str
    sender_name: str
    created_at: float


class SlapResponse(BaseModel):
    """Response confirming slap alert broadcast."""

    ok: bool = True
    slap: SlapEvent


class CommsFeed(BaseModel):
    """Role-filtered ephemeral communications feed included in GET /api/state."""

    voice_clips: list[VoiceClipMeta] = Field(default_factory=list)
    quick_chats: list[QuickChatMessage] = Field(default_factory=list)
    mute_gestures: list[MuteGestureEvent] = Field(default_factory=list)
    svg_strokes: list[SvgStroke] = Field(default_factory=list)
    slap_events: list[SlapEvent] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Poll State & Achievements Schemas
# ---------------------------------------------------------------------------


class ViewerSessionInfo(BaseModel):
    """Caller identity and effective role perspective for the current poll."""

    authenticated: bool = False
    display_name: str | None = None
    seat: SeatRole | None = None
    effective_role: SeatRole | None = None
    is_host: bool = False
    demo_role_override: SeatRole | None = None


class RoomStateResponse(BaseModel):
    """Complete 350ms polling state payload returned by GET /api/state."""

    server_time: float
    room: RoomConfig
    seats: dict[SeatRole, SeatOccupant]
    viewer: ViewerSessionInfo
    unlocked_levels: list[int] = Field(default_factory=lambda: [1])
    match: RoleMatchView | None = None
    comms: CommsFeed = Field(default_factory=CommsFeed)


class CampaignLevelProgress(BaseModel):
    """Unlock status and best record for one of the 5 Campaign levels."""

    level: int = Field(..., ge=1, le=5)
    title_vi: str = ""
    unlocked: bool
    best_time_sec: float | None = None
    best_team: dict[str, str] | None = None
    wins_count: int = Field(default=0, ge=0)
    updated_at: float


class LeaderboardEntry(BaseModel):
    """Top winning run entry persisted in SQLite."""

    rank: int = Field(..., ge=1)
    match_id: str
    mode: GameMode
    level_or_difficulty: str
    elapsed_sec: float = Field(..., ge=0)
    remaining_sec: float = Field(..., ge=0)
    strikes: int = Field(..., ge=0)
    max_strikes: int
    demo_mode: bool = False
    players: dict[str, str] = Field(default_factory=dict)
    finished_at: float


class MatchHistoryItem(BaseModel):
    """Completed match record persisted in SQLite match_history."""

    id: int
    match_id: str
    mode: GameMode
    level_or_difficulty: str
    outcome: MatchOutcome
    elapsed_sec: float = Field(..., ge=0)
    remaining_sec: float = Field(..., ge=0)
    strikes: int = Field(..., ge=0)
    max_strikes: int
    demo_mode: bool = False
    players: dict[str, str] = Field(default_factory=dict)
    finished_at: float


class AchievementsResponse(BaseModel):
    """Payload returned by GET /api/achievements."""

    campaign_progress: list[CampaignLevelProgress]
    unlocked_levels: list[int]
    leaderboard: list[LeaderboardEntry]
    match_history: list[MatchHistoryItem]


RoomStateResponse.model_rebuild()
AchievementsResponse.model_rebuild()
