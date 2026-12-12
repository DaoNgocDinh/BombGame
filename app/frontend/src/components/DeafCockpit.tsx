import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiClientError, flipBlackoutBreaker } from "../api/client";
import type {
  ChaosActionResponse,
  ChaosState,
  GestureCategory,
  RoomStateResponse,
  SeatRole,
} from "../types/game";
import { RoleMonkeyIcon, formatCountdownMmSs } from "./SvgPrimitives";

/* ==========================================================================
   Exported Role-Filtered Types for Deaf Cockpit (FR-04, FR-06, FR-07)
   ========================================================================== */

export type DeafMatchPayload = Extract<
  NonNullable<RoomStateResponse["match"]>,
  { role_view: "deaf" }
>;

export type DeafModulePayload = DeafMatchPayload["modules"][number];
export type DeafWiresModulePayload = Extract<
  DeafModulePayload,
  { kind: "wires" }
>;
export type DeafButtonModulePayload = Extract<
  DeafModulePayload,
  { kind: "button" }
>;
export type DeafKeypadModulePayload = Extract<
  DeafModulePayload,
  { kind: "keypad" }
>;
export type DeafSimonModulePayload = Extract<
  DeafModulePayload,
  { kind: "simon" }
>;

type CommsFeedPayload = RoomStateResponse["comms"];

export type DeafGestureItem = CommsFeedPayload extends {
  mute_gestures: ReadonlyArray<infer G>;
}
  ? G
  : CommsFeedPayload extends { gestures: ReadonlyArray<infer G2> }
    ? G2
    : {
        gesture_id: string;
        category: GestureCategory;
        value: string;
        created_at: number;
      };

export type DeafSvgStrokeItem = CommsFeedPayload extends {
  svg_strokes: ReadonlyArray<infer S>;
}
  ? S
  : CommsFeedPayload extends { strokes: ReadonlyArray<infer S2> }
    ? S2
    : CommsFeedPayload extends { drawing_strokes: ReadonlyArray<infer S3> }
      ? S3
      : {
          stroke_id: string;
          color: string;
          points: ReadonlyArray<ReadonlyArray<number>>;
          created_at: number;
        };

export interface DeafCockpitProps {
  /** Toàn bộ trạng thái phòng từ GET /api/state (nguồn dữ liệu tiện lợi). */
  roomState?: RoomStateResponse | null;
  /** Dữ liệu trận đấu đã lọc cho góc nhìn Khỉ Điếc (role_view === 'deaf'). */
  match?: DeafMatchPayload | RoomStateResponse["match"] | null;
  /** Trạng thái sự cố Hỗn Loạn (ghi đè match.chaos nếu truyền riêng). */
  chaos?: ChaosState | null;
  /** Toàn bộ luồng giao tiếp tạm thời từ GET /api/state. */
  comms?: RoomStateResponse["comms"] | null;
  /** Danh sách cử chỉ từ Khỉ Câm (ghi đè comms.mute_gestures nếu truyền riêng). */
  muteGestures?: ReadonlyArray<DeafGestureItem> | null;
  /** Danh sách nét vẽ SVG từ Khỉ Câm (ghi đè comms.svg_strokes nếu truyền riêng). */
  svgStrokes?: ReadonlyArray<DeafSvgStrokeItem> | null;
  /** Thời gian đếm ngược còn lại (giây) đồng bộ trên thân quả bom. */
  remainingSec?: number | null;
  /** Vô hiệu hóa thao tác bật cầu dao (ví dụ khi trận đã kết thúc). */
  disabled?: boolean;
  /** Góc nhìn Demo hiện tại nếu Chủ phòng đang điều khiển ở chế độ Demo 1 người. */
  demoRole?: SeatRole | null;
  /** Ghi đè hàm gọi API bật cầu dao Mất Điện (mặc định gọi POST /api/game/chaos/blackout/breaker). */
  onFlipBreaker?: () => Promise<ChaosActionResponse | void> | void;
  /** Làm mới trạng thái phòng ngay sau khi bật cầu dao. */
  onRefreshState?: () => Promise<void> | void;
  /** Callback nhận kết quả sau khi bật cầu dao Mất Điện. */
  onChaosResult?: (response: ChaosActionResponse) => void;
  /** Đẩy thông báo lỗi tiếng Việt lên banner/toast chung của ứng dụng. */
  onError?: (messageVi: string) => void;
  /** Lớp CSS bổ sung cho khung ngoài cùng. */
  className?: string;
}

interface VisualStatusBanner {
  id: number;
  tone: "info" | "restored" | "warning";
  text: string;
}

/* ==========================================================================
   Color & Symbol Metadata Dictionaries (100% Vietnamese, High Contrast)
   ========================================================================== */

interface BombColorVisualMeta {
  key: string;
  labelVi: string;
  fill: string;
  highlight: string;
  border: string;
  glow: string;
  onFillText: string;
  patternDash?: string;
}

const BOMB_COLOR_PALETTE: Record<string, BombColorVisualMeta> = {
  red: {
    key: "red",
    labelVi: "Đỏ",
    fill: "#EF4444",
    highlight: "#FCA5A5",
    border: "#F87171",
    glow: "rgba(239, 68, 68, 0.72)",
    onFillText: "#FFFFFF",
  },
  yellow: {
    key: "yellow",
    labelVi: "Vàng",
    fill: "#FACC15",
    highlight: "#FEF08A",
    border: "#FDE047",
    glow: "rgba(250, 204, 21, 0.72)",
    onFillText: "#111613",
  },
  blue: {
    key: "blue",
    labelVi: "Xanh dương",
    fill: "#3B82F6",
    highlight: "#93C5FD",
    border: "#60A5FA",
    glow: "rgba(59, 130, 246, 0.75)",
    onFillText: "#FFFFFF",
  },
  green: {
    key: "green",
    labelVi: "Xanh lá",
    fill: "#22C55E",
    highlight: "#86EFAC",
    border: "#4ADE80",
    glow: "rgba(34, 197, 94, 0.72)",
    onFillText: "#09140D",
  },
  white: {
    key: "white",
    labelVi: "Trắng",
    fill: "#F8FAFC",
    highlight: "#FFFFFF",
    border: "#CBD5E1",
    glow: "rgba(248, 250, 252, 0.7)",
    onFillText: "#111613",
    patternDash: "8 5",
  },
  black: {
    key: "black",
    labelVi: "Đen",
    fill: "#1E293B",
    highlight: "#94A3B8",
    border: "#64748B",
    glow: "rgba(148, 163, 184, 0.45)",
    onFillText: "#F8FAFC",
    patternDash: "4 4",
  },
  orange: {
    key: "orange",
    labelVi: "Cam",
    fill: "#F97316",
    highlight: "#FDBA74",
    border: "#FB923C",
    glow: "rgba(249, 115, 22, 0.75)",
    onFillText: "#111613",
  },
};

type CanonicalJungleSymbol =
  | "banana"
  | "coconut"
  | "monkey"
  | "fire"
  | "lightning"
  | "crown"
  | "leaf"
  | "bomb";

interface JungleSymbolMeta {
  id: CanonicalJungleSymbol;
  labelVi: string;
  accentHex: string;
}

const JUNGLE_SYMBOLS_META: Record<CanonicalJungleSymbol, JungleSymbolMeta> = {
  banana: { id: "banana", labelVi: "Chuối", accentHex: "#FACC15" },
  coconut: { id: "coconut", labelVi: "Dừa", accentHex: "#D97706" },
  monkey: { id: "monkey", labelVi: "Khỉ", accentHex: "#F59E0B" },
  fire: { id: "fire", labelVi: "Lửa", accentHex: "#EF4444" },
  lightning: { id: "lightning", labelVi: "Sấm", accentHex: "#38BDF8" },
  crown: { id: "crown", labelVi: "Vương miện", accentHex: "#FDE047" },
  leaf: { id: "leaf", labelVi: "Lá", accentHex: "#4ADE80" },
  bomb: { id: "bomb", labelVi: "Bom", accentHex: "#FB923C" },
};

/* ==========================================================================
   Helpers & Safe Extractors
   ========================================================================== */

function isDeafMatchView(
  match: DeafMatchPayload | RoomStateResponse["match"] | null | undefined,
): match is DeafMatchPayload {
  return Boolean(match && match.role_view === "deaf");
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function stripViDiacritics(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function normalizeToken(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  return stripViDiacritics(raw)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function resolveBombColorMeta(
  rawColor: unknown,
  explicitLabelVi?: unknown,
): BombColorVisualMeta {
  const token = normalizeToken(rawColor);
  const labelOverride =
    typeof explicitLabelVi === "string" && explicitLabelVi.trim().length > 0
      ? explicitLabelVi.trim()
      : null;

  let matched: BombColorVisualMeta | undefined;
  if (token === "red" || token === "do" || token === "crimson") {
    matched = BOMB_COLOR_PALETTE.red;
  } else if (token === "yellow" || token === "vang" || token === "gold") {
    matched = BOMB_COLOR_PALETTE.yellow;
  } else if (
    token === "blue" ||
    token === "xanh_duong" ||
    token === "xanhduong" ||
    token === "lam"
  ) {
    matched = BOMB_COLOR_PALETTE.blue;
  } else if (
    token === "green" ||
    token === "xanh_la" ||
    token === "xanhla" ||
    token === "xanh_la_cay" ||
    token === "luc"
  ) {
    matched = BOMB_COLOR_PALETTE.green;
  } else if (token === "white" || token === "trang") {
    matched = BOMB_COLOR_PALETTE.white;
  } else if (token === "black" || token === "den") {
    matched = BOMB_COLOR_PALETTE.black;
  } else if (token === "orange" || token === "cam" || token === "amber") {
    matched = BOMB_COLOR_PALETTE.orange;
  }

  if (matched) {
    return labelOverride ? { ...matched, labelVi: labelOverride } : matched;
  }

  if (
    typeof rawColor === "string" &&
    rawColor.trim().startsWith("#") &&
    rawColor.trim().length >= 4
  ) {
    const hex = rawColor.trim();
    return {
      key: hex,
      labelVi: labelOverride ?? hex.toUpperCase(),
      fill: hex,
      highlight: "#FFFFFF",
      border: hex,
      glow: "rgba(250, 204, 21, 0.55)",
      onFillText: "#111613",
    };
  }

  const fallback = BOMB_COLOR_PALETTE.yellow as BombColorVisualMeta;
  if (labelOverride) {
    return { ...fallback, labelVi: labelOverride };
  }
  if (typeof rawColor === "string" && rawColor.trim().length > 0) {
    return { ...fallback, labelVi: rawColor.trim() };
  }
  return fallback;
}

function resolveJungleSymbolMeta(
  rawSymbol: unknown,
  explicitLabelVi?: unknown,
): JungleSymbolMeta {
  const token = normalizeToken(rawSymbol);
  const labelToken = normalizeToken(explicitLabelVi);
  const combined = `${token} ${labelToken}`;

  let canonical: CanonicalJungleSymbol = "banana";
  if (combined.includes("coconut") || combined.includes("dua")) {
    canonical = "coconut";
  } else if (combined.includes("monkey") || combined.includes("khi")) {
    canonical = "monkey";
  } else if (
    combined.includes("fire") ||
    combined.includes("flame") ||
    combined.includes("lua")
  ) {
    canonical = "fire";
  } else if (
    combined.includes("lightning") ||
    combined.includes("thunder") ||
    combined.includes("bolt") ||
    combined.includes("sam")
  ) {
    canonical = "lightning";
  } else if (
    combined.includes("crown") ||
    combined.includes("vuong_mien") ||
    combined.includes("vuongmien")
  ) {
    canonical = "crown";
  } else if (combined.includes("leaf") || /(^|\s|_)la($|\s|_)/.test(combined)) {
    canonical = "leaf";
  } else if (combined.includes("bomb") || /(^|\s|_)bom($|\s|_)/.test(combined)) {
    canonical = "bomb";
  } else if (combined.includes("banana") || combined.includes("chuoi")) {
    canonical = "banana";
  }

  const base = JUNGLE_SYMBOLS_META[canonical];
  if (typeof explicitLabelVi === "string" && explicitLabelVi.trim().length > 0) {
    return { ...base, labelVi: explicitLabelVi.trim() };
  }
  return base;
}

function extractErrorMessageVi(error: unknown, fallbackVi: string): string {
  if (error instanceof ApiClientError && error.detail.trim().length > 0) {
    return error.detail.trim();
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return fallbackVi;
}

function formatSignalClockVi(createdAtSec: number): string {
  if (!Number.isFinite(createdAtSec) || createdAtSec <= 0) {
    return "--:--";
  }
  try {
    return new Date(createdAtSec * 1000).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "--:--";
  }
}

function clampNumber(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function extractSerialCode(match: DeafMatchPayload): string {
  const rec = asRecord(match);
  if (typeof rec.serial_code === "string" && rec.serial_code.trim().length > 0) {
    return rec.serial_code.trim().toUpperCase();
  }
  if (typeof rec.serial === "string" && rec.serial.trim().length > 0) {
    return rec.serial.trim().toUpperCase();
  }
  return "BMB-000";
}

function analyzeSerialLastDigit(serialCode: string): {
  lastDigit: string;
  parityVi: string;
} {
  const digits = serialCode.match(/\d/g);
  if (!digits || digits.length === 0) {
    return { lastDigit: "-", parityVi: "Không số" };
  }
  const lastChar = digits[digits.length - 1] ?? "0";
  const parsed = Number.parseInt(lastChar, 10);
  return {
    lastDigit: lastChar,
    parityVi: parsed % 2 === 0 ? "Số chẵn" : "Số lẻ",
  };
}

/* ==========================================================================
   Crisp Inline SVG Icons (16-24px + Custom 8 Jungle Keypad Symbols, Zero Emojis)
   ========================================================================== */

const EyeObserverSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const SpeakerLockedSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <line x1="22" y1="9" x2="16" y2="15" />
    <line x1="16" y1="9" x2="22" y2="15" />
  </svg>
);

const BreakerBoltSvg: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

const WireHarnessSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M3 7c5 0 5 3 10 3s5-3 8-3" />
    <path d="M3 12h18" />
    <path d="M3 17c5 0 5-3 10-3s5 3 8 3" />
  </svg>
);

const ArcadeDomeSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="14" width="18" height="6" rx="2" />
    <path d="M6 14v-3a6 6 0 0 1 12 0v3" />
  </svg>
);

const JungleTotemSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="3" width="8" height="8" rx="2" />
    <rect x="13" y="3" width="8" height="8" rx="2" />
    <rect x="3" y="13" width="8" height="8" rx="2" />
    <rect x="13" y="13" width="8" height="8" rx="2" />
  </svg>
);

const SimonBeaconSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polygon points="12 2 22 12 12 22 2 12 12 2" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const GestureHandSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M18 11V6a2 2 0 0 0-4 0v4" />
    <path d="M14 10V4a2 2 0 0 0-4 0v6" />
    <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.4L3.4 16.8a1.8 1.8 0 0 1 2.5-2.5L8 16" />
  </svg>
);

const CanvasBrushSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 19l7-7 3 3-7 7-3-3z" />
    <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    <path d="M2 2l7.5 7.5" />
  </svg>
);

const CheckBadgeSvg: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

/**
 * Full-color custom SVG illustrations for the 8 Jungle Keypad Symbols:
 * Chuối, Dừa, Khỉ, Lửa, Sấm, Vương miện, Lá, Bom.
 */
const JungleSymbolArtwork: React.FC<{
  symbol: CanonicalJungleSymbol;
  size?: number;
}> = ({ symbol, size = 46 }) => {
  switch (symbol) {
    case "banana":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <path
            d="M35 9c1.5 9.5-3.2 21-13.5 26.8-5.5 3.1-11.2 3.5-14.5 1.8 4.8-.8 10.6-4.2 15.2-10.2C26.5 21.8 30 14.8 32 8.5L35 9Z"
            fill="#FACC15"
            stroke="#FEF08A"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M32.5 8.5l3.5-2.5 1.5 2.5-2.5 2.2"
            fill="#A16207"
            stroke="#FDE047"
            strokeWidth="1.2"
          />
          <path
            d="M14 35.2c6.8-2.2 13.8-9.5 17.5-19.5"
            fill="none"
            stroke="#FEF9C3"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case "coconut":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <circle
            cx="24"
            cy="25"
            r="15"
            fill="#78350F"
            stroke="#D97706"
            strokeWidth="2.2"
          />
          <ellipse cx="24" cy="19" rx="10.5" ry="5.5" fill="#92400E" />
          <circle cx="20.5" cy="18" r="1.9" fill="#271206" />
          <circle cx="27.5" cy="18" r="1.9" fill="#271206" />
          <circle cx="24" cy="22.2" r="2" fill="#271206" />
          <path
            d="M13 28c3.5 4.8 18.5 4.8 22 0"
            fill="none"
            stroke="#FDE68A"
            strokeWidth="1.6"
            strokeLinecap="round"
            opacity="0.7"
          />
        </svg>
      );
    case "monkey":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <circle cx="10.5" cy="23" r="5.5" fill="#B45309" />
          <circle cx="10.5" cy="23" r="2.8" fill="#FDE68A" />
          <circle cx="37.5" cy="23" r="5.5" fill="#B45309" />
          <circle cx="37.5" cy="23" r="2.8" fill="#FDE68A" />
          <circle
            cx="24"
            cy="23"
            r="13.5"
            fill="#92400E"
            stroke="#F59E0B"
            strokeWidth="1.8"
          />
          <ellipse cx="24" cy="28" rx="9.2" ry="6.8" fill="#FDE68A" />
          <circle cx="19.5" cy="20" r="2.2" fill="#111613" />
          <circle cx="28.5" cy="20" r="2.2" fill="#111613" />
          <ellipse cx="24" cy="26.2" rx="2.4" ry="1.5" fill="#451A03" />
          <path
            d="M19.5 30.5c2.2 2 6.8 2 9 0"
            fill="none"
            stroke="#451A03"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );
    case "fire":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <path
            d="M25 6c2 7.5-3.5 11.5-2.5 16.5 2.5-1.5 4.5-4.5 5-7.5 6.2 4.8 9.5 11.5 7.5 18.2-1.8 5.8-7.2 9.3-13 9.3-7.2 0-12.5-5.2-12.5-12.2 0-6.8 4.6-11.8 8.5-16.5.5 3.2 2.2 4.8 3.5 5.5C20.2 14.5 21.8 9.5 25 6Z"
            fill="#EF4444"
            stroke="#FCA5A5"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M24.2 21.5c3.6 3.5 5.5 7.2 4.3 11.2-1 3.2-3.6 5.3-6.5 5.3-3.5 0-6-2.6-6-6 0-3.8 3-6.5 8.2-10.5Z"
            fill="#FACC15"
          />
        </svg>
      );
    case "lightning":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <polygon
            points="27 5 11 26 22.5 26 19 43 37 21 25.2 21 27 5"
            fill="#FACC15"
            stroke="#E0F2FE"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "crown":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <path
            d="M8 35L11 15l8.5 8.5L24 12l4.5 11.5L37 15l3 20H8Z"
            fill="#FACC15"
            stroke="#FEF08A"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <rect x="8" y="35" width="32" height="4.5" rx="2" fill="#CA8A04" />
          <circle cx="24" cy="28" r="2.4" fill="#EF4444" />
          <circle cx="15.5" cy="29" r="2" fill="#22C55E" />
          <circle cx="32.5" cy="29" r="2" fill="#3B82F6" />
        </svg>
      );
    case "leaf":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <path
            d="M38 10C22 10 11 19.5 11 33.5c0 2 .4 3.5.8 4.5 1-.2 2.5-.5 4.5-.5C30.5 37.5 39 26.5 38 10Z"
            fill="#22C55E"
            stroke="#BBF7D0"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M10 39C18 30 26.5 22 36.5 12"
            fill="none"
            stroke="#DCFCE7"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M20 29l6 1M25 23.5l6.5.8"
            fill="none"
            stroke="#DCFCE7"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );
    case "bomb":
      return (
        <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
          <circle
            cx="22"
            cy="28"
            r="12.5"
            fill="#334155"
            stroke="#94A3B8"
            strokeWidth="2"
          />
          <path
            d="M16.5 22.5a7.5 7.5 0 0 1 6-3"
            fill="none"
            stroke="#E2E8F0"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <rect
            x="25.5"
            y="13.5"
            width="6"
            height="4.5"
            rx="1"
            transform="rotate(28 28.5 15.5)"
            fill="#64748B"
          />
          <path
            d="M30 14c2.5-3.5 6-4 8.5-2"
            fill="none"
            stroke="#FDBA74"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <circle cx="39" cy="12" r="3.2" fill="#FACC15" />
          <circle cx="39" cy="12" r="1.6" fill="#EF4444" />
        </svg>
      );
  }
};

/**
 * Visual SVG Monkey Fingers indicator (1..5 fingers) for Mute gesture viewer.
 */
const FingersCountSvg: React.FC<{ count: number; size?: number }> = ({
  count,
  size = 44,
}) => {
  const clamped = clampNumber(Math.round(count), 1, 5);
  const fingerXPositions = [10, 16.5, 23, 29.5, 36];

  return (
    <svg width={size} height={size} viewBox="0 0 46 46" aria-hidden="true">
      <rect
        x="9"
        y="23"
        width="28"
        height="17"
        rx="7"
        fill="#FACC15"
        stroke="#FEF08A"
        strokeWidth="1.6"
      />
      {fingerXPositions.map((xPos, idx) => {
        const raised = idx < clamped;
        return (
          <rect
            key={xPos}
            x={xPos - 2.4}
            y={raised ? 7 : 19}
            width="4.8"
            height={raised ? 18 : 7}
            rx="2.4"
            fill={raised ? "#FACC15" : "#4D6455"}
            stroke={raised ? "#FEF08A" : "#2A382F"}
            strokeWidth="1.3"
          />
        );
      })}
    </svg>
  );
};

/* ==========================================================================
   Arcade Module Solved Status Pill
   ========================================================================== */

const BombModuleSolvedPill: React.FC<{ solved: boolean }> = ({ solved }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      gap: "0.3rem",
      padding: "0.22rem 0.6rem",
      borderRadius: 999,
      border: solved
        ? "1.5px solid var(--status-success)"
        : "1.5px solid var(--border-strong)",
      background: solved ? "var(--status-success-bg)" : "#0C100E",
      color: solved ? "var(--status-success)" : "var(--text-secondary)",
      fontSize: "0.74rem",
      fontWeight: 800,
      whiteSpace: "nowrap",
    }}
  >
    {solved ? (
      <>
        <CheckBadgeSvg size={13} />
        <span>ĐÃ GỠ</span>
      </>
    ) : (
      <span>ĐANG HOẠT ĐỘNG</span>
    )}
  </span>
);

/* ==========================================================================
   Sub-Component 1: Full-Color SVG Wires Module (FR-06)
   ========================================================================== */

interface FullColorWiresCardProps {
  module: DeafWiresModulePayload;
}

interface NormalizedDeafWire {
  wireIndex: number;
  isCut: boolean;
  colorMeta: BombColorVisualMeta;
}

const FullColorWiresCard: React.FC<FullColorWiresCardProps> = ({ module }) => {
  const wires = useMemo<NormalizedDeafWire[]>(() => {
    const rec = asRecord(module);
    const rawList = Array.isArray(rec.wires) ? rec.wires : [];
    return rawList
      .map((item, idx) => {
        const w = asRecord(item);
        const wireIndex =
          typeof w.wire_index === "number" ? w.wire_index : idx + 1;
        const isCut = Boolean(w.is_cut ?? w.cut);
        const colorMeta = resolveBombColorMeta(
          w.color ?? w.wire_color,
          w.color_vi ?? w.color_label,
        );
        return { wireIndex, isCut, colorMeta };
      })
      .sort((a, b) => a.wireIndex - b.wireIndex);
  }, [module]);

  const wireCount = wires.length;

  return (
    <article
      className="arcade-card arcade-card--elevated"
      data-testid={`deaf-module-wires-${module.module_id}`}
      aria-label={`Module Dây Dẫn Màu (${wireCount} dây)`}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved
          ? "var(--status-success)"
          : "var(--border-strong)",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#0C100E",
              border: "1.5px solid var(--brand-primary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--brand-primary)",
            }}
          >
            <WireHarnessSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem" }}>
              Cụm Dây Dẫn Màu ({wireCount} dây)
            </h3>
            <p style={{ fontSize: "0.77rem", color: "var(--text-muted)" }}>
              Đọc màu từng vị trí 1..{wireCount} cho đồng đội
            </p>
          </div>
        </div>
        <BombModuleSolvedPill solved={module.solved} />
      </header>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
          padding: "0.75rem",
          borderRadius: 12,
          background: "#0A0F0C",
          border: "1.5px solid #26352C",
        }}
      >
        {wires.map((wire) => (
          <div
            key={wire.wireIndex}
            data-testid={`deaf-wire-item-${wire.wireIndex}`}
            style={{
              display: "grid",
              gridTemplateColumns: "auto 1fr auto",
              alignItems: "center",
              gap: "0.65rem",
              minHeight: 38,
              padding: "0.25rem 0.55rem",
              borderRadius: 8,
              background: wire.isCut
                ? "rgba(15, 23, 42, 0.55)"
                : "rgba(27, 35, 30, 0.72)",
              border: wire.isCut
                ? "1px dashed #475569"
                : "1px solid rgba(148, 163, 184, 0.22)",
            }}
          >
            <span
              style={{
                minWidth: 32,
                height: 24,
                padding: "0 0.4rem",
                borderRadius: 6,
                background: "#141D18",
                border: "1px solid #394B3F",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: "var(--font-mono)",
                fontSize: "0.82rem",
                fontWeight: 800,
                color: "var(--brand-primary)",
              }}
            >
              #{wire.wireIndex}
            </span>

            {/* Full-Color 3D Shaded Wire SVG */}
            <svg
              width="100%"
              height="24"
              viewBox="0 0 180 24"
              preserveAspectRatio="none"
              role="img"
              aria-label={`Dây số ${wire.wireIndex}: màu ${wire.colorMeta.labelVi}${
                wire.isCut ? ", đã cắt" : ""
              }`}
            >
              {/* Left & Right Brass Terminals */}
              <rect x="0" y="5" width="11" height="14" rx="2" fill="#CA8A04" />
              <circle cx="5.5" cy="12" r="2.2" fill="#111613" />
              <rect
                x="169"
                y="5"
                width="11"
                height="14"
                rx="2"
                fill="#CA8A04"
              />
              <circle cx="174.5" cy="12" r="2.2" fill="#111613" />

              {wire.isCut ? (
                <g>
                  <path
                    d="M 11 12 C 35 12, 52 8, 74 6"
                    fill="none"
                    stroke={wire.colorMeta.border}
                    strokeWidth="7.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 11 12 C 35 12, 52 8, 74 6"
                    fill="none"
                    stroke={wire.colorMeta.fill}
                    strokeWidth="5.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 106 18 C 128 16, 146 12, 169 12"
                    fill="none"
                    stroke={wire.colorMeta.border}
                    strokeWidth="7.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 106 18 C 128 16, 146 12, 169 12"
                    fill="none"
                    stroke={wire.colorMeta.fill}
                    strokeWidth="5.5"
                    strokeLinecap="round"
                  />
                  {/* Exposed Copper Core Ends */}
                  <circle cx="76" cy="6" r="2.5" fill="#FDBA74" />
                  <circle cx="104" cy="18" r="2.5" fill="#FDBA74" />
                </g>
              ) : (
                <g>
                  <path
                    d="M 11 12 C 58 8.5, 122 15.5, 169 12"
                    fill="none"
                    stroke={wire.colorMeta.border}
                    strokeWidth="8.2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 11 12 C 58 8.5, 122 15.5, 169 12"
                    fill="none"
                    stroke={wire.colorMeta.fill}
                    strokeWidth="6.2"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 14 10.4 C 58 7, 122 14, 166 10.4"
                    fill="none"
                    stroke={wire.colorMeta.highlight}
                    strokeWidth="1.5"
                    strokeDasharray={wire.colorMeta.patternDash}
                    strokeLinecap="round"
                    opacity="0.85"
                  />
                </g>
              )}
            </svg>

            {/* High-Contrast Color Label Pill */}
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.35rem",
                padding: "0.18rem 0.55rem",
                borderRadius: 999,
                background: wire.isCut ? "#1E293B" : wire.colorMeta.fill,
                color: wire.isCut ? "#94A3B8" : wire.colorMeta.onFillText,
                border: `1.5px solid ${wire.colorMeta.border}`,
                fontSize: "0.75rem",
                fontWeight: 800,
                whiteSpace: "nowrap",
              }}
            >
              {wire.isCut ? `${wire.colorMeta.labelVi} (Đã cắt)` : wire.colorMeta.labelVi}
            </span>
          </div>
        ))}
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 2: Colored Big Button + Label + Live LED Hold Strip (FR-06)
   ========================================================================== */

interface FullColorButtonCardProps {
  module: DeafButtonModulePayload;
}

const FullColorButtonCard: React.FC<FullColorButtonCardProps> = ({
  module,
}) => {
  const rec = asRecord(module);
  const buttonColorMeta = resolveBombColorMeta(
    rec.color ?? rec.button_color,
    rec.color_vi ?? rec.button_color_vi,
  );
  const rawLabel =
    typeof rec.label === "string" && rec.label.trim().length > 0
      ? rec.label.trim().toUpperCase()
      : typeof rec.text === "string" && rec.text.trim().length > 0
        ? rec.text.trim().toUpperCase()
        : "BẤM";

  const isHeld = Boolean(module.is_held);
  const rawLedColor =
    rec.led_color ??
    rec.strip_color ??
    rec.hold_led_color ??
    rec.hold_color ??
    rec.led_strip_color ??
    null;
  const hasLedColorPayload =
    typeof rawLedColor === "string" && rawLedColor.trim().length > 0;
  const ledColorMeta = hasLedColorPayload
    ? resolveBombColorMeta(
        rawLedColor,
        rec.led_color_vi ?? rec.strip_color_vi,
      )
    : null;
  const isLedStripGlowing = isHeld && ledColorMeta !== null;

  return (
    <article
      className="arcade-card arcade-card--elevated"
      data-testid={`deaf-module-button-${module.module_id}`}
      aria-label={`Module Nút Bấm Màu ${buttonColorMeta.labelVi} nhãn ${rawLabel}`}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved
          ? "var(--status-success)"
          : isHeld
            ? "var(--brand-primary)"
            : "var(--border-strong)",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#0C100E",
              border: "1.5px solid var(--brand-primary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--brand-primary)",
            }}
          >
            <ArcadeDomeSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem" }}>Nút Bấm &amp; Dải Đèn LED</h3>
            <p style={{ fontSize: "0.77rem", color: "var(--text-muted)" }}>
              Báo màu nút, chữ trên nút &amp; màu LED khi giữ
            </p>
          </div>
        </div>
        <BombModuleSolvedPill solved={module.solved} />
      </header>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto",
          alignItems: "center",
          gap: "1rem",
          padding: "0.95rem",
          borderRadius: 12,
          background: "#0A0F0C",
          border: "1.5px solid #26352C",
        }}
      >
        {/* Left: Full-Color SVG Circular Plunger Dome + Metadata */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "0.6rem",
          }}
        >
          <div
            data-testid="deaf-button-dome"
            role="img"
            aria-label={`Nút màu ${buttonColorMeta.labelVi}, chữ ${rawLabel}${
              isHeld ? ", Khỉ Mù đang nhấn giữ" : ""
            }`}
            style={{
              width: 122,
              height: 122,
              borderRadius: "50%",
              background: "#161F19",
              border: "3px solid #394B3F",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 8,
              boxShadow: "inset 0 3px 10px rgba(0, 0, 0, 0.75)",
            }}
          >
            <div
              style={{
                width: "100%",
                height: "100%",
                borderRadius: "50%",
                background: buttonColorMeta.fill,
                border: `3px solid ${buttonColorMeta.highlight}`,
                color: buttonColorMeta.onFillText,
                boxShadow: isHeld
                  ? `inset 0 4px 10px rgba(0, 0, 0, 0.55), 0 0 18px ${buttonColorMeta.glow}`
                  : `0 6px 0 rgba(0, 0, 0, 0.6), 0 0 14px ${buttonColorMeta.glow}`,
                transform: isHeld ? "translateY(4px) scale(0.97)" : "none",
                transition: "transform 150ms ease, box-shadow 150ms ease",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                padding: "0.35rem",
              }}
            >
              <span
                style={{
                  fontFamily: "var(--font-heading)",
                  fontSize: "1.18rem",
                  fontWeight: 900,
                  letterSpacing: "0.04em",
                  lineHeight: 1.1,
                }}
              >
                {rawLabel}
              </span>
              <span
                style={{
                  marginTop: "0.2rem",
                  fontSize: "0.68rem",
                  fontWeight: 800,
                  opacity: 0.9,
                }}
              >
                ({buttonColorMeta.labelVi})
              </span>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: "0.4rem",
              fontSize: "0.76rem",
            }}
          >
            <span className="arcade-pill" style={{ padding: "0.15rem 0.55rem" }}>
              Màu nút: <strong>{buttonColorMeta.labelVi}</strong>
            </span>
            <span className="arcade-pill" style={{ padding: "0.15rem 0.55rem" }}>
              Nhãn: <strong>{rawLabel}</strong>
            </span>
          </div>
        </div>

        {/* Right: Vertical Live SVG LED Hold Strip */}
        <div
          data-testid="deaf-button-led-strip"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "0.45rem",
            padding: "0.6rem 0.65rem",
            borderRadius: 10,
            background: "#121915",
            border: isLedStripGlowing
              ? `2px solid ${ledColorMeta.border}`
              : "1.5px solid #2E3D33",
            minWidth: 92,
          }}
        >
          <span
            style={{
              fontSize: "0.68rem",
              fontWeight: 800,
              letterSpacing: "0.05em",
              textTransform: "uppercase",
              color: isLedStripGlowing
                ? "var(--text-primary)"
                : "var(--text-muted)",
            }}
          >
            DẢI ĐÈN LED
          </span>

          <svg
            width="32"
            height="92"
            viewBox="0 0 32 92"
            role="img"
            aria-label={
              isLedStripGlowing && ledColorMeta
                ? `Dải đèn LED đang phát sáng màu ${ledColorMeta.labelVi}`
                : "Dải đèn LED đang tắt, chờ Khỉ Mù nhấn giữ nút"
            }
          >
            <rect
              x="4"
              y="2"
              width="24"
              height="88"
              rx="12"
              fill="#070A08"
              stroke={isLedStripGlowing && ledColorMeta ? ledColorMeta.border : "#334155"}
              strokeWidth="2"
            />
            <rect
              x="8"
              y="7"
              width="16"
              height="78"
              rx="8"
              fill={
                isLedStripGlowing && ledColorMeta
                  ? ledColorMeta.fill
                  : "#1A231E"
              }
            />
            {isLedStripGlowing && ledColorMeta && (
              <rect
                x="11"
                y="12"
                width="5"
                height="68"
                rx="2.5"
                fill={ledColorMeta.highlight}
                opacity="0.82"
              />
            )}
          </svg>

          <span
            style={{
              padding: "0.16rem 0.48rem",
              borderRadius: 6,
              fontSize: "0.73rem",
              fontWeight: 800,
              textAlign: "center",
              background:
                isLedStripGlowing && ledColorMeta
                  ? ledColorMeta.fill
                  : "#1B241F",
              color:
                isLedStripGlowing && ledColorMeta
                  ? ledColorMeta.onFillText
                  : "var(--text-muted)",
              boxShadow:
                isLedStripGlowing && ledColorMeta
                  ? `0 0 12px ${ledColorMeta.glow}`
                  : "none",
            }}
          >
            {isLedStripGlowing && ledColorMeta
              ? `LED: ${ledColorMeta.labelVi}`
              : isHeld
                ? "ĐANG GIỮ"
                : "TẮT (Chờ giữ)"}
          </span>
        </div>
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 3: Jungle Symbols Keypad Module (FR-06)
   ========================================================================== */

interface FullColorKeypadCardProps {
  module: DeafKeypadModulePayload;
}

interface NormalizedDeafKey {
  keyIndex: number;
  pressed: boolean;
  symbolMeta: JungleSymbolMeta;
}

const FullColorKeypadCard: React.FC<FullColorKeypadCardProps> = ({
  module,
}) => {
  const keys = useMemo<NormalizedDeafKey[]>(() => {
    const rec = asRecord(module);
    const rawKeys = Array.isArray(rec.keys) ? rec.keys : [];
    return rawKeys
      .map((item, idx) => {
        const k = asRecord(item);
        const keyIndex =
          typeof k.key_index === "number" ? k.key_index : idx;
        const pressed = Boolean(k.pressed ?? k.is_pressed);
        const symbolMeta = resolveJungleSymbolMeta(
          k.symbol ?? k.symbol_id ?? k.icon ?? k.name,
          k.symbol_vi ?? k.label_vi ?? k.label,
        );
        return { keyIndex, pressed, symbolMeta };
      })
      .sort((a, b) => a.keyIndex - b.keyIndex);
  }, [module]);

  return (
    <article
      className="arcade-card arcade-card--elevated"
      data-testid={`deaf-module-keypad-${module.module_id}`}
      aria-label="Module Bàn Phím Ký Hiệu Rừng Rậm"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved
          ? "var(--status-success)"
          : "var(--border-strong)",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#0C100E",
              border: "1.5px solid var(--brand-primary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--brand-primary)",
            }}
          >
            <JungleTotemSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem" }}>Bàn Phím Ký Hiệu Rừng Rậm</h3>
            <p style={{ fontSize: "0.77rem", color: "var(--text-muted)" }}>
              Đọc 4 ký hiệu để đối chiếu thứ tự cột Cẩm nang
            </p>
          </div>
        </div>
        <BombModuleSolvedPill solved={module.solved} />
      </header>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: "0.65rem",
        }}
      >
        {keys.map((keyItem) => {
          const slotNum = keyItem.keyIndex + 1;
          return (
            <div
              key={keyItem.keyIndex}
              data-testid={`deaf-keypad-key-${keyItem.keyIndex}`}
              role="img"
              aria-label={`Vị trí ${slotNum}: ký hiệu ${keyItem.symbolMeta.labelVi}${
                keyItem.pressed ? ", đã bấm" : ""
              }`}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.4rem",
                padding: "0.65rem 0.55rem",
                minHeight: 124,
                borderRadius: 12,
                background: keyItem.pressed
                  ? "rgba(74, 222, 128, 0.13)"
                  : "#101713",
                border: keyItem.pressed
                  ? "2px solid var(--status-success)"
                  : "1.5px solid #33463A",
                boxShadow: keyItem.pressed
                  ? "inset 0 2px 8px rgba(0, 0, 0, 0.5)"
                  : "0 4px 0 #070B09",
              }}
            >
              <div
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: "0.72rem",
                  fontWeight: 800,
                }}
              >
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    color: "var(--text-muted)",
                  }}
                >
                  PHÍM #{slotNum}
                </span>
                <span
                  style={{
                    color: keyItem.pressed
                      ? "var(--status-success)"
                      : "var(--text-muted)",
                  }}
                >
                  {keyItem.pressed ? "ĐÃ BẤM" : "CHỜ"}
                </span>
              </div>

              <JungleSymbolArtwork symbol={keyItem.symbolMeta.id} size={48} />

              <span
                style={{
                  fontSize: "0.88rem",
                  fontWeight: 800,
                  color: "var(--text-primary)",
                  textAlign: "center",
                }}
              >
                {keyItem.symbolMeta.labelVi}
              </span>
            </div>
          );
        })}
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 4: Flashing Simon Color Sequence Module (FR-06)
   ========================================================================== */

interface FullColorSimonCardProps {
  module: DeafSimonModulePayload;
}

interface NormalizedSimonPad {
  simonIndex: number;
  colorMeta: BombColorVisualMeta;
}

const DEFAULT_SIMON_PAD_COLORS: Record<number, string> = {
  1: "red",
  2: "blue",
  3: "green",
  4: "yellow",
};

const FullColorSimonCard: React.FC<FullColorSimonCardProps> = ({ module }) => {
  const rec = asRecord(module);

  const pads = useMemo<NormalizedSimonPad[]>(() => {
    const rawPads = Array.isArray(rec.pads) ? rec.pads : [];
    if (rawPads.length > 0) {
      return rawPads
        .map((p, idx) => {
          const padRec = asRecord(p);
          const simonIndex =
            typeof padRec.simon_index === "number"
              ? padRec.simon_index
              : idx + 1;
          const fallbackColor = DEFAULT_SIMON_PAD_COLORS[simonIndex] ?? "yellow";
          const colorMeta = resolveBombColorMeta(
            padRec.color ?? fallbackColor,
            padRec.color_vi ?? padRec.label,
          );
          return { simonIndex, colorMeta };
        })
        .sort((a, b) => a.simonIndex - b.simonIndex);
    }
    return [1, 2, 3, 4].map((simonIndex) => ({
      simonIndex,
      colorMeta: resolveBombColorMeta(
        DEFAULT_SIMON_PAD_COLORS[simonIndex] ?? "yellow",
      ),
    }));
  }, [rec.pads]);

  const totalStages =
    typeof rec.total_stages === "number" && rec.total_stages > 0
      ? rec.total_stages
      : 3;
  const currentStage = clampNumber(
    typeof rec.stage === "number" ? rec.stage : 1,
    1,
    totalStages,
  );
  const inputProgress =
    typeof rec.input_progress === "number" ? rec.input_progress : 0;

  const activeSequence = useMemo<BombColorVisualMeta[]>(() => {
    const padByIndex = new Map<number, BombColorVisualMeta>();
    for (const pad of pads) {
      padByIndex.set(pad.simonIndex, pad.colorMeta);
    }

    const explicitCurrent =
      rec.visible_sequence ?? rec.current_sequence ?? rec.active_sequence;
    const fullOrCurrent =
      explicitCurrent ??
      rec.flash_sequence ??
      rec.sequence ??
      rec.colors ??
      rec.steps;

    const rawArr = Array.isArray(fullOrCurrent) ? fullOrCurrent : [];
    const parsed: BombColorVisualMeta[] = rawArr.map((entry) => {
      if (typeof entry === "number") {
        return padByIndex.get(entry) ?? resolveBombColorMeta("yellow");
      }
      if (typeof entry === "string") {
        const num = Number.parseInt(entry, 10);
        if (Number.isFinite(num) && padByIndex.has(num)) {
          return padByIndex.get(num) ?? resolveBombColorMeta(entry);
        }
        return resolveBombColorMeta(entry);
      }
      const stepRec = asRecord(entry);
      if (
        typeof stepRec.color === "string" &&
        stepRec.color.trim().length > 0
      ) {
        return resolveBombColorMeta(stepRec.color, stepRec.color_vi);
      }
      if (
        typeof stepRec.simon_index === "number" &&
        padByIndex.has(stepRec.simon_index)
      ) {
        return (
          padByIndex.get(stepRec.simon_index) ?? resolveBombColorMeta("yellow")
        );
      }
      return resolveBombColorMeta("yellow");
    });

    if (
      explicitCurrent === undefined &&
      totalStages > 1 &&
      !module.solved &&
      parsed.length === totalStages &&
      currentStage < parsed.length
    ) {
      return parsed.slice(0, currentStage);
    }
    return parsed;
  }, [
    currentStage,
    module.solved,
    pads,
    rec.active_sequence,
    rec.colors,
    rec.current_sequence,
    rec.flash_sequence,
    rec.sequence,
    rec.steps,
    rec.visible_sequence,
    totalStages,
  ]);

  const sequenceKey = useMemo(
    () => activeSequence.map((c) => c.key).join(","),
    [activeSequence],
  );

  const [flashState, setFlashState] = useState<{
    stepIndex: number;
    lit: boolean;
  }>({ stepIndex: 0, lit: true });

  useEffect(() => {
    if (module.solved || activeSequence.length === 0) {
      setFlashState({ stepIndex: -1, lit: false });
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;

    const scheduleBeat = (stepIdx: number, lit: boolean) => {
      if (cancelled) {
        return;
      }
      setFlashState({ stepIndex: stepIdx, lit });
      const isLastStep = stepIdx >= activeSequence.length - 1;
      const delayMs = lit ? 540 : isLastStep ? 650 : 210;

      timerId = window.setTimeout(() => {
        if (lit) {
          scheduleBeat(stepIdx, false);
        } else {
          const nextIdx = isLastStep ? 0 : stepIdx + 1;
          scheduleBeat(nextIdx, true);
        }
      }, delayMs);
    };

    scheduleBeat(0, true);
    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [activeSequence.length, module.solved, sequenceKey]);

  const currentlyFlashingColor =
    !module.solved &&
    flashState.lit &&
    flashState.stepIndex >= 0 &&
    flashState.stepIndex < activeSequence.length
      ? (activeSequence[flashState.stepIndex] ?? null)
      : null;

  return (
    <article
      className="arcade-card arcade-card--elevated"
      data-testid={`deaf-module-simon-${module.module_id}`}
      aria-label="Module Đèn Màu Nháy Simon"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved
          ? "var(--status-success)"
          : "var(--border-strong)",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#0C100E",
              border: "1.5px solid var(--brand-primary)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--brand-primary)",
            }}
          >
            <SimonBeaconSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem" }}>Đèn Nháy Chuỗi Màu Simon</h3>
            <p style={{ fontSize: "0.77rem", color: "var(--text-muted)" }}>
              Đọc đúng thứ tự màu đèn nháy theo từng nhịp
            </p>
          </div>
        </div>
        <BombModuleSolvedPill solved={module.solved} />
      </header>

      {/* Stage & Blind Input Progress Strip */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "0.5rem",
          padding: "0.4rem 0.75rem",
          borderRadius: 8,
          background: "#0D1410",
          border: "1px solid #2A382F",
          fontSize: "0.78rem",
        }}
      >
        <span>
          Vòng nháy:{" "}
          <strong style={{ fontFamily: "var(--font-mono)", color: "var(--brand-primary)" }}>
            {module.solved ? totalStages : currentStage}/{totalStages}
          </strong>
        </span>
        <span>
          Khỉ Mù đã bấm:{" "}
          <strong style={{ fontFamily: "var(--font-mono)" }}>
            {module.solved ? currentStage : inputProgress}/{currentStage}
          </strong>
        </span>
      </div>

      {/* 2x2 Full-Color Flashing Simon Lenses */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: "0.65rem",
        }}
      >
        {pads.map((pad) => {
          const isFlashingNow =
            currentlyFlashingColor !== null &&
            currentlyFlashingColor.key === pad.colorMeta.key;

          return (
            <div
              key={pad.simonIndex}
              data-testid={`deaf-simon-pad-${pad.simonIndex}`}
              role="img"
              aria-label={`Đèn vị trí số ${pad.simonIndex}: màu ${pad.colorMeta.labelVi}${
                isFlashingNow ? ", đang nháy sáng" : ""
              }`}
              style={{
                position: "relative",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.25rem",
                minHeight: 82,
                padding: "0.6rem 0.5rem",
                borderRadius: 12,
                background: isFlashingNow
                  ? pad.colorMeta.fill
                  : "rgba(12, 16, 14, 0.9)",
                border: `2.5px solid ${
                  isFlashingNow ? pad.colorMeta.highlight : pad.colorMeta.fill
                }`,
                color: isFlashingNow
                  ? pad.colorMeta.onFillText
                  : "var(--text-primary)",
                boxShadow: isFlashingNow
                  ? `0 0 24px ${pad.colorMeta.glow}, inset 0 0 12px ${pad.colorMeta.highlight}`
                  : "inset 0 2px 8px rgba(0, 0, 0, 0.7)",
                transform: isFlashingNow ? "scale(1.03)" : "scale(1)",
                transition:
                  "transform 120ms ease, box-shadow 120ms ease, background-color 120ms ease",
              }}
            >
              <div
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "0 0.25rem",
                  fontSize: "0.7rem",
                  fontWeight: 800,
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)" }}>
                  NÚT #{pad.simonIndex}
                </span>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: "50%",
                    background: isFlashingNow
                      ? pad.colorMeta.highlight
                      : pad.colorMeta.fill,
                  }}
                />
              </div>
              <span style={{ fontSize: "0.95rem", fontWeight: 900 }}>
                {pad.colorMeta.labelVi}
              </span>
              <span style={{ fontSize: "0.68rem", fontWeight: 700, opacity: 0.88 }}>
                {isFlashingNow ? "ĐANG NHÁY!" : `Ô số ${pad.simonIndex}`}
              </span>
            </div>
          );
        })}
      </div>

      {/* Sequence Beat Tracker Strip */}
      <div
        data-testid="deaf-simon-sequence"
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.4rem",
          padding: "0.55rem 0.7rem",
          borderRadius: 10,
          background: "#0A0F0C",
          border: "1px solid #26352C",
        }}
      >
        <span
          style={{
            fontSize: "0.73rem",
            fontWeight: 700,
            color: "var(--text-muted)",
          }}
        >
          Chuỗi màu đang phát lặp lại ({activeSequence.length} bước):
        </span>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
          {activeSequence.length === 0 ? (
            <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              Đang đồng bộ chuỗi đèn...
            </span>
          ) : (
            activeSequence.map((stepColor, idx) => {
              const isActiveBeat =
                !module.solved &&
                flashState.lit &&
                flashState.stepIndex === idx;
              return (
                <span
                  key={`${stepColor.key}-${idx}`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.3rem",
                    padding: "0.2rem 0.55rem",
                    borderRadius: 999,
                    background: isActiveBeat ? stepColor.fill : "#16201A",
                    color: isActiveBeat
                      ? stepColor.onFillText
                      : "var(--text-primary)",
                    border: `1.5px solid ${stepColor.border}`,
                    boxShadow: isActiveBeat
                      ? `0 0 12px ${stepColor.glow}`
                      : "none",
                    fontSize: "0.75rem",
                    fontWeight: 800,
                    transition: "all 120ms ease",
                  }}
                >
                  <span style={{ fontFamily: "var(--font-mono)" }}>
                    {idx + 1}.
                  </span>
                  <span>{stepColor.labelVi}</span>
                </span>
              );
            })
          )}
        </div>
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 5: Blackout Dark Overlay & 3-Flip Circuit Breaker (FR-07)
   ========================================================================== */

interface BlackoutBreakerOverlayProps {
  flipsDone: number;
  flipsRequired: number;
  breakerPending: boolean;
  disabled: boolean;
  onFlip: () => void;
}

const BlackoutBreakerOverlay: React.FC<BlackoutBreakerOverlayProps> = ({
  flipsDone,
  flipsRequired,
  breakerPending,
  disabled,
  onFlip,
}) => {
  const totalSwitches = Math.max(1, flipsRequired || 3);
  const completed = clampNumber(flipsDone, 0, totalSwitches);
  const remaining = Math.max(0, totalSwitches - completed);

  return (
    <div
      className="blackout-mask__overlay"
      role="alert"
      aria-live="assertive"
      data-testid="deaf-blackout-overlay"
    >
      <div
        style={{
          maxWidth: 440,
          width: "100%",
          padding: "1.35rem 1.25rem",
          borderRadius: 16,
          background: "rgba(15, 20, 17, 0.96)",
          border: "2px solid var(--status-warning)",
          boxShadow:
            "0 16px 40px rgba(0, 0, 0, 0.85), 0 0 28px rgba(249, 115, 22, 0.32)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "1rem",
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "0.45rem",
            padding: "0.28rem 0.75rem",
            borderRadius: 999,
            background: "var(--status-warning-bg)",
            border: "1.5px solid var(--status-warning)",
            color: "#FDBA74",
            fontSize: "0.78rem",
            fontWeight: 800,
            letterSpacing: "0.05em",
            textTransform: "uppercase",
          }}
        >
          <BreakerBoltSvg size={16} />
          <span>SỰ CỐ MẤT ĐIỆN TOÀN KHOANG BOM</span>
        </div>

        <div>
          <h3 style={{ fontSize: "1.25rem", marginBottom: "0.3rem" }}>
            Quả bom đang tối om — Bật đủ {totalSwitches} cầu dao!
          </h3>
          <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            Đã đóng điện {completed}/{totalSwitches} chốt (còn {remaining} lần
            gạt để khôi phục đèn quan sát).
          </p>
        </div>

        {/* 3 Interactive SVG Circuit Breaker Levers */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${totalSwitches}, minmax(0, 1fr))`,
            gap: "0.7rem",
            width: "100%",
          }}
        >
          {Array.from({ length: totalSwitches }).map((_, idx) => {
            const switchNum = idx + 1;
            const isEngaged = idx < completed;
            const isNextTarget = idx === completed;

            return (
              <button
                key={switchNum}
                type="button"
                disabled={disabled || breakerPending || isEngaged}
                onClick={onFlip}
                data-testid={`deaf-breaker-switch-${switchNum}`}
                aria-label={
                  isEngaged
                    ? `Cầu dao số ${switchNum}: Đã bật`
                    : `Gạt cầu dao số ${switchNum}`
                }
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: "0.35rem",
                  padding: "0.65rem 0.45rem",
                  borderRadius: 12,
                  background: isEngaged ? "rgba(74, 222, 128, 0.16)" : "#181F1B",
                  border: isEngaged
                    ? "2px solid var(--status-success)"
                    : isNextTarget
                      ? "2px solid var(--brand-primary)"
                      : "1.5px solid #475569",
                  color: "var(--text-primary)",
                }}
              >
                <svg
                  width="38"
                  height="52"
                  viewBox="0 0 38 52"
                  aria-hidden="true"
                >
                  <rect
                    x="5"
                    y="4"
                    width="28"
                    height="44"
                    rx="6"
                    fill="#0B0F0D"
                    stroke={isEngaged ? "#4ADE80" : "#64748B"}
                    strokeWidth="2"
                  />
                  <circle
                    cx="19"
                    cy={isEngaged ? 13 : 39}
                    r="4"
                    fill={isEngaged ? "#4ADE80" : "#EF4444"}
                  />
                  <rect
                    x="13"
                    y={isEngaged ? 10 : 24}
                    width="12"
                    height="18"
                    rx="3"
                    fill={isEngaged ? "#4ADE80" : "#F97316"}
                  />
                </svg>
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "0.75rem",
                    fontWeight: 800,
                    color: isEngaged ? "var(--status-success)" : "#FDBA74",
                  }}
                >
                  {isEngaged ? `CHỐT ${switchNum}: BẬT` : `CHỐT ${switchNum}: TẮT`}
                </span>
              </button>
            );
          })}
        </div>

        {/* Primary Breaker Flip Button */}
        <button
          type="button"
          onClick={onFlip}
          disabled={disabled || breakerPending}
          className="arcade-btn arcade-btn--primary"
          data-testid="deaf-blackout-breaker-btn"
          style={{
            width: "100%",
            minHeight: 52,
            fontSize: "1rem",
            fontWeight: 800,
          }}
        >
          <BreakerBoltSvg size={20} />
          <span>
            {breakerPending
              ? "ĐANG GẠT CẦU DAO..."
              : `BẬT CẦU DAO KHẨN CẤP (${completed}/${totalSwitches})`}
          </span>
        </button>
      </div>
    </div>
  );
};

/* ==========================================================================
   Sub-Component 6: Live Mute Gesture + SVG Drawing Viewer (FR-04)
   ========================================================================== */

interface DecodedGesturePresentation {
  categoryLabelVi: string;
  headlineVi: string;
  badgeColor: string;
  fingerCount: number | null;
  colorMeta: BombColorVisualMeta | null;
}

const ACTION_VALUE_LABELS_VI: Record<string, string> = {
  cut: "Cắt dây ngay!",
  cut_wire: "Cắt dây ngay!",
  tap: "Bấm nhả nút ngay!",
  press: "Bấm phím ngay!",
  hold: "Nhấn & giữ nút!",
  release: "Thả nút ra ngay!",
  wait: "Khoan đã / Chờ lệnh!",
  stop: "Dừng lại! Đừng bấm!",
  yes: "Chính xác / Tiếp tục!",
  ok: "Đồng ý / Đúng rồi!",
  no: "Sai rồi / Dừng lại!",
  wrong: "Sai rồi!",
  repeat: "Đọc lại thông tin!",
  hurry: "Nhanh lên, sắp hết giờ!",
};

function decodeMuteGesture(
  category: string,
  rawValue: string,
): DecodedGesturePresentation {
  const cleanVal = rawValue.trim();
  const normVal = normalizeToken(cleanVal);

  if (category === "color") {
    const colorMeta = resolveBombColorMeta(cleanVal);
    return {
      categoryLabelVi: "Màu sắc",
      headlineVi: `Màu ${colorMeta.labelVi}`,
      badgeColor: colorMeta.fill,
      fingerCount: null,
      colorMeta,
    };
  }

  if (category === "fingers") {
    const digitMatch = cleanVal.match(/[1-5]/);
    const count = digitMatch ? Number.parseInt(digitMatch[0], 10) : null;
    return {
      categoryLabelVi: "Số ngón tay",
      headlineVi:
        count !== null ? `Giơ ${count} ngón tay (Số ${count})` : `Số: ${cleanVal}`,
      badgeColor: "#FACC15",
      fingerCount: count,
      colorMeta: null,
    };
  }

  const mappedAction = ACTION_VALUE_LABELS_VI[normVal];
  return {
    categoryLabelVi: "Hành động",
    headlineVi: mappedAction ?? (cleanVal || "Tín hiệu hành động"),
    badgeColor: "#4ADE80",
    fingerCount: null,
    colorMeta: null,
  };
}

interface NormalizedStroke {
  strokeId: string;
  color: string;
  points: Array<[number, number]>;
}

function normalizeSvgStrokes(
  rawStrokes: ReadonlyArray<DeafSvgStrokeItem>,
): NormalizedStroke[] {
  const result: NormalizedStroke[] = [];
  rawStrokes.forEach((item, idx) => {
    const rec = asRecord(item);
    const strokeId =
      typeof rec.stroke_id === "string" && rec.stroke_id.length > 0
        ? rec.stroke_id
        : `stroke-${idx}`;
    const color =
      typeof rec.color === "string" && rec.color.trim().length > 0
        ? rec.color.trim()
        : "#FACC15";
    const rawPts = Array.isArray(rec.points) ? rec.points : [];
    const pts: Array<[number, number]> = [];
    for (const pair of rawPts) {
      if (Array.isArray(pair) && pair.length >= 2) {
        const x = Number(pair[0]);
        const y = Number(pair[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          pts.push([x, y]);
        }
      }
    }
    if (pts.length > 0) {
      result.push({ strokeId, color, points: pts });
    }
  });
  return result;
}

interface MuteSignalsViewerProps {
  gestures: ReadonlyArray<DeafGestureItem>;
  strokes: ReadonlyArray<DeafSvgStrokeItem>;
}

const MuteSignalsViewer: React.FC<MuteSignalsViewerProps> = ({
  gestures,
  strokes,
}) => {
  const orderedGestures = useMemo(() => {
    const list = [...gestures];
    list.sort((a, b) => {
      const ta = Number(asRecord(a).created_at ?? 0);
      const tb = Number(asRecord(b).created_at ?? 0);
      return tb - ta;
    });
    return list;
  }, [gestures]);

  const normalizedStrokes = useMemo(
    () => normalizeSvgStrokes(strokes),
    [strokes],
  );

  const canvasViewBox = useMemo(() => {
    let maxX = 0;
    let maxY = 0;
    let hasFractionUnderOne = false;

    for (const stroke of normalizedStrokes) {
      for (const [x, y] of stroke.points) {
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if ((x > 0 && x < 1) || (y > 0 && y < 1)) {
          hasFractionUnderOne = true;
        }
      }
    }

    if (
      normalizedStrokes.length > 0 &&
      maxX <= 1.05 &&
      maxY <= 1.05 &&
      hasFractionUnderOne
    ) {
      return { width: 1, height: 1, dotRadius: 0.018 };
    }

    const width = Math.max(360, Math.ceil(maxX + 16));
    const height = Math.max(240, Math.ceil(maxY + 16));
    return { width, height, dotRadius: 4 };
  }, [normalizedStrokes]);

  const latestGesture =
    orderedGestures.length > 0 ? orderedGestures[0] : undefined;
  const latestDecoded = useMemo(() => {
    if (!latestGesture) {
      return null;
    }
    const rec = asRecord(latestGesture);
    return {
      id: String(rec.gesture_id ?? "latest"),
      createdAt: Number(rec.created_at ?? 0),
      decoded: decodeMuteGesture(
        String(rec.category ?? "action"),
        String(rec.value ?? ""),
      ),
    };
  }, [latestGesture]);

  return (
    <aside
      className="arcade-card"
      aria-label="Tín hiệu cử chỉ và bảng vẽ tay từ Khỉ Câm"
      data-testid="deaf-mute-signal-viewer"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "1.1rem",
      }}
    >
      {/* Part 1: Live Mute Gesture Stream */}
      <section
        data-testid="deaf-mute-gestures-feed"
        style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}
      >
        <header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            paddingBottom: "0.6rem",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: "#0C100E",
                border: "1.5px solid var(--brand-accent)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--brand-accent)",
              }}
            >
              <GestureHandSvg size={17} />
            </span>
            <div>
              <h3 style={{ fontSize: "1rem" }}>Cử Chỉ Của Khỉ Câm</h3>
              <p style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                Phiên dịch màu / số ngón / lệnh sang lời cho Khỉ Mù
              </p>
            </div>
          </div>
          <span
            className="arcade-pill"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.75rem",
              padding: "0.18rem 0.55rem",
            }}
          >
            {orderedGestures.length} tín hiệu
          </span>
        </header>

        {!latestDecoded ? (
          <div
            data-testid="deaf-mute-gestures-empty"
            style={{
              padding: "1.1rem",
              borderRadius: 12,
              background: "#0C100E",
              border: "1.5px dashed var(--border-subtle)",
              textAlign: "center",
              color: "var(--text-muted)",
              fontSize: "0.84rem",
            }}
          >
            Chưa có cử chỉ mới — Khi Khỉ Câm ra hiệu màu sắc, giơ 1–5 ngón tay
            hoặc lệnh hành động sẽ sáng lên tại đây.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
            {/* Featured Latest Gesture Card */}
            <div
              data-testid="deaf-mute-gesture-latest"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.85rem",
                padding: "0.8rem 0.9rem",
                borderRadius: 12,
                background: "var(--bg-surface-elevated)",
                border: "2px solid var(--brand-primary)",
                boxShadow: "0 0 18px rgba(250, 204, 21, 0.16)",
              }}
            >
              {/* Visual Emblem by Gesture Category */}
              <div
                style={{
                  width: 54,
                  height: 54,
                  borderRadius: 12,
                  background: "#0C100E",
                  border: "1.5px solid var(--border-strong)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                {latestDecoded.decoded.colorMeta ? (
                  <span
                    aria-hidden="true"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: "50%",
                      background: latestDecoded.decoded.colorMeta.fill,
                      border: `2.5px solid ${latestDecoded.decoded.colorMeta.highlight}`,
                      boxShadow: `0 0 14px ${latestDecoded.decoded.colorMeta.glow}`,
                    }}
                  />
                ) : latestDecoded.decoded.fingerCount !== null ? (
                  <FingersCountSvg
                    count={latestDecoded.decoded.fingerCount}
                    size={42}
                  />
                ) : (
                  <span style={{ color: "var(--brand-accent)" }}>
                    <GestureHandSvg size={26} />
                  </span>
                )}
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.4rem",
                    fontSize: "0.72rem",
                    marginBottom: "0.2rem",
                  }}
                >
                  <span
                    style={{
                      fontWeight: 800,
                      color: "var(--brand-primary)",
                      textTransform: "uppercase",
                    }}
                  >
                    {latestDecoded.decoded.categoryLabelVi} • MỚI NHẤT
                  </span>
                  <time
                    style={{
                      fontFamily: "var(--font-mono)",
                      color: "var(--text-muted)",
                    }}
                  >
                    {formatSignalClockVi(latestDecoded.createdAt)}
                  </time>
                </div>
                <p
                  style={{
                    fontSize: "1.05rem",
                    fontWeight: 800,
                    color: "var(--text-primary)",
                    wordBreak: "break-word",
                  }}
                >
                  {latestDecoded.decoded.headlineVi}
                </p>
              </div>
            </div>

            {/* Recent Gesture History Pills */}
            {orderedGestures.length > 1 && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "0.4rem",
                  maxHeight: 96,
                  overflowY: "auto",
                }}
              >
                {orderedGestures.slice(1, 9).map((g, idx) => {
                  const rec = asRecord(g);
                  const info = decodeMuteGesture(
                    String(rec.category ?? "action"),
                    String(rec.value ?? ""),
                  );
                  return (
                    <span
                      key={String(rec.gesture_id ?? idx)}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.35rem",
                        padding: "0.22rem 0.55rem",
                        borderRadius: 999,
                        background: "#101713",
                        border: "1px solid var(--border-subtle)",
                        fontSize: "0.75rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: info.badgeColor,
                        }}
                      />
                      <span>{info.headlineVi}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Part 2: Live Freehand SVG Drawing Viewer */}
      <section
        data-testid="deaf-mute-drawing-viewer"
        style={{ display: "flex", flexDirection: "column", gap: "0.7rem" }}
      >
        <header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            paddingTop: "0.4rem",
            borderTop: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
            <span
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                background: "#0C100E",
                border: "1.5px solid var(--brand-primary)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--brand-primary)",
              }}
            >
              <CanvasBrushSvg size={16} />
            </span>
            <div>
              <h3 style={{ fontSize: "1rem" }}>Bảng Vẽ Tay SVG Khỉ Câm</h3>
              <p style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                Đồng bộ trực tiếp từng nét vẽ ký hiệu &amp; sơ đồ
              </p>
            </div>
          </div>
          <span
            className="arcade-pill"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.75rem",
              padding: "0.18rem 0.55rem",
            }}
          >
            {normalizedStrokes.length} nét
          </span>
        </header>

        <div
          style={{
            position: "relative",
            width: "100%",
            aspectRatio: "3 / 2",
            minHeight: 190,
            borderRadius: 12,
            background: "#070B09",
            border: "2px solid var(--border-strong)",
            overflow: "hidden",
            boxShadow: "inset 0 2px 12px rgba(0, 0, 0, 0.8)",
          }}
        >
          <svg
            data-testid="deaf-mute-drawing-svg"
            width="100%"
            height="100%"
            viewBox={`0 0 ${canvasViewBox.width} ${canvasViewBox.height}`}
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Bảng vẽ SVG từ Khỉ Câm gồm ${normalizedStrokes.length} nét vẽ`}
            style={{ display: "block", width: "100%", height: "100%" }}
          >
            <defs>
              <pattern
                id="deaf-mute-svg-grid"
                width="24"
                height="24"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 24 0 L 0 0 0 24"
                  fill="none"
                  stroke="rgba(74, 222, 128, 0.08)"
                  strokeWidth="1"
                />
              </pattern>
            </defs>
            {canvasViewBox.width > 2 && (
              <rect
                width={canvasViewBox.width}
                height={canvasViewBox.height}
                fill="url(#deaf-mute-svg-grid)"
              />
            )}

            {normalizedStrokes.map((stroke, idx) => {
              const isNewest = idx === normalizedStrokes.length - 1;
              if (stroke.points.length === 1) {
                const pt = stroke.points[0];
                if (!pt) {
                  return null;
                }
                return (
                  <circle
                    key={stroke.strokeId}
                    cx={pt[0]}
                    cy={pt[1]}
                    r={canvasViewBox.dotRadius}
                    fill={stroke.color}
                  />
                );
              }
              const pathData = stroke.points
                .map(
                  ([x, y], pIdx) =>
                    `${pIdx === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`,
                )
                .join(" ");
              return (
                <path
                  key={stroke.strokeId}
                  d={pathData}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth={isNewest ? 4 : 3.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>

          {normalizedStrokes.length === 0 && (
            <div
              data-testid="deaf-mute-drawing-empty"
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.45rem",
                padding: "1rem",
                textAlign: "center",
                color: "var(--text-muted)",
                pointerEvents: "none",
              }}
            >
              <CanvasBrushSvg size={22} />
              <p style={{ fontSize: "0.83rem", fontWeight: 600 }}>
                Bảng vẽ đang trống
              </p>
              <p style={{ fontSize: "0.75rem" }}>
                Nét vẽ tay của Khỉ Câm sẽ hiển thị thời gian thực tại đây.
              </p>
            </div>
          )}
        </div>
      </section>
    </aside>
  );
};

/* ==========================================================================
   Main Component: DeafCockpit
   ========================================================================== */

export const DeafCockpit: React.FC<DeafCockpitProps> = ({
  roomState,
  match: matchProp,
  chaos: chaosProp,
  comms: commsProp,
  muteGestures: muteGesturesProp,
  svgStrokes: svgStrokesProp,
  remainingSec: remainingSecProp,
  disabled = false,
  demoRole,
  onFlipBreaker,
  onRefreshState,
  onChaosResult,
  onError,
  className = "",
}) => {
  const rawMatch = matchProp !== undefined ? matchProp : roomState?.match;
  const deafMatch = isDeafMatchView(rawMatch) ? rawMatch : null;

  const effectiveChaos: ChaosState | null =
    chaosProp ?? deafMatch?.chaos ?? null;
  const blackoutState = effectiveChaos?.blackout ?? null;
  const blackoutActive = Boolean(blackoutState?.active);

  const effectiveComms = commsProp ?? roomState?.comms ?? null;

  const resolvedGestures = useMemo<ReadonlyArray<DeafGestureItem>>(() => {
    if (muteGesturesProp) {
      return muteGesturesProp;
    }
    const rec = asRecord(effectiveComms);
    if (Array.isArray(rec.mute_gestures)) {
      return rec.mute_gestures as ReadonlyArray<DeafGestureItem>;
    }
    if (Array.isArray(rec.gestures)) {
      return rec.gestures as ReadonlyArray<DeafGestureItem>;
    }
    return [];
  }, [effectiveComms, muteGesturesProp]);

  const resolvedStrokes = useMemo<ReadonlyArray<DeafSvgStrokeItem>>(() => {
    if (svgStrokesProp) {
      return svgStrokesProp;
    }
    const rec = asRecord(effectiveComms);
    if (Array.isArray(rec.svg_strokes)) {
      return rec.svg_strokes as ReadonlyArray<DeafSvgStrokeItem>;
    }
    if (Array.isArray(rec.strokes)) {
      return rec.strokes as ReadonlyArray<DeafSvgStrokeItem>;
    }
    if (Array.isArray(rec.drawing_strokes)) {
      return rec.drawing_strokes as ReadonlyArray<DeafSvgStrokeItem>;
    }
    return [];
  }, [effectiveComms, svgStrokesProp]);

  const effectiveRemainingSec =
    remainingSecProp ?? deafMatch?.remaining_sec ?? null;
  const countdownParts = useMemo(
    () => formatCountdownMmSs(effectiveRemainingSec),
    [effectiveRemainingSec],
  );

  const [breakerPending, setBreakerPending] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<VisualStatusBanner | null>(
    null,
  );
  const [inlineError, setInlineError] = useState<string | null>(null);
  const bannerSeqRef = useRef<number>(0);

  const requestOptions = useMemo(
    () => (demoRole !== undefined ? { demoRole } : undefined),
    [demoRole],
  );

  const isMatchEnded = Boolean(deafMatch && deafMatch.status !== "playing");
  const isInteractionDisabled = disabled || isMatchEnded;

  const handleFlipBreaker = useCallback(async () => {
    if (isInteractionDisabled || breakerPending) {
      return;
    }
    setBreakerPending(true);
    setInlineError(null);

    try {
      const result = onFlipBreaker
        ? await onFlipBreaker()
        : await flipBlackoutBreaker(requestOptions);

      if (result) {
        onChaosResult?.(result);
        bannerSeqRef.current += 1;
        if (result.cleared) {
          setStatusBanner({
            id: bannerSeqRef.current,
            tone: "restored",
            text: "Đã đóng đủ 3 cầu dao — Nguồn điện khoang bom đã sáng trở lại!",
          });
        } else {
          const done = result.flips_done ?? (blackoutState?.flips_done ?? 0) + 1;
          const req = result.flips_required ?? blackoutState?.flips_required ?? 3;
          setStatusBanner({
            id: bannerSeqRef.current,
            tone: "warning",
            text: `Đã gạt cầu dao (${done}/${req}) — Tiếp tục gạt để bật sáng đèn!`,
          });
        }
      }
      await onRefreshState?.();
    } catch (err) {
      const msg = extractErrorMessageVi(
        err,
        "Không thể gạt cầu dao Mất Điện lúc này.",
      );
      setInlineError(msg);
      onError?.(msg);
    } finally {
      setBreakerPending(false);
    }
  }, [
    blackoutState?.flips_done,
    blackoutState?.flips_required,
    breakerPending,
    isInteractionDisabled,
    onChaosResult,
    onError,
    onFlipBreaker,
    onRefreshState,
    requestOptions,
  ]);

  if (!deafMatch) {
    return (
      <section
        className={`arcade-card ${className}`.trim()}
        data-testid="deaf-cockpit-loading"
        aria-live="polite"
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            marginBottom: "0.75rem",
          }}
        >
          <RoleMonkeyIcon role="deaf" size={32} />
          <div>
            <h2 style={{ fontSize: "1.15rem" }}>
              Buồng Quan Sát Khỉ Điếc — Đôi Mắt &amp; Phiên Dịch
            </h2>
            <p style={{ fontSize: "0.88rem", color: "var(--text-muted)" }}>
              Đang đồng bộ hình ảnh quả bom màu sắc và tín hiệu Khỉ Câm...
            </p>
          </div>
        </div>
        <div
          className="skeleton-block"
          style={{ height: 150, width: "100%" }}
        />
      </section>
    );
  }

  const serialCode = extractSerialCode(deafMatch);
  const serialParity = analyzeSerialLastDigit(serialCode);

  return (
    <div
      className={`deaf-cockpit ${className}`.trim()}
      data-testid="deaf-cockpit"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "1.15rem",
      }}
    >
      {/* Top Role Banner: Eyes & Translator + Hard-Muted Speaker Badge */}
      <section
        className="arcade-card"
        aria-label="Thông tin khoang quan sát Khỉ Điếc"
        style={{
          padding: "0.9rem 1.15rem",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.85rem",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: "#0C100E",
              border: "1.5px solid var(--brand-primary)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <RoleMonkeyIcon role="deaf" size={28} />
          </div>
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.45rem",
                flexWrap: "wrap",
              }}
            >
              <h2 style={{ fontSize: "1.1rem" }}>
                KHỈ ĐIẾC — ĐÔI MẮT &amp; PHIÊN DỊCH
              </h2>
              <span
                className="arcade-pill"
                style={{
                  borderColor: "var(--brand-primary)",
                  color: "var(--brand-primary)",
                  fontSize: "0.74rem",
                  padding: "0.15rem 0.55rem",
                }}
              >
                <EyeObserverSvg size={14} />
                <span>Quan sát toàn bộ màu &amp; ký hiệu</span>
              </span>
              <span
                className="arcade-pill"
                data-testid="deaf-hard-muted-badge"
                style={{
                  borderColor: "var(--status-warning)",
                  color: "#FDBA74",
                  fontSize: "0.74rem",
                  padding: "0.15rem 0.55rem",
                }}
              >
                <SpeakerLockedSvg size={14} />
                <span>Loa đã khóa cứng</span>
              </span>
            </div>
            <p style={{ fontSize: "0.83rem", color: "var(--text-secondary)" }}>
              Bạn thấy mọi màu sắc, mã Serial và tín hiệu Khỉ Câm nhưng không
              chạm được vào bom. Hãy nói bộ đàm hoặc nhắn chỉ đạo cho Khỉ Mù!
            </p>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "0.55rem",
          }}
        >
          <span
            className="arcade-pill"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            Đã gỡ: {deafMatch.solved_count}/{deafMatch.total_modules}
          </span>
          <span
            className="arcade-pill"
            style={{ fontFamily: "var(--font-mono)" }}
          >
            Lỗi: {deafMatch.strikes}/{deafMatch.max_strikes}
          </span>
          {effectiveChaos?.blackout_enabled && !blackoutActive && (
            <span
              className="arcade-pill"
              style={{ fontSize: "0.77rem", color: "var(--brand-accent)" }}
            >
              <BreakerBoltSvg size={14} />
              <span>Điện khoang bom: Ổn định</span>
            </span>
          )}
        </div>
      </section>

      {/* Inline Status / Error Toast */}
      {(inlineError || statusBanner) && (
        <div
          role={inlineError ? "alert" : "status"}
          aria-live="polite"
          data-testid="deaf-cockpit-feedback"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.75rem",
            padding: "0.65rem 1rem",
            borderRadius: 10,
            background: inlineError
              ? "var(--status-danger-bg)"
              : statusBanner?.tone === "restored"
                ? "var(--status-success-bg)"
                : "var(--status-warning-bg)",
            border: inlineError
              ? "1.5px solid var(--status-danger)"
              : statusBanner?.tone === "restored"
                ? "1.5px solid var(--status-success)"
                : "1.5px solid var(--status-warning)",
            color: "var(--text-primary)",
            fontSize: "0.88rem",
            fontWeight: 600,
          }}
        >
          <span>{inlineError ?? statusBanner?.text}</span>
          <button
            type="button"
            onClick={() => {
              setInlineError(null);
              setStatusBanner(null);
            }}
            aria-label="Đóng thông báo"
            style={{
              background: "transparent",
              border: "1px solid var(--border-strong)",
              borderRadius: 6,
              color: "var(--text-primary)",
              padding: "0.2rem 0.55rem",
              fontSize: "0.76rem",
            }}
          >
            Đóng
          </button>
        </div>
      )}

      {/* Responsive 2-Column Cockpit Split Grid: Full-Color SVG Bomb + Mute Viewer */}
      <div className="cockpit-split-grid">
        {/* Left Column: Full-Color SVG Bomb Chassis + Blackout Overlay */}
        <section
          className="arcade-card blackout-mask"
          data-testid="deaf-bomb-chassis"
          aria-label={`Quả bom Chuối đầy đủ màu sắc, mã serial ${serialCode}`}
          style={{
            position: "relative",
            overflow: "hidden",
            padding: "1.1rem",
            background:
              "linear-gradient(180deg, #17211B 0%, #101713 100%)",
            border: "2.5px solid var(--border-strong)",
          }}
        >
          {/* Bomb Visual Interior (Obscured & Pitch-Dark during Blackout) */}
          <div
            aria-hidden={blackoutActive}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "1rem",
              filter: blackoutActive
                ? "brightness(0.05) blur(7px)"
                : "none",
              opacity: blackoutActive ? 0.12 : 1,
              pointerEvents: blackoutActive ? "none" : "auto",
              userSelect: blackoutActive ? "none" : "auto",
              transition: "filter 220ms ease, opacity 220ms ease",
            }}
          >
            {/* SVG Industrial Banana-Bomb Header & Serial Plate */}
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.85rem",
                padding: "0.75rem 0.95rem",
                borderRadius: 12,
                background: "#0A0F0C",
                border: "2px solid #2F4236",
              }}
            >
              {/* Bomb Casing SVG Emblem + Serial Code Plate */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.8rem",
                  flexWrap: "wrap",
                }}
              >
                <svg
                  width="56"
                  height="44"
                  viewBox="0 0 56 44"
                  aria-hidden="true"
                >
                  <rect
                    x="2"
                    y="8"
                    width="44"
                    height="28"
                    rx="7"
                    fill="#222D26"
                    stroke="#FACC15"
                    strokeWidth="2"
                  />
                  <rect x="8" y="13" width="8" height="18" rx="2" fill="#EF4444" />
                  <rect x="19" y="13" width="8" height="18" rx="2" fill="#EF4444" />
                  <rect x="30" y="13" width="8" height="18" rx="2" fill="#EF4444" />
                  <path
                    d="M46 22h5c2 0 3-3 3-6"
                    fill="none"
                    stroke="#F97316"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                  />
                  <circle cx="54" cy="13" r="3" fill="#FACC15" />
                </svg>

                <div>
                  <div
                    style={{
                      fontSize: "0.7rem",
                      fontWeight: 800,
                      letterSpacing: "0.08em",
                      color: "var(--text-muted)",
                      textTransform: "uppercase",
                    }}
                  >
                    MÃ SERIAL QUẢ BOM
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.55rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      data-testid="deaf-serial-code"
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: "1.3rem",
                        fontWeight: 900,
                        letterSpacing: "0.1em",
                        color: "var(--brand-primary)",
                        padding: "0.1rem 0.55rem",
                        borderRadius: 6,
                        background: "#141D17",
                        border: "1.5px solid rgba(250, 204, 21, 0.45)",
                      }}
                    >
                      {serialCode}
                    </span>
                    <span
                      style={{
                        fontSize: "0.76rem",
                        fontWeight: 700,
                        color: "var(--text-secondary)",
                        padding: "0.2rem 0.55rem",
                        borderRadius: 999,
                        background: "#16211A",
                        border: "1px solid #33463A",
                      }}
                    >
                      Số cuối: <strong>{serialParity.lastDigit}</strong> ({
                        serialParity.parityVi
                      })
                    </span>
                  </div>
                </div>
              </div>

              {/* Live Bomb Clock & Strike Lamps Readout */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.75rem",
                }}
              >
                <div className="led-timer-frame">
                  <span
                    className="led-digit-glow"
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "1.15rem",
                      fontWeight: 900,
                      letterSpacing: "0.08em",
                    }}
                  >
                    {countdownParts.formattedMmSs}
                  </span>
                </div>
                <div
                  aria-label={`Đèn báo lỗi: ${deafMatch.strikes} trên ${deafMatch.max_strikes}`}
                  style={{ display: "inline-flex", gap: "0.35rem" }}
                >
                  {Array.from({ length: deafMatch.max_strikes }).map(
                    (_, idx) => {
                      const tripped = idx < deafMatch.strikes;
                      return (
                        <span
                          key={idx}
                          style={{
                            width: 14,
                            height: 14,
                            borderRadius: "50%",
                            background: tripped ? "#EF4444" : "#1E293B",
                            border: tripped
                              ? "2px solid #FCA5A5"
                              : "1.5px solid #475569",
                            boxShadow: tripped
                              ? "0 0 10px rgba(239, 68, 68, 0.85)"
                              : "none",
                          }}
                        />
                      );
                    },
                  )}
                </div>
              </div>
            </div>

            {/* Full-Color Bomb Modules 2-Up Grid */}
            <div className="module-cards-grid">
              {deafMatch.modules.map((mod) => {
                switch (mod.kind) {
                  case "wires":
                    return (
                      <FullColorWiresCard key={mod.module_id} module={mod} />
                    );
                  case "button":
                    return (
                      <FullColorButtonCard key={mod.module_id} module={mod} />
                    );
                  case "keypad":
                    return (
                      <FullColorKeypadCard key={mod.module_id} module={mod} />
                    );
                  case "simon":
                    return (
                      <FullColorSimonCard key={mod.module_id} module={mod} />
                    );
                  default:
                    return null;
                }
              })}
            </div>
          </div>

          {/* Active Blackout Dark Mask & 3-Flip Circuit Breaker */}
          {blackoutActive && (
            <BlackoutBreakerOverlay
              flipsDone={blackoutState?.flips_done ?? 0}
              flipsRequired={blackoutState?.flips_required ?? 3}
              breakerPending={breakerPending}
              disabled={isInteractionDisabled}
              onFlip={() => {
                void handleFlipBreaker();
              }}
            />
          )}
        </section>

        {/* Right Column: Live Mute Gestures & Freehand SVG Drawing Viewer */}
        <MuteSignalsViewer
          gestures={resolvedGestures}
          strokes={resolvedStrokes}
        />
      </div>
    </div>
  );
};

export default DeafCockpit;
