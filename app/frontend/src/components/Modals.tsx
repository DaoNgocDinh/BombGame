import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiClientError,
  getAchievements,
  resetRoom,
  startMatch,
  unlockHost,
  updateHostConfig,
} from "../api/client";
import type {
  AchievementsResponse,
  GameMode,
  HostResetResponse,
  HostStartResponse,
  HostUnlockResponse,
  MatchOutcome,
  RandomDifficulty,
  RoomConfig,
  RoomStateResponse,
  SeatOccupant,
  SeatRole,
  SeatsMap,
} from "../types/game";
import { GAME_MODE_LABELS_VI, ROLE_META_VI, SEAT_ROLES } from "../types/game";
import {
  LedCountdownTimer,
  RoleMonkeyIcon,
  StrikeIndicatorsSvg,
  formatCountdownMmSs,
} from "./SvgPrimitives";

/* ==========================================================================
   1. Scoped Jungle Arcade Modal Styles (Tokens-Driven, Zero External Assets)
   ========================================================================== */

const MODALS_SCOPED_CSS = `
.bm-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal, 60);
  background: rgba(7, 11, 9, 0.84);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4, 1rem);
  overflow-y: auto;
  animation: bm-modal-fade-in 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.bm-modal-backdrop--elevated {
  z-index: calc(var(--z-modal, 60) + 5);
}

.bm-modal-backdrop--top {
  z-index: calc(var(--z-modal, 60) + 10);
}

@keyframes bm-modal-fade-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes bm-modal-pop-in {
  from {
    opacity: 0;
    transform: translateY(10px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.bm-modal-dialog {
  position: relative;
  width: 100%;
  max-width: 560px;
  max-height: min(90vh, 860px);
  display: flex;
  flex-direction: column;
  background: var(--bg-surface, #1B231E);
  border: 2px solid var(--border-strong, #4D6455);
  border-radius: var(--radius-xl, 24px);
  box-shadow: 0 8px 0 #070A08, 0 24px 48px rgba(0, 0, 0, 0.72);
  color: var(--text-primary, #F8FAFC);
  overflow: hidden;
  animation: bm-modal-pop-in 210ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.bm-modal-dialog--wide {
  max-width: 880px;
}

.bm-modal-dialog--summary {
  max-width: 680px;
}

.bm-modal-dialog--won {
  border-color: var(--status-success, #4ADE80);
  box-shadow:
    0 8px 0 #07120B,
    0 0 36px rgba(74, 222, 128, 0.22),
    0 24px 48px rgba(0, 0, 0, 0.75);
}

.bm-modal-dialog--lost {
  border-color: var(--status-danger, #EF4444);
  box-shadow:
    0 8px 0 #1A0606,
    0 0 38px rgba(239, 68, 68, 0.26),
    0 24px 48px rgba(0, 0, 0, 0.78);
}

.bm-modal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3, 0.75rem);
  padding: var(--space-5, 1.25rem) var(--space-6, 1.5rem) var(--space-4, 1rem);
  background: var(--bg-surface-elevated, #222D26);
  border-bottom: 2px solid var(--border-subtle, #394B3F);
}

.bm-modal-title-group {
  display: flex;
  align-items: center;
  gap: var(--space-3, 0.75rem);
  min-width: 0;
}

.bm-modal-badge-icon {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: var(--radius-md, 14px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(250, 204, 21, 0.14);
  border: 2px solid rgba(250, 204, 21, 0.45);
  color: var(--brand-primary, #FACC15);
}

.bm-modal-badge-icon--accent {
  background: rgba(74, 222, 128, 0.14);
  border-color: rgba(74, 222, 128, 0.45);
  color: var(--brand-accent, #4ADE80);
}

.bm-modal-badge-icon--danger {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(239, 68, 68, 0.5);
  color: var(--status-danger, #EF4444);
}

.bm-modal-close-btn {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: var(--radius-sm, 10px);
  border: 2px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-interactive, #2A382F);
  color: var(--text-secondary, #E2E8F0);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    color 160ms ease,
    transform 160ms ease;
}

.bm-modal-close-btn:hover:not(:disabled) {
  background: var(--primitive-jungle-700, #394B3F);
  border-color: var(--brand-primary, #FACC15);
  color: var(--brand-primary, #FACC15);
  transform: translateY(-1px);
}

.bm-modal-body {
  padding: var(--space-5, 1.25rem) var(--space-6, 1.5rem);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4, 1rem);
}

.bm-modal-footer {
  padding: var(--space-4, 1rem) var(--space-6, 1.5rem);
  background: var(--bg-surface-elevated, #222D26);
  border-top: 2px solid var(--border-subtle, #394B3F);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3, 0.75rem);
}

.bm-alert {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3, 0.75rem);
  padding: var(--space-3, 0.75rem) var(--space-4, 1rem);
  border-radius: var(--radius-md, 14px);
  border: 2px solid var(--border-subtle, #394B3F);
  font-size: 0.925rem;
  line-height: 1.45;
}

.bm-alert--error {
  background: var(--status-danger-bg, rgba(239, 68, 68, 0.18));
  border-color: var(--status-danger, #EF4444);
  color: #FEE2E2;
}

.bm-alert--success {
  background: var(--status-success-bg, rgba(74, 222, 128, 0.14));
  border-color: var(--status-success, #4ADE80);
  color: #DCFCE7;
}

.bm-alert--warning {
  background: var(--status-warning-bg, rgba(249, 115, 22, 0.16));
  border-color: var(--status-warning, #F97316);
  color: #FFEDD5;
}

.bm-pin-input-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-2, 0.5rem);
}

.bm-pin-input {
  font-family: var(--font-mono, monospace);
  font-size: 1.25rem;
  font-weight: 700;
  letter-spacing: 0.22em;
  padding-right: 3rem;
}

.bm-pin-toggle-btn {
  position: absolute;
  right: 8px;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-xs, 6px);
  border: 1.5px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-elevated, #222D26);
  color: var(--text-secondary, #E2E8F0);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: border-color 160ms ease, color 160ms ease;
}

.bm-pin-toggle-btn:hover:not(:disabled) {
  border-color: var(--brand-primary, #FACC15);
  color: var(--brand-primary, #FACC15);
}

.bm-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-3, 0.75rem);
}

.bm-kpi-tile {
  background: var(--bg-surface-inset, #0C100E);
  border: 1.5px solid var(--border-subtle, #394B3F);
  border-radius: var(--radius-md, 14px);
  padding: var(--space-3, 0.75rem) var(--space-4, 1rem);
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.bm-kpi-label {
  font-size: 0.78rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted, #94A3B8);
}

.bm-kpi-value {
  font-family: var(--font-heading, sans-serif);
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--text-primary, #F8FAFC);
}

.bm-tabs-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2, 0.5rem);
  padding-bottom: var(--space-2, 0.5rem);
  border-bottom: 1.5px solid var(--border-subtle, #394B3F);
}

.bm-tabs-list {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--space-2, 0.5rem);
}

.bm-tab-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2, 0.5rem);
  min-height: 40px;
  padding: 0.45rem 0.95rem;
  border-radius: var(--radius-md, 14px);
  border: 2px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-inset, #0C100E);
  color: var(--text-secondary, #E2E8F0);
  font-family: var(--font-heading, sans-serif);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    color 160ms ease,
    transform 160ms ease;
}

.bm-tab-btn:hover {
  border-color: var(--brand-primary, #FACC15);
  color: var(--text-primary, #F8FAFC);
}

.bm-tab-btn[aria-selected="true"] {
  background: var(--brand-primary, #FACC15);
  border-color: var(--primitive-banana-300, #FDE047);
  color: var(--on-brand-primary, #111613);
}

.bm-campaign-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3, 0.75rem);
}

.bm-campaign-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-4, 1rem);
  padding: var(--space-4, 1rem);
  border-radius: var(--radius-md, 14px);
  border: 2px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-elevated, #222D26);
  transition: border-color 160ms ease;
}

.bm-campaign-card--unlocked {
  border-color: var(--border-strong, #4D6455);
}

.bm-campaign-card--completed {
  border-color: rgba(74, 222, 128, 0.55);
  background: linear-gradient(135deg, rgba(74, 222, 128, 0.08), rgba(34, 45, 38, 0.96));
}

.bm-campaign-card--locked {
  opacity: 0.74;
  background: var(--bg-surface-inset, #0C100E);
}

.bm-level-num {
  width: 48px;
  height: 48px;
  border-radius: var(--radius-md, 14px);
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  font-family: var(--font-heading, sans-serif);
  font-weight: 700;
  background: var(--bg-surface-inset, #0C100E);
  border: 2px solid var(--border-strong, #4D6455);
  color: var(--brand-primary, #FACC15);
}

.bm-campaign-card--locked .bm-level-num {
  color: var(--text-muted, #94A3B8);
  border-color: var(--border-subtle, #394B3F);
}

.bm-records-table {
  display: flex;
  flex-direction: column;
  gap: var(--space-2, 0.5rem);
}

.bm-record-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1.3fr) auto auto;
  align-items: center;
  gap: var(--space-3, 0.75rem);
  padding: var(--space-3, 0.75rem) var(--space-4, 1rem);
  border-radius: var(--radius-md, 14px);
  border: 1.5px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-elevated, #222D26);
}

.bm-rank-badge {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-sm, 10px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-heading, sans-serif);
  font-weight: 700;
  font-size: 0.95rem;
  background: var(--bg-surface-inset, #0C100E);
  border: 1.5px solid var(--border-strong, #4D6455);
  color: var(--text-secondary, #E2E8F0);
}

.bm-rank-badge--1 {
  background: rgba(250, 204, 21, 0.2);
  border-color: #FACC15;
  color: #FDE047;
}

.bm-rank-badge--2 {
  background: rgba(226, 232, 240, 0.16);
  border-color: #CBD5E1;
  color: #F8FAFC;
}

.bm-rank-badge--3 {
  background: rgba(251, 146, 60, 0.18);
  border-color: #FB923C;
  color: #FDBA74;
}

.bm-empty-box {
  padding: var(--space-8, 2rem) var(--space-4, 1rem);
  border-radius: var(--radius-lg, 18px);
  border: 2px dashed var(--border-subtle, #394B3F);
  background: rgba(12, 16, 14, 0.6);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: var(--space-3, 0.75rem);
  color: var(--text-muted, #94A3B8);
}

.bm-summary-hero {
  padding: var(--space-5, 1.25rem);
  border-radius: var(--radius-lg, 18px);
  border: 2px solid var(--border-subtle, #394B3F);
  display: flex;
  align-items: center;
  gap: var(--space-4, 1rem);
}

.bm-summary-hero--won {
  background: linear-gradient(135deg, rgba(74, 222, 128, 0.16), rgba(27, 35, 30, 0.92));
  border-color: rgba(74, 222, 128, 0.5);
}

.bm-summary-hero--lost {
  background: linear-gradient(135deg, rgba(239, 68, 68, 0.18), rgba(27, 35, 30, 0.94));
  border-color: rgba(239, 68, 68, 0.55);
}

.bm-summary-telemetry {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3, 0.75rem);
}

.bm-team-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-3, 0.75rem);
}

.bm-team-seat-pill {
  display: flex;
  align-items: center;
  gap: var(--space-2, 0.5rem);
  padding: var(--space-2, 0.5rem) var(--space-3, 0.75rem);
  border-radius: var(--radius-md, 14px);
  border: 1.5px solid var(--border-subtle, #394B3F);
  background: var(--bg-surface-inset, #0C100E);
  min-width: 0;
}

@media (max-width: 767px) {
  .bm-modal-backdrop {
    padding: var(--space-2, 0.5rem);
    align-items: flex-end;
  }

  .bm-modal-dialog {
    max-height: 93vh;
    border-radius: var(--radius-lg, 18px);
  }

  .bm-modal-header,
  .bm-modal-body,
  .bm-modal-footer {
    padding-left: var(--space-4, 1rem);
    padding-right: var(--space-4, 1rem);
  }

  .bm-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .bm-campaign-card {
    grid-template-columns: minmax(0, 1fr);
    align-items: flex-start;
  }

  .bm-record-row {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .bm-summary-hero {
    flex-direction: column;
    text-align: center;
  }

  .bm-summary-telemetry,
  .bm-team-strip {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-modal-footer {
    flex-direction: column-reverse;
    align-items: stretch;
  }

  .bm-modal-footer .arcade-btn {
    width: 100%;
  }
}
`;

const ModalsStyleTag: React.FC = () => (
  <style data-bombanana-modals="true">{MODALS_SCOPED_CSS}</style>
);

/* ==========================================================================
   2. Crisp Inline SVG Icons (16-24px, Zero Raw Emojis)
   ========================================================================== */

type ModalSvgIconName =
  | "key"
  | "lock"
  | "unlock"
  | "trophy"
  | "medal"
  | "history"
  | "flag"
  | "refresh"
  | "close"
  | "check"
  | "alert"
  | "eye"
  | "eye_off"
  | "play"
  | "next"
  | "reset"
  | "shield"
  | "explosion";

interface ModalSvgIconProps {
  name: ModalSvgIconName;
  size?: number;
  className?: string;
}

const ModalSvgIcon: React.FC<ModalSvgIconProps> = ({
  name,
  size = 18,
  className,
}) => {
  const common = {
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
    className,
  };

  switch (name) {
    case "key":
      return (
        <svg {...common}>
          <circle cx="7.5" cy="15.5" r="4.5" />
          <path d="M10.8 12.2 21 2" />
          <path d="m17 6 3 3" />
          <path d="m14 9 2.5 2.5" />
        </svg>
      );
    case "lock":
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2.5" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          <circle cx="12" cy="16" r="1.2" fill="currentColor" />
        </svg>
      );
    case "unlock":
      return (
        <svg {...common}>
          <rect x="4" y="11" width="16" height="10" rx="2.5" />
          <path d="M8 11V7a4 4 0 0 1 7.5-1.9" />
          <circle cx="12" cy="16" r="1.2" fill="currentColor" />
        </svg>
      );
    case "trophy":
      return (
        <svg {...common}>
          <path d="M7 4h10v5a5 5 0 0 1-10 0V4Z" />
          <path d="M7 6H4v1a3 3 0 0 0 3 3" />
          <path d="M17 6h3v1a3 3 0 0 1-3 3" />
          <path d="M12 14v4" />
          <path d="M8 20h8" />
        </svg>
      );
    case "medal":
      return (
        <svg {...common}>
          <circle cx="12" cy="14.5" r="5.5" />
          <path d="M8.5 9.5 6 3h4.5L12 7l1.5-4H18l-2.5 6.5" />
          <path d="m12 12 1 2 2.1.3-1.5 1.4.4 2.1-2-1-2 1 .4-2.1-1.5-1.4L11 14l1-2Z" />
        </svg>
      );
    case "history":
      return (
        <svg {...common}>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3.2 2" />
        </svg>
      );
    case "flag":
      return (
        <svg {...common}>
          <path d="M5 21V4" />
          <path d="M5 4h12l-2.5 4L17 12H5" />
        </svg>
      );
    case "refresh":
      return (
        <svg {...common}>
          <path d="M21 12a9 9 0 0 1-15.4 6.4L3 16" />
          <path d="M3 12a9 9 0 0 1 15.4-6.4L21 8" />
          <path d="M21 3v5h-5" />
          <path d="M3 21v-5h5" />
        </svg>
      );
    case "close":
      return (
        <svg {...common}>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="M20 6 9 17l-5-5" />
        </svg>
      );
    case "alert":
      return (
        <svg {...common}>
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9v4.5" />
          <circle cx="12" cy="17" r="1" fill="currentColor" />
        </svg>
      );
    case "eye":
      return (
        <svg {...common}>
          <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case "eye_off":
      return (
        <svg {...common}>
          <path d="M10.6 5.7A10.7 10.7 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a18.2 18.2 0 0 1-3.1 4.1" />
          <path d="M6.3 6.3A17.8 17.8 0 0 0 2 12s3.6 6.5 10 6.5c1.9 0 3.6-.5 5-1.3" />
          <path d="M3 3l18 18" />
        </svg>
      );
    case "play":
      return (
        <svg {...common}>
          <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
        </svg>
      );
    case "next":
      return (
        <svg {...common}>
          <polygon points="5 4 15 12 5 20 5 4" fill="currentColor" stroke="none" />
          <path d="M19 5v14" />
        </svg>
      );
    case "reset":
      return (
        <svg {...common}>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      );
    case "shield":
      return (
        <svg {...common}>
          <path d="M12 2.5 19.5 6v6c0 5-3.4 8.4-7.5 9.8C7.9 20.4 4.5 17 4.5 12V6L12 2.5Z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "explosion":
      return (
        <svg {...common}>
          <polygon points="12 2 14.8 7.6 21 6.2 17.4 11.4 22 16 15.8 16.4 16.5 22 12 17.8 7.5 22 8.2 16.4 2 16 6.6 11.4 3 6.2 9.2 7.6 12 2" />
        </svg>
      );
  }
};

const OutcomeCrestSvg: React.FC<{ outcome: MatchOutcome }> = ({ outcome }) => {
  if (outcome === "won") {
    return (
      <svg
        width="68"
        height="68"
        viewBox="0 0 68 68"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect
          x="4"
          y="4"
          width="60"
          height="60"
          rx="18"
          fill="#0E2617"
          stroke="#4ADE80"
          strokeWidth="3"
        />
        <path
          d="M21 20h26v11c0 7.2-5.8 13-13 13s-13-5.8-13-13V20Z"
          fill="#FACC15"
          stroke="#FEF08A"
          strokeWidth="2.2"
        />
        <path
          d="M21 24h-5v2c0 3.3 2.2 6 5 6M47 24h5v2c0 3.3-2.2 6-5 6"
          stroke="#FACC15"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M34 44v7M26 51h16"
          stroke="#FACC15"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="m28.5 30.5 3.8 3.8 7.4-7.4"
          stroke="#09140D"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width="68"
      height="68"
      viewBox="0 0 68 68"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect
        x="4"
        y="4"
        width="60"
        height="60"
        rx="18"
        fill="#2B0B0B"
        stroke="#EF4444"
        strokeWidth="3"
      />
      <polygon
        points="34 11 40 23 53 19 46 31 57 40 43 42 45 55 34 46 23 55 25 42 11 40 22 31 15 19 28 23"
        fill="#EF4444"
        stroke="#FCA5A5"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="34" cy="35" r="7" fill="#FACC15" />
      <path
        d="M34 31v4.5"
        stroke="#111613"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="34" cy="38.5" r="1.3" fill="#111613" />
    </svg>
  );
};

/* ==========================================================================
   3. Normalization Helpers & Default Campaign Blueprints (FR-08, FR-09)
   ========================================================================== */

interface CampaignLevelBlueprint {
  level: number;
  titleVi: string;
  modulesSummaryVi: string;
  chaosSummaryVi: string;
  durationSec: number;
  maxStrikes: number;
}

const DEFAULT_CAMPAIGN_BLUEPRINTS: ReadonlyArray<CampaignLevelBlueprint> = [
  {
    level: 1,
    titleVi: "Màn 1 — Khởi Động Rừng Chuối",
    modulesSummaryVi: "2 module: Dây điện + Nút bấm",
    chaosSummaryVi: "Không sự cố Hỗn loạn",
    durationSec: 180,
    maxStrikes: 3,
  },
  {
    level: 2,
    titleVi: "Màn 2 — Mật Mã Ký Hiệu Rừng",
    modulesSummaryVi: "3 module: Dây điện + Nút bấm + Bàn phím",
    chaosSummaryVi: "Không sự cố Hỗn loạn",
    durationSec: 200,
    maxStrikes: 3,
  },
  {
    level: 3,
    titleVi: "Màn 3 — Bóng Tối Cúp Cầu Dao",
    modulesSummaryVi: "3 module gỡ bom",
    chaosSummaryVi: "Sự cố Mất điện (Blackout)",
    durationSec: 210,
    maxStrikes: 3,
  },
  {
    level: 4,
    titleVi: "Màn 4 — Áp Suất Chuối Quá Nhiệt",
    modulesSummaryVi: "Đủ 4 module (Dây, Nút, Phím, Simon)",
    chaosSummaryVi: "Sự cố Chuối quá nhiệt (Overheat)",
    durationSec: 225,
    maxStrikes: 2,
  },
  {
    level: 5,
    titleVi: "Màn 5 — Đỉnh Cao Bão Nhiệt Đới",
    modulesSummaryVi: "Đủ 4 module tốc độ cao",
    chaosSummaryVi: "Mất điện & Chuối quá nhiệt",
    durationSec: 240,
    maxStrikes: 2,
  },
];

const RANDOM_DIFFICULTY_LABELS_VI: Record<RandomDifficulty, string> = {
  easy: "Nhẹ (3 module • 210s • 3 mạng)",
  medium: "Căng (4 module • 225s • 3 mạng)",
  chaos: "Hỗn loạn (4 module + Chaos • 240s • 2 mạng)",
};

interface NormalizedCampaignRow {
  level: number;
  titleVi: string;
  modulesSummaryVi: string;
  chaosSummaryVi: string;
  durationSec: number;
  maxStrikes: number;
  unlocked: boolean;
  bestTimeSec: number | null;
  winsCount: number;
  bestTeam: string[];
  updatedAt: number | null;
}

interface NormalizedLeaderboardRow {
  key: string;
  rank: number;
  modeLabelVi: string;
  elapsedSec: number;
  remainingSec: number | null;
  strikes: number | null;
  maxStrikes: number | null;
  demoMode: boolean;
  players: string[];
  finishedAt: number | null;
}

interface NormalizedHistoryRow {
  key: string;
  matchId: string;
  modeLabelVi: string;
  outcome: MatchOutcome;
  elapsedSec: number;
  remainingSec: number;
  strikes: number;
  maxStrikes: number;
  demoMode: boolean;
  players: string[];
  finishedAt: number | null;
}

interface NormalizedAchievementsBundle {
  campaignRows: NormalizedCampaignRow[];
  leaderboardRows: NormalizedLeaderboardRow[];
  historyRows: NormalizedHistoryRow[];
  unlockedCount: number;
  totalWins: number;
  totalMatches: number;
  fastestSec: number | null;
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
    const parsed = Number(val);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function toBool(val: unknown): boolean {
  return val === true || val === 1 || val === "1";
}

function parsePlayersList(raw: unknown): string[] {
  if (!raw) {
    return [];
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        return parsePlayersList(JSON.parse(trimmed));
      } catch {
        return [trimmed];
      }
    }
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (Array.isArray(raw)) {
    const list: string[] = [];
    for (const item of raw) {
      if (typeof item === "string" && item.trim().length > 0) {
        list.push(item.trim());
      } else {
        const obj = asRecord(item);
        if (obj) {
          const name =
            typeof obj.display_name === "string"
              ? obj.display_name.trim()
              : typeof obj.name === "string"
                ? obj.name.trim()
                : "";
          const seat = typeof obj.seat === "string" ? obj.seat : "";
          if (name) {
            const seatMeta =
              seat === "blind" || seat === "deaf" || seat === "mute"
                ? ROLE_META_VI[seat].name
                : "";
            list.push(seatMeta ? `${seatMeta}: ${name}` : name);
          }
        }
      }
    }
    return list;
  }
  const rec = asRecord(raw);
  if (rec) {
    const result: string[] = [];
    for (const role of SEAT_ROLES) {
      const entry = rec[role];
      if (typeof entry === "string" && entry.trim().length > 0) {
        result.push(`${ROLE_META_VI[role].name}: ${entry.trim()}`);
      } else {
        const sub = asRecord(entry);
        if (sub && typeof sub.display_name === "string" && sub.display_name.trim()) {
          result.push(`${ROLE_META_VI[role].name}: ${sub.display_name.trim()}`);
        }
      }
    }
    if (result.length > 0) {
      return result;
    }
  }
  return [];
}

function formatModeAndLevelVi(
  modeRaw: unknown,
  levelOrDiffRaw?: unknown,
  campaignLevelRaw?: unknown,
  randomDiffRaw?: unknown,
): string {
  const mode: GameMode = modeRaw === "random" ? "random" : "campaign";
  const modeLabel = GAME_MODE_LABELS_VI[mode] ?? (mode === "random" ? "Ngẫu nhiên" : "Chiến dịch");

  if (mode === "campaign") {
    const directLevel = toFiniteNumber(campaignLevelRaw) ?? toFiniteNumber(levelOrDiffRaw);
    if (directLevel !== null) {
      return `${modeLabel} • Màn ${Math.round(directLevel)}`;
    }
    if (typeof levelOrDiffRaw === "string" && levelOrDiffRaw.trim()) {
      const digits = levelOrDiffRaw.match(/\d+/);
      if (digits) {
        return `${modeLabel} • Màn ${digits[0]}`;
      }
      return `${modeLabel} • ${levelOrDiffRaw.trim()}`;
    }
    return modeLabel;
  }

  const rawDiff =
    typeof randomDiffRaw === "string" && randomDiffRaw.trim()
      ? randomDiffRaw.trim().toLowerCase()
      : typeof levelOrDiffRaw === "string"
        ? levelOrDiffRaw.trim().toLowerCase()
        : "";

  if (rawDiff === "easy" || rawDiff.includes("easy") || rawDiff.includes("nhẹ")) {
    return `${modeLabel} • Nhẹ`;
  }
  if (rawDiff === "medium" || rawDiff.includes("medium") || rawDiff.includes("căng")) {
    return `${modeLabel} • Căng`;
  }
  if (rawDiff === "chaos" || rawDiff.includes("chaos") || rawDiff.includes("hỗn")) {
    return `${modeLabel} • Hỗn loạn`;
  }
  return rawDiff ? `${modeLabel} • ${rawDiff}` : modeLabel;
}

function formatDurationVi(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return "—";
  }
  const mins = Math.floor(seconds / 60);
  const rem = seconds - mins * 60;
  const wholeSecs = Math.floor(rem);
  const tenths = Math.round((rem - wholeSecs) * 10);
  const mm = String(mins).padStart(2, "0");
  const ss = String(wholeSecs).padStart(2, "0");
  if (tenths > 0 && tenths < 10) {
    return `${mm}:${ss}.${tenths}`;
  }
  return `${mm}:${ss}`;
}

function formatTimestampVi(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || ts <= 0) {
    return "";
  }
  const ms = ts > 1e11 ? ts : ts * 1000;
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date(ms));
  } catch {
    return "";
  }
}

function normalizeAchievementsBundle(
  raw: AchievementsResponse | null | undefined,
): NormalizedAchievementsBundle {
  const rec = asRecord(raw);
  const unlockedSet = new Set<number>([1]);

  if (rec && Array.isArray(rec.unlocked_levels)) {
    for (const lv of rec.unlocked_levels) {
      const n = toFiniteNumber(lv);
      if (n !== null && n >= 1 && n <= 5) {
        unlockedSet.add(Math.round(n));
      }
    }
  }

  const rawCampaignArray =
    (rec &&
      (Array.isArray(rec.campaign_progress)
        ? rec.campaign_progress
        : Array.isArray(rec.campaign)
          ? rec.campaign
          : Array.isArray(rec.levels)
            ? rec.levels
            : Array.isArray(rec.campaign_levels)
              ? rec.campaign_levels
              : null)) ??
    [];

  const campaignByLevel = new Map<number, Record<string, unknown>>();
  for (const entry of rawCampaignArray) {
    const obj = asRecord(entry);
    const lv = obj ? toFiniteNumber(obj.level) : null;
    if (obj && lv !== null && lv >= 1 && lv <= 5) {
      const rounded = Math.round(lv);
      campaignByLevel.set(rounded, obj);
      if (toBool(obj.unlocked)) {
        unlockedSet.add(rounded);
      }
    }
  }

  const campaignRows: NormalizedCampaignRow[] = DEFAULT_CAMPAIGN_BLUEPRINTS.map((bp) => {
    const item = campaignByLevel.get(bp.level);
    const unlocked = item ? toBool(item.unlocked) || unlockedSet.has(bp.level) : unlockedSet.has(bp.level);
    const bestTimeSec = item
      ? toFiniteNumber(item.best_time_sec ?? item.best_elapsed_sec ?? item.best_time)
      : null;
    const winsCount = item
      ? Math.max(0, Math.round(toFiniteNumber(item.wins_count ?? item.wins) ?? 0))
      : 0;
    const bestTeam = item
      ? parsePlayersList(item.best_team ?? item.best_team_json ?? item.best_players)
      : [];
    const updatedAt = item ? toFiniteNumber(item.updated_at) : null;

    return {
      level: bp.level,
      titleVi:
        item && typeof item.title === "string" && item.title.trim()
          ? item.title.trim()
          : bp.titleVi,
      modulesSummaryVi: bp.modulesSummaryVi,
      chaosSummaryVi: bp.chaosSummaryVi,
      durationSec:
        (item ? toFiniteNumber(item.duration_sec) : null) ?? bp.durationSec,
      maxStrikes:
        (item ? toFiniteNumber(item.max_strikes) : null) ?? bp.maxStrikes,
      unlocked,
      bestTimeSec,
      winsCount,
      bestTeam,
      updatedAt,
    };
  });

  const rawHistoryArray =
    (rec &&
      (Array.isArray(rec.match_history)
        ? rec.match_history
        : Array.isArray(rec.history)
          ? rec.history
          : Array.isArray(rec.recent_matches)
            ? rec.recent_matches
            : null)) ??
    [];

  const historyRows: NormalizedHistoryRow[] = rawHistoryArray
    .map((entry, idx): NormalizedHistoryRow | null => {
      const obj = asRecord(entry);
      if (!obj) {
        return null;
      }
      const matchId =
        typeof obj.match_id === "string" && obj.match_id.trim()
          ? obj.match_id.trim()
          : `match-${idx}`;
      const outcome: MatchOutcome = obj.outcome === "won" ? "won" : "lost";
      const elapsedSec = Math.max(0, toFiniteNumber(obj.elapsed_sec) ?? 0);
      const remainingSec = Math.max(0, toFiniteNumber(obj.remaining_sec) ?? 0);
      const strikes = Math.max(0, Math.round(toFiniteNumber(obj.strikes) ?? 0));
      const maxStrikes = Math.max(1, Math.round(toFiniteNumber(obj.max_strikes) ?? 3));
      const demoMode = toBool(obj.demo_mode);
      const players = parsePlayersList(obj.players ?? obj.players_json);
      const finishedAt = toFiniteNumber(obj.finished_at ?? obj.ended_at);
      const modeLabelVi = formatModeAndLevelVi(
        obj.mode,
        obj.level_or_difficulty,
        obj.campaign_level,
        obj.random_difficulty,
      );

      return {
        key: `${matchId}-${idx}`,
        matchId,
        modeLabelVi,
        outcome,
        elapsedSec,
        remainingSec,
        strikes,
        maxStrikes,
        demoMode,
        players,
        finishedAt,
      };
    })
    .filter((row): row is NormalizedHistoryRow => row !== null);

  const rawLeaderboardArray =
    (rec &&
      (Array.isArray(rec.leaderboard)
        ? rec.leaderboard
        : Array.isArray(rec.records)
          ? rec.records
          : Array.isArray(rec.top_records)
            ? rec.top_records
            : null)) ??
    [];

  let leaderboardRows: NormalizedLeaderboardRow[] = rawLeaderboardArray
    .map((entry, idx): NormalizedLeaderboardRow | null => {
      const obj = asRecord(entry);
      if (!obj) {
        return null;
      }
      const elapsed = toFiniteNumber(obj.elapsed_sec ?? obj.best_time_sec);
      if (elapsed === null) {
        return null;
      }
      const rank = Math.max(1, Math.round(toFiniteNumber(obj.rank) ?? idx + 1));
      const modeLabelVi = formatModeAndLevelVi(
        obj.mode,
        obj.level_or_difficulty,
        obj.campaign_level ?? obj.level,
        obj.random_difficulty,
      );
      return {
        key: `lb-${idx}-${String(obj.match_id ?? obj.level ?? idx)}`,
        rank,
        modeLabelVi,
        elapsedSec: Math.max(0, elapsed),
        remainingSec: toFiniteNumber(obj.remaining_sec),
        strikes: toFiniteNumber(obj.strikes),
        maxStrikes: toFiniteNumber(obj.max_strikes),
        demoMode: toBool(obj.demo_mode),
        players: parsePlayersList(
          obj.players ?? obj.players_json ?? obj.best_team ?? obj.best_team_json,
        ),
        finishedAt: toFiniteNumber(obj.finished_at ?? obj.updated_at),
      };
    })
    .filter((row): row is NormalizedLeaderboardRow => row !== null);

  if (leaderboardRows.length === 0 && historyRows.some((h) => h.outcome === "won")) {
    leaderboardRows = historyRows
      .filter((h) => h.outcome === "won")
      .slice()
      .sort((a, b) => a.elapsedSec - b.elapsedSec)
      .slice(0, 10)
      .map((h, idx) => ({
        key: `lb-derived-${h.key}`,
        rank: idx + 1,
        modeLabelVi: h.modeLabelVi,
        elapsedSec: h.elapsedSec,
        remainingSec: h.remainingSec,
        strikes: h.strikes,
        maxStrikes: h.maxStrikes,
        demoMode: h.demoMode,
        players: h.players,
        finishedAt: h.finishedAt,
      }));
  }

  const unlockedCount = campaignRows.filter((r) => r.unlocked).length;
  const winsFromCampaign = campaignRows.reduce((acc, r) => acc + r.winsCount, 0);
  const winsFromHistory = historyRows.filter((h) => h.outcome === "won").length;
  const totalWins = Math.max(winsFromCampaign, winsFromHistory);
  const totalMatches = Math.max(historyRows.length, totalWins);

  const candidateTimes: number[] = [];
  for (const c of campaignRows) {
    if (c.bestTimeSec !== null) {
      candidateTimes.push(c.bestTimeSec);
    }
  }
  for (const lb of leaderboardRows) {
    candidateTimes.push(lb.elapsedSec);
  }
  const fastestSec =
    candidateTimes.length > 0 ? Math.min(...candidateTimes) : null;

  return {
    campaignRows,
    leaderboardRows,
    historyRows,
    unlockedCount,
    totalWins,
    totalMatches,
    fastestSec,
  };
}

function extractViewerStatus(
  viewer: RoomStateResponse["viewer"] | null | undefined,
  seats: SeatsMap | null | undefined,
): {
  isHost: boolean;
  displayName: string | null;
  seat: SeatRole | null;
} {
  const rec = asRecord(viewer);
  let isHost = rec ? toBool(rec.is_host) : false;
  let displayName =
    rec && typeof rec.display_name === "string" && rec.display_name.trim()
      ? rec.display_name.trim()
      : null;
  let seat:
    | SeatRole
    | null =
    rec &&
    (rec.seat === "blind" || rec.seat === "deaf" || rec.seat === "mute")
      ? rec.seat
      : null;

  if (seats) {
    for (const role of SEAT_ROLES) {
      const occ: SeatOccupant | undefined = seats[role];
      if (occ && occ.is_self) {
        if (occ.is_host) {
          isHost = true;
        }
        if (!displayName && occ.display_name) {
          displayName = occ.display_name;
        }
        if (!seat) {
          seat = role;
        }
      }
    }
  }

  return { isHost, displayName, seat };
}

/* ==========================================================================
   4. Host PIN Unlock Modal (FR-03)
   ========================================================================== */

export interface HostPinModalProps {
  isOpen: boolean;
  onClose: () => void;
  isHost?: boolean;
  viewerName?: string | null;
  viewerSeat?: SeatRole | null;
  onUnlockHost?: (pin: string) => Promise<HostUnlockResponse | void> | void;
  onUnlocked?: (response: HostUnlockResponse) => void;
  onRefreshState?: () => Promise<void> | void;
  onError?: (messageVi: string) => void;
}

export const HostPinModal: React.FC<HostPinModalProps> = ({
  isOpen,
  onClose,
  isHost = false,
  viewerName,
  viewerSeat,
  onUnlockHost,
  onUnlocked,
  onRefreshState,
  onError,
}) => {
  const reactId = useId();
  const titleId = `host-pin-modal-title-${reactId}`;
  const descId = `host-pin-modal-desc-${reactId}`;
  const inputId = `host-pin-input-${reactId}`;

  const [pin, setPin] = useState<string>("");
  const [showPin, setShowPin] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorVi, setErrorVi] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setErrorVi(null);
    setPin("");
    setShowPin(false);
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 40);
    return () => window.clearTimeout(focusTimer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  const handleSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmedPin = pin.trim();
      if (!trimmedPin) {
        setErrorVi("Vui lòng nhập mã PIN Chủ phòng để xác thực.");
        inputRef.current?.focus();
        return;
      }

      setIsSubmitting(true);
      setErrorVi(null);

      try {
        const result = onUnlockHost
          ? await onUnlockHost(trimmedPin)
          : await unlockHost(trimmedPin);
        if (result && typeof result === "object" && "session_token" in result) {
          onUnlocked?.(result);
        }
        await onRefreshState?.();
        setPin("");
        onClose();
      } catch (err) {
        const detail =
          err instanceof ApiClientError
            ? err.status === 403
              ? "Mã PIN Chủ phòng không chính xác (403). Vui lòng kiểm tra lại."
              : err.detail
            : err instanceof Error && err.message
              ? err.message
              : "Không thể xác thực mã PIN Chủ phòng lúc này.";
        setErrorVi(detail);
        onError?.(detail);
        inputRef.current?.focus();
      } finally {
        setIsSubmitting(false);
      }
    },
    [onClose, onError, onRefreshState, onUnlockHost, onUnlocked, pin],
  );

  if (!isOpen) {
    return null;
  }

  const seatLabel =
    viewerSeat && ROLE_META_VI[viewerSeat]
      ? `${ROLE_META_VI[viewerSeat].name} (${ROLE_META_VI[viewerSeat].epithet})`
      : "Chưa chọn ghế";

  return (
    <div
      className="bm-modal-backdrop bm-modal-backdrop--top"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) {
          onClose();
        }
      }}
    >
      <ModalsStyleTag />
      <div
        className="bm-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <header className="bm-modal-header">
          <div className="bm-modal-title-group">
            <span
              className={`bm-modal-badge-icon ${
                isHost ? "bm-modal-badge-icon--accent" : ""
              }`}
            >
              <ModalSvgIcon name={isHost ? "shield" : "key"} size={22} />
            </span>
            <div>
              <h2 id={titleId} style={{ fontSize: "1.25rem" }}>
                {isHost
                  ? "Quyền Chủ Phòng Đã Kích Hoạt"
                  : "Mở Khóa Quyền Chủ Phòng (Host)"}
              </h2>
              <p
                id={descId}
                style={{
                  fontSize: "0.875rem",
                  color: "var(--text-muted, #94A3B8)",
                  marginTop: "0.2rem",
                }}
              >
                Nhập mã HOST_PIN của phòng để điều phối trận đấu &amp; bật Demo 1 người.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="bm-modal-close-btn"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Đóng hộp thoại Chủ phòng"
          >
            <ModalSvgIcon name="close" size={18} />
          </button>
        </header>

        <form onSubmit={handleSubmit} noValidate>
          <div className="bm-modal-body">
            {viewerName && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "0.5rem",
                  padding: "0.65rem 0.9rem",
                  borderRadius: "var(--radius-md, 14px)",
                  background: "var(--bg-surface-inset, #0C100E)",
                  border: "1.5px solid var(--border-subtle, #394B3F)",
                  fontSize: "0.88rem",
                }}
              >
                <span style={{ color: "var(--text-secondary, #E2E8F0)" }}>
                  Phiên hiện tại: <strong>{viewerName}</strong>
                </span>
                <span className="arcade-pill">{seatLabel}</span>
              </div>
            )}

            {isHost && (
              <div className="bm-alert bm-alert--success" role="status">
                <ModalSvgIcon name="unlock" size={20} />
                <div>
                  <strong>Phiên này đang giữ quyền Chủ phòng.</strong>
                  <p style={{ marginTop: "0.25rem", fontSize: "0.86rem" }}>
                    Bạn có thể chọn màn Chiến dịch / độ khó Ngẫu nhiên, bật Chế độ
                    Demo 1 người, Bắt đầu ván, Reset phòng và giải phóng ghế treo.
                  </p>
                </div>
              </div>
            )}

            {errorVi && (
              <div className="bm-alert bm-alert--error" role="alert">
                <ModalSvgIcon name="alert" size={20} />
                <span>{errorVi}</span>
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
              <label
                htmlFor={inputId}
                style={{
                  fontFamily: "var(--font-heading, sans-serif)",
                  fontWeight: 600,
                  fontSize: "0.95rem",
                  color: "var(--text-secondary, #E2E8F0)",
                }}
              >
                {isHost ? "Xác thực lại mã HOST_PIN (tùy chọn)" : "Mã PIN Chủ phòng (HOST_PIN)"}
              </label>
              <div className="bm-pin-input-row">
                <input
                  ref={inputRef}
                  id={inputId}
                  name="host_pin"
                  type={showPin ? "text" : "password"}
                  inputMode="text"
                  autoComplete="off"
                  className="arcade-input bm-pin-input"
                  placeholder="Nhập mã PIN..."
                  value={pin}
                  disabled={isSubmitting}
                  maxLength={32}
                  onChange={(e) => {
                    setPin(e.target.value);
                    if (errorVi) {
                      setErrorVi(null);
                    }
                  }}
                />
                <button
                  type="button"
                  className="bm-pin-toggle-btn"
                  onClick={() => setShowPin((prev) => !prev)}
                  disabled={isSubmitting}
                  aria-label={showPin ? "Ẩn mã PIN" : "Hiện mã PIN"}
                  title={showPin ? "Ẩn mã PIN" : "Hiện mã PIN"}
                >
                  <ModalSvgIcon name={showPin ? "eye_off" : "eye"} size={17} />
                </button>
              </div>
              <span
                style={{
                  fontSize: "0.82rem",
                  color: "var(--text-muted, #94A3B8)",
                }}
              >
                Chỉ người có mã PIN của phòng mới gọi được các thao tác cấu hình, bắt đầu
                hoặc reset trận đấu.
              </span>
            </div>
          </div>

          <footer className="bm-modal-footer">
            <button
              type="button"
              className="arcade-btn"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Đóng
            </button>
            <button
              type="submit"
              className="arcade-btn arcade-btn--primary"
              disabled={isSubmitting}
            >
              <ModalSvgIcon name="unlock" size={18} />
              <span>
                {isSubmitting
                  ? "Đang xác thực..."
                  : isHost
                    ? "Cập nhật xác thực"
                    : "Mở khóa Chủ phòng"}
              </span>
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
};

export const HostUnlockModal = HostPinModal;

/* ==========================================================================
   5. Achievements, Campaign Progress, Leaderboard & Match History Modal (FR-09)
   ========================================================================== */

export type AchievementsTabId = "campaign" | "leaderboard" | "history";

export interface AchievementsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: AchievementsTabId;
  achievements?: AchievementsResponse | null;
  isLoadingOverride?: boolean;
  isHost?: boolean;
  canSelectCampaignLevel?: boolean;
  activeCampaignLevel?: number | null;
  onSelectCampaignLevel?: (level: number) => Promise<void> | void;
  onError?: (messageVi: string) => void;
}

export const AchievementsModal: React.FC<AchievementsModalProps> = ({
  isOpen,
  onClose,
  initialTab = "campaign",
  achievements: externalAchievements,
  isLoadingOverride,
  isHost = false,
  canSelectCampaignLevel = false,
  activeCampaignLevel = null,
  onSelectCampaignLevel,
  onError,
}) => {
  const reactId = useId();
  const titleId = `achievements-modal-title-${reactId}`;

  const [activeTab, setActiveTab] = useState<AchievementsTabId>(initialTab);
  const [fetchedData, setFetchedData] = useState<AchievementsResponse | null>(null);
  const [isFetching, setIsFetching] = useState<boolean>(false);
  const [fetchErrorVi, setFetchErrorVi] = useState<string | null>(null);
  const [selectingLevel, setSelectingLevel] = useState<number | null>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [initialTab, isOpen]);

  const loadAchievements = useCallback(
    async (signal?: AbortSignal) => {
      setIsFetching(true);
      setFetchErrorVi(null);
      try {
        const response = await getAchievements({ signal });
        setFetchedData(response);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const detail =
          err instanceof ApiClientError
            ? err.detail
            : "Không thể tải bảng thành tích từ máy chủ.";
        setFetchErrorVi(detail);
        onError?.(detail);
      } finally {
        if (!signal || !signal.aborted) {
          setIsFetching(false);
        }
      }
    },
    [onError],
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const controller = new AbortController();
    void loadAchievements(controller.signal);
    return () => controller.abort();
  }, [isOpen, loadAchievements]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const effectiveRaw = fetchedData ?? externalAchievements ?? null;
  const bundle = useMemo(
    () => normalizeAchievementsBundle(effectiveRaw),
    [effectiveRaw],
  );

  const handlePickLevel = useCallback(
    async (level: number) => {
      if (!onSelectCampaignLevel) {
        return;
      }
      setSelectingLevel(level);
      try {
        await onSelectCampaignLevel(level);
        onClose();
      } catch (err) {
        const detail =
          err instanceof ApiClientError
            ? err.detail
            : "Không thể chọn màn Chiến dịch này.";
        setFetchErrorVi(detail);
        onError?.(detail);
      } finally {
        setSelectingLevel(null);
      }
    },
    [onClose, onError, onSelectCampaignLevel],
  );

  if (!isOpen) {
    return null;
  }

  const showSkeleton =
    Boolean(isLoadingOverride) || (isFetching && effectiveRaw === null);
  const winRate =
    bundle.totalMatches > 0
      ? Math.round((bundle.totalWins / bundle.totalMatches) * 100)
      : 0;

  return (
    <div
      className="bm-modal-backdrop bm-modal-backdrop--elevated"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <ModalsStyleTag />
      <div
        className="bm-modal-dialog bm-modal-dialog--wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="bm-modal-header">
          <div className="bm-modal-title-group">
            <span className="bm-modal-badge-icon">
              <ModalSvgIcon name="trophy" size={22} />
            </span>
            <div>
              <h2 id={titleId} style={{ fontSize: "1.3rem" }}>
                Thành Tích &amp; Bảng Xếp Hạng Phòng
              </h2>
              <p
                style={{
                  fontSize: "0.875rem",
                  color: "var(--text-muted, #94A3B8)",
                  marginTop: "0.2rem",
                }}
              >
                Tiến độ 5 màn Chiến dịch, kỷ lục gỡ bom nhanh nhất và lịch sử trận đấu
                lưu bền vững trong SQLite.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="bm-modal-close-btn"
            onClick={onClose}
            aria-label="Đóng bảng thành tích"
          >
            <ModalSvgIcon name="close" size={18} />
          </button>
        </header>

        <div className="bm-modal-body">
          {/* KPI Summary Tiles */}
          <div className="bm-kpi-grid">
            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Mở khóa Chiến dịch</span>
              <span
                className="bm-kpi-value"
                style={{ color: "var(--brand-primary, #FACC15)" }}
              >
                {bundle.unlockedCount} / 5 màn
              </span>
            </div>
            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Số trận thắng</span>
              <span
                className="bm-kpi-value"
                style={{ color: "var(--brand-accent, #4ADE80)" }}
              >
                {bundle.totalWins} trận
              </span>
            </div>
            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Tỷ lệ gỡ thành công</span>
              <span className="bm-kpi-value">
                {bundle.totalMatches > 0 ? `${winRate}%` : "—"}
              </span>
            </div>
            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Kỷ lục nhanh nhất</span>
              <span className="bm-kpi-value">
                {formatDurationVi(bundle.fastestSec)}
              </span>
            </div>
          </div>

          {/* Tabs Navigation + Refresh */}
          <div className="bm-tabs-bar">
            <div
              className="bm-tabs-list"
              role="tablist"
              aria-label="Phân mục thành tích"
            >
              <button
                type="button"
                role="tab"
                id={`tab-campaign-${reactId}`}
                aria-selected={activeTab === "campaign"}
                aria-controls={`panel-campaign-${reactId}`}
                className="bm-tab-btn"
                onClick={() => setActiveTab("campaign")}
              >
                <ModalSvgIcon name="flag" size={16} />
                <span>Chiến dịch (5 màn)</span>
              </button>
              <button
                type="button"
                role="tab"
                id={`tab-leaderboard-${reactId}`}
                aria-selected={activeTab === "leaderboard"}
                aria-controls={`panel-leaderboard-${reactId}`}
                className="bm-tab-btn"
                onClick={() => setActiveTab("leaderboard")}
              >
                <ModalSvgIcon name="medal" size={16} />
                <span>Bảng xếp hạng ({bundle.leaderboardRows.length})</span>
              </button>
              <button
                type="button"
                role="tab"
                id={`tab-history-${reactId}`}
                aria-selected={activeTab === "history"}
                aria-controls={`panel-history-${reactId}`}
                className="bm-tab-btn"
                onClick={() => setActiveTab("history")}
              >
                <ModalSvgIcon name="history" size={16} />
                <span>Lịch sử đấu ({bundle.historyRows.length})</span>
              </button>
            </div>

            <button
              type="button"
              className="arcade-btn"
              style={{ minHeight: "38px", padding: "0.4rem 0.85rem", fontSize: "0.86rem" }}
              onClick={() => void loadAchievements()}
              disabled={isFetching}
            >
              <ModalSvgIcon name="refresh" size={16} />
              <span>{isFetching ? "Đang tải..." : "Làm mới"}</span>
            </button>
          </div>

          {fetchErrorVi && (
            <div className="bm-alert bm-alert--error" role="alert">
              <ModalSvgIcon name="alert" size={20} />
              <span>{fetchErrorVi}</span>
            </div>
          )}

          {showSkeleton ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
              <div className="skeleton-block" style={{ height: "78px" }} />
              <div className="skeleton-block" style={{ height: "78px" }} />
              <div className="skeleton-block" style={{ height: "78px" }} />
            </div>
          ) : activeTab === "campaign" ? (
            <section
              role="tabpanel"
              id={`panel-campaign-${reactId}`}
              aria-labelledby={`tab-campaign-${reactId}`}
              className="bm-campaign-list"
            >
              {bundle.campaignRows.map((row) => {
                const isCompleted = row.winsCount > 0 || row.bestTimeSec !== null;
                const isCurrent = activeCampaignLevel === row.level;
                const cardClass = !row.unlocked
                  ? "bm-campaign-card bm-campaign-card--locked"
                  : isCompleted
                    ? "bm-campaign-card bm-campaign-card--completed"
                    : "bm-campaign-card bm-campaign-card--unlocked";

                return (
                  <article key={row.level} className={cardClass}>
                    <div className="bm-level-num">
                      <span style={{ fontSize: "0.68rem", opacity: 0.8 }}>MÀN</span>
                      <span style={{ fontSize: "1.15rem", lineHeight: 1 }}>
                        {row.level}
                      </span>
                    </div>

                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          alignItems: "center",
                          gap: "0.5rem",
                        }}
                      >
                        <h3 style={{ fontSize: "1.02rem" }}>{row.titleVi}</h3>
                        {row.unlocked ? (
                          <span
                            className="arcade-pill"
                            style={{
                              borderColor: isCompleted
                                ? "rgba(74, 222, 128, 0.6)"
                                : "rgba(250, 204, 21, 0.5)",
                              color: isCompleted ? "#86EFAC" : "#FDE047",
                              fontSize: "0.78rem",
                            }}
                          >
                            <ModalSvgIcon
                              name={isCompleted ? "check" : "unlock"}
                              size={14}
                            />
                            <span>
                              {isCompleted
                                ? `Đã phá đảo (${row.winsCount} lần)`
                                : "Đã mở khóa"}
                            </span>
                          </span>
                        ) : (
                          <span
                            className="arcade-pill"
                            style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}
                          >
                            <ModalSvgIcon name="lock" size={14} />
                            <span>Chưa mở khóa</span>
                          </span>
                        )}
                        {isCurrent && (
                          <span
                            className="arcade-pill"
                            style={{
                              background: "rgba(250, 204, 21, 0.18)",
                              borderColor: "#FACC15",
                              color: "#FDE047",
                              fontSize: "0.76rem",
                            }}
                          >
                            Đang chọn
                          </span>
                        )}
                      </div>

                      <p
                        style={{
                          fontSize: "0.86rem",
                          color: "var(--text-secondary, #E2E8F0)",
                          marginTop: "0.3rem",
                        }}
                      >
                        {row.modulesSummaryVi} • {row.chaosSummaryVi} •{ " " }
                        <strong>{row.durationSec}s</strong> • Tối đa{ " " }
                        <strong>{row.maxStrikes} lỗi</strong>
                      </p>

                      {row.bestTeam.length > 0 && (
                        <p
                          style={{
                            fontSize: "0.8rem",
                            color: "var(--text-muted, #94A3B8)",
                            marginTop: "0.2rem",
                          }}
                        >
                          Đội hình kỷ lục: {row.bestTeam.join(" • ")}
                        </p>
                      )}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-end",
                        gap: "0.45rem",
                      }}
                    >
                      <div style={{ textAlign: "right" }}>
                        <div
                          style={{
                            fontSize: "0.74rem",
                            color: "var(--text-muted, #94A3B8)",
                            textTransform: "uppercase",
                          }}
                        >
                          Kỷ lục thời gian
                        </div>
                        <div
                          style={{
                            fontFamily: "var(--font-mono, monospace)",
                            fontWeight: 700,
                            fontSize: "1.08rem",
                            color:
                              row.bestTimeSec !== null
                                ? "var(--brand-accent, #4ADE80)"
                                : "var(--text-muted, #94A3B8)",
                          }}
                        >
                          {formatDurationVi(row.bestTimeSec)}
                        </div>
                      </div>

                      {isHost &&
                        canSelectCampaignLevel &&
                        row.unlocked &&
                        onSelectCampaignLevel && (
                          <button
                            type="button"
                            className="arcade-btn arcade-btn--primary"
                            style={{
                              minHeight: "36px",
                              padding: "0.35rem 0.75rem",
                              fontSize: "0.82rem",
                            }}
                            disabled={selectingLevel !== null || isCurrent}
                            onClick={() => void handlePickLevel(row.level)}
                          >
                            {selectingLevel === row.level
                              ? "Đang chọn..."
                              : isCurrent
                                ? "Màn hiện tại"
                                : `Chọn Màn ${row.level}`}
                          </button>
                        )}
                    </div>
                  </article>
                );
              })}
            </section>
          ) : activeTab === "leaderboard" ? (
            <section
              role="tabpanel"
              id={`panel-leaderboard-${reactId}`}
              aria-labelledby={`tab-leaderboard-${reactId}`}
            >
              {bundle.leaderboardRows.length === 0 ? (
                <div className="bm-empty-box">
                  <ModalSvgIcon name="trophy" size={34} />
                  <h3 style={{ fontSize: "1.05rem", color: "var(--text-secondary)" }}>
                    Chưa có kỷ lục gỡ bom nào
                  </h3>
                  <p style={{ maxWidth: "420px", fontSize: "0.9rem" }}>
                    Hoàn thành bất kỳ màn Chiến dịch hoặc ván Ngẫu nhiên nào để ghi tên
                    đội hình lên Bảng xếp hạng thành tích tốt nhất.
                  </p>
                </div>
              ) : (
                <div className="bm-records-table">
                  {bundle.leaderboardRows.map((row) => {
                    const rankClass =
                      row.rank <= 3
                        ? `bm-rank-badge bm-rank-badge--${row.rank}`
                        : "bm-rank-badge";
                    return (
                      <div key={row.key} className="bm-record-row">
                        <span className={rankClass}>#{row.rank}</span>
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              alignItems: "center",
                              gap: "0.45rem",
                            }}
                          >
                            <strong style={{ fontSize: "0.96rem" }}>
                              {row.modeLabelVi}
                            </strong>
                            {row.demoMode && (
                              <span
                                className="arcade-pill"
                                style={{ fontSize: "0.74rem", padding: "0.15rem 0.55rem" }}
                              >
                                Demo 1 người
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: "0.82rem",
                              color: "var(--text-muted, #94A3B8)",
                              marginTop: "0.15rem",
                            }}
                          >
                            {row.players.length > 0
                              ? row.players.join(" • ")
                              : "Đội gỡ bom phòng chung"}
                            {row.finishedAt
                              ? ` • ${formatTimestampVi(row.finishedAt)}`
                              : ""}
                          </div>
                        </div>

                        {row.strikes !== null && row.maxStrikes !== null ? (
                          <span className="arcade-pill" style={{ fontSize: "0.8rem" }}>
                            {Math.round(row.strikes)}/{Math.round(row.maxStrikes)} lỗi
                          </span>
                        ) : (
                          <span />
                        )}

                        <div style={{ textAlign: "right" }}>
                          <div
                            style={{
                              fontSize: "0.72rem",
                              color: "var(--text-muted, #94A3B8)",
                              textTransform: "uppercase",
                            }}
                          >
                            Thời gian gỡ
                          </div>
                          <div
                            style={{
                              fontFamily: "var(--font-mono, monospace)",
                              fontWeight: 700,
                              fontSize: "1.06rem",
                              color: "var(--brand-primary, #FACC15)",
                            }}
                          >
                            {formatDurationVi(row.elapsedSec)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          ) : (
            <section
              role="tabpanel"
              id={`panel-history-${reactId}`}
              aria-labelledby={`tab-history-${reactId}`}
            >
              {bundle.historyRows.length === 0 ? (
                <div className="bm-empty-box">
                  <ModalSvgIcon name="history" size={34} />
                  <h3 style={{ fontSize: "1.05rem", color: "var(--text-secondary)" }}>
                    Chưa có lịch sử trận đấu
                  </h3>
                  <p style={{ maxWidth: "420px", fontSize: "0.9rem" }}>
                    Mọi ván đấu kết thúc (Thắng hoặc Thua) sẽ được lưu tự động vào lịch
                    sử SQLite của phòng.
                  </p>
                </div>
              ) : (
                <div className="bm-records-table">
                  {bundle.historyRows.map((row) => {
                    const isWon = row.outcome === "won";
                    return (
                      <div key={row.key} className="bm-record-row">
                        <span
                          className="arcade-pill"
                          style={{
                            borderColor: isWon
                              ? "var(--status-success, #4ADE80)"
                              : "var(--status-danger, #EF4444)",
                            background: isWon
                              ? "rgba(74, 222, 128, 0.15)"
                              : "rgba(239, 68, 68, 0.18)",
                            color: isWon ? "#86EFAC" : "#FCA5A5",
                            fontWeight: 700,
                            fontSize: "0.78rem",
                          }}
                        >
                          <ModalSvgIcon
                            name={isWon ? "check" : "explosion"}
                            size={14}
                          />
                          <span>{isWon ? "THẮNG" : "THUA"}</span>
                        </span>

                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              alignItems: "center",
                              gap: "0.45rem",
                            }}
                          >
                            <strong style={{ fontSize: "0.95rem" }}>
                              {row.modeLabelVi}
                            </strong>
                            {row.demoMode && (
                              <span
                                className="arcade-pill"
                                style={{ fontSize: "0.74rem", padding: "0.15rem 0.55rem" }}
                              >
                                Demo 1 người
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: "0.82rem",
                              color: "var(--text-muted, #94A3B8)",
                              marginTop: "0.15rem",
                            }}
                          >
                            {row.players.length > 0
                              ? row.players.join(" • ")
                              : "Đội gỡ bom phòng chung"}
                            {row.finishedAt
                              ? ` • ${formatTimestampVi(row.finishedAt)}`
                              : ""}
                          </div>
                        </div>

                        <span className="arcade-pill" style={{ fontSize: "0.8rem" }}>
                          {row.strikes}/{row.maxStrikes} lỗi
                        </span>

                        <div style={{ textAlign: "right" }}>
                          <div
                            style={{
                              fontSize: "0.74rem",
                              color: "var(--text-muted, #94A3B8)",
                            }}
                          >
                            Đã chạy: {formatDurationVi(row.elapsedSec)}
                          </div>
                          <div
                            style={{
                              fontFamily: "var(--font-mono, monospace)",
                              fontSize: "0.88rem",
                              fontWeight: 600,
                              color: "var(--text-secondary, #E2E8F0)",
                            }}
                          >
                            Còn lại: {formatCountdownMmSs(row.remainingSec).formattedMmSs}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        <footer className="bm-modal-footer">
          <button type="button" className="arcade-btn" onClick={onClose}>
            Đóng bảng thành tích
          </button>
        </footer>
      </div>
    </div>
  );
};

/* ==========================================================================
   6. Win / Loss Match Summary Modal (FR-03, FR-08, FR-09)
   ========================================================================== */

export interface MatchSummaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomState?: RoomStateResponse | null;
  room?: RoomConfig | null;
  match?: RoomStateResponse["match"] | null;
  seats?: SeatsMap | null;
  outcomeOverride?: MatchOutcome | null;
  isHost?: boolean;
  onPlayAgain?: () => Promise<HostStartResponse | void> | void;
  onNextCampaignLevel?: (nextLevel: number) => Promise<void> | void;
  onResetRoom?: () => Promise<HostResetResponse | void> | void;
  onOpenHostModal?: () => void;
  onOpenAchievementsModal?: (tab?: AchievementsTabId) => void;
  onRefreshState?: () => Promise<void> | void;
  onError?: (messageVi: string) => void;
}

export const MatchSummaryModal: React.FC<MatchSummaryModalProps> = ({
  isOpen,
  onClose,
  roomState,
  room: roomProp,
  match: matchProp,
  seats: seatsProp,
  outcomeOverride,
  isHost: isHostProp,
  onPlayAgain,
  onNextCampaignLevel,
  onResetRoom,
  onOpenHostModal,
  onOpenAchievementsModal,
  onRefreshState,
  onError,
}) => {
  const reactId = useId();
  const titleId = `match-summary-title-${reactId}`;

  const [pendingAction, setPendingAction] = useState<
    "play_again" | "next_level" | "reset" | null
  >(null);
  const [actionErrorVi, setActionErrorVi] = useState<string | null>(null);

  const resolvedRoom = roomProp ?? roomState?.room ?? null;
  const resolvedMatch = matchProp ?? roomState?.match ?? null;
  const resolvedSeats = seatsProp ?? roomState?.seats ?? null;
  const viewerStatus = useMemo(
    () => extractViewerStatus(roomState?.viewer, resolvedSeats),
    [resolvedSeats, roomState?.viewer],
  );
  const isHost = isHostProp ?? viewerStatus.isHost;

  const telemetry = useMemo(() => {
    const matchRec = asRecord(resolvedMatch);
    const rawStatus =
      outcomeOverride ??
      (matchRec && (matchRec.status === "won" || matchRec.status === "lost")
        ? (matchRec.status as MatchOutcome)
        : resolvedRoom &&
            (resolvedRoom.status === "won" || resolvedRoom.status === "lost")
          ? (resolvedRoom.status as MatchOutcome)
          : null);

    const mode: GameMode =
      (matchRec && matchRec.mode === "random") || resolvedRoom?.mode === "random"
        ? "random"
        : "campaign";

    const campaignLevel =
      (matchRec ? toFiniteNumber(matchRec.campaign_level) : null) ??
      resolvedRoom?.campaign_level ??
      1;

    const randomDifficulty: RandomDifficulty =
      matchRec &&
      (matchRec.random_difficulty === "easy" ||
        matchRec.random_difficulty === "medium" ||
        matchRec.random_difficulty === "chaos")
        ? matchRec.random_difficulty
        : resolvedRoom?.random_difficulty ?? "easy";

    const demoMode =
      (matchRec ? toBool(matchRec.demo_mode) : false) ||
      Boolean(resolvedRoom?.demo_mode);

    const durationSec =
      (matchRec ? toFiniteNumber(matchRec.duration_sec) : null) ?? 180;
    const remainingSec = Math.max(
      0,
      (matchRec ? toFiniteNumber(matchRec.remaining_sec) : null) ?? 0,
    );
    const elapsedSec = Math.max(
      0,
      (matchRec ? toFiniteNumber(matchRec.elapsed_sec) : null) ??
        Math.max(0, durationSec - remainingSec),
    );
    const strikes = Math.max(
      0,
      Math.round((matchRec ? toFiniteNumber(matchRec.strikes) : null) ?? 0),
    );
    const maxStrikes = Math.max(
      1,
      Math.round((matchRec ? toFiniteNumber(matchRec.max_strikes) : null) ?? 3),
    );

    let solvedCount = matchRec ? toFiniteNumber(matchRec.solved_modules_count ?? matchRec.solved_count) : null;
    let totalModules = matchRec ? toFiniteNumber(matchRec.total_modules_count ?? matchRec.total_modules) : null;

    if (matchRec && Array.isArray(matchRec.modules)) {
      totalModules = matchRec.modules.length;
      solvedCount = matchRec.modules.filter((m) => {
        const mObj = asRecord(m);
        return mObj ? toBool(mObj.solved) || mObj.status === "solved" : false;
      }).length;
    }

    return {
      outcome: rawStatus,
      mode,
      campaignLevel: Math.round(campaignLevel),
      randomDifficulty,
      demoMode,
      durationSec,
      remainingSec,
      elapsedSec,
      strikes,
      maxStrikes,
      solvedCount,
      totalModules,
    };
  }, [outcomeOverride, resolvedMatch, resolvedRoom]);

  useEffect(() => {
    if (isOpen) {
      setActionErrorVi(null);
      setPendingAction(null);
    }
  }, [isOpen, telemetry.outcome]);

  useEffect(() => {
    if (!isOpen || !telemetry.outcome) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && pendingAction === null) {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose, pendingAction, telemetry.outcome]);

  const handlePlayAgainClick = useCallback(async () => {
    setPendingAction("play_again");
    setActionErrorVi(null);
    try {
      if (onPlayAgain) {
        await onPlayAgain();
      } else {
        await startMatch();
      }
      await onRefreshState?.();
      onClose();
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? err.detail
          : "Không thể bắt đầu ván mới lúc này.";
      setActionErrorVi(detail);
      onError?.(detail);
    } finally {
      setPendingAction(null);
    }
  }, [onClose, onError, onPlayAgain, onRefreshState]);

  const handleNextLevelClick = useCallback(async () => {
    const nextLevel = Math.min(5, telemetry.campaignLevel + 1);
    setPendingAction("next_level");
    setActionErrorVi(null);
    try {
      if (onNextCampaignLevel) {
        await onNextCampaignLevel(nextLevel);
      } else {
        await updateHostConfig({ mode: "campaign", campaign_level: nextLevel });
        await startMatch();
      }
      await onRefreshState?.();
      onClose();
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? err.detail
          : `Không thể chuyển sang Màn ${nextLevel}.`;
      setActionErrorVi(detail);
      onError?.(detail);
    } finally {
      setPendingAction(null);
    }
  }, [onClose, onError, onNextCampaignLevel, onRefreshState, telemetry.campaignLevel]);

  const handleResetClick = useCallback(async () => {
    setPendingAction("reset");
    setActionErrorVi(null);
    try {
      if (onResetRoom) {
        await onResetRoom();
      } else {
        await resetRoom();
      }
      await onRefreshState?.();
      onClose();
    } catch (err) {
      const detail =
        err instanceof ApiClientError
          ? err.detail
          : "Không thể reset phòng về Sảnh.";
      setActionErrorVi(detail);
      onError?.(detail);
    } finally {
      setPendingAction(null);
    }
  }, [onClose, onError, onRefreshState, onResetRoom]);

  if (!isOpen || !telemetry.outcome) {
    return null;
  }

  const isWon = telemetry.outcome === "won";
  const canAdvanceCampaign =
    isWon && telemetry.mode === "campaign" && telemetry.campaignLevel < 5;
  const modeSummaryVi =
    telemetry.mode === "campaign"
      ? `Chiến dịch • Màn ${telemetry.campaignLevel}`
      : `Ngẫu nhiên • ${RANDOM_DIFFICULTY_LABELS_VI[telemetry.randomDifficulty]}`;

  const lossReasonVi =
    telemetry.strikes >= telemetry.maxStrikes
      ? `Đội đã chạm ngưỡng lỗi tối đa (${telemetry.strikes}/${telemetry.maxStrikes} lỗi).`
      : telemetry.remainingSec <= 0
        ? "Đồng hồ đếm ngược đã chạm 00:00 trước khi gỡ xong toàn bộ module."
        : "Quả bom chuối đã kích hoạt kíp nổ.";

  return (
    <div
      className="bm-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && pendingAction === null) {
          onClose();
        }
      }}
    >
      <ModalsStyleTag />
      <div
        className={`bm-modal-dialog bm-modal-dialog--summary ${
          isWon ? "bm-modal-dialog--won" : "bm-modal-dialog--lost"
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="bm-modal-header">
          <div className="bm-modal-title-group">
            <span
              className={`bm-modal-badge-icon ${
                isWon ? "bm-modal-badge-icon--accent" : "bm-modal-badge-icon--danger"
              }`}
            >
              <ModalSvgIcon name={isWon ? "trophy" : "explosion"} size={22} />
            </span>
            <div>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: "0.45rem",
                }}
              >
                <span className="arcade-pill" style={{ fontSize: "0.8rem" }}>
                  {modeSummaryVi}
                </span>
                {telemetry.demoMode && (
                  <span className="arcade-pill" style={{ fontSize: "0.78rem" }}>
                    Chế độ Demo 1 người
                  </span>
                )}
              </div>
              <h2
                id={titleId}
                style={{
                  fontSize: "1.35rem",
                  marginTop: "0.3rem",
                  color: isWon
                    ? "var(--status-success, #4ADE80)"
                    : "var(--status-danger, #EF4444)",
                }}
              >
                {isWon ? "GỠ BOM THÀNH CÔNG!" : "BÙM! QUẢ BOM ĐÃ PHÁT NỔ"}
              </h2>
            </div>
          </div>

          <button
            type="button"
            className="bm-modal-close-btn"
            onClick={onClose}
            disabled={pendingAction !== null}
            aria-label="Đóng bảng tổng kết trận đấu"
          >
            <ModalSvgIcon name="close" size={18} />
          </button>
        </header>

        <div className="bm-modal-body">
          {/* Hero Banner */}
          <div
            className={`bm-summary-hero ${
              isWon ? "bm-summary-hero--won" : "bm-summary-hero--lost"
            }`}
          >
            <OutcomeCrestSvg outcome={telemetry.outcome} />
            <div>
              <p
                style={{
                  fontSize: "1rem",
                  fontWeight: 600,
                  color: "var(--text-primary, #F8FAFC)",
                }}
              >
                {isWon
                  ? "Phối hợp xuất sắc! Phi đội 3 chú khỉ đã cắt đứt ngòi nổ an toàn."
                  : lossReasonVi}
              </p>
              {isWon && telemetry.mode === "campaign" && (
                <p
                  style={{
                    marginTop: "0.35rem",
                    fontSize: "0.9rem",
                    color: "#86EFAC",
                    fontWeight: 600,
                  }}
                >
                  {canAdvanceCampaign
                    ? `Đã mở khóa Màn ${telemetry.campaignLevel + 1} Chiến dịch & lưu kỷ lục vào SQLite!`
                    : "Chúc mừng! Đội của bạn đã chinh phục trọn vẹn cả 5 màn Chiến dịch BOMBANANA!"}
                </p>
              )}
              {!isWon && (
                <p
                  style={{
                    marginTop: "0.3rem",
                    fontSize: "0.86rem",
                    color: "var(--text-secondary, #E2E8F0)",
                  }}
                >
                  Kết quả trận đấu đã được ghi vào lịch sử phòng. Hãy điều chỉnh lại
                  liên lạc giữa Mắt - Não - Tay và phục thù ngay!
                </p>
              )}
            </div>
          </div>

          {/* Match Telemetry Cards */}
          <div className="bm-summary-telemetry">
            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Thời gian hoàn thành</span>
              <span
                className="bm-kpi-value"
                style={{
                  fontFamily: "var(--font-mono, monospace)",
                  color: isWon
                    ? "var(--brand-primary, #FACC15)"
                    : "var(--text-primary, #F8FAFC)",
                }}
              >
                {formatDurationVi(telemetry.elapsedSec)}
              </span>
            </div>

            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Đồng hồ còn lại</span>
              <div style={{ marginTop: "0.15rem" }}>
                <LedCountdownTimer
                  remainingSec={telemetry.remainingSec}
                  size="sm"
                  tone={isWon ? "normal" : "danger"}
                  blinkColon={false}
                />
              </div>
            </div>

            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Số lỗi (Strikes)</span>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.6rem",
                  marginTop: "0.15rem",
                }}
              >
                <StrikeIndicatorsSvg
                  strikes={telemetry.strikes}
                  maxStrikes={telemetry.maxStrikes}
                  size={20}
                />
                <span className="bm-kpi-value" style={{ fontSize: "1.05rem" }}>
                  {telemetry.strikes} / {telemetry.maxStrikes} lỗi
                </span>
              </div>
            </div>

            <div className="bm-kpi-tile">
              <span className="bm-kpi-label">Tiến độ Module gỡ bom</span>
              <span
                className="bm-kpi-value"
                style={{
                  color: isWon
                    ? "var(--brand-accent, #4ADE80)"
                    : "var(--text-primary, #F8FAFC)",
                }}
              >
                {telemetry.solvedCount !== null && telemetry.totalModules !== null
                  ? `${Math.round(telemetry.solvedCount)} / ${Math.round(telemetry.totalModules)} module`
                  : isWon
                    ? "Hoàn tất 100%"
                    : "Chưa hoàn tất"}
              </span>
            </div>
          </div>

          {/* Seated Players Strip */}
          {resolvedSeats && (
            <div>
              <div
                className="bm-kpi-label"
                style={{ marginBottom: "0.45rem" }}
              >
                Đội hình tham chiến
              </div>
              <div className="bm-team-strip">
                {SEAT_ROLES.map((role) => {
                  const occ = resolvedSeats[role];
                  const meta = ROLE_META_VI[role];
                  return (
                    <div key={role} className="bm-team-seat-pill">
                      <RoleMonkeyIcon role={role} size={26} />
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: "0.75rem",
                            color: "var(--text-muted, #94A3B8)",
                          }}
                        >
                          {meta.name}
                        </div>
                        <div
                          style={{
                            fontSize: "0.9rem",
                            fontWeight: 700,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {occ?.occupied && occ.display_name
                            ? occ.display_name
                            : telemetry.demoMode
                              ? "Chủ phòng (Demo)"
                              : "Trống"}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {actionErrorVi && (
            <div className="bm-alert bm-alert--error" role="alert">
              <ModalSvgIcon name="alert" size={20} />
              <span>{actionErrorVi}</span>
            </div>
          )}

          {!isHost && (
            <div className="bm-alert bm-alert--warning" role="status">
              <ModalSvgIcon name="key" size={20} />
              <div style={{ flex: 1 }}>
                <strong>Đang chờ Chủ phòng khởi động ván tiếp theo hoặc Reset về Sảnh.</strong>
                {onOpenHostModal && (
                  <div style={{ marginTop: "0.45rem" }}>
                    <button
                      type="button"
                      className="arcade-btn"
                      style={{
                        minHeight: "36px",
                        padding: "0.35rem 0.8rem",
                        fontSize: "0.84rem",
                      }}
                      onClick={onOpenHostModal}
                    >
                      <ModalSvgIcon name="unlock" size={15} />
                      <span>Nhập PIN mở khóa quyền Chủ phòng</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <footer className="bm-modal-footer">
          <button
            type="button"
            className="arcade-btn"
            onClick={onClose}
            disabled={pendingAction !== null}
          >
            Xem lại bàn đấu
          </button>

          {onOpenAchievementsModal && (
            <button
              type="button"
              className="arcade-btn"
              onClick={() => onOpenAchievementsModal("history")}
              disabled={pendingAction !== null}
            >
              <ModalSvgIcon name="trophy" size={17} />
              <span>Bảng thành tích</span>
            </button>
          )}

          {isHost && (
            <>
              <button
                type="button"
                className="arcade-btn"
                onClick={() => void handleResetClick()}
                disabled={pendingAction !== null}
              >
                <ModalSvgIcon name="reset" size={17} />
                <span>
                  {pendingAction === "reset" ? "Đang về Sảnh..." : "Reset về Sảnh"}
                </span>
              </button>

              <button
                type="button"
                className="arcade-btn arcade-btn--primary"
                onClick={() => void handlePlayAgainClick()}
                disabled={pendingAction !== null}
              >
                <ModalSvgIcon name="play" size={16} />
                <span>
                  {pendingAction === "play_again" ? "Đang tạo bom..." : "Chơi lại ngay"}
                </span>
              </button>

              {canAdvanceCampaign && (
                <button
                  type="button"
                  className="arcade-btn arcade-btn--accent"
                  onClick={() => void handleNextLevelClick()}
                  disabled={pendingAction !== null}
                >
                  <ModalSvgIcon name="next" size={16} />
                  <span>
                    {pendingAction === "next_level"
                      ? "Đang mở màn..."
                      : `Qua Màn ${telemetry.campaignLevel + 1}`}
                  </span>
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </div>
  );
};

export const WinLossModal = MatchSummaryModal;

/* ==========================================================================
   7. Unified Modals Orchestrator Component (Convenient App.tsx Integration)
   ========================================================================== */

export interface ModalsProps {
  roomState?: RoomStateResponse | null;
  room?: RoomConfig | null;
  seats?: SeatsMap | null;
  viewer?: RoomStateResponse["viewer"] | null;
  match?: RoomStateResponse["match"] | null;
  isHost?: boolean;

  isHostModalOpen?: boolean;
  onCloseHostModal?: () => void;
  onUnlockHost?: (pin: string) => Promise<HostUnlockResponse | void> | void;
  onHostUnlocked?: (response: HostUnlockResponse) => void;

  isAchievementsModalOpen?: boolean;
  onCloseAchievementsModal?: () => void;
  initialAchievementsTab?: AchievementsTabId;
  achievementsData?: AchievementsResponse | null;
  onSelectCampaignLevel?: (level: number) => Promise<void> | void;

  isMatchSummaryModalOpen?: boolean;
  onCloseMatchSummaryModal?: () => void;
  onOpenHostModal?: () => void;
  onOpenAchievementsModal?: (tab?: AchievementsTabId) => void;
  onPlayAgain?: () => Promise<HostStartResponse | void> | void;
  onNextCampaignLevel?: (nextLevel: number) => Promise<void> | void;
  onResetRoom?: () => Promise<HostResetResponse | void> | void;

  onRefreshState?: () => Promise<void> | void;
  onError?: (messageVi: string) => void;
}

const NOOP = (): void => {};

export const Modals: React.FC<ModalsProps> = ({
  roomState,
  room,
  seats,
  viewer,
  match,
  isHost: isHostOverride,
  isHostModalOpen = false,
  onCloseHostModal = NOOP,
  onUnlockHost,
  onHostUnlocked,
  isAchievementsModalOpen = false,
  onCloseAchievementsModal = NOOP,
  initialAchievementsTab = "campaign",
  achievementsData,
  onSelectCampaignLevel,
  isMatchSummaryModalOpen = false,
  onCloseMatchSummaryModal = NOOP,
  onOpenHostModal,
  onOpenAchievementsModal,
  onPlayAgain,
  onNextCampaignLevel,
  onResetRoom,
  onRefreshState,
  onError,
}) => {
  const resolvedRoom = room ?? roomState?.room ?? null;
  const resolvedSeats = seats ?? roomState?.seats ?? null;
  const resolvedViewer = viewer ?? roomState?.viewer ?? null;
  const viewerStatus = useMemo(
    () => extractViewerStatus(resolvedViewer, resolvedSeats),
    [resolvedSeats, resolvedViewer],
  );
  const effectiveIsHost = isHostOverride ?? viewerStatus.isHost;
  const isInLobby = !resolvedRoom || resolvedRoom.status === "lobby";

  return (
    <>
      <MatchSummaryModal
        isOpen={isMatchSummaryModalOpen}
        onClose={onCloseMatchSummaryModal}
        roomState={roomState}
        room={resolvedRoom}
        match={match}
        seats={resolvedSeats}
        isHost={effectiveIsHost}
        onPlayAgain={onPlayAgain}
        onNextCampaignLevel={onNextCampaignLevel}
        onResetRoom={onResetRoom}
        onOpenHostModal={onOpenHostModal}
        onOpenAchievementsModal={onOpenAchievementsModal}
        onRefreshState={onRefreshState}
        onError={onError}
      />

      <AchievementsModal
        isOpen={isAchievementsModalOpen}
        onClose={onCloseAchievementsModal}
        initialTab={initialAchievementsTab}
        achievements={achievementsData}
        isHost={effectiveIsHost}
        canSelectCampaignLevel={effectiveIsHost && isInLobby && Boolean(onSelectCampaignLevel)}
        activeCampaignLevel={
          resolvedRoom?.mode === "campaign" ? resolvedRoom.campaign_level : null
        }
        onSelectCampaignLevel={onSelectCampaignLevel}
        onError={onError}
      />

      <HostPinModal
        isOpen={isHostModalOpen}
        onClose={onCloseHostModal}
        isHost={effectiveIsHost}
        viewerName={viewerStatus.displayName}
        viewerSeat={viewerStatus.seat}
        onUnlockHost={onUnlockHost}
        onUnlocked={onHostUnlocked}
        onRefreshState={onRefreshState}
        onError={onError}
      />
    </>
  );
};

export default Modals;
