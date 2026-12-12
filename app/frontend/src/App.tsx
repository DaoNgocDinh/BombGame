import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import * as apiClientModule from "./api/client";
import {
  ApiClientError,
  getAchievements,
  resetRoom,
  startMatch,
  unlockHost,
  updateHostConfig,
} from "./api/client";
import * as sfxEngineModule from "./audio/sfxEngine";
import { BlindCockpit } from "./components/BlindCockpit";
import { CommsDock, type CommsDockProps } from "./components/CommsDock";
import { DeafCockpit } from "./components/DeafCockpit";
import * as HeaderBarModule from "./components/HeaderBar";
import * as LobbyViewModule from "./components/LobbyView";
import { Modals, type AchievementsTabId } from "./components/Modals";
import * as MuteCockpitModule from "./components/MuteCockpit";
import {
  LedCountdownTimer,
  RoleMonkeyIcon,
  StrikeIndicatorsSvg,
} from "./components/SvgPrimitives";
import type {
  AchievementsResponse,
  ChaosActionResponse,
  ChaosState,
  HostResetResponse,
  HostStartResponse,
  HostUnlockResponse,
  MatchOutcome,
  RoomConfig,
  RoomStateResponse,
  RoomStatus,
  SeatOccupant,
  SeatRole,
  SeatsMap,
} from "./types/game";
import { GAME_MODE_LABELS_VI, ROLE_META_VI, SEAT_ROLES } from "./types/game";

/* ==========================================================================
   1. Constants & Storage Keys (FR-01, FR-02, FR-03, FR-08, NFR-02)
   ========================================================================== */

export const STATE_POLL_INTERVAL_MS = 350;
export const HEARTBEAT_INTERVAL_MS = 8000;
const SOUND_PREF_STORAGE_KEY = "bombanana_sound_enabled";
const DEMO_ROLE_STORAGE_KEY = "bombanana_demo_role";
const TOAST_AUTO_DISMISS_MS = 5600;
const SLAP_SHAKE_DURATION_MS = 680;

/* ==========================================================================
   2. Flexible Component & Module Bridges (Strict TypeScript Safe)
   ========================================================================== */

type LooseComponent = React.ComponentType<Record<string, unknown>>;

function resolveComponentExport(
  mod: unknown,
  namedKey: string,
): LooseComponent {
  const bag = mod as unknown as Record<string, unknown>;
  const candidate = bag[namedKey] ?? bag.default;
  if (typeof candidate === "function" || (candidate && typeof candidate === "object")) {
    return candidate as LooseComponent;
  }
  return (() => null) as LooseComponent;
}

const HeaderBar = resolveComponentExport(HeaderBarModule, "HeaderBar");
const LobbyView = resolveComponentExport(LobbyViewModule, "LobbyView");
const MuteCockpit = resolveComponentExport(MuteCockpitModule, "MuteCockpit");

const FlexibleCommsDock = CommsDock as React.ComponentType<
  CommsDockProps & {
    onRefreshState?: () => Promise<void> | void;
    onError?: (messageVi: string) => void;
  }
>;

type BlindModuleActionResult = Parameters<
  NonNullable<React.ComponentProps<typeof BlindCockpit>["onActionResult"]>
>[0];

/* ==========================================================================
   3. API Client Dynamic Helpers (Preserves sessionStorage Per-Tab Session)
   ========================================================================== */

const apiBag = apiClientModule as unknown as Record<string, unknown>;

const CANDIDATE_SESSION_KEYS = [
  "bombanana_session_token",
  "bombanana.session_token",
  "bombanana_token",
  "x_session_token",
  "session_token",
] as const;

function resolveStoredSessionToken(fallbackToken: string | null): string | null {
  for (const fnName of ["getSessionToken", "readSessionToken", "loadSessionToken"]) {
    const fn = apiBag[fnName];
    if (typeof fn === "function") {
      try {
        const val = (fn as () => unknown)();
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim();
        }
      } catch {
        // Ignore storage errors in restricted environments
      }
    }
  }

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      for (const keyName of [
        "SESSION_TOKEN_KEY",
        "SESSION_STORAGE_KEY",
        "SESSION_TOKEN_STORAGE_KEY",
      ]) {
        const exportedKey = apiBag[keyName];
        if (typeof exportedKey === "string" && exportedKey.length > 0) {
          const directVal = window.sessionStorage.getItem(exportedKey);
          if (directVal && directVal.trim().length > 0) {
            return directVal.trim();
          }
        }
      }
      for (const candidateKey of CANDIDATE_SESSION_KEYS) {
        const val = window.sessionStorage.getItem(candidateKey);
        if (val && val.trim().length > 0) {
          return val.trim();
        }
      }
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const k = window.sessionStorage.key(i);
        if (k && k.toLowerCase().includes("session") && k.toLowerCase().includes("token")) {
          const v = window.sessionStorage.getItem(k);
          if (v && v.trim().length > 0) {
            return v.trim();
          }
        }
      }
    } catch {
      // Ignore sessionStorage read failure
    }
  }

  return fallbackToken;
}

function persistClientSessionToken(token: string | null): void {
  if (token && token.trim().length > 0) {
    const clean = token.trim();
    let handled = false;
    for (const fnName of ["setSessionToken", "saveSessionToken", "storeSessionToken"]) {
      const fn = apiBag[fnName];
      if (typeof fn === "function") {
        try {
          (fn as (t: string) => void)(clean);
          handled = true;
        } catch {
          // Continue fallback
        }
      }
    }
    if (!handled && typeof window !== "undefined" && window.sessionStorage) {
      try {
        window.sessionStorage.setItem("bombanana_session_token", clean);
      } catch {
        // Ignore storage quota errors
      }
    }
    return;
  }

  for (const fnName of ["clearSessionToken", "removeSessionToken", "setSessionToken"]) {
    const fn = apiBag[fnName];
    if (typeof fn === "function") {
      try {
        if (fnName === "setSessionToken") {
          (fn as (t: string | null) => void)(null);
        } else {
          (fn as () => void)();
        }
      } catch {
        // Ignore
      }
    }
  }
  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      for (const candidateKey of CANDIDATE_SESSION_KEYS) {
        window.sessionStorage.removeItem(candidateKey);
      }
    } catch {
      // Ignore
    }
  }
}

function syncClientDemoRole(role: SeatRole | null): void {
  for (const fnName of [
    "setDemoRole",
    "setActiveDemoRole",
    "setStoredDemoRole",
    "saveDemoRole",
  ]) {
    const fn = apiBag[fnName];
    if (typeof fn === "function") {
      try {
        (fn as (r: SeatRole | null) => void)(role);
      } catch {
        // Ignore
      }
    }
  }
}

async function parseErrorDetailFromResponse(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as Record<string, unknown>;
    if (typeof data.detail === "string" && data.detail.trim().length > 0) {
      return data.detail.trim();
    }
    if (Array.isArray(data.detail) && data.detail.length > 0) {
      const first = data.detail[0] as Record<string, unknown>;
      if (first && typeof first.msg === "string") {
        return first.msg;
      }
    }
  } catch {
    // Non-JSON body
  }
  if (res.status === 400) {
    return "Yêu cầu không hợp lệ (HTTP 400).";
  }
  if (res.status === 403) {
    return "Thao tác bị từ chối do không đúng vai trò hoặc thiếu quyền Chủ phòng (HTTP 403).";
  }
  if (res.status === 409) {
    return "Ghế này vừa có người khác chọn ngồi (HTTP 409).";
  }
  return `Máy chủ trả mã lỗi HTTP ${res.status}.`;
}

async function fetchRoomStateSnapshot(
  demoRoleHeader: SeatRole | null,
  fallbackToken: string | null,
  signal?: AbortSignal,
): Promise<RoomStateResponse> {
  const token = resolveStoredSessionToken(fallbackToken);

  if (!demoRoleHeader) {
    for (const fnName of [
      "getRoomState",
      "getState",
      "fetchRoomState",
      "fetchState",
      "pollRoomState",
      "pollState",
    ]) {
      const fn = apiBag[fnName];
      if (typeof fn === "function") {
        return (await (fn as (opts?: { signal?: AbortSignal }) => Promise<RoomStateResponse>)({
          signal,
        })) as RoomStateResponse;
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (token) {
    headers["X-Session-Token"] = token;
  }
  if (demoRoleHeader) {
    headers["X-Demo-Role"] = demoRoleHeader;
  }

  const res = await fetch("/api/state", {
    method: "GET",
    headers,
    signal,
  });
  if (!res.ok) {
    const detail = await parseErrorDetailFromResponse(res);
    throw new ApiClientError(res.status, detail);
  }
  return (await res.json()) as RoomStateResponse;
}

async function sendLobbyHeartbeatRequest(
  fallbackToken: string | null,
  signal?: AbortSignal,
): Promise<void> {
  for (const fnName of [
    "sendHeartbeat",
    "postHeartbeat",
    "lobbyHeartbeat",
    "heartbeat",
    "refreshHeartbeat",
  ]) {
    const fn = apiBag[fnName];
    if (typeof fn === "function") {
      await (fn as (opts?: { signal?: AbortSignal }) => Promise<unknown>)({ signal });
      return;
    }
  }

  const token = resolveStoredSessionToken(fallbackToken);
  if (!token) {
    return;
  }

  const res = await fetch("/api/lobby/heartbeat", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "X-Session-Token": token,
    },
    signal,
  });
  if (!res.ok) {
    const detail = await parseErrorDetailFromResponse(res);
    throw new ApiClientError(res.status, detail);
  }
}

async function claimSeatFallbackAware(
  displayName: string,
  seat: SeatRole,
  fallbackToken: string | null,
): Promise<string | null> {
  for (const fnName of ["claimSeat", "selectSeat", "joinSeat", "takeSeat"]) {
    const fn = apiBag[fnName];
    if (typeof fn === "function") {
      const out = (await (
        fn as (payload: { display_name: string; seat: SeatRole }) => Promise<unknown>
      )({ display_name: displayName, seat })) as Record<string, unknown> | null;
      const tok =
        out && typeof out.session_token === "string" ? out.session_token : null;
      if (tok) {
        persistClientSessionToken(tok);
      }
      return tok;
    }
  }

  const token = resolveStoredSessionToken(fallbackToken);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (token) {
    headers["X-Session-Token"] = token;
  }
  const res = await fetch("/api/lobby/seat", {
    method: "POST",
    headers,
    body: JSON.stringify({ display_name: displayName, seat }),
  });
  if (!res.ok) {
    const detail = await parseErrorDetailFromResponse(res);
    throw new ApiClientError(res.status, detail);
  }
  const body = (await res.json()) as Record<string, unknown>;
  const newToken =
    typeof body.session_token === "string" ? body.session_token : null;
  if (newToken) {
    persistClientSessionToken(newToken);
  }
  return newToken;
}

async function kickSeatFallbackAware(
  seat: SeatRole,
  fallbackToken: string | null,
): Promise<void> {
  for (const fnName of ["kickSeat", "kickPlayer", "hostKick"]) {
    const fn = apiBag[fnName];
    if (typeof fn === "function") {
      try {
        await (fn as (arg: unknown) => Promise<unknown>)({ seat });
        return;
      } catch (err) {
        if (err instanceof ApiClientError) {
          throw err;
        }
        await (fn as (arg: unknown) => Promise<unknown>)(seat);
        return;
      }
    }
  }

  const token = resolveStoredSessionToken(fallbackToken);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (token) {
    headers["X-Session-Token"] = token;
  }
  const res = await fetch("/api/host/kick", {
    method: "POST",
    headers,
    body: JSON.stringify({ seat }),
  });
  if (!res.ok) {
    const detail = await parseErrorDetailFromResponse(res);
    throw new ApiClientError(res.status, detail);
  }
}

/* ==========================================================================
   4. Web Audio SFX Bridge (Hard-Muted for Khỉ Điếc — FR-05, FR-08, ADR-05)
   ========================================================================== */

type SfxCueKind =
  | "tick"
  | "tick_urgent"
  | "wire_snip"
  | "button_click"
  | "slap"
  | "blackout"
  | "overheat"
  | "boom"
  | "victory";

const sfxBag = sfxEngineModule as unknown as Record<string, unknown>;

function getSfxTargets(): Record<string, unknown>[] {
  const targets: Record<string, unknown>[] = [];
  for (const key of ["sfxEngine", "sfx", "audioEngine", "default"]) {
    const candidate = sfxBag[key];
    if (candidate && typeof candidate === "object") {
      targets.push(candidate as Record<string, unknown>);
    }
  }
  targets.push(sfxBag);
  return targets;
}

function syncSfxEngineMuteState(hardMuted: boolean, role: SeatRole | null): void {
  const isDeaf = role === "deaf";
  const finalMuted = hardMuted || isDeaf;
  for (const target of getSfxTargets()) {
    for (const fnName of ["setRole", "setEffectiveRole", "setViewerRole"]) {
      const fn = target[fnName];
      if (typeof fn === "function") {
        try {
          (fn as (r: SeatRole | null) => void)(role);
        } catch {
          // Ignore
        }
      }
    }
    for (const fnName of ["setDeafMuted", "setHardMuted", "setDeafLock"]) {
      const fn = target[fnName];
      if (typeof fn === "function") {
        try {
          (fn as (locked: boolean) => void)(isDeaf);
        } catch {
          // Ignore
        }
      }
    }
    for (const fnName of ["setMuted", "setSfxMuted", "setAudioMuted"]) {
      const fn = target[fnName];
      if (typeof fn === "function") {
        try {
          (fn as (m: boolean) => void)(finalMuted);
        } catch {
          // Ignore
        }
      }
    }
    for (const fnName of ["setEnabled", "setSoundEnabled"]) {
      const fn = target[fnName];
      if (typeof fn === "function") {
        try {
          (fn as (e: boolean) => void)(!finalMuted);
        } catch {
          // Ignore
        }
      }
    }
  }
}

function unlockSfxAudioContext(hardMuted: boolean, role: SeatRole | null): void {
  if (hardMuted || role === "deaf") {
    return;
  }
  for (const target of getSfxTargets()) {
    for (const fnName of ["unlock", "unlockAudio", "unlockAudioContext", "resume", "init"]) {
      const fn = target[fnName];
      if (typeof fn === "function") {
        try {
          void (fn as () => unknown)();
          return;
        } catch {
          // Ignore
        }
      }
    }
  }
}

const SFX_METHOD_CANDIDATES: Record<SfxCueKind, readonly string[]> = {
  tick: ["playCountdownTick", "playTick", "tick"],
  tick_urgent: ["playCountdownTick", "playUrgentTick", "playTick", "tick"],
  wire_snip: ["playWireSnip", "playWireCut", "wireSnip", "wireCut"],
  button_click: ["playButtonClick", "playClick", "buttonClick", "click"],
  slap: ["playSlap", "playSlapBop", "playBop", "slap"],
  blackout: ["playBlackout", "playPowerDown", "blackout"],
  overheat: ["playOverheat", "playOverheatSiren", "playOverheatAlarm", "overheat"],
  boom: ["playExplosion", "playBoom", "explosion", "boom"],
  victory: ["playVictory", "playVictoryFanfare", "playWin", "victory"],
};

const SFX_DISPATCH_KEYS: Record<SfxCueKind, readonly string[]> = {
  tick: ["tick", "countdown_tick"],
  tick_urgent: ["tick_urgent", "urgent_tick", "tick"],
  wire_snip: ["wire_snip", "wire_cut", "snip"],
  button_click: ["button_click", "button", "click"],
  slap: ["slap", "bop"],
  blackout: ["blackout", "power_out"],
  overheat: ["overheat", "siren", "alarm"],
  boom: ["boom", "explosion", "lost"],
  victory: ["victory", "win", "won"],
};

function playSfxCue(
  cue: SfxCueKind,
  options: { hardMuted: boolean; role: SeatRole | null; remainingSec?: number },
): void {
  // FR-04 / FR-08: Khỉ Điếc bị khóa tắt loa tuyệt đối trong mọi tình huống
  if (options.hardMuted || options.role === "deaf") {
    return;
  }

  const targets = getSfxTargets();
  for (const target of targets) {
    for (const methodName of SFX_METHOD_CANDIDATES[cue]) {
      const fn = target[methodName];
      if (typeof fn === "function") {
        try {
          if (cue === "tick" || cue === "tick_urgent") {
            (fn as (arg?: unknown) => void)(
              options.remainingSec ?? (cue === "tick_urgent" ? 8 : 24),
            );
          } else {
            (fn as () => void)();
          }
          return;
        } catch {
          // Continue trying next candidate
        }
      }
    }
  }

  for (const target of targets) {
    for (const dispatcherName of ["playSfx", "play", "triggerSfx"]) {
      const dispatcher = target[dispatcherName];
      if (typeof dispatcher === "function") {
        for (const key of SFX_DISPATCH_KEYS[cue]) {
          try {
            (dispatcher as (k: string, extra?: unknown) => void)(key, options.remainingSec);
            return;
          } catch {
            // Try next key
          }
        }
      }
    }
  }
}

/* ==========================================================================
   5. Scoped App Shell, Slap Shake, Toast & Responsive Layout Styles
   ========================================================================== */

const APP_SHELL_CSS = `
.bm-app-root {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(circle at 14% 8%, rgba(74, 222, 128, 0.08), transparent 38%),
    radial-gradient(circle at 88% 12%, rgba(250, 204, 21, 0.08), transparent 36%),
    var(--bg-canvas, #111613);
  color: var(--text-primary, #F8FAFC);
  font-family: var(--font-body, "Nunito Sans", system-ui, -apple-system, sans-serif);
  position: relative;
  overflow-x: clip;
}

.bm-app-root--has-dock {
  padding-bottom: 132px;
}

@keyframes bm-slap-screen-shake {
  0%, 100% {
    transform: translate3d(0, 0, 0) rotate(0deg);
  }
  12% {
    transform: translate3d(-11px, -4px, 0) rotate(-1.1deg);
  }
  26% {
    transform: translate3d(11px, 5px, 0) rotate(1.1deg);
  }
  40% {
    transform: translate3d(-9px, 3px, 0) rotate(-0.85deg);
  }
  56% {
    transform: translate3d(8px, -3px, 0) rotate(0.75deg);
  }
  72% {
    transform: translate3d(-5px, 2px, 0) rotate(-0.45deg);
  }
  86% {
    transform: translate3d(4px, -1px, 0) rotate(0.3deg);
  }
}

.bm-app-root--slap-shake {
  animation: bm-slap-screen-shake 650ms cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
}

.bm-slap-flash-ring {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 55;
  border: 5px solid rgba(250, 204, 21, 0.85);
  box-shadow: inset 0 0 48px rgba(249, 115, 22, 0.45);
  animation: bm-slap-ring-fade 650ms ease-out forwards;
}

@keyframes bm-slap-ring-fade {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
}

.bm-main-container {
  width: 100%;
  max-width: 1360px;
  margin: 0 auto;
  padding: var(--space-4, 1rem) var(--space-5, 1.25rem) var(--space-8, 2rem);
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--space-4, 1rem);
}

/* Toast Stack (400 / 403 / 409 / Slap / Info) */
.bm-toast-viewport {
  position: fixed;
  top: 84px;
  right: var(--space-4, 1rem);
  z-index: 75;
  display: flex;
  flex-direction: column;
  gap: var(--space-2, 0.5rem);
  width: min(420px, calc(100vw - 2rem));
  pointer-events: none;
}

.bm-toast-card {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: var(--space-3, 0.75rem);
  padding: 0.8rem 0.95rem;
  border-radius: var(--radius-md, 14px);
  background: var(--bg-surface-elevated, #222D26);
  border: 2px solid var(--border-strong, #4D6455);
  box-shadow: 0 6px 0 #070B08, 0 16px 32px rgba(0, 0, 0, 0.62);
  color: var(--text-primary, #F8FAFC);
  animation: bm-toast-slide-in 190ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.bm-toast-card--error {
  border-color: var(--status-danger, #EF4444);
  background: linear-gradient(135deg, rgba(64, 14, 14, 0.96), rgba(27, 35, 30, 0.98));
}

.bm-toast-card--warning {
  border-color: var(--status-warning, #F97316);
  background: linear-gradient(135deg, rgba(68, 28, 8, 0.96), rgba(27, 35, 30, 0.98));
}

.bm-toast-card--slap {
  border-color: var(--brand-primary, #FACC15);
  background: linear-gradient(135deg, rgba(66, 48, 6, 0.96), rgba(27, 35, 30, 0.98));
}

@keyframes bm-toast-slide-in {
  from {
    opacity: 0;
    transform: translateY(-8px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.bm-toast-code-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.48rem;
  border-radius: 999px;
  font-family: var(--font-mono, monospace);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.03em;
  background: rgba(239, 68, 68, 0.24);
  border: 1px solid rgba(252, 165, 165, 0.55);
  color: #FECACA;
}

.bm-toast-card--warning .bm-toast-code-pill {
  background: rgba(249, 115, 22, 0.24);
  border-color: rgba(253, 186, 116, 0.55);
  color: #FED7AA;
}

.bm-toast-card--slap .bm-toast-code-pill {
  background: rgba(250, 204, 21, 0.22);
  border-color: rgba(253, 224, 71, 0.6);
  color: #FEF08A;
}

.bm-toast-dismiss-btn {
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: var(--radius-xs, 6px);
  border: 1.5px solid var(--border-subtle, #394B3F);
  background: rgba(12, 16, 14, 0.55);
  color: var(--text-secondary, #E2E8F0);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: border-color 160ms ease, color 160ms ease, background-color 160ms ease;
}

.bm-toast-dismiss-btn:hover {
  border-color: var(--brand-primary, #FACC15);
  color: var(--brand-primary, #FACC15);
  background: rgba(12, 16, 14, 0.85);
}

.bm-toast-dismiss-btn:focus-visible {
  outline: 2px solid var(--brand-primary, #FACC15);
  outline-offset: 2px;
}

/* Inline Banners (Network sync / Demo cockpit switcher / Match finished) */
.bm-inline-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3, 0.75rem);
  padding: 0.75rem 1rem;
  border-radius: var(--radius-lg, 18px);
  background: var(--bg-surface, #1B231E);
  border: 2px solid var(--border-strong, #4D6455);
  box-shadow: 0 4px 0 #090D0A;
}

.bm-inline-banner--demo {
  border-color: rgba(250, 204, 21, 0.55);
  background: linear-gradient(135deg, rgba(250, 204, 21, 0.1), rgba(27, 35, 30, 0.96));
}

.bm-inline-banner--won {
  border-color: var(--status-success, #4ADE80);
  background: linear-gradient(135deg, rgba(74, 222, 128, 0.14), rgba(27, 35, 30, 0.96));
}

.bm-inline-banner--lost {
  border-color: var(--status-danger, #EF4444);
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.16), rgba(27, 35, 30, 0.96));
}

.bm-inline-banner--net {
  border-color: var(--status-warning, #F97316);
  background: rgba(249, 115, 22, 0.14);
}

.bm-demo-role-pills {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.bm-demo-role-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-height: 38px;
  padding: 0.35rem 0.8rem;
  border-radius: var(--radius-md, 14px);
  border: 2px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-inset, #0C100E);
  color: var(--text-secondary, #E2E8F0);
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 0.86rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 170ms ease,
    border-color 170ms ease,
    color 170ms ease,
    transform 170ms ease;
}

.bm-demo-role-btn:hover {
  border-color: var(--brand-primary, #FACC15);
  color: var(--text-primary, #F8FAFC);
  transform: translateY(-1px);
}

.bm-demo-role-btn:focus-visible {
  outline: 2px solid var(--brand-primary, #FACC15);
  outline-offset: 2px;
}

.bm-demo-role-btn[aria-pressed="true"] {
  background: var(--brand-primary, #FACC15);
  border-color: #FEF08A;
  color: var(--on-brand-primary, #111613);
}

/* Loading Skeleton & Spectator / Fatal Error Cards */
.bm-state-card {
  padding: var(--space-6, 1.5rem);
  border-radius: var(--radius-xl, 24px);
  background: var(--bg-surface, #1B231E);
  border: 2px solid var(--border-strong, #4D6455);
  box-shadow: 0 6px 0 #080C09, 0 18px 36px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: var(--space-4, 1rem);
}

.bm-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4, 1rem);
}

.bm-spectator-seats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-3, 0.75rem);
}

.bm-spectator-seat-box {
  padding: var(--space-4, 1rem);
  border-radius: var(--radius-md, 14px);
  border: 1.5px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-inset, #0C100E);
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

@media (max-width: 1023px) {
  .bm-skeleton-grid,
  .bm-spectator-seats-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .bm-main-container {
    padding: var(--space-3, 0.75rem) var(--space-3, 0.75rem) var(--space-6, 1.5rem);
  }

  .bm-app-root--has-dock {
    padding-bottom: 168px;
  }

  .bm-toast-viewport {
    top: 72px;
    right: 0.75rem;
    left: 0.75rem;
    width: auto;
  }
}
`;

/* ==========================================================================
   6. Crisp Inline SVG Icons (16-22px, Zero Raw Emojis)
   ========================================================================== */

type AppIconName =
  | "alert"
  | "shield_off"
  | "conflict"
  | "hand_slap"
  | "wifi_warn"
  | "close"
  | "eye"
  | "key"
  | "trophy"
  | "refresh"
  | "play";

const AppSvgIcon: React.FC<{ name: AppIconName; size?: number }> = ({
  name,
  size = 18,
}) => {
  const base = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.1,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
    focusable: "false" as const,
    style: { flexShrink: 0 },
  };

  switch (name) {
    case "alert":
      return (
        <svg {...base}>
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9v4.5" />
          <circle cx="12" cy="17" r="1" fill="currentColor" />
        </svg>
      );
    case "shield_off":
      return (
        <svg {...base}>
          <path d="M12 2.5 19.5 6v6c0 5-3.4 8.4-7.5 9.8C7.9 20.4 4.5 17 4.5 12V6L12 2.5Z" />
          <path d="m9.5 9.5 5 5" />
          <path d="m14.5 9.5-5 5" />
        </svg>
      );
    case "conflict":
      return (
        <svg {...base}>
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
          <path d="M16.5 8.5 20.5 12.5" />
          <path d="M20.5 8.5 16.5 12.5" />
        </svg>
      );
    case "hand_slap":
      return (
        <svg {...base}>
          <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11" />
          <path d="M11 11V4.5a1.5 1.5 0 0 1 3 0V11" />
          <path d="M14 11V5.5a1.5 1.5 0 0 1 3 0V12" />
          <path d="M17 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-2.5a6 6 0 0 1-5.2-3l-2.1-3.6a1.5 1.5 0 0 1 2.5-1.6L8 14V13" />
        </svg>
      );
    case "wifi_warn":
      return (
        <svg {...base}>
          <path d="M2 8.8a15 15 0 0 1 20 0" />
          <path d="M5.5 12.5a10 10 0 0 1 13 0" />
          <path d="M9.2 16.2a5 5 0 0 1 5.6 0" />
          <circle cx="12" cy="19.5" r="1.2" fill="currentColor" />
        </svg>
      );
    case "close":
      return (
        <svg {...base}>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      );
    case "eye":
      return (
        <svg {...base}>
          <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case "key":
      return (
        <svg {...base}>
          <circle cx="7.5" cy="15.5" r="4.5" />
          <path d="M10.8 12.2 21 2" />
          <path d="m17 6 3 3" />
        </svg>
      );
    case "trophy":
      return (
        <svg {...base}>
          <path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" />
          <path d="M7 6H4v1a3 3 0 0 0 3 3" />
          <path d="M17 6h3v1a3 3 0 0 1-3 3" />
          <path d="M12 14v4" />
          <path d="M8 20h8" />
        </svg>
      );
    case "refresh":
      return (
        <svg {...base}>
          <path d="M21 12a9 9 0 0 1-15.4 6.4L3 16" />
          <path d="M3 12a9 9 0 0 1 15.4-6.4L21 8" />
          <path d="M21 3v5h-5" />
          <path d="M3 21v-5h5" />
        </svg>
      );
    case "play":
      return (
        <svg {...base}>
          <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
        </svg>
      );
  }
};

/* ==========================================================================
   7. Pure State Extraction Helpers
   ========================================================================== */

interface ToastNotification {
  id: string;
  tone: "error" | "warning" | "slap";
  badgeVi: string;
  messageVi: string;
  statusCode: number | null;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return null;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "string" && val.trim().length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) {
      return n;
    }
  }
  return null;
}

function isSeatRole(val: unknown): val is SeatRole {
  return val === "blind" || val === "deaf" || val === "mute";
}

function extractViewerIdentity(
  viewer: RoomStateResponse["viewer"] | null | undefined,
  seats: SeatsMap | null | undefined,
): {
  isHost: boolean;
  seat: SeatRole | null;
  displayName: string | null;
  hasSession: boolean;
} {
  const rec = asRecord(viewer);
  let isHost = Boolean(rec && (rec.is_host === true || rec.is_host === 1));
  let seat: SeatRole | null = rec && isSeatRole(rec.seat) ? rec.seat : null;
  let displayName =
    rec && typeof rec.display_name === "string" && rec.display_name.trim().length > 0
      ? rec.display_name.trim()
      : null;
  let hasSession = Boolean(
    rec &&
      (rec.authenticated === true ||
        rec.has_session === true ||
        isHost ||
        seat !== null ||
        displayName !== null),
  );

  if (seats) {
    for (const role of SEAT_ROLES) {
      const occ: SeatOccupant | undefined = seats[role];
      if (occ && occ.is_self) {
        hasSession = true;
        if (occ.is_host) {
          isHost = true;
        }
        if (!seat) {
          seat = role;
        }
        if (!displayName && occ.display_name) {
          displayName = occ.display_name;
        }
      }
    }
  }

  return { isHost, seat, displayName, hasSession };
}

function extractChaosState(
  roomState: RoomStateResponse | null,
): ChaosState | null {
  if (!roomState) {
    return null;
  }
  const topRec = asRecord(roomState);
  const matchRec = asRecord(roomState.match);
  const candidate = (matchRec?.chaos ?? topRec?.chaos) as unknown;
  if (candidate && typeof candidate === "object") {
    return candidate as ChaosState;
  }
  return null;
}

function extractUnlockedLevels(
  roomState: RoomStateResponse | null,
  achievements: AchievementsResponse | null,
): number[] {
  const set = new Set<number>([1]);
  const stateRec = asRecord(roomState);
  if (stateRec && Array.isArray(stateRec.unlocked_levels)) {
    for (const item of stateRec.unlocked_levels) {
      const lv = toFiniteNumber(item);
      if (lv !== null && lv >= 1 && lv <= 5) {
        set.add(Math.round(lv));
      }
    }
  }
  const achRec = asRecord(achievements);
  if (achRec) {
    if (Array.isArray(achRec.unlocked_levels)) {
      for (const item of achRec.unlocked_levels) {
        const lv = toFiniteNumber(item);
        if (lv !== null && lv >= 1 && lv <= 5) {
          set.add(Math.round(lv));
        }
      }
    }
    const progList = Array.isArray(achRec.campaign_progress)
      ? achRec.campaign_progress
      : [];
    for (const row of progList) {
      const rowRec = asRecord(row);
      const lv = rowRec ? toFiniteNumber(rowRec.level) : null;
      if (
        rowRec &&
        lv !== null &&
        (rowRec.unlocked === true || rowRec.unlocked === 1)
      ) {
        set.add(Math.round(lv));
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

function classifyToastFromError(
  errOrMessage: unknown,
  explicitStatus?: number,
): Omit<ToastNotification, "id"> {
  let status: number | null = explicitStatus ?? null;
  let detailVi = "Đã xảy ra lỗi khi đồng bộ thao tác với máy chủ.";

  if (errOrMessage instanceof ApiClientError) {
    status = errOrMessage.status;
    detailVi = errOrMessage.detail || detailVi;
  } else if (typeof errOrMessage === "string" && errOrMessage.trim().length > 0) {
    detailVi = errOrMessage.trim();
    if (status === null) {
      const matchedCode = detailVi.match(/\b(400|401|403|404|409|413|422)\b/);
      if (matchedCode) {
        status = Number(matchedCode[1]);
      }
    }
  } else if (errOrMessage instanceof Error && errOrMessage.message) {
    detailVi = errOrMessage.message;
  }

  if (status === 403) {
    return {
      tone: "error",
      badgeVi: "HTTP 403 • Từ chối phân quyền",
      messageVi: detailVi,
      statusCode: 403,
    };
  }
  if (status === 409) {
    return {
      tone: "warning",
      badgeVi: "HTTP 409 • Xung đột ghế ngồi",
      messageVi: detailVi,
      statusCode: 409,
    };
  }
  if (status === 400 || status === 422) {
    return {
      tone: "warning",
      badgeVi: `HTTP ${status} • Dữ liệu không hợp lệ`,
      messageVi: detailVi,
      statusCode: status,
    };
  }
  if (status === 413) {
    return {
      tone: "warning",
      badgeVi: "HTTP 413 • Vượt giới hạn 512 KB",
      messageVi: detailVi,
      statusCode: 413,
    };
  }
  return {
    tone: "error",
    badgeVi: status ? `HTTP ${status} • Cảnh báo` : "Thông báo lỗi",
    messageVi: detailVi,
    statusCode: status,
  };
}

/* ==========================================================================
   8. Main BOMBANANA! Application Orchestrator (T11)
   ========================================================================== */

export const App: React.FC = () => {
  const reactId = useId();
  const lateJoinInputId = `late-join-name-${reactId}`;

  /* --- Core Server & Achievements State --- */
  const [roomState, setRoomState] = useState<RoomStateResponse | null>(null);
  const [achievementsData, setAchievementsData] =
    useState<AchievementsResponse | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState<boolean>(true);
  const [fatalLoadError, setFatalLoadError] = useState<string | null>(null);
  const [pollFailureCount, setPollFailureCount] = useState<number>(0);

  /* --- Per-Tab Session, Demo Perspective & Audio Preferences --- */
  const [knownSessionToken, setKnownSessionToken] = useState<string | null>(() =>
    resolveStoredSessionToken(null),
  );

  const [demoRole, setDemoRole] = useState<SeatRole>(() => {
    if (typeof window !== "undefined" && window.sessionStorage) {
      try {
        const saved = window.sessionStorage.getItem(DEMO_ROLE_STORAGE_KEY);
        if (isSeatRole(saved)) {
          return saved;
        }
      } catch {
        // Ignore
      }
    }
    return "blind";
  });

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(SOUND_PREF_STORAGE_KEY);
        if (raw === "0" || raw === "false") {
          return false;
        }
      } catch {
        // Ignore
      }
    }
    return true;
  });

  /* --- Modals, Toasts, Slap Shake & Spectator Late-Join State --- */
  const [isHostModalOpen, setIsHostModalOpen] = useState<boolean>(false);
  const [isAchievementsModalOpen, setIsAchievementsModalOpen] =
    useState<boolean>(false);
  const [achievementsTab, setAchievementsTab] =
    useState<AchievementsTabId>("campaign");
  const [isMatchSummaryOpen, setIsMatchSummaryOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [isSlapShaking, setIsSlapShaking] = useState<boolean>(false);

  const [lateJoinName, setLateJoinName] = useState<string>("");
  const [lateJoinErrorVi, setLateJoinErrorVi] = useState<string | null>(null);
  const [claimingLateSeat, setClaimingLateSeat] = useState<SeatRole | null>(null);

  /* --- Refs for Race-Free Polling, Deduplicated SFX & Lifecycle Transitions --- */
  const pollSeqRef = useRef<number>(0);
  const latestAppliedSeqRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);
  const activePollAbortRef = useRef<AbortController | null>(null);

  const hasHydratedStateRef = useRef<boolean>(false);
  const seenSlapIdsRef = useRef<Set<string>>(new Set());
  const prevMatchIdRef = useRef<string | null>(null);
  const prevMatchStatusRef = useRef<RoomStatus>("lobby");
  const lastAutoOpenedSummaryKeyRef = useRef<string | null>(null);
  const prevBlackoutActiveRef = useRef<boolean>(false);
  const prevOverheatActiveRef = useRef<boolean>(false);
  const lastTickSecondRef = useRef<number | null>(null);
  const subTickTimerRef = useRef<number | null>(null);
  const slapTimerRef = useRef<number | null>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  /* --- Derived Room, Viewer & Effective Role Values --- */
  const room: RoomConfig | null = roomState?.room ?? null;
  const seats: SeatsMap | null = roomState?.seats ?? null;
  const roomStatus: RoomStatus = room?.status ?? "lobby";

  const viewerIdentity = useMemo(
    () => extractViewerIdentity(roomState?.viewer, seats),
    [roomState?.viewer, seats],
  );
  const isHost = viewerIdentity.isHost;
  const viewerSeat = viewerIdentity.seat;
  const viewerName = viewerIdentity.displayName;
  const isDemoMode = Boolean(room?.demo_mode);

  // Only Host in demo_mode=true sends X-Demo-Role and switches 3 perspectives
  const activeDemoHeader: SeatRole | null =
    isDemoMode && isHost ? demoRole : null;

  const matchRecord = useMemo(() => asRecord(roomState?.match), [roomState?.match]);
  const matchRoleView = matchRecord?.role_view;

  const effectiveRole: SeatRole | null = useMemo(() => {
    if (isDemoMode && isHost) {
      return demoRole;
    }
    if (viewerSeat) {
      return viewerSeat;
    }
    if (isSeatRole(matchRoleView)) {
      return matchRoleView;
    }
    return null;
  }, [demoRole, isDemoMode, isHost, matchRoleView, viewerSeat]);

  // Khỉ Điếc luôn bị khóa tắt loa hoàn toàn (FR-04, FR-05, FR-08)
  const isDeafHardMuted = effectiveRole === "deaf";
  const effectiveSoundEnabled = soundEnabled && !isDeafHardMuted;

  const chaosState = useMemo(() => extractChaosState(roomState), [roomState]);
  const unlockedLevels = useMemo(
    () => extractUnlockedLevels(roomState, achievementsData),
    [achievementsData, roomState],
  );

  const remainingSec: number | null = useMemo(() => {
    const raw = matchRecord ? toFiniteNumber(matchRecord.remaining_sec) : null;
    return raw !== null ? Math.max(0, raw) : null;
  }, [matchRecord]);

  const strikes: number = useMemo(() => {
    const raw = matchRecord ? toFiniteNumber(matchRecord.strikes) : null;
    return raw !== null ? Math.max(0, Math.round(raw)) : 0;
  }, [matchRecord]);

  const maxStrikes: number = useMemo(() => {
    const raw = matchRecord ? toFiniteNumber(matchRecord.max_strikes) : null;
    return raw !== null ? Math.max(1, Math.round(raw)) : 3;
  }, [matchRecord]);

  const { solvedModulesCount, totalModulesCount } = useMemo(() => {
    if (matchRecord && Array.isArray(matchRecord.modules)) {
      const total = matchRecord.modules.length;
      const solved = matchRecord.modules.filter((m) => {
        const mObj = asRecord(m);
        return mObj ? mObj.solved === true || mObj.status === "solved" : false;
      }).length;
      return { solvedModulesCount: solved, totalModulesCount: total };
    }
    return {
      solvedModulesCount:
        (matchRecord ? toFiniteNumber(matchRecord.solved_modules_count) : null) ?? 0,
      totalModulesCount:
        (matchRecord ? toFiniteNumber(matchRecord.total_modules_count) : null) ?? 0,
    };
  }, [matchRecord]);

  const matchOutcome: MatchOutcome | null =
    roomStatus === "won" || roomStatus === "lost"
      ? roomStatus
      : matchRecord?.status === "won" || matchRecord?.status === "lost"
        ? matchRecord.status
        : null;

  const anyModalOpen =
    isHostModalOpen || isAchievementsModalOpen || isMatchSummaryOpen;

  /* --- Keep Client Demo Header & SFX Engine Mute State Synced --- */
  useEffect(() => {
    syncClientDemoRole(activeDemoHeader);
  }, [activeDemoHeader]);

  useEffect(() => {
    syncSfxEngineMuteState(!soundEnabled, effectiveRole);
  }, [effectiveRole, soundEnabled]);

  useEffect(() => {
    const onFirstUserGesture = (): void => {
      unlockSfxAudioContext(!soundEnabled, effectiveRole);
    };
    window.addEventListener("pointerdown", onFirstUserGesture, { passive: true });
    window.addEventListener("keydown", onFirstUserGesture, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", onFirstUserGesture);
      window.removeEventListener("keydown", onFirstUserGesture);
    };
  }, [effectiveRole, soundEnabled]);

  /* --- Toast Notification Helpers --- */
  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const enqueueToast = useCallback(
    (toast: Omit<ToastNotification, "id">) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => {
        const deduplicated = prev.filter(
          (t) => !(t.messageVi === toast.messageVi && t.badgeVi === toast.badgeVi),
        );
        return [{ ...toast, id }, ...deduplicated].slice(0, 4);
      });
      const timerId = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, TOAST_AUTO_DISMISS_MS);
      toastTimersRef.current.set(id, timerId);
    },
    [],
  );

  const pushErrorToast = useCallback(
    (errOrMessage: unknown, statusOverride?: number) => {
      enqueueToast(classifyToastFromError(errOrMessage, statusOverride));
    },
    [enqueueToast],
  );

  const handleComponentError = useCallback(
    (messageVi: string) => {
      pushErrorToast(messageVi);
    },
    [pushErrorToast],
  );

  /* --- Cleanup Pending Timers on Unmount --- */
  useEffect(() => {
    const timersMap = toastTimersRef.current;
    return () => {
      activePollAbortRef.current?.abort();
      if (subTickTimerRef.current !== null) {
        window.clearTimeout(subTickTimerRef.current);
      }
      if (slapTimerRef.current !== null) {
        window.clearTimeout(slapTimerRef.current);
      }
      for (const t of timersMap.values()) {
        window.clearTimeout(t);
      }
      timersMap.clear();
    };
  }, []);

  /* --- Achievements Loader (Parallel on Mount + Refresh on Match End) --- */
  const refreshAchievements = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await getAchievements({ signal });
      setAchievementsData(data);
    } catch {
      // Non-fatal background refresh; modal handles explicit retry/error
    }
  }, []);

  /* --- Core State Polling & Immediate Post-Action Refresh (350ms) --- */
  const executeStateFetch = useCallback(
    async (options?: {
      demoRoleOverride?: SeatRole | null;
      forceImmediate?: boolean;
      externalSignal?: AbortSignal;
    }) => {
      if (!options?.forceImmediate && pollInFlightRef.current) {
        return;
      }
      if (options?.forceImmediate && activePollAbortRef.current) {
        activePollAbortRef.current.abort();
      }

      const seq = pollSeqRef.current + 1;
      pollSeqRef.current = seq;
      pollInFlightRef.current = true;

      const controller = new AbortController();
      activePollAbortRef.current = controller;
      const onExternalAbort = (): void => controller.abort();
      options?.externalSignal?.addEventListener("abort", onExternalAbort);

      const effectiveDemo =
        options && "demoRoleOverride" in options
          ? (options.demoRoleOverride ?? null)
          : activeDemoHeader;

      try {
        const snapshot = await fetchRoomStateSnapshot(
          effectiveDemo,
          knownSessionToken,
          controller.signal,
        );
        if (controller.signal.aborted || seq < latestAppliedSeqRef.current) {
          return;
        }
        latestAppliedSeqRef.current = seq;
        setRoomState(snapshot);
        setFatalLoadError(null);
        setPollFailureCount(0);
        setIsInitialLoading(false);

        const refreshedToken = resolveStoredSessionToken(knownSessionToken);
        if (refreshedToken !== knownSessionToken) {
          setKnownSessionToken(refreshedToken);
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        setPollFailureCount((c) => c + 1);
        setIsInitialLoading((loading) => {
          if (loading) {
            const detail =
              err instanceof ApiClientError
                ? err.detail
                : "Không thể kết nối tới máy chủ phòng BOMBANANA! (/api/state).";
            setFatalLoadError(detail);
          }
          return false;
        });
      } finally {
        options?.externalSignal?.removeEventListener("abort", onExternalAbort);
        if (activePollAbortRef.current === controller) {
          pollInFlightRef.current = false;
          activePollAbortRef.current = null;
        }
      }
    },
    [activeDemoHeader, knownSessionToken],
  );

  const handleRefreshState = useCallback(async () => {
    await executeStateFetch({ forceImmediate: true });
  }, [executeStateFetch]);

  // Initial parallel fetch (Eliminate waterfalls: state + achievements in parallel)
  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      executeStateFetch({
        forceImmediate: true,
        externalSignal: controller.signal,
      }),
      refreshAchievements(controller.signal),
    ]);
    return () => controller.abort();
  }, [executeStateFetch, refreshAchievements]);

  // 350ms continuous polling interval
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      void executeStateFetch();
    }, STATE_POLL_INTERVAL_MS);
    return () => window.clearInterval(intervalId);
  }, [executeStateFetch]);

  /* --- Periodic Heartbeat Loop (POST /api/lobby/heartbeat) — FR-02 --- */
  const shouldSendHeartbeat = Boolean(
    knownSessionToken || viewerIdentity.hasSession || viewerSeat || isHost,
  );

  useEffect(() => {
    if (!shouldSendHeartbeat) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const beat = async (): Promise<void> => {
      const token = resolveStoredSessionToken(knownSessionToken);
      if (!token || cancelled) {
        return;
      }
      try {
        await sendLobbyHeartbeatRequest(token, controller.signal);
      } catch (err) {
        if (
          cancelled ||
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        if (
          err instanceof ApiClientError &&
          (err.status === 401 || err.status === 404)
        ) {
          persistClientSessionToken(null);
          setKnownSessionToken(null);
          enqueueToast({
            tone: "warning",
            badgeVi: `HTTP ${err.status} • Phiên kết thúc`,
            messageVi:
              "Phiên ngồi ghế của bạn đã hết hạn hoặc được Chủ phòng giải phóng.",
            statusCode: err.status,
          });
          void executeStateFetch({ forceImmediate: true });
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void beat();
    }, HEARTBEAT_INTERVAL_MS);

    const onVisibilityChange = (): void => {
      if (document.visibilityState === "visible") {
        void beat();
        void executeStateFetch({ forceImmediate: true });
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enqueueToast, executeStateFetch, knownSessionToken, shouldSendHeartbeat]);

  /* --- Slap Screen-Shake, Chaos Alerts, Countdown Tick & Win/Loss SFX --- */
  useEffect(() => {
    if (!roomState) {
      return;
    }

    const currentMatchId =
      roomState.room.active_match_id ??
      (matchRecord && typeof matchRecord.match_id === "string"
        ? matchRecord.match_id
        : null);
    const currentStatus: RoomStatus = roomState.room.status;
    const slaps = roomState.comms?.slap_events ?? [];
    const blackoutActive = Boolean(chaosState?.blackout?.active);
    const overheatActive = Boolean(chaosState?.overheat?.active);

    // First snapshot hydration: seed refs without replaying old events
    if (!hasHydratedStateRef.current) {
      hasHydratedStateRef.current = true;
      for (const s of slaps) {
        const sRec = asRecord(s);
        const slapKey =
          sRec && typeof sRec.slap_id === "string"
            ? sRec.slap_id
            : JSON.stringify(s);
        seenSlapIdsRef.current.add(slapKey);
      }
      prevMatchIdRef.current = currentMatchId;
      prevMatchStatusRef.current = currentStatus;
      prevBlackoutActiveRef.current = blackoutActive;
      prevOverheatActiveRef.current = overheatActive;
      if (currentStatus === "won" || currentStatus === "lost") {
        const summaryKey = `${currentMatchId ?? "match"}:${currentStatus}`;
        lastAutoOpenedSummaryKeyRef.current = summaryKey;
        setIsMatchSummaryOpen(true);
      }
      return;
    }

    // Reset per-match trackers when a brand-new match starts or resets to lobby
    if (currentMatchId !== prevMatchIdRef.current) {
      prevMatchIdRef.current = currentMatchId;
      lastTickSecondRef.current = null;
      if (currentStatus === "lobby" || currentStatus === "playing") {
        setIsMatchSummaryOpen(false);
      }
    } else if (currentStatus === "lobby" && prevMatchStatusRef.current !== "lobby") {
      setIsMatchSummaryOpen(false);
    }

    // 1. Slap teammate events (shake screen for everyone; BOP SFX muted for deaf)
    let newSlapSender: string | null = null;
    for (const s of slaps) {
      const sRec = asRecord(s);
      const slapKey =
        sRec && typeof sRec.slap_id === "string"
          ? sRec.slap_id
          : JSON.stringify(s);
      if (!seenSlapIdsRef.current.has(slapKey)) {
        seenSlapIdsRef.current.add(slapKey);
        newSlapSender =
          sRec && typeof sRec.sender_name === "string" && sRec.sender_name.trim()
            ? sRec.sender_name.trim()
            : "Khỉ Câm";
      }
    }

    if (newSlapSender !== null) {
      setIsSlapShaking(true);
      if (slapTimerRef.current !== null) {
        window.clearTimeout(slapTimerRef.current);
      }
      slapTimerRef.current = window.setTimeout(() => {
        setIsSlapShaking(false);
        slapTimerRef.current = null;
      }, SLAP_SHAKE_DURATION_MS);

      playSfxCue("slap", {
        hardMuted: !soundEnabled,
        role: effectiveRole,
      });

      enqueueToast({
        tone: "slap",
        badgeVi: "BỐP! • Cảnh tỉnh đồng đội",
        messageVi: `${newSlapSender} vừa tát rung màn hình để thúc giục cả đội tập trung!`,
        statusCode: null,
      });
    }

    // 2. Chaos activation transitions (Blackout & Blind-only Overheat)
    if (blackoutActive && !prevBlackoutActiveRef.current && currentStatus === "playing") {
      playSfxCue("blackout", {
        hardMuted: !soundEnabled,
        role: effectiveRole,
      });
    }
    prevBlackoutActiveRef.current = blackoutActive;

    if (
      overheatActive &&
      !prevOverheatActiveRef.current &&
      currentStatus === "playing" &&
      effectiveRole === "blind"
    ) {
      playSfxCue("overheat", {
        hardMuted: !soundEnabled,
        role: effectiveRole,
      });
    }
    prevOverheatActiveRef.current = overheatActive;

    // 3. Accelerating countdown tick (< 30s, faster sub-tick <= 10s)
    if (currentStatus === "playing" && remainingSec !== null) {
      const wholeSec = Math.ceil(remainingSec);
      if (
        wholeSec > 0 &&
        wholeSec <= 30 &&
        lastTickSecondRef.current !== wholeSec
      ) {
        lastTickSecondRef.current = wholeSec;
        const cue: SfxCueKind = wholeSec <= 10 ? "tick_urgent" : "tick";
        playSfxCue(cue, {
          hardMuted: !soundEnabled,
          role: effectiveRole,
          remainingSec: wholeSec,
        });

        if (wholeSec <= 10 && !isDeafHardMuted && soundEnabled) {
          if (subTickTimerRef.current !== null) {
            window.clearTimeout(subTickTimerRef.current);
          }
          subTickTimerRef.current = window.setTimeout(() => {
            playSfxCue("tick_urgent", {
              hardMuted: !soundEnabled,
              role: effectiveRole,
              remainingSec: wholeSec,
            });
            subTickTimerRef.current = null;
          }, 470);
        }
      }
    }

    // 4. Match Win / Loss transition
    if (
      (currentStatus === "won" || currentStatus === "lost") &&
      prevMatchStatusRef.current !== currentStatus
    ) {
      if (currentStatus === "won") {
        playSfxCue("victory", {
          hardMuted: !soundEnabled,
          role: effectiveRole,
        });
      } else {
        playSfxCue("boom", {
          hardMuted: !soundEnabled,
          role: effectiveRole,
        });
        setIsSlapShaking(true);
        if (slapTimerRef.current !== null) {
          window.clearTimeout(slapTimerRef.current);
        }
        slapTimerRef.current = window.setTimeout(() => {
          setIsSlapShaking(false);
          slapTimerRef.current = null;
        }, SLAP_SHAKE_DURATION_MS);
      }

      const summaryKey = `${currentMatchId ?? "match"}:${currentStatus}`;
      if (lastAutoOpenedSummaryKeyRef.current !== summaryKey) {
        lastAutoOpenedSummaryKeyRef.current = summaryKey;
        setIsMatchSummaryOpen(true);
      }
      void refreshAchievements();
    }

    prevMatchStatusRef.current = currentStatus;
  }, [
    chaosState,
    effectiveRole,
    enqueueToast,
    isDeafHardMuted,
    matchRecord,
    refreshAchievements,
    remainingSec,
    roomState,
    soundEnabled,
  ]);

  // Repeating Overheat warning siren strictly for Khỉ Mù while Overheat stays active (FR-07)
  const isBlindOverheatActive =
    roomStatus === "playing" &&
    effectiveRole === "blind" &&
    Boolean(chaosState?.overheat?.active);

  useEffect(() => {
    if (!isBlindOverheatActive || !effectiveSoundEnabled) {
      return;
    }
    const sirenInterval = window.setInterval(() => {
      playSfxCue("overheat", {
        hardMuted: !soundEnabled,
        role: effectiveRole,
      });
    }, 1500);
    return () => window.clearInterval(sirenInterval);
  }, [effectiveRole, effectiveSoundEnabled, isBlindOverheatActive, soundEnabled]);

  /* --- Interactive User Action Handlers --- */
  const handleToggleSound = useCallback(() => {
    if (effectiveRole === "deaf") {
      enqueueToast({
        tone: "warning",
        badgeVi: "Khỉ Điếc • Khóa tắt loa",
        messageVi:
          "Vai trò Khỉ Điếc luôn bị tắt loa hoàn toàn theo luật bất đối xứng của trò chơi.",
        statusCode: null,
      });
      return;
    }
    setSoundEnabled((prev) => {
      const next = !prev;
      if (typeof window !== "undefined" && window.localStorage) {
        try {
          window.localStorage.setItem(SOUND_PREF_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // Ignore
        }
      }
      if (next) {
        unlockSfxAudioContext(false, effectiveRole);
        playSfxCue("button_click", {
          hardMuted: false,
          role: effectiveRole,
        });
      }
      return next;
    });
  }, [effectiveRole, enqueueToast]);

  const handleSelectDemoRole = useCallback(
    (nextRole: SeatRole) => {
      if (!isSeatRole(nextRole)) {
        return;
      }
      setDemoRole(nextRole);
      if (typeof window !== "undefined" && window.sessionStorage) {
        try {
          window.sessionStorage.setItem(DEMO_ROLE_STORAGE_KEY, nextRole);
        } catch {
          // Ignore
        }
      }
      const nextHeader = isDemoMode && isHost ? nextRole : null;
      syncClientDemoRole(nextHeader);
      syncSfxEngineMuteState(!soundEnabled, nextRole);
      void executeStateFetch({
        demoRoleOverride: nextHeader,
        forceImmediate: true,
      });
    },
    [executeStateFetch, isDemoMode, isHost, soundEnabled],
  );

  // Keyboard quick-switch Alt+1 / Alt+2 / Alt+3 for Host in Demo Mode
  useEffect(() => {
    if (!isDemoMode || !isHost) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.altKey) {
        return;
      }
      if (event.key === "1") {
        event.preventDefault();
        handleSelectDemoRole("blind");
      } else if (event.key === "2") {
        event.preventDefault();
        handleSelectDemoRole("deaf");
      } else if (event.key === "3") {
        event.preventDefault();
        handleSelectDemoRole("mute");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSelectDemoRole, isDemoMode, isHost]);

  const handleOpenHostModal = useCallback(() => {
    setIsHostModalOpen(true);
  }, []);

  const handleCloseHostModal = useCallback(() => {
    setIsHostModalOpen(false);
  }, []);

  const handleOpenAchievementsModal = useCallback((tab?: AchievementsTabId) => {
    if (tab === "campaign" || tab === "leaderboard" || tab === "history") {
      setAchievementsTab(tab);
    } else {
      setAchievementsTab("campaign");
    }
    setIsAchievementsModalOpen(true);
  }, []);

  const handleCloseAchievementsModal = useCallback(() => {
    setIsAchievementsModalOpen(false);
  }, []);

  const handleCloseMatchSummary = useCallback(() => {
    setIsMatchSummaryOpen(false);
  }, []);

  const handleUnlockHost = useCallback(
    async (pin: string): Promise<HostUnlockResponse> => {
      const res = await unlockHost(pin);
      if (res.session_token) {
        persistClientSessionToken(res.session_token);
        setKnownSessionToken(res.session_token);
      }
      return res;
    },
    [],
  );

  const handleHostUnlocked = useCallback(
    (res: HostUnlockResponse) => {
      if (res.session_token) {
        persistClientSessionToken(res.session_token);
        setKnownSessionToken(res.session_token);
      }
      void executeStateFetch({ forceImmediate: true });
    },
    [executeStateFetch],
  );

  const handleSelectCampaignLevel = useCallback(
    async (level: number) => {
      await updateHostConfig({ mode: "campaign", campaign_level: level });
      await executeStateFetch({ forceImmediate: true });
    },
    [executeStateFetch],
  );

  const handlePlayAgain = useCallback(async (): Promise<HostStartResponse> => {
    const res = await startMatch();
    await executeStateFetch({ forceImmediate: true });
    return res;
  }, [executeStateFetch]);

  const handleNextCampaignLevel = useCallback(
    async (nextLevel: number) => {
      await updateHostConfig({ mode: "campaign", campaign_level: nextLevel });
      await startMatch();
      await executeStateFetch({ forceImmediate: true });
    },
    [executeStateFetch],
  );

  const handleResetRoom = useCallback(async (): Promise<HostResetResponse> => {
    const res = await resetRoom();
    setIsMatchSummaryOpen(false);
    await executeStateFetch({ forceImmediate: true });
    return res;
  }, [executeStateFetch]);

  const handleKickSeat = useCallback(
    async (seatToKick: SeatRole) => {
      try {
        await kickSeatFallbackAware(seatToKick, knownSessionToken);
        await executeStateFetch({ forceImmediate: true });
      } catch (err) {
        pushErrorToast(err);
      }
    },
    [executeStateFetch, knownSessionToken, pushErrorToast],
  );

  const handleModuleActionResult = useCallback(
    (result: BlindModuleActionResult) => {
      const rec = asRecord(result);
      const actionKind =
        rec && typeof rec.action_type === "string" ? rec.action_type : "";
      playSfxCue(actionKind === "cut_wire" ? "wire_snip" : "button_click", {
        hardMuted: !soundEnabled,
        role: effectiveRole,
      });
    },
    [effectiveRole, soundEnabled],
  );

  const handleChaosActionResult = useCallback(
    (_result: ChaosActionResponse) => {
      playSfxCue("button_click", {
        hardMuted: !soundEnabled,
        role: effectiveRole,
      });
    },
    [effectiveRole, soundEnabled],
  );

  const handleClaimVacatedSeat = useCallback(
    async (seat: SeatRole) => {
      const trimmed = lateJoinName.trim();
      if (trimmed.length < 1 || trimmed.length > 24) {
        setLateJoinErrorVi("Tên hiển thị cần từ 1 đến 24 ký tự (không tính khoảng trắng đầu/cuối).");
        return;
      }
      setLateJoinErrorVi(null);
      setClaimingLateSeat(seat);
      try {
        const tok = await claimSeatFallbackAware(trimmed, seat, knownSessionToken);
        if (tok) {
          setKnownSessionToken(tok);
        }
        await executeStateFetch({ forceImmediate: true });
      } catch (err) {
        const classified = classifyToastFromError(err);
        setLateJoinErrorVi(classified.messageVi);
        pushErrorToast(err);
      } finally {
        setClaimingLateSeat(null);
      }
    },
    [executeStateFetch, knownSessionToken, lateJoinName, pushErrorToast],
  );

  /* --- Determine Active Match View vs Lobby View --- */
  const showCommsDock =
    Boolean(roomState) &&
    roomStatus !== "lobby" &&
    effectiveRole !== null;

  const rootClassName = [
    "bm-app-root",
    showCommsDock ? "bm-app-root--has-dock" : "",
    isSlapShaking ? "bm-app-root--slap-shake" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const modeBadgeVi = useMemo(() => {
    if (!room) {
      return "Sảnh Phòng Chung";
    }
    const baseLabel = GAME_MODE_LABELS_VI[room.mode] ?? "Chiến dịch";
    if (room.mode === "campaign") {
      return `${baseLabel} • Màn ${room.campaign_level}`;
    }
    const diffVi =
      room.random_difficulty === "chaos"
        ? "Hỗn loạn"
        : room.random_difficulty === "medium"
          ? "Căng"
          : "Nhẹ";
    return `${baseLabel} • ${diffVi}`;
  }, [room]);

  return (
    <div className={rootClassName} data-effective-role={effectiveRole ?? "spectator"}>
      <style data-bombanana-app-shell="true">{APP_SHELL_CSS}</style>

      {isSlapShaking && <div className="bm-slap-flash-ring" aria-hidden="true" />}

      {/* Inline 400 / 403 / 409 / Slap Toast Stack */}
      {toasts.length > 0 && (
        <aside
          className="bm-toast-viewport"
          aria-label="Thông báo trạng thái và cảnh báo"
        >
          {toasts.map((toast) => {
            const iconName: AppIconName =
              toast.tone === "slap"
                ? "hand_slap"
                : toast.statusCode === 403
                  ? "shield_off"
                  : toast.statusCode === 409
                    ? "conflict"
                    : "alert";

            return (
              <div
                key={toast.id}
                role="alert"
                aria-live="assertive"
                className={`bm-toast-card bm-toast-card--${toast.tone}`}
              >
                <span
                  style={{
                    marginTop: "0.15rem",
                    color:
                      toast.tone === "slap"
                        ? "var(--brand-primary, #FACC15)"
                        : toast.tone === "warning"
                          ? "var(--status-warning, #F97316)"
                          : "var(--status-danger, #EF4444)",
                  }}
                >
                  <AppSvgIcon name={iconName} size={20} />
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span className="bm-toast-code-pill">{toast.badgeVi}</span>
                  <p
                    style={{
                      marginTop: "0.3rem",
                      fontSize: "0.89rem",
                      lineHeight: 1.42,
                      color: "var(--text-primary, #F8FAFC)",
                    }}
                  >
                    {toast.messageVi}
                  </p>
                </div>
                <button
                  type="button"
                  className="bm-toast-dismiss-btn"
                  onClick={() => dismissToast(toast.id)}
                  aria-label="Đóng thông báo"
                >
                  <AppSvgIcon name="close" size={15} />
                </button>
              </div>
            );
          })}
        </aside>
      )}

      {/* Top Jungle Arcade Header Bar & KPI Strip (T08) */}
      <HeaderBar
        roomState={roomState}
        room={room}
        seats={seats}
        viewer={roomState?.viewer ?? null}
        match={roomState?.match ?? null}
        isHost={isHost}
        seat={viewerSeat}
        viewerSeat={viewerSeat}
        currentSeat={viewerSeat}
        viewerName={viewerName}
        role={effectiveRole}
        effectiveRole={effectiveRole}
        activeRole={effectiveRole}
        roleView={effectiveRole ?? "spectator"}
        remainingSec={remainingSec}
        strikes={strikes}
        maxStrikes={maxStrikes}
        solvedCount={solvedModulesCount}
        solvedModulesCount={solvedModulesCount}
        totalModules={totalModulesCount}
        totalModulesCount={totalModulesCount}
        soundEnabled={effectiveSoundEnabled}
        isSoundEnabled={effectiveSoundEnabled}
        audioEnabled={effectiveSoundEnabled}
        muted={!effectiveSoundEnabled}
        isMuted={!effectiveSoundEnabled}
        audioMuted={!effectiveSoundEnabled}
        sfxMuted={!effectiveSoundEnabled}
        isDeaf={isDeafHardMuted}
        isDeafMuted={isDeafHardMuted}
        deafLockedMute={isDeafHardMuted}
        onToggleSound={handleToggleSound}
        onToggleMute={handleToggleSound}
        onToggleAudio={handleToggleSound}
        onToggleVolume={handleToggleSound}
        demoMode={isDemoMode}
        isDemoMode={isDemoMode}
        demoRole={activeDemoHeader}
        activeDemoRole={activeDemoHeader}
        selectedDemoRole={activeDemoHeader}
        onSelectDemoRole={handleSelectDemoRole}
        onDemoRoleChange={handleSelectDemoRole}
        onChangeDemoRole={handleSelectDemoRole}
        onSwitchDemoRole={handleSelectDemoRole}
        onSetDemoRole={handleSelectDemoRole}
        onOpenHostModal={handleOpenHostModal}
        onOpenHostPin={handleOpenHostModal}
        onOpenHostPinModal={handleOpenHostModal}
        onOpenUnlockHost={handleOpenHostModal}
        onOpenAchievementsModal={handleOpenAchievementsModal}
        onOpenAchievements={handleOpenAchievementsModal}
        onOpenLeaderboard={() => handleOpenAchievementsModal("leaderboard")}
        onOpenMatchSummary={() => setIsMatchSummaryOpen(true)}
        onKickSeat={handleKickSeat}
        onKick={handleKickSeat}
        onResetRoom={handleResetRoom}
        onRefreshState={handleRefreshState}
        onError={handleComponentError}
      />

      {/* Main Responsive Workspace */}
      <main className="bm-main-container">
        {/* Resilient Network Reconnecting Banner */}
        {pollFailureCount >= 3 && roomState !== null && (
          <div className="bm-inline-banner bm-inline-banner--net" role="status">
            <div style={{ display: "flex", alignItems: "center", gap: "0.65rem" }}>
              <AppSvgIcon name="wifi_warn" size={20} />
              <span style={{ fontSize: "0.9rem", fontWeight: 600 }}>
                Đường truyền đang chập chờn — hệ thống vẫn tự động đồng bộ lại mỗi 350ms...
              </span>
            </div>
            <button
              type="button"
              className="arcade-btn"
              style={{ minHeight: "36px", padding: "0.35rem 0.85rem", fontSize: "0.84rem" }}
              onClick={() => void handleRefreshState()}
            >
              <AppSvgIcon name="refresh" size={15} />
              <span>Đồng bộ ngay</span>
            </button>
          </div>
        )}

        {/* Host Solo Demo Mode Perspective Quick-Switcher Strip during Active Match */}
        {roomState !== null && roomStatus !== "lobby" && isDemoMode && isHost && (
          <section
            className="bm-inline-banner bm-inline-banner--demo"
            aria-label="Chuyển nhanh góc nhìn Chế độ Demo 1 người"
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
              <AppSvgIcon name="eye" size={19} />
              <div>
                <strong style={{ fontSize: "0.92rem", color: "#FEF08A" }}>
                  Chế độ Demo 1 người (X-Demo-Role)
                </strong>
                <span
                  style={{
                    display: "block",
                    fontSize: "0.8rem",
                    color: "var(--text-secondary, #E2E8F0)",
                  }}
                >
                  Bấm chuyển nhanh 3 ghế để kiểm chứng góc nhìn bất đối xứng (Phím tắt Alt+1/2/3).
                </span>
              </div>
            </div>

            <div className="bm-demo-role-pills" role="group" aria-label="Chọn góc nhìn Demo">
              {SEAT_ROLES.map((role, index) => {
                const meta = ROLE_META_VI[role];
                const isSelected = demoRole === role;
                return (
                  <button
                    key={role}
                    type="button"
                    className="bm-demo-role-btn"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectDemoRole(role)}
                  >
                    <RoleMonkeyIcon role={role} size={20} />
                    <span>
                      {index + 1}. {meta.name}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Match Finished Quick Action Callout when Summary Modal is Dismissed */}
        {roomState !== null &&
          matchOutcome !== null &&
          !isMatchSummaryOpen && (
            <section
              className={`bm-inline-banner ${
                matchOutcome === "won"
                  ? "bm-inline-banner--won"
                  : "bm-inline-banner--lost"
              }`}
              role="status"
            >
              <div>
                <strong
                  style={{
                    fontSize: "1rem",
                    color:
                      matchOutcome === "won"
                        ? "var(--status-success, #4ADE80)"
                        : "var(--status-danger, #EF4444)",
                  }}
                >
                  {matchOutcome === "won"
                    ? "VÁN ĐẤU KẾT THÚC: GỠ BOM THÀNH CÔNG!"
                    : "VÁN ĐẤU KẾT THÚC: QUẢ BOM ĐÃ PHÁT NỔ!"}
                </strong>
                <span
                  style={{
                    display: "block",
                    fontSize: "0.84rem",
                    color: "var(--text-secondary, #E2E8F0)",
                  }}
                >
                  {modeBadgeVi} • Đã lưu kết quả vào SQLite.
                </span>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="arcade-btn"
                  onClick={() => setIsMatchSummaryOpen(true)}
                >
                  <AppSvgIcon name="trophy" size={16} />
                  <span>Xem tổng kết trận</span>
                </button>
                {isHost && (
                  <>
                    <button
                      type="button"
                      className="arcade-btn"
                      onClick={() => {
                        void handleResetRoom().catch(pushErrorToast);
                      }}
                    >
                      <AppSvgIcon name="refresh" size={16} />
                      <span>Reset về Sảnh</span>
                    </button>
                    <button
                      type="button"
                      className="arcade-btn arcade-btn--primary"
                      onClick={() => {
                        void handlePlayAgain().catch(pushErrorToast);
                      }}
                    >
                      <AppSvgIcon name="play" size={16} />
                      <span>Chơi lại ngay</span>
                    </button>
                  </>
                )}
              </div>
            </section>
          )}

        {/* Primary View Router: Initial Loading / Fatal Error / Lobby / Role Cockpits */}
        {isInitialLoading && roomState === null ? (
          <section
            className="bm-state-card"
            aria-busy="true"
            aria-label="Đang tải trạng thái phòng chung"
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
              <div
                className="skeleton-block"
                style={{ width: "48px", height: "48px", borderRadius: "14px" }}
              />
              <div style={{ flex: 1 }}>
                <h1 style={{ fontSize: "1.25rem", margin: 0 }}>
                  Đang kết nối Sảnh Phòng Chung BOMBANANA!...
                </h1>
                <p
                  style={{
                    margin: "0.25rem 0 0",
                    fontSize: "0.9rem",
                    color: "var(--text-muted, #94A3B8)",
                  }}
                >
                  Đang đồng bộ ghế ngồi 3 chú khỉ, tiến độ Chiến dịch và trạng thái quả bom.
                </p>
              </div>
            </div>
            <div className="bm-skeleton-grid">
              <div className="skeleton-block" style={{ height: "210px" }} />
              <div className="skeleton-block" style={{ height: "210px" }} />
              <div className="skeleton-block" style={{ height: "210px" }} />
            </div>
          </section>
        ) : roomState === null ? (
          <section className="bm-state-card" role="alert">
            <div style={{ display: "flex", alignItems: "flex-start", gap: "0.85rem" }}>
              <span style={{ color: "var(--status-danger, #EF4444)", marginTop: "0.15rem" }}>
                <AppSvgIcon name="wifi_warn" size={28} />
              </span>
              <div>
                <h1 style={{ fontSize: "1.3rem", margin: 0 }}>
                  Không thể tải trạng thái phòng chung
                </h1>
                <p
                  style={{
                    margin: "0.4rem 0 0",
                    fontSize: "0.94rem",
                    color: "var(--text-secondary, #E2E8F0)",
                  }}
                >
                  {fatalLoadError ??
                    "Máy chủ hiện chưa phản hồi /api/state. Vui lòng kiểm tra kết nối và thử lại."}
                </p>
              </div>
            </div>
            <div>
              <button
                type="button"
                className="arcade-btn arcade-btn--primary"
                onClick={() => {
                  setIsInitialLoading(true);
                  void handleRefreshState();
                }}
              >
                <AppSvgIcon name="refresh" size={17} />
                <span>Thử kết nối lại ngay</span>
              </button>
            </div>
          </section>
        ) : roomStatus === "lobby" ? (
          <LobbyView
            roomState={roomState}
            room={room}
            seats={seats}
            viewer={roomState.viewer}
            achievements={achievementsData}
            unlockedLevels={unlockedLevels}
            campaignProgress={achievementsData?.campaign_progress}
            isHost={isHost}
            seat={viewerSeat}
            viewerSeat={viewerSeat}
            currentSeat={viewerSeat}
            viewerName={viewerName}
            displayName={viewerName}
            demoMode={isDemoMode}
            demoRole={activeDemoHeader}
            sessionToken={knownSessionToken}
            onSelectDemoRole={handleSelectDemoRole}
            onDemoRoleChange={handleSelectDemoRole}
            onChangeDemoRole={handleSelectDemoRole}
            onOpenHostModal={handleOpenHostModal}
            onOpenHostPin={handleOpenHostModal}
            onOpenHostPinModal={handleOpenHostModal}
            onOpenAchievementsModal={handleOpenAchievementsModal}
            onOpenAchievements={handleOpenAchievementsModal}
            onRefreshState={handleRefreshState}
            onStateUpdated={handleRefreshState}
            onError={handleComponentError}
          />
        ) : effectiveRole === "blind" ? (
          <BlindCockpit
            roomState={roomState}
            match={roomState.match}
            chaos={chaosState}
            quickChats={roomState.comms?.quick_chats ?? null}
            comms={roomState.comms}
            remainingSec={remainingSec}
            disabled={roomStatus !== "playing"}
            demoRole={activeDemoHeader}
            onRefreshState={handleRefreshState}
            onActionResult={handleModuleActionResult}
            onChaosResult={handleChaosActionResult}
            onError={handleComponentError}
          />
        ) : effectiveRole === "deaf" ? (
          <DeafCockpit
            roomState={roomState}
            match={roomState.match}
            chaos={chaosState}
            comms={roomState.comms}
            muteGestures={roomState.comms?.mute_gestures ?? null}
            svgStrokes={roomState.comms?.svg_strokes ?? null}
            remainingSec={remainingSec}
            disabled={roomStatus !== "playing"}
            demoRole={activeDemoHeader}
            onRefreshState={handleRefreshState}
            onChaosResult={handleChaosActionResult}
            onError={handleComponentError}
          />
        ) : effectiveRole === "mute" ? (
          <MuteCockpit
            roomState={roomState}
            match={roomState.match}
            manual={matchRecord?.manual ?? null}
            comms={roomState.comms}
            muteGestures={roomState.comms?.mute_gestures ?? null}
            svgStrokes={roomState.comms?.svg_strokes ?? null}
            slapEvents={roomState.comms?.slap_events ?? null}
            strikes={strikes}
            maxStrikes={maxStrikes}
            remainingSec={remainingSec}
            disabled={roomStatus !== "playing"}
            demoRole={activeDemoHeader}
            sessionToken={knownSessionToken}
            onRefreshState={handleRefreshState}
            onError={handleComponentError}
          />
        ) : (
          /* Spectator / Unseated Late-Joiner View during Active Match */
          <section
            className="bm-state-card"
            aria-label="Theo dõi trận đấu đang diễn ra"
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
              <div>
                <span className="arcade-pill" style={{ marginBottom: "0.45rem" }}>
                  {modeBadgeVi}
                </span>
                <h2 style={{ fontSize: "1.35rem", margin: 0 }}>
                  Phi đội 3 chú khỉ đang trong ca gỡ bom!
                </h2>
                <p
                  style={{
                    margin: "0.3rem 0 0",
                    fontSize: "0.92rem",
                    color: "var(--text-secondary, #E2E8F0)",
                  }}
                >
                  Bạn đang ở góc nhìn Khán giả chưa chọn ghế. Nếu có ghế trống do mất kết nối
                  quá 25 giây, bạn có thể nhập tên để vào hỗ trợ ngay.
                </p>
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "1rem",
                  padding: "0.75rem 1rem",
                  borderRadius: "16px",
                  background: "var(--bg-surface-inset, #0C100E)",
                  border: "1.5px solid var(--border-subtle, #394B3F)",
                }}
              >
                <LedCountdownTimer
                  remainingSec={remainingSec ?? 0}
                  size="sm"
                  tone={(remainingSec ?? 99) <= 30 ? "danger" : "normal"}
                />
                <StrikeIndicatorsSvg
                  strikes={strikes}
                  maxStrikes={maxStrikes}
                  size={20}
                />
              </div>
            </div>

            {seats && SEAT_ROLES.some((r) => !seats[r]?.occupied) && (
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.45rem",
                  maxWidth: "420px",
                }}
              >
                <label
                  htmlFor={lateJoinInputId}
                  style={{
                    fontFamily: "var(--font-heading, sans-serif)",
                    fontWeight: 600,
                    fontSize: "0.92rem",
                  }}
                >
                  Tên hiển thị để trám vào ghế trống (1–24 ký tự)
                </label>
                <input
                  id={lateJoinInputId}
                  type="text"
                  className="arcade-input"
                  maxLength={24}
                  placeholder="Nhập biệt danh của bạn..."
                  value={lateJoinName}
                  onChange={(e) => {
                    setLateJoinName(e.target.value);
                    if (lateJoinErrorVi) {
                      setLateJoinErrorVi(null);
                    }
                  }}
                />
                {lateJoinErrorVi && (
                  <span
                    role="alert"
                    style={{
                      fontSize: "0.84rem",
                      color: "#FCA5A5",
                      fontWeight: 600,
                    }}
                  >
                    {lateJoinErrorVi}
                  </span>
                )}
              </div>
            )}

            {seats && (
              <div className="bm-spectator-seats-grid">
                {SEAT_ROLES.map((role) => {
                  const occ = seats[role];
                  const meta = ROLE_META_VI[role];
                  const isOccupied = Boolean(occ?.occupied);
                  return (
                    <div key={role} className="bm-spectator-seat-box">
                      <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
                        <RoleMonkeyIcon role={role} size={30} />
                        <div>
                          <strong style={{ fontSize: "0.98rem" }}>{meta.name}</strong>
                          <span
                            style={{
                              display: "block",
                              fontSize: "0.78rem",
                              color: "var(--text-muted, #94A3B8)",
                            }}
                          >
                            {meta.epithet}
                          </span>
                        </div>
                      </div>
                      <div style={{ fontSize: "0.88rem" }}>
                        {isOccupied ? (
                          <span>
                            Đang ngồi: <strong>{occ.display_name}</strong>
                          </span>
                        ) : (
                          <span style={{ color: "var(--brand-accent, #4ADE80)" }}>
                            Ghế đang trống
                          </span>
                        )}
                      </div>
                      {!isOccupied && (
                        <button
                          type="button"
                          className="arcade-btn arcade-btn--primary"
                          disabled={claimingLateSeat !== null}
                          onClick={() => void handleClaimVacatedSeat(role)}
                        >
                          <span>
                            {claimingLateSeat === role
                              ? "Đang vào ghế..."
                              : `Vào ghế ${meta.name}`}
                          </span>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", gap: "0.65rem" }}>
              <button
                type="button"
                className="arcade-btn"
                onClick={handleOpenHostModal}
              >
                <AppSvgIcon name="key" size={16} />
                <span>
                  {isHost ? "Quyền Chủ phòng (Đã mở)" : "Mở khóa Chủ phòng (PIN)"}
                </span>
              </button>
              <button
                type="button"
                className="arcade-btn"
                onClick={() => handleOpenAchievementsModal("campaign")}
              >
                <AppSvgIcon name="trophy" size={16} />
                <span>Bảng thành tích &amp; Kỷ lục</span>
              </button>
              {isHost && (
                <button
                  type="button"
                  className="arcade-btn"
                  onClick={() => {
                    void handleResetRoom().catch(pushErrorToast);
                  }}
                >
                  <AppSvgIcon name="refresh" size={16} />
                  <span>Reset phòng về Sảnh</span>
                </button>
              )}
            </div>
          </section>
        )}
      </main>

      {/* Bottom Push-to-Talk Walkie-Talkie & Deaf Quick-Chat Dock (T10) */}
      {showCommsDock && (
        <FlexibleCommsDock
          roomState={roomState}
          role={effectiveRole}
          effectiveRole={effectiveRole}
          seat={viewerSeat}
          demoRole={activeDemoHeader}
          sessionToken={knownSessionToken}
          comms={roomState?.comms ?? null}
          voiceClips={roomState?.comms?.voice_clips ?? null}
          quickChats={roomState?.comms?.quick_chats ?? null}
          soundEnabled={effectiveSoundEnabled}
          audioMuted={!effectiveSoundEnabled}
          disabled={roomStatus !== "playing" || effectiveRole === null}
          enableSpacebarPtt={
            roomStatus === "playing" &&
            !anyModalOpen &&
            effectiveRole !== "mute" &&
            effectiveRole !== null
          }
          onRefreshState={handleRefreshState}
          onError={handleComponentError}
        />
      )}

      {/* Unified Modals: Host PIN, Achievements/Leaderboard/History & Win/Loss Summary */}
      <Modals
        roomState={roomState}
        room={room}
        seats={seats}
        viewer={roomState?.viewer ?? null}
        match={roomState?.match ?? null}
        isHost={isHost}
        isHostModalOpen={isHostModalOpen}
        onCloseHostModal={handleCloseHostModal}
        onUnlockHost={handleUnlockHost}
        onHostUnlocked={handleHostUnlocked}
        isAchievementsModalOpen={isAchievementsModalOpen}
        onCloseAchievementsModal={handleCloseAchievementsModal}
        initialAchievementsTab={achievementsTab}
        achievementsData={achievementsData}
        onSelectCampaignLevel={handleSelectCampaignLevel}
        isMatchSummaryModalOpen={isMatchSummaryOpen}
        onCloseMatchSummaryModal={handleCloseMatchSummary}
        onOpenHostModal={handleOpenHostModal}
        onOpenAchievementsModal={handleOpenAchievementsModal}
        onPlayAgain={handlePlayAgain}
        onNextCampaignLevel={handleNextCampaignLevel}
        onResetRoom={handleResetRoom}
        onRefreshState={handleRefreshState}
        onError={handleComponentError}
      />
    </div>
  );
};

export default App;
