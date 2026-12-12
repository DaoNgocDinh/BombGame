import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiClientError,
  executeModuleAction,
  ventOverheat,
} from "../api/client";
import {
  playButtonClick,
  playWireSnip,
  syncOverheatSiren,
} from "../audio/sfxEngine";
import type {
  ChaosActionResponse,
  ChaosState,
  ModuleActionRequest,
  ModuleActionResponse,
  RoomStateResponse,
  SeatRole,
} from "../types/game";
import {
  BrailleTactilePad,
  RoleMonkeyIcon,
  formatBrailleDotsVi,
  formatCountdownMmSs,
} from "./SvgPrimitives";

/* ==========================================================================
   Exported Role-Filtered Types for Blind Cockpit (FR-04, FR-06, FR-07)
   ========================================================================== */

export type BlindMatchPayload = Extract<
  NonNullable<RoomStateResponse["match"]>,
  { role_view: "blind" }
>;

export type BlindModulePayload = BlindMatchPayload["modules"][number];
export type BlindWiresModulePayload = Extract<
  BlindModulePayload,
  { kind: "wires" }
>;
export type BlindButtonModulePayload = Extract<
  BlindModulePayload,
  { kind: "button" }
>;
export type BlindKeypadModulePayload = Extract<
  BlindModulePayload,
  { kind: "keypad" }
>;
export type BlindSimonModulePayload = Extract<
  BlindModulePayload,
  { kind: "simon" }
>;
export type BlindQuickChatItem =
  RoomStateResponse["comms"]["quick_chats"][number];

export interface BlindCockpitProps {
  /** Toàn bộ trạng thái phòng từ GET /api/state (nguồn dữ liệu tiện lợi). */
  roomState?: RoomStateResponse | null;
  /** Dữ liệu trận đấu đã lọc cho góc nhìn Khỉ Mù (role_view === 'blind'). */
  match?: BlindMatchPayload | RoomStateResponse["match"] | null;
  /** Trạng thái sự cố Hỗn Loạn (ghi đè match.chaos nếu truyền riêng). */
  chaos?: ChaosState | null;
  /** Danh sách tin nhắn văn bản chỉ đạo từ Khỉ Điếc (ghi đè roomState.comms.quick_chats). */
  quickChats?: ReadonlyArray<BlindQuickChatItem> | null;
  /** Toàn bộ luồng giao tiếp tạm thời từ GET /api/state. */
  comms?: RoomStateResponse["comms"] | null;
  /** Thời gian đếm ngược còn lại (giây) để canh thả nút cơ học chính xác. */
  remainingSec?: number | null;
  /** Vô hiệu hóa toàn bộ thao tác gỡ bom (ví dụ khi trận đã kết thúc). */
  disabled?: boolean;
  /** Góc nhìn Demo hiện tại nếu Chủ phòng đang điều khiển ở chế độ Demo 1 người. */
  demoRole?: SeatRole | null;
  /** Ghi đè hàm gọi API thao tác module (mặc định gọi POST /api/game/modules/{id}/action). */
  onModuleAction?: (
    moduleId: string,
    payload: ModuleActionRequest,
  ) => Promise<ModuleActionResponse | void> | void;
  /** Ghi đè hàm gọi API Xả Áp khi Quá Nhiệt (mặc định gọi POST /api/game/chaos/overheat/vent). */
  onVentOverheat?: () => Promise<ChaosActionResponse | void> | void;
  /** Làm mới trạng thái phòng ngay sau khi thực hiện thao tác. */
  onRefreshState?: () => Promise<void> | void;
  /** Callback nhận kết quả đánh giá sau mỗi thao tác module. */
  onActionResult?: (response: ModuleActionResponse) => void;
  /** Callback nhận kết quả sau khi bấm van Xả Áp. */
  onChaosResult?: (response: ChaosActionResponse) => void;
  /** Đẩy thông báo lỗi tiếng Việt lên banner/toast chung của ứng dụng. */
  onError?: (messageVi: string) => void;
  /** Lớp CSS bổ sung cho khung ngoài cùng. */
  className?: string;
}

interface TactileFeedbackBanner {
  id: number;
  tone: "neutral" | "strike" | "solved";
  text: string;
}

/* ==========================================================================
   Neutral Tactile Inline SVG Icons (16-20px, Zero Emojis, Zero Color Spoilers)
   ========================================================================== */

const TactileHandSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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

const WireCutterSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <line x1="20" y1="4" x2="8.12" y2="15.88" />
    <line x1="14.47" y1="14.48" x2="20" y2="20" />
    <line x1="8.12" y1="8.12" x2="12" y2="12" />
  </svg>
);

const PlungerSwitchSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <rect x="3" y="13" width="18" height="7" rx="2" />
    <path d="M7 13V9a5 5 0 0 1 10 0v4" />
    <line x1="12" y1="4" x2="12" y2="2" />
  </svg>
);

const BrailleGridSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    aria-hidden="true"
  >
    <circle cx="8" cy="5" r="1.8" fill="currentColor" />
    <circle cx="16" cy="5" r="1.8" />
    <circle cx="8" cy="12" r="1.8" fill="currentColor" />
    <circle cx="16" cy="12" r="1.8" fill="currentColor" />
    <circle cx="8" cy="19" r="1.8" />
    <circle cx="16" cy="19" r="1.8" fill="currentColor" />
  </svg>
);

const SimonMatrixSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
    <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
    <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
  </svg>
);

const SteamValveSvg: React.FC<{ size?: number }> = ({ size = 20 }) => (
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
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="2.5" />
    <line x1="12" y1="4" x2="12" y2="9.5" />
    <line x1="12" y1="14.5" x2="12" y2="20" />
    <line x1="4" y1="12" x2="9.5" y2="12" />
    <line x1="14.5" y1="12" x2="20" y2="12" />
  </svg>
);

const RadioFeedSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <line x1="8" y1="9" x2="16" y2="9" />
    <line x1="8" y1="13" x2="13" y2="13" />
  </svg>
);

const CheckSealSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

/* ==========================================================================
   Helpers
   ========================================================================== */

function isBlindMatchView(
  match: BlindMatchPayload | RoomStateResponse["match"] | null | undefined,
): match is BlindMatchPayload {
  return Boolean(match && match.role_view === "blind");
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

function formatChatClockVi(createdAtSec: number): string {
  if (!Number.isFinite(createdAtSec) || createdAtSec <= 0) {
    return "--:--";
  }
  try {
    const date = new Date(createdAtSec * 1000);
    return date.toLocaleTimeString("vi-VN", {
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

/* ==========================================================================
   Sub-Component: Overheat Pressure Gauge & Vent Panel (FR-07)
   ========================================================================== */

interface OverheatHazardPanelProps {
  remainingWindowSec: number;
  totalWindowSec: number;
  ventPending: boolean;
  disabled: boolean;
  onVent: () => void;
}

const OverheatHazardPanel: React.FC<OverheatHazardPanelProps> = ({
  remainingWindowSec,
  totalWindowSec,
  ventPending,
  disabled,
  onVent,
}) => {
  const safeTotal = totalWindowSec > 0 ? totalWindowSec : 14;
  const safeRemaining = clampNumber(remainingWindowSec, 0, safeTotal);
  const rawRatio = 1 - safeRemaining / safeTotal;
  const pressurePct = Math.round(clampNumber(rawRatio * 100, 8, 100));
  const needleAngleDeg = -90 + (pressurePct / 100) * 180;

  return (
    <section
      className="arcade-card arcade-card--blind overheat-pulse"
      role="alert"
      aria-live="assertive"
      aria-label="Cảnh báo Chuối Quá Nhiệt: Áp suất tăng cao, cần bấm nút Xả Áp ngay"
      data-testid="blind-overheat-panel"
      style={{
        background:
          "linear-gradient(135deg, rgba(45, 24, 16, 0.96) 0%, rgba(28, 32, 38, 0.98) 100%)",
        borderWidth: 2,
        padding: "1rem 1.25rem",
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "1rem",
        }}
      >
        {/* Left: SVG Industrial Pressure Gauge */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "1rem",
            flex: "1 1 280px",
          }}
        >
          <div
            style={{
              width: 112,
              height: 74,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <svg
              width={112}
              height={74}
              viewBox="0 0 120 80"
              role="img"
              aria-label={`Đồng hồ áp suất quá nhiệt ${pressurePct} phần trăm`}
            >
              {/* Gauge Outer Bezel */}
              <path
                d="M 14 68 A 46 46 0 0 1 106 68"
                fill="none"
                stroke="#333944"
                strokeWidth="11"
                strokeLinecap="round"
              />
              {/* Active Rising Pressure Arc */}
              <path
                d="M 14 68 A 46 46 0 0 1 106 68"
                fill="none"
                stroke={pressurePct >= 75 ? "#EF4444" : "#F97316"}
                strokeWidth="11"
                strokeLinecap="round"
                strokeDasharray={`${(pressurePct / 100) * 144.5} 150`}
              />
              {/* Scale Ticks */}
              {[-75, -45, -15, 15, 45, 75].map((deg) => (
                <g key={deg} transform={`translate(60, 68) rotate(${deg})`}>
                  <line
                    x1="0"
                    y1="-34"
                    x2="0"
                    y2="-40"
                    stroke="#CBD5E1"
                    strokeWidth="1.6"
                  />
                </g>
              ))}
              {/* Rotating Needle */}
              <g transform={`translate(60, 68) rotate(${needleAngleDeg})`}>
                <polygon points="-3,0 0,-38 3,0" fill="#F8FAFC" />
                <circle cx="0" cy="0" r="5.5" fill="#F8FAFC" />
              </g>
            </svg>
          </div>

          <div style={{ flex: 1, minWidth: 165 }}>
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.4rem",
                fontSize: "0.75rem",
                fontWeight: 800,
                letterSpacing: "0.06em",
                textTransform: "uppercase",
                color: "#FDBA74",
                marginBottom: "0.25rem",
              }}
            >
              <SteamValveSvg size={16} />
              <span>SỰ CỐ QUÁ NHIỆT KHẨN CẤP</span>
            </div>
            <h3
              style={{
                fontSize: "1.08rem",
                color: "#F8FAFC",
                marginBottom: "0.35rem",
              }}
            >
              Áp suất lò bom: {pressurePct}% — Còn {safeRemaining.toFixed(1)}s
            </h3>
            {/* Segmented Tactile Pressure Bar */}
            <div
              aria-hidden="true"
              style={{
                width: "100%",
                height: 10,
                borderRadius: 999,
                background: "#14181D",
                border: "1px solid #475060",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  width: `${pressurePct}%`,
                  height: "100%",
                  background:
                    pressurePct >= 75
                      ? "linear-gradient(90deg, #F97316, #EF4444)"
                      : "#F97316",
                  transition: "width 120ms linear",
                }}
              />
            </div>
          </div>
        </div>

        {/* Right: Urgent Tactile Vent Valve Button */}
        <button
          type="button"
          onClick={onVent}
          disabled={disabled || ventPending}
          className="arcade-btn arcade-btn--warning"
          data-testid="blind-overheat-vent-btn"
          style={{
            minHeight: 54,
            padding: "0.75rem 1.35rem",
            fontSize: "1rem",
            fontWeight: 800,
            letterSpacing: "0.03em",
            flex: "0 0 auto",
          }}
        >
          <SteamValveSvg size={20} />
          <span>{ventPending ? "ĐANG XẢ ÁP..." : "XẢ ÁP NGAY"}</span>
        </button>
      </div>
    </section>
  );
};

/* ==========================================================================
   Sub-Component 1: Neutral Numbered Wires Module (1..N, No Colors)
   ========================================================================== */

interface NeutralWiresCardProps {
  module: BlindWiresModulePayload;
  disabled: boolean;
  pendingActionKey: string | null;
  onCutWire: (moduleId: string, wireIndex: number) => void;
}

const NeutralWiresCard: React.FC<NeutralWiresCardProps> = ({
  module,
  disabled,
  pendingActionKey,
  onCutWire,
}) => {
  const orderedWires = useMemo(
    () => [...module.wires].sort((a, b) => a.wire_index - b.wire_index),
    [module.wires],
  );

  return (
    <article
      className="arcade-card arcade-card--blind"
      data-testid={`blind-module-wires-${module.module_id}`}
      aria-label={`Module Dây Dẫn Trung Tính (${module.wire_count} dây)`}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved ? "#94A3B8" : "var(--blind-neutral-border)",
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
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#181B20",
              border: "1.5px solid #475060",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#E2E8F0",
            }}
          >
            <WireCutterSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem", color: "#F8FAFC" }}>
              Cụm Dây Dẫn ({module.wire_count} dây)
            </h3>
            <p style={{ fontSize: "0.78rem", color: "#94A3B8" }}>
              Cảm nhận vị trí thứ tự 1..{module.wire_count} (không màu)
            </p>
          </div>
        </div>
        <ModuleSolvedBadge solved={module.solved} />
      </header>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "0.55rem",
        }}
      >
        {orderedWires.map((wire) => {
          const actionKey = `${module.module_id}:wire:${wire.wire_index}`;
          const isPending = pendingActionKey === actionKey;
          const isButtonDisabled =
            disabled || module.solved || wire.is_cut || Boolean(pendingActionKey);

          return (
            <button
              key={wire.wire_index}
              type="button"
              disabled={isButtonDisabled}
              onClick={() => onCutWire(module.module_id, wire.wire_index)}
              data-testid={`blind-wire-btn-${wire.wire_index}`}
              aria-label={
                wire.is_cut
                  ? `Dây vị trí số ${wire.wire_index}: Đã cắt`
                  : `Cắt dây vị trí số ${wire.wire_index}`
              }
              style={{
                display: "grid",
                gridTemplateColumns: "auto 1fr auto",
                alignItems: "center",
                gap: "0.75rem",
                width: "100%",
                minHeight: 46,
                padding: "0.45rem 0.75rem",
                borderRadius: 10,
                border: wire.is_cut
                  ? "1.5px dashed #475060"
                  : "1.5px solid #64748B",
                background: wire.is_cut ? "#16191F" : "#2B303B",
                color: "#F8FAFC",
                textAlign: "left",
                transition:
                  "background-color 160ms ease, border-color 160ms ease, transform 150ms ease",
              }}
            >
              {/* Raised Tactile Index Badge */}
              <span
                style={{
                  minWidth: 34,
                  height: 28,
                  padding: "0 0.45rem",
                  borderRadius: 6,
                  background: "#14171C",
                  border: "1px solid #64748B",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.86rem",
                  fontWeight: 700,
                  color: "#F8FAFC",
                }}
              >
                #{wire.wire_index}
              </span>

              {/* Strictly Neutral Monochrome Cable SVG */}
              <svg
                width="100%"
                height="22"
                viewBox="0 0 180 22"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <rect
                  x="0"
                  y="5"
                  width="10"
                  height="12"
                  rx="2"
                  fill="#475060"
                />
                <rect
                  x="170"
                  y="5"
                  width="10"
                  height="12"
                  rx="2"
                  fill="#475060"
                />
                {wire.is_cut ? (
                  <g>
                    <path
                      d="M 10 11 C 34 11, 52 8, 74 6"
                      fill="none"
                      stroke="#94A3B8"
                      strokeWidth="5"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 106 16 C 128 14, 146 11, 170 11"
                      fill="none"
                      stroke="#94A3B8"
                      strokeWidth="5"
                      strokeLinecap="round"
                    />
                    {/* Severed metallic gap markers */}
                    <line
                      x1="83"
                      y1="4"
                      x2="97"
                      y2="18"
                      stroke="#64748B"
                      strokeWidth="1.8"
                    />
                    <line
                      x1="97"
                      y1="4"
                      x2="83"
                      y2="18"
                      stroke="#64748B"
                      strokeWidth="1.8"
                    />
                  </g>
                ) : (
                  <g>
                    <path
                      d="M 10 11 C 55 9, 125 13, 170 11"
                      fill="none"
                      stroke="#CBD5E1"
                      strokeWidth="6"
                      strokeLinecap="round"
                    />
                    <path
                      d="M 12 9.5 C 55 7.5, 125 11.5, 168 9.5"
                      fill="none"
                      stroke="#F8FAFC"
                      strokeWidth="1.4"
                      strokeDasharray="6 6"
                      opacity="0.65"
                    />
                  </g>
                )}
              </svg>

              {/* Action Label */}
              <span
                style={{
                  fontSize: "0.8rem",
                  fontWeight: 700,
                  color: wire.is_cut ? "#94A3B8" : "#F8FAFC",
                  whiteSpace: "nowrap",
                }}
              >
                {isPending
                  ? "Đang cắt..."
                  : wire.is_cut
                    ? "Đã cắt"
                    : `Cắt dây ${wire.wire_index}`}
              </span>
            </button>
          );
        })}
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 2: Neutral Big Button Module (Tap & Hold/Release, No Color/Label)
   ========================================================================== */

interface NeutralButtonCardProps {
  module: BlindButtonModulePayload;
  countdownText: string;
  disabled: boolean;
  pendingActionKey: string | null;
  onButtonAction: (
    moduleId: string,
    actionType: "button_tap" | "button_hold" | "button_release",
  ) => Promise<void>;
}

const NeutralButtonCard: React.FC<NeutralButtonCardProps> = ({
  module,
  countdownText,
  disabled,
  pendingActionKey,
  onButtonAction,
}) => {
  const holdTimerRef = useRef<number | null>(null);
  const pointerTriggeredHoldRef = useRef<boolean>(false);
  const suppressNextClickRef = useRef<boolean>(false);
  const holdInFlightRef = useRef<Promise<void> | null>(null);
  const [pressingDome, setPressingDome] = useState<boolean>(false);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearHoldTimer();
    };
  }, [clearHoldTimer]);

  const isBusy = Boolean(
    pendingActionKey && pendingActionKey.startsWith(`${module.module_id}:`),
  );
  const controlsDisabled = disabled || module.solved;

  const handleDomePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (controlsDisabled || isBusy) {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    // If already latched in held state, let click/pointerUp release cleanly.
    if (module.is_held) {
      return;
    }

    setPressingDome(true);
    pointerTriggeredHoldRef.current = false;
    clearHoldTimer();

    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      pointerTriggeredHoldRef.current = true;
      const promise = onButtonAction(module.module_id, "button_hold");
      holdInFlightRef.current = promise;
    }, 280);
  };

  const handleDomePointerUp = async () => {
    setPressingDome(false);
    if (controlsDisabled) {
      clearHoldTimer();
      pointerTriggeredHoldRef.current = false;
      return;
    }

    if (holdTimerRef.current !== null) {
      // Short press (<280ms) -> quick tap
      clearHoldTimer();
      suppressNextClickRef.current = true;
      await onButtonAction(module.module_id, "button_tap");
      return;
    }

    if (pointerTriggeredHoldRef.current) {
      // Pointer held >=280ms -> wait for hold call if still in-flight, then release
      pointerTriggeredHoldRef.current = false;
      suppressNextClickRef.current = true;
      if (holdInFlightRef.current) {
        try {
          await holdInFlightRef.current;
        } catch {
          // Ignore; release handler handles server state
        }
        holdInFlightRef.current = null;
      }
      await onButtonAction(module.module_id, "button_release");
    }
  };

  const handleDomePointerCancel = () => {
    setPressingDome(false);
    clearHoldTimer();
    pointerTriggeredHoldRef.current = false;
  };

  const handleDomeClick = async () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (controlsDisabled || isBusy) {
      return;
    }
    if (module.is_held) {
      await onButtonAction(module.module_id, "button_release");
    } else {
      await onButtonAction(module.module_id, "button_tap");
    }
  };

  const visualDepressed = module.is_held || pressingDome;

  return (
    <article
      className="arcade-card arcade-card--blind"
      data-testid={`blind-module-button-${module.module_id}`}
      aria-label="Module Nút Cơ Học Trung Tính"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved ? "#94A3B8" : "var(--blind-neutral-border)",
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
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#181B20",
              border: "1.5px solid #475060",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#E2E8F0",
            }}
          >
            <PlungerSwitchSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem", color: "#F8FAFC" }}>
              Nút Cơ Học Trung Tính
            </h3>
            <p style={{ fontSize: "0.78rem", color: "#94A3B8" }}>
              Hỏi Khỉ Điếc màu nút &amp; chữ trước khi bấm/giữ
            </p>
          </div>
        </div>
        <ModuleSolvedBadge solved={module.solved} />
      </header>

      {/* Tactile Neutral Dome Plunger */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: "0.75rem",
          padding: "0.85rem",
          borderRadius: 12,
          background: "#181B20",
          border: "1.5px solid #363E4B",
        }}
      >
        <button
          type="button"
          disabled={controlsDisabled}
          onPointerDown={handleDomePointerDown}
          onPointerUp={() => {
            void handleDomePointerUp();
          }}
          onPointerCancel={handleDomePointerCancel}
          onClick={() => {
            void handleDomeClick();
          }}
          data-testid="blind-neutral-dome-btn"
          aria-pressed={module.is_held}
          aria-label={
            module.is_held
              ? "Nút cơ học đang được giữ — nhấn để thả nút"
              : "Vòm nút cơ học trung tính — bấm nhanh hoặc nhấn giữ"
          }
          style={{
            width: 124,
            height: 124,
            borderRadius: "50%",
            border: module.is_held
              ? "3px solid #F8FAFC"
              : "3px solid #64748B",
            background: visualDepressed
              ? "radial-gradient(circle at 50% 55%, #2B313C 0%, #1C2027 100%)"
              : "radial-gradient(circle at 38% 32%, #475060 0%, #262C35 72%, #1B1F26 100%)",
            color: "#F8FAFC",
            boxShadow: visualDepressed
              ? "inset 0 4px 10px rgba(0, 0, 0, 0.75), 0 1px 0 #0F1216"
              : "0 7px 0 #111419, 0 12px 20px rgba(0, 0, 0, 0.5)",
            transform: visualDepressed ? "translateY(4px)" : "translateY(0)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "0.25rem",
            transition:
              "transform 140ms ease, box-shadow 140ms ease, border-color 140ms ease",
            userSelect: "none",
            touchAction: "manipulation",
          }}
        >
          {/* Tactile Concentric Grip Rings (No Bomb Text Label!) */}
          <span
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.75rem",
              fontWeight: 700,
              letterSpacing: "0.08em",
              color: "#CBD5E1",
              textTransform: "uppercase",
            }}
          >
            {module.solved
              ? "ĐÃ KHÓA"
              : module.is_held
                ? "ĐANG GIỮ"
                : "CƠ HỌC"}
          </span>
          <span
            style={{
              fontSize: "0.92rem",
              fontWeight: 800,
              color: "#F8FAFC",
            }}
          >
            {module.is_held ? "THẢ NÚT" : "NHẤN"}
          </span>
        </button>

        {/* Monochrome Timer Reference Strip for Exact Second-Digit Release */}
        <div
          style={{
            width: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            padding: "0.4rem 0.7rem",
            borderRadius: 8,
            background: "#111418",
            border: module.is_held
              ? "1.5px solid #E2E8F0"
              : "1px solid #333944",
          }}
        >
          <span style={{ fontSize: "0.78rem", color: "#CBD5E1" }}>
            {module.is_held
              ? "Đang giữ (hỏi Khỉ Điếc màu dải LED):"
              : "Đồng hồ canh giây thả nút:"}
          </span>
          <span
            data-testid="blind-button-clock-readout"
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: "0.95rem",
              fontWeight: 800,
              letterSpacing: "0.06em",
              color: "#F8FAFC",
            }}
          >
            {countdownText}
          </span>
        </div>

        {/* Explicit Accessible Action Controls (Tap vs Latched Hold / Release) */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: "0.55rem",
            width: "100%",
          }}
        >
          <button
            type="button"
            disabled={controlsDisabled || isBusy || module.is_held}
            onClick={() => {
              void onButtonAction(module.module_id, "button_tap");
            }}
            data-testid="blind-button-tap-btn"
            className="arcade-btn"
            style={{
              minHeight: 44,
              padding: "0.45rem 0.65rem",
              fontSize: "0.83rem",
              background: "#2B303B",
              borderColor: "#64748B",
              color: "#F8FAFC",
            }}
          >
            Bấm Nhả Ngay
          </button>

          {module.is_held ? (
            <button
              type="button"
              disabled={controlsDisabled || isBusy}
              onClick={() => {
                void onButtonAction(module.module_id, "button_release");
              }}
              data-testid="blind-button-release-btn"
              className="arcade-btn"
              style={{
                minHeight: 44,
                padding: "0.45rem 0.65rem",
                fontSize: "0.83rem",
                fontWeight: 800,
                background: "#E2E8F0",
                borderColor: "#F8FAFC",
                color: "#111613",
              }}
            >
              Thả Nút Ngay
            </button>
          ) : (
            <button
              type="button"
              disabled={controlsDisabled || isBusy}
              onClick={() => {
                void onButtonAction(module.module_id, "button_hold");
              }}
              data-testid="blind-button-hold-btn"
              className="arcade-btn"
              style={{
                minHeight: 44,
                padding: "0.45rem 0.65rem",
                fontSize: "0.83rem",
                background: "#232832",
                borderColor: "#64748B",
                color: "#F8FAFC",
              }}
            >
              Nhấn &amp; Giữ Nút
            </button>
          )}
        </div>
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 3: Braille Tactile Dot Keypad (No Jungle Symbols!)
   ========================================================================== */

interface NeutralBrailleKeypadCardProps {
  module: BlindKeypadModulePayload;
  disabled: boolean;
  pendingActionKey: string | null;
  onPressKey: (moduleId: string, keyIndex: number) => void;
}

const NeutralBrailleKeypadCard: React.FC<NeutralBrailleKeypadCardProps> = ({
  module,
  disabled,
  pendingActionKey,
  onPressKey,
}) => {
  const orderedKeys = useMemo(
    () => [...module.keys].sort((a, b) => a.key_index - b.key_index),
    [module.keys],
  );

  return (
    <article
      className="arcade-card arcade-card--blind"
      data-testid={`blind-module-keypad-${module.module_id}`}
      aria-label="Module Bàn Phím Chấm Nổi Braille"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved ? "#94A3B8" : "var(--blind-neutral-border)",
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
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#181B20",
              border: "1.5px solid #475060",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#E2E8F0",
            }}
          >
            <BrailleGridSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem", color: "#F8FAFC" }}>
              Bàn Phím Chấm Nổi Braille
            </h3>
            <p style={{ fontSize: "0.78rem", color: "#94A3B8" }}>
              Đọc mẫu chấm nổi 1..6 và bấm đúng thứ tự cột
            </p>
          </div>
        </div>
        <ModuleSolvedBadge solved={module.solved} />
      </header>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: "0.65rem",
        }}
      >
        {orderedKeys.map((keyItem) => {
          const slotNumber = keyItem.key_index + 1;
          const dotsDescVi = formatBrailleDotsVi(keyItem.braille_dots);
          const actionKey = `${module.module_id}:key:${keyItem.key_index}`;
          const isPending = pendingActionKey === actionKey;
          const isKeyDisabled =
            disabled ||
            module.solved ||
            keyItem.pressed ||
            Boolean(pendingActionKey);

          return (
            <button
              key={keyItem.key_index}
              type="button"
              disabled={isKeyDisabled}
              onClick={() => onPressKey(module.module_id, keyItem.key_index)}
              data-testid={`blind-keypad-key-${keyItem.key_index}`}
              aria-pressed={keyItem.pressed}
              aria-label={`Phím Braille vị trí ${slotNumber}, ${dotsDescVi}${
                keyItem.pressed ? ", đã bấm" : ""
              }`}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "0.45rem",
                padding: "0.65rem 0.5rem",
                minHeight: 132,
                borderRadius: 12,
                border: keyItem.pressed
                  ? "2px solid #CBD5E1"
                  : "1.5px solid #64748B",
                background: keyItem.pressed ? "#16191F" : "#2B303B",
                color: "#F8FAFC",
                boxShadow: keyItem.pressed
                  ? "inset 0 3px 8px rgba(0, 0, 0, 0.7)"
                  : "0 4px 0 #12151A",
                transform: keyItem.pressed ? "translateY(2px)" : "none",
                transition:
                  "background-color 150ms ease, border-color 150ms ease, transform 150ms ease",
              }}
            >
              <div
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  color: "#CBD5E1",
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)" }}>
                  VỊ TRÍ #{slotNumber}
                </span>
                <span>
                  {isPending
                    ? "..."
                    : keyItem.pressed
                      ? "ĐÃ NHẤN"
                      : "CHƯA NHẤN"}
                </span>
              </div>

              <BrailleTactilePad
                dots={keyItem.braille_dots}
                size={56}
                variant="blind"
                showDotNumbers={false}
                ariaLabel={dotsDescVi}
              />

              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "0.74rem",
                  fontWeight: 600,
                  color: "#E2E8F0",
                  textAlign: "center",
                }}
              >
                {dotsDescVi}
              </span>
            </button>
          );
        })}
      </div>
    </article>
  );
};

/* ==========================================================================
   Sub-Component 4: Neutral Simon 1-4 Buttons (No Colors or Visual Flashes!)
   ========================================================================== */

interface NeutralSimonCardProps {
  module: BlindSimonModulePayload;
  disabled: boolean;
  pendingActionKey: string | null;
  onPressSimon: (moduleId: string, simonIndex: number) => void;
}

const TACTILE_NOTCH_LABELS: Record<number, string> = {
  1: "Góc Trên-Trái",
  2: "Góc Trên-Phải",
  3: "Góc Dưới-Trái",
  4: "Góc Dưới-Phải",
};

const NeutralSimonCard: React.FC<NeutralSimonCardProps> = ({
  module,
  disabled,
  pendingActionKey,
  onPressSimon,
}) => {
  const orderedPads = useMemo(() => {
    if (module.pads && module.pads.length > 0) {
      return [...module.pads].sort((a, b) => a.simon_index - b.simon_index);
    }
    return [
      { simon_index: 1 },
      { simon_index: 2 },
      { simon_index: 3 },
      { simon_index: 4 },
    ];
  }, [module.pads]);

  const totalStages = Math.max(1, module.total_stages || 3);
  const currentStage = clampNumber(module.stage || 1, 1, totalStages);

  return (
    <article
      className="arcade-card arcade-card--blind"
      data-testid={`blind-module-simon-${module.module_id}`}
      aria-label="Module Bàn Phím Simon Trung Tính 1 đến 4"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.85rem",
        borderColor: module.solved ? "#94A3B8" : "var(--blind-neutral-border)",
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
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 8,
              background: "#181B20",
              border: "1.5px solid #475060",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#E2E8F0",
            }}
          >
            <SimonMatrixSvg size={17} />
          </span>
          <div>
            <h3 style={{ fontSize: "1rem", color: "#F8FAFC" }}>
              Ma Trận Simon (Nút 1–4)
            </h3>
            <p style={{ fontSize: "0.78rem", color: "#94A3B8" }}>
              Nhận chuỗi số đã quy đổi từ Khỉ Điếc &amp; Khỉ Câm
            </p>
          </div>
        </div>
        <ModuleSolvedBadge solved={module.solved} />
      </header>

      {/* Neutral Tactile Stage & Input Progress Readout */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "0.5rem",
          padding: "0.45rem 0.75rem",
          borderRadius: 8,
          background: "#181B20",
          border: "1px solid #363E4B",
          fontSize: "0.8rem",
        }}
      >
        <span style={{ color: "#CBD5E1", fontWeight: 600 }}>
          Vòng chuỗi:{" "}
          <strong style={{ color: "#F8FAFC", fontFamily: "var(--font-mono)" }}>
            {module.solved ? totalStages : currentStage}/{totalStages}
          </strong>
        </span>
        <span style={{ color: "#CBD5E1", fontWeight: 600 }}>
          Đã bấm trong vòng:{" "}
          <strong style={{ color: "#F8FAFC", fontFamily: "var(--font-mono)" }}>
            {module.solved ? currentStage : module.input_progress}/{" "}
            {currentStage}
          </strong>
        </span>
      </div>

      {/* 2x2 Neutral Numbered Pads 1..4 */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: "0.65rem",
        }}
      >
        {orderedPads.map((pad) => {
          const actionKey = `${module.module_id}:simon:${pad.simon_index}`;
          const isPending = pendingActionKey === actionKey;
          const isPadDisabled =
            disabled || module.solved || Boolean(pendingActionKey);
          const notchHint =
            TACTILE_NOTCH_LABELS[pad.simon_index] ?? `Vị trí ${pad.simon_index}`;

          return (
            <button
              key={pad.simon_index}
              type="button"
              disabled={isPadDisabled}
              onClick={() => onPressSimon(module.module_id, pad.simon_index)}
              data-testid={`blind-simon-btn-${pad.simon_index}`}
              aria-label={`Nút Simon số ${pad.simon_index} (${notchHint})`}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.3rem",
                minHeight: 88,
                padding: "0.75rem 0.5rem",
                borderRadius: 12,
                border: "2px solid #64748B",
                background: isPending ? "#3A4252" : "#2B303B",
                color: "#F8FAFC",
                boxShadow: "0 4px 0 #12151A",
                transition:
                  "background-color 150ms ease, border-color 150ms ease, transform 150ms ease",
              }}
            >
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "1.55rem",
                  fontWeight: 800,
                  lineHeight: 1,
                  color: "#F8FAFC",
                }}
              >
                {pad.simon_index}
              </span>
              {/* Tactile Raised Pip Dots Matching Pad Number (1..4) */}
              <div
                aria-hidden="true"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 10,
                }}
              >
                {Array.from({ length: pad.simon_index }).map((_, idx) => (
                  <span
                    key={idx}
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: "#E2E8F0",
                      boxShadow: "0 1px 0 rgba(0, 0, 0, 0.7)",
                    }}
                  />
                ))}
              </div>
              <span style={{ fontSize: "0.74rem", color: "#CBD5E1" }}>
                {isPending ? "Đang gửi..." : `Nút số ${pad.simon_index}`}
              </span>
            </button>
          );
        })}
      </div>
    </article>
  );
};

/* ==========================================================================
   Neutral Module Status Badge
   ========================================================================== */

const ModuleSolvedBadge: React.FC<{ solved: boolean }> = ({ solved }) => (
  <span
    style={{
      display: "inline-flex",
      alignItems: "center",
      gap: "0.3rem",
      padding: "0.24rem 0.6rem",
      borderRadius: 999,
      border: solved ? "1.5px solid #E2E8F0" : "1.5px solid #475060",
      background: solved ? "#E2E8F0" : "#181B20",
      color: solved ? "#111613" : "#CBD5E1",
      fontSize: "0.74rem",
      fontWeight: 800,
      whiteSpace: "nowrap",
    }}
  >
    {solved ? (
      <>
        <CheckSealSvg size={13} />
        <span>ĐÃ GỠ</span>
      </>
    ) : (
      <span>CHƯA GỠ</span>
    )}
  </span>
);

/* ==========================================================================
   Main Component: BlindCockpit
   ========================================================================== */

export const BlindCockpit: React.FC<BlindCockpitProps> = ({
  roomState,
  match: matchProp,
  chaos: chaosProp,
  quickChats: quickChatsProp,
  comms: commsProp,
  remainingSec: remainingSecProp,
  disabled = false,
  demoRole,
  onModuleAction,
  onVentOverheat,
  onRefreshState,
  onActionResult,
  onChaosResult,
  onError,
  className = "",
}) => {
  const rawMatch = matchProp !== undefined ? matchProp : roomState?.match;
  const blindMatch = isBlindMatchView(rawMatch) ? rawMatch : null;

  const effectiveChaos: ChaosState | null =
    chaosProp ?? blindMatch?.chaos ?? null;
  const overheatState = effectiveChaos?.overheat ?? null;
  const overheatActive = Boolean(overheatState?.active);

  const resolvedQuickChats: ReadonlyArray<BlindQuickChatItem> =
    quickChatsProp ??
    commsProp?.quick_chats ??
    roomState?.comms?.quick_chats ??
    [];

  const effectiveRemainingSec =
    remainingSecProp ?? blindMatch?.remaining_sec ?? null;
  const countdownParts = useMemo(
    () => formatCountdownMmSs(effectiveRemainingSec),
    [effectiveRemainingSec],
  );

  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);
  const [ventPending, setVentPending] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<TactileFeedbackBanner | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const feedbackSeqRef = useRef<number>(0);

  /* Smooth local countdown interpolation for Overheat pressure gauge between 350ms polls */
  const [liveOverheatSec, setLiveOverheatSec] = useState<number>(() =>
    overheatState?.remaining_sec && overheatState.remaining_sec > 0
      ? overheatState.remaining_sec
      : 0,
  );
  const overheatAnchorRef = useRef<{ baseSec: number; syncedAtMs: number }>({
    baseSec: 0,
    syncedAtMs: Date.now(),
  });
  const prevOverheatActiveRef = useRef<boolean>(false);

  useEffect(() => {
    if (!overheatActive) {
      setLiveOverheatSec(0);
      prevOverheatActiveRef.current = false;
      return;
    }

    const polledRemaining =
      typeof overheatState?.remaining_sec === "number"
        ? Math.max(0, overheatState.remaining_sec)
        : typeof overheatState?.window_sec === "number"
          ? overheatState.window_sec
          : 13;

    overheatAnchorRef.current = {
      baseSec: polledRemaining,
      syncedAtMs: Date.now(),
    };
    setLiveOverheatSec(polledRemaining);

    if (!prevOverheatActiveRef.current) {
      prevOverheatActiveRef.current = true;
      try {
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          navigator.vibrate([120, 60, 140]);
        }
      } catch {
        // Ignore vibration permission blocks
      }
    }
  }, [
    overheatActive,
    overheatState?.remaining_sec,
    overheatState?.window_sec,
    overheatState?.started_at,
  ]);

  useEffect(() => {
    if (!overheatActive) {
      return;
    }
    const timerId = window.setInterval(() => {
      const elapsedSec =
        (Date.now() - overheatAnchorRef.current.syncedAtMs) / 1000;
      const nextSec = Math.max(
        0,
        overheatAnchorRef.current.baseSec - elapsedSec,
      );
      setLiveOverheatSec(nextSec);
    }, 100);
    return () => {
      window.clearInterval(timerId);
    };
  }, [overheatActive]);

  /* Synchronize procedural Web Audio overheat siren exclusively for Blind */
  useEffect(() => {
    const isMatchPlaying = !blindMatch || blindMatch.status === "playing";
    syncOverheatSiren(
      overheatActive && isMatchPlaying,
      liveOverheatSec,
      overheatState?.window_sec ?? 14,
    );
    return () => {
      syncOverheatSiren(false);
    };
  }, [
    blindMatch,
    liveOverheatSec,
    overheatActive,
    overheatState?.window_sec,
  ]);

  const pushFeedback = useCallback(
    (tone: TactileFeedbackBanner["tone"], text: string) => {
      feedbackSeqRef.current += 1;
      setFeedback({
        id: feedbackSeqRef.current,
        tone,
        text,
      });
    },
    [],
  );

  const requestOptions = useMemo(
    () => (demoRole !== undefined ? { demoRole } : undefined),
    [demoRole],
  );

  const isMatchEnded = Boolean(
    blindMatch && blindMatch.status !== "playing",
  );
  const isInteractionDisabled = disabled || isMatchEnded;

  /* Execute a Blind bomb defusal action */
  const dispatchModuleAction = useCallback(
    async (
      moduleId: string,
      payload: ModuleActionRequest,
      actionKey: string,
    ) => {
      if (isInteractionDisabled) {
        return;
      }
      setPendingActionKey(actionKey);
      setInlineError(null);

      try {
        if (payload.action_type === "cut_wire") {
          playWireSnip();
        } else if (payload.action_type === "button_hold") {
          playButtonClick("hold");
        } else if (payload.action_type === "button_release") {
          playButtonClick("release");
        } else {
          playButtonClick("tap");
        }

        const result = onModuleAction
          ? await onModuleAction(moduleId, payload)
          : await executeModuleAction(moduleId, payload, requestOptions);

        if (result) {
          onActionResult?.(result);
          if (result.strike_added) {
            playButtonClick("error");
            pushFeedback(
              "strike",
              result.message?.trim() ||
                `Thao tác sai! Bom ghi nhận ${result.strikes}/${result.max_strikes} lỗi.`,
            );
          } else if (result.solved) {
            pushFeedback(
              "solved",
              result.message?.trim() || "Module đã được vô hiệu hóa an toàn!",
            );
          } else if (result.message?.trim()) {
            pushFeedback("neutral", result.message.trim());
          }
        }

        await onRefreshState?.();
      } catch (err) {
        playButtonClick("error");
        const msg = extractErrorMessageVi(
          err,
          "Không thể gửi thao tác gỡ bom tới máy chủ.",
        );
        setInlineError(msg);
        onError?.(msg);
      } finally {
        setPendingActionKey((prev) => (prev === actionKey ? null : prev));
      }
    },
    [
      isInteractionDisabled,
      onActionResult,
      onError,
      onModuleAction,
      onRefreshState,
      pushFeedback,
      requestOptions,
    ],
  );

  const handleCutWire = useCallback(
    (moduleId: string, wireIndex: number) => {
      void dispatchModuleAction(
        moduleId,
        { action_type: "cut_wire", wire_index: wireIndex },
        `${moduleId}:wire:${wireIndex}`,
      );
    },
    [dispatchModuleAction],
  );

  const handleButtonAction = useCallback(
    async (
      moduleId: string,
      actionType: "button_tap" | "button_hold" | "button_release",
    ) => {
      await dispatchModuleAction(
        moduleId,
        { action_type: actionType },
        `${moduleId}:${actionType}`,
      );
    },
    [dispatchModuleAction],
  );

  const handlePressKey = useCallback(
    (moduleId: string, keyIndex: number) => {
      void dispatchModuleAction(
        moduleId,
        { action_type: "press_keypad", key_index: keyIndex },
        `${moduleId}:key:${keyIndex}`,
      );
    },
    [dispatchModuleAction],
  );

  const handlePressSimon = useCallback(
    (moduleId: string, simonIndex: number) => {
      void dispatchModuleAction(
        moduleId,
        { action_type: "press_simon", simon_index: simonIndex },
        `${moduleId}:simon:${simonIndex}`,
      );
    },
    [dispatchModuleAction],
  );

  const handleVentOverheat = useCallback(async () => {
    if (isInteractionDisabled || ventPending) {
      return;
    }
    setVentPending(true);
    setInlineError(null);

    try {
      playButtonClick("release");
      const result = onVentOverheat
        ? await onVentOverheat()
        : await ventOverheat(requestOptions);

      if (result) {
        onChaosResult?.(result);
        pushFeedback(
          "solved",
          result.message?.trim() ||
            "Đã mở van Xả Áp thành công — nhiệt độ lò bom đã hạ!",
        );
      }
      await onRefreshState?.();
    } catch (err) {
      playButtonClick("error");
      const msg = extractErrorMessageVi(
        err,
        "Không thể kích hoạt van Xả Áp lúc này.",
      );
      setInlineError(msg);
      onError?.(msg);
    } finally {
      setVentPending(false);
    }
  }, [
    isInteractionDisabled,
    onChaosResult,
    onError,
    onRefreshState,
    onVentOverheat,
    pushFeedback,
    requestOptions,
    ventPending,
  ]);

  /* Sort incoming quick chats newest-first so urgent Deaf orders appear above the fold */
  const orderedQuickChats = useMemo(() => {
    if (resolvedQuickChats.length <= 1) {
      return [...resolvedQuickChats];
    }
    return [...resolvedQuickChats].sort((a, b) => b.created_at - a.created_at);
  }, [resolvedQuickChats]);

  /* Graceful Loading / Perspective Sync State */
  if (!blindMatch) {
    return (
      <section
        className={`arcade-card arcade-card--blind ${className}`.trim()}
        data-testid="blind-cockpit-loading"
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
          <RoleMonkeyIcon role="blind" size={32} />
          <div>
            <h2 style={{ fontSize: "1.15rem", color: "#F8FAFC" }}>
              Buồng Thao Tác Khỉ Mù — Đôi Tay Xúc Giác
            </h2>
            <p style={{ fontSize: "0.88rem", color: "#94A3B8" }}>
              Đang đồng bộ bảng điều khiển xúc giác không màu từ máy chủ...
            </p>
          </div>
        </div>
        <div
          className="skeleton-block"
          style={{ height: 140, width: "100%" }}
        />
      </section>
    );
  }

  return (
    <div
      className={`blind-cockpit ${className}`.trim()}
      data-testid="blind-cockpit"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "1.15rem",
      }}
    >
      {/* Top Tactile Role Banner (Strictly Neutral Monochrome Palette) */}
      <section
        className="arcade-card arcade-card--blind"
        aria-label="Thông tin khoang điều khiển Khỉ Mù"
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
              background: "#16191F",
              border: "1.5px solid #64748B",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <RoleMonkeyIcon role="blind" size={28} />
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
              <h2 style={{ fontSize: "1.1rem", color: "#F8FAFC" }}>
                KHỈ MÙ — ĐÔI TAY GỠ BOM
              </h2>
              <span
                className="arcade-pill"
                style={{
                  background: "#16191F",
                  borderColor: "#64748B",
                  color: "#E2E8F0",
                  fontSize: "0.75rem",
                  padding: "0.15rem 0.55rem",
                }}
              >
                <TactileHandSvg size={14} />
                <span>Chế độ xúc giác không màu</span>
              </span>
            </div>
            <p style={{ fontSize: "0.83rem", color: "#CBD5E1" }}>
              Bạn là người duy nhất chạm được vào bom. Tuyệt đối chờ chỉ dẫn từ
              Khỉ Điếc và trao đổi với Khỉ Câm.
            </p>
          </div>
        </div>

        {/* Tactile Module Progress & Passive Valve Indicator */}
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
            style={{
              background: "#16191F",
              borderColor: "#64748B",
              color: "#F8FAFC",
              fontFamily: "var(--font-mono)",
            }}
          >
            Đã gỡ: {blindMatch.solved_count}/{blindMatch.total_modules}
          </span>
          <span
            className="arcade-pill"
            style={{
              background: "#16191F",
              borderColor: "#64748B",
              color: "#F8FAFC",
              fontFamily: "var(--font-mono)",
            }}
          >
            Lỗi: {blindMatch.strikes}/{blindMatch.max_strikes}
          </span>
          {effectiveChaos?.overheat_enabled && !overheatActive && (
            <span
              className="arcade-pill"
              style={{
                background: "#16191F",
                borderColor: "#475060",
                color: "#CBD5E1",
                fontSize: "0.78rem",
              }}
            >
              <SteamValveSvg size={14} />
              <span>Áp suất: Ổn định</span>
            </span>
          )}
        </div>
      </section>

      {/* Active Overheat Chaos Hazard: Pressure Gauge + Urgent Vent Button */}
      {overheatActive && (
        <OverheatHazardPanel
          remainingWindowSec={liveOverheatSec}
          totalWindowSec={overheatState?.window_sec ?? 14}
          ventPending={ventPending}
          disabled={isInteractionDisabled}
          onVent={() => {
            void handleVentOverheat();
          }}
        />
      )}

      {/* Inline Action Error or Tactile Feedback Toast */}
      {(inlineError || feedback) && (
        <div
          role={inlineError ? "alert" : "status"}
          aria-live="polite"
          data-testid="blind-cockpit-feedback"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.75rem",
            padding: "0.65rem 1rem",
            borderRadius: 10,
            background: inlineError
              ? "#2A1417"
              : feedback?.tone === "strike"
                ? "#26171B"
                : "#181C22",
            border:
              inlineError || feedback?.tone === "strike"
                ? "1.5px solid #F87171"
                : "1.5px solid #94A3B8",
            color: "#F8FAFC",
            fontSize: "0.88rem",
            fontWeight: 600,
          }}
        >
          <span>{inlineError ?? feedback?.text}</span>
          <button
            type="button"
            onClick={() => {
              setInlineError(null);
              setFeedback(null);
            }}
            aria-label="Đóng thông báo"
            style={{
              background: "transparent",
              border: "1px solid #64748B",
              borderRadius: 6,
              color: "#E2E8F0",
              padding: "0.2rem 0.55rem",
              fontSize: "0.76rem",
            }}
          >
            Đóng
          </button>
        </div>
      )}

      {/* Responsive 2-Column Cockpit Split Grid: Neutral Modules + Deaf Quick-Chat Feed */}
      <div className="cockpit-split-grid">
        {/* Left Column: Strictly Color-Stripped Neutral Bomb Modules */}
        <section aria-label="Các module gỡ bom xúc giác không màu">
          <div className="module-cards-grid">
            {blindMatch.modules.map((mod) => {
              switch (mod.kind) {
                case "wires":
                  return (
                    <NeutralWiresCard
                      key={mod.module_id}
                      module={mod}
                      disabled={isInteractionDisabled}
                      pendingActionKey={pendingActionKey}
                      onCutWire={handleCutWire}
                    />
                  );
                case "button":
                  return (
                    <NeutralButtonCard
                      key={mod.module_id}
                      module={mod}
                      countdownText={countdownParts.formattedMmSs}
                      disabled={isInteractionDisabled}
                      pendingActionKey={pendingActionKey}
                      onButtonAction={handleButtonAction}
                    />
                  );
                case "keypad":
                  return (
                    <NeutralBrailleKeypadCard
                      key={mod.module_id}
                      module={mod}
                      disabled={isInteractionDisabled}
                      pendingActionKey={pendingActionKey}
                      onPressKey={handlePressKey}
                    />
                  );
                case "simon":
                  return (
                    <NeutralSimonCard
                      key={mod.module_id}
                      module={mod}
                      disabled={isInteractionDisabled}
                      pendingActionKey={pendingActionKey}
                      onPressSimon={handlePressSimon}
                    />
                  );
                default:
                  return null;
              }
            })}
          </div>
        </section>

        {/* Right Column: Incoming Deaf Quick-Chat Feed */}
        <aside
          className="arcade-card arcade-card--blind"
          aria-label="Bảng tin chỉ đạo từ Khỉ Điếc"
          data-testid="blind-quick-chat-feed"
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.85rem",
          }}
        >
          <header
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              paddingBottom: "0.65rem",
              borderBottom: "1px solid #363E4B",
            }}
          >
            <div
              style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}
            >
              <span
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: "#181B20",
                  border: "1.5px solid #475060",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#E2E8F0",
                }}
              >
                <RadioFeedSvg size={17} />
              </span>
              <div>
                <h3 style={{ fontSize: "1rem", color: "#F8FAFC" }}>
                  Chỉ Đạo Từ Khỉ Điếc
                </h3>
                <p style={{ fontSize: "0.77rem", color: "#94A3B8" }}>
                  Tin nhắn nhanh hỗ trợ bộ đàm thời gian thực
                </p>
              </div>
            </div>
            <span
              style={{
                padding: "0.2rem 0.55rem",
                borderRadius: 999,
                background: "#181B20",
                border: "1px solid #475060",
                fontFamily: "var(--font-mono)",
                fontSize: "0.76rem",
                fontWeight: 700,
                color: "#E2E8F0",
              }}
            >
              {orderedQuickChats.length} tin
            </span>
          </header>

          {orderedQuickChats.length === 0 ? (
            <div
              data-testid="blind-quick-chat-empty"
              style={{
                padding: "1.5rem 1rem",
                borderRadius: 10,
                background: "#181B20",
                border: "1px dashed #475060",
                textAlign: "center",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "0.5rem",
                color: "#CBD5E1",
              }}
            >
              <RadioFeedSvg size={24} />
              <p style={{ fontSize: "0.88rem", fontWeight: 600 }}>
                Chưa có tin nhắn chỉ đạo từ Khỉ Điếc
              </p>
              <p style={{ fontSize: "0.78rem", color: "#94A3B8" }}>
                Lắng nghe bộ đàm hoặc chờ lệnh văn bản từ Khỉ Điếc hiển thị trực
                tiếp tại đây.
              </p>
            </div>
          ) : (
            <ul
              aria-live="polite"
              style={{
                listStyle: "none",
                margin: 0,
                padding: 0,
                display: "flex",
                flexDirection: "column",
                gap: "0.6rem",
                maxHeight: 380,
                overflowY: "auto",
              }}
            >
              {orderedQuickChats.map((msg, idx) => {
                const isLatest = idx === 0;
                return (
                  <li
                    key={msg.msg_id}
                    data-testid={`blind-quick-chat-item-${idx}`}
                    style={{
                      padding: "0.65rem 0.8rem",
                      borderRadius: 10,
                      background: isLatest ? "#2B313D" : "#181B20",
                      border: isLatest
                        ? "1.5px solid #E2E8F0"
                        : "1px solid #363E4B",
                      display: "flex",
                      flexDirection: "column",
                      gap: "0.3rem",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "0.5rem",
                        fontSize: "0.74rem",
                        color: "#CBD5E1",
                      }}
                    >
                      <span style={{ fontWeight: 700, color: "#F8FAFC" }}>
                        {msg.sender_name || "Khỉ Điếc"}
                        {isLatest ? " • MỚI NHẤT" : ""}
                      </span>
                      <time
                        style={{
                          fontFamily: "var(--font-mono)",
                          color: "#94A3B8",
                        }}
                      >
                        {formatChatClockVi(msg.created_at)}
                      </time>
                    </div>
                    <p
                      style={{
                        fontSize: "0.93rem",
                        fontWeight: isLatest ? 700 : 500,
                        color: "#F8FAFC",
                        lineHeight: 1.4,
                        wordBreak: "break-word",
                      }}
                    >
                      {msg.text}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
};

export default BlindCockpit;
