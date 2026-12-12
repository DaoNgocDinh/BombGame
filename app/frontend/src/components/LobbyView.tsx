import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiClientError,
  claimSeat,
  kickSeat,
  leaveSeat,
  resetRoom,
  startMatch,
  updateHostConfig,
} from "../api/client";
import {
  GAME_MODE_LABELS_VI,
  ROLE_META_VI,
  SEAT_ROLES,
  type GameMode,
  type HostConfigUpdateRequest,
  type HostStartResponse,
  type RandomDifficulty,
  type RoomConfig,
  type RoomStateResponse,
  type SeatOccupant,
  type SeatRole,
  type SeatsMap,
} from "../types/game";
import { RoleMonkeyIcon } from "./SvgPrimitives";

export const DISPLAY_NAME_MIN_LEN = 1;
export const DISPLAY_NAME_MAX_LEN = 24;
const DISPLAY_NAME_CACHE_KEY = "bombanana.display_name";

export interface LobbyViewProps {
  /** Toàn bộ dữ liệu trạng thái phòng từ GET /api/state (350ms polling). */
  roomState?: RoomStateResponse | null;
  /** Cấu hình phòng hiện tại (ghi đè roomState.room nếu truyền riêng). */
  room?: RoomConfig | null;
  /** Bản đồ 3 ghế blind / deaf / mute (ghi đè roomState.seats nếu truyền riêng). */
  seats?: SeatsMap | null;
  /** Thông tin phiên của tab hiện tại (ghi đè roomState.viewer nếu truyền riêng). */
  viewer?: RoomStateResponse["viewer"] | null;
  /** Danh sách các màn Chiến dịch đã mở khóa (mặc định từ roomState.unlocked_levels hoặc [1]). */
  unlockedLevels?: ReadonlyArray<number> | null;
  /** Kỷ lục thời gian tốt nhất (giây) theo từng màn Chiến dịch (1..5), nếu có. */
  bestTimesByLevel?: Readonly<Record<number, number | null | undefined>> | null;
  /** Cờ hiển thị khung xương tải dữ liệu lần đầu khi chưa có roomState. */
  isLoading?: boolean;
  /** Mở hộp thoại nhập mã HOST_PIN để mở khóa quyền Chủ phòng. */
  onOpenHostModal?: () => void;
  /** Mở hộp thoại Thành tích, Kỷ lục & Bảng xếp hạng. */
  onOpenAchievementsModal?: () => void;
  /** Ghi đè hành vi chọn/đổi ghế (mặc định gọi POST /api/lobby/seat). */
  onClaimSeat?: (seat: SeatRole, displayName: string) => void | Promise<void>;
  /** Ghi đè hành vi rời ghế hiện tại (mặc định gọi DELETE /api/lobby/seat). */
  onLeaveSeat?: () => void | Promise<void>;
  /** Ghi đè hành vi đuổi người chơi khỏi ghế (mặc định gọi POST /api/host/kick). */
  onKickSeat?: (seat: SeatRole) => void | Promise<void>;
  /** Ghi đè hành vi cập nhật cấu hình Host (mặc định gọi PUT /api/host/config). */
  onUpdateHostConfig?: (patch: HostConfigUpdateRequest) => void | Promise<void>;
  /** Ghi đè hành vi bắt đầu ván mới (mặc định gọi POST /api/host/start). */
  onStartMatch?: () => void | Promise<HostStartResponse | void>;
  /** Ghi đè hành vi reset phòng về Sảnh (mặc định gọi POST /api/host/reset). */
  onResetRoom?: () => void | Promise<void>;
  /** Làm mới trạng thái phòng ngay sau khi thực hiện thao tác thành công. */
  onRefreshState?: () => void | Promise<void>;
  /** Đẩy thông báo lỗi tiếng Việt lên tầng ứng dụng cha (nếu cần). */
  onError?: (messageVi: string) => void;
  /** Lớp CSS bổ sung cho vùng bao ngoài cùng. */
  className?: string;
}

interface CampaignLevelCardSpec {
  level: number;
  titleVi: string;
  modulesLabelVi: string;
  moduleCount: number;
  durationSec: number;
  maxStrikes: number;
  chaosTagsVi: readonly string[];
}

interface RandomDifficultyCardSpec {
  id: RandomDifficulty;
  titleVi: string;
  subtitleVi: string;
  moduleCount: number;
  durationSec: number;
  maxStrikes: number;
  chaosTagsVi: readonly string[];
}

const CAMPAIGN_LEVEL_SPECS: readonly CampaignLevelCardSpec[] = [
  {
    level: 1,
    titleVi: "Khởi Động Rừng Chuối",
    modulesLabelVi: "Dây dẫn + Nút bấm",
    moduleCount: 2,
    durationSec: 180,
    maxStrikes: 3,
    chaosTagsVi: [],
  },
  {
    level: 2,
    titleVi: "Mật Mã Cổ Tự",
    modulesLabelVi: "Dây + Nút + Bàn phím",
    moduleCount: 3,
    durationSec: 200,
    maxStrikes: 3,
    chaosTagsVi: [],
  },
  {
    level: 3,
    titleVi: "Đêm Rừng Mất Điện",
    modulesLabelVi: "3 Module ngẫu nhiên",
    moduleCount: 3,
    durationSec: 210,
    maxStrikes: 3,
    chaosTagsVi: ["Mất Điện"],
  },
  {
    level: 4,
    titleVi: "Lò Áp Suất Quá Nhiệt",
    modulesLabelVi: "Đủ 4 loại Module",
    moduleCount: 4,
    durationSec: 225,
    maxStrikes: 2,
    chaosTagsVi: ["Quá Nhiệt"],
  },
  {
    level: 5,
    titleVi: "Siêu Bom Chuối Tối Thượng",
    modulesLabelVi: "Đủ 4 loại Module",
    moduleCount: 4,
    durationSec: 240,
    maxStrikes: 2,
    chaosTagsVi: ["Mất Điện", "Quá Nhiệt"],
  },
] as const;

const RANDOM_DIFFICULTY_SPECS: readonly RandomDifficultyCardSpec[] = [
  {
    id: "easy",
    titleVi: "Nhẹ",
    subtitleVi: "Làm quen phối hợp bộ đàm & ký hiệu",
    moduleCount: 3,
    durationSec: 210,
    maxStrikes: 3,
    chaosTagsVi: [],
  },
  {
    id: "medium",
    titleVi: "Căng",
    subtitleVi: "Đủ 4 module với tổ hợp luật mới mỗi ván",
    moduleCount: 4,
    durationSec: 225,
    maxStrikes: 3,
    chaosTagsVi: [],
  },
  {
    id: "chaos",
    titleVi: "Hỗn Loạn",
    subtitleVi: "Áp lực tối đa kèm sự cố kép & chỉ 2 mạng",
    moduleCount: 4,
    durationSec: 240,
    maxStrikes: 2,
    chaosTagsVi: ["Mất Điện", "Quá Nhiệt"],
  },
] as const;

const ROLE_CAPABILITY_CHIPS_VI: Record<
  SeatRole,
  { canDoVi: string; restrictionChipVi: string }
> = {
  blind: {
    canDoVi: "Cắt dây, bấm nút, sờ chấm nổi Braille & xả áp Quá Nhiệt",
    restrictionChipVi: "Không thấy màu, ký hiệu & mã serial",
  },
  deaf: {
    canDoVi: "Quan sát toàn bộ màu sắc, ký hiệu, đèn Simon & gạt cầu dao",
    restrictionChipVi: "Khóa tắt loa hoàn toàn, không có Cẩm nang",
  },
  mute: {
    canDoVi: "Đọc Cẩm nang gỡ bom, gửi cử chỉ, vẽ bảng SVG & tát báo động",
    restrictionChipVi: "Khóa cứng Mic bộ đàm & khung chat chữ",
  },
};

function readCachedDisplayName(): string {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage.getItem(DISPLAY_NAME_CACHE_KEY) ?? "";
    }
  } catch {
    // Ignore restricted sessionStorage environments.
  }
  return "";
}

function writeCachedDisplayName(name: string): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      if (name.trim().length > 0) {
        window.sessionStorage.setItem(DISPLAY_NAME_CACHE_KEY, name.trim());
      }
    }
  } catch {
    // Ignore restricted sessionStorage environments.
  }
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

function validateDisplayNameVi(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (rawValue.length > 0 && trimmed.length === 0) {
    return "Tên hiển thị không được chỉ gồm khoảng trắng (cần từ 1 đến 24 ký tự).";
  }
  if (trimmed.length < DISPLAY_NAME_MIN_LEN) {
    return "Vui lòng nhập tên hiển thị từ 1 đến 24 ký tự trước khi chọn ghế.";
  }
  if (trimmed.length > DISPLAY_NAME_MAX_LEN) {
    return `Tên hiển thị vượt quá giới hạn 24 ký tự (hiện tại ${trimmed.length}/24 ký tự).`;
  }
  return null;
}

function formatBestTimeVi(seconds: number | null | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds - Math.floor(seconds)) * 10);
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return `${mm}:${ss}.${tenths}s`;
}

/* --------------------------------------------------------------------------
 * Crisp Inline SVG Icons (16-20px, zero external assets, zero raw emojis)
 * -------------------------------------------------------------------------- */

const UserTagSvg: React.FC = () => (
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
    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
);

const LockClosedSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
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
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

const UnlockCheckSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M20 6 9 17l-5-5" />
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

const KeyPinSvg: React.FC = () => (
  <svg
    width="17"
    height="17"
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

const SwitchSeatSvg: React.FC = () => (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m16 3 4 4-4 4" />
    <path d="M20 7H4" />
    <path d="m8 21-4-4 4-4" />
    <path d="M4 17h16" />
  </svg>
);

const LeaveSeatSvg: React.FC = () => (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
    <polyline points="16 17 21 12 16 7" />
    <line x1="21" y1="12" x2="9" y2="12" />
  </svg>
);

const KickOccupantSvg: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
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

const PlayBombSvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="6 3 20 12 6 21 6 3" />
  </svg>
);

const ResetRoomSvg: React.FC = () => (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
    <path d="M3 3v5h5" />
  </svg>
);

const HazardSparkSvg: React.FC = () => (
  <svg
    width="14"
    height="14"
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

const DemoEyeSvg: React.FC = () => (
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

const TrophyMiniSvg: React.FC = () => (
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
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </svg>
);

const AlertTriangleSvg: React.FC = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

const LOBBY_VIEW_CSS = `
.lv-root {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.lv-banner-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 0.75rem 1rem;
  border-radius: var(--radius-md);
  border: 2px solid var(--status-danger);
  background: var(--status-danger-bg);
  color: #FECACA;
  font-weight: 600;
}

.lv-banner-error__main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.lv-hero-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  background:
    radial-gradient(circle at 95% 15%, rgba(250, 204, 21, 0.1), transparent 42%),
    radial-gradient(circle at 8% 85%, rgba(74, 222, 128, 0.09), transparent 40%),
    var(--bg-surface);
}

.lv-hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.lv-hero-title-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  max-width: 720px;
}

.lv-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-family: var(--font-heading);
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--brand-primary);
}

.lv-title {
  font-size: clamp(1.45rem, 2.4vw, 2rem);
  color: var(--text-primary);
}

.lv-subtitle {
  font-size: 0.95rem;
  color: var(--text-secondary);
}

.lv-identity-box {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: var(--space-4);
  align-items: start;
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1.5px solid var(--border-subtle);
  background: var(--bg-surface-elevated);
}

.lv-field-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.lv-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.lv-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-family: var(--font-heading);
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text-primary);
}

.lv-char-counter {
  font-family: var(--font-mono);
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--text-muted);
}

.lv-char-counter--invalid {
  color: var(--primitive-crimson-400);
}

.lv-input-row {
  display: flex;
  align-items: stretch;
  gap: var(--space-2);
}

.lv-input--invalid {
  border-color: var(--status-danger) !important;
}

.lv-field-hint {
  font-size: 0.83rem;
  color: var(--text-muted);
}

.lv-field-error {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.85rem;
  font-weight: 700;
  color: #FCA5A5;
}

.lv-session-summary {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 0.75rem 0.95rem;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--border-subtle);
  background: var(--bg-surface);
}

.lv-session-status-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.lv-session-note {
  font-size: 0.83rem;
  color: var(--text-secondary);
}

/* 3 Interactive Seat Cards */
.lv-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.lv-section-title {
  font-size: 1.2rem;
  color: var(--text-primary);
}

.lv-seat-card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--space-4);
  position: relative;
  min-height: 310px;
}

.lv-seat-card--available {
  border-color: var(--border-strong);
}

.lv-seat-card--available:hover {
  border-color: var(--brand-primary);
}

.lv-seat-card--self {
  border-color: var(--brand-accent);
  background:
    linear-gradient(180deg, rgba(74, 222, 128, 0.1) 0%, rgba(27, 35, 30, 0.98) 45%),
    var(--bg-surface);
}

.lv-seat-card--occupied-other {
  border-color: var(--primitive-jungle-600);
  background: var(--bg-surface-elevated);
}

.lv-seat-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.lv-seat-identity {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.lv-seat-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-md);
  border: 2px solid var(--border-strong);
  background: var(--bg-surface-inset);
  flex-shrink: 0;
}

.lv-seat-avatar--blind {
  border-color: var(--primitive-steel-300);
  background: var(--blind-neutral-surface);
}

.lv-seat-avatar--deaf {
  border-color: var(--brand-primary);
  background: rgba(250, 204, 21, 0.13);
}

.lv-seat-avatar--mute {
  border-color: var(--brand-accent);
  background: rgba(74, 222, 128, 0.13);
}

.lv-seat-name {
  font-size: 1.18rem;
  color: var(--text-primary);
}

.lv-seat-epithet {
  font-size: 0.84rem;
  font-weight: 700;
  color: var(--brand-primary);
}

.lv-seat-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.24rem 0.65rem;
  border-radius: var(--radius-pill);
  font-family: var(--font-heading);
  font-size: 0.76rem;
  font-weight: 700;
  white-space: nowrap;
}

.lv-seat-badge--empty {
  border: 1.5px solid var(--border-strong);
  background: var(--bg-surface-inset);
  color: var(--text-secondary);
}

.lv-seat-badge--self {
  border: 1.5px solid var(--brand-accent);
  background: var(--status-success-bg);
  color: var(--brand-accent);
}

.lv-seat-badge--taken {
  border: 1.5px solid var(--status-warning);
  background: var(--status-warning-bg);
  color: #FED7AA;
}

.lv-seat-traits {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  font-size: 0.88rem;
}

.lv-seat-desc {
  color: var(--text-secondary);
  line-height: 1.45;
}

.lv-seat-restriction {
  display: inline-flex;
  align-items: center;
  gap: 0.38rem;
  padding: 0.32rem 0.6rem;
  border-radius: var(--radius-xs);
  border: 1px solid rgba(249, 115, 22, 0.4);
  background: rgba(249, 115, 22, 0.1);
  color: #FED7AA;
  font-size: 0.8rem;
  font-weight: 600;
}

.lv-occupant-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 0.6rem 0.75rem;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--border-subtle);
  background: var(--bg-surface-inset);
}

.lv-occupant-label {
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.lv-occupant-value {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-family: var(--font-heading);
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text-primary);
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lv-occupant-empty {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--text-muted);
}

.lv-host-crown-tag {
  display: inline-flex;
  align-items: center;
  gap: 0.22rem;
  padding: 0.1rem 0.42rem;
  border-radius: var(--radius-pill);
  background: rgba(250, 204, 21, 0.18);
  color: var(--brand-primary);
  font-size: 0.72rem;
  font-weight: 700;
}

.lv-seat-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.lv-seat-actions .arcade-btn {
  flex: 1 1 auto;
}

/* Host Control Panel */
.lv-host-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  border-color: var(--border-strong);
}

.lv-host-panel--unlocked {
  border-color: var(--brand-primary);
}

.lv-host-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding-bottom: var(--space-3);
  border-bottom: 1.5px solid var(--border-subtle);
}

.lv-host-header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.lv-host-lock-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: 0.7rem 0.95rem;
  border-radius: var(--radius-md);
  border: 1.5px solid rgba(250, 204, 21, 0.4);
  background: rgba(250, 204, 21, 0.08);
  color: var(--text-secondary);
  font-size: 0.9rem;
}

.lv-mode-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.lv-mode-tabs {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.lv-mode-tab {
  min-height: 42px;
  padding: 0.5rem 1rem;
  border-radius: var(--radius-sm);
  border: 2px solid var(--border-strong);
  background: var(--bg-surface-elevated);
  color: var(--text-secondary);
  font-family: var(--font-heading);
  font-weight: 700;
  transition:
    background-color var(--duration-fast) var(--ease-arcade),
    border-color var(--duration-fast) var(--ease-arcade),
    color var(--duration-fast) var(--ease-arcade);
}

.lv-mode-tab--active {
  background: var(--brand-primary);
  border-color: var(--primitive-banana-300);
  color: var(--on-brand-primary);
}

.lv-demo-toggle-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding: 0.8rem 1rem;
  border-radius: var(--radius-md);
  border: 2px solid var(--border-subtle);
  background: var(--bg-surface-elevated);
}

.lv-demo-toggle-card--active {
  border-color: var(--brand-primary);
  background: rgba(250, 204, 21, 0.1);
}

.lv-demo-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lv-demo-title {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-family: var(--font-heading);
  font-size: 0.98rem;
  font-weight: 700;
  color: var(--text-primary);
}

.lv-demo-desc {
  font-size: 0.84rem;
  color: var(--text-secondary);
}

.lv-selectors-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: var(--space-5);
  align-items: start;
}

.lv-selector-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 2px solid var(--border-subtle);
  background: var(--bg-surface-elevated);
}

.lv-selector-box--active-mode {
  border-color: var(--brand-primary);
}

.lv-campaign-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
  gap: var(--space-3);
}

.lv-random-grid {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.lv-preset-btn {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.45rem;
  width: 100%;
  padding: 0.75rem 0.85rem;
  text-align: left;
  border-radius: var(--radius-sm);
  border: 2px solid var(--border-strong);
  background: var(--bg-surface);
  color: var(--text-primary);
  transition:
    border-color var(--duration-fast) var(--ease-arcade),
    background-color var(--duration-fast) var(--ease-arcade),
    transform var(--duration-fast) var(--ease-arcade);
}

.lv-preset-btn:hover:not(:disabled) {
  border-color: var(--brand-primary);
  transform: translateY(-1px);
}

.lv-preset-btn--selected {
  border-color: var(--brand-primary);
  background: rgba(250, 204, 21, 0.14);
  box-shadow: 0 3px 0 rgba(0, 0, 0, 0.45);
}

.lv-preset-btn--locked {
  background: var(--bg-surface-inset);
  border-color: var(--border-subtle);
  color: var(--text-muted);
}

.lv-preset-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.lv-preset-name {
  font-family: var(--font-heading);
  font-size: 0.95rem;
  font-weight: 700;
}

.lv-preset-state-tag {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.12rem 0.48rem;
  border-radius: var(--radius-pill);
  font-size: 0.72rem;
  font-weight: 700;
}

.lv-preset-state-tag--selected {
  background: var(--brand-primary);
  color: var(--on-brand-primary);
}

.lv-preset-state-tag--unlocked {
  background: rgba(74, 222, 128, 0.16);
  color: var(--brand-accent);
}

.lv-preset-state-tag--locked {
  background: rgba(148, 163, 184, 0.14);
  color: var(--text-muted);
}

.lv-preset-title {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.lv-preset-specs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.35rem;
  font-size: 0.76rem;
  font-weight: 700;
  color: var(--text-muted);
}

.lv-chaos-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  padding: 0.08rem 0.42rem;
  border-radius: var(--radius-pill);
  background: var(--status-warning-bg);
  border: 1px solid rgba(249, 115, 22, 0.45);
  color: #FED7AA;
  font-size: 0.72rem;
  font-weight: 700;
}

.lv-record-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-family: var(--font-mono);
  font-size: 0.73rem;
  color: var(--brand-accent);
}

.lv-host-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
  padding-top: var(--space-3);
  border-top: 1.5px solid var(--border-subtle);
}

.lv-readiness-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lv-readiness-title {
  font-family: var(--font-heading);
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text-primary);
}

.lv-readiness-title--ready {
  color: var(--brand-accent);
}

.lv-readiness-sub {
  font-size: 0.83rem;
  color: var(--text-secondary);
}

.lv-host-cta-group {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
}

@media (max-width: 1023px) {
  .lv-identity-box,
  .lv-selectors-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .lv-input-row {
    flex-direction: column;
  }

  .lv-host-cta-group {
    width: 100%;
  }

  .lv-host-cta-group .arcade-btn {
    flex: 1 1 100%;
  }
}
`;

export const LobbyView: React.FC<LobbyViewProps> = ({
  roomState,
  room: roomProp,
  seats: seatsProp,
  viewer: viewerProp,
  unlockedLevels: unlockedLevelsProp,
  bestTimesByLevel,
  isLoading = false,
  onOpenHostModal,
  onOpenAchievementsModal,
  onClaimSeat,
  onLeaveSeat,
  onKickSeat,
  onUpdateHostConfig,
  onStartMatch,
  onResetRoom,
  onRefreshState,
  onError,
  className = "",
}) => {
  const room = roomProp ?? roomState?.room ?? null;
  const seats = seatsProp ?? roomState?.seats ?? null;
  const viewer = viewerProp ?? roomState?.viewer ?? null;

  const [displayName, setDisplayName] = useState<string>(() =>
    readCachedDisplayName(),
  );
  const [nameTouched, setNameTouched] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);

  const hasEditedNameRef = useRef<boolean>(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  // Đồng bộ tên hiển thị từ phiên máy chủ nếu người chơi chưa gõ chỉnh sửa thủ công
  useEffect(() => {
    const serverName = viewer?.display_name?.trim() ?? "";
    if (serverName.length > 0 && !hasEditedNameRef.current) {
      setDisplayName(serverName);
      writeCachedDisplayName(serverName);
    }
  }, [viewer?.display_name]);

  const trimmedName = displayName.trim();
  const trimmedLength = trimmedName.length;
  const rawValidationError = validateDisplayNameVi(displayName);

  // Hiển thị lỗi inline ngay khi gõ quá 24 ký tự / toàn khoảng trắng, hoặc sau khi chạm/bấm nút
  const showInlineNameError =
    Boolean(rawValidationError) &&
    (nameTouched ||
      (displayName.length > 0 && trimmedLength === 0) ||
      trimmedLength > DISPLAY_NAME_MAX_LEN);

  const inlineNameError = showInlineNameError ? rawValidationError : null;

  const seatList = useMemo(
    () =>
      SEAT_ROLES.map((role): SeatOccupant => {
        return seats?.[role] ?? createEmptySeat(role);
      }),
    [seats],
  );

  const currentSelfSeat: SeatRole | null = useMemo(() => {
    if (viewer?.seat) {
      return viewer.seat;
    }
    const found = seatList.find((item) => item.occupied && item.is_self);
    return found ? found.seat : null;
  }, [seatList, viewer?.seat]);

  const occupiedCount = useMemo(
    () => seatList.filter((item) => item.occupied).length,
    [seatList],
  );

  const unlockedSet = useMemo(() => {
    const source = unlockedLevelsProp ?? roomState?.unlocked_levels ?? [1];
    const next = new Set<number>([1]);
    for (const lvl of source) {
      if (typeof lvl === "number" && lvl >= 1 && lvl <= 5) {
        next.add(lvl);
      }
    }
    return next;
  }, [roomState?.unlocked_levels, unlockedLevelsProp]);

  const isHost = Boolean(viewer?.is_host);
  const activeMode: GameMode = room?.mode ?? "campaign";
  const activeCampaignLevel = Math.min(
    5,
    Math.max(1, room?.campaign_level ?? 1),
  );
  const activeRandomDifficulty: RandomDifficulty =
    room?.random_difficulty ?? "easy";
  const isDemoMode = Boolean(room?.demo_mode);

  const isSelectedCampaignUnlocked =
    activeMode !== "campaign" || unlockedSet.has(activeCampaignLevel);
  const canStartByPlayers = isDemoMode || occupiedCount === 3;
  const canStartReady =
    isHost && canStartByPlayers && isSelectedCampaignUnlocked;

  const reportError = useCallback(
    (err: unknown, fallbackVi: string) => {
      const detail =
        err instanceof ApiClientError
          ? err.detail
          : err instanceof Error && err.message.trim().length > 0
            ? err.message
            : fallbackVi;
      setServerError(detail);
      onError?.(detail);
    },
    [onError],
  );

  const handleNameChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      hasEditedNameRef.current = true;
      setDisplayName(event.target.value);
      if (serverError) {
        setServerError(null);
      }
    },
    [serverError],
  );

  const handleClaimOrSwitchSeat = useCallback(
    async (targetSeat: SeatRole) => {
      if (pendingAction) {
        return;
      }
      setNameTouched(true);
      setServerError(null);

      const validationMsg = validateDisplayNameVi(displayName);
      if (validationMsg) {
        nameInputRef.current?.focus();
        return;
      }

      const cleanName = displayName.trim();
      setPendingAction(`claim:${targetSeat}`);
      try {
        if (onClaimSeat) {
          await onClaimSeat(targetSeat, cleanName);
        } else {
          await claimSeat({ seat: targetSeat, display_name: cleanName });
          await onRefreshState?.();
        }
        writeCachedDisplayName(cleanName);
        hasEditedNameRef.current = false;
      } catch (err) {
        reportError(err, "Không thể chọn ghế lúc này. Vui lòng thử lại.");
      } finally {
        setPendingAction(null);
      }
    },
    [
      displayName,
      onClaimSeat,
      onRefreshState,
      pendingAction,
      reportError,
    ],
  );

  const handleLeaveCurrentSeat = useCallback(async () => {
    if (pendingAction) {
      return;
    }
    setServerError(null);
    setPendingAction("leave");
    try {
      if (onLeaveSeat) {
        await onLeaveSeat();
      } else {
        await leaveSeat();
        await onRefreshState?.();
      }
    } catch (err) {
      reportError(err, "Không thể rời ghế lúc này.");
    } finally {
      setPendingAction(null);
    }
  }, [onLeaveSeat, onRefreshState, pendingAction, reportError]);

  const handleKickOccupant = useCallback(
    async (targetSeat: SeatRole) => {
      if (!isHost || pendingAction) {
        return;
      }
      setServerError(null);
      setPendingAction(`kick:${targetSeat}`);
      try {
        if (onKickSeat) {
          await onKickSeat(targetSeat);
        } else {
          await kickSeat(targetSeat);
          await onRefreshState?.();
        }
      } catch (err) {
        reportError(err, "Không thể đuổi người chơi khỏi ghế.");
      } finally {
        setPendingAction(null);
      }
    },
    [isHost, onKickSeat, onRefreshState, pendingAction, reportError],
  );

  const handleHostConfigPatch = useCallback(
    async (patch: HostConfigUpdateRequest, actionTag: string) => {
      if (!isHost || pendingAction) {
        return;
      }
      setServerError(null);
      setPendingAction(actionTag);
      try {
        if (onUpdateHostConfig) {
          await onUpdateHostConfig(patch);
        } else {
          await updateHostConfig(patch);
          await onRefreshState?.();
        }
      } catch (err) {
        reportError(err, "Không thể cập nhật cấu hình phòng.");
      } finally {
        setPendingAction(null);
      }
    },
    [isHost, onRefreshState, onUpdateHostConfig, pendingAction, reportError],
  );

  const handleStartMatchClick = useCallback(async () => {
    if (!isHost || pendingAction) {
      return;
    }
    setServerError(null);
    setPendingAction("start");
    try {
      if (onStartMatch) {
        await onStartMatch();
      } else {
        await startMatch();
        await onRefreshState?.();
      }
    } catch (err) {
      reportError(err, "Không thể bắt đầu ván đấu. Hãy kiểm tra số ghế hoặc màn chơi.");
    } finally {
      setPendingAction(null);
    }
  }, [isHost, onRefreshState, onStartMatch, pendingAction, reportError]);

  const handleResetRoomClick = useCallback(async () => {
    if (!isHost || pendingAction) {
      return;
    }
    setServerError(null);
    setPendingAction("reset");
    try {
      if (onResetRoom) {
        await onResetRoom();
      } else {
        await resetRoom();
        await onRefreshState?.();
      }
    } catch (err) {
      reportError(err, "Không thể reset phòng về trạng thái Sảnh.");
    } finally {
      setPendingAction(null);
    }
  }, [isHost, onRefreshState, onResetRoom, pendingAction, reportError]);

  const handleNameFormSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setNameTouched(true);
      if (validateDisplayNameVi(displayName)) {
        nameInputRef.current?.focus();
        return;
      }
      if (currentSelfSeat) {
        void handleClaimOrSwitchSeat(currentSelfSeat);
      }
    },
    [currentSelfSeat, displayName, handleClaimOrSwitchSeat],
  );

  if (isLoading && !room && !seats) {
    return (
      <section
        className={`lv-root ${className}`.trim()}
        aria-busy="true"
        aria-label="Đang tải Sảnh Phòng Chung BOMBANANA"
      >
        <style>{LOBBY_VIEW_CSS}</style>
        <div className="skeleton-block" style={{ height: 180 }} />
        <div className="seats-grid">
          <div className="skeleton-block" style={{ height: 300 }} />
          <div className="skeleton-block" style={{ height: 300 }} />
          <div className="skeleton-block" style={{ height: 300 }} />
        </div>
        <div className="skeleton-block" style={{ height: 320 }} />
      </section>
    );
  }

  const activeSelfOccupant = currentSelfSeat
    ? seatList.find((item) => item.seat === currentSelfSeat) ?? null
    : null;
  const canUpdateSeatedName =
    Boolean(currentSelfSeat) &&
    !rawValidationError &&
    trimmedName !== (activeSelfOccupant?.display_name ?? "");

  return (
    <section
      className={`lv-root ${className}`.trim()}
      aria-label="Sảnh Phòng Chung BOMBANANA"
      data-testid="lobby-view"
    >
      <style>{LOBBY_VIEW_CSS}</style>

      {/* Thông báo lỗi máy chủ (400 / 403 / 409 / 422) */}
      {serverError && (
        <div className="lv-banner-error" role="alert" data-testid="lobby-error-banner">
          <div className="lv-banner-error__main">
            <AlertTriangleSvg />
            <span>{serverError}</span>
          </div>
          <button
            type="button"
            className="arcade-btn"
            style={{ minHeight: 32, padding: "0.2rem 0.7rem", fontSize: "0.82rem" }}
            onClick={() => setServerError(null)}
          >
            Đóng
          </button>
        </div>
      )}

      {/* Khối 1: Định danh Người chơi (1-24 ký tự) & Trạng thái Phiên Tab hiện tại */}
      <div className="arcade-card lv-hero-card">
        <div className="lv-hero-top">
          <div className="lv-hero-title-group">
            <span className="lv-eyebrow">
              Sảnh Phòng Chung Duy Nhất • Đồng Bộ 350ms
            </span>
            <h1 className="lv-title">
              Nhập Tên &amp; Chọn Vai Trò Của Bạn Trong Đội Gỡ Bom Chuối
            </h1>
            <p className="lv-subtitle">
              Mỗi người đảm nhận một giác quan bất đối xứng: Khỉ Mù trực tiếp gỡ
              bom, Khỉ Điếc quan sát màu sắc &amp; ký hiệu, Khỉ Câm tra cứu Cẩm nang.
            </p>
          </div>

          {onOpenAchievementsModal && (
            <button
              type="button"
              className="arcade-btn"
              onClick={onOpenAchievementsModal}
              data-testid="lobby-achievements-btn"
            >
              <TrophyMiniSvg />
              <span>Bảng Thành Tích &amp; Kỷ Lục</span>
            </button>
          )}
        </div>

        <form className="lv-identity-box" onSubmit={handleNameFormSubmit} noValidate>
          <div className="lv-field-group">
            <div className="lv-label-row">
              <label
                htmlFor="lobby-display-name-input"
                className="lv-label"
              >
                <UserTagSvg />
                <span>Tên Hiển Thị Người Chơi (1–24 ký tự)</span>
              </label>
              <span
                className={`lv-char-counter ${
                  trimmedLength > DISPLAY_NAME_MAX_LEN
                    ? "lv-char-counter--invalid"
                    : ""
                }`.trim()}
                aria-live="polite"
              >
                {trimmedLength}/{DISPLAY_NAME_MAX_LEN} ký tự
              </span>
            </div>

            <div className="lv-input-row">
              <input
                ref={nameInputRef}
                id="lobby-display-name-input"
                name="display_name"
                type="text"
                autoComplete="nickname"
                value={displayName}
                onChange={handleNameChange}
                onBlur={() => setNameTouched(true)}
                placeholder="Ví dụ: Khỉ Chuối Vàng..."
                aria-required="true"
                aria-invalid={Boolean(inlineNameError)}
                aria-describedby={
                  inlineNameError
                    ? "lobby-display-name-error lobby-display-name-hint"
                    : "lobby-display-name-hint"
                }
                className={`arcade-input ${
                  inlineNameError ? "lv-input--invalid" : ""
                }`.trim()}
                data-testid="display-name-input"
              />

              {canUpdateSeatedName && currentSelfSeat && (
                <button
                  type="submit"
                  className="arcade-btn arcade-btn--accent"
                  disabled={Boolean(pendingAction)}
                  data-testid="update-display-name-btn"
                >
                  <span>
                    {pendingAction === `claim:${currentSelfSeat}`
                      ? "Đang lưu..."
                      : "Cập Nhật Tên"}
                  </span>
                </button>
              )}
            </div>

            {inlineNameError && (
              <p
                id="lobby-display-name-error"
                className="lv-field-error"
                role="alert"
                data-testid="display-name-error"
              >
                <AlertTriangleSvg />
                <span>{inlineNameError}</span>
              </p>
            )}

            <p id="lobby-display-name-hint" className="lv-field-hint">
              Khoảng trắng đầu/cuối được tự động cắt gọn. Bạn có thể mở 3 tab
              trình duyệt độc lập trên cùng một máy để thử nghiệm cả 3 ghế.
            </p>
          </div>

          <div className="lv-session-summary" aria-label="Trạng thái ghế của bạn">
            <div className="lv-session-status-line">
              <span className="arcade-pill">
                Ghế trong phòng: {occupiedCount}/3 đã ngồi
              </span>
              {isHost && (
                <span className="lv-host-crown-tag">
                  <CrownSvg size={14} />
                  <span>Bạn Là Chủ Phòng</span>
                </span>
              )}
            </div>

            <p className="lv-session-note">
              {currentSelfSeat
                ? `Bạn đang ngồi ghế ${ROLE_META_VI[currentSelfSeat].name} (${ROLE_META_VI[currentSelfSeat].epithet}). Có thể đổi sang ghế trống khác hoặc rời ghế bất cứ lúc nào.`
                : "Bạn chưa chọn ghế. Hãy nhập tên hiển thị hợp lệ rồi bấm Chọn Ghế ở một trong 3 thẻ bên dưới."}
            </p>
          </div>
        </form>
      </div>

      {/* Khối 2: 3 Thẻ Ghế Tương Tác (Khỉ Mù / Khỉ Điếc / Khỉ Câm) */}
      <div className="lv-section-header">
        <h2 className="lv-section-title">Chọn 1 Trong 3 Ghế Bất Đối Xứng</h2>
        <span className="arcade-pill">
          Ghế treo quá 25 giây mất kết nối sẽ tự động nhả trống
        </span>
      </div>

      <div className="seats-grid" role="list" aria-label="Danh sách 3 ghế người chơi">
        {seatList.map((occupant) => {
          const role = occupant.seat;
          const meta = ROLE_META_VI[role];
          const traits = ROLE_CAPABILITY_CHIPS_VI[role];
          const isSelf = Boolean(occupant.occupied && (occupant.is_self || currentSelfSeat === role));
          const isOccupiedOther = Boolean(occupant.occupied && !isSelf);
          const isClaimingThis = pendingAction === `claim:${role}`;
          const isLeavingThis = pendingAction === "leave" && isSelf;
          const isKickingThis = pendingAction === `kick:${role}`;

          const cardModClass = isSelf
            ? "lv-seat-card--self"
            : isOccupiedOther
              ? "lv-seat-card--occupied-other"
              : "lv-seat-card--available";

          return (
            <article
              key={role}
              role="listitem"
              className={`arcade-card lv-seat-card ${cardModClass}`}
              data-testid={`seat-card-${role}`}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                <div className="lv-seat-head">
                  <div className="lv-seat-identity">
                    <div className={`lv-seat-avatar lv-seat-avatar--${role}`}>
                      <RoleMonkeyIcon role={role} size={32} />
                    </div>
                    <div>
                      <h3 className="lv-seat-name">{meta.name}</h3>
                      <span className="lv-seat-epithet">{meta.epithet}</span>
                    </div>
                  </div>

                  {isSelf ? (
                    <span className="lv-seat-badge lv-seat-badge--self">
                      <UnlockCheckSvg size={13} />
                      <span>Ghế Của Bạn</span>
                    </span>
                  ) : isOccupiedOther ? (
                    <span className="lv-seat-badge lv-seat-badge--taken">
                      <LockClosedSvg size={13} />
                      <span>Đã Có Người</span>
                    </span>
                  ) : (
                    <span className="lv-seat-badge lv-seat-badge--empty">
                      Ghế Trống
                    </span>
                  )}
                </div>

                <div className="lv-seat-traits">
                  <p className="lv-seat-desc">{traits.canDoVi}</p>
                  <div className="lv-seat-restriction">
                    <LockClosedSvg size={14} />
                    <span>Giới hạn: {traits.restrictionChipVi}</span>
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
                {/* Thông tin người đang ngồi */}
                <div className="lv-occupant-box">
                  <span className="lv-occupant-label">Người ngồi</span>
                  {occupant.occupied ? (
                    <span
                      className="lv-occupant-value"
                      title={occupant.display_name ?? "Người chơi"}
                      data-testid={`seat-occupant-${role}`}
                    >
                      <span>{occupant.display_name ?? "Người chơi"}</span>
                      {occupant.is_host && (
                        <span className="lv-host-crown-tag" title="Chủ phòng (Host)">
                          <CrownSvg size={13} />
                          <span>Host</span>
                        </span>
                      )}
                    </span>
                  ) : (
                    <span
                      className="lv-occupant-empty"
                      data-testid={`seat-occupant-${role}`}
                    >
                      Đang trống — sẵn sàng chọn
                    </span>
                  )}
                </div>

                {/* Nhóm nút thao tác: Chọn ghế / Đổi ghế / Rời ghế / Khóa / Host Đuổi */}
                <div className="lv-seat-actions">
                  {!occupant.occupied && !currentSelfSeat && (
                    <button
                      type="button"
                      className="arcade-btn arcade-btn--primary"
                      disabled={Boolean(pendingAction)}
                      onClick={() => void handleClaimOrSwitchSeat(role)}
                      data-testid={`seat-claim-${role}`}
                    >
                      <span>
                        {isClaimingThis ? "Đang chọn ghế..." : `Chọn Ghế ${meta.name}`}
                      </span>
                    </button>
                  )}

                  {!occupant.occupied && currentSelfSeat && currentSelfSeat !== role && (
                    <button
                      type="button"
                      className="arcade-btn arcade-btn--accent"
                      disabled={Boolean(pendingAction)}
                      onClick={() => void handleClaimOrSwitchSeat(role)}
                      data-testid={`seat-switch-${role}`}
                    >
                      <SwitchSeatSvg />
                      <span>
                        {isClaimingThis ? "Đang đổi ghế..." : "Đổi Sang Ghế Này"}
                      </span>
                    </button>
                  )}

                  {isSelf && (
                    <button
                      type="button"
                      className="arcade-btn arcade-btn--warning"
                      disabled={Boolean(pendingAction)}
                      onClick={() => void handleLeaveCurrentSeat()}
                      data-testid={`seat-leave-${role}`}
                    >
                      <LeaveSeatSvg />
                      <span>{isLeavingThis ? "Đang rời ghế..." : "Rời Ghế"}</span>
                    </button>
                  )}

                  {isOccupiedOther && (
                    <button
                      type="button"
                      className="arcade-btn"
                      disabled={true}
                      aria-disabled="true"
                      data-testid={`seat-locked-${role}`}
                    >
                      <LockClosedSvg size={15} />
                      <span>Đã Khóa ({occupant.display_name ?? "Đã có người"})</span>
                    </button>
                  )}

                  {isOccupiedOther && isHost && (
                    <button
                      type="button"
                      className="arcade-btn arcade-btn--danger"
                      disabled={Boolean(pendingAction)}
                      onClick={() => void handleKickOccupant(role)}
                      data-testid={`lobby-kick-${role}`}
                      title={`Đuổi ${occupant.display_name ?? "người chơi"} khỏi ghế ${meta.name}`}
                    >
                      <KickOccupantSvg />
                      <span>{isKickingThis ? "Đang đuổi..." : "Đuổi Khỏi Ghế"}</span>
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>

      {/* Khối 3: Bảng Điều Khiển Chủ Phòng (Host Control Panel) */}
      <section
        className={`arcade-card lv-host-panel ${
          isHost ? "lv-host-panel--unlocked" : ""
        }`.trim()}
        aria-label="Bảng điều khiển Chủ phòng"
        data-testid="host-control-panel"
      >
        <div className="lv-host-header">
          <div>
            <span className="lv-eyebrow">
              {isHost ? "Quyền Chủ Phòng Đã Kích Hoạt" : "Điều Khiển Trận Đấu & Chế Độ Chơi"}
            </span>
            <h2 className="lv-section-title">
              Bảng Điều Khiển Chủ Phòng (Host Control)
            </h2>
          </div>

          <div className="lv-host-header-actions">
            {isHost ? (
              <span className="arcade-pill" style={{ borderColor: "var(--brand-primary)", color: "var(--brand-primary)" }}>
                <CrownSvg size={16} />
                <span>Đã Mở Khóa Quyền Host</span>
              </span>
            ) : (
              <button
                type="button"
                className="arcade-btn arcade-btn--primary"
                onClick={onOpenHostModal}
                disabled={!onOpenHostModal}
                data-testid="lobby-unlock-host-btn"
              >
                <KeyPinSvg />
                <span>Nhập Mã PIN Mở Khóa Host</span>
              </button>
            )}
          </div>
        </div>

        {!isHost && (
          <div className="lv-host-lock-notice">
            <span>
              Bạn đang xem cấu hình phòng ở chế độ chỉ đọc. Mở khóa quyền Chủ
              phòng bằng mã <strong>HOST_PIN</strong> để đổi màn Chiến dịch, độ
              khó Ngẫu nhiên, bật Demo 1 người hoặc Bắt đầu ván.
            </span>
          </div>
        )}

        {/* Chọn Chế độ chơi chính: Chiến dịch (5 màn) vs Ngẫu nhiên (3 mức) */}
        <div className="lv-mode-row">
          <div className="lv-mode-tabs" role="group" aria-label="Chọn chế độ chơi">
            {(["campaign", "random"] as const).map((modeOption) => {
              const isModeActive = activeMode === modeOption;
              return (
                <button
                  key={modeOption}
                  type="button"
                  className={`lv-mode-tab ${
                    isModeActive ? "lv-mode-tab--active" : ""
                  }`.trim()}
                  aria-pressed={isModeActive}
                  disabled={!isHost || Boolean(pendingAction)}
                  onClick={() =>
                    void handleHostConfigPatch(
                      { mode: modeOption },
                      `mode:${modeOption}`,
                    )
                  }
                  data-testid={`host-mode-${modeOption}`}
                >
                  {modeOption === "campaign"
                    ? `${GAME_MODE_LABELS_VI.campaign} (5 Màn)`
                    : `${GAME_MODE_LABELS_VI.random} (3 Độ Khó)`}
                </button>
              );
            })}
          </div>

          <span className="arcade-pill">
            Đang chọn:{" "}
            {activeMode === "campaign"
              ? `${GAME_MODE_LABELS_VI.campaign} • Màn ${activeCampaignLevel}/5`
              : `${GAME_MODE_LABELS_VI.random} • ${
                  RANDOM_DIFFICULTY_SPECS.find((d) => d.id === activeRandomDifficulty)
                    ?.titleVi ?? "Nhẹ"
                }`}
          </span>
        </div>

        {/* Bộ chọn song song: 5 Màn Chiến dịch (kèm icon khóa) & 3 Mức Ngẫu nhiên */}
        <div className="lv-selectors-grid">
          {/* Cột Trái: Chiến dịch 5 màn */}
          <div
            className={`lv-selector-box ${
              activeMode === "campaign" ? "lv-selector-box--active-mode" : ""
            }`.trim()}
          >
            <div className="lv-section-header">
              <h3>Chiến Dịch 5 Màn Tăng Dần</h3>
              <span className="arcade-pill">
                Đã mở khóa: {unlockedSet.size}/5 màn
              </span>
            </div>

            <div
              className="lv-campaign-grid"
              role="group"
              aria-label="Chọn màn Chiến dịch từ Màn 1 đến Màn 5"
            >
              {CAMPAIGN_LEVEL_SPECS.map((lvl) => {
                const isUnlocked = unlockedSet.has(lvl.level);
                const isSelected =
                  activeMode === "campaign" && activeCampaignLevel === lvl.level;
                const bestTimeText = formatBestTimeVi(
                  bestTimesByLevel?.[lvl.level],
                );

                return (
                  <button
                    key={lvl.level}
                    type="button"
                    className={[
                      "lv-preset-btn",
                      isSelected ? "lv-preset-btn--selected" : "",
                      !isUnlocked ? "lv-preset-btn--locked" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    disabled={!isHost || !isUnlocked || Boolean(pendingAction)}
                    aria-pressed={isSelected}
                    onClick={() =>
                      void handleHostConfigPatch(
                        { mode: "campaign", campaign_level: lvl.level },
                        `campaign:${lvl.level}`,
                      )
                    }
                    data-testid={`campaign-level-${lvl.level}`}
                    title={
                      !isUnlocked
                        ? `Màn ${lvl.level} đang khóa — Hãy thắng Màn ${lvl.level - 1} để mở khóa`
                        : `Chọn Màn ${lvl.level}: ${lvl.titleVi}`
                    }
                  >
                    <div className="lv-preset-top">
                      <span className="lv-preset-name">Màn {lvl.level}</span>
                      {!isUnlocked ? (
                        <span className="lv-preset-state-tag lv-preset-state-tag--locked">
                          <LockClosedSvg size={12} />
                          <span>Đã Khóa</span>
                        </span>
                      ) : isSelected ? (
                        <span className="lv-preset-state-tag lv-preset-state-tag--selected">
                          <UnlockCheckSvg size={12} />
                          <span>Đang Chọn</span>
                        </span>
                      ) : (
                        <span className="lv-preset-state-tag lv-preset-state-tag--unlocked">
                          <UnlockCheckSvg size={12} />
                          <span>Đã Mở</span>
                        </span>
                      )}
                    </div>

                    <span className="lv-preset-title">{lvl.titleVi}</span>

                    <div className="lv-preset-specs">
                      <span>{lvl.moduleCount} module</span>
                      <span>•</span>
                      <span>{lvl.durationSec}s</span>
                      <span>•</span>
                      <span>{lvl.maxStrikes} mạng</span>
                    </div>

                    {lvl.chaosTagsVi.length > 0 && (
                      <div className="lv-preset-specs">
                        {lvl.chaosTagsVi.map((tag) => (
                          <span key={tag} className="lv-chaos-chip">
                            <HazardSparkSvg />
                            <span>{tag}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    {bestTimeText && (
                      <span className="lv-record-chip">
                        <TrophyMiniSvg />
                        <span>Kỷ lục: {bestTimeText}</span>
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cột Phải: Ngẫu nhiên 3 mức độ khó */}
          <div
            className={`lv-selector-box ${
              activeMode === "random" ? "lv-selector-box--active-mode" : ""
            }`.trim()}
          >
            <div className="lv-section-header">
              <h3>Chế Độ Ngẫu Nhiên 3 Độ Khó</h3>
              <span className="arcade-pill">Sinh đề &amp; luật mới mỗi ván</span>
            </div>

            <div
              className="lv-random-grid"
              role="group"
              aria-label="Chọn độ khó Chế độ Ngẫu nhiên"
            >
              {RANDOM_DIFFICULTY_SPECS.map((diff) => {
                const isSelected =
                  activeMode === "random" && activeRandomDifficulty === diff.id;

                return (
                  <button
                    key={diff.id}
                    type="button"
                    className={`lv-preset-btn ${
                      isSelected ? "lv-preset-btn--selected" : ""
                    }`.trim()}
                    disabled={!isHost || Boolean(pendingAction)}
                    aria-pressed={isSelected}
                    onClick={() =>
                      void handleHostConfigPatch(
                        { mode: "random", random_difficulty: diff.id },
                        `random:${diff.id}`,
                      )
                    }
                    data-testid={`random-difficulty-${diff.id}`}
                  >
                    <div className="lv-preset-top">
                      <span className="lv-preset-name">Mức {diff.titleVi}</span>
                      {isSelected && (
                        <span className="lv-preset-state-tag lv-preset-state-tag--selected">
                          <UnlockCheckSvg size={12} />
                          <span>Đang Chọn</span>
                        </span>
                      )}
                    </div>

                    <span className="lv-preset-title">{diff.subtitleVi}</span>

                    <div className="lv-preset-specs">
                      <span>{diff.moduleCount} module</span>
                      <span>•</span>
                      <span>{diff.durationSec}s</span>
                      <span>•</span>
                      <span>{diff.maxStrikes} mạng</span>
                      {diff.chaosTagsVi.map((tag) => (
                        <span key={tag} className="lv-chaos-chip">
                          <HazardSparkSvg />
                          <span>{tag}</span>
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Công tắc bật/tắt Chế độ Demo 1 người */}
        <div
          className={`lv-demo-toggle-card ${
            isDemoMode ? "lv-demo-toggle-card--active" : ""
          }`.trim()}
        >
          <div className="lv-demo-info">
            <span className="lv-demo-title">
              <DemoEyeSvg />
              <span>Chế Độ Demo 1 Người (Solo Đa Góc Nhìn)</span>
            </span>
            <p className="lv-demo-desc">
              Cho phép Chủ phòng bắt đầu ván ngay cả khi chưa đủ 3 ghế và chuyển
              nhanh giữa 3 góc nhìn Khỉ Mù / Khỉ Điếc / Khỉ Câm trên thanh điều
              hướng.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isDemoMode}
            className={`arcade-btn ${
              isDemoMode ? "arcade-btn--primary" : ""
            }`.trim()}
            disabled={!isHost || Boolean(pendingAction)}
            onClick={() =>
              void handleHostConfigPatch(
                { demo_mode: !isDemoMode },
                "toggle-demo",
              )
            }
            data-testid="host-demo-toggle"
          >
            <span>
              {pendingAction === "toggle-demo"
                ? "Đang cập nhật..."
                : isDemoMode
                  ? "Demo 1 Người: Đang Bật"
                  : "Demo 1 Người: Đang Tắt"}
            </span>
          </button>
        </div>

        {/* Chân bảng Host: Chỉ báo sẵn sàng + Nút Bắt Đầu & Reset Phòng */}
        <div className="lv-host-footer">
          <div className="lv-readiness-box">
            <span
              className={`lv-readiness-title ${
                canStartByPlayers && isSelectedCampaignUnlocked
                  ? "lv-readiness-title--ready"
                  : ""
              }`.trim()}
            >
              {!isSelectedCampaignUnlocked
                ? `Màn ${activeCampaignLevel} hiện chưa mở khóa`
                : isDemoMode
                  ? "Sẵn sàng khởi động ở Chế độ Demo 1 người"
                  : occupiedCount === 3
                    ? "Đội hình 3/3 chú khỉ đã sẵn sàng xuất trận!"
                    : `Đang chờ đủ 3 người chơi chọn ghế (hiện có ${occupiedCount}/3)`}
            </span>
            <span className="lv-readiness-sub">
              {isDemoMode
                ? "Chủ phòng có thể bấm Bắt Đầu Ván Gỡ Bom ngay bây giờ."
                : "Ở chế độ thường cần đủ 3 ghế Khỉ Mù, Khỉ Điếc và Khỉ Câm (hoặc bật Demo 1 người để test solo)."}
            </span>
          </div>

          <div className="lv-host-cta-group">
            <button
              type="button"
              className="arcade-btn"
              disabled={!isHost || Boolean(pendingAction)}
              onClick={() => void handleResetRoomClick()}
              data-testid="host-reset-btn"
              title="Đưa phòng về trạng thái Sảnh chờ và xóa lịch sử bộ đàm tạm thời"
            >
              <ResetRoomSvg />
              <span>
                {pendingAction === "reset" ? "Đang Reset..." : "Reset Phòng"}
              </span>
            </button>

            <button
              type="button"
              className="arcade-btn arcade-btn--primary"
              disabled={!canStartReady || Boolean(pendingAction)}
              onClick={() => void handleStartMatchClick()}
              data-testid="host-start-btn"
            >
              <PlayBombSvg />
              <span>
                {pendingAction === "start"
                  ? "Đang Sinh Bom..."
                  : "Bắt Đầu Ván Gỡ Bom"}
              </span>
            </button>
          </div>
        </div>
      </section>
    </section>
  );
};

export default LobbyView;
