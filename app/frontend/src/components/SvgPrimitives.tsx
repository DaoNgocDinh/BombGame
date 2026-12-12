/**
 * Pure Inline SVG Primitives for BOMBANANA! (FR-04, FR-06, FR-08, NFR-01, NFR-03, ADR-05)
 * - 7-segment LED countdown digits & MM:SS arcade timer
 * - 8 Jungle Keypad Symbols (zero external images)
 * - 6-dot Braille tactile raised-dot pads for Blind Monkey & Mute Manual
 * - BOMBANANA! banana-bomb jungle emblem & crisp 16-24px arcade/role SVG icons
 */

import React, { useId } from "react";
import type { RoleViewType, SeatRole } from "../types/game";

/* ==========================================================================
   1. 7-Segment LED Countdown Digits & Timer
   ========================================================================== */

export type LedSegmentId = "a" | "b" | "c" | "d" | "e" | "f" | "g";

export type LedTone = "normal" | "warning" | "danger";

export const LED_SEGMENT_IDS: readonly LedSegmentId[] = [
  "a",
  "b",
  "c",
  "d",
  "e",
  "f",
  "g",
] as const;

export const LED_SEGMENT_POLYGONS: Record<LedSegmentId, string> = {
  a: "13,10 17,6 43,6 47,10 43,14 17,14",
  b: "49,12 53,16 53,44 49,48 45,44 45,16",
  c: "49,52 53,56 53,84 49,88 45,84 45,56",
  d: "13,90 17,86 43,86 47,90 43,94 17,94",
  e: "11,52 15,56 15,84 11,88 7,84 7,56",
  f: "11,12 15,16 15,44 11,48 7,44 7,16",
  g: "13,50 17,46 43,46 47,50 43,54 17,54",
};

export const LED_CHAR_SEGMENTS: Record<string, ReadonlySet<LedSegmentId>> = {
  "0": new Set<LedSegmentId>(["a", "b", "c", "d", "e", "f"]),
  "1": new Set<LedSegmentId>(["b", "c"]),
  "2": new Set<LedSegmentId>(["a", "b", "g", "e", "d"]),
  "3": new Set<LedSegmentId>(["a", "b", "g", "c", "d"]),
  "4": new Set<LedSegmentId>(["f", "g", "b", "c"]),
  "5": new Set<LedSegmentId>(["a", "f", "g", "c", "d"]),
  "6": new Set<LedSegmentId>(["a", "f", "e", "d", "c", "g"]),
  "7": new Set<LedSegmentId>(["a", "b", "c"]),
  "8": new Set<LedSegmentId>(["a", "b", "c", "d", "e", "f", "g"]),
  "9": new Set<LedSegmentId>(["a", "b", "c", "d", "f", "g"]),
  "-": new Set<LedSegmentId>(["g"]),
  E: new Set<LedSegmentId>(["a", "f", "g", "e", "d"]),
  r: new Set<LedSegmentId>(["e", "g"]),
  " ": new Set<LedSegmentId>(),
};

export function resolveLedTone(
  remainingSec: number | null | undefined,
): LedTone {
  if (remainingSec === null || remainingSec === undefined) {
    return "normal";
  }
  if (remainingSec <= 30) {
    return "danger";
  }
  if (remainingSec <= 60) {
    return "warning";
  }
  return "normal";
}

export interface CountdownParts {
  minutesTens: string;
  minutesOnes: string;
  secondsTens: string;
  secondsOnes: string;
  tenths: string;
  formattedMmSs: string;
  ariaLabelVi: string;
}

export function formatCountdownMmSs(
  remainingSec: number | null | undefined,
): CountdownParts {
  if (
    remainingSec === null ||
    remainingSec === undefined ||
    !Number.isFinite(remainingSec)
  ) {
    return {
      minutesTens: "-",
      minutesOnes: "-",
      secondsTens: "-",
      secondsOnes: "-",
      tenths: "-",
      formattedMmSs: "--:--",
      ariaLabelVi: "Đồng hồ đếm ngược đang chờ ván mới",
    };
  }

  const clamped = Math.max(0, remainingSec);
  const wholeSeconds = Math.ceil(clamped - 0.001);
  const safeWhole = Math.max(0, wholeSeconds);
  const minutes = Math.min(99, Math.floor(safeWhole / 60));
  const seconds = safeWhole % 60;
  const tenths = Math.floor((clamped * 10) % 10);

  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");

  return {
    minutesTens: mm[0] ?? "0",
    minutesOnes: mm[1] ?? "0",
    secondsTens: ss[0] ?? "0",
    secondsOnes: ss[1] ?? "0",
    tenths: String(tenths),
    formattedMmSs: `${mm}:${ss}`,
    ariaLabelVi: `Thời gian còn lại: ${minutes} phút ${seconds} giây`,
  };
}

export interface LedSevenSegmentDigitProps {
  value: string | number;
  width?: number;
  height?: number;
  activeColor?: string;
  inactiveColor?: string;
  className?: string;
  ariaHidden?: boolean;
}

export const LedSevenSegmentDigit: React.FC<LedSevenSegmentDigitProps> = ({
  value,
  width = 24,
  height = 40,
  activeColor = "currentColor",
  inactiveColor = "var(--led-digit-off, rgba(250, 204, 21, 0.1))",
  className,
  ariaHidden = true,
}) => {
  const rawChar = String(value).slice(0, 1) || " ";
  const normalizedChar =
    rawChar in LED_CHAR_SEGMENTS
      ? rawChar
      : rawChar.toUpperCase() in LED_CHAR_SEGMENTS
        ? rawChar.toUpperCase()
        : "-";
  const litSegments = LED_CHAR_SEGMENTS[normalizedChar] ?? LED_CHAR_SEGMENTS[" "];

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 60 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden={ariaHidden}
      focusable="false"
    >
      <g transform="translate(3.5 0) skewX(-4)">
        {LED_SEGMENT_IDS.map((segId) => {
          const isLit = litSegments.has(segId);
          return (
            <polygon
              key={segId}
              points={LED_SEGMENT_POLYGONS[segId]}
              fill={isLit ? activeColor : inactiveColor}
              opacity={isLit ? 1 : 0.95}
            />
          );
        })}
      </g>
    </svg>
  );
};

export const SevenSegmentDigit = LedSevenSegmentDigit;

export interface LedColonSvgProps {
  width?: number;
  height?: number;
  lit?: boolean;
  activeColor?: string;
  inactiveColor?: string;
  className?: string;
}

export const LedColonSvg: React.FC<LedColonSvgProps> = ({
  width = 10,
  height = 40,
  lit = true,
  activeColor = "currentColor",
  inactiveColor = "var(--led-digit-off, rgba(250, 204, 21, 0.1))",
  className,
}) => {
  const fill = lit ? activeColor : inactiveColor;
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 24 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <g transform="translate(2 0) skewX(-4)">
        <polygon points="12,26 18,32 12,38 6,32" fill={fill} />
        <polygon points="12,62 18,68 12,74 6,68" fill={fill} />
      </g>
    </svg>
  );
};

export interface LedCountdownTimerProps {
  remainingSec: number | null | undefined;
  size?: "sm" | "md" | "lg";
  tone?: LedTone;
  showTenthsUnderTenSec?: boolean;
  blinkColon?: boolean;
  className?: string;
  ariaLabel?: string;
}

const LED_SIZE_PRESETS: Record<
  "sm" | "md" | "lg",
  { digitW: number; digitH: number; colonW: number }
> = {
  sm: { digitW: 17, digitH: 28, colonW: 7 },
  md: { digitW: 23, digitH: 38, colonW: 10 },
  lg: { digitW: 32, digitH: 54, colonW: 13 },
};

export const LedCountdownTimer: React.FC<LedCountdownTimerProps> = ({
  remainingSec,
  size = "md",
  tone,
  showTenthsUnderTenSec = false,
  blinkColon = true,
  className,
  ariaLabel,
}) => {
  const parts = formatCountdownMmSs(remainingSec);
  const resolvedTone = tone ?? resolveLedTone(remainingSec);
  const dims = LED_SIZE_PRESETS[size];

  const glowClass =
    resolvedTone === "danger"
      ? "led-digit-glow led-digit-glow--danger"
      : resolvedTone === "warning"
        ? "led-digit-glow led-digit-glow--warning"
        : "led-digit-glow";

  const colonLit =
    !blinkColon ||
    remainingSec === null ||
    remainingSec === undefined ||
    Math.floor(remainingSec * 2) % 2 === 0;

  const showTenths =
    showTenthsUnderTenSec &&
    remainingSec !== null &&
    remainingSec !== undefined &&
    remainingSec > 0 &&
    remainingSec < 10;

  const rootClassName = ["led-timer-frame", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={rootClassName}
      role="timer"
      aria-live="off"
      aria-label={ariaLabel ?? parts.ariaLabelVi}
      data-timer-text={parts.formattedMmSs}
      data-tone={resolvedTone}
    >
      <span
        className={glowClass}
        style={{ display: "inline-flex", alignItems: "center", gap: "2px" }}
      >
        <LedSevenSegmentDigit
          value={parts.minutesTens}
          width={dims.digitW}
          height={dims.digitH}
        />
        <LedSevenSegmentDigit
          value={parts.minutesOnes}
          width={dims.digitW}
          height={dims.digitH}
        />
        <LedColonSvg
          width={dims.colonW}
          height={dims.digitH}
          lit={colonLit}
        />
        <LedSevenSegmentDigit
          value={parts.secondsTens}
          width={dims.digitW}
          height={dims.digitH}
        />
        <LedSevenSegmentDigit
          value={parts.secondsOnes}
          width={dims.digitW}
          height={dims.digitH}
        />
        {showTenths && (
          <>
            <svg
              width={Math.max(5, Math.round(dims.colonW * 0.6))}
              height={dims.digitH}
              viewBox="0 0 14 100"
              aria-hidden="true"
              focusable="false"
            >
              <circle cx="7" cy="88" r="4.5" fill="currentColor" />
            </svg>
            <LedSevenSegmentDigit
              value={parts.tenths}
              width={Math.round(dims.digitW * 0.78)}
              height={Math.round(dims.digitH * 0.78)}
            />
          </>
        )}
      </span>
    </div>
  );
};

export const SevenSegmentTimer = LedCountdownTimer;

/* ==========================================================================
   2. Strike Hazard LED Indicators
   ========================================================================== */

export interface StrikeIndicatorsSvgProps {
  strikes: number;
  maxStrikes: number;
  size?: number;
  className?: string;
}

export const StrikeIndicatorsSvg: React.FC<StrikeIndicatorsSvgProps> = ({
  strikes,
  maxStrikes,
  size = 24,
  className,
}) => {
  const total = Math.max(1, Math.min(5, Math.round(maxStrikes || 3)));
  const active = Math.max(0, Math.min(total, Math.round(strikes || 0)));

  return (
    <div
      className={className}
      role="img"
      aria-label={`Số lỗi hiện tại: ${active} trên ${total}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
      }}
    >
      {Array.from({ length: total }, (_, idx) => {
        const isHit = idx < active;
        return (
          <svg
            key={idx}
            width={size}
            height={size}
            viewBox="0 0 28 28"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            focusable="false"
          >
            <rect
              x="2"
              y="2"
              width="24"
              height="24"
              rx="6"
              fill={isHit ? "rgba(239, 68, 68, 0.24)" : "#0C100E"}
              stroke={isHit ? "#EF4444" : "#394B3F"}
              strokeWidth="2"
            />
            <path
              d="M9 9L19 19M19 9L9 19"
              stroke={isHit ? "#F87171" : "rgba(148, 163, 184, 0.24)"}
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
        );
      })}
    </div>
  );
};

/* ==========================================================================
   3. 8 Jungle Keypad Symbols (Pure Inline SVG)
   ========================================================================== */

export type JungleCanonicalSymbolId =
  | "banana"
  | "coconut"
  | "monkey_paw"
  | "jungle_leaf"
  | "tribal_totem"
  | "coiled_snake"
  | "hibiscus"
  | "skull_idol";

type ExtendedJungleGlyphKey =
  | JungleCanonicalSymbolId
  | "vine"
  | "temple"
  | "pineapple"
  | "drum"
  | "flame"
  | "crown"
  | "spider"
  | "lightning"
  | "sun"
  | "bomb"
  | "mushroom"
  | "compass";

export interface JungleSymbolMeta {
  id: JungleCanonicalSymbolId;
  labelVi: string;
  shortHintVi: string;
  accentColor: string;
}

/**
 * The 8 canonical Jungle Keypad Symbols for BOMBANANA! (ADR-05, T07).
 */
export const JUNGLE_KEYPAD_SYMBOLS: readonly JungleSymbolMeta[] = [
  {
    id: "banana",
    labelVi: "Nải chuối rừng",
    shortHintVi: "Quả chuối cong có cuống",
    accentColor: "#FACC15",
  },
  {
    id: "coconut",
    labelVi: "Quả dừa nứt",
    shortHintVi: "Trái dừa tròn ba mắt vết nứt",
    accentColor: "#FB923C",
  },
  {
    id: "monkey_paw",
    labelVi: "Dấu chân khỉ",
    shortHintVi: "Đệm bàn chân và bốn ngón",
    accentColor: "#FDE047",
  },
  {
    id: "jungle_leaf",
    labelVi: "Lá rừng nhiệt đới",
    shortHintVi: "Chiếc lá xẻ rãnh có sống gân",
    accentColor: "#4ADE80",
  },
  {
    id: "tribal_totem",
    labelVi: "Mặt nạ bộ lạc",
    shortHintVi: "Tượng gỗ vuông nhe răng",
    accentColor: "#F97316",
  },
  {
    id: "coiled_snake",
    labelVi: "Rắn hổ mang",
    shortHintVi: "Rắn cuộn chữ S thè lưỡi chẻ",
    accentColor: "#86EFAC",
  },
  {
    id: "hibiscus",
    labelVi: "Hoa râm bụt",
    shortHintVi: "Bông hoa năm cánh nhụy dài",
    accentColor: "#F87171",
  },
  {
    id: "skull_idol",
    labelVi: "Đầu lâu cổ tự",
    shortHintVi: "Hộp sọ hai hốc mắt ba răng",
    accentColor: "#E2E8F0",
  },
] as const;

const SYMBOL_ALIAS_LOOKUP: Record<string, ExtendedJungleGlyphKey> = {
  // 1. Banana
  banana: "banana",
  bananas: "banana",
  banana_bunch: "banana",
  golden_banana: "banana",
  chuoi: "banana",
  // 2. Coconut
  coconut: "coconut",
  cracked_coconut: "coconut",
  coco: "coconut",
  dua: "coconut",
  // 3. Monkey Paw
  monkey_paw: "monkey_paw",
  paw: "monkey_paw",
  paw_print: "monkey_paw",
  footprint: "monkey_paw",
  monkey: "monkey_paw",
  monkey_face: "monkey_paw",
  chan_khi: "monkey_paw",
  // 4. Jungle Leaf
  jungle_leaf: "jungle_leaf",
  leaf: "jungle_leaf",
  palm_leaf: "jungle_leaf",
  palm: "jungle_leaf",
  monstera: "jungle_leaf",
  fern: "jungle_leaf",
  la_rung: "jungle_leaf",
  // 5. Tribal Totem
  tribal_totem: "tribal_totem",
  totem: "tribal_totem",
  tiki: "tribal_totem",
  mask: "tribal_totem",
  tribal_mask: "tribal_totem",
  idol: "tribal_totem",
  mat_na: "tribal_totem",
  // 6. Coiled Snake
  coiled_snake: "coiled_snake",
  snake: "coiled_snake",
  cobra: "coiled_snake",
  viper: "coiled_snake",
  serpent: "coiled_snake",
  ran: "coiled_snake",
  // 7. Hibiscus Flower
  hibiscus: "hibiscus",
  flower: "hibiscus",
  jungle_flower: "hibiscus",
  orchid: "hibiscus",
  lotus: "hibiscus",
  blossom: "hibiscus",
  hoa: "hibiscus",
  // 8. Skull Idol
  skull_idol: "skull_idol",
  skull: "skull_idol",
  bone: "skull_idol",
  skeleton: "skull_idol",
  dau_lau: "skull_idol",
  // Extra distinct jungle glyphs so multi-symbol pools never collide visually
  vine: "vine",
  liana: "vine",
  creeper: "vine",
  temple: "temple",
  pyramid: "temple",
  ruin: "temple",
  pineapple: "pineapple",
  mango: "pineapple",
  fruit: "pineapple",
  drum: "drum",
  bongo: "drum",
  flame: "flame",
  fire: "flame",
  volcano: "flame",
  torch: "flame",
  crown: "crown",
  king: "crown",
  spider: "spider",
  bug: "spider",
  beetle: "spider",
  scorpion: "spider",
  lightning: "lightning",
  bolt: "lightning",
  thunder: "lightning",
  sun: "sun",
  star: "sun",
  moon: "sun",
  bomb: "bomb",
  grenade: "bomb",
  dynamite: "bomb",
  mushroom: "mushroom",
  fungus: "mushroom",
  compass: "compass",
  gem: "compass",
  diamond: "compass",
};

const EXTENDED_LABELS_VI: Record<ExtendedJungleGlyphKey, string> = {
  banana: "Nải chuối rừng",
  coconut: "Quả dừa nứt",
  monkey_paw: "Dấu chân khỉ",
  jungle_leaf: "Lá rừng nhiệt đới",
  tribal_totem: "Mặt nạ bộ lạc",
  coiled_snake: "Rắn hổ mang",
  hibiscus: "Hoa râm bụt",
  skull_idol: "Đầu lâu cổ tự",
  vine: "Dây leo xoắn",
  temple: "Đền cổ bậc thang",
  pineapple: "Quả dứa gai",
  drum: "Trống bộ lạc",
  flame: "Ngọn lửa thiêng",
  crown: "Vương miện rừng",
  spider: "Nhện rừng sâu",
  lightning: "Tia sét vàng",
  sun: "Mặt trời cổ đại",
  bomb: "Quả bom tròn",
  mushroom: "Nấm rừng đốm",
  compass: "La bàn đá cổ",
};

function stripViDiacritics(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function hashSymbolToken(raw: string): number {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function resolveJungleSymbolKey(
  symbolIdOrName: string | null | undefined,
): ExtendedJungleGlyphKey {
  const cleaned = stripViDiacritics(String(symbolIdOrName ?? ""))
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!cleaned) {
    return "banana";
  }

  const direct = SYMBOL_ALIAS_LOOKUP[cleaned];
  if (direct) {
    return direct;
  }

  for (const [alias, target] of Object.entries(SYMBOL_ALIAS_LOOKUP)) {
    if (cleaned.includes(alias)) {
      return target;
    }
  }

  const canonicalIndex = hashSymbolToken(cleaned) % JUNGLE_KEYPAD_SYMBOLS.length;
  return JUNGLE_KEYPAD_SYMBOLS[canonicalIndex]?.id ?? "banana";
}

export function getJungleSymbolLabelVi(
  symbolId: string | null | undefined,
  fallbackLabel?: string | null,
): string {
  if (fallbackLabel && fallbackLabel.trim().length > 0) {
    return fallbackLabel.trim();
  }
  const key = resolveJungleSymbolKey(symbolId);
  return EXTENDED_LABELS_VI[key] ?? "Ký hiệu rừng rậm";
}

export interface JungleSymbolSvgProps {
  symbolId: string;
  labelVi?: string | null;
  size?: number;
  color?: string;
  className?: string;
  ariaHidden?: boolean;
}

export const JungleSymbolSvg: React.FC<JungleSymbolSvgProps> = ({
  symbolId,
  labelVi,
  size = 44,
  color = "currentColor",
  className,
  ariaHidden = false,
}) => {
  const key = resolveJungleSymbolKey(symbolId);
  const accessibleTitle = getJungleSymbolLabelVi(symbolId, labelVi);

  const renderGlyph = (): React.ReactNode => {
    switch (key) {
      case "banana":
        return (
          <g
            stroke={color}
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M18 14C14 28 21 44 37 50C45 53 52 50 55 46C46 46 34 40 28 28C25 22 24 16 25 12Z"
              fill={color}
              fillOpacity="0.22"
            />
            <path d="M25 12C29 24 38 35 53 38C49 42 42 43 34 39" />
            <path d="M18 14L23 9L27 12" strokeWidth="3.4" />
          </g>
        );

      case "coconut":
        return (
          <g
            stroke={color}
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle
              cx="32"
              cy="33"
              r="19"
              fill={color}
              fillOpacity="0.18"
            />
            <path d="M14 31L23 35L29 29L36 36L43 30L50 34" />
            <circle cx="26" cy="22" r="2.2" fill={color} stroke="none" />
            <circle cx="35" cy="20" r="2.2" fill={color} stroke="none" />
            <circle cx="31" cy="26" r="2.2" fill={color} stroke="none" />
          </g>
        );

      case "monkey_paw":
        return (
          <g fill={color} stroke={color} strokeWidth="2.2">
            <path
              d="M22 41C22 34 26.5 30 32 30C37.5 30 42 34 42 41C42 46.5 38 50 32 50C26 50 22 46.5 22 41Z"
              fillOpacity="0.26"
            />
            <ellipse cx="17" cy="28" rx="3.6" ry="5" transform="rotate(-20 17 28)" />
            <ellipse cx="26" cy="20" rx="3.6" ry="5.4" transform="rotate(-7 26 20)" />
            <ellipse cx="37" cy="20" rx="3.6" ry="5.4" transform="rotate(7 37 20)" />
            <ellipse cx="46" cy="28" rx="3.6" ry="5" transform="rotate(20 46 28)" />
          </g>
        );

      case "jungle_leaf":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M14 50C14 30 26 14 50 14C50 38 34 50 14 50Z"
              fill={color}
              fillOpacity="0.2"
            />
            <path d="M13 51L46 18" />
            <path d="M24 40L22 29" />
            <path d="M32 32L43 34" />
            <path d="M37 27L35 18" />
          </g>
        );

      case "tribal_totem":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect
              x="17"
              y="11"
              width="30"
              height="42"
              rx="5"
              fill={color}
              fillOpacity="0.16"
            />
            <path d="M13 18H17M47 18H51M13 32H17M47 32H51" />
            <path d="M22 21L28 24L22 27Z" fill={color} />
            <path d="M42 21L36 24L42 27Z" fill={color} />
            <path d="M32 26V34" />
            <rect x="23" y="39" width="18" height="8" rx="2" />
            <path d="M29 39V47M35 39V47" />
          </g>
        );

      case "coiled_snake":
        return (
          <g
            stroke={color}
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M25 17C25 12 31 10 36 13C41 16 39 23 32 26C22 30 18 35 22 41C25 46 39 46 45 43C50 40 49 35 42 35"
              fill="none"
            />
            <path d="M16 49H48" strokeWidth="2.6" />
            <circle cx="31" cy="15" r="1.6" fill={color} stroke="none" />
            <path d="M24 16L17 15M17 15L14 12M17 15L14 18" strokeWidth="2.2" />
          </g>
        );

      case "hibiscus":
        return (
          <g
            stroke={color}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="32" cy="17" r="8" fill={color} fillOpacity="0.18" />
            <circle cx="46" cy="27" r="8" fill={color} fillOpacity="0.18" />
            <circle cx="41" cy="44" r="8" fill={color} fillOpacity="0.18" />
            <circle cx="23" cy="44" r="8" fill={color} fillOpacity="0.18" />
            <circle cx="18" cy="27" r="8" fill={color} fillOpacity="0.18" />
            <circle cx="32" cy="32" r="5.5" fill={color} />
            <path d="M32 32L47 14" strokeWidth="2.8" />
            <circle cx="48" cy="13" r="2.4" fill={color} />
          </g>
        );

      case "skull_idol":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M17 29C17 18.5 23.5 12 32 12C40.5 12 47 18.5 47 29C47 35 44 39 40 41V50H24V41C20 39 17 35 17 29Z"
              fill={color}
              fillOpacity="0.18"
            />
            <circle cx="26" cy="28" r="3.8" fill={color} />
            <circle cx="38" cy="28" r="3.8" fill={color} />
            <path d="M32 34L29.5 38.5H34.5Z" fill={color} />
            <path d="M29 44V50M35 44V50" />
          </g>
        );

      case "vine":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M16 52C28 46 20 32 32 28C44 24 36 14 48 10" />
            <path
              d="M23 41C16 40 14 34 19 31C23 33 24 37 23 41Z"
              fill={color}
              fillOpacity="0.25"
            />
            <path
              d="M39 25C46 26 48 32 43 35C39 33 38 29 39 25Z"
              fill={color}
              fillOpacity="0.25"
            />
            <path d="M29 19C25 15 27 10 32 11" />
          </g>
        );

      case "temple":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="12" y="44" width="40" height="7" fill={color} fillOpacity="0.2" />
            <rect x="17" y="34" width="30" height="10" fill={color} fillOpacity="0.16" />
            <rect x="22" y="24" width="20" height="10" fill={color} fillOpacity="0.16" />
            <path d="M25 24L32 14L39 24Z" fill={color} fillOpacity="0.28" />
            <rect x="29" y="36" width="6" height="15" fill={color} />
          </g>
        );

      case "pineapple":
        return (
          <g
            stroke={color}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <ellipse
              cx="32"
              cy="37"
              rx="13"
              ry="15"
              fill={color}
              fillOpacity="0.2"
            />
            <path d="M23 28L41 46M41 28L23 46" />
            <path d="M32 22L26 11L32 16L38 11Z" fill={color} />
            <path d="M27 22L20 15M37 22L44 15" />
          </g>
        );

      case "drum":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <ellipse cx="32" cy="18" rx="16" ry="5.5" fill={color} fillOpacity="0.28" />
            <path d="M16 18L21 47C21 50 43 50 43 47L48 18" />
            <path d="M18 27L26 37L32 27L38 37L46 27" />
          </g>
        );

      case "flame":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M33 11C38 20 47 25 47 36C47 45 40 52 32 52C24 52 17 45 17 36C17 29 21 23 25 19C25 24 28 26 30 26C28 20 29 15 33 11Z"
              fill={color}
              fillOpacity="0.22"
            />
            <path
              d="M32 33C35 36 37 39 37 43C37 46.5 34.8 49 32 49C29.2 49 27 46.5 27 43C27 39 29 36 32 33Z"
              fill={color}
            />
          </g>
        );

      case "crown":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M13 45L16 21L26 31L32 16L38 31L48 21L51 45Z"
              fill={color}
              fillOpacity="0.22"
            />
            <path d="M13 50H51" />
            <circle cx="32" cy="38" r="2.5" fill={color} />
          </g>
        );

      case "spider":
        return (
          <g
            stroke={color}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="32" cy="24" r="5" fill={color} />
            <ellipse cx="32" cy="37" rx="7.5" ry="9.5" fill={color} fillOpacity="0.28" />
            <path d="M26 28L14 19M25 34L12 33M25 40L14 48" />
            <path d="M38 28L50 19M39 34L52 33M39 40L50 48" />
          </g>
        );

      case "lightning":
        return (
          <polygon
            points="36,10 17,35 30,35 27,54 47,28 34,28"
            fill={color}
            fillOpacity="0.26"
            stroke={color}
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
        );

      case "sun":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="32" cy="32" r="10" fill={color} fillOpacity="0.24" />
            <path d="M32 11V17M32 47V53M11 32H17M47 32H53" />
            <path d="M17.5 17.5L21.8 21.8M42.2 42.2L46.5 46.5M46.5 17.5L42.2 21.8M21.8 42.2L17.5 46.5" />
          </g>
        );

      case "bomb":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="30" cy="36" r="15" fill={color} fillOpacity="0.22" />
            <path d="M38 22L42 18" strokeWidth="4" />
            <path d="M42 18C46 14 51 15 51 20" />
            <path d="M51 11V14M55 16H52" />
          </g>
        );

      case "mushroom":
        return (
          <g
            stroke={color}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path
              d="M13 33C13 20 21.5 13 32 13C42.5 13 51 20 51 33Z"
              fill={color}
              fillOpacity="0.22"
            />
            <path d="M26 33V48C26 50 38 50 38 48V33" />
            <circle cx="24" cy="24" r="2.4" fill={color} stroke="none" />
            <circle cx="37" cy="22" r="3" fill={color} stroke="none" />
          </g>
        );

      case "compass":
        return (
          <g
            stroke={color}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="32" cy="32" r="19" fill={color} fillOpacity="0.14" />
            <polygon points="32,16 37,32 32,48 27,32" fill={color} fillOpacity="0.35" />
            <polygon points="16,32 32,27 48,32 32,37" fill="none" />
          </g>
        );
    }
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={ariaHidden ? undefined : "img"}
      aria-hidden={ariaHidden || undefined}
      aria-label={ariaHidden ? undefined : accessibleTitle}
      focusable="false"
    >
      {!ariaHidden && <title>{accessibleTitle}</title>}
      {renderGlyph()}
    </svg>
  );
};

export const KeypadSymbolSvg = JungleSymbolSvg;

/* ==========================================================================
   4. Braille Tactile Dot Pads (6-Dot 2x3 Raised Tactile Grid)
   ========================================================================== */

export type BrailleDotNumber = 1 | 2 | 3 | 4 | 5 | 6;

export type BrailleDotsInput =
  | ReadonlyArray<number | boolean>
  | ReadonlyArray<ReadonlyArray<number | boolean>>
  | string
  | null
  | undefined;

const BRAILLE_DOT_COORDS: ReadonlyArray<{
  dot: BrailleDotNumber;
  cx: number;
  cy: number;
}> = [
  { dot: 1, cx: 22, cy: 22 },
  { dot: 2, cx: 22, cy: 48 },
  { dot: 3, cx: 22, cy: 74 },
  { dot: 4, cx: 46, cy: 22 },
  { dot: 5, cx: 46, cy: 48 },
  { dot: 6, cx: 46, cy: 74 },
];

function isValidBrailleDotNumber(n: number): n is BrailleDotNumber {
  return Number.isInteger(n) && n >= 1 && n <= 6;
}

/**
 * Normalize any Braille dot representation (1-based dot list [1,3,4], 6-element
 * boolean/0-1 mask, 3x2 or 2x3 matrix, Unicode Braille char U+2800..U+283F, or
 * binary/comma string) into a sorted array of active dot numbers 1..6.
 */
export function normalizeBrailleDots(
  input: BrailleDotsInput,
): BrailleDotNumber[] {
  const active = new Set<BrailleDotNumber>();
  if (input === null || input === undefined) {
    return [];
  }

  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) {
      return [];
    }
    const firstCode = trimmed.charCodeAt(0);
    if (trimmed.length === 1 && firstCode >= 0x2800 && firstCode <= 0x283f) {
      const mask = firstCode - 0x2800;
      for (let bit = 0; bit < 6; bit += 1) {
        if ((mask & (1 << bit)) !== 0) {
          active.add((bit + 1) as BrailleDotNumber);
        }
      }
    } else if (/^[01.*oOxX]{6}$/.test(trimmed)) {
      for (let i = 0; i < 6; i += 1) {
        const ch = trimmed[i];
        if (ch === "1" || ch === "*" || ch === "o" || ch === "O" || ch === "x" || ch === "X") {
          active.add((i + 1) as BrailleDotNumber);
        }
      }
    } else {
      const tokens = trimmed.split(/[^0-9]+/).filter(Boolean);
      for (const token of tokens) {
        const parsed = Number.parseInt(token, 10);
        if (isValidBrailleDotNumber(parsed)) {
          active.add(parsed);
        }
      }
    }
    return Array.from(active).sort((a, b) => a - b);
  }

  if (!Array.isArray(input) || input.length === 0) {
    return [];
  }

  // 2D matrix support: 3x2 [[d1,d4],[d2,d5],[d3,d6]] or 2x3 [[d1,d2,d3],[d4,d5,d6]]
  if (Array.isArray(input[0])) {
    const matrix = input as ReadonlyArray<ReadonlyArray<number | boolean>>;
    if (matrix.length === 3 && (matrix[0]?.length ?? 0) >= 2) {
      const rowMap: ReadonlyArray<[BrailleDotNumber, BrailleDotNumber]> = [
        [1, 4],
        [2, 5],
        [3, 6],
      ];
      for (let r = 0; r < 3; r += 1) {
        const pair = rowMap[r];
        if (pair && Boolean(matrix[r]?.[0])) {
          active.add(pair[0]);
        }
        if (pair && Boolean(matrix[r]?.[1])) {
          active.add(pair[1]);
        }
      }
    } else if (matrix.length === 2 && (matrix[0]?.length ?? 0) >= 3) {
      for (let c = 0; c < 2; c += 1) {
        for (let r = 0; r < 3; r += 1) {
          if (Boolean(matrix[c]?.[r])) {
            active.add((c * 3 + r + 1) as BrailleDotNumber);
          }
        }
      }
    }
    return Array.from(active).sort((a, b) => a - b);
  }

  const flat = input as ReadonlyArray<number | boolean>;

  // Boolean mask [b1, b2, b3, b4, b5, b6]
  if (flat.every((item) => typeof item === "boolean")) {
    for (let i = 0; i < Math.min(6, flat.length); i += 1) {
      if (flat[i]) {
        active.add((i + 1) as BrailleDotNumber);
      }
    }
    return Array.from(active).sort((a, b) => a - b);
  }

  const nums = flat.filter((item): item is number => typeof item === "number");
  // 6-element binary bitmask [1, 0, 1, 1, 0, 0]
  if (nums.length === 6 && nums.every((n) => n === 0 || n === 1)) {
    for (let i = 0; i < 6; i += 1) {
      if (nums[i] === 1) {
        active.add((i + 1) as BrailleDotNumber);
      }
    }
    return Array.from(active).sort((a, b) => a - b);
  }

  // 0-based index list [0..5] when 0 is present
  if (nums.some((n) => n === 0) && nums.every((n) => n >= 0 && n <= 5)) {
    for (const n of nums) {
      const mapped = n + 1;
      if (isValidBrailleDotNumber(mapped)) {
        active.add(mapped);
      }
    }
    return Array.from(active).sort((a, b) => a - b);
  }

  // Standard 1-based Braille dot indices [1..6]
  for (const n of nums) {
    if (isValidBrailleDotNumber(n)) {
      active.add(n);
    }
  }
  return Array.from(active).sort((a, b) => a - b);
}

export function formatBrailleDotsVi(dotsInput: BrailleDotsInput): string {
  const raised = normalizeBrailleDots(dotsInput);
  if (raised.length === 0) {
    return "Chấm nổi Braille: không có chấm nổi";
  }
  return `Chấm nổi Braille: chấm ${raised.join(", ")}`;
}

export interface BrailleTactilePadProps {
  dots: BrailleDotsInput;
  size?: number;
  variant?: "blind" | "manual";
  showDotNumbers?: boolean;
  ariaLabel?: string;
  className?: string;
}

export const BrailleTactilePad: React.FC<BrailleTactilePadProps> = ({
  dots,
  size = 56,
  variant = "blind",
  showDotNumbers = false,
  ariaLabel,
  className,
}) => {
  const uid = useId().replace(/:/g, "");
  const domeGradId = `braille-dome-${uid}`;
  const raisedSet = new Set<BrailleDotNumber>(normalizeBrailleDots(dots));
  const width = Math.round(size);
  const height = Math.round((size * 96) / 68);
  const resolvedLabel = ariaLabel ?? formatBrailleDotsVi(dots);

  const plateFill = variant === "manual" ? "#161E19" : "#1E232B";
  const plateStroke = variant === "manual" ? "#4D6455" : "#475060";

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 68 96"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label={resolvedLabel}
      focusable="false"
    >
      <title>{resolvedLabel}</title>
      <defs>
        <radialGradient id={domeGradId} cx="36%" cy="32%" r="68%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="58%" stopColor="#E2E8F0" />
          <stop offset="100%" stopColor="#94A3B8" />
        </radialGradient>
      </defs>

      {/* Tactile embossed steel plate */}
      <rect
        x="3"
        y="3"
        width="62"
        height="90"
        rx="12"
        fill={plateFill}
        stroke={plateStroke}
        strokeWidth="2.5"
      />
      <rect
        x="7"
        y="7"
        width="54"
        height="82"
        rx="8"
        stroke="rgba(248, 250, 252, 0.08)"
        strokeWidth="1.2"
      />

      {/* Center tactile divider guide */}
      <line
        x1="34"
        y1="14"
        x2="34"
        y2="82"
        stroke="rgba(148, 163, 184, 0.14)"
        strokeWidth="1.2"
        strokeDasharray="3 3"
      />

      {BRAILLE_DOT_COORDS.map(({ dot, cx, cy }) => {
        const isRaised = raisedSet.has(dot);
        return (
          <g key={dot} data-dot={dot} data-raised={isRaised ? "true" : "false"}>
            {isRaised ? (
              <>
                <circle
                  cx={cx}
                  cy={cy + 2.4}
                  r="8.4"
                  fill="rgba(0, 0, 0, 0.72)"
                />
                <circle
                  cx={cx}
                  cy={cy}
                  r="8.2"
                  fill={`url(#${domeGradId})`}
                  stroke="#F8FAFC"
                  strokeWidth="1"
                />
                <circle
                  cx={cx - 2.4}
                  cy={cy - 2.4}
                  r="2.1"
                  fill="#FFFFFF"
                  fillOpacity="0.9"
                />
              </>
            ) : (
              <circle
                cx={cx}
                cy={cy}
                r="4.8"
                fill="#12161C"
                stroke="rgba(148, 163, 184, 0.34)"
                strokeWidth="1.5"
              />
            )}
            {showDotNumbers && (
              <text
                x={dot <= 3 ? cx - 12 : cx + 12}
                y={cy + 3}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="700"
                fill="rgba(203, 213, 225, 0.7)"
              >
                {dot}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};

export const BrailleDotPad = BrailleTactilePad;

/* ==========================================================================
   5. BOMBANANA! Emblem (Pure Inline SVG Crest & Optional Wordmark)
   ========================================================================== */

export interface BombananaEmblemProps {
  size?: number;
  showWordmark?: boolean;
  subtitleVi?: string;
  className?: string;
  title?: string;
}

export const BombananaEmblem: React.FC<BombananaEmblemProps> = ({
  size = 44,
  showWordmark = false,
  subtitleVi = "3 Chú Khỉ Gỡ Bom",
  className,
  title = "Biểu tượng BOMBANANA!",
}) => {
  const uid = useId().replace(/:/g, "");
  const bgGradId = `bb-crest-bg-${uid}`;
  const bananaGradId = `bb-banana-gold-${uid}`;

  const emblemSvg = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={title}
      focusable="false"
    >
      <title>{title}</title>
      <defs>
        <linearGradient id={bgGradId} x1="14" y1="10" x2="106" y2="110" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#222D26" />
          <stop offset="100%" stopColor="#111613" />
        </linearGradient>
        <linearGradient id={bananaGradId} x1="26" y1="28" x2="92" y2="96" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FEF08A" />
          <stop offset="45%" stopColor="#FACC15" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
      </defs>

      {/* Arcade Shield Badge */}
      <rect
        x="8"
        y="8"
        width="104"
        height="104"
        rx="24"
        fill={`url(#${bgGradId})`}
        stroke="#FACC15"
        strokeWidth="4"
      />
      <rect
        x="15"
        y="15"
        width="90"
        height="90"
        rx="18"
        stroke="rgba(74, 222, 128, 0.35)"
        strokeWidth="2"
      />

      {/* Tropical Jungle Leaves Backdrop */}
      <path
        d="M22 80C18 58 29 38 49 34C48 54 37 72 22 80Z"
        fill="#059669"
        stroke="#4ADE80"
        strokeWidth="2.4"
      />
      <path
        d="M96 86C101 66 93 48 75 43C74 62 83 78 96 86Z"
        fill="#059669"
        stroke="#4ADE80"
        strokeWidth="2.4"
      />

      {/* Banana-Bomb Body */}
      <path
        d="M39 29C31 53 43 81 71 92C84 97 96 92 101 84C86 84 67 74 57 54C52 44 50 34 52 26Z"
        fill={`url(#${bananaGradId})`}
        stroke="#111613"
        strokeWidth="3.5"
        strokeLinejoin="round"
      />

      {/* Bomb Detonator Collar & Mini Hazard Timer Band */}
      <path
        d="M47 58L69 47L76 60L54 71Z"
        fill="#181B20"
        stroke="#F8FAFC"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="58" cy="59" r="3.2" fill="#EF4444" />
      <circle cx="66" cy="55" r="3.2" fill="#4ADE80" />

      {/* Fuse Cap & Burning Spark */}
      <rect
        x="39"
        y="20"
        width="15"
        height="9"
        rx="3"
        transform="rotate(-12 39 20)"
        fill="#333944"
        stroke="#CBD5E1"
        strokeWidth="2"
      />
      <path
        d="M47 19C51 11 63 11 68 18"
        stroke="#E2E8F0"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      {/* Fuse Starburst Spark */}
      <polygon
        points="73,9 76,16 83,14 78,20 84,25 76,24 74,31 71,24 63,25 69,20 65,14 71,16"
        fill="#F97316"
        stroke="#FEF08A"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );

  if (!showWordmark) {
    return className ? <span className={className}>{emblemSvg}</span> : emblemSvg;
  }

  return (
    <div
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "10px",
      }}
    >
      {emblemSvg}
      <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.1 }}>
        <span
          style={{
            fontFamily: "var(--font-heading)",
            fontWeight: 800,
            fontSize: "1.2rem",
            letterSpacing: "0.03em",
            color: "var(--brand-primary)",
          }}
        >
          BOMBANANA!
        </span>
        {subtitleVi && (
          <span
            style={{
              fontSize: "0.75rem",
              fontWeight: 600,
              color: "var(--text-secondary)",
            }}
          >
            {subtitleVi}
          </span>
        )}
      </div>
    </div>
  );
};

/* ==========================================================================
   6. Emoji-Free Monkey Role Avatars & Crisp 16-20px Arcade UI Icons
   ========================================================================== */

export interface RoleMonkeyIconProps {
  role: SeatRole | RoleViewType;
  size?: number;
  className?: string;
  ariaHidden?: boolean;
}

const ROLE_TITLES_VI: Record<SeatRole | RoleViewType, string> = {
  blind: "Khỉ Mù — Đôi Tay gỡ bom",
  deaf: "Khỉ Điếc — Đôi Mắt quan sát",
  mute: "Khỉ Câm — Bộ Não Cẩm nang",
  spectator: "Khán giả quan sát phòng",
};

export const RoleMonkeyIcon: React.FC<RoleMonkeyIconProps> = ({
  role,
  size = 24,
  className,
  ariaHidden = true,
}) => {
  const title = ROLE_TITLES_VI[role];
  const accent =
    role === "blind"
      ? "#CBD5E1"
      : role === "deaf"
        ? "#FACC15"
        : role === "mute"
          ? "#4ADE80"
          : "#94A3B8";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={ariaHidden ? undefined : "img"}
      aria-hidden={ariaHidden || undefined}
      aria-label={ariaHidden ? undefined : title}
      focusable="false"
    >
      {!ariaHidden && <title>{title}</title>}
      {/* Monkey Ears & Head */}
      <circle cx="6.5" cy="16" r="3.5" fill="#222D26" stroke={accent} strokeWidth="1.8" />
      <circle cx="25.5" cy="16" r="3.5" fill="#222D26" stroke={accent} strokeWidth="1.8" />
      <circle cx="16" cy="16" r="10" fill="#1B231E" stroke={accent} strokeWidth="2" />

      {role === "blind" && (
        <>
          {/* Blindfold visor over eyes */}
          <rect x="7.5" y="11.5" width="17" height="5.5" rx="2.5" fill={accent} />
          <path d="M12.5 21.5C14 23 18 23 19.5 21.5" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}

      {role === "deaf" && (
        <>
          {/* Heavy ear-muff blocks + wide alert eyes */}
          <rect x="3" y="11" width="4.5" height="10" rx="2" fill="#EF4444" stroke={accent} strokeWidth="1.4" />
          <rect x="24.5" y="11" width="4.5" height="10" rx="2" fill="#EF4444" stroke={accent} strokeWidth="1.4" />
          <circle cx="12.5" cy="15" r="2" fill={accent} />
          <circle cx="19.5" cy="15" r="2" fill={accent} />
          <path d="M13 21.5H19" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}

      {role === "mute" && (
        <>
          {/* Alert eyes + X-taped mouth */}
          <circle cx="12.5" cy="14" r="1.8" fill={accent} />
          <circle cx="19.5" cy="14" r="1.8" fill={accent} />
          <rect x="10.5" y="18.5" width="11" height="5.5" rx="2" fill="rgba(239, 68, 68, 0.22)" stroke="#F87171" strokeWidth="1.5" />
          <path d="M13.5 19.8L18.5 22.8M18.5 19.8L13.5 22.8" stroke="#F8FAFC" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}

      {role === "spectator" && (
        <>
          <circle cx="12.5" cy="15" r="1.8" fill={accent} />
          <circle cx="19.5" cy="15" r="1.8" fill={accent} />
          <circle cx="16" cy="21" r="1.8" stroke={accent} strokeWidth="1.6" />
        </>
      )}
    </svg>
  );
};

export type ArcadeIconName =
  | "volume_on"
  | "volume_off"
  | "volume_locked"
  | "mic"
  | "mic_off"
  | "lock"
  | "unlock"
  | "crown"
  | "trophy"
  | "bolt"
  | "flame"
  | "hand_slap"
  | "scissors"
  | "refresh"
  | "play"
  | "kick"
  | "check"
  | "warning"
  | "close"
  | "book"
  | "brush"
  | "chat";

export interface ArcadeIconProps {
  name: ArcadeIconName;
  size?: number;
  className?: string;
  title?: string;
}

export const ArcadeIcon: React.FC<ArcadeIconProps> = ({
  name,
  size = 18,
  className,
  title,
}) => {
  const renderPath = (): React.ReactNode => {
    switch (name) {
      case "volume_on":
        return (
          <>
            <path d="M11 5L6 9H3V15H6L11 19V5Z" />
            <path d="M15.5 8.5C17 10 17 14 15.5 15.5" />
            <path d="M18.5 6C21.2 8.8 21.2 15.2 18.5 18" />
          </>
        );
      case "volume_off":
        return (
          <>
            <path d="M11 5L6 9H3V15H6L11 19V5Z" />
            <path d="M16 9L21 15M21 9L16 15" />
          </>
        );
      case "volume_locked":
        return (
          <>
            <path d="M10 5L5.5 9H2.5V15H5.5L10 19V5Z" />
            <rect x="14" y="11" width="7" height="6" rx="1.5" />
            <path d="M15.5 11V9C15.5 7.8 16.4 7 17.5 7C18.6 7 19.5 7.8 19.5 9V11" />
          </>
        );
      case "mic":
        return (
          <>
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11C5 14.9 8.1 18 12 18C15.9 18 19 14.9 19 11" />
            <path d="M12 18V21M8 21H16" />
          </>
        );
      case "mic_off":
        return (
          <>
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11C5 14.9 8.1 18 12 18C15.9 18 19 14.9 19 11" />
            <path d="M12 18V21M3 3L21 21" />
          </>
        );
      case "lock":
        return (
          <>
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V7C8 4.8 9.8 3 12 3C14.2 3 16 4.8 16 7V11" />
          </>
        );
      case "unlock":
        return (
          <>
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V7C8 4.8 9.8 3 12 3C13.9 3 15.4 4.2 15.9 6" />
          </>
        );
      case "crown":
        return <path d="M3 18L5 7L10 12L12 5L14 12L19 7L21 18H3Z" />;
      case "trophy":
        return (
          <>
            <path d="M7 4H17V10C17 12.8 14.8 15 12 15C9.2 15 7 12.8 7 10V4Z" />
            <path d="M7 6H4V8C4 10 5.5 11 7 11M17 6H20V8C20 10 18.5 11 17 11" />
            <path d="M12 15V20M8 20H16" />
          </>
        );
      case "bolt":
        return <path d="M13 2L4 14H11L10 22L20 10H13L13 2Z" />;
      case "flame":
        return (
          <path d="M12 3C15 7 19 9.5 19 14.5C19 18.4 15.9 21 12 21C8.1 21 5 18.4 5 14.5C5 11.5 6.8 9 9 7C9 9.5 10.5 10.5 11.5 10.5C10.5 7.5 10.8 5 12 3Z" />
        );
      case "hand_slap":
        return (
          <>
            <path d="M8 12V5.5C8 4.7 8.7 4 9.5 4C10.3 4 11 4.7 11 5.5V11" />
            <path d="M11 10V4.5C11 3.7 11.7 3 12.5 3C13.3 3 14 3.7 14 4.5V10" />
            <path d="M14 10.5V5.5C14 4.7 14.7 4 15.5 4C16.3 4 17 4.7 17 5.5V13" />
            <path d="M8 11.5L6.2 10.2C5.5 9.7 4.5 9.9 4.1 10.6C3.8 11.2 4 12 4.5 12.5L9 19.5C10 20.5 11.5 21 13 21H15C17.8 21 20 18.8 20 16V11C20 10.2 19.3 9.5 18.5 9.5C17.7 9.5 17 10.2 17 11" />
          </>
        );
      case "scissors":
        return (
          <>
            <circle cx="6" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M20 4L8.5 15.5M14.5 14.5L20 20M8.5 8.5L12 12" />
          </>
        );
      case "refresh":
        return (
          <>
            <path d="M20 11A8 8 0 1 0 18 16.5" />
            <path d="M20 5V11H14" />
          </>
        );
      case "play":
        return <polygon points="6,4 20,12 6,20" />;
      case "kick":
        return (
          <>
            <circle cx="10" cy="8" r="3.5" />
            <path d="M4 19C4 15.7 6.7 13 10 13C13.3 13 16 15.7 16 19" />
            <path d="M17 8L21 12M21 8L17 12" />
          </>
        );
      case "check":
        return <path d="M4 12.5L9.5 18L20 6" />;
      case "warning":
        return (
          <>
            <path d="M12 3L2 20H22L12 3Z" />
            <path d="M12 9V13.5M12 17H12.01" />
          </>
        );
      case "close":
        return <path d="M6 6L18 18M18 6L6 18" />;
      case "book":
        return (
          <>
            <path d="M3 5.5C3 4.7 3.7 4 4.5 4H11C12.1 4 12 5 12 6V20C12 19.2 11.2 18.5 10 18.5H4.5C3.7 18.5 3 17.8 3 17V5.5Z" />
            <path d="M21 5.5C21 4.7 20.3 4 19.5 4H13C11.9 4 12 5 12 6V20C12 19.2 12.8 18.5 14 18.5H19.5C20.3 18.5 21 17.8 21 17V5.5Z" />
          </>
        );
      case "brush":
        return (
          <>
            <path d="M18.5 3.5L20.5 5.5L11 15L9 13L18.5 3.5Z" />
            <path d="M9 13C6.8 13 5.5 14.5 5.5 16.5C5.5 17.8 4.6 18.6 3.5 19C5 20 6.8 20.3 8.3 19.7C9.8 19.1 11 17.4 11 15" />
          </>
        );
      case "chat":
        return (
          <path d="M4 5.5C4 4.7 4.7 4 5.5 4H18.5C19.3 4 20 4.7 20 5.5V14.5C20 15.3 19.3 16 18.5 16H9L4 20V5.5Z" />
        );
    }
  };

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      {title && <title>{title}</title>}
      {renderPath()}
    </svg>
  );
};
