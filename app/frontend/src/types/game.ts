/**
 * TypeScript domain & API contract types for BOMBANANA! — Ba Chú Khỉ Gỡ Bom Chuối.
 * Strictly aligned with app/backend/schemas.py and asymmetric RBAC projections (ADR-03).
 */

export type SeatRole = "blind" | "deaf" | "mute";
export type RoleViewType = "blind" | "deaf" | "mute" | "spectator";
export type GameMode = "campaign" | "random";
export type RandomDifficulty = "easy" | "medium" | "chaos";
export type RoomStatus = "lobby" | "playing" | "won" | "lost";
export type MatchStatus = "playing" | "won" | "lost";
export type MatchOutcome = "won" | "lost";
export type ModuleKind = "wires" | "button" | "keypad" | "simon";
export type ModuleActionType =
  | "cut_wire"
  | "button_tap"
  | "button_hold"
  | "button_release"
  | "press_keypad"
  | "press_simon";
export type GestureCategory = "color" | "fingers" | "action";
export type DrawingAction = "add_stroke" | "clear";
export type VoiceSenderRole = "deaf" | "blind";
export type VoiceTargetRole = "blind" | "mute";

export const SEAT_ROLES: readonly SeatRole[] = ["blind", "deaf", "mute"] as const;

export interface RoleMetadataVi {
  role: SeatRole;
  name: string;
  epithet: string;
  description: string;
  restrictions: string;
}

export const ROLE_META_VI: Record<SeatRole, RoleMetadataVi> = {
  blind: {
    role: "blind",
    name: "Khỉ Mù",
    epithet: "Đôi Tay Gỡ Bom",
    description: "Trực tiếp cắt dây, bấm nút, sờ chữ nổi Braille và xả áp suất bom.",
    restrictions: "Không thấy màu sắc, ký hiệu hay số seri; nghe Khỉ Điếc và nói bộ đàm cho Khỉ Câm.",
  },
  deaf: {
    role: "deaf",
    name: "Khỉ Điếc",
    epithet: "Đôi Mắt & Phiên Dịch",
    description: "Quan sát toàn bộ màu dây, ký hiệu rừng rậm, số seri, cầu dao điện và tín hiệu từ Khỉ Câm.",
    restrictions: "Tắt hoàn toàn mọi âm thanh; dùng bộ đàm hoặc tin nhắn nhanh chỉ đạo Khỉ Mù.",
  },
  mute: {
    role: "mute",
    name: "Khỉ Câm",
    epithet: "Bộ Não Cẩm Nang",
    description: "Đọc Cẩm nang gỡ bom tiếng Việt, nghe Khỉ Mù báo cáo và ra hiệu cho Khỉ Điếc.",
    restrictions: "Khóa cứng Mic & chat chữ; giao tiếp bằng vòng cử chỉ, bảng vẽ SVG và cú Tát cảnh báo.",
  },
};

export const GAME_MODE_LABELS_VI: Record<GameMode, string> = {
  campaign: "Chiến dịch 5 màn",
  random: "Ngẫu nhiên",
};

export const RANDOM_DIFFICULTY_META_VI: Record<
  RandomDifficulty,
  { label: string; summary: string }
> = {
  easy: {
    label: "Nhẹ",
    summary: "3 module • 210 giây • 3 mạng • Không sự cố Chaos",
  },
  medium: {
    label: "Căng",
    summary: "4 module • 225 giây • 3 mạng • Không sự cố Chaos",
  },
  chaos: {
    label: "Hỗn loạn",
    summary: "4 module • 240 giây • 2 mạng • Chập điện & Quá nhiệt",
  },
};

export const CAMPAIGN_LEVEL_META_VI: ReadonlyArray<{
  level: number;
  title: string;
  summary: string;
}> = [
  {
    level: 1,
    title: "Màn 1 — Khởi Động Rừng Chuối",
    summary: "2 module (Dây điện + Nút bấm) • 180 giây • 3 mạng",
  },
  {
    level: 2,
    title: "Màn 2 — Cổ Ngữ Rừng Xanh",
    summary: "3 module (Dây + Nút + Bàn phím) • 200 giây • 3 mạng",
  },
  {
    level: 3,
    title: "Màn 3 — Đêm Đen Chập Điện",
    summary: "3 module • 210 giây • 3 mạng • Sự cố Chập điện",
  },
  {
    level: 4,
    title: "Màn 4 — Lò Hơi Quá Nhiệt",
    summary: "4 module • 225 giây • 2 mạng • Sự cố Quá nhiệt",
  },
  {
    level: 5,
    title: "Màn 5 — Đại Náo Bom Chuối",
    summary: "4 module • 240 giây • 2 mạng • Chập điện & Quá nhiệt",
  },
];

/* --------------------------------------------------------------------------
 * Health
 * -------------------------------------------------------------------------- */

export interface HealthResponse {
  status: "ok";
  foreign_keys: boolean;
  sqlite_ready: boolean;
}

/* --------------------------------------------------------------------------
 * Lobby & Session
 * -------------------------------------------------------------------------- */

export interface SeatClaimRequest {
  display_name: string;
  seat: SeatRole;
}

export interface SeatOccupant {
  seat: SeatRole;
  occupied: boolean;
  display_name: string | null;
  is_host: boolean;
  is_self: boolean;
  last_seen_at: number | null;
}

export type SeatsMap = Record<SeatRole, SeatOccupant>;

export interface SeatClaimResponse {
  ok: boolean;
  session_token: string;
  seat: SeatRole;
  display_name: string;
  is_host: boolean;
}

export interface SeatReleaseResponse {
  ok: boolean;
  released: boolean;
  previous_seat: SeatRole | null;
  session_token: string;
}

export interface HeartbeatResponse {
  ok: boolean;
  session_token: string;
  seat: SeatRole | null;
  display_name: string;
  is_host: boolean;
  last_seen_at: number;
}

/* --------------------------------------------------------------------------
 * Host Control & Room Configuration
 * -------------------------------------------------------------------------- */

export interface HostUnlockRequest {
  pin: string;
}

export interface HostUnlockResponse {
  ok: boolean;
  session_token: string;
  display_name: string;
  seat: SeatRole | null;
  is_host: boolean;
}

export interface RoomConfig {
  mode: GameMode;
  campaign_level: number;
  random_difficulty: RandomDifficulty;
  demo_mode: boolean;
  status: RoomStatus;
  active_match_id: string | null;
  updated_at: number;
}

export interface HostConfigUpdateRequest {
  mode?: GameMode;
  campaign_level?: number;
  random_difficulty?: RandomDifficulty;
  demo_mode?: boolean;
}

export interface HostConfigResponse {
  ok: boolean;
  room: RoomConfig;
}

export interface HostKickRequest {
  seat: SeatRole;
}

export interface HostKickResponse {
  ok: boolean;
  kicked_seat: SeatRole;
  kicked_name: string | null;
}

export interface HostResetResponse {
  ok: boolean;
  room: RoomConfig;
}

export interface HostStartResponse {
  ok: boolean;
  match_id: string;
  status: MatchStatus;
  mode: GameMode;
  campaign_level: number | null;
  random_difficulty: RandomDifficulty | null;
  demo_mode: boolean;
  duration_sec: number;
  max_strikes: number;
}

/* --------------------------------------------------------------------------
 * Chaos & Bomb Module Actions
 * -------------------------------------------------------------------------- */

export interface BlackoutState {
  active: boolean;
  flips_done: number;
  flips_required: number;
  started_at: number | null;
}

export interface OverheatState {
  active: boolean;
  started_at: number | null;
  deadline_at: number | null;
  remaining_sec: number | null;
  window_sec: number | null;
}

export interface ChaosState {
  blackout_enabled: boolean;
  overheat_enabled: boolean;
  blackout: BlackoutState;
  overheat: OverheatState;
}

export interface ChaosActionResponse {
  ok: boolean;
  event: "blackout" | "overheat";
  cleared: boolean;
  flips_done?: number | null;
  flips_required?: number | null;
  strikes: number;
  max_strikes: number;
  match_status: MatchStatus;
  message: string;
}

export interface ModuleActionRequest {
  action_type: ModuleActionType;
  wire_index?: number | null;
  key_index?: number | null;
  simon_index?: number | null;
}

export interface ModuleActionResponse {
  ok: boolean;
  module_id: string;
  module_kind: ModuleKind;
  action_type: ModuleActionType;
  solved: boolean;
  strike_added: boolean;
  strikes: number;
  max_strikes: number;
  match_status: MatchStatus;
  is_held: boolean;
  simon_stage: number | null;
  simon_progress: number | null;
  unlocked_next_level: number | null;
  message: string;
}

/* --------------------------------------------------------------------------
 * Asymmetric Role Module Views (Blind / Deaf / Mute)
 * -------------------------------------------------------------------------- */

export interface BlindWireItem {
  wire_index: number;
  is_cut: boolean;
}

export interface BlindWiresModuleView {
  module_id: string;
  kind: "wires";
  solved: boolean;
  wire_count: number;
  wires: BlindWireItem[];
}

export interface BlindButtonModuleView {
  module_id: string;
  kind: "button";
  solved: boolean;
  is_held: boolean;
}

export interface BlindKeypadKeyItem {
  key_index: number;
  pressed: boolean;
  braille_dots: number[];
}

export interface BlindKeypadModuleView {
  module_id: string;
  kind: "keypad";
  solved: boolean;
  keys: BlindKeypadKeyItem[];
}

export interface BlindSimonPadItem {
  simon_index: number;
}

export interface BlindSimonModuleView {
  module_id: string;
  kind: "simon";
  solved: boolean;
  stage: number;
  total_stages: number;
  input_progress: number;
  pads: BlindSimonPadItem[];
}

export type BlindModuleView =
  | BlindWiresModuleView
  | BlindButtonModuleView
  | BlindKeypadModuleView
  | BlindSimonModuleView;

export interface DeafWireItem {
  wire_index: number;
  color: string;
  color_label: string;
  is_cut: boolean;
}

export interface DeafWiresModuleView {
  module_id: string;
  kind: "wires";
  solved: boolean;
  wire_count: number;
  wires: DeafWireItem[];
}

export interface DeafButtonModuleView {
  module_id: string;
  kind: "button";
  solved: boolean;
  color: string;
  color_label: string;
  label: string;
  is_held: boolean;
  strip_color: string | null;
  strip_color_label: string | null;
}

export interface DeafKeypadKeyItem {
  key_index: number;
  symbol_id: string;
  symbol_label: string;
  braille_dots: number[];
  pressed: boolean;
}

export interface DeafKeypadModuleView {
  module_id: string;
  kind: "keypad";
  solved: boolean;
  keys: DeafKeypadKeyItem[];
}

export interface DeafSimonPadItem {
  simon_index: number;
  color: string;
  color_label: string;
}

export interface DeafSimonModuleView {
  module_id: string;
  kind: "simon";
  solved: boolean;
  stage: number;
  total_stages: number;
  input_progress: number;
  pads: DeafSimonPadItem[];
  flash_sequence: string[];
  flash_indices: number[];
}

export type DeafModuleView =
  | DeafWiresModuleView
  | DeafButtonModuleView
  | DeafKeypadModuleView
  | DeafSimonModuleView;

export interface MuteModuleSummaryView {
  module_id: string;
  kind: ModuleKind;
  solved: boolean;
}

/* --------------------------------------------------------------------------
 * Dynamic Vietnamese Bomb Manual (Mute Exclusive)
 * -------------------------------------------------------------------------- */

export interface ManualRuleItem {
  condition: string;
  instruction: string;
}

export interface ManualSection {
  kind: ModuleKind;
  title: string;
  summary: string;
  rules: ManualRuleItem[];
  extra: Record<string, unknown>;
}

export interface BombManual {
  edition: string;
  title: string;
  sections: ManualSection[];
  notes: string[];
}

/* --------------------------------------------------------------------------
 * Role-Filtered Match Projections
 * -------------------------------------------------------------------------- */

export interface BaseMatchProjection {
  match_id: string;
  mode: GameMode;
  campaign_level: number | null;
  random_difficulty: RandomDifficulty | null;
  demo_mode: boolean;
  status: MatchStatus;
  duration_sec: number;
  remaining_sec: number;
  elapsed_sec: number;
  strikes: number;
  max_strikes: number;
  solved_count: number;
  total_modules: number;
  started_at: number;
  ended_at: number | null;
  unlocked_next_level: number | null;
  chaos: ChaosState;
}

export interface BlindMatchView extends BaseMatchProjection {
  role_view: "blind";
  modules: BlindModuleView[];
}

export interface DeafMatchView extends BaseMatchProjection {
  role_view: "deaf";
  serial_code: string;
  modules: DeafModuleView[];
}

export interface MuteMatchView extends BaseMatchProjection {
  role_view: "mute";
  modules: MuteModuleSummaryView[];
  manual: BombManual;
}

export interface SpectatorMatchView extends BaseMatchProjection {
  role_view: "spectator";
  modules: MuteModuleSummaryView[];
}

export type RoleMatchView =
  | BlindMatchView
  | DeafMatchView
  | MuteMatchView
  | SpectatorMatchView;

export function isBlindMatchView(
  match: RoleMatchView | null | undefined,
): match is BlindMatchView {
  return Boolean(match && match.role_view === "blind");
}

export function isDeafMatchView(
  match: RoleMatchView | null | undefined,
): match is DeafMatchView {
  return Boolean(match && match.role_view === "deaf");
}

export function isMuteMatchView(
  match: RoleMatchView | null | undefined,
): match is MuteMatchView {
  return Boolean(match && match.role_view === "mute");
}

export function isSpectatorMatchView(
  match: RoleMatchView | null | undefined,
): match is SpectatorMatchView {
  return Boolean(match && match.role_view === "spectator");
}

/* --------------------------------------------------------------------------
 * Ephemeral Communications (Walkie-Talkie, Quick Chat, Gesture, SVG, Slap)
 * -------------------------------------------------------------------------- */

export interface VoiceClipMeta {
  clip_id: string;
  sender_role: VoiceSenderRole;
  target_role: VoiceTargetRole;
  sender_name: string;
  mime_type: string;
  size_bytes: number;
  duration_ms: number;
  created_at: number;
  url: string;
}

export interface VoiceUploadResponse {
  ok: boolean;
  clip: VoiceClipMeta;
}

export interface QuickChatRequest {
  text: string;
}

export interface QuickChatMessage {
  msg_id: string;
  sender_role: "deaf";
  sender_name: string;
  text: string;
  created_at: number;
}

export interface QuickChatResponse {
  ok: boolean;
  message: QuickChatMessage;
}

export interface GestureRequest {
  category: GestureCategory;
  value: string;
}

export interface MuteGestureEvent {
  gesture_id: string;
  category: GestureCategory;
  value: string;
  sender_name: string;
  created_at: number;
}

export interface GestureResponse {
  ok: boolean;
  gesture: MuteGestureEvent;
}

export interface DrawingRequest {
  action: DrawingAction;
  color?: string | null;
  points?: number[][] | null;
}

export interface SvgStroke {
  stroke_id: string;
  color: string;
  points: number[][];
  created_at: number;
}

export interface DrawingResponse {
  ok: boolean;
  action: DrawingAction;
  stroke_count: number;
  strokes: SvgStroke[];
}

export interface SlapEvent {
  slap_id: string;
  sender_name: string;
  created_at: number;
}

export interface SlapResponse {
  ok: boolean;
  slap: SlapEvent;
}

export interface CommsFeed {
  voice_clips: VoiceClipMeta[];
  quick_chats: QuickChatMessage[];
  mute_gestures: MuteGestureEvent[];
  svg_strokes: SvgStroke[];
  slap_events: SlapEvent[];
}

/* --------------------------------------------------------------------------
 * Polling State (350ms) & Achievements / Leaderboard
 * -------------------------------------------------------------------------- */

export interface ViewerSessionInfo {
  authenticated: boolean;
  display_name: string | null;
  seat: SeatRole | null;
  effective_role: SeatRole | null;
  is_host: boolean;
  demo_role_override: SeatRole | null;
}

export interface RoomStateResponse {
  server_time: number;
  room: RoomConfig;
  seats: SeatsMap;
  viewer: ViewerSessionInfo;
  unlocked_levels: number[];
  match: RoleMatchView | null;
  comms: CommsFeed;
}

export interface CampaignLevelProgress {
  level: number;
  title_vi: string;
  unlocked: boolean;
  best_time_sec: number | null;
  best_team: Record<string, string> | null;
  wins_count: number;
  updated_at: number;
}

export interface LeaderboardEntry {
  rank: number;
  match_id: string;
  mode: GameMode;
  level_or_difficulty: string;
  elapsed_sec: number;
  remaining_sec: number;
  strikes: number;
  max_strikes: number;
  demo_mode: boolean;
  players: Record<string, string>;
  finished_at: number;
}

export interface MatchHistoryItem {
  id: number;
  match_id: string;
  mode: GameMode;
  level_or_difficulty: string;
  outcome: MatchOutcome;
  elapsed_sec: number;
  remaining_sec: number;
  strikes: number;
  max_strikes: number;
  demo_mode: boolean;
  players: Record<string, string>;
  finished_at: number;
}

export interface AchievementsResponse {
  campaign_progress: CampaignLevelProgress[];
  unlocked_levels: number[];
  leaderboard: LeaderboardEntry[];
  match_history: MatchHistoryItem[];
}
