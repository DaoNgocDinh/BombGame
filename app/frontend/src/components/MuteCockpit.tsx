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
import type { RoomStateResponse, SeatRole } from "../types/game";
import * as SvgPrimitivesModule from "./SvgPrimitives";
import {
  JUNGLE_KEYPAD_SYMBOLS,
  JungleSymbolSvg,
  RoleMonkeyIcon,
} from "./SvgPrimitives";

/* ==========================================================================
 * Exported Types & Contract Constants
 * ========================================================================== */

export type ManualTabId = "wires" | "button" | "keypad" | "simon";
export type GestureCategory = "color" | "fingers" | "action";

export interface ManualTabMeta {
  id: ManualTabId;
  labelVi: string;
  shortVi: string;
}

export interface GestureOption {
  category: GestureCategory;
  value: string;
  labelVi: string;
  swatchHex?: string;
  textHex?: string;
}

export interface SvgDrawingStroke {
  stroke_id?: string;
  color: string;
  points: number[][];
  created_at?: number;
}

export interface MuteGestureFeedItem {
  gesture_id?: string;
  category: GestureCategory | string;
  value: string;
  created_at?: number;
}

export interface MuteSlapEventItem {
  slap_id?: string;
  sender_name?: string;
  created_at?: number;
}

export interface NormalizedWireRuleGroup {
  groupVi: string;
  itemsVi: readonly string[];
}

export interface NormalizedLedStripItem {
  colorVi: string;
  hex: string;
  digitVi: string;
}

export interface NormalizedButtonManual {
  rulesVi: readonly string[];
  stripVi: readonly NormalizedLedStripItem[];
}

export interface NormalizedKeypadCell {
  symbolId: string;
  labelVi: string;
  brailleDots: readonly number[];
}

export interface MuteCockpitProps {
  roomState?: RoomStateResponse | null;
  match?: RoomStateResponse["match"] | Record<string, unknown> | null;
  manual?: Record<string, unknown> | null;
  comms?: RoomStateResponse["comms"] | null;
  role?: SeatRole | null;
  effectiveRole?: SeatRole | null;
  demoRole?: SeatRole | null;
  sessionToken?: string | null;
  disabled?: boolean;
  initialTab?: ManualTabId;
  onSendGesture?: (
    category: GestureCategory,
    value: string,
  ) => Promise<unknown> | void;
  onSendDrawingStroke?: (
    color: string,
    points: number[][],
  ) => Promise<unknown> | void;
  onClearDrawing?: () => Promise<unknown> | void;
  onSendSlap?: () => Promise<unknown> | void;
  onSlapSent?: () => void;
  onRefreshState?: () => Promise<void> | void;
  onError?: (messageVi: string) => void;
  className?: string;
}

export const DRAWING_VIEWBOX_WIDTH = 320;
export const DRAWING_VIEWBOX_HEIGHT = 200;

export const MUTE_MANUAL_TABS: readonly ManualTabMeta[] = [
  { id: "wires", labelVi: "Dây Điện", shortVi: "4–6 dây & mã serial" },
  { id: "button", labelVi: "Nút Bấm", shortVi: "Nhấn nhả & dải đèn giữ" },
  { id: "keypad", labelVi: "Bàn Phím Ký Hiệu", shortVi: "Cột ký hiệu & chấm nổi" },
  { id: "simon", labelVi: "Đèn Simon", shortVi: "Bảng màu theo lỗi Strike" },
] as const;

export const MUTE_GESTURE_COLORS: readonly GestureOption[] = [
  { category: "color", value: "red", labelVi: "Đỏ", swatchHex: "#EF4444", textHex: "#FFFFFF" },
  { category: "color", value: "yellow", labelVi: "Vàng", swatchHex: "#FACC15", textHex: "#111613" },
  { category: "color", value: "blue", labelVi: "Xanh dương", swatchHex: "#3B82F6", textHex: "#FFFFFF" },
  { category: "color", value: "green", labelVi: "Xanh lá", swatchHex: "#22C55E", textHex: "#09140D" },
  { category: "color", value: "white", labelVi: "Trắng", swatchHex: "#F8FAFC", textHex: "#111613" },
  { category: "color", value: "black", labelVi: "Đen", swatchHex: "#18181B", textHex: "#F8FAFC" },
] as const;

export const MUTE_GESTURE_FINGERS: readonly GestureOption[] = [
  { category: "fingers", value: "1", labelVi: "1 ngón" },
  { category: "fingers", value: "2", labelVi: "2 ngón" },
  { category: "fingers", value: "3", labelVi: "3 ngón" },
  { category: "fingers", value: "4", labelVi: "4 ngón" },
  { category: "fingers", value: "5", labelVi: "5 ngón" },
] as const;

export const MUTE_GESTURE_ACTIONS: readonly GestureOption[] = [
  { category: "action", value: "cut", labelVi: "Cắt" },
  { category: "action", value: "press", labelVi: "Bấm" },
  { category: "action", value: "hold", labelVi: "Giữ" },
  { category: "action", value: "release", labelVi: "Thả" },
  { category: "action", value: "wait", labelVi: "Chờ" },
] as const;

export const DRAWING_PAD_COLORS: readonly { hex: string; labelVi: string }[] = [
  { hex: "#FACC15", labelVi: "Vàng chuối" },
  { hex: "#4ADE80", labelVi: "Xanh lá rừng" },
  { hex: "#EF4444", labelVi: "Đỏ cảnh báo" },
  { hex: "#38BDF8", labelVi: "Xanh dương" },
  { hex: "#F8FAFC", labelVi: "Trắng phấn" },
] as const;

export const GESTURE_COLOR_OPTIONS = MUTE_GESTURE_COLORS;
export const GESTURE_FINGER_OPTIONS = MUTE_GESTURE_FINGERS;
export const GESTURE_ACTION_OPTIONS = MUTE_GESTURE_ACTIONS;
export const DRAWING_SWATCHES = DRAWING_PAD_COLORS;

const DEFAULT_WIRES_RULES_VI: readonly NormalizedWireRuleGroup[] = [
  {
    groupVi: "Trường hợp 4 dây điện",
    itemsVi: [
      "Nếu có từ 2 dây Đỏ trở lên và chữ số cuối Mã Serial là số lẻ: cắt dây Đỏ cuối cùng.",
      "Ngược lại, nếu dây cuối cùng màu Vàng và không có dây Đỏ nào: cắt dây số 1.",
      "Ngược lại, nếu có đúng 1 dây Xanh dương: cắt dây số 1.",
      "Ngược lại, nếu có từ 2 dây Vàng trở lên: cắt dây số 4; các trường hợp còn lại cắt dây số 2.",
    ],
  },
  {
    groupVi: "Trường hợp 5 dây điện",
    itemsVi: [
      "Nếu dây cuối cùng màu Đen và chữ số cuối Mã Serial là số lẻ: cắt dây số 4.",
      "Ngược lại, nếu có đúng 1 dây Đỏ và từ 2 dây Vàng trở lên: cắt dây số 1.",
      "Ngược lại, nếu không có dây Đen nào: cắt dây số 2; các trường hợp còn lại cắt dây số 1.",
    ],
  },
  {
    groupVi: "Trường hợp 6 dây điện",
    itemsVi: [
      "Nếu không có dây Vàng và chữ số cuối Mã Serial là số lẻ: cắt dây số 3.",
      "Ngược lại, nếu có đúng 1 dây Vàng và từ 2 dây Trắng trở lên: cắt dây số 4.",
      "Ngược lại, nếu không có dây Đỏ nào: cắt dây số 6; các trường hợp còn lại cắt dây số 4.",
    ],
  },
] as const;

const DEFAULT_BUTTON_RULES_VI: readonly string[] = [
  "Nếu nút màu Xanh dương và ghi chữ 'GIỮ': nhấn giữ nút và xem bảng màu Dải đèn LED.",
  "Nếu nút màu Đỏ và ghi chữ 'BẤM': bấm nhả ngay lập tức (không giữ).",
  "Nếu nút màu Vàng hoặc ghi chữ 'CHUỐI': nhấn giữ nút và đối chiếu màu Dải đèn LED.",
  "Nếu nút màu Trắng hoặc Đen ghi chữ 'BÙM' khi đội đã có từ 1 lỗi Strike: bấm nhả ngay; ngược lại nhấn giữ nút.",
] as const;

const DEFAULT_LED_STRIP_VI: readonly NormalizedLedStripItem[] = [
  { colorVi: "Dải đèn Xanh dương", hex: "#3B82F6", digitVi: "Thả nút khi đồng hồ có chữ số 4" },
  { colorVi: "Dải đèn Vàng", hex: "#FACC15", digitVi: "Thả nút khi đồng hồ có chữ số 5" },
  { colorVi: "Dải đèn Đỏ / Cam", hex: "#EF4444", digitVi: "Thả nút khi đồng hồ có chữ số 1" },
  { colorVi: "Dải đèn Xanh lá / Trắng", hex: "#22C55E", digitVi: "Thả nút khi đồng hồ có chữ số 2" },
] as const;

const DEFAULT_KEYPAD_COLUMNS: readonly (readonly string[])[] = [
  ["banana", "coconut", "monkey_paw", "jungle_leaf", "tribal_totem"],
  ["coconut", "hibiscus", "coiled_snake", "skull_idol", "banana"],
  ["tribal_totem", "jungle_leaf", "hibiscus", "monkey_paw", "coiled_snake"],
  ["skull_idol", "banana", "tribal_totem", "coconut", "hibiscus"],
] as const;

const DEFAULT_SIMON_TABLE_VI: readonly {
  bucketIndex: number;
  strikesVi: string;
  redVi: string;
  blueVi: string;
  greenVi: string;
  yellowVi: string;
}[] = [
  {
    bucketIndex: 0,
    strikesVi: "0 lỗi (0 Strike)",
    redVi: "Nút 2 (Xanh dương)",
    blueVi: "Nút 1 (Đỏ)",
    greenVi: "Nút 4 (Vàng)",
    yellowVi: "Nút 3 (Xanh lá)",
  },
  {
    bucketIndex: 1,
    strikesVi: "1 lỗi (1 Strike)",
    redVi: "Nút 4 (Vàng)",
    blueVi: "Nút 3 (Xanh lá)",
    greenVi: "Nút 2 (Xanh dương)",
    yellowVi: "Nút 1 (Đỏ)",
  },
  {
    bucketIndex: 2,
    strikesVi: "2+ lỗi (2 Strikes)",
    redVi: "Nút 3 (Xanh lá)",
    blueVi: "Nút 4 (Vàng)",
    greenVi: "Nút 1 (Đỏ)",
    yellowVi: "Nút 2 (Xanh dương)",
  },
] as const;

const SYMBOL_LABEL_VI_MAP: Record<string, string> = {
  banana: "Chuối",
  coconut: "Dừa",
  monkey_paw: "Khỉ",
  monkey: "Khỉ",
  jungle_leaf: "Lá",
  leaf: "Lá",
  tribal_totem: "Vương miện",
  crown: "Vương miện",
  coiled_snake: "Sấm",
  lightning: "Sấm",
  hibiscus: "Lửa",
  fire: "Lửa",
  skull_idol: "Bom",
  bomb: "Bom",
};

const SYMBOL_BRAILLE_FALLBACK_MAP: Record<string, readonly number[]> = {
  banana: [1, 2],
  coconut: [1, 4],
  monkey_paw: [1, 3, 4],
  monkey: [1, 3, 4],
  jungle_leaf: [1, 2, 3],
  leaf: [1, 2, 3],
  tribal_totem: [1, 4, 5, 6],
  crown: [1, 4, 5, 6],
  coiled_snake: [2, 3, 4],
  lightning: [2, 3, 4],
  hibiscus: [1, 2, 5],
  fire: [1, 2, 5],
  skull_idol: [1, 2, 3, 4, 5, 6],
  bomb: [1, 2, 3, 4, 5, 6],
};

/* ==========================================================================
 * Runtime Guards, API/SFX Bridges & Manual Normalizers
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

function resolveApiBaseUrl(): string {
  const mod = apiClient as unknown as AnyRecord;
  if (typeof mod.API_BASE_URL === "string") {
    return mod.API_BASE_URL.replace(/\/$/, "");
  }
  if (typeof mod.API_BASE === "string") {
    return mod.API_BASE.replace(/\/$/, "");
  }
  return "";
}

function resolveAuthSessionToken(explicitToken?: string | null): string | null {
  if (explicitToken && explicitToken.trim().length > 0) {
    return explicitToken.trim();
  }
  const mod = apiClient as unknown as AnyRecord;
  for (const getter of ["getSessionToken", "readSessionToken"]) {
    if (typeof mod[getter] === "function") {
      try {
        const tok = (mod[getter] as () => unknown)();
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
      for (const key of [
        "bombanana_session_token",
        "bombanana.session_token",
        "bombanana:session_token",
        "session_token",
        "x_session_token",
      ]) {
        const v = storage.getItem(key);
        if (v && v.trim().length > 0) {
          return v.trim();
        }
      }
    } catch {
      // Ignore storage errors
    }
  }
  return null;
}

function playSlapBop(): void {
  const mod = sfxModule as unknown as AnyRecord;
  for (const fnName of ["playSlapBop", "playSlap", "triggerSlapBop"]) {
    if (typeof mod[fnName] === "function") {
      try {
        (mod[fnName] as () => void)();
        return;
      } catch {
        // Fallback below
      }
    }
  }
  if (typeof mod.playSfx === "function") {
    try {
      (mod.playSfx as (sfxId: string) => void)("slap_bop");
      return;
    } catch {
      // Fallback below
    }
  }
  playButtonClick("tap");
}

async function parseHttpErrorVi(
  res: Response,
  fallbackVi: string,
): Promise<string> {
  try {
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      const body: unknown = await res.json();
      if (isRecord(body)) {
        const detail = asString(body.detail) ?? asString(body.message);
        if (detail) {
          return detail;
        }
      }
    }
  } catch {
    // Ignore parse error
  }
  if (res.status === 403) {
    return "Chỉ vai Khỉ Câm mới được thực hiện thao tác ra hiệu này (HTTP 403).";
  }
  if (res.status === 400) {
    return "Dữ liệu tín hiệu gửi đi không hợp lệ (HTTP 400).";
  }
  return fallbackVi;
}

async function sendSlap(headers: Record<string, string>): Promise<void> {
  const apiBase = resolveApiBaseUrl();
  const res = await fetch(`${apiBase}/api/comms/slap`, {
    method: "POST",
    headers,
  });
  if (!res.ok) {
    throw new Error(
      await parseHttpErrorVi(res, "Không thể gửi cú Tát đồng đội."),
    );
  }
}

function formatGestureBadgeVi(item: MuteGestureFeedItem): string {
  const cat = String(item.category).toLowerCase();
  const rawVal = String(item.value);
  const lowVal = rawVal.toLowerCase();
  if (cat === "color") {
    const found = MUTE_GESTURE_COLORS.find((o) => o.value === lowVal);
    return `Màu: ${found ? found.labelVi : rawVal}`;
  }
  if (cat === "fingers") {
    const found = MUTE_GESTURE_FINGERS.find((o) => o.value === lowVal);
    return `Số ngón: ${found ? found.labelVi : rawVal}`;
  }
  if (cat === "action") {
    const found = MUTE_GESTURE_ACTIONS.find((o) => o.value === lowVal);
    return `Lệnh: ${found ? found.labelVi : rawVal}`;
  }
  return `${cat}: ${rawVal}`;
}

function canonicalizeSymbolId(raw: string): string {
  const clean = raw.trim().toLowerCase();
  const catalogIds = JUNGLE_KEYPAD_SYMBOLS.map((s) =>
    String((s as unknown as AnyRecord).id ?? ""),
  );
  if (catalogIds.includes(clean)) {
    return clean;
  }
  if (clean.includes("chuối") || clean.includes("banana")) return "banana";
  if (clean.includes("dừa") || clean.includes("coconut")) return "coconut";
  if (clean.includes("khỉ") || clean.includes("monkey")) return "monkey_paw";
  if (clean.includes("lá") || clean.includes("leaf")) return "jungle_leaf";
  if (
    clean.includes("vương") ||
    clean.includes("totem") ||
    clean.includes("crown")
  ) {
    return "tribal_totem";
  }
  if (
    clean.includes("sấm") ||
    clean.includes("rắn") ||
    clean.includes("snake") ||
    clean.includes("lightning")
  ) {
    return "coiled_snake";
  }
  if (
    clean.includes("lửa") ||
    clean.includes("hoa") ||
    clean.includes("hibiscus") ||
    clean.includes("fire")
  ) {
    return "hibiscus";
  }
  if (
    clean.includes("bom") ||
    clean.includes("lâu") ||
    clean.includes("skull")
  ) {
    return "skull_idol";
  }
  return catalogIds[0] ?? "banana";
}

function getSymbolLabelVi(raw: string): string {
  if (SYMBOL_LABEL_VI_MAP[raw]) {
    return SYMBOL_LABEL_VI_MAP[raw];
  }
  const canon = canonicalizeSymbolId(raw);
  for (const entry of JUNGLE_KEYPAD_SYMBOLS) {
    const rec = entry as unknown as AnyRecord;
    if (rec.id === canon) {
      const vi =
        asString(rec.labelVi) ?? asString(rec.nameVi) ?? asString(rec.label);
      if (vi) {
        return vi;
      }
    }
  }
  return SYMBOL_LABEL_VI_MAP[canon] ?? raw;
}

function resolveBrailleDotsForSymbol(
  rawSymbol: string,
  explicitDots?: unknown,
): readonly number[] {
  if (Array.isArray(explicitDots)) {
    const numeric = explicitDots
      .map((d, idx) =>
        typeof d === "number"
          ? d
          : typeof d === "boolean" && d
            ? idx + 1
            : -1,
      )
      .filter((n) => n >= 1 && n <= 6);
    if (numeric.length > 0) {
      return numeric;
    }
  }
  const canon = canonicalizeSymbolId(rawSymbol);
  for (const entry of JUNGLE_KEYPAD_SYMBOLS) {
    const rec = entry as unknown as AnyRecord;
    if (rec.id === canon) {
      const candidate =
        rec.brailleDots ?? rec.braille_dots ?? rec.dots ?? rec.braille;
      if (Array.isArray(candidate)) {
        const parsed = candidate
          .map((d, idx) =>
            typeof d === "number"
              ? d
              : typeof d === "boolean" && d
                ? idx + 1
                : -1,
          )
          .filter((n) => n >= 1 && n <= 6);
        if (parsed.length > 0) {
          return parsed;
        }
      }
    }
  }
  return SYMBOL_BRAILLE_FALLBACK_MAP[canon] ?? [1, 2];
}

function collectDynamicStrings(val: unknown): string[] {
  if (typeof val === "string" && val.trim().length > 0) {
    return [val.trim()];
  }
  if (Array.isArray(val)) {
    const out: string[] = [];
    for (const entry of val) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        out.push(entry.trim());
      } else if (isRecord(entry)) {
        const parts = [
          asString(entry.wire_count ? `${String(entry.wire_count)} dây` : null),
          asString(entry.label) ?? asString(entry.title) ?? asString(entry.case),
          asString(entry.condition) ?? asString(entry.when) ?? asString(entry.if),
          asString(entry.instruction) ??
            asString(entry.action) ??
            asString(entry.rule) ??
            asString(entry.text) ??
            asString(entry.description),
        ].filter((x): x is string => Boolean(x));
        if (parts.length > 0) {
          out.push(parts.join(" — "));
        }
        if (Array.isArray(entry.rules)) {
          out.push(...collectDynamicStrings(entry.rules));
        }
      }
    }
    return out;
  }
  return [];
}

export function normalizeWiresManual(
  section: AnyRecord | null,
): readonly NormalizedWireRuleGroup[] {
  if (!section) {
    return DEFAULT_WIRES_RULES_VI;
  }
  const groups: NormalizedWireRuleGroup[] = [];
  const byCount =
    section.by_count ?? section.by_wire_count ?? section.wire_counts;
  if (isRecord(byCount)) {
    for (const [countKey, rulesVal] of Object.entries(byCount)) {
      const lines = collectDynamicStrings(rulesVal);
      if (lines.length > 0) {
        groups.push({
          groupVi: `Trường hợp ${countKey} dây điện`,
          itemsVi: lines,
        });
      }
    }
  }
  if (groups.length === 0 && Array.isArray(section.groups)) {
    for (const grp of section.groups) {
      if (!isRecord(grp)) continue;
      const title =
        asString(grp.groupVi) ??
        asString(grp.title) ??
        (grp.wire_count ? `Trường hợp ${String(grp.wire_count)} dây điện` : null) ??
        "Quy tắc dây điện";
      const lines = collectDynamicStrings(grp.itemsVi ?? grp.rules ?? grp.items);
      if (lines.length > 0) {
        groups.push({ groupVi: title, itemsVi: lines });
      }
    }
  }
  if (groups.length > 0) {
    return groups;
  }
  return DEFAULT_WIRES_RULES_VI;
}

export function normalizeButtonManual(
  section: AnyRecord | null,
): NormalizedButtonManual {
  if (!section) {
    return {
      rulesVi: DEFAULT_BUTTON_RULES_VI,
      stripVi: DEFAULT_LED_STRIP_VI,
    };
  }
  const dynamicRules = [
    ...collectDynamicStrings(section.rules),
    ...collectDynamicStrings(section.tap_rules),
    ...collectDynamicStrings(section.hold_rules),
    ...collectDynamicStrings(section.steps),
  ];
  const uniqueRules = Array.from(new Set(dynamicRules));

  const stripItems: NormalizedLedStripItem[] = [];
  const rawStrip =
    section.led_strip ?? section.strip_rules ?? section.strip_map;
  if (Array.isArray(rawStrip)) {
    for (const item of rawStrip) {
      if (!isRecord(item)) continue;
      const colorVi =
        asString(item.colorVi) ??
        asString(item.color_vi) ??
        asString(item.label) ??
        asString(item.color);
      const digit =
        asString(item.digitVi) ??
        (item.digit !== undefined
          ? `Thả nút khi đồng hồ có chữ số ${String(item.digit)}`
          : null) ??
        asString(item.rule);
      if (colorVi && digit) {
        stripItems.push({
          colorVi,
          hex: asString(item.hex) ?? "#FACC15",
          digitVi: digit,
        });
      }
    }
  } else if (isRecord(rawStrip)) {
    for (const [colorKey, digitVal] of Object.entries(rawStrip)) {
      stripItems.push({
        colorVi: `Dải đèn ${colorKey}`,
        hex: "#FACC15",
        digitVi: `Thả nút khi đồng hồ có chữ số ${String(digitVal)}`,
      });
    }
  }

  return {
    rulesVi: uniqueRules.length > 0 ? uniqueRules : DEFAULT_BUTTON_RULES_VI,
    stripVi: stripItems.length > 0 ? stripItems : DEFAULT_LED_STRIP_VI,
  };
}

export function normalizeKeypadManual(
  section: AnyRecord | null,
): readonly (readonly NormalizedKeypadCell[])[] {
  if (section && Array.isArray(section.columns)) {
    const cols = section.columns
      .filter(Array.isArray)
      .map((col) =>
        col
          .map((cell): NormalizedKeypadCell | null => {
            if (typeof cell === "string" && cell.trim().length > 0) {
              return {
                symbolId: cell,
                labelVi: getSymbolLabelVi(cell),
                brailleDots: resolveBrailleDotsForSymbol(cell),
              };
            }
            if (isRecord(cell)) {
              const sym =
                asString(cell.id) ??
                asString(cell.symbol) ??
                asString(cell.symbol_id) ??
                asString(cell.label);
              if (!sym) return null;
              return {
                symbolId: sym,
                labelVi:
                  asString(cell.label_vi) ??
                  asString(cell.labelVi) ??
                  getSymbolLabelVi(sym),
                brailleDots: resolveBrailleDotsForSymbol(
                  sym,
                  cell.braille_dots ?? cell.brailleDots ?? cell.braille,
                ),
              };
            }
            return null;
          })
          .filter((c): c is NormalizedKeypadCell => c !== null),
      )
      .filter((col) => col.length > 0);

    if (cols.length > 0) {
      return cols;
    }
  }

  return DEFAULT_KEYPAD_COLUMNS.map((col) =>
    col.map((sym) => ({
      symbolId: sym,
      labelVi: getSymbolLabelVi(sym),
      brailleDots: resolveBrailleDotsForSymbol(sym),
    })),
  );
}

function extractSectionForTab(
  manualObj: AnyRecord | null,
  tabId: ManualTabId,
): AnyRecord | null {
  if (!manualObj) {
    return null;
  }
  if (isRecord(manualObj[tabId])) {
    return manualObj[tabId] as AnyRecord;
  }
  const sections = manualObj.sections;
  if (isRecord(sections) && isRecord(sections[tabId])) {
    return sections[tabId] as AnyRecord;
  }
  if (Array.isArray(sections)) {
    for (const item of sections) {
      if (!isRecord(item)) continue;
      for (const k of ["kind", "module", "module_kind", "type", "id", "key", "section"]) {
        const v = asString(item[k])?.toLowerCase();
        if (v && (v === tabId || v.includes(tabId))) {
          return item;
        }
      }
      const title = (
        asString(item.title) ??
        asString(item.title_vi) ??
        asString(item.heading) ??
        ""
      ).toLowerCase();
      if (tabId === "wires" && title.includes("dây")) return item;
      if (
        tabId === "keypad" &&
        (title.includes("phím") || title.includes("ký hiệu"))
      ) {
        return item;
      }
      if (
        tabId === "simon" &&
        (title.includes("simon") || title.includes("đèn"))
      ) {
        return item;
      }
      if (
        tabId === "button" &&
        title.includes("nút") &&
        !title.includes("simon")
      ) {
        return item;
      }
    }
  }
  return null;
}

/* ==========================================================================
 * Crisp Inline SVG Icons & Tactile Braille Pad (Zero Raw Emojis)
 * ========================================================================== */

const SafeJungleSymbol: React.FC<{ symbolId: string; size?: number }> = ({
  symbolId,
  size = 22,
}) => {
  const canon = canonicalizeSymbolId(symbolId);
  const props = {
    id: canon,
    symbol: canon,
    symbolId: canon,
    kind: canon,
    size,
  } as unknown as React.ComponentProps<typeof JungleSymbolSvg>;
  return <JungleSymbolSvg {...props} />;
};

const BrailleTactilePad: React.FC<{
  dots: readonly number[];
  labelVi: string;
  size?: number;
}> = ({ dots, labelVi, size = 18 }) => {
  const sharedExports = SvgPrimitivesModule as unknown as AnyRecord;
  const SharedBraille = sharedExports.BrailleTactilePad;
  if (typeof SharedBraille === "function") {
    const Comp = SharedBraille as React.ComponentType<Record<string, unknown>>;
    return (
      <Comp
        dots={dots}
        activeDots={dots}
        pattern={dots}
        label={labelVi}
        ariaLabel={`Chấm nổi Braille ${labelVi}`}
        size={size}
      />
    );
  }
  const dotSet = new Set(dots);
  const coords: readonly [number, number, number][] = [
    [1, 6, 5],
    [2, 6, 12],
    [3, 6, 19],
    [4, 14, 5],
    [5, 14, 12],
    [6, 14, 19],
  ];
  return (
    <svg
      width={size}
      height={Math.round(size * 1.2)}
      viewBox="0 0 20 24"
      role="img"
      aria-label={`Chấm nổi Braille ${labelVi}: chấm ${dots.join(", ")}`}
    >
      <rect
        x="1"
        y="1"
        width="18"
        height="22"
        rx="3"
        fill="#181B20"
        stroke="#475060"
        strokeWidth="1.2"
      />
      {coords.map(([dotNum, cx, cy]) => {
        const raised = dotSet.has(dotNum);
        return (
          <circle
            key={dotNum}
            cx={cx}
            cy={cy}
            r={raised ? 2.2 : 1.3}
            fill={raised ? "#FACC15" : "rgba(148, 163, 184, 0.28)"}
          />
        );
      })}
    </svg>
  );
};

const BookManualSvg: React.FC<{ size?: number }> = ({ size = 20 }) => (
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
    <path d="M2 4h7a3 3 0 0 1 3 3v13a2.5 2.5 0 0 0-2.5-2.5H2z" />
    <path d="M22 4h-7a3 3 0 0 0-3 3v13a2.5 2.5 0 0 1 2.5-2.5H22z" />
  </svg>
);

const TabModuleIconSvg: React.FC<{ tabId: ManualTabId; size?: number }> = ({
  tabId,
  size = 17,
}) => {
  if (tabId === "wires") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
        <path d="M3 7c5 0 5 10 10 10h8" />
        <path d="M3 12h18" />
        <path d="M3 17c5 0 5-10 10-10h8" />
      </svg>
    );
  }
  if (tabId === "button") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4" fill="currentColor" />
      </svg>
    );
  }
  if (tabId === "keypad") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
        <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
        <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
        <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
        <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
      <polygon points="12 2 17 7 12 12 7 7" />
      <polygon points="17 7 22 12 17 17 12 12" />
      <polygon points="12 12 17 17 12 22 7 17" />
      <polygon points="7 7 12 12 7 17 2 12" />
    </svg>
  );
};

const HandGestureSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <path d="M18 11V6a1.5 1.5 0 0 0-3 0v4" />
    <path d="M15 10V4.5a1.5 1.5 0 0 0-3 0V10" />
    <path d="M12 10V5.5a1.5 1.5 0 0 0-3 0V12" />
    <path d="M9 12l-1.8-1.8a1.6 1.6 0 0 0-2.3 2.3l4.2 4.8A6 6 0 0 0 13.6 19H15a5 5 0 0 0 5-5v-3a1.5 1.5 0 0 0-3 0" />
  </svg>
);

const PenDrawSvg: React.FC<{ size?: number }> = ({ size = 18 }) => (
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
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
);

const EraserClearSvg: React.FC<{ size?: number }> = ({ size = 16 }) => (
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
    <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
    <path d="M22 21H7" />
    <path d="m5 11 9 9" />
  </svg>
);

const SlapBurstSvg: React.FC<{ size?: number }> = ({ size = 20 }) => (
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
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

/* ==========================================================================
 * Scoped CSS (Jungle Arcade Tokens + High-Contrast + :focus-visible)
 * ========================================================================== */

const MUTE_COCKPIT_STYLES = `
.mc-root {
  width: 100%;
  max-width: 1360px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4, 16px);
  color: var(--text-primary, #F8FAFC);
}

.mc-root--shake {
  animation: mc-slap-shake 420ms cubic-bezier(0.36, 0.07, 0.19, 0.97);
}

@keyframes mc-slap-shake {
  0%, 100% { transform: translate3d(0, 0, 0); }
  18% { transform: translate3d(-7px, 2px, 0) rotate(-0.6deg); }
  36% { transform: translate3d(7px, -2px, 0) rotate(0.6deg); }
  54% { transform: translate3d(-5px, 1px, 0); }
  72% { transform: translate3d(5px, -1px, 0); }
}

.mc-role-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 0.7rem 1rem;
  border-radius: var(--radius-md, 12px);
  background: linear-gradient(90deg, rgba(250, 204, 21, 0.16) 0%, rgba(27, 35, 30, 0.95) 100%);
  border: 1.5px solid rgba(250, 204, 21, 0.5);
}

.mc-role-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-weight: 800;
  font-size: 0.98rem;
  color: var(--brand-primary, #FACC15);
}

.mc-role-hint {
  font-size: 0.83rem;
  color: var(--text-secondary, #CBD5E1);
}

.mc-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0.55rem 0.9rem;
  border-radius: var(--radius-sm, 8px);
  background: rgba(220, 38, 38, 0.2);
  border: 1.5px solid var(--status-danger, #EF4444);
  color: #FEE2E2;
  font-size: 0.85rem;
  font-weight: 600;
}

.mc-grid {
  display: grid;
  grid-template-columns: minmax(340px, 1.2fr) minmax(320px, 1fr);
  gap: var(--space-4, 16px);
  align-items: start;
}

.mc-card {
  background: var(--bg-surface-elevated, #1B231E);
  border: 2px solid var(--border-subtle, #2B3930);
  border-radius: var(--radius-lg, 14px);
  padding: 1rem 1.1rem;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.38);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mc-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1.5px solid var(--border-subtle, #2B3930);
}

.mc-card-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 1.08rem;
  font-weight: 800;
  color: var(--brand-primary, #FACC15);
}

.mc-edition-pill {
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(74, 222, 128, 0.14);
  border: 1px solid rgba(74, 222, 128, 0.5);
  color: #BBF7D0;
  font-size: 0.75rem;
  font-weight: 700;
}

.mc-tablist {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.mc-tab {
  min-height: 46px;
  padding: 0.45rem 0.55rem;
  border-radius: var(--radius-md, 10px);
  border: 1.5px solid var(--border-strong, #3E5245);
  background: var(--bg-surface-inset, #111613);
  color: var(--text-secondary, #CBD5E1);
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 0.84rem;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition:
    background-color 180ms ease,
    border-color 180ms ease,
    color 180ms ease,
    transform 180ms ease;
}

.mc-tab:hover {
  border-color: var(--brand-primary, #FACC15);
  color: #FEF08A;
  transform: translateY(-1px);
}

.mc-tab--active {
  background: var(--brand-primary, #FACC15);
  border-color: #FEF08A;
  color: #111613;
  box-shadow: 0 3px 0 #713F12;
}

.mc-tab--active:hover {
  color: #111613;
}

.mc-tab:focus-visible,
.mc-gesture-btn:focus-visible,
.mc-swatch-btn:focus-visible,
.mc-clear-btn:focus-visible,
.mc-slap-btn:focus-visible,
.mc-dismiss-btn:focus-visible,
.mc-drawing-svg:focus-visible {
  outline: 3px solid var(--brand-accent, #4ADE80);
  outline-offset: 2px;
}

.mc-tabpanel {
  background: var(--bg-surface-inset, #111613);
  border: 1.5px solid var(--border-subtle, #2B3930);
  border-radius: var(--radius-md, 10px);
  padding: 0.9rem 1rem;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mc-section-heading {
  margin: 0;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 0.98rem;
  font-weight: 800;
  color: #FEF08A;
}

.mc-rule-group {
  padding: 0.65rem 0.8rem;
  border-radius: 8px;
  background: rgba(27, 35, 30, 0.88);
  border-left: 3.5px solid var(--brand-primary, #FACC15);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mc-rule-list {
  margin: 0;
  padding-left: 1.15rem;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 0.87rem;
  line-height: 1.48;
  color: var(--text-primary, #F8FAFC);
}

.mc-strip-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.mc-strip-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0.5rem 0.65rem;
  border-radius: 8px;
  background: rgba(27, 35, 30, 0.9);
  border: 1px solid var(--border-subtle, #2B3930);
  font-size: 0.82rem;
}

.mc-color-dot {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  border: 1.5px solid rgba(255, 255, 255, 0.65);
  flex-shrink: 0;
}

.mc-keypad-cols {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.mc-keypad-col {
  background: rgba(27, 35, 30, 0.92);
  border: 1.5px solid var(--border-strong, #3E5245);
  border-radius: 9px;
  padding: 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mc-keypad-col-title {
  text-align: center;
  font-size: 0.76rem;
  font-weight: 800;
  color: var(--brand-primary, #FACC15);
  padding-bottom: 4px;
  border-bottom: 1px solid var(--border-subtle, #2B3930);
}

.mc-keypad-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 6px;
  background: var(--bg-surface-inset, #111613);
  font-size: 0.76rem;
  font-weight: 600;
  color: #F8FAFC;
}

.mc-keypad-cell-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.mc-simon-table-wrap {
  overflow-x: auto;
}

.mc-simon-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.83rem;
}

.mc-simon-table th,
.mc-simon-table td {
  border: 1px solid var(--border-strong, #3E5245);
  padding: 0.5rem 0.6rem;
  text-align: left;
}

.mc-simon-table th {
  background: rgba(250, 204, 21, 0.14);
  color: #FEF08A;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-weight: 800;
}

.mc-simon-table td {
  background: rgba(27, 35, 30, 0.82);
  color: #F8FAFC;
}

.mc-simon-row--active td {
  background: rgba(74, 222, 128, 0.14);
  border-color: rgba(74, 222, 128, 0.6);
}

.mc-active-strike-badge {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--brand-accent, #4ADE80);
  color: #09140D;
  font-size: 0.68rem;
  font-weight: 800;
  letter-spacing: 0.02em;
}

.mc-right-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-4, 16px);
}

.mc-wheel-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mc-wheel-label {
  font-size: 0.77rem;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--text-secondary, #CBD5E1);
}

.mc-gesture-row {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.mc-gesture-btn {
  min-height: 40px;
  padding: 0.4rem 0.75rem;
  border-radius: 9px;
  border: 1.5px solid var(--border-strong, #3E5245);
  background: var(--bg-surface-inset, #111613);
  color: #F8FAFC;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 0.83rem;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition:
    transform 160ms ease,
    border-color 160ms ease,
    background-color 160ms ease;
}

.mc-gesture-btn:hover:not(:disabled) {
  border-color: var(--brand-primary, #FACC15);
  background: rgba(250, 204, 21, 0.16);
  transform: translateY(-1px);
}

.mc-gesture-btn--active {
  border-color: var(--brand-accent, #4ADE80);
  box-shadow: 0 0 0 2px rgba(74, 222, 128, 0.3);
}

.mc-gesture-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mc-feed-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 28px;
}

.mc-feed-chip {
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(250, 204, 21, 0.14);
  border: 1px solid rgba(250, 204, 21, 0.45);
  color: #FEF08A;
  font-size: 0.75rem;
  font-weight: 700;
}

.mc-draw-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.mc-swatches {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.mc-swatch-btn {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 2px solid rgba(255, 255, 255, 0.45);
  cursor: pointer;
  transition: transform 160ms ease, border-color 160ms ease;
}

.mc-swatch-btn:hover:not(:disabled) {
  transform: scale(1.1);
}

.mc-swatch-btn--selected {
  border-color: #FFFFFF;
  box-shadow: 0 0 0 2.5px var(--brand-accent, #4ADE80);
}

.mc-clear-btn,
.mc-dismiss-btn {
  min-height: 36px;
  padding: 0.35rem 0.75rem;
  border-radius: 8px;
  border: 1.5px solid rgba(248, 113, 113, 0.65);
  background: rgba(127, 29, 29, 0.35);
  color: #FECACA;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 0.8rem;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 160ms ease, transform 160ms ease;
}

.mc-clear-btn:hover:not(:disabled),
.mc-dismiss-btn:hover:not(:disabled) {
  background: rgba(220, 38, 38, 0.48);
  transform: translateY(-1px);
}

.mc-clear-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mc-drawing-svg {
  width: 100%;
  height: 190px;
  border-radius: 10px;
  background:
    radial-gradient(circle at 20% 20%, rgba(74, 222, 128, 0.06), transparent 60%),
    #0D130F;
  border: 2px dashed var(--border-strong, #3E5245);
  cursor: crosshair;
  touch-action: none;
  user-select: none;
}

.mc-slap-btn {
  width: 100%;
  min-height: 54px;
  padding: 0.65rem 1rem;
  border-radius: 12px;
  border: 2px solid #FDBA74;
  background: linear-gradient(135deg, #EA580C 0%, #DC2626 100%);
  color: #FFFFFF;
  font-family: var(--font-heading, "Rubik", system-ui, sans-serif);
  font-size: 1rem;
  font-weight: 800;
  letter-spacing: 0.02em;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  cursor: pointer;
  box-shadow: 0 4px 0 #7C2D12, 0 8px 18px rgba(220, 38, 38, 0.32);
  transition:
    transform 160ms ease,
    filter 160ms ease,
    box-shadow 160ms ease;
}

.mc-slap-btn:hover:not(:disabled) {
  filter: brightness(1.08);
  transform: translateY(-1px);
}

.mc-slap-btn:active:not(:disabled) {
  transform: translateY(2px);
  box-shadow: 0 2px 0 #7C2D12;
}

.mc-slap-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

@media (max-width: 1023px) {
  .mc-grid {
    grid-template-columns: 1fr;
  }
  .mc-keypad-cols {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 639px) {
  .mc-tablist {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .mc-strip-grid {
    grid-template-columns: 1fr;
  }
}
`;

/* ==========================================================================
 * Main Component: MuteCockpit
 * ========================================================================== */

export const MuteCockpit: React.FC<MuteCockpitProps> = ({
  roomState,
  match: matchProp,
  manual: manualProp,
  comms: commsProp,
  demoRole,
  sessionToken: sessionTokenProp,
  disabled = false,
  initialTab = "wires",
  onSendGesture,
  onSendDrawingStroke,
  onClearDrawing,
  onSendSlap,
  onSlapSent,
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

  const [activeTab, setActiveTab] = useState<ManualTabId>(() => initialTab);
  const [inlineErrorVi, setInlineErrorVi] = useState<string | null>(null);

  // Gesture Wheel state
  const [isSendingGesture, setIsSendingGesture] = useState<boolean>(false);
  const [lastGestureKey, setLastGestureKey] = useState<string | null>(null);
  const [optimisticGestures, setOptimisticGestures] = useState<
    MuteGestureFeedItem[]
  >([]);

  // Freehand SVG Drawing Pad state
  const svgPadRef = useRef<SVGSVGElement | null>(null);
  const isDrawingRef = useRef<boolean>(false);
  const [strokeColor, setStrokeColor] = useState<string>(
    () => DRAWING_PAD_COLORS[0].hex,
  );
  const [draftPoints, setDraftPoints] = useState<number[][]>([]);
  const [localStrokes, setLocalStrokes] = useState<SvgDrawingStroke[]>([]);
  const [isSyncingDrawing, setIsSyncingDrawing] = useState<boolean>(false);

  // Slap Teammate state
  const [isSlapping, setIsSlapping] = useState<boolean>(false);
  const [isShaking, setIsShaking] = useState<boolean>(false);
  const [lastSlapNoticeVi, setLastSlapNoticeVi] = useState<string | null>(null);
  const shakeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
  }, []);

  /* ------------------------------------------------------------------------
   * Resolve Match, Manual & Ephemeral Comms Slices
   * ------------------------------------------------------------------------ */
  const resolvedMatch: AnyRecord | null = useMemo(() => {
    if (isRecord(matchProp)) return matchProp;
    if (isRecord(roomState) && isRecord(roomState.match)) {
      return roomState.match;
    }
    return null;
  }, [matchProp, roomState]);

  const currentStrikeBucket = useMemo(() => {
    const rawStrikes = resolvedMatch?.strikes;
    if (typeof rawStrikes === "number" && Number.isFinite(rawStrikes)) {
      if (rawStrikes <= 0) return 0;
      if (rawStrikes === 1) return 1;
      return 2;
    }
    return 0;
  }, [resolvedMatch]);

  const resolvedManual: AnyRecord | null = useMemo(() => {
    if (isRecord(manualProp)) return manualProp;
    if (resolvedMatch && isRecord(resolvedMatch.manual)) {
      return resolvedMatch.manual;
    }
    const rs = isRecord(roomState) ? roomState : null;
    if (rs && isRecord(rs.manual)) {
      return rs.manual;
    }
    return null;
  }, [manualProp, resolvedMatch, roomState]);

  const resolvedComms: AnyRecord | null = useMemo(() => {
    const raw = commsProp ?? (isRecord(roomState) ? roomState.comms : null);
    return isRecord(raw) ? raw : null;
  }, [commsProp, roomState]);

  const serverGestures: MuteGestureFeedItem[] = useMemo(() => {
    if (resolvedComms && Array.isArray(resolvedComms.mute_gestures)) {
      return resolvedComms.mute_gestures.filter(isRecord).map((g) => ({
        gesture_id: asString(g.gesture_id) ?? undefined,
        category: asString(g.category) ?? "action",
        value: asString(g.value) ?? "",
      }));
    }
    return [];
  }, [resolvedComms]);

  const serverStrokes: SvgDrawingStroke[] = useMemo(() => {
    if (resolvedComms && Array.isArray(resolvedComms.svg_strokes)) {
      return resolvedComms.svg_strokes
        .filter(isRecord)
        .map((s) => {
          const pts = Array.isArray(s.points)
            ? s.points
                .filter(
                  (p): p is number[] =>
                    Array.isArray(p) &&
                    p.length >= 2 &&
                    typeof p[0] === "number" &&
                    typeof p[1] === "number",
                )
                .map((p) => [p[0], p[1]])
            : [];
          return {
            stroke_id: asString(s.stroke_id) ?? undefined,
            color: asString(s.color) ?? "#FACC15",
            points: pts,
          };
        })
        .filter((s) => s.points.length >= 1);
    }
    return [];
  }, [resolvedComms]);

  const serverSlaps: MuteSlapEventItem[] = useMemo(() => {
    if (resolvedComms && Array.isArray(resolvedComms.slap_events)) {
      return resolvedComms.slap_events.filter(isRecord).map((ev) => ({
        slap_id: asString(ev.slap_id) ?? undefined,
        sender_name: asString(ev.sender_name) ?? "Khỉ Câm",
      }));
    }
    return [];
  }, [resolvedComms]);

  useEffect(() => {
    if (serverStrokes.length > 0 && localStrokes.length > 0) {
      setLocalStrokes([]);
    }
  }, [localStrokes.length, serverStrokes.length]);

  const displayedStrokes = useMemo(
    () => (serverStrokes.length > 0 ? serverStrokes : localStrokes),
    [localStrokes, serverStrokes],
  );

  const displayedGestures = useMemo(() => {
    const base = serverGestures.length > 0 ? serverGestures : optimisticGestures;
    return base.slice(-5).reverse();
  }, [optimisticGestures, serverGestures]);

  const manualTitleVi =
    asString(resolvedManual?.title) ?? "Cẩm Nang Gỡ Bom Chuối";
  const manualEditionVi =
    asString(resolvedManual?.edition) ?? "Ấn bản Rừng Xanh";
  const manualNotesVi = useMemo(() => {
    if (resolvedManual && Array.isArray(resolvedManual.notes)) {
      return resolvedManual.notes
        .map((n) => asString(n))
        .filter((n): n is string => Boolean(n));
    }
    return [
      "Chỉ Khỉ Mù mới chạm được vào quả bom; hãy nghe mô tả từ đồng đội rồi đối chiếu đúng điều kiện trong Cẩm nang.",
    ];
  }, [resolvedManual]);

  const reportError = useCallback(
    (err: unknown, fallbackVi: string) => {
      const msg =
        err instanceof ApiClientError
          ? err.detail
          : err instanceof Error && err.message
            ? err.message
            : fallbackVi;
      if (mountedRef.current) {
        setInlineErrorVi(msg);
      }
      onError?.(msg);
    },
    [onError],
  );

  const buildHeaders = useCallback(
    (jsonBody = true): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (jsonBody) {
        headers["Content-Type"] = "application/json";
      }
      const tok = resolveAuthSessionToken(sessionTokenProp);
      if (tok) {
        headers["X-Session-Token"] = tok;
      }
      if (demoRole) {
        headers["X-Demo-Role"] = demoRole;
      }
      return headers;
    },
    [demoRole, sessionTokenProp],
  );

  /* ------------------------------------------------------------------------
   * 1. Tabbed Manual Keyboard Navigation
   * ------------------------------------------------------------------------ */
  const tabButtonRefs = useRef<Record<ManualTabId, HTMLButtonElement | null>>({
    wires: null,
    button: null,
    keypad: null,
    simon: null,
  });

  const handleSelectTab = useCallback((tabId: ManualTabId) => {
    playButtonClick("tap");
    setActiveTab(tabId);
  }, []);

  const handleTabListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const idx = MUTE_MANUAL_TABS.findIndex((t) => t.id === activeTab);
      if (idx < 0) return;
      let nextIdx = -1;
      if (event.key === "ArrowRight") {
        nextIdx = (idx + 1) % MUTE_MANUAL_TABS.length;
      } else if (event.key === "ArrowLeft") {
        nextIdx = (idx - 1 + MUTE_MANUAL_TABS.length) % MUTE_MANUAL_TABS.length;
      } else if (event.key === "Home") {
        nextIdx = 0;
      } else if (event.key === "End") {
        nextIdx = MUTE_MANUAL_TABS.length - 1;
      }
      if (nextIdx >= 0) {
        event.preventDefault();
        const nextTab = MUTE_MANUAL_TABS[nextIdx].id;
        setActiveTab(nextTab);
        tabButtonRefs.current[nextTab]?.focus();
      }
    },
    [activeTab],
  );

  /* ------------------------------------------------------------------------
   * 2. Gesture Wheel Handler (POST /api/comms/gesture)
   * ------------------------------------------------------------------------ */
  const handleTriggerGesture = useCallback(
    async (option: GestureOption) => {
      if (disabled || isSendingGesture) return;
      playButtonClick("tap");
      setInlineErrorVi(null);
      setIsSendingGesture(true);
      setLastGestureKey(`${option.category}:${option.value}`);

      try {
        if (onSendGesture) {
          await onSendGesture(option.category, option.value);
        } else {
          const apiBase = resolveApiBaseUrl();
          const res = await fetch(`${apiBase}/api/comms/gesture`, {
            method: "POST",
            headers: buildHeaders(true),
            body: JSON.stringify({
              category: option.category,
              value: option.value,
            }),
          });
          if (!res.ok) {
            throw new Error(
              await parseHttpErrorVi(res, "Không thể gửi cử chỉ tới Khỉ Điếc."),
            );
          }
        }
        if (mountedRef.current) {
          setOptimisticGestures((prev) => [
            ...prev.slice(-9),
            { category: option.category, value: option.value },
          ]);
        }
        await onRefreshState?.();
      } catch (err) {
        playButtonClick("error");
        reportError(err, "Không thể gửi cử chỉ cho Khỉ Điếc.");
      } finally {
        if (mountedRef.current) {
          setIsSendingGesture(false);
        }
      }
    },
    [
      buildHeaders,
      disabled,
      isSendingGesture,
      onRefreshState,
      onSendGesture,
      reportError,
    ],
  );

  /* ------------------------------------------------------------------------
   * 3. Freehand SVG Drawing Pad Handlers (POST /api/comms/drawing)
   * ------------------------------------------------------------------------ */
  const computeSvgPoint = useCallback(
    (event: React.PointerEvent<SVGSVGElement>): [number, number] => {
      const svgEl = svgPadRef.current ?? event.currentTarget;
      const rect = svgEl.getBoundingClientRect();
      const w = rect.width > 0 ? rect.width : DRAWING_VIEWBOX_WIDTH;
      const h = rect.height > 0 ? rect.height : DRAWING_VIEWBOX_HEIGHT;
      const rawX = ((event.clientX - rect.left) / w) * DRAWING_VIEWBOX_WIDTH;
      const rawY = ((event.clientY - rect.top) / h) * DRAWING_VIEWBOX_HEIGHT;
      const x =
        Math.round(Math.min(DRAWING_VIEWBOX_WIDTH, Math.max(0, rawX)) * 10) /
        10;
      const y =
        Math.round(Math.min(DRAWING_VIEWBOX_HEIGHT, Math.max(0, rawY)) * 10) /
        10;
      return [x, y];
    },
    [],
  );

  const submitStrokePoints = useCallback(
    async (color: string, rawPoints: number[][]) => {
      if (rawPoints.length === 0) return;
      const normalized =
        rawPoints.length === 1
          ? [
              rawPoints[0],
              [
                Math.min(
                  DRAWING_VIEWBOX_WIDTH,
                  Math.round((rawPoints[0][0] + 1.5) * 10) / 10,
                ),
                Math.min(
                  DRAWING_VIEWBOX_HEIGHT,
                  Math.round((rawPoints[0][1] + 1.5) * 10) / 10,
                ),
              ],
            ]
          : rawPoints.slice(0, 96);

      setLocalStrokes((prev) => [
        ...prev.slice(-39),
        { color, points: normalized },
      ]);
      setIsSyncingDrawing(true);
      setInlineErrorVi(null);

      try {
        if (onSendDrawingStroke) {
          await onSendDrawingStroke(color, normalized);
        } else {
          const apiBase = resolveApiBaseUrl();
          const res = await fetch(`${apiBase}/api/comms/drawing`, {
            method: "POST",
            headers: buildHeaders(true),
            body: JSON.stringify({
              action: "add_stroke",
              color,
              points: normalized,
            }),
          });
          if (!res.ok) {
            throw new Error(
              await parseHttpErrorVi(res, "Không thể gửi nét vẽ SVG."),
            );
          }
        }
        await onRefreshState?.();
      } catch (err) {
        playButtonClick("error");
        reportError(err, "Không thể đồng bộ nét vẽ lên bảng SVG.");
      } finally {
        if (mountedRef.current) {
          setIsSyncingDrawing(false);
        }
      }
    },
    [buildHeaders, onRefreshState, onSendDrawingStroke, reportError],
  );

  const handleCanvasPointerDown = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      if (disabled) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      if (typeof event.currentTarget.setPointerCapture === "function") {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Ignore synthetic pointer capture error
        }
      }
      isDrawingRef.current = true;
      const pt = computeSvgPoint(event);
      setDraftPoints([pt]);
    },
    [computeSvgPoint, disabled],
  );

  const handleCanvasPointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      if (!isDrawingRef.current || disabled) return;
      event.preventDefault();
      const pt = computeSvgPoint(event);
      setDraftPoints((prev) => {
        if (prev.length === 0) return [pt];
        const last = prev[prev.length - 1];
        const dist = Math.hypot(pt[0] - last[0], pt[1] - last[1]);
        if (dist < 1.8) return prev;
        return [...prev, pt];
      });
    },
    [computeSvgPoint, disabled],
  );

  const finalizeStroke = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      if (!isDrawingRef.current) return;
      isDrawingRef.current = false;
      if (typeof event.currentTarget.releasePointerCapture === "function") {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore
        }
      }
      setDraftPoints((currentDraft) => {
        if (currentDraft.length > 0) {
          void submitStrokePoints(strokeColor, currentDraft);
        }
        return [];
      });
    },
    [strokeColor, submitStrokePoints],
  );

  const handleClearDrawingPad = useCallback(async () => {
    if (disabled || isSyncingDrawing) return;
    playButtonClick("tap");
    setInlineErrorVi(null);
    setDraftPoints([]);
    setLocalStrokes([]);
    setIsSyncingDrawing(true);

    try {
      if (onClearDrawing) {
        await onClearDrawing();
      } else {
        const apiBase = resolveApiBaseUrl();
        const res = await fetch(`${apiBase}/api/comms/drawing`, {
          method: "POST",
          headers: buildHeaders(true),
          body: JSON.stringify({ action: "clear" }),
        });
        if (!res.ok) {
          throw new Error(
            await parseHttpErrorVi(res, "Không thể xóa bảng vẽ SVG."),
          );
        }
      }
      await onRefreshState?.();
    } catch (err) {
      playButtonClick("error");
      reportError(err, "Không thể xóa bảng vẽ SVG.");
    } finally {
      if (mountedRef.current) {
        setIsSyncingDrawing(false);
      }
    }
  }, [
    buildHeaders,
    disabled,
    isSyncingDrawing,
    onClearDrawing,
    onRefreshState,
    reportError,
  ]);

  /* ------------------------------------------------------------------------
   * 4. Slap Teammate Handler (POST /api/comms/slap)
   * ------------------------------------------------------------------------ */
  const handleTriggerSlap = useCallback(async () => {
    if (disabled || isSlapping) return;
    setIsSlapping(true);
    setInlineErrorVi(null);
    playSlapBop();
    setIsShaking(true);
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    shakeTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setIsShaking(false);
      }
    }, 440);

    try {
      if (onSendSlap) {
        await onSendSlap();
      } else {
        await sendSlap(buildHeaders(false));
      }
      if (mountedRef.current) {
        setLastSlapNoticeVi("BỐP! Đã phát tín hiệu rung màn hình đồng đội!");
      }
      onSlapSent?.();
      await onRefreshState?.();
    } catch (err) {
      playButtonClick("error");
      reportError(err, "Không thể gửi tín hiệu Tát đồng đội.");
    } finally {
      if (mountedRef.current) {
        setIsSlapping(false);
      }
    }
  }, [
    buildHeaders,
    disabled,
    isSlapping,
    onRefreshState,
    onSendSlap,
    onSlapSent,
    reportError,
  ]);

  /* ------------------------------------------------------------------------
   * 5. Normalized Manual Content per Tab
   * ------------------------------------------------------------------------ */
  const activeManualSection = useMemo(
    () => extractSectionForTab(resolvedManual, activeTab),
    [activeTab, resolvedManual],
  );

  const dynamicRulesForTab = useMemo(() => {
    if (!activeManualSection) return [];
    const list: string[] = [];
    for (const key of [
      "summary",
      "description",
      "instruction",
      "rules",
      "steps",
      "cases",
      "items",
    ]) {
      list.push(...collectDynamicStrings(activeManualSection[key]));
    }
    return Array.from(new Set(list));
  }, [activeManualSection]);

  const wiresGroupsToRender = useMemo(
    () =>
      normalizeWiresManual(
        extractSectionForTab(resolvedManual, "wires"),
      ),
    [resolvedManual],
  );

  const buttonManualToRender = useMemo(
    () =>
      normalizeButtonManual(
        extractSectionForTab(resolvedManual, "button"),
      ),
    [resolvedManual],
  );

  const keypadColumnsToRender = useMemo(
    () =>
      normalizeKeypadManual(
        extractSectionForTab(resolvedManual, "keypad"),
      ),
    [resolvedManual],
  );

  const simonRowsToRender = useMemo(() => {
    const simonSection = extractSectionForTab(resolvedManual, "simon");
    if (simonSection) {
      const rawMap =
        simonSection.strike_map ??
        simonSection.strike_table ??
        simonSection.mappings ??
        simonSection.table;
      if (isRecord(rawMap)) {
        const rows = Object.entries(rawMap)
          .filter(([, v]) => isRecord(v))
          .map(([strikeKey, v], idx) => {
            const rec = v as AnyRecord;
            const parsedBucket = Number.parseInt(strikeKey, 10);
            return {
              bucketIndex: Number.isFinite(parsedBucket) ? parsedBucket : idx,
              strikesVi: `${strikeKey} lỗi (Strike)`,
              redVi: String(rec.red ?? rec["đỏ"] ?? "—"),
              blueVi: String(rec.blue ?? rec["xanh dương"] ?? "—"),
              greenVi: String(rec.green ?? rec["xanh lá"] ?? "—"),
              yellowVi: String(rec.yellow ?? rec["vàng"] ?? "—"),
            };
          });
        if (rows.length > 0) return rows;
      }
    }
    return [...DEFAULT_SIMON_TABLE_VI];
  }, [resolvedManual]);

  const svgViewBox = useMemo(() => {
    let maxX = DRAWING_VIEWBOX_WIDTH;
    let maxY = DRAWING_VIEWBOX_HEIGHT;
    for (const stroke of displayedStrokes) {
      for (const pt of stroke.points) {
        if (pt[0] > maxX) maxX = Math.ceil(pt[0]);
        if (pt[1] > maxY) maxY = Math.ceil(pt[1]);
      }
    }
    return `0 0 ${maxX} ${maxY}`;
  }, [displayedStrokes]);

  return (
    <section
      className={`mc-root ${isShaking ? "mc-root--shake" : ""} ${className ?? ""}`.trim()}
      aria-label="Buồng điều khiển Khỉ Câm — Cẩm nang gỡ bom và Trạm tín hiệu"
      data-testid="mute-cockpit"
    >
      <style>{MUTE_COCKPIT_STYLES}</style>

      {/* Asymmetric Role Guard Header */}
      <div className="mc-role-banner" role="status">
        <div className="mc-role-title">
          <RoleMonkeyIcon role="mute" size={20} />
          <span>VAI KHỈ CÂM — BỘ NÃO CẦM CẨM NANG</span>
        </div>
        <div className="mc-role-hint">
          Nghe bộ đàm từ Khỉ Mù | Tra cứu Cẩm nang | Chỉ đạo Khỉ Điếc qua Vòng Cử Chỉ, Bảng Vẽ SVG &amp; Tát cảnh báo (Khóa cứng Micro &amp; Chat).
        </div>
      </div>

      {inlineErrorVi && (
        <div className="mc-error-banner" role="alert">
          <span>{inlineErrorVi}</span>
          <button
            type="button"
            className="mc-dismiss-btn"
            aria-label="Đóng thông báo lỗi"
            onClick={() => setInlineErrorVi(null)}
          >
            Đóng
          </button>
        </div>
      )}

      <div className="mc-grid">
        {/* LEFT COLUMN: 100% Vietnamese Tabbed Bomb Defusal Manual */}
        <article
          className="mc-card"
          aria-label="Cẩm nang gỡ bom tiếng Việt"
          data-testid="mute-defusal-manual"
        >
          <header className="mc-card-header">
            <h2 className="mc-card-title">
              <BookManualSvg size={20} />
              <span>{manualTitleVi}</span>
            </h2>
            <span className="mc-edition-pill">{manualEditionVi}</span>
          </header>

          {/* WAI-ARIA Tablist */}
          <div
            className="mc-tablist"
            role="tablist"
            aria-label="Các chương Cẩm nang gỡ bom"
            onKeyDown={handleTabListKeyDown}
          >
            {MUTE_MANUAL_TABS.map((tab) => {
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabButtonRefs.current[tab.id] = el;
                  }}
                  id={`mc-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`mc-panel-${tab.id}`}
                  aria-label={`Chương ${tab.labelVi}: ${tab.shortVi}`}
                  tabIndex={isSelected ? 0 : -1}
                  className={`mc-tab ${isSelected ? "mc-tab--active" : ""}`.trim()}
                  onClick={() => handleSelectTab(tab.id)}
                  data-testid={`manual-tab-${tab.id}`}
                >
                  <TabModuleIconSvg tabId={tab.id} size={17} />
                  <span>{tab.labelVi}</span>
                </button>
              );
            })}
          </div>

          {/* Active Tabpanel */}
          <div
            id={`mc-panel-${activeTab}`}
            role="tabpanel"
            aria-labelledby={`mc-tab-${activeTab}`}
            className="mc-tabpanel"
            data-testid={`manual-panel-${activeTab}`}
          >
            {dynamicRulesForTab.length > 0 && (
              <div className="mc-rule-group">
                <h3 className="mc-section-heading">
                  Quy tắc hiệu lực của ván hiện tại
                </h3>
                <ul className="mc-rule-list">
                  {dynamicRulesForTab.map((ruleText, idx) => (
                    <li key={`dyn-${idx}`}>{ruleText}</li>
                  ))}
                </ul>
              </div>
            )}

            {activeTab === "wires" && (
              <>
                <h3 className="mc-section-heading">
                  Chương 1: Module Dây Điện (4–6 dây &amp; chữ số cuối Mã Serial)
                </h3>
                {wiresGroupsToRender.map((grp) => (
                  <div key={grp.groupVi} className="mc-rule-group">
                    <strong style={{ color: "#FACC15", fontSize: "0.86rem" }}>
                      {grp.groupVi}
                    </strong>
                    <ul className="mc-rule-list">
                      {grp.itemsVi.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                ))}
              </>
            )}

            {activeTab === "button" && (
              <>
                <h3 className="mc-section-heading">
                  Chương 2: Module Nút Bấm (GIỮ / BẤM / CHUỐI / BÙM &amp; Dải đèn LED)
                </h3>
                <div className="mc-rule-group">
                  <ul className="mc-rule-list">
                    {buttonManualToRender.rulesVi.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <strong
                    style={{
                      display: "block",
                      marginBottom: 6,
                      fontSize: "0.85rem",
                      color: "#FEF08A",
                    }}
                  >
                    Bảng đối chiếu màu Dải đèn LED khi nhấn giữ nút:
                  </strong>
                  <div className="mc-strip-grid">
                    {buttonManualToRender.stripVi.map((item) => (
                      <div key={item.colorVi} className="mc-strip-item">
                        <span
                          className="mc-color-dot"
                          style={{ backgroundColor: item.hex }}
                          aria-hidden="true"
                        />
                        <div>
                          <div style={{ fontWeight: 700, color: "#F8FAFC" }}>
                            {item.colorVi}
                          </div>
                          <div style={{ color: "#CBD5E1", fontSize: "0.78rem" }}>
                            {item.digitVi}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {activeTab === "keypad" && (
              <>
                <h3 className="mc-section-heading">
                  Chương 3: Module Bàn Phím Ký Hiệu Rừng Rậm &amp; Chấm Nổi Braille
                </h3>
                <p style={{ margin: 0, fontSize: "0.84rem", color: "#CBD5E1" }}>
                  Tìm cột duy nhất chứa đủ 4 ký hiệu (đối chiếu hình ảnh của Khỉ Điếc hoặc chấm nổi Braille của Khỉ Mù), rồi chỉ đạo bấm từ trên xuống dưới:
                </p>
                <div className="mc-keypad-cols">
                  {keypadColumnsToRender.map((col, cIdx) => (
                    <div key={`col-${cIdx}`} className="mc-keypad-col">
                      <div className="mc-keypad-col-title">Cột {cIdx + 1}</div>
                      {col.map((cell, sIdx) => (
                        <div
                          key={`${cIdx}-${sIdx}-${cell.symbolId}`}
                          className="mc-keypad-cell"
                        >
                          <span className="mc-keypad-cell-main">
                            <SafeJungleSymbol symbolId={cell.symbolId} size={20} />
                            <span>{cell.labelVi}</span>
                          </span>
                          <BrailleTactilePad
                            dots={cell.brailleDots}
                            labelVi={cell.labelVi}
                            size={16}
                          />
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}

            {activeTab === "simon" && (
              <>
                <h3 className="mc-section-heading">
                  Chương 4: Module Đèn Simon — Bảng Ánh Xạ Theo Số Lỗi (Strike)
                </h3>
                <p style={{ margin: 0, fontSize: "0.84rem", color: "#CBD5E1" }}>
                  Đối chiếu màu Đèn nháy với số lỗi (Strike) hiện tại của đội rồi ra hiệu thứ tự nút 1–4 tương ứng:
                </p>
                <div className="mc-simon-table-wrap">
                  <table
                    className="mc-simon-table"
                    aria-label="Bảng ánh xạ màu Đèn nháy Simon theo số lỗi Strike"
                  >
                    <thead>
                      <tr>
                        <th scope="col">Số lỗi hiện tại</th>
                        <th scope="col">Đèn nháy Đỏ</th>
                        <th scope="col">Đèn nháy Xanh dương</th>
                        <th scope="col">Đèn nháy Xanh lá</th>
                        <th scope="col">Đèn nháy Vàng</th>
                      </tr>
                    </thead>
                    <tbody>
                      {simonRowsToRender.map((row) => {
                        const isActiveStrikeRow =
                          row.bucketIndex === currentStrikeBucket;
                        return (
                          <tr
                            key={row.strikesVi}
                            className={
                              isActiveStrikeRow ? "mc-simon-row--active" : ""
                            }
                          >
                            <td>
                              <strong>{row.strikesVi}</strong>
                              {isActiveStrikeRow && (
                                <span className="mc-active-strike-badge">
                                  ĐANG ÁP DỤNG
                                </span>
                              )}
                            </td>
                            <td>{row.redVi}</td>
                            <td>{row.blueVi}</td>
                            <td>{row.greenVi}</td>
                            <td>{row.yellowVi}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {manualNotesVi.length > 0 && (
              <div
                style={{
                  fontSize: "0.79rem",
                  color: "#94A3B8",
                  borderTop: "1px solid var(--border-subtle, #2B3930)",
                  paddingTop: 8,
                }}
              >
                {manualNotesVi.map((note, idx) => (
                  <div key={idx}>- {note}</div>
                ))}
              </div>
            )}
          </div>
        </article>

        {/* RIGHT COLUMN: Gesture Wheel + SVG Drawing Pad + Slap Button */}
        <div className="mc-right-stack">
          {/* 1. Interactive Gesture Wheel */}
          <section
            className="mc-card"
            aria-label="Vòng cử chỉ và tín hiệu tay gửi Khỉ Điếc"
            data-testid="mute-gesture-wheel"
          >
            <header className="mc-card-header">
              <h2 className="mc-card-title">
                <HandGestureSvg size={19} />
                <span>Vòng Cử Chỉ Ra Hiệu (Gửi Khỉ Điếc)</span>
              </h2>
              <span style={{ fontSize: "0.76rem", color: "#94A3B8" }}>
                {isSendingGesture ? "Đang phát tín hiệu..." : "Bấm để phát ngay"}
              </span>
            </header>

            {/* Category: Color */}
            <div className="mc-wheel-group">
              <span className="mc-wheel-label">1. Màu sắc mục tiêu</span>
              <div className="mc-gesture-row" role="group" aria-label="Cử chỉ màu sắc">
                {MUTE_GESTURE_COLORS.map((opt) => {
                  const active = lastGestureKey === `${opt.category}:${opt.value}`;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled || isSendingGesture}
                      aria-label={`Ra hiệu màu ${opt.labelVi}`}
                      className={`mc-gesture-btn ${active ? "mc-gesture-btn--active" : ""}`.trim()}
                      onClick={() => void handleTriggerGesture(opt)}
                      data-testid={`gesture-color-${opt.value}`}
                    >
                      <span
                        className="mc-color-dot"
                        style={{ backgroundColor: opt.swatchHex }}
                        aria-hidden="true"
                      />
                      <span>{opt.labelVi}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Category: 1-5 Fingers */}
            <div className="mc-wheel-group">
              <span className="mc-wheel-label">2. Số ngón tay (1–5 vị trí / thứ tự)</span>
              <div className="mc-gesture-row" role="group" aria-label="Cử chỉ số ngón tay">
                {MUTE_GESTURE_FINGERS.map((opt) => {
                  const active = lastGestureKey === `${opt.category}:${opt.value}`;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled || isSendingGesture}
                      aria-label={`Giơ ${opt.labelVi} tay`}
                      className={`mc-gesture-btn ${active ? "mc-gesture-btn--active" : ""}`.trim()}
                      onClick={() => void handleTriggerGesture(opt)}
                      data-testid={`gesture-fingers-${opt.value}`}
                    >
                      <HandGestureSvg size={15} />
                      <span>{opt.labelVi}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Category: Actions (Cut / Press / Hold / Release / Wait) */}
            <div className="mc-wheel-group">
              <span className="mc-wheel-label">3. Lệnh thao tác (Cắt / Bấm / Giữ / Thả / Chờ)</span>
              <div className="mc-gesture-row" role="group" aria-label="Cử chỉ hành động">
                {MUTE_GESTURE_ACTIONS.map((opt) => {
                  const active = lastGestureKey === `${opt.category}:${opt.value}`;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={disabled || isSendingGesture}
                      aria-label={`Ra hiệu hành động ${opt.labelVi}`}
                      className={`mc-gesture-btn ${active ? "mc-gesture-btn--active" : ""}`.trim()}
                      onClick={() => void handleTriggerGesture(opt)}
                      data-testid={`gesture-action-${opt.value}`}
                    >
                      <span>{opt.labelVi}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Recent Gesture Feed */}
            <div className="mc-feed-row" aria-live="polite">
              <span style={{ fontSize: "0.75rem", color: "#94A3B8" }}>
                Tín hiệu gần nhất:
              </span>
              {displayedGestures.length > 0 ? (
                displayedGestures.map((g, idx) => (
                  <span key={`${g.gesture_id ?? idx}`} className="mc-feed-chip">
                    {formatGestureBadgeVi(g)}
                  </span>
                ))
              ) : (
                <span style={{ fontSize: "0.76rem", color: "#64748B" }}>
                  Chưa phát cử chỉ nào
                </span>
              )}
            </div>
          </section>

          {/* 2. Freehand SVG Drawing Pad */}
          <section
            className="mc-card"
            aria-label="Bảng vẽ tay SVG truyền hình trực tiếp cho Khỉ Điếc"
            data-testid="mute-drawing-pad"
          >
            <header className="mc-card-header">
              <h2 className="mc-card-title">
                <PenDrawSvg size={18} />
                <span>BẢNG VẼ TAY SVG (KHỈ ĐIẾC QUAN SÁT)</span>
              </h2>
              <span style={{ fontSize: "0.75rem", color: "#94A3B8" }}>
                {displayedStrokes.length} nét vẽ
              </span>
            </header>

            <div className="mc-draw-toolbar">
              <div className="mc-swatches" role="group" aria-label="Chọn màu nét vẽ SVG">
                {DRAWING_PAD_COLORS.map((sw) => {
                  const selected = strokeColor === sw.hex;
                  return (
                    <button
                      key={sw.hex}
                      type="button"
                      disabled={disabled}
                      aria-label={`Chọn bút màu ${sw.labelVi}`}
                      aria-pressed={selected}
                      className={`mc-swatch-btn ${selected ? "mc-swatch-btn--selected" : ""}`.trim()}
                      style={{ backgroundColor: sw.hex }}
                      onClick={() => {
                        playButtonClick("tap");
                        setStrokeColor(sw.hex);
                      }}
                    />
                  );
                })}
              </div>

              <button
                type="button"
                className="mc-clear-btn"
                disabled={disabled || isSyncingDrawing}
                aria-label="Xóa bảng vẽ SVG"
                onClick={() => void handleClearDrawingPad()}
                data-testid="mute-clear-drawing-btn"
              >
                <EraserClearSvg size={15} />
                <span>Xóa bảng vẽ</span>
              </button>
            </div>

            <svg
              ref={svgPadRef}
              viewBox={svgViewBox}
              preserveAspectRatio="none"
              className="mc-drawing-svg"
              tabIndex={0}
              role="img"
              aria-label="Khung vẽ tay SVG tự do gửi ký hiệu cho Khỉ Điếc"
              data-testid="mute-svg-canvas"
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={finalizeStroke}
              onPointerCancel={finalizeStroke}
            >
              {displayedStrokes.map((stroke, idx) => (
                <polyline
                  key={stroke.stroke_id ?? `stroke-${idx}`}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={stroke.points.map((p) => `${p[0]},${p[1]}`).join(" ")}
                />
              ))}
              {draftPoints.length > 0 && (
                <polyline
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="3.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={draftPoints.map((p) => `${p[0]},${p[1]}`).join(" ")}
                />
              )}
            </svg>
          </section>

          {/* 3. Slap Teammate Alert Button */}
          <section
            className="mc-card"
            aria-label="Tát đồng đội gây chú ý khẩn cấp"
          >
            <button
              type="button"
              className="mc-slap-btn"
              disabled={disabled || isSlapping}
              aria-label="Tát đồng đội làm rung màn hình kèm tiếng BỐP cảnh báo"
              onClick={() => void handleTriggerSlap()}
              data-testid="mute-slap-button"
            >
              <SlapBurstSvg size={20} />
              <span>
                {isSlapping
                  ? "ĐANG TÁT CẢNH BÁO..."
                  : "TÁT ĐỒNG ĐỘI (BỐP!)"}
              </span>
            </button>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: "0.78rem",
                color: "#CBD5E1",
              }}
              aria-live="polite"
            >
              <span>
                {lastSlapNoticeVi ??
                  "Dùng khi đồng đội sắp cắt nhầm dây hoặc bấm sai nhịp!"}
              </span>
              {serverSlaps.length > 0 && (
                <span style={{ color: "#FDBA74", fontWeight: 700 }}>
                  Đã tát: {serverSlaps.length}
                </span>
              )}
            </div>
          </section>
        </div>
      </div>
    </section>
  );
};

export default MuteCockpit;
