/**
 * Asymmetric Push-to-Talk Walkie-Talkie Engine & React Hook for BOMBANANA! (FR-05, ADR-02)
 * - Wraps MediaRecorder (audio/webm, 0.3s - 10s, <= 512 KB) for hold-to-talk via pointer/touch
 *   and Spacebar (automatically suppressed when typing in inputs/textareas/contenteditable).
 * - Auto-plays newly polled voice clips for authorized recipients (blind & mute; never deaf)
 *   with live Vietnamese indicator "Đang phát tiếng từ...".
 * - Surfaces a gentle Vietnamese fallback notice when HTTPS / MediaRecorder / Mic permission
 *   is unavailable while keeping fallback Quick Chat, Gestures, SVG Drawing, and SFX playable.
 */

import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiClientError,
  downloadVoiceClip,
  uploadVoiceClip,
  type ApiRequestOptions,
} from "../api/client";
import {
  ROLE_META_VI,
  type RoleViewType,
  type SeatRole,
  type VoiceSenderRole,
  type VoiceTargetRole,
  type VoiceUploadResponse,
} from "../types/game";

export type VoiceClipMeta = VoiceUploadResponse["clip"];

export const WALKIE_MIME_TYPE = "audio/webm";
export const WALKIE_MIN_DURATION_MS = 300;
export const WALKIE_MAX_DURATION_MS = 10000;
export const WALKIE_MAX_BYTES = 512 * 1024; // 524,288 bytes (512 KB)
export const WALKIE_TARGET_BITRATE_BPS = 24000;

const INITIAL_CLIP_FRESHNESS_WINDOW_SEC = 20;
const HINT_AUTO_CLEAR_MS = 4200;

export type WalkieStatus = "idle" | "requesting_mic" | "recording" | "uploading";

export type WalkieHoldSource = "pointer" | "keyboard";

export type WalkieFallbackReason =
  | "insecure_context"
  | "unsupported_browser"
  | "permission_denied"
  | "no_device"
  | "device_error"
  | null;

export interface WalkieAvailability {
  supported: boolean;
  secureContext: boolean;
  fallbackReason: WalkieFallbackReason;
  fallbackNoticeVi: string | null;
}

export interface WalkiePttButtonProps {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: React.PointerEvent<HTMLElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
}

export interface UseWalkieTalkieOptions {
  effectiveRole: SeatRole | RoleViewType | null | undefined;
  voiceClips?: ReadonlyArray<VoiceClipMeta>;
  matchId?: string | null;
  serverTime?: number | null;
  sessionToken?: string | null;
  demoRole?: SeatRole | null;
  audioMuted?: boolean;
  enableSpacebar?: boolean;
  disabled?: boolean;
  onClipUploaded?: (clip: VoiceClipMeta) => void;
  onError?: (messageVi: string) => void;
}

export interface UseWalkieTalkieResult {
  status: WalkieStatus;
  isRecording: boolean;
  isRequestingMic: boolean;
  isUploading: boolean;
  holdSource: WalkieHoldSource | null;
  recordingDurationMs: number;
  minDurationMs: number;
  maxDurationMs: number;
  maxBytes: number;
  canSpeak: boolean;
  canListen: boolean;
  isMicLockedForRole: boolean;
  targetRoleLabelVi: string;
  availability: WalkieAvailability;
  fallbackNotice: string | null;
  transientHint: string | null;
  clearTransientHint: () => void;
  playingClip: VoiceClipMeta | null;
  playingBannerText: string | null;
  queuedCount: number;
  startHoldToTalk: (source?: WalkieHoldSource) => Promise<void>;
  stopHoldToTalk: () => Promise<void>;
  cancelHoldToTalk: () => void;
  stopPlayback: () => void;
  pttButtonProps: WalkiePttButtonProps;
}

type WebkitAudioWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

/**
 * Only Khỉ Điếc (deaf -> blind) and Khỉ Mù (blind -> mute) may transmit voice.
 * Khỉ Câm (mute) has the microphone permanently locked (FR-05).
 */
export function canRoleTransmitVoice(
  role: SeatRole | RoleViewType | null | undefined,
): role is VoiceSenderRole {
  return role === "deaf" || role === "blind";
}

/**
 * Only Khỉ Mù (receives from deaf) and Khỉ Câm (receives from blind) may hear voice clips.
 * Khỉ Điếc (deaf) is permanently deafened and never fetches or plays voice clips.
 */
export function canRoleReceiveVoice(
  role: SeatRole | RoleViewType | null | undefined,
): role is VoiceTargetRole {
  return role === "blind" || role === "mute";
}

export function canRoleHearVoiceClip(
  clip: { sender_role?: string; target_role?: string },
  role: SeatRole | RoleViewType | null | undefined,
): boolean {
  if (role === "blind") {
    return clip.target_role === "blind" || clip.sender_role === "deaf";
  }
  if (role === "mute") {
    return (
      clip.sender_role === "deaf" ||
      clip.sender_role === "blind" ||
      clip.target_role === "mute"
    );
  }
  return false;
}

export function getVoiceSenderRoleLabelVi(role: VoiceSenderRole): string {
  return ROLE_META_VI[role]?.name ?? (role === "deaf" ? "Khỉ Điếc" : "Khỉ Mù");
}

export function getVoiceTargetRoleLabelVi(
  senderRole: SeatRole | RoleViewType | null | undefined,
): string {
  if (senderRole === "deaf") {
    return "Khỉ Mù & Khỉ Câm";
  }
  if (senderRole === "blind") {
    return ROLE_META_VI.mute?.name ?? "Khỉ Câm";
  }
  return "";
}

/**
 * Format the Vietnamese playback indicator required by FR-05 ("Đang phát tiếng từ...").
 */
export function formatVoicePlayingBannerVi(clip: VoiceClipMeta): string {
  const roleLabel = getVoiceSenderRoleLabelVi(clip.sender_role);
  const trimmedName = clip.sender_name?.trim() ?? "";
  const speaker =
    trimmedName.length > 0 && trimmedName !== roleLabel
      ? `${trimmedName} (${roleLabel})`
      : roleLabel;
  return `Đang phát tiếng từ ${speaker}...`;
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".localhost")
  );
}

/**
 * Check whether HTTPS / SecureContext, navigator.mediaDevices.getUserMedia, and MediaRecorder
 * are available, returning a gentle Vietnamese fallback message when unavailable.
 */
export function detectWalkieAvailability(): WalkieAvailability {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      supported: false,
      secureContext: false,
      fallbackReason: "unsupported_browser",
      fallbackNoticeVi:
        "Môi trường hiện tại không hỗ trợ Micro bộ đàm. Bạn vẫn chơi bình thường qua Chat chỉ đạo nhanh và Cử chỉ.",
    };
  }

  const protocol = window.location?.protocol ?? "";
  const hostname = window.location?.hostname ?? "";
  const isInsecureHttp =
    window.isSecureContext === false ||
    (protocol === "http:" && !isLoopbackHost(hostname));

  if (isInsecureHttp) {
    return {
      supported: false,
      secureContext: false,
      fallbackReason: "insecure_context",
      fallbackNoticeVi:
        "Đang kết nối qua HTTP (chưa có HTTPS) nên Micro bộ đàm tạm tắt. Bạn vẫn chơi bình thường bằng Chat chỉ đạo nhanh, Cử chỉ, Bảng vẽ và Âm thanh hiệu ứng.",
    };
  }

  const hasGetUserMedia =
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === "function";
  const hasMediaRecorder = typeof MediaRecorder !== "undefined";

  if (!hasGetUserMedia || !hasMediaRecorder) {
    return {
      supported: false,
      secureContext: true,
      fallbackReason: "unsupported_browser",
      fallbackNoticeVi:
        "Trình duyệt chưa hỗ trợ ghi âm bộ đàm (MediaRecorder audio/webm). Bạn vẫn chơi bình thường bằng Chat chỉ đạo nhanh, Cử chỉ và Âm thanh hiệu ứng.",
    };
  }

  return {
    supported: true,
    secureContext: true,
    fallbackReason: null,
    fallbackNoticeVi: null,
  };
}

export function mapMicErrorToVietnamese(error: unknown): {
  reason: Exclude<WalkieFallbackReason, null>;
  noticeVi: string;
} {
  const errName =
    error instanceof DOMException
      ? error.name
      : error && typeof error === "object" && "name" in error
        ? String((error as { name?: unknown }).name ?? "")
        : "";

  if (
    errName === "NotAllowedError" ||
    errName === "PermissionDeniedError" ||
    errName === "SecurityError"
  ) {
    return {
      reason: "permission_denied",
      noticeVi:
        "Chưa cấp quyền Micro cho trình duyệt. Bạn có thể bật quyền Mic hoặc tiếp tục chơi bình thường qua Chat chỉ đạo nhanh, Cử chỉ và Bảng vẽ.",
    };
  }

  if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
    return {
      reason: "no_device",
      noticeVi:
        "Không tìm thấy thiết bị Micro. Bạn vẫn chơi bình thường qua Chat chỉ đạo nhanh, Cử chỉ, Bảng vẽ và Âm thanh hiệu ứng.",
    };
  }

  return {
    reason: "device_error",
    noticeVi:
      "Không thể kích hoạt Micro lúc này. Bạn vẫn chơi bình thường qua Chat chỉ đạo nhanh, Cử chỉ và Bảng vẽ.",
  };
}

function pickSupportedWebmMimeType(): string | undefined {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return undefined;
  }
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
  ];
  for (const candidate of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore unsupported mime check errors.
    }
  }
  return undefined;
}

/**
 * Detect whether keyboard focus is inside a text input / form field / editable area
 * so pressing Spacebar types spaces normally instead of triggering Push-to-Talk.
 */
export function isEditableTypingElement(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") {
    return false;
  }
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tag = target.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }

  const role = (target.getAttribute("role") ?? "").toLowerCase();
  if (role === "textbox" || role === "searchbox" || role === "combobox") {
    return true;
  }

  return Boolean(
    target.closest(
      "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']",
    ),
  );
}

function buildApiOptions(
  sessionToken?: string | null,
  demoRole?: SeatRole | null,
  signal?: AbortSignal,
): ApiRequestOptions {
  const opts: ApiRequestOptions = {};
  if (signal) {
    opts.signal = signal;
  }
  if (sessionToken !== undefined) {
    opts.sessionToken = sessionToken;
  }
  if (demoRole !== undefined) {
    opts.demoRole = demoRole;
  }
  return opts;
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function playAudioBlob(
  blob: Blob,
  fallbackDurationMs: number,
  signal: AbortSignal,
): Promise<void> {
  const safetyTimeoutMs = Math.max(1500, fallbackDurationMs + 2500);

  // Primary playback via HTMLAudioElement + Object URL
  if (typeof Audio !== "undefined" && typeof URL?.createObjectURL === "function") {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const playedOk = await new Promise<boolean>((resolve) => {
        if (signal.aborted) {
          resolve(true);
          return;
        }

        const audio = new Audio(objectUrl);
        audio.preload = "auto";
        let settled = false;

        const finish = (ok: boolean) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(safetyTimer);
          signal.removeEventListener("abort", handleAbort);
          audio.onended = null;
          audio.onerror = null;
          try {
            audio.pause();
            audio.removeAttribute("src");
          } catch {
            // Ignore cleanup errors.
          }
          resolve(ok);
        };

        const handleAbort = () => finish(true);
        const safetyTimer = setTimeout(() => finish(true), safetyTimeoutMs);

        signal.addEventListener("abort", handleAbort, { once: true });
        audio.onended = () => finish(true);
        audio.onerror = () => finish(false);

        const playPromise = audio.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => finish(false));
        }
      });

      if (playedOk || signal.aborted) {
        return;
      }
    } finally {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors.
      }
    }
  }

  if (signal.aborted) {
    return;
  }

  // Secondary fallback via Web Audio API decodeAudioData
  const AudioCtor =
    typeof window !== "undefined"
      ? window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext
      : undefined;

  if (typeof AudioCtor === "function") {
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioCtor();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const rawBuffer = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
      await new Promise<void>((resolve) => {
        if (!ctx || signal.aborted) {
          resolve();
          return;
        }
        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.connect(ctx.destination);
        const timer = setTimeout(resolve, safetyTimeoutMs);
        const onAbort = () => {
          clearTimeout(timer);
          try {
            source.stop();
          } catch {
            // Ignore stop error.
          }
          resolve();
        };
        signal.addEventListener("abort", onAbort, { once: true });
        source.onended = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        source.start(0);
      });
      return;
    } catch {
      // Fall through to visual-only indicator duration if browser autoplay is locked.
    } finally {
      if (ctx) {
        void ctx.close().catch(() => {});
      }
    }
  }

  // Keep the "Đang phát tiếng từ..." banner readable even if autoplay was blocked
  await waitMs(Math.min(3500, Math.max(1200, fallbackDurationMs)), signal);
}

/**
 * Full Push-to-Talk & Auto-Playback Walkie-Talkie hook.
 */
export function useWalkieTalkie(
  options: UseWalkieTalkieOptions,
): UseWalkieTalkieResult {
  const {
    effectiveRole,
    voiceClips = [],
    matchId = null,
    serverTime = null,
    sessionToken,
    demoRole,
    audioMuted = false,
    enableSpacebar = true,
    disabled = false,
    onClipUploaded,
    onError,
  } = options;

  const baseAvailability = useMemo(() => detectWalkieAvailability(), []);
  const [runtimeMicFailure, setRuntimeMicFailure] = useState<{
    reason: Exclude<WalkieFallbackReason, null>;
    noticeVi: string;
  } | null>(null);

  const [status, setStatus] = useState<WalkieStatus>("idle");
  const [holdSource, setHoldSource] = useState<WalkieHoldSource | null>(null);
  const [recordingDurationMs, setRecordingDurationMs] = useState(0);
  const [transientHint, setTransientHint] = useState<string | null>(null);
  const [playingClip, setPlayingClip] = useState<VoiceClipMeta | null>(null);
  const [queuedCount, setQueuedCount] = useState(0);

  const canSpeak = canRoleTransmitVoice(effectiveRole) && !disabled;
  const canListen = canRoleReceiveVoice(effectiveRole);
  const isMicLockedForRole = effectiveRole === "mute";
  const targetRoleLabelVi = getVoiceTargetRoleLabelVi(effectiveRole);

  // Mutable refs avoiding stale closures in async MediaRecorder & playback callbacks
  const effectiveRoleRef = useRef(effectiveRole);
  effectiveRoleRef.current = effectiveRole;
  const canSpeakRef = useRef(canSpeak);
  canSpeakRef.current = canSpeak;
  const audioMutedRef = useRef(audioMuted);
  audioMutedRef.current = audioMuted;
  const sessionTokenRef = useRef(sessionToken);
  sessionTokenRef.current = sessionToken;
  const demoRoleRef = useRef(demoRole);
  demoRoleRef.current = demoRole;
  const onClipUploadedRef = useRef(onClipUploaded);
  onClipUploadedRef.current = onClipUploaded;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const mountedRef = useRef(true);
  const isHoldingRef = useRef(false);
  const holdSourceRef = useRef<WalkieHoldSource | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordStartedAtMsRef = useRef<number>(0);
  const discardCurrentRecordingRef = useRef(false);
  const durationTickerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const maxDurationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Playback queue state
  const playedClipIdsRef = useRef<Set<string>>(new Set());
  const hydratedMatchKeyRef = useRef<string | null>(null);
  const playbackQueueRef = useRef<VoiceClipMeta[]>([]);
  const isProcessingQueueRef = useRef(false);
  const playbackAbortRef = useRef<AbortController | null>(null);

  const showTransientHint = useCallback((messageVi: string | null) => {
    if (hintClearTimerRef.current) {
      clearTimeout(hintClearTimerRef.current);
      hintClearTimerRef.current = null;
    }
    if (!mountedRef.current) {
      return;
    }
    setTransientHint(messageVi);
    if (messageVi) {
      hintClearTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setTransientHint(null);
        }
      }, HINT_AUTO_CLEAR_MS);
    }
  }, []);

  const clearTransientHint = useCallback(() => {
    showTransientHint(null);
  }, [showTransientHint]);

  const clearRecordingTimers = useCallback(() => {
    if (durationTickerRef.current) {
      clearInterval(durationTickerRef.current);
      durationTickerRef.current = null;
    }
    if (maxDurationTimerRef.current) {
      clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
  }, []);

  const releaseMediaStream = useCallback(() => {
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors.
        }
      }
    }
  }, []);

  // Proactively check Microphone Permissions API if available (non-blocking)
  useEffect(() => {
    if (!baseAvailability.supported || typeof navigator === "undefined") {
      return;
    }
    let cancelled = false;
    let permissionStatus: PermissionStatus | null = null;

    const syncPermState = () => {
      if (cancelled || !permissionStatus) {
        return;
      }
      if (permissionStatus.state === "denied") {
        setRuntimeMicFailure({
          reason: "permission_denied",
          noticeVi:
            "Quyền Micro đang bị chặn trên trình duyệt. Bạn có thể mở khóa quyền Mic hoặc tiếp tục chơi qua Chat chỉ đạo nhanh, Cử chỉ và Bảng vẽ.",
        });
      } else if (permissionStatus.state === "granted") {
        setRuntimeMicFailure((prev) =>
          prev?.reason === "permission_denied" ? null : prev,
        );
      }
    };

    if (navigator.permissions && typeof navigator.permissions.query === "function") {
      navigator.permissions
        .query({ name: "microphone" as PermissionName })
        .then((statusObj) => {
          if (cancelled) {
            return;
          }
          permissionStatus = statusObj;
          syncPermState();
          permissionStatus.onchange = syncPermState;
        })
        .catch(() => {
          // Permissions query for microphone is optional across browsers.
        });
    }

    return () => {
      cancelled = true;
      if (permissionStatus) {
        permissionStatus.onchange = null;
      }
    };
  }, [baseAvailability.supported]);

  const acquireMediaStream = useCallback(async (): Promise<MediaStream | null> => {
    const existing = mediaStreamRef.current;
    if (
      existing &&
      existing.active &&
      existing.getAudioTracks().some((t) => t.readyState === "live")
    ) {
      return existing;
    }
    releaseMediaStream();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (!mountedRef.current) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        return null;
      }
      mediaStreamRef.current = stream;
      setRuntimeMicFailure(null);
      return stream;
    } catch (err) {
      const mapped = mapMicErrorToVietnamese(err);
      if (mountedRef.current) {
        setRuntimeMicFailure(mapped);
      }
      return null;
    }
  }, [releaseMediaStream]);

  const stopHoldToTalk = useCallback(async (): Promise<void> => {
    isHoldingRef.current = false;
    holdSourceRef.current = null;
    if (mountedRef.current) {
      setHoldSource(null);
    }
    clearRecordingTimers();

    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.stop();
      } catch {
        recorderRef.current = null;
        if (mountedRef.current) {
          setStatus("idle");
          setRecordingDurationMs(0);
        }
      }
    } else if (mountedRef.current && status === "requesting_mic") {
      setStatus("idle");
      setRecordingDurationMs(0);
    }
  }, [clearRecordingTimers, status]);

  const cancelHoldToTalk = useCallback((): void => {
    discardCurrentRecordingRef.current = true;
    void stopHoldToTalk();
  }, [stopHoldToTalk]);

  const startHoldToTalk = useCallback(
    async (source: WalkieHoldSource = "pointer"): Promise<void> => {
      if (
        !canSpeakRef.current ||
        isHoldingRef.current ||
        recorderRef.current !== null
      ) {
        return;
      }

      if (!baseAvailability.supported) {
        if (baseAvailability.fallbackNoticeVi) {
          showTransientHint(baseAvailability.fallbackNoticeVi);
        }
        return;
      }

      clearTransientHint();
      discardCurrentRecordingRef.current = false;
      isHoldingRef.current = true;
      holdSourceRef.current = source;
      setHoldSource(source);
      setStatus("requesting_mic");
      setRecordingDurationMs(0);

      const stream = await acquireMediaStream();
      if (!stream) {
        isHoldingRef.current = false;
        holdSourceRef.current = null;
        if (mountedRef.current) {
          setHoldSource(null);
          setStatus("idle");
        }
        return;
      }

      // User already released the button/Spacebar while permission prompt was open
      if (!isHoldingRef.current || !canSpeakRef.current || !mountedRef.current) {
        isHoldingRef.current = false;
        holdSourceRef.current = null;
        if (mountedRef.current) {
          setHoldSource(null);
          setStatus("idle");
        }
        return;
      }

      const preferredMime = pickSupportedWebmMimeType();
      let recorder: MediaRecorder;
      try {
        const recOpts: MediaRecorderOptions = {
          audioBitsPerSecond: WALKIE_TARGET_BITRATE_BPS,
        };
        if (preferredMime) {
          recOpts.mimeType = preferredMime;
        }
        recorder = new MediaRecorder(stream, recOpts);
      } catch {
        try {
          recorder = preferredMime
            ? new MediaRecorder(stream, { mimeType: preferredMime })
            : new MediaRecorder(stream);
        } catch (err) {
          const mapped = mapMicErrorToVietnamese(err);
          isHoldingRef.current = false;
          holdSourceRef.current = null;
          setHoldSource(null);
          setRuntimeMicFailure(mapped);
          setStatus("idle");
          return;
        }
      }

      const chunks: Blob[] = [];
      let accumulatedBytes = 0;
      let exceededSizeLimit = false;

      const startedAtMs =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      recordStartedAtMsRef.current = startedAtMs;
      recorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (!event.data || event.data.size <= 0) {
          return;
        }
        if (accumulatedBytes + event.data.size > WALKIE_MAX_BYTES) {
          exceededSizeLimit = true;
          if (recorder.state !== "inactive") {
            isHoldingRef.current = false;
            holdSourceRef.current = null;
            clearRecordingTimers();
            try {
              recorder.stop();
            } catch {
              // Ignore stop error.
            }
          }
          return;
        }
        chunks.push(event.data);
        accumulatedBytes += event.data.size;
      };

      recorder.onerror = () => {
        discardCurrentRecordingRef.current = true;
        void stopHoldToTalk();
        showTransientHint("Ghi âm bộ đàm bị gián đoạn, vui lòng thử lại.");
      };

      recorder.onstop = async () => {
        clearRecordingTimers();
        recorderRef.current = null;
        isHoldingRef.current = false;
        holdSourceRef.current = null;

        const endedAtMs =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        const rawDurationMs = Math.round(
          Math.max(0, endedAtMs - recordStartedAtMsRef.current),
        );

        if (mountedRef.current) {
          setHoldSource(null);
          setRecordingDurationMs(0);
        }

        if (
          discardCurrentRecordingRef.current ||
          !mountedRef.current ||
          !canRoleTransmitVoice(effectiveRoleRef.current)
        ) {
          if (mountedRef.current) {
            setStatus("idle");
          }
          return;
        }

        if (rawDurationMs < WALKIE_MIN_DURATION_MS) {
          if (mountedRef.current) {
            setStatus("idle");
          }
          showTransientHint(
            "Giữ nút bộ đàm tối thiểu 0.3 giây để gửi tin nhắn thoại.",
          );
          return;
        }

        const clipBlob = new Blob(chunks, { type: WALKIE_MIME_TYPE });
        if (clipBlob.size <= 0) {
          if (mountedRef.current) {
            setStatus("idle");
          }
          showTransientHint(
            exceededSizeLimit
              ? "Clip thoại vượt quá giới hạn 512 KB, vui lòng nói ngắn gọn hơn."
              : "Không thu được âm thanh từ Micro, vui lòng thử lại.",
          );
          return;
        }

        if (clipBlob.size > WALKIE_MAX_BYTES) {
          if (mountedRef.current) {
            setStatus("idle");
          }
          showTransientHint(
            "Clip thoại vượt quá giới hạn 512 KB, vui lòng nói ngắn gọn hơn.",
          );
          return;
        }

        const clampedDurationMs = Math.max(
          WALKIE_MIN_DURATION_MS,
          Math.min(WALKIE_MAX_DURATION_MS, rawDurationMs),
        );

        if (mountedRef.current) {
          setStatus("uploading");
        }

        try {
          const response = await uploadVoiceClip(
            clipBlob,
            clampedDurationMs,
            buildApiOptions(sessionTokenRef.current, demoRoleRef.current),
          );
          if (mountedRef.current && exceededSizeLimit) {
            showTransientHint(
              "Đã tự động cắt và gửi clip ở ngưỡng tối đa 512 KB.",
            );
          }
          onClipUploadedRef.current?.(response.clip);
        } catch (err) {
          const errMsg =
            err instanceof ApiClientError
              ? err.detail
              : "Không thể gửi clip bộ đàm tới máy chủ.";
          showTransientHint(errMsg);
          onErrorRef.current?.(errMsg);
        } finally {
          if (mountedRef.current) {
            setStatus("idle");
          }
        }
      };

      try {
        recorder.start(200);
      } catch (err) {
        recorderRef.current = null;
        isHoldingRef.current = false;
        holdSourceRef.current = null;
        setHoldSource(null);
        setStatus("idle");
        setRuntimeMicFailure(mapMicErrorToVietnamese(err));
        return;
      }

      setStatus("recording");

      durationTickerRef.current = setInterval(() => {
        if (!mountedRef.current) {
          return;
        }
        const nowMs =
          typeof performance !== "undefined" ? performance.now() : Date.now();
        const elapsed = Math.min(
          WALKIE_MAX_DURATION_MS,
          Math.round(Math.max(0, nowMs - recordStartedAtMsRef.current)),
        );
        setRecordingDurationMs(elapsed);
      }, 60);

      // Auto-stop slightly before 10.0s ceiling so duration stays within 300..10000ms
      maxDurationTimerRef.current = setTimeout(() => {
        void stopHoldToTalk();
      }, WALKIE_MAX_DURATION_MS - 60);
    },
    [
      acquireMediaStream,
      baseAvailability,
      clearRecordingTimers,
      clearTransientHint,
      showTransientHint,
      stopHoldToTalk,
    ],
  );

  // Cancel active recording and release mic tracks if role loses transmit permission (e.g. switches to mute)
  useEffect(() => {
    if (!canSpeak) {
      if (isHoldingRef.current || recorderRef.current) {
        cancelHoldToTalk();
      }
      if (!canRoleTransmitVoice(effectiveRole)) {
        releaseMediaStream();
      }
    }
  }, [canSpeak, cancelHoldToTalk, effectiveRole, releaseMediaStream]);

  // Global pointerup / blur safety release so pointer hold-to-talk can never get stuck
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleGlobalPointerEnd = () => {
      if (isHoldingRef.current && holdSourceRef.current === "pointer") {
        void stopHoldToTalk();
      }
    };
    const handleWindowBlur = () => {
      if (isHoldingRef.current) {
        void stopHoldToTalk();
      }
    };
    const handleVisibilityChange = () => {
      if (document.hidden && isHoldingRef.current) {
        void stopHoldToTalk();
      }
    };

    window.addEventListener("pointerup", handleGlobalPointerEnd);
    window.addEventListener("pointercancel", handleGlobalPointerEnd);
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("pointerup", handleGlobalPointerEnd);
      window.removeEventListener("pointercancel", handleGlobalPointerEnd);
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [stopHoldToTalk]);

  // Spacebar hold-to-talk listener (suppressed when typing inside input/textarea/select/contenteditable)
  useEffect(() => {
    if (typeof window === "undefined" || !enableSpacebar) {
      return;
    }

    const isSpaceKey = (event: KeyboardEvent): boolean =>
      event.code === "Space" || event.key === " ";

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isSpaceKey(event)) {
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey) {
        return;
      }
      if (
        isEditableTypingElement(event.target) ||
        isEditableTypingElement(document.activeElement)
      ) {
        return;
      }
      if (!canSpeakRef.current) {
        return;
      }

      if (event.repeat) {
        if (isHoldingRef.current && holdSourceRef.current === "keyboard") {
          event.preventDefault();
        }
        return;
      }

      event.preventDefault();
      void startHoldToTalk("keyboard");
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (!isSpaceKey(event)) {
        return;
      }
      if (isHoldingRef.current && holdSourceRef.current === "keyboard") {
        event.preventDefault();
        void stopHoldToTalk();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [enableSpacebar, startHoldToTalk, stopHoldToTalk]);

  /* ------------------------------------------------------------------------
   * Authorized Recipient Auto-Playback Queue ("Đang phát tiếng từ...")
   * ------------------------------------------------------------------------ */
  const stopPlayback = useCallback(() => {
    playbackQueueRef.current = [];
    if (playbackAbortRef.current) {
      playbackAbortRef.current.abort();
      playbackAbortRef.current = null;
    }
    if (mountedRef.current) {
      setQueuedCount(0);
      setPlayingClip(null);
    }
  }, []);

  const drainPlaybackQueue = useCallback(async () => {
    if (isProcessingQueueRef.current) {
      return;
    }
    isProcessingQueueRef.current = true;

    try {
      while (
        mountedRef.current &&
        playbackQueueRef.current.length > 0 &&
        canRoleReceiveVoice(effectiveRoleRef.current)
      ) {
        const nextClip = playbackQueueRef.current.shift();
        if (!nextClip) {
          break;
        }
        setQueuedCount(playbackQueueRef.current.length);

        if (!canRoleHearVoiceClip(nextClip, effectiveRoleRef.current)) {
          continue;
        }

        const controller = new AbortController();
        playbackAbortRef.current = controller;
        setPlayingClip(nextClip);

        try {
          if (audioMutedRef.current) {
            // Even when speaker is muted by blind/mute user, show the incoming voice banner
            await waitMs(
              Math.min(3500, Math.max(1200, nextClip.duration_ms)),
              controller.signal,
            );
          } else {
            const blob = await downloadVoiceClip(
              nextClip.clip_id,
              buildApiOptions(
                sessionTokenRef.current,
                demoRoleRef.current,
                controller.signal,
              ),
            );
            if (
              !controller.signal.aborted &&
              mountedRef.current &&
              canRoleReceiveVoice(effectiveRoleRef.current) &&
              canRoleHearVoiceClip(nextClip, effectiveRoleRef.current)
            ) {
              await playAudioBlob(
                blob,
                nextClip.duration_ms,
                controller.signal,
              );
            }
          }
        } catch (err) {
          // 403/404 or AbortError during role switch / clip TTL expiry is non-fatal
          if (
            !(err instanceof DOMException && err.name === "AbortError") &&
            !(err instanceof ApiClientError && (err.status === 403 || err.status === 404))
          ) {
            onErrorRef.current?.("Không thể phát clip bộ đàm vừa nhận.");
          }
        } finally {
          if (playbackAbortRef.current === controller) {
            playbackAbortRef.current = null;
          }
          if (mountedRef.current) {
            setPlayingClip(null);
          }
        }
      }
    } finally {
      isProcessingQueueRef.current = false;
      if (mountedRef.current) {
        setQueuedCount(playbackQueueRef.current.length);
      }
    }
  }, []);

  // Enforce immediate silence when switching to Deaf or spectator, or when match resets
  useEffect(() => {
    if (!canListen) {
      stopPlayback();
    }
  }, [canListen, stopPlayback]);

  useEffect(() => {
    const matchKey = matchId ?? "__lobby__";
    if (hydratedMatchKeyRef.current !== matchKey) {
      stopPlayback();
      playedClipIdsRef.current.clear();
      hydratedMatchKeyRef.current = null;
    }

    if (!canRoleReceiveVoice(effectiveRole)) {
      return;
    }

    const isInitialHydration = hydratedMatchKeyRef.current !== matchKey;
    hydratedMatchKeyRef.current = matchKey;
    const refNowSec =
      serverTime !== null && serverTime !== undefined && serverTime > 0
        ? serverTime
        : Date.now() / 1000;

    const matchingClips = voiceClips
      .filter((clip) => canRoleHearVoiceClip(clip, effectiveRole))
      .slice()
      .sort((a, b) => a.created_at - b.created_at);

    let added = false;
    for (const clip of matchingClips) {
      if (playedClipIdsRef.current.has(clip.clip_id)) {
        continue;
      }
      playedClipIdsRef.current.add(clip.clip_id);

      if (
        isInitialHydration &&
        refNowSec - clip.created_at > INITIAL_CLIP_FRESHNESS_WINDOW_SEC
      ) {
        // Skip stale historical clips on initial page load while keeping recent & Demo-switch clips
        continue;
      }

      playbackQueueRef.current.push(clip);
      added = true;
    }

    if (added) {
      setQueuedCount(playbackQueueRef.current.length);
      void drainPlaybackQueue();
    }
  }, [drainPlaybackQueue, effectiveRole, matchId, serverTime, stopPlayback, voiceClips]);

  // Unmount cleanup
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardCurrentRecordingRef.current = true;
      clearRecordingTimers();
      if (hintClearTimerRef.current) {
        clearTimeout(hintClearTimerRef.current);
      }
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore stop error on unmount.
        }
      }
      recorderRef.current = null;
      releaseMediaStream();
      if (playbackAbortRef.current) {
        playbackAbortRef.current.abort();
        playbackAbortRef.current = null;
      }
      playbackQueueRef.current = [];
    };
  }, [clearRecordingTimers, releaseMediaStream]);

  const pttButtonProps = useMemo<WalkiePttButtonProps>(
    () => ({
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if (event.pointerType === "mouse" && event.button !== 0) {
          return;
        }
        if (!canSpeakRef.current) {
          return;
        }
        event.preventDefault();
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          // Pointer capture is optional on synthetic events.
        }
        void startHoldToTalk("pointer");
      },
      onPointerUp: (event: React.PointerEvent<HTMLElement>) => {
        try {
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        } catch {
          // Ignore pointer capture release errors.
        }
        if (isHoldingRef.current && holdSourceRef.current === "pointer") {
          event.preventDefault();
          void stopHoldToTalk();
        }
      },
      onPointerCancel: () => {
        if (isHoldingRef.current && holdSourceRef.current === "pointer") {
          void stopHoldToTalk();
        }
      },
      onLostPointerCapture: () => {
        if (isHoldingRef.current && holdSourceRef.current === "pointer") {
          void stopHoldToTalk();
        }
      },
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        // Prevent mobile long-press context menu from interrupting hold-to-talk
        event.preventDefault();
      },
    }),
    [startHoldToTalk, stopHoldToTalk],
  );

  const effectiveAvailability = useMemo<WalkieAvailability>(() => {
    if (!baseAvailability.supported) {
      return baseAvailability;
    }
    if (runtimeMicFailure) {
      return {
        supported: false,
        secureContext: baseAvailability.secureContext,
        fallbackReason: runtimeMicFailure.reason,
        fallbackNoticeVi: runtimeMicFailure.noticeVi,
      };
    }
    return baseAvailability;
  }, [baseAvailability, runtimeMicFailure]);

  const playingBannerText = useMemo(
    () => (playingClip ? formatVoicePlayingBannerVi(playingClip) : null),
    [playingClip],
  );

  return {
    status,
    isRecording: status === "recording",
    isRequestingMic: status === "requesting_mic",
    isUploading: status === "uploading",
    holdSource,
    recordingDurationMs,
    minDurationMs: WALKIE_MIN_DURATION_MS,
    maxDurationMs: WALKIE_MAX_DURATION_MS,
    maxBytes: WALKIE_MAX_BYTES,
    canSpeak,
    canListen,
    isMicLockedForRole,
    targetRoleLabelVi,
    availability: effectiveAvailability,
    fallbackNotice: effectiveAvailability.fallbackNoticeVi,
    transientHint,
    clearTransientHint,
    playingClip,
    playingBannerText,
    queuedCount,
    startHoldToTalk,
    stopHoldToTalk,
    cancelHoldToTalk,
    stopPlayback,
    pttButtonProps,
  };
}

export default useWalkieTalkie;
