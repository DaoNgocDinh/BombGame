import React, { useCallback, useMemo, useState } from "react";
import {
  ApiClientError,
  getDemoRole,
  kickSeat,
  setDemoRole,
} from "../api/client";
import { useSfxEngine } from "../audio/sfxEngine";
import {
  GAME_MODE_LABELS_VI,
  ROLE_META_VI,
  SEAT_ROLES,
  type RandomDifficulty,
  type RoleViewType,
  type RoomConfig,
  type RoomStateResponse,
  type RoomStatus,
  type SeatOccupant,
  type SeatRole,
  type SeatsMap,
} from "../types/game";
import {
  BombananaEmblem,
  LedCountdownTimer,
  RoleMonkeyIcon,
  StrikeIndicatorsSvg,
} from "./SvgPrimitives";

export interface HeaderBarProps {
  /** Toàn bộ trạng thái phòng từ GET /api/state (nguồn dữ liệu tiện lợi). */
  roomState?: RoomStateResponse | null;
  /** Cấu hình phòng hiện tại (ghi đè roomState.room nếu truyền riêng). */
  room?: RoomConfig | null;
  /** Bản đồ 3 ghế blind / deaf / mute (ghi đè roomState.seats nếu truyền riêng). */
  seats?: SeatsMap | null;
  /** Thông tin phiên & góc nhìn hiện tại của tab trình duyệt. */
  viewer?: RoomStateResponse["viewer"] | null;
  /** Trạng thái trận đấu đã lọc theo vai trò (nếu đang chơi hoặc vừa kết thúc). */
  match?: RoomStateResponse["match"] | null;
  /** Góc nhìn Demo đang chọn khi bật Chế độ Demo 1 người. */
  demoRole?: SeatRole | null;
  /** Callback khi Chủ phòng chuyển nhanh giữa 3 góc nhìn blind / deaf / mute. */
  onDemoRoleChange?: (role: SeatRole) => void;
  /** Trạng thái tắt tiếng Web Audio (nếu component cha quản lý trực tiếp). */
  audioMuted?: boolean;
  /** Callback bật/tắt âm thanh Web Audio (tự động khóa cứng khi ở góc nhìn Khỉ Điếc). */
  onToggleMute?: () => void;
  /** Mở hộp thoại nhập mã HOST_PIN / thông tin quyền Chủ phòng. */
  onOpenHostModal?: () => void;
  /** Mở hộp thoại Thành tích Chiến dịch, Kỷ lục & Bảng xếp hạng. */
  onOpenAchievementsModal?: () => void;
  /** Xử lý đuổi người chơi khỏi ghế (mặc định gọi POST /api/host/kick). */
  onKickSeat?: (seat: SeatRole) => void | Promise<void>;
  /** Ghế đang xử lý thao tác kick từ phía component cha. */
  kickingSeat?: SeatRole | null;
  /** Làm mới trạng thái phòng sau thao tác Host mặc định. */
  onRefreshState?: () => void | Promise<void>;
  /** Đẩy thông báo lỗi tiếng Việt lên banner/toast chung. */
  onError?: (messageVi: string) => void;
  /** Lớp CSS bổ sung cho thẻ header ngoài cùng. */
  className?: string;
}

interface MatchPresetPreview {
  durationSec: number;
  maxStrikes: number;
  moduleCount: number;
  modeBadgeVi: string;
}

const RANDOM_DIFFICULTY_LABELS_VI: Record<RandomDifficulty, string> = {
  easy: "Nhẹ",
  medium: "Căng",
  chaos: "Hỗn Loạn",
};

const ROOM_STATUS_META_VI: Record<
  RoomStatus,
  { label: string; tone: "lobby" | "playing" | "won" | "lost" }
> = {
  lobby: { label: "Sảnh Chờ", tone: "lobby" },
  playing: { label: "Đang Gỡ Bom", tone: "playing" },
  won: { label: "Đã Phá Giải", tone: "won" },
  lost: { label: "Bom Đã Nổ", tone: "lost" },
};

const ROLE_SHORT_EPITHET_VI: Record<SeatRole, string> = {
  blind: "Đôi Tay",
  deaf: "Đôi Mắt",
  mute: "Bộ Não",
};

function getPresetPreview(room: RoomConfig | null | undefined): MatchPresetPreview {
  if (!room || room.mode === "campaign") {
    const level = Math.min(5, Math.max(1, room?.campaign_level ?? 1));
    const campaignPresets: Record<
      number,
      { durationSec: number; maxStrikes: number; moduleCount: number }
    > = {
      1: { durationSec: 180, maxStrikes: 3, moduleCount: 2 },
      2: { durationSec: 200, maxStrikes: 3, moduleCount: 3 },
      3: { durationSec: 210, maxStrikes: 3, moduleCount: 3 },
      4: { durationSec: 225, maxStrikes: 2, moduleCount: 4 },
      5: { durationSec: 240, maxStrikes: 2, moduleCount: 4 },
    };
    const spec = campaignPresets[level] ?? campaignPresets[1];
    return {
      ...spec,
      modeBadgeVi: `${GAME_MODE_LABELS_VI.campaign} • Màn ${level}/5`,
    };
  }

  const diff: RandomDifficulty = room.random_difficulty ?? "easy";
  const randomPresets: Record<
    RandomDifficulty,
    { durationSec: number; maxStrikes: number; moduleCount: number }
  > = {
    easy: { durationSec: 210, maxStrikes: 3, moduleCount: 3 },
    medium: { durationSec: 225, maxStrikes: 3, moduleCount: 4 },
    chaos: { durationSec: 240, maxStrikes: 2, moduleCount: 4 },
  };
  const spec = randomPresets[diff] ?? randomPresets.easy;
  return {
    ...spec,
    modeBadgeVi: `${GAME_MODE_LABELS_VI.random} • ${RANDOM_DIFFICULTY_LABELS_VI[diff]}`,
  };
}

function createEmptySeat(seat: SeatRole): SeatOccupant {
  return {
    seat,
    occupied: false,
    display_name: null,
    is_host: false,
    is_self: false,
    last_seen_at: null,
  };
}

/* --------------------------------------------------------------------------
 * Crisp Inline SVG Icons (16-20px, zero external assets, zero raw emojis)
 * -------------------------------------------------------------------------- */

const VolumeOnSvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
);

const VolumeOffSvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <line x1="22" y1="9" x2="16" y2="15" />
    <line x1="16" y1="9" x2="22" y2="15" />
  </svg>
);

const VolumeLockedDeafSvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="10 5 6 8.5 2.5 8.5 2.5 14.5 6 14.5 10 18 10 5" />
    <rect x="14" y="12" width="8" height="7" rx="1.5" />
    <path d="M16 12v-2a2 2 0 1 1 4 0v2" />
  </svg>
);

const HostKeySvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="7.5" cy="15.5" r="4.5" />
    <path d="M10.7 12.3 21 2" />
    <path d="m17 6 3 3" />
    <path d="m14 9 2.5 2.5" />
  </svg>
);

const CrownSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 18h18l1-11-5.5 4.5L12 5 7.5 11.5 2 7l1 11Z" />
    <line x1="3" y1="21" x2="21" y2="21" />
  </svg>
);

const TrophySvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </svg>
);

const DemoSwitchSvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const ModuleCircuitSvg: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <rect x="9" y="9" width="6" height="6" />
    <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
  </svg>
);

const KickSeatSvg: React.FC = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <line x1="17" y1="8" x2="22" y2="13" />
    <line x1="22" y1="8" x2="17" y2="13" />
  </svg>
);

const HazardBoltSvg: React.FC = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

const HEADER_BAR_CSS = `
.hb-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-3);
  padding-bottom: var(--space-3);
}

.hb-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.hb-brand-col {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.hb-telemetry-box {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: 0.35rem 0.75rem;
  background: var(--bg-surface);
  border: 2px solid var(--border-subtle);
  border-radius: var(--radius-md);
  box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.5);
}

.hb-strikes-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.hb-strikes-label {
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.hb-actions-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.hb-role-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 40px;
  padding: 0.35rem 0.75rem;
  border-radius: var(--radius-md);
  border: 2px solid var(--border-strong);
  background: var(--bg-surface-elevated);
  color: var(--text-primary);
}

.hb-role-badge--blind {
  border-color: var(--primitive-steel-300);
  background: var(--blind-neutral-surface);
}

.hb-role-badge--deaf {
  border-color: var(--brand-primary);
  background: rgba(250, 204, 21, 0.12);
}

.hb-role-badge--mute {
  border-color: var(--brand-accent);
  background: rgba(74, 222, 128, 0.12);
}

.hb-role-text {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
}

.hb-role-title {
  font-family: var(--font-heading);
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--text-primary);
}

.hb-role-sub {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.hb-ctrl-btn {
  min-height: 40px;
  padding: 0.42rem 0.8rem;
  font-size: 0.85rem;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}

.hb-ctrl-btn--deaf-locked {
  background: var(--status-warning-bg);
  border-color: var(--status-warning);
  color: #FED7AA;
  opacity: 1 !important;
}

.hb-ctrl-btn--host-active {
  background: rgba(250, 204, 21, 0.16);
  border-color: var(--brand-primary);
  color: var(--brand-primary);
}

/* Demo 3-role Quick-Switcher Bar */
.hb-demo-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: 0.5rem 0.85rem;
  border-radius: var(--radius-md);
  border: 2px solid var(--brand-primary);
  background: linear-gradient(
    90deg,
    rgba(250, 204, 21, 0.14) 0%,
    rgba(27, 35, 30, 0.96) 55%,
    rgba(74, 222, 128, 0.12) 100%
  );
}

.hb-demo-title {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-family: var(--font-heading);
  font-size: 0.88rem;
  font-weight: 700;
  color: var(--brand-primary);
}

.hb-demo-tabs {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.hb-demo-tab {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 38px;
  padding: 0.35rem 0.75rem;
  border-radius: var(--radius-sm);
  border: 2px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-family: var(--font-heading);
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-arcade),
    border-color var(--duration-fast) var(--ease-arcade),
    color var(--duration-fast) var(--ease-arcade),
    transform var(--duration-fast) var(--ease-arcade);
}

.hb-demo-tab:hover:not(:disabled) {
  border-color: var(--brand-primary);
  color: var(--text-primary);
  transform: translateY(-1px);
}

.hb-demo-tab--active {
  background: var(--brand-primary);
  border-color: var(--primitive-banana-300);
  color: var(--on-brand-primary);
  box-shadow: 0 2px 0 rgba(0, 0, 0, 0.45);
}

.hb-demo-tab--active:hover:not(:disabled) {
  background: var(--brand-primary-hover);
  color: var(--on-brand-primary);
}

/* KPI & 3-Seat Presence Strip */
.hb-kpi-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-subtle);
}

.hb-kpi-pills {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.hb-status-pill {
  font-family: var(--font-heading);
  font-size: 0.8rem;
  font-weight: 700;
}

.hb-status-pill--lobby {
  border-color: var(--border-strong);
  color: var(--text-secondary);
}

.hb-status-pill--playing {
  border-color: var(--brand-primary);
  background: rgba(250, 204, 21, 0.14);
  color: var(--brand-primary);
}

.hb-status-pill--won {
  border-color: var(--status-success);
  background: var(--status-success-bg);
  color: var(--status-success);
}

.hb-status-pill--lost {
  border-color: var(--status-danger);
  background: var(--status-danger-bg);
  color: #FCA5A5;
}

.hb-hazard-pill {
  border-color: var(--status-danger);
  background: var(--status-danger-bg);
  color: #FECACA;
  font-weight: 700;
}

.hb-seats-strip {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.hb-seat-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  min-height: 34px;
  padding: 0.22rem 0.6rem;
  border-radius: var(--radius-pill);
  border: 1.5px solid var(--border-subtle);
  background: var(--bg-surface);
  font-size: 0.82rem;
  color: var(--text-muted);
}

.hb-seat-pill--occupied {
  border-color: var(--border-strong);
  background: var(--bg-surface-elevated);
  color: var(--text-primary);
}

.hb-seat-pill--self {
  border-color: var(--brand-accent);
  background: rgba(74, 222, 128, 0.13);
}

.hb-seat-role-name {
  font-family: var(--font-heading);
  font-weight: 700;
  color: var(--text-secondary);
}

.hb-seat-occupant {
  font-weight: 600;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hb-seat-tag {
  font-size: 0.72rem;
  font-weight: 700;
  padding: 0.06rem 0.38rem;
  border-radius: var(--radius-pill);
  background: rgba(74, 222, 128, 0.2);
  color: var(--brand-accent);
}

.hb-seat-host-icon {
  display: inline-flex;
  align-items: center;
  color: var(--brand-primary);
}

.hb-kick-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 26px;
  padding: 0.15rem 0.48rem;
  margin-left: 0.15rem;
  border-radius: var(--radius-pill);
  border: 1.5px solid var(--status-danger);
  background: var(--status-danger-bg);
  color: #FECACA;
  font-family: var(--font-heading);
  font-size: 0.73rem;
  font-weight: 700;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-arcade),
    color var(--duration-fast) var(--ease-arcade);
}

.hb-kick-btn:hover:not(:disabled) {
  background: var(--status-danger);
  color: #FFFFFF;
}

.hb-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 0.45rem 0.75rem;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--status-danger);
  background: var(--status-danger-bg);
  color: #FECACA;
  font-size: 0.84rem;
  font-weight: 600;
}

@media (max-width: 767px) {
  .hb-wrap {
    padding-top: var(--space-2);
    padding-bottom: var(--space-2);
  }

  .hb-top-row {
    gap: var(--space-2);
  }

  .hb-telemetry-box {
    order: 2;
    width: 100%;
    justify-content: space-between;
  }

  .hb-actions-row {
    order: 3;
    width: 100%;
    justify-content: space-between;
  }

  .hb-ctrl-btn {
    flex: 1 1 auto;
    padding: 0.4rem 0.6rem;
    font-size: 0.8rem;
  }

  .hb-demo-tabs {
    width: 100%;
  }

  .hb-demo-tab {
    flex: 1 1 calc(33.33% - 0.5rem);
    justify-content: center;
    padding: 0.35rem 0.45rem;
    font-size: 0.78rem;
  }
}
`;

export const HeaderBar: React.FC<HeaderBarProps> = ({
  roomState,
  room: roomProp,
  seats: seatsProp,
  viewer: viewerProp,
  match: matchProp,
  demoRole: demoRoleProp,
  onDemoRoleChange,
  audioMuted,
  onToggleMute,
  onOpenHostModal,
  onOpenAchievementsModal,
  onKickSeat,
  kickingSeat,
  onRefreshState,
  onError,
  className = "",
}) => {
  const room = roomProp ?? roomState?.room ?? null;
  const seats = seatsProp ?? roomState?.seats ?? null;
  const viewer = viewerProp ?? roomState?.viewer ?? null;
  const match = matchProp !== undefined ? matchProp : (roomState?.match ?? null);

  const [localDemoRole, setLocalDemoRole] = useState<SeatRole | null>(() =>
    getDemoRole(),
  );
  const [localKickingSeat, setLocalKickingSeat] = useState<SeatRole | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const isHost = Boolean(viewer?.is_host);
  const isDemoMode = Boolean(room?.demo_mode);

  const selectedDemoRole: SeatRole =
    demoRoleProp ??
    viewer?.demo_role_override ??
    localDemoRole ??
    viewer?.effective_role ??
    viewer?.seat ??
    "blind";

  const effectiveRole: SeatRole | null = useMemo(() => {
    if (isDemoMode && isHost) {
      return selectedDemoRole;
    }
    if (viewer?.effective_role) {
      return viewer.effective_role;
    }
    if (viewer?.seat) {
      return viewer.seat;
    }
    if (match && match.role_view !== "spectator") {
      return match.role_view;
    }
    return null;
  }, [isDemoMode, isHost, match, selectedDemoRole, viewer]);

  const roleViewForAudio: SeatRole | RoleViewType | null =
    effectiveRole ?? (match?.role_view ?? "spectator");

  const sfx = useSfxEngine(roleViewForAudio);
  const isDeafHardMuted = effectiveRole === "deaf" || sfx.hardMuted;
  const effectiveAudioMuted =
    isDeafHardMuted || (audioMuted !== undefined ? audioMuted : sfx.effectiveMuted);

  const preset = useMemo(() => getPresetPreview(room), [room]);

  const roomStatus: RoomStatus = room?.status ?? (match ? match.status : "lobby");
  const statusMeta = ROOM_STATUS_META_VI[roomStatus] ?? ROOM_STATUS_META_VI.lobby;
  const isMatchPlaying = match?.status === "playing";

  const displayRemainingSec = match ? match.remaining_sec : preset.durationSec;
  const displayStrikes = match ? match.strikes : 0;
  const displayMaxStrikes = match ? match.max_strikes : preset.maxStrikes;

  const seatList = useMemo(
    () =>
      SEAT_ROLES.map((role): SeatOccupant => {
        return seats?.[role] ?? createEmptySeat(role);
      }),
    [seats],
  );

  const occupiedCount = useMemo(
    () => seatList.filter((item) => item.occupied).length,
    [seatList],
  );

  const handleToggleAudio = useCallback(() => {
    if (isDeafHardMuted) {
      return;
    }
    if (onToggleMute) {
      onToggleMute();
      return;
    }
    void sfx.unlockAudio();
    sfx.toggleMute();
  }, [isDeafHardMuted, onToggleMute, sfx]);

  const handleSelectDemoRole = useCallback(
    (nextRole: SeatRole) => {
      setDemoRole(nextRole);
      setLocalDemoRole(nextRole);
      onDemoRoleChange?.(nextRole);
    },
    [onDemoRoleChange],
  );

  const handleKick = useCallback(
    async (seatRole: SeatRole) => {
      const activePending = kickingSeat ?? localKickingSeat;
      if (!isHost || activePending) {
        return;
      }
      setInlineError(null);
      setLocalKickingSeat(seatRole);
      try {
        if (onKickSeat) {
          await onKickSeat(seatRole);
        } else {
          await kickSeat(seatRole);
          await onRefreshState?.();
        }
      } catch (err) {
        const detail =
          err instanceof ApiClientError
            ? err.detail
            : err instanceof Error
              ? err.message
              : "Không thể đuổi người chơi khỏi ghế lúc này.";
        if (onError) {
          onError(detail);
        } else {
          setInlineError(detail);
        }
      } finally {
        setLocalKickingSeat(null);
      }
    },
    [isHost, kickingSeat, localKickingSeat, onError, onKickSeat, onRefreshState],
  );

  const activeRoleMeta = effectiveRole ? ROLE_META_VI[effectiveRole] : null;
  const activePendingKick = kickingSeat ?? localKickingSeat;
  const canSwitchDemo = viewer ? isHost : true;

  return (
    <header
      className={`bombanana-header ${className}`.trim()}
      aria-label="Thanh điều hướng và trạng thái phòng BOMBANANA"
    >
      <style>{HEADER_BAR_CSS}</style>
      <div className="bombanana-container hb-wrap">
        {/* Hàng 1: Biểu trưng BOMBANANA + Đồng hồ LED 7 đoạn & Strikes + Vai trò & Công cụ */}
        <div className="hb-top-row">
          <div className="hb-brand-col">
            <BombananaEmblem
              size={44}
              showWordmark={true}
              subtitleVi="Co-op 3 Chú Khỉ Gỡ Bom Chuối"
              title="BOMBANANA! — Game Co-op 3 Chú Khỉ Gỡ Bom"
            />
          </div>

          {/* Khung Đồng Hồ LED 7 Đoạn & Đèn Chỉ Báo Lỗi (Strikes) */}
          <div
            className="hb-telemetry-box"
            role="region"
            aria-label="Đồng hồ đếm ngược và số lỗi gỡ bom"
          >
            <LedCountdownTimer
              remainingSec={displayRemainingSec}
              size="sm"
              blinkColon={isMatchPlaying}
              showTenthsUnderTenSec={isMatchPlaying}
            />
            <div className="hb-strikes-box">
              <span className="hb-strikes-label">
                Lỗi {displayStrikes}/{displayMaxStrikes}
              </span>
              <StrikeIndicatorsSvg
                strikes={displayStrikes}
                maxStrikes={displayMaxStrikes}
                size={20}
              />
            </div>
          </div>

          {/* Huy hiệu Vai trò hiện tại + Nút Âm thanh + Thành tích + Chủ phòng */}
          <div className="hb-actions-row">
            <div
              className={`hb-role-badge ${
                effectiveRole ? `hb-role-badge--${effectiveRole}` : ""
              }`.trim()}
              data-testid="active-role-badge"
              title={
                activeRoleMeta
                  ? `${activeRoleMeta.name} (${activeRoleMeta.epithet}) — ${activeRoleMeta.restrictions}`
                  : "Bạn đang ở chế độ Khán giả, hãy chọn 1 trong 3 ghế ở Sảnh"
              }
            >
              <RoleMonkeyIcon role={effectiveRole ?? "spectator"} size={22} />
              <div className="hb-role-text">
                <span className="hb-role-title">
                  {activeRoleMeta
                    ? `${activeRoleMeta.name} • ${ROLE_SHORT_EPITHET_VI[activeRoleMeta.role]}`
                    : "Khán Giả"}
                </span>
                <span className="hb-role-sub">
                  {isDemoMode && isHost
                    ? "Góc nhìn Demo"
                    : viewer?.display_name
                      ? viewer.display_name
                      : "Chưa chọn ghế"}
                </span>
              </div>
            </div>

            {/* Nút bật/tắt Web Audio (Khóa cứng tắt loa đối với Khỉ Điếc) */}
            {isDeafHardMuted ? (
              <button
                type="button"
                className="arcade-btn hb-ctrl-btn hb-ctrl-btn--deaf-locked"
                disabled={true}
                aria-disabled="true"
                aria-pressed="true"
                data-testid="audio-toggle-btn"
                title="Khỉ Điếc bị khóa tắt loa hoàn toàn theo cơ chế bất đối xứng"
              >
                <VolumeLockedDeafSvg />
                <span>Khóa Tắt Loa (Khỉ Điếc)</span>
              </button>
            ) : (
              <button
                type="button"
                className="arcade-btn hb-ctrl-btn"
                onClick={handleToggleAudio}
                aria-pressed={effectiveAudioMuted}
                data-testid="audio-toggle-btn"
                title={
                  effectiveAudioMuted
                    ? "Bấm để bật lại hiệu ứng âm thanh Web Audio"
                    : "Bấm để tắt tiếng hiệu ứng âm thanh Web Audio"
                }
              >
                {effectiveAudioMuted ? <VolumeOffSvg /> : <VolumeOnSvg />}
                <span>
                  {effectiveAudioMuted ? "Âm Thanh: Tắt" : "Âm Thanh: Bật"}
                </span>
              </button>
            )}

            {/* Nút mở Hộp thoại Thành tích & Bảng xếp hạng */}
            <button
              type="button"
              className="arcade-btn hb-ctrl-btn"
              onClick={onOpenAchievementsModal}
              aria-haspopup="dialog"
              data-testid="open-achievements-btn"
              title="Xem tiến độ 5 màn Chiến dịch, kỷ lục và lịch sử trận đấu"
            >
              <TrophySvg />
              <span>Thành Tích</span>
            </button>

            {/* Nút mở Hộp thoại PIN Chủ phòng (Host Control) */}
            <button
              type="button"
              className={`arcade-btn hb-ctrl-btn ${
                isHost ? "hb-ctrl-btn--host-active" : ""
              }`.trim()}
              onClick={onOpenHostModal}
              aria-haspopup="dialog"
              data-testid="open-host-pin-btn"
              title={
                isHost
                  ? "Phiên của bạn đang có quyền Chủ phòng (Host)"
                  : "Nhập mã PIN Chủ phòng để mở khóa bảng điều khiển Host"
              }
            >
              {isHost ? <CrownSvg size={18} /> : <HostKeySvg />}
              <span>{isHost ? "Chủ Phòng" : "Mở Khóa Host"}</span>
            </button>
          </div>
        </div>

        {/* Hàng 2 (Chỉ hiện khi demo_mode = true): Thanh chuyển nhanh 3 góc nhìn Demo */}
        {isDemoMode && (
          <div
            className="hb-demo-bar"
            role="toolbar"
            aria-label="Thanh chuyển nhanh 3 góc nhìn Chế độ Demo 1 người"
            data-testid="demo-role-switcher"
          >
            <div className="hb-demo-title">
              <DemoSwitchSvg />
              <span>
                Chế Độ Demo 1 Người — Chọn nhanh góc nhìn để quan sát &amp; thao tác:
              </span>
            </div>
            <div className="hb-demo-tabs">
              {SEAT_ROLES.map((role) => {
                const meta = ROLE_META_VI[role];
                const isActive = selectedDemoRole === role;
                return (
                  <button
                    key={role}
                    type="button"
                    className={`hb-demo-tab ${
                      isActive ? "hb-demo-tab--active" : ""
                    }`.trim()}
                    aria-pressed={isActive}
                    disabled={!canSwitchDemo}
                    onClick={() => handleSelectDemoRole(role)}
                    data-testid={`demo-switch-${role}`}
                    title={
                      canSwitchDemo
                        ? `Chuyển sang góc nhìn ${meta.name} (${meta.epithet})`
                        : "Chỉ Chủ phòng mới được chuyển góc nhìn trong Chế độ Demo"
                    }
                  >
                    <RoleMonkeyIcon role={role} size={18} />
                    <span>
                      {meta.name} ({ROLE_SHORT_EPITHET_VI[role]})
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Hàng 3: Dải KPI Chế độ/Module & Trạng thái hiện diện 3 ghế + Nút Kick cho Host */}
        <div
          className="hb-kpi-strip"
          aria-label="Chỉ số ván đấu và danh sách 3 ghế trong phòng"
        >
          <div className="hb-kpi-pills">
            <span
              className={`arcade-pill hb-status-pill hb-status-pill--${statusMeta.tone}`}
            >
              {statusMeta.label}
            </span>

            <span className="arcade-pill">
              {preset.modeBadgeVi}
              {isDemoMode ? " • Demo 1 Người" : ""}
            </span>

            <span className="arcade-pill" data-testid="module-progress-pill">
              <ModuleCircuitSvg />
              <span>
                {match
                  ? `Module: ${match.solved_count}/${match.total_modules} Đã Gỡ`
                  : `Cấu Hình: ${preset.moduleCount} Module`}
              </span>
            </span>

            {match?.chaos?.blackout?.active && (
              <span className="arcade-pill hb-hazard-pill">
                <HazardBoltSvg />
                <span>
                  Mất Điện ({match.chaos.blackout.flips_done}/
                  {match.chaos.blackout.flips_required} Cầu Dao)
                </span>
              </span>
            )}

            {match?.chaos?.overheat?.active && (
              <span className="arcade-pill hb-hazard-pill">
                <HazardBoltSvg />
                <span>
                  Quá Nhiệt
                  {typeof match.chaos.overheat.remaining_sec === "number"
                    ? ` (${Math.ceil(match.chaos.overheat.remaining_sec)}s)`
                    : "!"}
                </span>
              </span>
            )}
          </div>

          {/* Dải hiện diện 3 ghế trực tuyến (blind / deaf / mute) + Nút Kick của Host */}
          <div className="hb-seats-strip" data-testid="seat-presence-strip">
            <span className="arcade-pill" title="Số lượng ghế đang có người ngồi">
              Ghế: {occupiedCount}/3
            </span>

            {seatList.map((occupant) => {
              const meta = ROLE_META_VI[occupant.seat];
              const isKickingThis = activePendingKick === occupant.seat;
              const pillClasses = [
                "hb-seat-pill",
                occupant.occupied ? "hb-seat-pill--occupied" : "",
                occupant.is_self ? "hb-seat-pill--self" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <div
                  key={occupant.seat}
                  className={pillClasses}
                  data-testid={`presence-seat-${occupant.seat}`}
                >
                  <RoleMonkeyIcon role={occupant.seat} size={17} />
                  <span className="hb-seat-role-name">{meta.name}:</span>
                  {occupant.occupied ? (
                    <>
                      <span
                        className="hb-seat-occupant"
                        title={occupant.display_name ?? "Người chơi"}
                      >
                        {occupant.display_name ?? "Người chơi"}
                      </span>
                      {occupant.is_self && (
                        <span className="hb-seat-tag">Bạn</span>
                      )}
                      {occupant.is_host && (
                        <span
                          className="hb-seat-host-icon"
                          title="Chủ phòng (Host)"
                        >
                          <CrownSvg size={14} />
                        </span>
                      )}
                      {isHost && (
                        <button
                          type="button"
                          className="hb-kick-btn"
                          disabled={occupant.is_self || Boolean(activePendingKick)}
                          onClick={() => void handleKick(occupant.seat)}
                          data-testid={`host-kick-${occupant.seat}`}
                          aria-label={
                            occupant.is_self
                              ? `Ghế ${meta.name} của bạn (dùng Rời ghế ở Sảnh để giữ quyền Host)`
                              : `Đuổi ${occupant.display_name ?? "người chơi"} khỏi ghế ${meta.name}`
                          }
                          title={
                            occupant.is_self
                              ? "Dùng nút Rời ghế ở Sảnh để rời ghế mà không mất phiên Chủ phòng"
                              : `Đuổi ${occupant.display_name ?? "người chơi"} khỏi ghế ${meta.name}`
                          }
                        >
                          <KickSeatSvg />
                          <span>{isKickingThis ? "Đang đuổi..." : "Đuổi"}</span>
                        </button>
                      )}
                    </>
                  ) : (
                    <span>Trống</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {inlineError && (
          <div className="hb-error-banner" role="alert">
            <span>{inlineError}</span>
            <button
              type="button"
              className="arcade-btn"
              style={{ minHeight: 28, padding: "0.15rem 0.6rem", fontSize: "0.78rem" }}
              onClick={() => setInlineError(null)}
            >
              Đóng
            </button>
          </div>
        )}
      </div>
    </header>
  );
};

export default HeaderBar;
