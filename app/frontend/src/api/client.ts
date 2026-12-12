/**
 * REST API client for BOMBANANA!
 * - Per-tab session_token isolation via window.sessionStorage (FR-01, ADR-03)
 * - Automatic X-Session-Token and optional X-Demo-Role headers
 * - Raw binary audio/webm upload (POST /api/comms/voice + X-Duration-Ms) and download (ADR-02)
 */

import type {
  AchievementsResponse,
  ChaosActionResponse,
  DrawingRequest,
  DrawingResponse,
  GestureRequest,
  GestureResponse,
  HealthResponse,
  HeartbeatResponse,
  HostConfigResponse,
  HostConfigUpdateRequest,
  HostKickRequest,
  HostKickResponse,
  HostResetResponse,
  HostStartResponse,
  HostUnlockRequest,
  HostUnlockResponse,
  ModuleActionRequest,
  ModuleActionResponse,
  QuickChatRequest,
  QuickChatResponse,
  RoomStateResponse,
  SeatClaimRequest,
  SeatClaimResponse,
  SeatReleaseResponse,
  SeatRole,
  SlapResponse,
  VoiceUploadResponse,
} from "../types/game";

export const SESSION_TOKEN_STORAGE_KEY = "bombanana.session_token";
export const DEMO_ROLE_STORAGE_KEY = "bombanana.demo_role";
export const POLL_INTERVAL_MS = 350;
export const HEARTBEAT_INTERVAL_MS = 8000;

const VALID_SEAT_ROLES: ReadonlySet<string> = new Set(["blind", "deaf", "mute"]);

let memoryFallbackSessionToken: string | null = null;
let memoryFallbackDemoRole: SeatRole | null = null;

function readSessionStorage(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage.getItem(key);
    }
  } catch {
    // Fallback to per-tab in-memory storage when sessionStorage is restricted.
  }
  return null;
}

function writeSessionStorage(key: string, value: string | null): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      if (value === null) {
        window.sessionStorage.removeItem(key);
      } else {
        window.sessionStorage.setItem(key, value);
      }
    }
  } catch {
    // Ignore storage write errors in restricted browsing contexts.
  }
}

export function isSeatRole(value: unknown): value is SeatRole {
  return typeof value === "string" && VALID_SEAT_ROLES.has(value);
}

/**
 * Read the current tab's session_token from sessionStorage.
 */
export function getSessionToken(): string | null {
  const stored = readSessionStorage(SESSION_TOKEN_STORAGE_KEY);
  if (stored && stored.trim().length > 0) {
    memoryFallbackSessionToken = stored.trim();
    return memoryFallbackSessionToken;
  }
  return memoryFallbackSessionToken;
}

/**
 * Persist or clear the current tab's session_token in sessionStorage.
 */
export function setSessionToken(token: string | null | undefined): void {
  const normalized = token && token.trim().length > 0 ? token.trim() : null;
  memoryFallbackSessionToken = normalized;
  writeSessionStorage(SESSION_TOKEN_STORAGE_KEY, normalized);
}

/**
 * Clear the current tab's session_token (e.g. when session expires or is kicked).
 */
export function clearSessionToken(): void {
  setSessionToken(null);
}

/**
 * Read the current tab's optional Host Demo perspective override (blind | deaf | mute).
 */
export function getDemoRole(): SeatRole | null {
  const stored = readSessionStorage(DEMO_ROLE_STORAGE_KEY);
  if (isSeatRole(stored)) {
    memoryFallbackDemoRole = stored;
    return stored;
  }
  return memoryFallbackDemoRole;
}

/**
 * Persist or clear the current tab's Host Demo perspective override.
 */
export function setDemoRole(role: SeatRole | null | undefined): void {
  const normalized = isSeatRole(role) ? role : null;
  memoryFallbackDemoRole = normalized;
  writeSessionStorage(DEMO_ROLE_STORAGE_KEY, normalized);
}

/**
 * Clear both session_token and demo_role for the current tab.
 */
export function clearTabSession(): void {
  clearSessionToken();
  setDemoRole(null);
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly detail: string;
  public readonly payload?: unknown;

  constructor(status: number, detail: string, payload?: unknown) {
    super(detail);
    this.name = "ApiClientError";
    this.status = status;
    this.detail = detail;
    this.payload = payload;
  }
}

export interface ApiRequestOptions {
  signal?: AbortSignal;
  sessionToken?: string | null;
  demoRole?: SeatRole | null;
  includeDemoRole?: boolean;
  headers?: Record<string, string>;
}

function buildAuthHeaders(options?: ApiRequestOptions): Record<string, string> {
  const headers: Record<string, string> = {
    ...(options?.headers ?? {}),
  };

  const token =
    options && "sessionToken" in options
      ? options.sessionToken
      : getSessionToken();
  if (token && token.trim().length > 0) {
    headers["X-Session-Token"] = token.trim();
  }

  const shouldIncludeDemo = options?.includeDemoRole !== false;
  if (shouldIncludeDemo) {
    const resolvedDemoRole =
      options && "demoRole" in options ? options.demoRole : getDemoRole();
    if (isSeatRole(resolvedDemoRole)) {
      headers["X-Demo-Role"] = resolvedDemoRole;
    }
  }

  return headers;
}

function extractErrorDetail(status: number, payload: unknown): string {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (typeof record.detail === "string" && record.detail.trim().length > 0) {
      return record.detail.trim();
    }
    if (Array.isArray(record.detail) && record.detail.length > 0) {
      const messages = record.detail
        .map((entry) => {
          if (typeof entry === "string") {
            return entry;
          }
          if (entry && typeof entry === "object" && "msg" in entry) {
            const msg = (entry as Record<string, unknown>).msg;
            return typeof msg === "string" ? msg : "";
          }
          return "";
        })
        .filter((msg) => msg.length > 0);
      if (messages.length > 0) {
        return messages.join("; ");
      }
    }
    if (typeof record.message === "string" && record.message.trim().length > 0) {
      return record.message.trim();
    }
  }

  switch (status) {
    case 400:
      return "Yêu cầu không hợp lệ (400).";
    case 401:
      return "Phiên người chơi không hợp lệ hoặc đã hết hạn (401).";
    case 403:
      return "Bạn không có quyền thực hiện thao tác này (403).";
    case 404:
      return "Không tìm thấy dữ liệu yêu cầu (404).";
    case 409:
      return "Ghế này vừa có người chơi khác chọn (409).";
    case 413:
      return "Clip bộ đàm vượt quá giới hạn dung lượng 512 KB (413).";
    case 422:
      return "Dữ liệu nhập chưa đúng định dạng yêu cầu (422).";
    default:
      return `Lỗi kết nối máy chủ (HTTP ${status}).`;
  }
}

async function parseErrorResponse(response: Response): Promise<ApiClientError> {
  const contentType = response.headers.get("content-type") ?? "";
  let payload: unknown = undefined;

  if (contentType.includes("application/json")) {
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
  } else {
    try {
      const text = await response.text();
      if (text.trim().length > 0) {
        payload = { detail: text.trim() };
      }
    } catch {
      payload = undefined;
    }
  }

  const detail = extractErrorDetail(response.status, payload);
  return new ApiClientError(response.status, detail, payload);
}

async function requestJson<T>(
  path: string,
  init: RequestInit,
  options?: ApiRequestOptions,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildAuthHeaders(options),
  };

  if (init.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiClientError(
      0,
      "Không thể kết nối tới máy chủ Bombanana. Đang tự động thử lại...",
      err,
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return (await response.json()) as T;
}

function normalizeAudioBinaryToBlob(
  audioData: Blob | ArrayBuffer | Uint8Array,
): Blob {
  if (audioData instanceof Blob) {
    return audioData.type === "audio/webm"
      ? audioData
      : new Blob([audioData], { type: "audio/webm" });
  }
  if (audioData instanceof ArrayBuffer) {
    return new Blob([audioData], { type: "audio/webm" });
  }
  const safeCopy = new Uint8Array(audioData.byteLength);
  safeCopy.set(audioData);
  return new Blob([safeCopy.buffer], { type: "audio/webm" });
}

/* --------------------------------------------------------------------------
 * Health & Room State Polling
 * -------------------------------------------------------------------------- */

export async function getHealth(
  options?: ApiRequestOptions,
): Promise<HealthResponse> {
  return requestJson<HealthResponse>(
    "/api/health",
    { method: "GET" },
    { ...options, includeDemoRole: false },
  );
}

export async function getState(
  options?: ApiRequestOptions,
): Promise<RoomStateResponse> {
  return requestJson<RoomStateResponse>("/api/state", { method: "GET" }, options);
}

export const pollRoomState = getState;

/* --------------------------------------------------------------------------
 * Lobby Seat Management & Heartbeat (FR-01, FR-02)
 * -------------------------------------------------------------------------- */

export async function claimSeat(
  payload: SeatClaimRequest,
  options?: ApiRequestOptions,
): Promise<SeatClaimResponse> {
  const res = await requestJson<SeatClaimResponse>(
    "/api/lobby/seat",
    {
      method: "POST",
      body: JSON.stringify({
        display_name: payload.display_name.trim(),
        seat: payload.seat,
      }),
    },
    { ...options, includeDemoRole: false },
  );
  if (res.session_token) {
    setSessionToken(res.session_token);
  }
  return res;
}

export async function leaveSeat(
  options?: ApiRequestOptions,
): Promise<SeatReleaseResponse> {
  const res = await requestJson<SeatReleaseResponse>(
    "/api/lobby/seat",
    { method: "DELETE" },
    { ...options, includeDemoRole: false },
  );
  if (res.session_token) {
    setSessionToken(res.session_token);
  }
  return res;
}

export async function sendHeartbeat(
  options?: ApiRequestOptions,
): Promise<HeartbeatResponse> {
  try {
    return await requestJson<HeartbeatResponse>(
      "/api/lobby/heartbeat",
      { method: "POST" },
      { ...options, includeDemoRole: false },
    );
  } catch (err) {
    if (
      err instanceof ApiClientError &&
      (err.status === 401 || err.status === 404)
    ) {
      clearSessionToken();
      setDemoRole(null);
    }
    throw err;
  }
}

export const heartbeat = sendHeartbeat;

/* --------------------------------------------------------------------------
 * Host Controls & Demo Mode (FR-03)
 * -------------------------------------------------------------------------- */

export async function unlockHost(
  pinOrPayload: string | HostUnlockRequest,
  options?: ApiRequestOptions,
): Promise<HostUnlockResponse> {
  const payload: HostUnlockRequest =
    typeof pinOrPayload === "string" ? { pin: pinOrPayload } : pinOrPayload;
  const res = await requestJson<HostUnlockResponse>(
    "/api/host/unlock",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    { ...options, includeDemoRole: false },
  );
  if (res.session_token) {
    setSessionToken(res.session_token);
  }
  return res;
}

export async function updateHostConfig(
  payload: HostConfigUpdateRequest,
  options?: ApiRequestOptions,
): Promise<HostConfigResponse> {
  const res = await requestJson<HostConfigResponse>(
    "/api/host/config",
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
    { ...options, includeDemoRole: false },
  );
  if (payload.demo_mode === false || !res.room.demo_mode) {
    setDemoRole(null);
  }
  return res;
}

export async function startMatch(
  options?: ApiRequestOptions,
): Promise<HostStartResponse> {
  return requestJson<HostStartResponse>(
    "/api/host/start",
    { method: "POST" },
    { ...options, includeDemoRole: false },
  );
}

export async function resetRoom(
  options?: ApiRequestOptions,
): Promise<HostResetResponse> {
  return requestJson<HostResetResponse>(
    "/api/host/reset",
    { method: "POST" },
    { ...options, includeDemoRole: false },
  );
}

export async function kickSeat(
  seatOrPayload: SeatRole | HostKickRequest,
  options?: ApiRequestOptions,
): Promise<HostKickResponse> {
  const payload: HostKickRequest =
    typeof seatOrPayload === "string" ? { seat: seatOrPayload } : seatOrPayload;
  return requestJson<HostKickResponse>(
    "/api/host/kick",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    { ...options, includeDemoRole: false },
  );
}

/* --------------------------------------------------------------------------
 * Bomb Defusal Modules, Chaos Hazards & Achievements
 * -------------------------------------------------------------------------- */

export async function executeModuleAction(
  moduleId: string,
  payload: ModuleActionRequest,
  options?: ApiRequestOptions,
): Promise<ModuleActionResponse> {
  const encodedId = encodeURIComponent(moduleId);
  return requestJson<ModuleActionResponse>(
    `/api/game/modules/${encodedId}/action`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options,
  );
}

export async function flipBlackoutBreaker(
  options?: ApiRequestOptions,
): Promise<ChaosActionResponse> {
  return requestJson<ChaosActionResponse>(
    "/api/game/chaos/blackout/breaker",
    { method: "POST" },
    options,
  );
}

export async function ventOverheat(
  options?: ApiRequestOptions,
): Promise<ChaosActionResponse> {
  return requestJson<ChaosActionResponse>(
    "/api/game/chaos/overheat/vent",
    { method: "POST" },
    options,
  );
}

export async function getAchievements(
  options?: ApiRequestOptions,
): Promise<AchievementsResponse> {
  return requestJson<AchievementsResponse>(
    "/api/achievements",
    { method: "GET" },
    { ...options, includeDemoRole: false },
  );
}

/* --------------------------------------------------------------------------
 * Asymmetric Comms: Binary Walkie-Talkie (audio/webm), Chat, Gesture, SVG, Slap
 * -------------------------------------------------------------------------- */

/**
 * Upload a raw audio/webm push-to-talk clip (POST /api/comms/voice).
 * Enforces Content-Type: audio/webm and integer X-Duration-Ms header (300..10000ms).
 */
export async function uploadVoiceClip(
  audioData: Blob | ArrayBuffer | Uint8Array,
  durationMs: number,
  options?: ApiRequestOptions,
): Promise<VoiceUploadResponse> {
  const clampedDuration = Math.max(300, Math.min(10000, Math.round(durationMs)));
  const binaryBlob = normalizeAudioBinaryToBlob(audioData);

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...buildAuthHeaders(options),
    "Content-Type": "audio/webm",
    "X-Duration-Ms": String(clampedDuration),
  };

  let response: Response;
  try {
    response = await fetch("/api/comms/voice", {
      method: "POST",
      headers,
      body: binaryBlob,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiClientError(
      0,
      "Không thể gửi clip bộ đàm tới máy chủ.",
      err,
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  return (await response.json()) as VoiceUploadResponse;
}

/**
 * Download raw audio/webm binary clip for authorized recipient (GET /api/comms/voice/{clip_id}).
 * Sends X-Session-Token and optional X-Demo-Role headers (Deaf always receives 403).
 */
export async function downloadVoiceClip(
  clipId: string,
  options?: ApiRequestOptions,
): Promise<Blob> {
  const encodedId = encodeURIComponent(clipId);
  const headers: Record<string, string> = {
    Accept: "audio/webm, application/octet-stream;q=0.9, */*;q=0.8",
    ...buildAuthHeaders(options),
  };

  let response: Response;
  try {
    response = await fetch(`/api/comms/voice/${encodedId}`, {
      method: "GET",
      headers,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiClientError(
      0,
      "Không thể tải clip bộ đàm từ máy chủ.",
      err,
    );
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const buffer = await response.arrayBuffer();
  return new Blob([buffer], { type: "audio/webm" });
}

/**
 * Convenience helper returning raw ArrayBuffer for Web Audio API decodeAudioData.
 */
export async function downloadVoiceClipBuffer(
  clipId: string,
  options?: ApiRequestOptions,
): Promise<ArrayBuffer> {
  const blob = await downloadVoiceClip(clipId, options);
  return blob.arrayBuffer();
}

export async function sendQuickChat(
  textOrPayload: string | QuickChatRequest,
  options?: ApiRequestOptions,
): Promise<QuickChatResponse> {
  const payload: QuickChatRequest =
    typeof textOrPayload === "string"
      ? { text: textOrPayload.trim() }
      : { text: textOrPayload.text.trim() };
  return requestJson<QuickChatResponse>(
    "/api/comms/chat",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options,
  );
}

export async function sendGesture(
  payload: GestureRequest,
  options?: ApiRequestOptions,
): Promise<GestureResponse> {
  return requestJson<GestureResponse>(
    "/api/comms/gesture",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options,
  );
}

export async function updateDrawing(
  payload: DrawingRequest,
  options?: ApiRequestOptions,
): Promise<DrawingResponse> {
  return requestJson<DrawingResponse>(
    "/api/comms/drawing",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    options,
  );
}

export async function addDrawingStroke(
  points: number[][],
  color = "#FACC15",
  options?: ApiRequestOptions,
): Promise<DrawingResponse> {
  return updateDrawing(
    {
      action: "add_stroke",
      color,
      points,
    },
    options,
  );
}

export async function clearDrawing(
  options?: ApiRequestOptions,
): Promise<DrawingResponse> {
  return updateDrawing({ action: "clear" }, options);
}

export async function sendSlap(
  options?: ApiRequestOptions,
): Promise<SlapResponse> {
  return requestJson<SlapResponse>(
    "/api/comms/slap",
    { method: "POST" },
    options,
  );
}

export const apiClient = {
  getSessionToken,
  setSessionToken,
  clearSessionToken,
  getDemoRole,
  setDemoRole,
  clearTabSession,
  getHealth,
  getState,
  pollRoomState,
  claimSeat,
  leaveSeat,
  sendHeartbeat,
  heartbeat,
  unlockHost,
  updateHostConfig,
  startMatch,
  resetRoom,
  kickSeat,
  executeModuleAction,
  flipBlackoutBreaker,
  ventOverheat,
  getAchievements,
  uploadVoiceClip,
  downloadVoiceClip,
  downloadVoiceClipBuffer,
  sendQuickChat,
  sendGesture,
  updateDrawing,
  addDrawingStroke,
  clearDrawing,
  sendSlap,
} as const;

export default apiClient;
