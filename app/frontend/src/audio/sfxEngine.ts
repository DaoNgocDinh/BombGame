/**
 * Procedural Web Audio API sound effects synthesizer for BOMBANANA! (FR-07, FR-08, ADR-05)
 * - Zero external MP3/audio assets: synthesizes all 8 arcade SFX in real time.
 * - UI mute toggle persisted per session + strict hard-mute enforcement when effectiveRole === "deaf".
 */

import { useCallback, useEffect, useState } from "react";
import type { RoleViewType, SeatRole } from "../types/game";

export type SfxId =
  | "countdown_tick"
  | "wire_snip"
  | "button_click"
  | "slap_bop"
  | "blackout"
  | "overheat_siren"
  | "boom"
  | "victory";

export type ButtonClickVariant = "tap" | "hold" | "release" | "error";

export interface PlaySfxOptions {
  remainingSec?: number;
  urgency?: number;
  buttonVariant?: ButtonClickVariant;
}

export interface SfxEngineSnapshot {
  userMuted: boolean;
  hardMuted: boolean;
  effectiveMuted: boolean;
  effectiveRole: SeatRole | RoleViewType | null;
  masterVolume: number;
  audioSupported: boolean;
}

export type SfxEngineListener = (snapshot: SfxEngineSnapshot) => void;

export const SFX_MUTE_STORAGE_KEY = "bombanana.sfx_user_muted";
export const URGENT_COUNTDOWN_THRESHOLD_SEC = 30;

type WebkitWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") {
    return null;
  }
  if (typeof window.AudioContext === "function") {
    return window.AudioContext;
  }
  const webkitCtor = (window as WebkitWindow).webkitAudioContext;
  return typeof webkitCtor === "function" ? webkitCtor : null;
}

function readPersistedMute(): boolean {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage.getItem(SFX_MUTE_STORAGE_KEY) === "1";
    }
  } catch {
    // Ignore restricted sessionStorage errors.
  }
  return false;
}

function writePersistedMute(muted: boolean): void {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      if (muted) {
        window.sessionStorage.setItem(SFX_MUTE_STORAGE_KEY, "1");
      } else {
        window.sessionStorage.removeItem(SFX_MUTE_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore restricted sessionStorage errors.
  }
}

/**
 * Compute accelerating countdown tick interval (ms) when remaining time is <= 30s.
 * Accelerates smoothly from ~950ms at 30s down to ~125ms in the final 2 seconds.
 */
export function computeCountdownTickIntervalMs(remainingSec: number): number {
  const clamped = clamp(remainingSec, 0, URGENT_COUNTDOWN_THRESHOLD_SEC);
  if (clamped <= 2.5) {
    return 125;
  }
  if (clamped <= 5) {
    return 185;
  }
  if (clamped <= 10) {
    return 290;
  }
  if (clamped <= 18) {
    return 480;
  }
  const ratio = (clamped - 18) / (URGENT_COUNTDOWN_THRESHOLD_SEC - 18);
  return Math.round(520 + ratio * 430);
}

export class SfxEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBufferCache: AudioBuffer | null = null;

  private userMuted: boolean = readPersistedMute();
  private effectiveRole: SeatRole | RoleViewType | null = null;
  private masterVolume = 0.84;

  private lastCountdownTickAtMs = 0;
  private lastOverheatSirenAtMs = 0;
  private readonly listeners = new Set<SfxEngineListener>();

  public isAudioSupported(): boolean {
    return getAudioContextConstructor() !== null;
  }

  /**
   * Deaf monkey (Khỉ Điếc) is permanently hard-muted at all times (FR-08, ADR-05).
   */
  public isHardMuted(): boolean {
    return this.effectiveRole === "deaf";
  }

  public isUserMuted(): boolean {
    return this.userMuted;
  }

  public isMuted(): boolean {
    return this.isHardMuted() || this.userMuted;
  }

  public getEffectiveRole(): SeatRole | RoleViewType | null {
    return this.effectiveRole;
  }

  public getSnapshot(): SfxEngineSnapshot {
    const hardMuted = this.isHardMuted();
    return {
      userMuted: this.userMuted,
      hardMuted,
      effectiveMuted: hardMuted || this.userMuted,
      effectiveRole: this.effectiveRole,
      masterVolume: this.masterVolume,
      audioSupported: this.isAudioSupported(),
    };
  }

  public subscribe(listener: SfxEngineListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitChange(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private syncMasterGainImmediate(): void {
    if (!this.ctx || !this.masterGain) {
      return;
    }
    const now = this.ctx.currentTime;
    const targetGain = this.isMuted() ? 0 : this.masterVolume;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(targetGain, now);
  }

  /**
   * Update the active player role perspective.
   * Immediately clamps master gain to 0 when role === "deaf".
   */
  public setEffectiveRole(
    role: SeatRole | RoleViewType | null | undefined,
  ): void {
    const normalized = role ?? null;
    if (this.effectiveRole === normalized) {
      return;
    }
    this.effectiveRole = normalized;
    if (normalized === "deaf") {
      this.lastCountdownTickAtMs = 0;
      this.lastOverheatSirenAtMs = 0;
    }
    this.syncMasterGainImmediate();
    this.emitChange();
  }

  /**
   * Update user UI volume mute preference (has no sound effect while role === "deaf").
   */
  public setUserMuted(muted: boolean): void {
    const next = Boolean(muted);
    if (this.userMuted === next) {
      return;
    }
    this.userMuted = next;
    writePersistedMute(next);
    this.syncMasterGainImmediate();
    this.emitChange();
  }

  public setMuted(muted: boolean): void {
    this.setUserMuted(muted);
  }

  /**
   * Toggle UI mute state. When effectiveRole === "deaf", hard-mute remains enforced.
   */
  public toggleMute(): boolean {
    if (this.isHardMuted()) {
      this.syncMasterGainImmediate();
      this.emitChange();
      return true;
    }
    const nextMuted = !this.userMuted;
    this.setUserMuted(nextMuted);
    if (!nextMuted) {
      this.playButtonClick("tap");
    }
    return this.isMuted();
  }

  public setMasterVolume(volume: number): void {
    const next = clamp(volume, 0, 1);
    if (this.masterVolume === next) {
      return;
    }
    this.masterVolume = next;
    this.syncMasterGainImmediate();
    this.emitChange();
  }

  public async unlockAudio(): Promise<boolean> {
    if (this.isHardMuted()) {
      return false;
    }
    const ctx = this.ensureContext();
    if (!ctx) {
      return false;
    }
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    return ctx.state === "running";
  }

  private ensureContext(): AudioContext | null {
    if (this.isMuted()) {
      return null;
    }
    const AudioCtor = getAudioContextConstructor();
    if (!AudioCtor) {
      return null;
    }

    if (!this.ctx || this.ctx.state === "closed") {
      try {
        const ctx = new AudioCtor();
        const masterGain = ctx.createGain();
        masterGain.gain.setValueAtTime(
          this.isMuted() ? 0 : this.masterVolume,
          ctx.currentTime,
        );

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-14, ctx.currentTime);
        compressor.knee.setValueAtTime(18, ctx.currentTime);
        compressor.ratio.setValueAtTime(6, ctx.currentTime);
        compressor.attack.setValueAtTime(0.003, ctx.currentTime);
        compressor.release.setValueAtTime(0.18, ctx.currentTime);

        compressor.connect(masterGain);
        masterGain.connect(ctx.destination);

        this.ctx = ctx;
        this.masterGain = masterGain;
        this.compressor = compressor;
        this.noiseBufferCache = null;
      } catch {
        return null;
      }
    }

    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {
        // Will resume cleanly on next user gesture.
      });
    }

    this.syncMasterGainImmediate();
    return this.ctx;
  }

  private getDestination(): AudioNode | null {
    return this.compressor ?? this.masterGain;
  }

  private getWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (
      this.noiseBufferCache &&
      this.noiseBufferCache.sampleRate === ctx.sampleRate
    ) {
      return this.noiseBufferCache;
    }
    const durationSec = 1.6;
    const frameCount = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frameCount; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBufferCache = buffer;
    return buffer;
  }

  private playNoiseBurst(
    ctx: AudioContext,
    dest: AudioNode,
    params: {
      startTime: number;
      duration: number;
      filterType: BiquadFilterType;
      freqStart: number;
      freqEnd?: number;
      q?: number;
      peakGain: number;
    },
  ): void {
    const source = ctx.createBufferSource();
    source.buffer = this.getWhiteNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = params.filterType;
    filter.frequency.setValueAtTime(params.freqStart, params.startTime);
    if (params.freqEnd !== undefined && params.freqEnd > 0) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(20, params.freqEnd),
        params.startTime + params.duration,
      );
    }
    if (params.q !== undefined) {
      filter.Q.setValueAtTime(params.q, params.startTime);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, params.startTime);
    gain.gain.linearRampToValueAtTime(
      params.peakGain,
      params.startTime + Math.min(0.008, params.duration * 0.25),
    );
    gain.gain.exponentialRampToValueAtTime(
      0.0001,
      params.startTime + params.duration,
    );

    source.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    source.start(params.startTime);
    source.stop(params.startTime + params.duration + 0.01);
  }

  /* ------------------------------------------------------------------------
   * 1. Accelerating Countdown Tick (< 30s)
   * ------------------------------------------------------------------------ */
  public playCountdownTick(remainingSec = 15): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const urgency = clamp(
      (URGENT_COUNTDOWN_THRESHOLD_SEC - clamp(remainingSec, 0, 30)) /
        URGENT_COUNTDOWN_THRESHOLD_SEC,
      0,
      1,
    );
    const now = ctx.currentTime;
    const baseFreq = 680 + urgency * 560;

    // Primary quartz tick pulse
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = urgency > 0.65 ? "square" : "triangle";
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.68, now + 0.052);

    const peak = 0.16 + urgency * 0.14;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + 0.06);

    // Crisp mechanical escapement transient
    this.playNoiseBurst(ctx, dest, {
      startTime: now,
      duration: 0.018,
      filterType: "bandpass",
      freqStart: 2300 + urgency * 1100,
      q: 3.0,
      peakGain: 0.08 + urgency * 0.06,
    });

    // High-urgency secondary ping under 10 seconds
    if (remainingSec <= 10) {
      const hiOsc = ctx.createOscillator();
      const hiGain = ctx.createGain();
      hiOsc.type = "sine";
      hiOsc.frequency.setValueAtTime(1420 + urgency * 420, now + 0.038);
      hiGain.gain.setValueAtTime(0.0001, now + 0.038);
      hiGain.gain.linearRampToValueAtTime(0.11, now + 0.042);
      hiGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
      hiOsc.connect(hiGain);
      hiGain.connect(dest);
      hiOsc.start(now + 0.038);
      hiOsc.stop(now + 0.09);
    }
  }

  /**
   * Time-driven helper that automatically triggers accelerating ticks when 0 < remainingSec <= 30.
   */
  public syncCountdownTick(
    remainingSec: number | null | undefined,
    isPlaying = true,
  ): void {
    if (
      this.isMuted() ||
      !isPlaying ||
      remainingSec === null ||
      remainingSec === undefined ||
      remainingSec <= 0 ||
      remainingSec > URGENT_COUNTDOWN_THRESHOLD_SEC
    ) {
      this.lastCountdownTickAtMs = 0;
      return;
    }

    const nowMs =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    const intervalMs = computeCountdownTickIntervalMs(remainingSec);
    if (
      this.lastCountdownTickAtMs === 0 ||
      nowMs - this.lastCountdownTickAtMs >= intervalMs
    ) {
      this.lastCountdownTickAtMs = nowMs;
      this.playCountdownTick(remainingSec);
    }
  }

  /* ------------------------------------------------------------------------
   * 2. Wire Snip
   * ------------------------------------------------------------------------ */
  public playWireSnip(): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const now = ctx.currentTime;

    // Scissor blade metallic shear
    this.playNoiseBurst(ctx, dest, {
      startTime: now,
      duration: 0.045,
      filterType: "bandpass",
      freqStart: 3400,
      freqEnd: 1700,
      q: 2.4,
      peakGain: 0.28,
    });

    // Metallic snap ping
    const snapOsc = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snapOsc.type = "triangle";
    snapOsc.frequency.setValueAtTime(2480, now);
    snapOsc.frequency.exponentialRampToValueAtTime(590, now + 0.062);

    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.linearRampToValueAtTime(0.26, now + 0.003);
    snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);

    snapOsc.connect(snapGain);
    snapGain.connect(dest);
    snapOsc.start(now);
    snapOsc.stop(now + 0.072);

    // Severed wire tension recoil
    const recoilOsc = ctx.createOscillator();
    const recoilGain = ctx.createGain();
    recoilOsc.type = "sine";
    recoilOsc.frequency.setValueAtTime(430, now + 0.024);
    recoilOsc.frequency.exponentialRampToValueAtTime(175, now + 0.1);

    recoilGain.gain.setValueAtTime(0.0001, now + 0.024);
    recoilGain.gain.linearRampToValueAtTime(0.15, now + 0.03);
    recoilGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.105);

    recoilOsc.connect(recoilGain);
    recoilGain.connect(dest);
    recoilOsc.start(now + 0.024);
    recoilOsc.stop(now + 0.11);
  }

  /* ------------------------------------------------------------------------
   * 3. Button Click (tap / hold / release / error)
   * ------------------------------------------------------------------------ */
  public playButtonClick(variant: ButtonClickVariant = "tap"): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const now = ctx.currentTime;

    if (variant === "error") {
      // Harsh dual-oscillator strike buzzer
      const freqs = [164, 131];
      for (const freq of freqs) {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(freq, now);
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(820, now);

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.18, now + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(dest);
        osc.start(now);
        osc.stop(now + 0.25);
      }
      return;
    }

    const startFreq =
      variant === "release" ? 330 : variant === "hold" ? 640 : 960;
    const endFreq =
      variant === "release" ? 890 : variant === "hold" ? 235 : 310;
    const duration = variant === "hold" ? 0.065 : 0.045;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.24, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + duration + 0.01);

    // Tactile housing thump
    const thumpOsc = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thumpOsc.type = "sine";
    thumpOsc.frequency.setValueAtTime(185, now);
    thumpOsc.frequency.exponentialRampToValueAtTime(88, now + 0.038);
    thumpGain.gain.setValueAtTime(0.0001, now);
    thumpGain.gain.linearRampToValueAtTime(0.14, now + 0.003);
    thumpGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
    thumpOsc.connect(thumpGain);
    thumpGain.connect(dest);
    thumpOsc.start(now);
    thumpOsc.stop(now + 0.046);
  }

  /* ------------------------------------------------------------------------
   * 4. Slap BOP (Khỉ Câm tát đồng đội — BỐP!)
   * ------------------------------------------------------------------------ */
  public playSlapBop(): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const now = ctx.currentTime;

    // Sharp palm-slap crack
    this.playNoiseBurst(ctx, dest, {
      startTime: now,
      duration: 0.062,
      filterType: "bandpass",
      freqStart: 1650,
      freqEnd: 780,
      q: 1.7,
      peakGain: 0.36,
    });

    // Comic punchy "BOP" pitch drop
    const bopOsc = ctx.createOscillator();
    const bopGain = ctx.createGain();
    bopOsc.type = "triangle";
    bopOsc.frequency.setValueAtTime(410, now);
    bopOsc.frequency.exponentialRampToValueAtTime(64, now + 0.13);

    bopGain.gain.setValueAtTime(0.0001, now);
    bopGain.gain.linearRampToValueAtTime(0.38, now + 0.005);
    bopGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    bopOsc.connect(bopGain);
    bopGain.connect(dest);
    bopOsc.start(now);
    bopOsc.stop(now + 0.15);

    // Hollow cheek pop harmonic
    const popOsc = ctx.createOscillator();
    const popGain = ctx.createGain();
    popOsc.type = "sine";
    popOsc.frequency.setValueAtTime(790, now + 0.006);
    popOsc.frequency.exponentialRampToValueAtTime(220, now + 0.06);
    popGain.gain.setValueAtTime(0.0001, now + 0.006);
    popGain.gain.linearRampToValueAtTime(0.2, now + 0.012);
    popGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
    popOsc.connect(popGain);
    popGain.connect(dest);
    popOsc.start(now + 0.006);
    popOsc.stop(now + 0.07);
  }

  /* ------------------------------------------------------------------------
   * 5. Blackout Power-Down (Cúp điện)
   * ------------------------------------------------------------------------ */
  public playBlackoutPowerDown(): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const now = ctx.currentTime;

    // Breaker spark pop
    this.playNoiseBurst(ctx, dest, {
      startTime: now,
      duration: 0.055,
      filterType: "bandpass",
      freqStart: 2200,
      freqEnd: 650,
      q: 2.1,
      peakGain: 0.22,
    });

    // Generator turbine droop
    const sawOsc = ctx.createOscillator();
    const subOsc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    sawOsc.type = "sawtooth";
    sawOsc.frequency.setValueAtTime(420, now);
    sawOsc.frequency.exponentialRampToValueAtTime(38, now + 0.68);

    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(210, now);
    subOsc.frequency.exponentialRampToValueAtTime(28, now + 0.68);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1900, now);
    filter.frequency.exponentialRampToValueAtTime(92, now + 0.68);
    filter.Q.setValueAtTime(2.5, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);

    sawOsc.connect(filter);
    subOsc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    sawOsc.start(now);
    subOsc.start(now);
    sawOsc.stop(now + 0.72);
    subOsc.stop(now + 0.72);
  }

  /* ------------------------------------------------------------------------
   * 6. Overheat Siren (Cảnh báo chuối quá nhiệt)
   * ------------------------------------------------------------------------ */
  public playOverheatSiren(urgency = 0.5): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const u = clamp(urgency, 0, 1);
    const now = ctx.currentTime;
    const cycleDur = 0.17 - u * 0.045;
    const totalDur = cycleDur * 2;
    const lowFreq = 760 + u * 120;
    const highFreq = 1160 + u * 220;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(lowFreq, now);
    osc.frequency.linearRampToValueAtTime(highFreq, now + cycleDur * 0.82);
    osc.frequency.setValueAtTime(lowFreq * 1.03, now + cycleDur);
    osc.frequency.linearRampToValueAtTime(
      highFreq * 1.05,
      now + totalDur * 0.92,
    );

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(2700, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.22 + u * 0.08, now + 0.012);
    gain.gain.setValueAtTime(0.2 + u * 0.08, now + totalDur - 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    osc.start(now);
    osc.stop(now + totalDur + 0.015);
  }

  /**
   * Rate-limited overheat alarm helper suitable for 350ms polling cycles (Blind role).
   */
  public syncOverheatSiren(
    active: boolean,
    remainingWindowSec?: number | null,
    totalWindowSec?: number | null,
  ): void {
    if (this.isMuted() || !active) {
      this.lastOverheatSirenAtMs = 0;
      return;
    }
    const total =
      totalWindowSec && totalWindowSec > 0 ? totalWindowSec : 14;
    const rem =
      remainingWindowSec !== null && remainingWindowSec !== undefined
        ? clamp(remainingWindowSec, 0, total)
        : total * 0.5;
    const urgency = clamp(1 - rem / total, 0, 1);
    const repeatIntervalMs = Math.round(920 - urgency * 470);
    const nowMs =
      typeof performance !== "undefined" ? performance.now() : Date.now();

    if (
      this.lastOverheatSirenAtMs === 0 ||
      nowMs - this.lastOverheatSirenAtMs >= repeatIntervalMs
    ) {
      this.lastOverheatSirenAtMs = nowMs;
      this.playOverheatSiren(urgency);
    }
  }

  /* ------------------------------------------------------------------------
   * 7. BOOM Explosion (Nổ BÙM khi thua)
   * ------------------------------------------------------------------------ */
  public playBoomExplosion(): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const now = ctx.currentTime;

    // Initial detonation blast crack
    this.playNoiseBurst(ctx, dest, {
      startTime: now,
      duration: 0.14,
      filterType: "bandpass",
      freqStart: 1500,
      freqEnd: 240,
      q: 0.9,
      peakGain: 0.45,
    });

    // Rolling fireball low-pass noise rumble
    this.playNoiseBurst(ctx, dest, {
      startTime: now + 0.015,
      duration: 1.35,
      filterType: "lowpass",
      freqStart: 920,
      freqEnd: 58,
      q: 1.5,
      peakGain: 0.44,
    });

    // Sub-bass shockwave drop
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = "sine";
    subOsc.frequency.setValueAtTime(142, now);
    subOsc.frequency.exponentialRampToValueAtTime(22, now + 1.15);

    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.5, now + 0.012);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);

    subOsc.connect(subGain);
    subGain.connect(dest);
    subOsc.start(now);
    subOsc.stop(now + 1.24);

    // Banana debris crackles
    const crackleOffsets = [0.16, 0.29, 0.44];
    for (const offset of crackleOffsets) {
      this.playNoiseBurst(ctx, dest, {
        startTime: now + offset,
        duration: 0.055,
        filterType: "highpass",
        freqStart: 1700,
        peakGain: 0.14,
      });
    }
  }

  /* ------------------------------------------------------------------------
   * 8. Victory Fanfare (Nhạc chiến thắng gỡ bom thành công)
   * ------------------------------------------------------------------------ */
  public playVictoryFanfare(): void {
    if (this.isMuted()) {
      return;
    }
    const ctx = this.ensureContext();
    const dest = this.getDestination();
    if (!ctx || !dest) {
      return;
    }

    const now = ctx.currentTime;
    const melody: ReadonlyArray<{
      freqs: readonly number[];
      offset: number;
      duration: number;
      gain: number;
    }> = [
      { freqs: [523.25, 261.63], offset: 0.0, duration: 0.13, gain: 0.2 },
      { freqs: [659.25], offset: 0.13, duration: 0.13, gain: 0.2 },
      { freqs: [783.99, 392.0], offset: 0.26, duration: 0.14, gain: 0.22 },
      { freqs: [1046.5, 523.25], offset: 0.41, duration: 0.22, gain: 0.25 },
      { freqs: [783.99], offset: 0.65, duration: 0.12, gain: 0.2 },
      {
        freqs: [1046.5, 659.25, 523.25, 261.63],
        offset: 0.79,
        duration: 0.48,
        gain: 0.22,
      },
    ];

    for (const step of melody) {
      const start = now + step.offset;
      const perVoiceGain = step.gain / Math.sqrt(step.freqs.length);

      for (const freq of step.freqs) {
        const lead = ctx.createOscillator();
        const shimmer = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const env = ctx.createGain();

        lead.type = "triangle";
        lead.frequency.setValueAtTime(freq, start);

        shimmer.type = "sawtooth";
        shimmer.frequency.setValueAtTime(freq * 1.003, start);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(3100, start);

        env.gain.setValueAtTime(0.0001, start);
        env.gain.linearRampToValueAtTime(perVoiceGain, start + 0.012);
        env.gain.exponentialRampToValueAtTime(
          Math.max(0.0001, perVoiceGain * 0.55),
          start + step.duration * 0.7,
        );
        env.gain.exponentialRampToValueAtTime(0.0001, start + step.duration);

        lead.connect(filter);
        shimmer.connect(filter);
        filter.connect(env);
        env.connect(dest);

        lead.start(start);
        shimmer.start(start);
        lead.stop(start + step.duration + 0.015);
        shimmer.stop(start + step.duration + 0.015);
      }
    }
  }

  /**
   * Generic dispatcher for all 8 procedural SFX.
   */
  public play(sfx: SfxId, options?: PlaySfxOptions): void {
    switch (sfx) {
      case "countdown_tick":
        this.playCountdownTick(options?.remainingSec ?? 15);
        break;
      case "wire_snip":
        this.playWireSnip();
        break;
      case "button_click":
        this.playButtonClick(options?.buttonVariant ?? "tap");
        break;
      case "slap_bop":
        this.playSlapBop();
        break;
      case "blackout":
        this.playBlackoutPowerDown();
        break;
      case "overheat_siren":
        this.playOverheatSiren(options?.urgency ?? 0.5);
        break;
      case "boom":
        this.playBoomExplosion();
        break;
      case "victory":
        this.playVictoryFanfare();
        break;
    }
  }
}

export const sfxEngine = new SfxEngine();

export function playCountdownTick(remainingSec = 15): void {
  sfxEngine.playCountdownTick(remainingSec);
}

export function syncCountdownTick(
  remainingSec: number | null | undefined,
  isPlaying = true,
): void {
  sfxEngine.syncCountdownTick(remainingSec, isPlaying);
}

export function playWireSnip(): void {
  sfxEngine.playWireSnip();
}

export function playButtonClick(variant: ButtonClickVariant = "tap"): void {
  sfxEngine.playButtonClick(variant);
}

export function playSlapBop(): void {
  sfxEngine.playSlapBop();
}

export function playBlackoutPowerDown(): void {
  sfxEngine.playBlackoutPowerDown();
}

export function playOverheatSiren(urgency = 0.5): void {
  sfxEngine.playOverheatSiren(urgency);
}

export function syncOverheatSiren(
  active: boolean,
  remainingWindowSec?: number | null,
  totalWindowSec?: number | null,
): void {
  sfxEngine.syncOverheatSiren(active, remainingWindowSec, totalWindowSec);
}

export function playBoomExplosion(): void {
  sfxEngine.playBoomExplosion();
}

export function playVictoryFanfare(): void {
  sfxEngine.playVictoryFanfare();
}

export function playSfx(sfx: SfxId, options?: PlaySfxOptions): void {
  sfxEngine.play(sfx, options);
}

export interface UseSfxEngineResult extends SfxEngineSnapshot {
  toggleMute: () => boolean;
  setMuted: (muted: boolean) => void;
  unlockAudio: () => Promise<boolean>;
  playSfx: (sfx: SfxId, options?: PlaySfxOptions) => void;
  engine: SfxEngine;
}

/**
 * React hook binding SfxEngine mute state and enforcing hard-mute when effectiveRole === "deaf".
 */
export function useSfxEngine(
  effectiveRole?: SeatRole | RoleViewType | null,
): UseSfxEngineResult {
  const [snapshot, setSnapshot] = useState<SfxEngineSnapshot>(() => {
    if (effectiveRole !== undefined) {
      sfxEngine.setEffectiveRole(effectiveRole);
    }
    return sfxEngine.getSnapshot();
  });

  useEffect(() => {
    const unsubscribe = sfxEngine.subscribe(setSnapshot);
    setSnapshot(sfxEngine.getSnapshot());
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (effectiveRole !== undefined) {
      sfxEngine.setEffectiveRole(effectiveRole);
    }
  }, [effectiveRole]);

  const toggleMute = useCallback(() => sfxEngine.toggleMute(), []);
  const setMuted = useCallback((muted: boolean) => {
    sfxEngine.setUserMuted(muted);
  }, []);
  const unlockAudio = useCallback(() => sfxEngine.unlockAudio(), []);
  const triggerSfx = useCallback((sfx: SfxId, options?: PlaySfxOptions) => {
    sfxEngine.play(sfx, options);
  }, []);

  const resolvedRole =
    effectiveRole !== undefined ? (effectiveRole ?? null) : snapshot.effectiveRole;
  const hardMuted = resolvedRole === "deaf";

  return {
    ...snapshot,
    effectiveRole: resolvedRole,
    hardMuted,
    effectiveMuted: hardMuted || snapshot.userMuted,
    toggleMute,
    setMuted,
    unlockAudio,
    playSfx: triggerSfx,
    engine: sfxEngine,
  };
}

export default sfxEngine;
