import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as apiClient from "../api/client";
import { ApiClientError } from "../api/client";
import * as sfxModule from "../audio/sfxEngine";
import { playButtonClick } from "../audio/sfxEngine";
import * as walkieTalkie from "../audio/walkieTalkie";
import type { RoomStateResponse, SeatRole } from "../types/game";
import { RoleMonkeyIcon } from "./SvgPrimitives";

/* ==========================================================================
 * Exported Types & Constants
 * ========================================================================== */

type CommsFeedPayload = NonNullable<RoomStateResponse["comms"]>;

export type CommsVoiceClipItem = CommsFeedPayload extends {
  voice_clips?: ReadonlyArray<infer V>;
}
  ? V
  : {
      clip_id: string;
      sender_role: "deaf" | "blind";
      target_role?: "blind" | "mute";
      sender_name?: string;
      mime_type?: string;
      size_bytes?: number;
      duration_ms?: number;
      created_at: number;
    };

export type CommsQuickChatItem = CommsFeedPayload extends {
  quick_chats?: ReadonlyArray<infer Q>;
}
  ? Q
  : {
      msg_id: string;
      sender_role?: "deaf";
      sender_name?: string;
      text: string;
      created_at: number;
    };

export type MicAvailabilityStatus =
  | "ready"
  | "insecure_http"
  | "unsupported"
  | "permission_denied"
  | "no_device";

export interface ActiveVoicePlaybackState {
  clipId: string;
  senderRole: "deaf" | "blind" | string;
  senderName: string | null;
  senderDisplayVi: string;
  durationMs: number;
}

export const PTT_MIN_DURATION_MS = 300;
export const PTT_MAX_DURATION_MS = 10000;
export const PTT_AUTO_STOP_MS = 9850;
export const PTT_MAX_BYTES = 524288; // 512 KB
export const QUICK_CHAT_MAX_LENGTH = 160;

export interface QuickChatPresetOption {
  id: string;
  labelVi: string;
  textVi: string;
}

export const DEFAULT_DEAF_QUICK_CHAT_PRESETS: readonly QuickChatPresetOption[] = [
  { id: "cut-wire", labelVi: "Cắt dây...", textVi: "Cắt dây vị trí số " },
  { id: "tap-btn", labelVi: "Bấm nhả ngay", textVi: "Bấm và thả nút ngay!" },
  {
    id: "hold-btn",
    labelVi: "Giữ & thả số...",
    textVi: "Nhấn giữ nút, thả khi đồng hồ có số ",
  },
  { id: "vent-now", labelVi: "Xả áp ngay!", textVi: "QUÁ NHIỆT! Bấm van XẢ ÁP ngay!" },
  { id: "wait-cmd", labelVi: "Chờ lệnh", textVi: "Dừng tay chờ mình đọc tín hiệu!" },
] as const;

export interface CommsDockProps {
  /** Toàn bộ trạng thái phòng từ GET /api/state. */
  roomState?: RoomStateResponse | null;
  /** Vai trò hiệu lực của người chơi hiện tại (ghi đè tự suy luận từ roomState). */
  role?: SeatRole | null;
  /** Bí danh vai trò hiệu lực (tương thích linh hoạt với App.tsx). */
  effectiveRole?: SeatRole | null;
  /** Bí danh ghế hiện tại của người chơi. */
  seat?: SeatRole | null;
  /** Vai trò đang đóng vai khi Chủ phòng bật Chế độ Demo 1 người. */
  demoRole?: SeatRole | null;
  /** Token phiên làm việc hiện tại (tự động đọc từ client/sessionStorage nếu bỏ trống). */
  sessionToken?: string | null;
  /** Luồng dữ liệu giao tiếp tạm thời từ GET /api/state. */
  comms?: RoomStateResponse["comms"] | null;
  /** Danh sách metadata clip bộ đàm (ghi đè comms.voice_clips). */
  voiceClips?: ReadonlyArray<CommsVoiceClipItem> | null;
  /** Danh sách tin nhắn chỉ đạo nhanh (ghi đè comms.quick_chats). */
  quickChats?: ReadonlyArray<CommsQuickChatItem> | null;
  /** Trạng thái âm thanh chung của ứng dụng (Khỉ Điếc luôn bị tắt cứng bất kể giá trị này). */
  soundEnabled?: boolean;
  /** Cờ tắt tiếng (ngược với soundEnabled, hỗ trợ cả hai kiểu prop). */
  audioMuted?: boolean;
  /** Vô hiệu hóa gửi thoại / gửi chat (ví dụ khi đang chuyển trạng thái). */
  disabled?: boolean;
  /** Bật/tắt phím tắt giữ Spacebar để nói khi không nhập liệu (mặc định: true). */
  enableSpacebarPtt?: boolean;
  /** Ghi đè trạng thái đang phát thoại (hữu ích khi kiểm thử hoặc điều khiển từ ngoài). */
  activePlaybackOverride?: ActiveVoicePlaybackState | null;
  /** Ghi đè trạng thái môi trường Micro/HTTP (hữu ích khi kiểm thử giao diện). */
  micStatusOverride?: MicAvailabilityStatus | null;
  /** Ghi đè danh sách chip lệnh nhanh cho Khỉ Điếc. */
  quickChatPresets?: ReadonlyArray<QuickChatPresetOption>;
  /** Ghi đè hàm tải lên clip thoại POST /api/comms/voice. */
  onUploadVoice?: (
    audioBlob: Blob,
    durationMs: number,
  ) => Promise<unknown> | void;
  /** Ghi đè hàm tải nhị phân clip thoại GET /api/comms/voice/{clip_id}. */
  onFetchVoiceClip?: (
    clipId: string,
  ) => Promise<Blob | ArrayBuffer | Response>;
  /** Ghi đè hàm gửi tin nhắn chỉ đạo nhanh POST /api/comms/chat. */
  onSendQuickChat?: (text: string) => Promise<unknown> | void;
  /** Callback sau khi tải lên clip thoại thành công. */
  onVoiceSent?: (durationMs: number, sizeBytes: number) => void;
  /** Callback sau khi gửi chat chỉ đạo nhanh thành công. */
  onQuickChatSent?: (text: string) => void;
  /** Callback khi trạng thái phát thoại tự động thay đổi. */
  onPlaybackChange?: (playback: ActiveVoicePlaybackState | null) => void;
  /** Yêu cầu làm mới ngay GET /api/state sau khi gửi thoại hoặc chat. */
  onRefreshState?: () => Promise<void> | void;
  /** Đẩy thông báo lỗi tiếng Việt lên tầng thông báo chung. */
  onError?: (messageVi: string) => void;
  /** Lớp CSS bổ sung cho khung ngoài cùng. */
  className?: string;
}

/* ==========================================================================
 * Runtime Type Guards & Environment Helpers
 * ========================================================================== */

type AnyRecord = Record<string, unknown>;

function isRecord(val: unknown): val is AnyRecord {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function asString(val: unknown): string | null {
  if (typeof val === "string" && val.trim().length > 0) {
    return val.trim();
  }
  return null;
}

function asNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "string" && val.trim().length > 0) {
    const parsed = Number(val.trim());
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function asSeatRole(val: unknown): SeatRole | null {
  if (val === "blind" || val === "deaf" || val === "mute") {
    return val;
  }
  return null;
}

function getRoleLabelVi(role: string | null | undefined): string {
  switch (role) {
    case "blind":
      return "Khỉ Mù";
    case "deaf":
      return "Khỉ Điếc";
    case "mute":
      return "Khỉ Câm";
    default:
      return "Đồng đội";
  }
}

function isLocalhostHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".localhost")
  );
}

export function detectInitialMicEnvironment(): MicAvailabilityStatus {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return "unsupported";
  }

  const wtMod = walkieTalkie as unknown as AnyRecord;
  if (typeof wtMod.isSecureOriginForMic === "function") {
    try {
      const ok = (wtMod.isSecureOriginForMic as () => boolean)();
      if (!ok) {
        return "insecure_http";
      }
    } catch {
      // Fall through to standard browser check
    }
  }

  const isSecure =
    window.isSecureContext === true ||
    (typeof window.location !== "undefined" &&
      (window.location.protocol === "https:" ||
        isLocalhostHost(window.location.hostname)));

  if (!isSecure) {
    return "insecure_http";
  }

  if (
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function" ||
    typeof MediaRecorder === "undefined"
  ) {
    return "unsupported";
  }

  return "ready";
}

function resolveRecorderMimeType(): string | undefined {
  const wtMod = walkieTalkie as unknown as AnyRecord;
  if (typeof wtMod.getSupportedAudioMimeType === "function") {
    try {
      const candidate = (
        wtMod.getSupportedAudioMimeType as () => string | null | undefined
      )();
      if (typeof candidate === "string" && candidate.includes("webm")) {
        return candidate;
      }
    } catch {
      // Fall through to MediaRecorder.isTypeSupported
    }
  }

  if (
    typeof MediaRecorder !== "undefined" &&
    typeof MediaRecorder.isTypeSupported === "function"
  ) {
    const candidates = ["audio/webm;codecs=opus", "audio/webm"];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
  }
  return undefined;
}

function resolveAuthSessionToken(explicitToken?: string | null): string | null {
  if (explicitToken && explicitToken.trim().length > 0) {
    return explicitToken.trim();
  }

  const clientMod = apiClient as unknown as AnyRecord;
  for (const getterName of ["getSessionToken", "readSessionToken"]) {
    const fn = clientMod[getterName];
    if (typeof fn === "function") {
      try {
        const tok = (fn as () => unknown)();
        if (typeof tok === "string" && tok.trim().length > 0) {
          return tok.trim();
        }
      } catch {
        // Ignore and check sessionStorage
      }
    }
  }

  if (typeof window !== "undefined") {
    try {
      const storage = window.sessionStorage;
      const knownKeys = [
        "bombanana_session_token",
        "bombanana.session_token",
        "bombanana:session_token",
        "session_token",
        "x_session_token",
      ];
      for (const key of knownKeys) {
        const val = storage.getItem(key);
        if (val && val.trim().length > 0) {
          return val.trim();
        }
      }
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k && /session.*token|token.*session/i.test(k)) {
          const v = storage.getItem(k);
          if (v && v.trim().length > 0) {
            return v.trim();
          }
        }
      }
    } catch {
      // Ignore storage security errors
    }
  }

  return null;
}

function resolveApiBaseUrl(): string {
  const clientMod = apiClient as unknown as AnyRecord;
  if (typeof clientMod.API_BASE_URL === "string") {
    return clientMod.API_BASE_URL.replace(/\/$/, "");
  }
  if (typeof clientMod.API_BASE === "string") {
    return clientMod.API_BASE.replace(/\/$/, "");
  }
  return "";
}

function isSfxEngineMuted(): boolean {
  const mod = sfxModule as unknown as AnyRecord;
  for (const fnName of ["isMuted", "isSfxMuted", "getMuted"]) {
    if (typeof mod[fnName] === "function") {
      try {
        return Boolean((mod[fnName] as () => unknown)());
      } catch {
        return false;
      }
    }
  }
  if (typeof mod.isSoundEnabled === "function") {
    try {
      return !Boolean((mod.isSoundEnabled as () => unknown)());
    } catch {
      return false;
    }
  }
  return false;
}

async function extractHttpErrorDetailVi(
  response: Response,
  fallbackVi: string,
): Promise<string> {
  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body: unknown = await response.json();
      if (isRecord(body)) {
        const detail = asString(body.detail) ?? asString(body.message);
        if (detail) {
          return detail;
        }
      }
    } else {
      const txt = (await response.text()).trim();
      if (txt.length > 0 && txt.length <= 220) {
        return txt;
      }
    }
  } catch {
    // Ignore parse error
  }
  if (response.status === 413) {
    return "Clip bộ đàm vượt giới hạn 512 KB (HTTP 413). Hãy nói ngắn gọn hơn.";
  }
  if (response.status === 403) {
    return "Thao tác không được phép với vai trò hiện tại (HTTP 403).";
  }
  if (response.status === 400) {
    return "Dữ liệu liên lạc không hợp lệ (HTTP 400).";
  }
  return fallbackVi;
}

function isTypingOrInteractiveElement(
  el: EventTarget | Element | null,
  pttButtonEl: HTMLButtonElement | null,
): boolean {
  if (!el || !(el instanceof HTMLElement)) {
    return false;
  }
  if (pttButtonEl && (el === pttButtonEl || pttButtonEl.contains(el))) {
    return false;
  }
  const tag = el.tagName.toUpperCase();
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable
  ) {
    return true;
  }
  if (el.closest("[contenteditable='true'], input, textarea, select")) {
    return true;
  }
  // Do not hijack Spacebar activation when keyboard focus is on another button, link, or tab
  if (
    tag === "BUTTON" ||
    tag === "A" ||
    el.getAttribute("role") === "tab" ||
    el.getAttribute("role") === "button" ||
    el.getAttribute("role") === "textbox"
  ) {
    return true;
  }
  return false;
}

/* ==========================================================================
 * Crisp Inline SVG Icons (Zero Raw Emojis — UI/UX Pro Max Checklist)
 * ========================================================================== */

const WalkieTalkieSvg: React.FC<{ size?: number }> = ({ size = 20 }) => (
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
    <line x1="8" y1="2" x2="8" y2="6" />
    <rect x="5" y="6" width="14" height="16" rx="2.5" />
    <circle cx="12" cy="11.5" r="2.5" />
    <line x1="8.5" y1="17" x2="15.5" y2="17" />
    <line x1="9.5" y1="19.5" x2="14.5" y2="19.5" />
  </svg>
);

const MicWaveSvg: React.FC<{ size?: number }> = ({ size = 20 }) => (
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
    <rect x="9" y="2" width="6" height="11" rx="3" />
    <path d="M5 10a7 7 0 0 0 14 0" />
    <line x1="12" y1="17" x2="12" y2="21" />
    <line x1="8" y1="21" x2="16" y2="21" />
  </svg>
);

const MicLockedSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <line x1="2" y1="2" x2="22" y2="22" />
    <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
    <path d="M5 10v2a7 7 0 0 0 12 5" />
    <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
    <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
    <line x1="12" y1="19" x2="12" y2="22" />
  </svg>
);

const SpeakerWaveSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
);

const SpeakerHardMutedSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <line x1="22" y1="9" x2="16" y2="15" />
    <line x1="16" y1="9" x2="22" y2="15" />
  </svg>
);

const InfoBannerSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <circle cx="12" cy="12" r="9.5" />
    <line x1="12" y1="11" x2="12" y2="16.5" />
    <circle cx="12" cy="7.5" r="0.8" fill="currentColor" />
  </svg>
);

const SendBoltSvg: React.FC<{ size?: number }> = ({ size = 17 }) => (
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
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  </svg>
);

const SpaceKeyIconSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 11v4h16v-4" />
  </svg>
);

const EqualizerBarsSvg: React.FC = () => (
  <svg
    width="20"
    height="18"
    viewBox="0 0 20 18"
    fill="currentColor"
    aria-hidden="true"
    className="cd-eq-svg"
  >
    <rect className="cd-eq-bar cd-eq-bar--1" x="1" y="5" width="3" height="11" rx="1.5" />
    <rect className="cd-eq-bar cd-eq-bar--2" x="6" y="2" width="3" height="14" rx="1.5" />
    <rect className="cd-eq-bar cd-eq-bar--3" x="11" y="6" width="3" height="10" rx="1.5" />
    <rect className="cd-eq-bar cd-eq-bar--4" x="16" y="3" width="3" height="13" rx="1.5" />
  </svg>
);

/* ==========================================================================
 * Scoped Styles (Jungle Arcade 3-Layer Tokens + Mobile-First Thumb Dock)
 * ========================================================================== */

const COMMS_DOCK_STYLES = `
.cd-dock {
  position: sticky;
  bottom: 0;
  z-index: 30;
  width: 100%;
  background: linear-gradient(180deg, rgba(20, 27, 23, 0.97) 0%, rgba(13, 18, 15, 0.99) 100%);
  border-top: 2.5px solid var(--border-highlight, #FACC15);
  box-shadow: 0 -6px 24px rgba(0, 0, 0, 0.65);
  padding: var(--space-3, 12px) var(--space-4, 16px);
  display: flex;
  flex-direction: column;
  gap: var(--space-2, 8px);
}

.cd-container {
  max-width: 1360px;
  width: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-2, 8px);
}

.cd-fallback-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2, 8px);
  padding: 0.5rem 0.85rem;
  border-radius: var(--radius-md, 10px);
  background: rgba(249, 115, 22, 0.14);
  border: 1.5px solid rgba(251, 146, 60, 0.65);
  color: #FFEDD5;
  font-size: 0.84rem;
  line-height: 1.4;
}

.cd-fallback-banner__text {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 220px;
}

.cd-retry-mic-btn {
  padding: 0.3rem 0.7rem;
  border-radius: var(--radius-sm, 8px);
  border: 1.5px solid #FDBA74;
  background: rgba(234, 88, 12, 0.25);
  color: #FFF7ED;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-weight: 700;
  font-size: 0.78rem;
  cursor: pointer;
  transition:
    background-color 180ms ease,
    transform 180ms ease;
}

.cd-retry-mic-btn:hover {
  background: rgba(234, 88, 12, 0.45);
  transform: translateY(-1px);
}

.cd-retry-mic-btn:focus-visible {
  outline: 2.5px solid var(--brand-primary, #FACC15);
  outline-offset: 2px;
}

.cd-error-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2, 8px);
  padding: 0.45rem 0.8rem;
  border-radius: var(--radius-sm, 8px);
  background: var(--status-danger-bg, rgba(220, 38, 38, 0.2));
  border: 1.5px solid var(--status-danger, #EF4444);
  color: #FEE2E2;
  font-size: 0.83rem;
  font-weight: 600;
}

.cd-grid {
  display: grid;
  grid-template-columns: minmax(270px, 1.1fr) minmax(240px, 0.95fr) minmax(290px, 1.35fr);
  gap: var(--space-3, 12px);
  align-items: stretch;
}

.cd-zone {
  background: var(--bg-surface-elevated, #1B231E);
  border: 1.5px solid var(--border-subtle, #2B3930);
  border-radius: var(--radius-md, 10px);
  padding: 0.65rem 0.85rem;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
}

.cd-zone-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 0.76rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--text-muted, #94A3B8);
}

.cd-channel-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--radius-pill, 999px);
  background: rgba(250, 204, 21, 0.14);
  border: 1px solid rgba(250, 204, 21, 0.45);
  color: var(--brand-primary, #FACC15);
  font-size: 0.73rem;
  font-weight: 700;
  text-transform: none;
}

.cd-ptt-btn {
  width: 100%;
  min-height: 52px;
  padding: 0.55rem 0.95rem;
  border-radius: var(--radius-md, 10px);
  border: 2px solid #FEF08A;
  background: var(--brand-primary, #FACC15);
  color: var(--on-brand-primary, #111613);
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 0.96rem;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  cursor: pointer;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  box-shadow: 0 4px 0 #713F12, 0 6px 14px rgba(250, 204, 21, 0.22);
  transition:
    background-color 160ms ease,
    transform 160ms ease,
    box-shadow 160ms ease,
    border-color 160ms ease;
}

.cd-ptt-btn:hover:not(:disabled) {
  background: #FDE047;
  transform: translateY(-1px);
}

.cd-ptt-btn:focus-visible {
  outline: 3px solid var(--brand-accent, #4ADE80);
  outline-offset: 2px;
}

.cd-ptt-btn--recording {
  background: linear-gradient(135deg, #EF4444 0%, #EA580C 100%);
  border-color: #FECACA;
  color: #FFFFFF;
  transform: translateY(2px);
  box-shadow: 0 2px 0 #450A0A, 0 0 18px rgba(239, 68, 68, 0.55);
  animation: cd-pulse-rec 0.9s infinite alternate;
}

.cd-ptt-btn--locked,
.cd-ptt-btn:disabled {
  background: #252F29;
  border-color: #3D4D43;
  color: #94A3B8;
  box-shadow: none;
  cursor: not-allowed;
  transform: none;
}

.cd-ptt-btn--mute-locked {
  background: rgba(127, 29, 29, 0.35) !important;
  border-color: rgba(239, 68, 68, 0.55) !important;
  color: #FCA5A5 !important;
}

@keyframes cd-pulse-rec {
  from {
    filter: brightness(1);
  }
  to {
    filter: brightness(1.12);
  }
}

.cd-ptt-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.76rem;
  color: var(--text-secondary, #CBD5E1);
}

.cd-meter-track {
  width: 100%;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-surface-inset, #0E1310);
  overflow: hidden;
  border: 1px solid var(--border-subtle, #2B3930);
}

.cd-meter-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 80ms linear;
}

.cd-vad-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cd-vad-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  padding: 0.45rem 0.75rem;
  border-radius: var(--radius-sm, 8px);
  border: 1.5px solid #3D5245;
  background: rgba(20, 32, 26, 0.85);
  color: #CBD5E1;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-weight: 700;
  font-size: 0.78rem;
  cursor: pointer;
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    color 160ms ease;
}

.cd-vad-btn:hover:not(:disabled) {
  border-color: #4ADE80;
  color: #ECFDF5;
  background: rgba(22, 101, 52, 0.35);
}

.cd-vad-btn:focus-visible {
  outline: 2.5px solid var(--brand-primary, #FACC15);
  outline-offset: 2px;
}

.cd-vad-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.cd-vad-btn--active {
  background: rgba(22, 163, 74, 0.25);
  border-color: #4ADE80;
  color: #BBF7D0;
  box-shadow: 0 0 12px rgba(74, 222, 128, 0.22);
}

.cd-vad-btn--speaking {
  background: rgba(220, 38, 38, 0.32);
  border-color: #FCA5A5;
  color: #FEE2E2;
  box-shadow: 0 0 14px rgba(239, 68, 68, 0.4);
}

.cd-space-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--bg-surface-inset, #0E1310);
  border: 1px solid var(--border-strong, #3E5245);
  color: var(--text-secondary, #CBD5E1);
  font-family: var(--font-mono, monospace);
  font-size: 0.72rem;
}

/* Zone 2: Playback Indicator */
.cd-playback-box {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0.55rem 0.75rem;
  border-radius: var(--radius-sm, 8px);
  background: var(--bg-surface-inset, #0E1310);
  border: 1.5px solid var(--border-subtle, #2B3930);
  color: var(--text-secondary, #CBD5E1);
  font-size: 0.87rem;
  min-height: 52px;
}

.cd-playback-box--live {
  background: rgba(34, 197, 94, 0.15);
  border-color: var(--brand-accent, #4ADE80);
  color: #ECFDF5;
  box-shadow: 0 0 14px rgba(74, 222, 128, 0.22);
}

.cd-playback-box--deaf {
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.45);
  color: #FCA5A5;
}

.cd-eq-svg .cd-eq-bar {
  transform-origin: bottom;
  animation: cd-eq-bounce 0.55s ease-in-out infinite alternate;
}
.cd-eq-svg .cd-eq-bar--2 {
  animation-delay: 0.14s;
}
.cd-eq-svg .cd-eq-bar--3 {
  animation-delay: 0.28s;
}
.cd-eq-svg .cd-eq-bar--4 {
  animation-delay: 0.08s;
}

@keyframes cd-eq-bounce {
  from {
    transform: scaleY(0.38);
  }
  to {
    transform: scaleY(1);
  }
}

/* Zone 3: Quick Chat */
.cd-chat-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cd-chat-input-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}

.cd-chat-input {
  flex: 1;
  min-width: 0;
  min-height: 42px;
  padding: 0.45rem 0.75rem;
  border-radius: var(--radius-sm, 8px);
  border: 1.5px solid var(--border-strong, #3E5245);
  background: var(--bg-surface-inset, #0E1310);
  color: var(--text-primary, #F8FAFC);
  font-size: 0.9rem;
  transition: border-color 160ms ease, box-shadow 160ms ease;
}

.cd-chat-input::placeholder {
  color: var(--text-muted, #64748B);
}

.cd-chat-input:focus {
  outline: none;
  border-color: var(--brand-primary, #FACC15);
  box-shadow: 0 0 0 2.5px rgba(250, 204, 21, 0.25);
}

.cd-chat-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cd-chat-send-btn {
  min-height: 42px;
  padding: 0 0.9rem;
  border-radius: var(--radius-sm, 8px);
  border: 2px solid var(--brand-accent, #4ADE80);
  background: rgba(34, 197, 94, 0.2);
  color: #DCFCE7;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-weight: 700;
  font-size: 0.86rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 160ms ease,
    color 160ms ease,
    transform 160ms ease;
}

.cd-chat-send-btn:hover:not(:disabled) {
  background: var(--brand-accent, #4ADE80);
  color: #09140D;
  transform: translateY(-1px);
}

.cd-chat-send-btn:focus-visible {
  outline: 2.5px solid var(--brand-primary, #FACC15);
  outline-offset: 2px;
}

.cd-chat-send-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.cd-preset-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.cd-preset-chip {
  padding: 2px 8px;
  border-radius: var(--radius-pill, 999px);
  border: 1px solid var(--border-strong, #3E5245);
  background: var(--bg-surface-interactive, #243029);
  color: var(--text-secondary, #CBD5E1);
  font-size: 0.74rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    color 150ms ease;
}

.cd-preset-chip:hover:not(:disabled) {
  background: rgba(250, 204, 21, 0.2);
  border-color: var(--brand-primary, #FACC15);
  color: var(--brand-primary, #FACC15);
}

.cd-preset-chip:focus-visible {
  outline: 2px solid var(--brand-primary, #FACC15);
  outline-offset: 1px;
}

.cd-preset-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.cd-incoming-chat-box {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-sm, 8px);
  background: var(--bg-surface-inset, #0E1310);
  border: 1.5px solid var(--border-subtle, #2B3930);
  min-height: 52px;
}

.cd-incoming-chat-box--has-msg {
  border-color: rgba(250, 204, 21, 0.55);
  background: rgba(250, 204, 21, 0.08);
}

@media (max-width: 1023px) {
  .cd-grid {
    grid-template-columns: 1fr 1fr;
  }
  .cd-zone--chat {
    grid-column: 1 / -1;
  }
}

@media (max-width: 767px) {
  .cd-dock {
    padding: 10px 12px;
  }
  .cd-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }
  .cd-ptt-btn {
    min-height: 56px;
    font-size: 1rem;
  }
}
`;

/* ==========================================================================
 * Main Component: CommsDock
 * ========================================================================== */

export const CommsDock: React.FC<CommsDockProps> = ({
  roomState,
  role: roleProp,
  effectiveRole: effectiveRoleProp,
  seat: seatProp,
  demoRole,
  sessionToken: sessionTokenProp,
  comms: commsProp,
  voiceClips: voiceClipsProp,
  quickChats: quickChatsProp,
  soundEnabled,
  audioMuted,
  disabled = false,
  enableSpacebarPtt = true,
  activePlaybackOverride,
  micStatusOverride,
  quickChatPresets = DEFAULT_DEAF_QUICK_CHAT_PRESETS,
  onUploadVoice,
  onFetchVoiceClip,
  onSendQuickChat,
  onVoiceSent,
  onQuickChatSent,
  onPlaybackChange,
  onRefreshState,
  onError,
  className,
}) => {
  const mountedRef = useRef<boolean>(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /* ------------------------------------------------------------------------
   * 1. Resolve Authoritative Effective Role & Comms Slices
   * ------------------------------------------------------------------------ */
  const resolvedRole: SeatRole | null = useMemo(() => {
    const direct =
      asSeatRole(roleProp) ??
      asSeatRole(effectiveRoleProp) ??
      asSeatRole(seatProp);
    if (direct) {
      return direct;
    }

    const rsRecord = isRecord(roomState) ? roomState : null;
    const roomRecord =
      rsRecord && isRecord(rsRecord.room) ? rsRecord.room : rsRecord;
    const isDemoMode =
      Boolean(roomRecord && roomRecord.demo_mode === true) ||
      Boolean(rsRecord && rsRecord.demo_mode === true);

    if (demoRole && (isDemoMode || !rsRecord)) {
      return demoRole;
    }

    if (rsRecord) {
      const topRole =
        asSeatRole(rsRecord.effective_role) ??
        asSeatRole(rsRecord.viewer_role) ??
        asSeatRole(rsRecord.active_role) ??
        asSeatRole(rsRecord.role_view);
      if (topRole) {
        return topRole;
      }

      for (const nestedKey of ["you", "me", "self", "session", "player", "current_player"]) {
        const sub = rsRecord[nestedKey];
        if (isRecord(sub)) {
          const subSeat = asSeatRole(sub.effective_role ?? sub.seat ?? sub.role);
          if (subSeat) {
            return subSeat;
          }
        }
      }

      if (isRecord(rsRecord.match)) {
        const matchView = asSeatRole(rsRecord.match.role_view);
        if (matchView) {
          return matchView;
        }
      }
    }

    return asSeatRole(demoRole);
  }, [demoRole, effectiveRoleProp, roleProp, roomState, seatProp]);

  const resolvedCommsRecord: AnyRecord | null = useMemo(() => {
    const raw = commsProp ?? (isRecord(roomState) ? roomState.comms : null);
    return isRecord(raw) ? raw : null;
  }, [commsProp, roomState]);

  const serverVoiceClips: ReadonlyArray<CommsVoiceClipItem> = useMemo(() => {
    if (voiceClipsProp) {
      return voiceClipsProp;
    }
    if (resolvedCommsRecord && Array.isArray(resolvedCommsRecord.voice_clips)) {
      return resolvedCommsRecord.voice_clips as CommsVoiceClipItem[];
    }
    return [];
  }, [resolvedCommsRecord, voiceClipsProp]);

  const serverQuickChats: ReadonlyArray<CommsQuickChatItem> = useMemo(() => {
    if (quickChatsProp) {
      return quickChatsProp;
    }
    if (resolvedCommsRecord && Array.isArray(resolvedCommsRecord.quick_chats)) {
      return resolvedCommsRecord.quick_chats as CommsQuickChatItem[];
    }
    return [];
  }, [quickChatsProp, resolvedCommsRecord]);

  const isSpeakerOutputMuted = useMemo(() => {
    if (resolvedRole === "deaf") {
      return true;
    }
    if (audioMuted === true || soundEnabled === false) {
      return true;
    }
    return isSfxEngineMuted();
  }, [audioMuted, resolvedRole, soundEnabled]);

  /* ------------------------------------------------------------------------
   * 2. Lazy State Initialization & Refs
   * ------------------------------------------------------------------------ */
  const [detectedMicStatus, setDetectedMicStatus] = useState<MicAvailabilityStatus>(
    () => detectInitialMicEnvironment(),
  );
  const effectiveMicStatus: MicAvailabilityStatus =
    micStatusOverride ?? detectedMicStatus;

  const [inlineErrorVi, setInlineErrorVi] = useState<string | null>(null);
  const [pttHintVi, setPttHintVi] = useState<string | null>(null);

  // Recording states
  const pttButtonRef = useRef<HTMLButtonElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const chunksBytesRef = useRef<number>(0);
  const recordStartedAtRef = useRef<number>(0);
  const holdSourceRef = useRef<"pointer" | "space" | "vad" | null>(null);
  const isHoldActiveRef = useRef<boolean>(false);
  const tickerIntervalRef = useRef<number | null>(null);
  const maxDurationTimerRef = useRef<number | null>(null);

  // Hands-Free Voice-Activated (VAD) mic refs & states
  const [handsFreeEnabled, setHandsFreeEnabled] = useState<boolean>(false);
  const [vadLevelPct, setVadLevelPct] = useState<number>(0);
  const [isVadRecording, setIsVadRecording] = useState<boolean>(false);
  const vadActiveRef = useRef<boolean>(false);
  const vadRecordingRef = useRef<boolean>(false);
  const vadLastLoudAtRef = useRef<number>(0);
  const vadAudioCtxRef = useRef<AudioContext | null>(null);
  const vadAnalyserRef = useRef<AnalyserNode | null>(null);
  const vadPollIntervalRef = useRef<number | null>(null);
  const isUploadingVoiceRef = useRef<boolean>(false);
  const isPlayingIncomingRef = useRef<boolean>(false);

  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingElapsedMs, setRecordingElapsedMs] = useState<number>(0);
  const [isUploadingVoice, setIsUploadingVoice] = useState<boolean>(false);
  const [lastSentClipLabelVi, setLastSentClipLabelVi] = useState<string | null>(null);

  // Auto-playback states
  const seenClipKeysRef = useRef<Set<string>>(new Set());
  const initializedRolesRef = useRef<Set<string>>(new Set());
  const playbackQueueRef = useRef<CommsVoiceClipItem[]>([]);
  const isProcessingQueueRef = useRef<boolean>(false);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const [livePlayback, setLivePlayback] =
    useState<ActiveVoicePlaybackState | null>(null);
  const [lastHeardSummaryVi, setLastHeardSummaryVi] = useState<string | null>(
    null,
  );
  const [blockedReplayBlob, setBlockedReplayBlob] = useState<{
    blob: Blob;
    meta: ActiveVoicePlaybackState;
  } | null>(null);

  // Quick-chat states (Deaf -> Blind)
  const chatInputRef = useRef<HTMLInputElement | null>(null);
  const [chatText, setChatText] = useState<string>("");
  const [chatValidationVi, setChatValidationVi] = useState<string | null>(null);
  const [isSendingChat, setIsSendingChat] = useState<boolean>(false);
  const [lastSentChatVi, setLastSentChatVi] = useState<string | null>(null);

  // Check browser Permissions API passively if supported
  useEffect(() => {
    if (detectedMicStatus !== "ready") {
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.permissions ||
      typeof navigator.permissions.query !== "function"
    ) {
      return;
    }
    let cancelled = false;
    navigator.permissions
      .query({ name: "microphone" as PermissionName })
      .then((permStatus) => {
        if (!cancelled && mountedRef.current && permStatus.state === "denied") {
          setDetectedMicStatus("permission_denied");
        }
      })
      .catch(() => {
        // Permissions API for microphone is optional across browsers
      });
    return () => {
      cancelled = true;
    };
  }, [detectedMicStatus]);

  const reportError = useCallback(
    (err: unknown, fallbackVi: string) => {
      const detail =
        err instanceof ApiClientError
          ? err.detail
          : err instanceof Error && err.message
            ? err.message
            : fallbackVi;
      if (mountedRef.current) {
        setInlineErrorVi(detail);
      }
      onError?.(detail);
    },
    [onError],
  );

  const buildRequestHeaders = useCallback(
    (extra?: Record<string, string>): Record<string, string> => {
      const headers: Record<string, string> = { ...(extra ?? {}) };
      const token = resolveAuthSessionToken(sessionTokenProp);
      if (token) {
        headers["X-Session-Token"] = token;
      }
      if (demoRole) {
        headers["X-Demo-Role"] = demoRole;
      }
      return headers;
    },
    [demoRole, sessionTokenProp],
  );

  /* ------------------------------------------------------------------------
   * 3. Cleanup Helpers for Recording & Playback
   * ------------------------------------------------------------------------ */
  const clearRecordingTimers = useCallback(() => {
    if (tickerIntervalRef.current !== null) {
      window.clearInterval(tickerIntervalRef.current);
      tickerIntervalRef.current = null;
    }
    if (maxDurationTimerRef.current !== null) {
      window.clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
  }, []);

  const releaseMediaStream = useCallback(() => {
    const stream = mediaStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // Ignore track stop errors
        }
      });
      mediaStreamRef.current = null;
    }
  }, []);

  const stopHandsFreeVad = useCallback(
    (releaseStream = true) => {
      vadActiveRef.current = false;
      vadRecordingRef.current = false;
      if (vadPollIntervalRef.current !== null) {
        window.clearInterval(vadPollIntervalRef.current);
        vadPollIntervalRef.current = null;
      }
      if (
        holdSourceRef.current === "vad" &&
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore stop errors
        }
      }
      if (holdSourceRef.current === "vad") {
        holdSourceRef.current = null;
      }
      vadAnalyserRef.current = null;
      if (vadAudioCtxRef.current) {
        try {
          void vadAudioCtxRef.current.close();
        } catch {
          // Ignore close errors
        }
        vadAudioCtxRef.current = null;
      }
      if (releaseStream && !isHoldActiveRef.current) {
        releaseMediaStream();
      }
      if (mountedRef.current) {
        setHandsFreeEnabled(false);
        setVadLevelPct(0);
        setIsVadRecording(false);
      }
    },
    [releaseMediaStream],
  );

  const stopActivePlaybackNow = useCallback(() => {
    fetchAbortRef.current?.abort();
    fetchAbortRef.current = null;
    playbackQueueRef.current = [];
    isProcessingQueueRef.current = false;

    if (activeAudioRef.current) {
      try {
        activeAudioRef.current.pause();
        activeAudioRef.current.src = "";
      } catch {
        // Ignore audio element cleanup error
      }
      activeAudioRef.current = null;
    }
    if (activeObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      } catch {
        // Ignore revoke error
      }
      activeObjectUrlRef.current = null;
    }
    if (mountedRef.current) {
      setLivePlayback(null);
      setBlockedReplayBlob(null);
    }
  }, []);

  // Unmount cleanup
  useEffect(() => {
    return () => {
      isHoldActiveRef.current = false;
      stopHandsFreeVad(false);
      clearRecordingTimers();
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      releaseMediaStream();
      stopActivePlaybackNow();
    };
  }, [clearRecordingTimers, releaseMediaStream, stopActivePlaybackNow, stopHandsFreeVad]);

  // Immediately silence audio & release mic whenever role forbids it
  useEffect(() => {
    if (resolvedRole === "deaf" || resolvedRole === null) {
      stopActivePlaybackNow();
    }
    if (resolvedRole === "mute" || resolvedRole === null) {
      isHoldActiveRef.current = false;
      holdSourceRef.current = null;
      stopHandsFreeVad(false);
      clearRecordingTimers();
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== "inactive"
      ) {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      releaseMediaStream();
      setIsRecording(false);
      setRecordingElapsedMs(0);
    }
  }, [clearRecordingTimers, releaseMediaStream, resolvedRole, stopActivePlaybackNow, stopHandsFreeVad]);

  const displayedPlayback = activePlaybackOverride ?? livePlayback;
  isUploadingVoiceRef.current = isUploadingVoice;
  isPlayingIncomingRef.current = Boolean(displayedPlayback);

  useEffect(() => {
    onPlaybackChange?.(displayedPlayback);
  }, [displayedPlayback, onPlaybackChange]);

  /* ------------------------------------------------------------------------
   * 4. Push-to-Talk Recording & Upload Lifecycle
   * ------------------------------------------------------------------------ */
  const latestRoleRef = useRef<SeatRole | null>(resolvedRole);
  latestRoleRef.current = resolvedRole;
  const canRoleSpeak = resolvedRole === "deaf" || resolvedRole === "blind";
  const isMuteLocked = resolvedRole === "mute";
  const isPttActionable =
    canRoleSpeak &&
    !disabled &&
    !isUploadingVoice &&
    (effectiveMicStatus === "ready" || Boolean(onUploadVoice));

  const uploadRecordedClip = useCallback(
    async (audioBlob: Blob, rawDurationMs: number) => {
      const clampedDurationMs = Math.min(
        PTT_MAX_DURATION_MS,
        Math.max(PTT_MIN_DURATION_MS, Math.round(rawDurationMs)),
      );

      if (audioBlob.size === 0) {
        setPttHintVi("Không thu được dữ liệu âm thanh từ Micro.");
        return;
      }
      if (audioBlob.size > PTT_MAX_BYTES) {
        const overMsg =
          "Đoạn thu âm vượt quá giới hạn 512 KB. Hãy giữ nói ngắn gọn hơn!";
        setInlineErrorVi(overMsg);
        onError?.(overMsg);
        return;
      }

      setIsUploadingVoice(true);
      setInlineErrorVi(null);

      try {
        if (onUploadVoice) {
          await onUploadVoice(audioBlob, clampedDurationMs);
        } else {
          const apiBase = resolveApiBaseUrl();
          const headers = buildRequestHeaders({
            "Content-Type": "audio/webm",
            "X-Duration-Ms": String(clampedDurationMs),
          });
          const res = await fetch(`${apiBase}/api/comms/voice`, {
            method: "POST",
            headers,
            body: audioBlob,
          });
          if (!res.ok) {
            const detail = await extractHttpErrorDetailVi(
              res,
              "Không thể gửi đoạn thoại bộ đàm.",
            );
            throw new Error(detail);
          }
        }

        if (mountedRef.current) {
          const secStr = (clampedDurationMs / 1000).toFixed(1);
          setLastSentClipLabelVi(`Đã phát sóng (${secStr}s)`);
          setPttHintVi(null);
        }
        onVoiceSent?.(clampedDurationMs, audioBlob.size);
        await onRefreshState?.();
      } catch (err) {
        playButtonClick("error");
        reportError(err, "Không thể tải lên clip thoại bộ đàm.");
      } finally {
        if (mountedRef.current) {
          setIsUploadingVoice(false);
        }
      }
    },
    [
      buildRequestHeaders,
      onError,
      onRefreshState,
      onUploadVoice,
      onVoiceSent,
      reportError,
    ],
  );

  const stopHoldRecording = useCallback(() => {
    isHoldActiveRef.current = false;
    holdSourceRef.current = null;
    clearRecordingTimers();

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        mediaRecorderRef.current = null;
        if (mountedRef.current) {
          setIsRecording(false);
          setRecordingElapsedMs(0);
        }
      }
    } else if (mountedRef.current) {
      setIsRecording(false);
      setRecordingElapsedMs(0);
    }
  }, [clearRecordingTimers]);

  const startHoldRecording = useCallback(
    async (source: "pointer" | "space") => {
      if (
        disabled ||
        isMuteLocked ||
        !canRoleSpeak ||
        isUploadingVoice ||
        isHoldActiveRef.current ||
        (mediaRecorderRef.current &&
          mediaRecorderRef.current.state !== "inactive")
      ) {
        return;
      }

      if (
        effectiveMicStatus === "insecure_http" ||
        effectiveMicStatus === "unsupported"
      ) {
        setPttHintVi(
          "Micro không khả dụng trên kết nối hiện tại — hãy dùng Chat chỉ đạo nhanh hoặc Cử chỉ!",
        );
        return;
      }

      setInlineErrorVi(null);
      setPttHintVi(null);
      isHoldActiveRef.current = true;
      holdSourceRef.current = source;

      if (resolvedRole !== "deaf") {
        playButtonClick("tap");
      }

      try {
        let stream = mediaStreamRef.current;
        const hasLiveTrack =
          stream !== null &&
          stream.active &&
          stream.getAudioTracks().some((t) => t.readyState === "live");

        if (!hasLiveTrack) {
          releaseMediaStream();
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          mediaStreamRef.current = stream;
        }

        if (!mountedRef.current || !isHoldActiveRef.current || !stream) {
          // User already released the button while permission prompt was open
          return;
        }

        if (detectedMicStatus !== "ready") {
          setDetectedMicStatus("ready");
        }

        const mimeType = resolveRecorderMimeType();
        const options: MediaRecorderOptions = mimeType
          ? { mimeType, audioBitsPerSecond: 32000 }
          : { audioBitsPerSecond: 32000 };

        const recorder = new MediaRecorder(stream, options);
        chunksRef.current = [];
        chunksBytesRef.current = 0;
        recordStartedAtRef.current = Date.now();
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev: BlobEvent) => {
          if (ev.data && ev.data.size > 0) {
            chunksRef.current.push(ev.data);
            chunksBytesRef.current += ev.data.size;
            // Safety guard: auto-stop before hitting 512 KB cap
            if (
              chunksBytesRef.current >= PTT_MAX_BYTES - 24576 &&
              recorder.state === "recording"
            ) {
              stopHoldRecording();
            }
          }
        };

        recorder.onstop = () => {
          clearRecordingTimers();
          mediaRecorderRef.current = null;
          const durationMs = Date.now() - recordStartedAtRef.current;
          const collectedChunks = chunksRef.current;
          chunksRef.current = [];
          chunksBytesRef.current = 0;

          if (mountedRef.current) {
            setIsRecording(false);
            setRecordingElapsedMs(0);
          }

          const currentRoleOnStop = latestRoleRef.current;
          if (
            !mountedRef.current ||
            (currentRoleOnStop !== "deaf" && currentRoleOnStop !== "blind")
          ) {
            return;
          }

          if (durationMs < PTT_MIN_DURATION_MS) {
            setPttHintVi("Giữ nút Bộ đàm ít nhất 0.3 giây để gửi thoại.");
            return;
          }

          const blob = new Blob(collectedChunks, { type: "audio/webm" });
          void uploadRecordedClip(blob, durationMs);
        };

        recorder.onerror = () => {
          stopHoldRecording();
          if (mountedRef.current) {
            setDetectedMicStatus("no_device");
          }
        };

        recorder.start(200);
        setIsRecording(true);
        setRecordingElapsedMs(0);

        tickerIntervalRef.current = window.setInterval(() => {
          if (mountedRef.current && recordStartedAtRef.current > 0) {
            setRecordingElapsedMs(
              Math.min(PTT_MAX_DURATION_MS, Date.now() - recordStartedAtRef.current),
            );
          }
        }, 90);

        maxDurationTimerRef.current = window.setTimeout(() => {
          stopHoldRecording();
        }, PTT_AUTO_STOP_MS);
      } catch (err) {
        isHoldActiveRef.current = false;
        holdSourceRef.current = null;
        clearRecordingTimers();
        releaseMediaStream();

        if (mountedRef.current) {
          setIsRecording(false);
          setRecordingElapsedMs(0);
          const errName = err instanceof DOMException ? err.name : "";
          if (
            errName === "NotFoundError" ||
            errName === "DevicesNotFoundError"
          ) {
            setDetectedMicStatus("no_device");
          } else {
            setDetectedMicStatus("permission_denied");
          }
        }
      }
    },
    [
      canRoleSpeak,
      clearRecordingTimers,
      detectedMicStatus,
      disabled,
      effectiveMicStatus,
      isMuteLocked,
      isUploadingVoice,
      releaseMediaStream,
      resolvedRole,
      stopHoldRecording,
      uploadRecordedClip,
    ],
  );

  const startVadSegment = useCallback(
    (stream: MediaStream) => {
      if (
        !mountedRef.current ||
        !vadActiveRef.current ||
        vadRecordingRef.current ||
        isHoldActiveRef.current ||
        isUploadingVoiceRef.current ||
        (mediaRecorderRef.current &&
          mediaRecorderRef.current.state !== "inactive")
      ) {
        return;
      }
      const roleNow = latestRoleRef.current;
      if (roleNow !== "deaf" && roleNow !== "blind") {
        return;
      }
      try {
        const mimeType = resolveRecorderMimeType();
        const options: MediaRecorderOptions = mimeType
          ? { mimeType, audioBitsPerSecond: 32000 }
          : { audioBitsPerSecond: 32000 };
        const recorder = new MediaRecorder(stream, options);
        const vadChunks: Blob[] = [];
        let vadBytes = 0;
        const startedAt = Date.now();

        vadRecordingRef.current = true;
        holdSourceRef.current = "vad";
        recordStartedAtRef.current = startedAt;
        vadLastLoudAtRef.current = startedAt;
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev: BlobEvent) => {
          if (ev.data && ev.data.size > 0) {
            vadChunks.push(ev.data);
            vadBytes += ev.data.size;
            if (
              vadBytes >= PTT_MAX_BYTES - 24576 &&
              recorder.state === "recording"
            ) {
              try {
                recorder.stop();
              } catch {
                // Ignore
              }
            }
          }
        };

        recorder.onstop = () => {
          vadRecordingRef.current = false;
          if (holdSourceRef.current === "vad") {
            holdSourceRef.current = null;
          }
          if (mediaRecorderRef.current === recorder) {
            mediaRecorderRef.current = null;
          }
          const durationMs = Date.now() - startedAt;
          if (mountedRef.current) {
            setIsVadRecording(false);
            if (!isHoldActiveRef.current) {
              setIsRecording(false);
              setRecordingElapsedMs(0);
            }
          }
          const roleOnStop = latestRoleRef.current;
          if (
            !mountedRef.current ||
            (roleOnStop !== "deaf" && roleOnStop !== "blind")
          ) {
            return;
          }
          if (durationMs < 350 || vadChunks.length === 0) {
            return;
          }
          const blob = new Blob(vadChunks, { type: "audio/webm" });
          if (blob.size > 0) {
            void uploadRecordedClip(blob, durationMs);
          }
        };

        recorder.onerror = () => {
          vadRecordingRef.current = false;
          if (holdSourceRef.current === "vad") {
            holdSourceRef.current = null;
          }
          if (mountedRef.current) {
            setIsVadRecording(false);
            setIsRecording(false);
          }
        };

        recorder.start(200);
        if (mountedRef.current) {
          setIsVadRecording(true);
          setIsRecording(true);
          setRecordingElapsedMs(0);
        }
      } catch {
        vadRecordingRef.current = false;
        if (holdSourceRef.current === "vad") {
          holdSourceRef.current = null;
        }
      }
    },
    [uploadRecordedClip],
  );

  const toggleHandsFreeVad = useCallback(async () => {
    if (vadActiveRef.current) {
      stopHandsFreeVad(true);
      if (mountedRef.current) {
        setPttHintVi("Đã tắt Mic Rảnh Tay.");
      }
      return;
    }
    if (disabled || isMuteLocked || !canRoleSpeak) {
      return;
    }
    if (
      effectiveMicStatus === "insecure_http" ||
      effectiveMicStatus === "unsupported"
    ) {
      setPttHintVi(
        "Cần HTTPS (hoặc localhost) có Micro để bật Mic Rảnh Tay.",
      );
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setDetectedMicStatus("unsupported");
      return;
    }

    setInlineErrorVi(null);
    setPttHintVi(null);

    try {
      let stream = mediaStreamRef.current;
      const hasLiveTrack =
        stream !== null &&
        stream.active &&
        stream.getAudioTracks().some((t) => t.readyState === "live");
      if (!hasLiveTrack) {
        releaseMediaStream();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        mediaStreamRef.current = stream;
      }
      if (!mountedRef.current || !stream) {
        return;
      }
      if (detectedMicStatus !== "ready") {
        setDetectedMicStatus("ready");
      }

      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtxCtor) {
        setPttHintVi("Trình duyệt không hỗ trợ Web Audio API cho Mic Rảnh Tay.");
        return;
      }

      const audioCtx = new AudioCtxCtor();
      if (audioCtx.state === "suspended") {
        await audioCtx.resume();
      }
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      vadAudioCtxRef.current = audioCtx;
      vadAnalyserRef.current = analyser;
      vadActiveRef.current = true;
      vadRecordingRef.current = false;

      if (mountedRef.current) {
        setHandsFreeEnabled(true);
        setPttHintVi("Mic Rảnh Tay đã bật — cứ nói tự nhiên, ngừng ~0.7s sẽ tự phát!");
      }

      const sampleBuf = new Uint8Array(analyser.fftSize);
      const VAD_RMS_THRESHOLD = 0.022;
      const VAD_SILENCE_STOP_MS = 750;
      const VAD_MAX_SEGMENT_MS = 4500;

      vadPollIntervalRef.current = window.setInterval(() => {
        if (!mountedRef.current || !vadActiveRef.current || !vadAnalyserRef.current) {
          return;
        }
        const liveStream = mediaStreamRef.current;
        if (!liveStream || !liveStream.active) {
          stopHandsFreeVad(true);
          return;
        }
        vadAnalyserRef.current.getByteTimeDomainData(sampleBuf);
        let sumSq = 0;
        for (let i = 0; i < sampleBuf.length; i += 1) {
          const norm = (sampleBuf[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / sampleBuf.length);
        const pct = Math.min(100, Math.round((rms / 0.12) * 100));
        setVadLevelPct(pct);

        // Do not interfere while manual pointer/spacebar hold is active
        if (isHoldActiveRef.current) {
          return;
        }

        const now = Date.now();
        if (!vadRecordingRef.current) {
          // Pause trigger while incoming voice clip is playing to prevent speaker echo
          if (isPlayingIncomingRef.current || isUploadingVoiceRef.current) {
            return;
          }
          if (rms >= VAD_RMS_THRESHOLD) {
            startVadSegment(liveStream);
          }
        } else {
          if (recordStartedAtRef.current > 0) {
            setRecordingElapsedMs(
              Math.min(VAD_MAX_SEGMENT_MS, now - recordStartedAtRef.current),
            );
          }
          if (rms >= VAD_RMS_THRESHOLD * 0.72) {
            vadLastLoudAtRef.current = now;
          }
          const silentTooLong = now - vadLastLoudAtRef.current >= VAD_SILENCE_STOP_MS;
          const hitMaxSegment = now - recordStartedAtRef.current >= VAD_MAX_SEGMENT_MS;
          if (silentTooLong || hitMaxSegment) {
            const rec = mediaRecorderRef.current;
            if (rec && rec.state === "recording" && holdSourceRef.current === "vad") {
              try {
                rec.stop();
              } catch {
                vadRecordingRef.current = false;
              }
            }
          }
        }
      }, 70);
    } catch (err) {
      stopHandsFreeVad(true);
      if (mountedRef.current) {
        const errName = err instanceof DOMException ? err.name : "";
        setDetectedMicStatus(
          errName === "NotFoundError" ? "no_device" : "permission_denied",
        );
      }
    }
  }, [
    canRoleSpeak,
    detectedMicStatus,
    disabled,
    effectiveMicStatus,
    isMuteLocked,
    releaseMediaStream,
    startVadSegment,
    stopHandsFreeVad,
  ]);

  const handleRetryMicPermission = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setDetectedMicStatus("unsupported");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      if (mountedRef.current) {
        setDetectedMicStatus("ready");
        setInlineErrorVi(null);
        setPttHintVi("Đã kết nối Micro thành công! Giữ nút hoặc phím Space để nói.");
      }
    } catch (err) {
      if (mountedRef.current) {
        const errName = err instanceof DOMException ? err.name : "";
        setDetectedMicStatus(
          errName === "NotFoundError" ? "no_device" : "permission_denied",
        );
      }
    }
  }, []);

  /* ------------------------------------------------------------------------
   * 5. Pointer/Touch & Global Spacebar Hold Listeners
   * ------------------------------------------------------------------------ */
  const handlePttPointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }
      if (!canRoleSpeak || isMuteLocked || disabled) {
        return;
      }
      event.preventDefault();
      if (typeof event.currentTarget.setPointerCapture === "function") {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore synthetic pointer capture errors
        }
      }
      void startHoldRecording("pointer");
    },
    [canRoleSpeak, disabled, isMuteLocked, startHoldRecording],
  );

  const handlePttPointerRelease = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (typeof event.currentTarget.releasePointerCapture === "function") {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore
        }
      }
      if (holdSourceRef.current === "pointer") {
        stopHoldRecording();
      }
    },
    [isRecording, stopHoldRecording],
  );

  useEffect(() => {
    if (!enableSpacebarPtt) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") {
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }
      if (
        isTypingOrInteractiveElement(event.target, pttButtonRef.current) ||
        isTypingOrInteractiveElement(document.activeElement, pttButtonRef.current)
      ) {
        return;
      }
      if (!canRoleSpeak || isMuteLocked || disabled) {
        return;
      }

      event.preventDefault();
      if (event.repeat) {
        return;
      }
      void startHoldRecording("space");
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") {
        return;
      }
      if (holdSourceRef.current === "space") {
        event.preventDefault();
        stopHoldRecording();
      }
    };

    const handleWindowBlur = () => {
      if (isHoldActiveRef.current) {
        stopHoldRecording();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [
    canRoleSpeak,
    disabled,
    enableSpacebarPtt,
    isMuteLocked,
    startHoldRecording,
    stopHoldRecording,
  ]);

  /* ------------------------------------------------------------------------
   * 6. Incoming Voice Clip Auto-Playback Queue (Blind & Mute Only)
   * ------------------------------------------------------------------------ */
  const playAudioBlobWithIndicator = useCallback(
    async (blob: Blob, meta: ActiveVoicePlaybackState): Promise<void> => {
      if (!mountedRef.current || resolvedRole === "deaf" || resolvedRole === null) {
        return;
      }

      setLivePlayback(meta);
      setLastHeardSummaryVi(`Vừa nhận thoại từ ${meta.senderDisplayVi}`);

      // If user muted global audio (not deaf, e.g. blind/mute toggled volume off),
      // still show visual "Đang phát tiếng từ..." banner for the clip duration.
      if (isSpeakerOutputMuted || typeof Audio === "undefined") {
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, Math.min(4000, Math.max(900, meta.durationMs)));
        });
        if (mountedRef.current) {
          setLivePlayback(null);
        }
        return;
      }

      const objectUrl = URL.createObjectURL(blob);
      activeObjectUrlRef.current = objectUrl;
      const audio = new Audio(objectUrl);
      activeAudioRef.current = audio;

      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          if (activeAudioRef.current === audio) {
            activeAudioRef.current = null;
          }
          if (activeObjectUrlRef.current === objectUrl) {
            activeObjectUrlRef.current = null;
          }
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore
          }
          resolve();
        };

        const safetyTimeout = window.setTimeout(
          finish,
          Math.min(12000, Math.max(1500, meta.durationMs + 1500)),
        );

        audio.onended = () => {
          window.clearTimeout(safetyTimeout);
          finish();
        };
        audio.onerror = () => {
          window.clearTimeout(safetyTimeout);
          finish();
        };

        audio.play().catch((playErr: unknown) => {
          window.clearTimeout(safetyTimeout);
          const errName = playErr instanceof DOMException ? playErr.name : "";
          if (errName === "NotAllowedError" && mountedRef.current) {
            setBlockedReplayBlob({ blob, meta });
          }
          // Keep indicator visible briefly so recipient sees incoming transmission
          window.setTimeout(finish, Math.min(2500, Math.max(900, meta.durationMs)));
        });
      });

      if (mountedRef.current) {
        setLivePlayback(null);
      }
    },
    [isSpeakerOutputMuted, resolvedRole],
  );

  const fetchClipBlob = useCallback(
    async (clipId: string, signal: AbortSignal): Promise<Blob | null> => {
      if (resolvedRole === "deaf" || resolvedRole === null) {
        return null;
      }
      if (onFetchVoiceClip) {
        const custom = await onFetchVoiceClip(clipId);
        if (custom instanceof Blob) {
          return custom;
        }
        if (custom instanceof Response) {
          return custom.ok ? await custom.blob() : null;
        }
        return new Blob([custom], { type: "audio/webm" });
      }

      const clientMod = apiClient as unknown as AnyRecord;
      if (typeof clientMod.fetchVoiceClip === "function" && !demoRole) {
        try {
          const out = await (
            clientMod.fetchVoiceClip as (id: string) => Promise<unknown>
          )(clipId);
          if (out instanceof Blob) {
            return out;
          }
          if (out instanceof ArrayBuffer) {
            return new Blob([out], { type: "audio/webm" });
          }
        } catch {
          // Fall through to direct fetch with full headers
        }
      }

      const apiBase = resolveApiBaseUrl();
      const headers = buildRequestHeaders();
      const res = await fetch(
        `${apiBase}/api/comms/voice/${encodeURIComponent(clipId)}`,
        {
          method: "GET",
          headers,
          signal,
        },
      );
      if (!res.ok) {
        return null;
      }
      return await res.blob();
    },
    [buildRequestHeaders, demoRole, onFetchVoiceClip, resolvedRole],
  );

  const drainPlaybackQueue = useCallback(async () => {
    if (
      isProcessingQueueRef.current ||
      resolvedRole === "deaf" ||
      resolvedRole === null
    ) {
      return;
    }
    isProcessingQueueRef.current = true;

    try {
      while (
        mountedRef.current &&
        playbackQueueRef.current.length > 0 &&
        resolvedRole !== null
      ) {
        const nextClip = playbackQueueRef.current.shift();
        if (!nextClip || !isRecord(nextClip)) {
          continue;
        }
        const clipId = asString(nextClip.clip_id);
        if (!clipId) {
          continue;
        }
        const senderRole = asString(nextClip.sender_role) ?? "deaf";
        const senderName = asString(nextClip.sender_name);
        const roleVi = getRoleLabelVi(senderRole);
        const senderDisplayVi = senderName
          ? `${roleVi} (${senderName})`
          : roleVi;
        const durationMs =
          asNumber(nextClip.duration_ms) ?? 1800;

        const meta: ActiveVoicePlaybackState = {
          clipId,
          senderRole,
          senderName,
          senderDisplayVi,
          durationMs,
        };

        const abortCtrl = new AbortController();
        fetchAbortRef.current = abortCtrl;

        try {
          const blob = await fetchClipBlob(clipId, abortCtrl.signal);
          if (blob && blob.size > 0 && mountedRef.current) {
            await playAudioBlobWithIndicator(blob, meta);
          }
        } catch {
          // Skip expired/aborted clip gracefully
        } finally {
          if (fetchAbortRef.current === abortCtrl) {
            fetchAbortRef.current = null;
          }
        }
      }
    } finally {
      isProcessingQueueRef.current = false;
    }
  }, [fetchClipBlob, playAudioBlobWithIndicator, resolvedRole]);

  // Watch polled voiceClips for new authorized incoming clips
  useEffect(() => {
    if (resolvedRole !== "blind" && resolvedRole !== "mute") {
      return;
    }

    const authorizedClips = serverVoiceClips.filter((item) => {
      if (!isRecord(item)) {
        return false;
      }
      const clipId = asString(item.clip_id);
      if (!clipId) {
        return false;
      }
      const targetRole = asString(item.target_role);
      const senderRole = asString(item.sender_role);
      if (resolvedRole === "blind") {
        return senderRole === "deaf" || targetRole === "blind";
      }
      if (resolvedRole === "mute") {
        return senderRole === "deaf" || senderRole === "blind" || targetRole === "mute";
      }
      return false;
    });

    if (authorizedClips.length === 0) {
      initializedRolesRef.current.add(resolvedRole);
      return;
    }

    const sorted = [...authorizedClips].sort((a, b) => {
      const ta = isRecord(a) ? (asNumber(a.created_at) ?? 0) : 0;
      const tb = isRecord(b) ? (asNumber(b.created_at) ?? 0) : 0;
      return ta - tb;
    });

    const unseen: CommsVoiceClipItem[] = [];
    sorted.forEach((clip) => {
      if (isRecord(clip)) {
        const cid = asString(clip.clip_id);
        if (cid) {
          const key = `${resolvedRole}:${cid}`;
          if (!seenClipKeysRef.current.has(key)) {
            unseen.push(clip);
          }
        }
      }
    });

    if (unseen.length === 0) {
      initializedRolesRef.current.add(resolvedRole);
      return;
    }

    const isFirstSyncForRole = !initializedRolesRef.current.has(resolvedRole);
    initializedRolesRef.current.add(resolvedRole);

    // On initial mount/role-switch with multiple historical clips, only play the newest one
    const toPlay = isFirstSyncForRole && unseen.length > 1 ? unseen.slice(-1) : unseen;
    unseen.forEach((clip) => {
      if (isRecord(clip)) {
        const cid = asString(clip.clip_id);
        if (cid) {
          seenClipKeysRef.current.add(`${resolvedRole}:${cid}`);
        }
      }
    });

    playbackQueueRef.current.push(...toPlay);
    void drainPlaybackQueue();
  }, [drainPlaybackQueue, resolvedRole, serverVoiceClips]);

  const handleManualReplayBlocked = useCallback(() => {
    if (!blockedReplayBlob || resolvedRole === "deaf" || resolvedRole === null) {
      return;
    }
    const { blob, meta } = blockedReplayBlob;
    setBlockedReplayBlob(null);
    void playAudioBlobWithIndicator(blob, meta);
  }, [blockedReplayBlob, playAudioBlobWithIndicator, resolvedRole]);

  /* ------------------------------------------------------------------------
   * 7. Deaf Quick-Chat Form Handlers (POST /api/comms/chat)
   * ------------------------------------------------------------------------ */
  const handleQuickChatSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (resolvedRole !== "deaf" || disabled || isSendingChat) {
        return;
      }

      const trimmed = chatText.trim();
      if (trimmed.length < 1 || trimmed.length > QUICK_CHAT_MAX_LENGTH) {
        setChatValidationVi(
          `Tin nhắn chỉ đạo phải từ 1 đến ${QUICK_CHAT_MAX_LENGTH} ký tự.`,
        );
        return;
      }

      setChatValidationVi(null);
      setInlineErrorVi(null);
      setIsSendingChat(true);

      try {
        if (onSendQuickChat) {
          await onSendQuickChat(trimmed);
        } else {
          const apiBase = resolveApiBaseUrl();
          const headers = buildRequestHeaders({
            "Content-Type": "application/json",
          });
          const res = await fetch(`${apiBase}/api/comms/chat`, {
            method: "POST",
            headers,
            body: JSON.stringify({ text: trimmed }),
          });
          if (!res.ok) {
            const detail = await extractHttpErrorDetailVi(
              res,
              "Không thể gửi tin nhắn chỉ đạo nhanh cho Khỉ Mù.",
            );
            throw new Error(detail);
          }
        }

        if (mountedRef.current) {
          setChatText("");
          setLastSentChatVi(trimmed);
        }
        onQuickChatSent?.(trimmed);
        await onRefreshState?.();
      } catch (err) {
        reportError(err, "Không thể gửi tin nhắn chỉ đạo nhanh.");
      } finally {
        if (mountedRef.current) {
          setIsSendingChat(false);
        }
      }
    },
    [
      buildRequestHeaders,
      chatText,
      disabled,
      isSendingChat,
      onQuickChatSent,
      onRefreshState,
      onSendQuickChat,
      reportError,
      resolvedRole,
    ],
  );

  const handleApplyChatPreset = useCallback(
    (presetText: string) => {
      if (resolvedRole !== "deaf" || disabled || isSendingChat) {
        return;
      }
      setChatValidationVi(null);
      setChatText(presetText.slice(0, QUICK_CHAT_MAX_LENGTH));
      chatInputRef.current?.focus();
    },
    [disabled, isSendingChat, resolvedRole],
  );

  const latestQuickChat = useMemo(() => {
    if (serverQuickChats.length === 0) {
      return null;
    }
    const last = serverQuickChats[serverQuickChats.length - 1];
    if (!isRecord(last)) {
      return null;
    }
    const text = asString(last.text);
    if (!text) {
      return null;
    }
    return {
      senderName: asString(last.sender_name) ?? "Khỉ Điếc",
      text,
    };
  }, [serverQuickChats]);

  /* ------------------------------------------------------------------------
   * 8. Derived UI Labels & Banner Messages
   * ------------------------------------------------------------------------ */
  const micFallbackMessageVi: string | null = useMemo(() => {
    switch (effectiveMicStatus) {
      case "insecure_http":
        return "Đang chạy qua HTTP (chưa mã hóa HTTPS) nên trình duyệt tạm tắt thu âm Micro. Cả đội vẫn chơi bình thường bằng Chat chỉ đạo nhanh (Khỉ Điếc → Khỉ Mù), Vòng Cử Chỉ, Bảng Vẽ SVG và hiệu ứng âm thanh!";
      case "unsupported":
        return "Trình duyệt hiện tại chưa hỗ trợ ghi âm bộ đàm WebM (MediaRecorder). Hãy phối hợp bình thường qua Chat chỉ đạo nhanh, Vòng Cử Chỉ và Bảng Vẽ SVG!";
      case "permission_denied":
        return "Chưa cấp quyền Micro cho trang này — bạn vẫn tiếp tục gỡ bom bình thường bằng Chat chỉ đạo nhanh (Khỉ Điếc → Khỉ Mù), Cử chỉ và Bảng vẽ SVG!";
      case "no_device":
        return "Không tìm thấy thiết bị Micro thu âm — cả đội vẫn phối hợp mượt mà qua Chat chỉ đạo nhanh, Vòng Cử Chỉ và Bảng Vẽ SVG!";
      case "ready":
      default:
        return null;
    }
  }, [effectiveMicStatus]);

  const pttChannelBadgeVi = useMemo(() => {
    if (resolvedRole === "deaf") {
      return "Khỉ Điếc → Khỉ Mù & Khỉ Câm";
    }
    if (resolvedRole === "blind") {
      return "Khỉ Mù → Khỉ Câm";
    }
    if (resolvedRole === "mute") {
      return "Khóa cứng Mic";
    }
    return "Chưa chọn ghế";
  }, [resolvedRole]);

  const pttButtonLabelVi = useMemo(() => {
    if (isMuteLocked) {
      return "KHÓA CỨNG BỘ ĐÀM (KHỈ CÂM)";
    }
    if (resolvedRole === null) {
      return "CHỌN GHẾ VAI TRÒ ĐỂ DÙNG BỘ ĐÀM";
    }
    if (isUploadingVoice) {
      return "ĐANG PHÁT SÓNG BỘ ĐÀM...";
    }
    if (isRecording) {
      const sec = (recordingElapsedMs / 1000).toFixed(1);
      return `ĐANG THU ÂM (${sec}s / 10.0s) — THẢ ĐỂ GỬI`;
    }
    if (
      effectiveMicStatus !== "ready" &&
      !onUploadVoice
    ) {
      return "BỘ ĐÀM TẠM TẮT (DÙNG CHAT / CỬ CHỈ)";
    }
    return resolvedRole === "deaf"
      ? "GIỮ ĐỂ NÓI (KHỈ MÙ & KHỈ CÂM NGHE)"
      : "GIỮ ĐỂ NÓI VỚI KHỈ CÂM";
  }, [
    effectiveMicStatus,
    isMuteLocked,
    isRecording,
    isUploadingVoice,
    onUploadVoice,
    recordingElapsedMs,
    resolvedRole,
  ]);

  const recordingProgressPct = Math.min(
    100,
    Math.round((recordingElapsedMs / PTT_MAX_DURATION_MS) * 100),
  );
  const trimmedChatLength = chatText.trim().length;

  return (
    <footer
      className={`cd-dock ${className ?? ""}`.trim()}
      aria-label="Trạm Bộ đàm Walkie-Talkie và Liên lạc nhanh"
      data-testid="comms-dock"
    >
      <style>{COMMS_DOCK_STYLES}</style>

      <div className="cd-container">
        {/* Graceful HTTP / No-Mic Fallback Banner */}
        {micFallbackMessageVi && (
          <div
            className="cd-fallback-banner"
            role="status"
            data-testid="comms-mic-fallback-banner"
          >
            <div className="cd-fallback-banner__text">
              <InfoBannerSvg size={18} />
              <span>{micFallbackMessageVi}</span>
            </div>
            {(effectiveMicStatus === "permission_denied" ||
              effectiveMicStatus === "no_device") && (
              <button
                type="button"
                className="cd-retry-mic-btn"
                onClick={handleRetryMicPermission}
              >
                Thử kết nối lại Micro
              </button>
            )}
          </div>
        )}

        {/* Inline Comms Error Strip */}
        {inlineErrorVi && (
          <div className="cd-error-strip" role="alert">
            <span>{inlineErrorVi}</span>
            <button
              type="button"
              className="cd-retry-mic-btn"
              onClick={() => setInlineErrorVi(null)}
            >
              Đóng
            </button>
          </div>
        )}

        {/* 3-Zone Responsive Dock Grid */}
        <div className="cd-grid">
          {/* ZONE 1: Push-to-Talk Walkie-Talkie */}
          <div className="cd-zone" aria-label="Bộ đàm giữ để nói">
            <div className="cd-zone-header">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <WalkieTalkieSvg size={16} />
                <span>Bộ Đàm Walkie-Talkie (0.3–10s)</span>
              </span>
              <span className="cd-channel-tag">
                {resolvedRole && <RoleMonkeyIcon role={resolvedRole} size={14} />}
                <span>{pttChannelBadgeVi}</span>
              </span>
            </div>

            <button
              ref={pttButtonRef}
              type="button"
              className={`cd-ptt-btn ${
                isRecording ? "cd-ptt-btn--recording" : ""
              } ${isMuteLocked ? "cd-ptt-btn--locked cd-ptt-btn--mute-locked" : ""}`.trim()}
              disabled={!isPttActionable}
              aria-pressed={isRecording}
              aria-label={pttButtonLabelVi}
              data-testid="ptt-walkie-button"
              onPointerDown={handlePttPointerDown}
              onPointerUp={handlePttPointerRelease}
              onPointerCancel={handlePttPointerRelease}
              onContextMenu={(e) => e.preventDefault()}
            >
              {isMuteLocked ? (
                <MicLockedSvg size={20} />
              ) : (
                <MicWaveSvg size={20} />
              )}
              <span>{pttButtonLabelVi}</span>
            </button>

            {canRoleSpeak && (
              <div className="cd-vad-row">
                <button
                  type="button"
                  className={`cd-vad-btn ${
                    handsFreeEnabled
                      ? isVadRecording
                        ? "cd-vad-btn--speaking"
                        : "cd-vad-btn--active"
                      : ""
                  }`.trim()}
                  disabled={
                    disabled ||
                    effectiveMicStatus === "insecure_http" ||
                    effectiveMicStatus === "unsupported"
                  }
                  aria-pressed={handsFreeEnabled}
                  data-testid="handsfree-vad-toggle"
                  onClick={() => void toggleHandsFreeVad()}
                >
                  <MicWaveSvg size={15} />
                  <span>
                    {!handsFreeEnabled
                      ? "Bật Mic Rảnh Tay (Tự thu khi nói)"
                      : isVadRecording
                        ? "ĐANG TỰ THU GIỌNG NÓI... (Ngừng nói tự gửi)"
                        : "MIC RẢNH TAY ĐANG BẬT — Nói tự phát (Bấm tắt)"}
                  </span>
                </button>
                {handsFreeEnabled && (
                  <div
                    className="cd-meter-track"
                    aria-label="Mức âm lượng Micro rảnh tay"
                  >
                    <div
                      className="cd-meter-fill"
                      style={{
                        width: `${Math.max(4, vadLevelPct)}%`,
                        background: isVadRecording
                          ? "#EF4444"
                          : vadLevelPct >= 18
                            ? "#4ADE80"
                            : "#64748B",
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {isRecording && (
              <div className="cd-meter-track" aria-hidden="true">
                <div
                  className="cd-meter-fill"
                  style={{
                    width: `${recordingProgressPct}%`,
                    background:
                      recordingElapsedMs < PTT_MIN_DURATION_MS
                        ? "#FACC15"
                        : "#4ADE80",
                  }}
                />
              </div>
            )}

            <div className="cd-ptt-footer">
              {isMuteLocked ? (
                <span style={{ color: "#FCA5A5" }}>
                  Khỉ Câm nghe Khỉ Điếc &amp; Khỉ Mù, ra hiệu bằng Cử chỉ / Vẽ SVG.
                </span>
              ) : canRoleSpeak ? (
                <>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <span>Giữ chuột/chạm hoặc phím</span>
                    <span className="cd-space-hint">
                      <SpaceKeyIconSvg size={13} />
                      <span>Space</span>
                    </span>
                  </span>
                  <span>
                    {pttHintVi ?? lastSentClipLabelVi ?? "Tối đa 512 KB"}
                  </span>
                </>
              ) : (
                <span>Ngồi vào ghế Khỉ Điếc hoặc Khỉ Mù để mở kênh phát.</span>
              )}
            </div>
          </div>

          {/* ZONE 2: Live 'Đang phát tiếng từ...' Playback Indicator */}
          <div className="cd-zone" aria-label="Trạng thái loa thu bộ đàm">
            <div className="cd-zone-header">
              <span>Kênh Loa Thu Bộ Đàm</span>
              <span>
                {resolvedRole === "deaf"
                  ? "Tắt loa hoàn toàn"
                  : resolvedRole === "blind"
                    ? "Nghe Khỉ Điếc"
                    : resolvedRole === "mute"
                      ? "Nghe Khỉ Điếc & Khỉ Mù"
                      : "Chờ nhận ghế"}
              </span>
            </div>

            {resolvedRole === "deaf" ? (
              <div
                className="cd-playback-box cd-playback-box--deaf"
                role="status"
                data-testid="comms-playback-deaf-muted"
              >
                <SpeakerHardMutedSvg size={20} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: "0.86rem" }}>
                    Loa bị khóa cứng (Vai Khỉ Điếc)
                  </div>
                  <div style={{ fontSize: "0.76rem", opacity: 0.9 }}>
                    Khỉ Điếc quan sát bom &amp; tín hiệu Khỉ Câm, không nhận âm thanh.
                  </div>
                </div>
              </div>
            ) : displayedPlayback ? (
              <div
                className="cd-playback-box cd-playback-box--live"
                role="status"
                aria-live="polite"
                data-testid="comms-playback-active"
              >
                <SpeakerWaveSvg size={20} />
                <EqualizerBarsSvg />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 800, color: "#4ADE80" }}>
                    Đang phát tiếng từ {displayedPlayback.senderDisplayVi}...
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "#A7F3D0" }}>
                    Tín hiệu bộ đàm trực tiếp ({Math.max(0.3, displayedPlayback.durationMs / 1000).toFixed(1)}s)
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="cd-playback-box"
                role="status"
                aria-live="polite"
                data-testid="comms-playback-idle"
              >
                <SpeakerWaveSvg size={18} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>
                    {resolvedRole === "blind"
                      ? "Đang chờ tín hiệu thoại từ Khỉ Điếc..."
                      : resolvedRole === "mute"
                        ? "Đang chờ tín hiệu thoại từ Khỉ Điếc hoặc Khỉ Mù..."
                        : "Chọn ghế Khỉ Mù hoặc Khỉ Câm để nghe bộ đàm"}
                  </div>
                  {lastHeardSummaryVi && (
                    <div style={{ fontSize: "0.75rem", color: "var(--text-muted, #94A3B8)" }}>
                      {lastHeardSummaryVi}
                    </div>
                  )}
                </div>
                {blockedReplayBlob && (
                  <button
                    type="button"
                    className="cd-retry-mic-btn"
                    onClick={handleManualReplayBlocked}
                  >
                    Phát lại ngay
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ZONE 3: Deaf Quick-Chat Input & Blind Incoming Instruction Feed */}
          <div
            className="cd-zone cd-zone--chat"
            aria-label="Chat chỉ đạo nhanh dự phòng"
          >
            {resolvedRole === "deaf" ? (
              <form
                className="cd-chat-form"
                onSubmit={handleQuickChatSubmit}
                noValidate
              >
                <div className="cd-zone-header">
                  <label htmlFor="comms-quick-chat-input">
                    Chat Chỉ Đạo Nhanh (Khỉ Điếc → Cả đội)
                  </label>
                  <span
                    style={{
                      fontFamily: "var(--font-mono, monospace)",
                      color:
                        trimmedChatLength > QUICK_CHAT_MAX_LENGTH
                          ? "#FCA5A5"
                          : "var(--text-muted, #94A3B8)",
                    }}
                  >
                    {trimmedChatLength}/{QUICK_CHAT_MAX_LENGTH}
                  </span>
                </div>

                <div className="cd-chat-input-row">
                  <input
                    ref={chatInputRef}
                    id="comms-quick-chat-input"
                    type="text"
                    className="cd-chat-input"
                    maxLength={QUICK_CHAT_MAX_LENGTH}
                    value={chatText}
                    disabled={disabled || isSendingChat}
                    placeholder="Nhập mô tả / lệnh cho Khỉ Mù & Khỉ Câm (VD: 4 dây đỏ-vàng, Cắt dây số 2)..."
                    onChange={(e) => {
                      setChatText(e.target.value);
                      if (chatValidationVi) {
                        setChatValidationVi(null);
                      }
                    }}
                    data-testid="deaf-quick-chat-input"
                  />
                  <button
                    type="submit"
                    className="cd-chat-send-btn"
                    disabled={disabled || isSendingChat || trimmedChatLength === 0}
                    data-testid="deaf-quick-chat-submit"
                  >
                    <SendBoltSvg size={16} />
                    <span>{isSendingChat ? "Đang gửi..." : "Gửi lệnh"}</span>
                  </button>
                </div>

                <div className="cd-preset-row" role="group" aria-label="Mẫu câu chỉ đạo nhanh">
                  {quickChatPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="cd-preset-chip"
                      disabled={disabled || isSendingChat}
                      onClick={() => handleApplyChatPreset(preset.textVi)}
                    >
                      {preset.labelVi}
                    </button>
                  ))}
                  {chatValidationVi && (
                    <span style={{ fontSize: "0.75rem", color: "#FCA5A5", fontWeight: 600 }}>
                      {chatValidationVi}
                    </span>
                  )}
                  {!chatValidationVi && lastSentChatVi && (
                    <span
                      style={{
                        fontSize: "0.74rem",
                        color: "var(--brand-accent, #4ADE80)",
                        marginLeft: "auto",
                      }}
                    >
                      Đã gửi: &quot;{lastSentChatVi.slice(0, 32)}
                      {lastSentChatVi.length > 32 ? "..." : ""}&quot;
                    </span>
                  )}
                </div>
              </form>
            ) : resolvedRole === "blind" || resolvedRole === "mute" ? (
              <>
                <div className="cd-zone-header">
                  <span>
                    {resolvedRole === "mute"
                      ? "Mô Tả / Lệnh Từ Khỉ Điếc (Khỉ Câm chỉ đọc)"
                      : "Lệnh Văn Bản Dự Phòng Từ Khỉ Điếc"}
                  </span>
                  <span>{serverQuickChats.length} tin nhắn</span>
                </div>
                <div
                  className={`cd-incoming-chat-box ${
                    latestQuickChat ? "cd-incoming-chat-box--has-msg" : ""
                  }`.trim()}
                  role="status"
                  aria-live="polite"
                >
                  {latestQuickChat ? (
                    <>
                      <div
                        style={{
                          fontSize: "0.75rem",
                          color: "var(--brand-primary, #FACC15)",
                          fontWeight: 700,
                        }}
                      >
                        {latestQuickChat.senderName} nhắn chỉ đạo:
                      </div>
                      <div
                        style={{
                          fontSize: "0.92rem",
                          fontWeight: 700,
                          color: "var(--text-primary, #F8FAFC)",
                        }}
                      >
                        {latestQuickChat.text}
                      </div>
                    </>
                  ) : (
                    <div
                      style={{
                        fontSize: "0.84rem",
                        color: "var(--text-muted, #94A3B8)",
                      }}
                    >
                      Chưa có tin nhắn chỉ đạo nhanh từ Khỉ Điếc.
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="cd-zone-header">
                  <label htmlFor="comms-quick-chat-input">
                    Chat Chỉ Đạo Nhanh (Khỉ Điếc → Cả đội)
                  </label>
                  <span>{isMuteLocked ? "Khóa với Khỉ Câm" : "Chỉ dành cho Khỉ Điếc"}</span>
                </div>
                <div className="cd-chat-input-row">
                  <input
                    id="comms-quick-chat-input"
                    type="text"
                    className="cd-chat-input"
                    disabled
                    value=""
                    readOnly
                    placeholder={
                      isMuteLocked
                        ? "Khỉ Câm bị khóa cứng Chat văn bản — hãy dùng Vòng Cử Chỉ & Bảng Vẽ SVG"
                        : "Ngồi ghế Khỉ Điếc để gửi tin nhắn chỉ đạo nhanh cho Khỉ Mù"
                    }
                  />
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
};

export default CommsDock;
