"""Solvable bomb generator, dynamic Vietnamese manual builder, and defusal evaluator."""

from __future__ import annotations

import copy
import json
import math
import random
import time
import uuid
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError as PydanticValidationError

try:
    from . import chaos_engine, config
    from .schemas import (
        BlindButtonModuleView,
        BlindKeypadKeyItem,
        BlindKeypadModuleView,
        BlindMatchView,
        BlindModuleView,
        BlindSimonModuleView,
        BlindSimonPadItem,
        BlindWireItem,
        BlindWiresModuleView,
        BombManual,
        DeafButtonModuleView,
        DeafKeypadKeyItem,
        DeafKeypadModuleView,
        DeafMatchView,
        DeafModuleView,
        DeafSimonModuleView,
        DeafSimonPadItem,
        DeafWireItem,
        DeafWiresModuleView,
        GameMode,
        ManualRuleItem,
        ManualSection,
        MatchStatus,
        ModuleActionRequest,
        ModuleActionResponse,
        ModuleKind,
        MuteMatchView,
        MuteModuleSummaryView,
        RandomDifficulty,
        RoleMatchView,
        RoleViewType,
        SpectatorMatchView,
    )
except ImportError:  # pragma: no cover
    import chaos_engine  # type: ignore[no-redef]
    import config  # type: ignore[no-redef]
    from schemas import (  # type: ignore[no-redef]
        BlindButtonModuleView,
        BlindKeypadKeyItem,
        BlindKeypadModuleView,
        BlindMatchView,
        BlindModuleView,
        BlindSimonModuleView,
        BlindSimonPadItem,
        BlindWireItem,
        BlindWiresModuleView,
        BombManual,
        DeafButtonModuleView,
        DeafKeypadKeyItem,
        DeafKeypadModuleView,
        DeafMatchView,
        DeafModuleView,
        DeafSimonModuleView,
        DeafSimonPadItem,
        DeafWireItem,
        DeafWiresModuleView,
        GameMode,
        ManualRuleItem,
        ManualSection,
        MatchStatus,
        ModuleActionRequest,
        ModuleActionResponse,
        ModuleKind,
        MuteMatchView,
        MuteModuleSummaryView,
        RandomDifficulty,
        RoleMatchView,
        RoleViewType,
        SpectatorMatchView,
    )

# ---------------------------------------------------------------------------
# Domain Constants (100% Vietnamese labels + tactile Braille patterns)
# ---------------------------------------------------------------------------

ALL_MODULE_KINDS: tuple[ModuleKind, ...] = ("wires", "button", "keypad", "simon")

WIRE_COLORS: tuple[str, ...] = ("red", "yellow", "blue", "green", "white", "black")
SIMON_COLORS: tuple[str, ...] = ("red", "yellow", "blue", "green")
BUTTON_COLORS: tuple[str, ...] = ("red", "yellow", "blue", "green", "white", "black")
STRIP_COLORS: tuple[str, ...] = ("red", "yellow", "blue", "green", "white")
BUTTON_LABELS: tuple[str, ...] = ("GIỮ", "BẤM", "CHUỐI", "BÙM")
# Digits 5..9 never collide with MM (00..04) on <=240s timers and repeat every <=10s.
HOLD_RELEASE_DIGITS: tuple[int, ...] = (5, 6, 7, 8, 9)

COLOR_LABELS_VI: dict[str, str] = {
    "red": "Đỏ",
    "yellow": "Vàng",
    "blue": "Xanh dương",
    "green": "Xanh lá",
    "white": "Trắng",
    "black": "Đen",
}

JUNGLE_SYMBOLS: tuple[dict[str, Any], ...] = (
    {"symbol_id": "banana", "symbol_label": "Chuối", "braille_dots": [1, 2]},
    {"symbol_id": "coconut", "symbol_label": "Dừa", "braille_dots": [1, 4, 5]},
    {"symbol_id": "monkey", "symbol_label": "Khỉ", "braille_dots": [1, 3]},
    {"symbol_id": "fire", "symbol_label": "Lửa", "braille_dots": [1, 2, 3]},
    {"symbol_id": "thunder", "symbol_label": "Sấm", "braille_dots": [2, 3, 4]},
    {"symbol_id": "crown", "symbol_label": "Vương miện", "braille_dots": [1, 2, 3, 6]},
    {"symbol_id": "leaf", "symbol_label": "Lá", "braille_dots": [1, 2, 4]},
    {"symbol_id": "bomb", "symbol_label": "Bom", "braille_dots": [1, 2, 5]},
)

SYMBOL_BY_ID: dict[str, dict[str, Any]] = {item["symbol_id"]: item for item in JUNGLE_SYMBOLS}
SERIAL_LETTERS: str = "ABCDEFGHJKLMNPQRSTUVWXYZ"
CLOCK_LATENCY_GRACE_SEC: float = 0.08


@dataclass(frozen=True)
class MatchPresetSpec:
    """Resolved level/difficulty parameters for bomb generation."""

    key: str
    title_vi: str
    module_count: int
    fixed_modules: tuple[ModuleKind, ...] | None
    duration_sec: int
    max_strikes: int
    blackout_enabled: bool
    overheat_enabled: bool


_FALLBACK_CAMPAIGN_PRESETS: dict[int, MatchPresetSpec] = {
    1: MatchPresetSpec(
        key="campaign_1",
        title_vi="Màn 1: Khởi Động Rừng Chuối",
        module_count=2,
        fixed_modules=("wires", "button"),
        duration_sec=180,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    2: MatchPresetSpec(
        key="campaign_2",
        title_vi="Màn 2: Cổ Ngữ Đền Khỉ",
        module_count=3,
        fixed_modules=("wires", "button", "keypad"),
        duration_sec=200,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    3: MatchPresetSpec(
        key="campaign_3",
        title_vi="Màn 3: Đêm Rừng Mất Điện",
        module_count=3,
        fixed_modules=("wires", "keypad", "simon"),
        duration_sec=210,
        max_strikes=3,
        blackout_enabled=True,
        overheat_enabled=False,
    ),
    4: MatchPresetSpec(
        key="campaign_4",
        title_vi="Màn 4: Lò Chuối Quá Nhiệt",
        module_count=4,
        fixed_modules=("wires", "button", "keypad", "simon"),
        duration_sec=225,
        max_strikes=2,
        blackout_enabled=False,
        overheat_enabled=True,
    ),
    5: MatchPresetSpec(
        key="campaign_5",
        title_vi="Màn 5: Đại Hỗn Loạn Bom Chuối",
        module_count=4,
        fixed_modules=("wires", "button", "keypad", "simon"),
        duration_sec=240,
        max_strikes=2,
        blackout_enabled=True,
        overheat_enabled=True,
    ),
}

_FALLBACK_RANDOM_PRESETS: dict[str, MatchPresetSpec] = {
    "easy": MatchPresetSpec(
        key="random_easy",
        title_vi="Ngẫu Nhiên - Nhẹ",
        module_count=3,
        fixed_modules=None,
        duration_sec=210,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    "medium": MatchPresetSpec(
        key="random_medium",
        title_vi="Ngẫu Nhiên - Căng",
        module_count=4,
        fixed_modules=None,
        duration_sec=225,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    "chaos": MatchPresetSpec(
        key="random_chaos",
        title_vi="Ngẫu Nhiên - Hỗn Loạn",
        module_count=4,
        fixed_modules=None,
        duration_sec=240,
        max_strikes=2,
        blackout_enabled=True,
        overheat_enabled=True,
    ),
}


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class PuzzleEngineError(Exception):
    """Base error for bomb puzzle generation and defusal actions."""

    status_code: int = 400

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class SolvabilityInvariantError(PuzzleEngineError):
    """Raised if a bomb fails the mathematical solvability invariant check."""

    status_code: int = 500


class InvalidActionError(PuzzleEngineError):
    """Raised when a defusal action payload is malformed or invalid for module state (HTTP 400)."""

    status_code: int = 400


class MatchNotPlayingError(PuzzleEngineError):
    """Raised when an action targets a match that has already finished (HTTP 400)."""

    status_code: int = 400


class ModuleNotFoundError(PuzzleEngineError):
    """Raised when module_id does not exist on the active bomb (HTTP 404)."""

    status_code: int = 404


class ActionRoleForbiddenError(PuzzleEngineError):
    """Raised when a non-blind player attempts a bomb defusal action (HTTP 403)."""

    status_code: int = 403


# ---------------------------------------------------------------------------
# Preset & Timer Helpers
# ---------------------------------------------------------------------------


def get_match_preset(
    mode: GameMode,
    *,
    campaign_level: int | None = 1,
    random_difficulty: RandomDifficulty | None = "easy",
) -> MatchPresetSpec:
    """Resolve preset config for any of the 5 Campaign levels or 3 Random difficulties."""
    if mode not in ("campaign", "random"):
        raise InvalidActionError(f"Chế độ chơi không hợp lệ: {mode}")

    if mode == "campaign":
        level = int(campaign_level if campaign_level is not None else 1)
        if level < 1 or level > 5:
            raise InvalidActionError(f"Màn Chiến dịch không hợp lệ: {level}")
    else:
        diff = str(random_difficulty if random_difficulty is not None else "easy")
        if diff not in ("easy", "medium", "chaos"):
            raise InvalidActionError(f"Độ khó Ngẫu nhiên không hợp lệ: {diff}")

    preset_cls = getattr(config, "LevelPreset", None)
    if preset_cls is not None:
        for value in vars(config).values():
            if not isinstance(value, dict) or not value:
                continue
            if mode == "campaign" and level in value:
                cand = value[level]
                if isinstance(cand, preset_cls):
                    fallback = _FALLBACK_CAMPAIGN_PRESETS[level]
                    resolved_fixed = (
                        fallback.fixed_modules
                        if int(cand.module_count) == fallback.module_count
                        else (tuple(cand.fixed_modules) if cand.fixed_modules else None)
                    )
                    return MatchPresetSpec(
                        key=str(cand.key),
                        title_vi=str(cand.title_vi),
                        module_count=int(cand.module_count),
                        fixed_modules=resolved_fixed,
                        duration_sec=int(cand.duration_sec),
                        max_strikes=int(cand.max_strikes),
                        blackout_enabled=bool(cand.blackout_enabled),
                        overheat_enabled=bool(cand.overheat_enabled),
                    )
            if mode == "random" and str(random_difficulty or "easy") in value:
                cand = value[str(random_difficulty or "easy")]
                if isinstance(cand, preset_cls):
                    return MatchPresetSpec(
                        key=str(cand.key),
                        title_vi=str(cand.title_vi),
                        module_count=int(cand.module_count),
                        fixed_modules=tuple(cand.fixed_modules) if cand.fixed_modules else None,
                        duration_sec=int(cand.duration_sec),
                        max_strikes=int(cand.max_strikes),
                        blackout_enabled=bool(cand.blackout_enabled),
                        overheat_enabled=bool(cand.overheat_enabled),
                    )

    if mode == "campaign":
        return _FALLBACK_CAMPAIGN_PRESETS[int(campaign_level or 1)]
    return _FALLBACK_RANDOM_PRESETS[str(random_difficulty or "easy")]


def generate_serial_code(rng: random.Random | None = None) -> str:
    """Generate a 6-character uppercase serial code ending in a decimal digit 0-9."""
    local_rng = rng if rng is not None else random.Random()
    c1 = local_rng.choice(SERIAL_LETTERS)
    c2 = local_rng.choice(SERIAL_LETTERS)
    d1 = local_rng.randint(0, 9)
    c3 = local_rng.choice(SERIAL_LETTERS)
    d2 = local_rng.randint(0, 9)
    last_digit = local_rng.randint(0, 9)
    return f"{c1}{c2}{d1}{c3}{d2}{last_digit}"


def get_serial_last_digit(serial_code: str) -> int:
    """Extract the final decimal digit of a bomb serial code."""
    if not serial_code or not serial_code[-1].isdigit():
        raise SolvabilityInvariantError(f"Mã serial không kết thúc bằng chữ số: {serial_code!r}")
    return int(serial_code[-1])


def compute_clock_display_sec(remaining_sec: float) -> int:
    """Convert float remaining seconds to integer clock display seconds with slight HTTP latency grace."""
    if remaining_sec <= 0.0:
        return 0
    return max(0, int(math.floor(float(remaining_sec) + CLOCK_LATENCY_GRACE_SEC)))


def format_countdown_clock(remaining_sec: float) -> str:
    """Format remaining seconds as 7-segment MM:SS string."""
    total_sec = compute_clock_display_sec(remaining_sec)
    mm = total_sec // 60
    ss = total_sec % 60
    return f"{mm:02d}:{ss:02d}"


def clock_contains_digit(remaining_sec: float, target_digit: int) -> bool:
    """Return True if the displayed countdown seconds/MM:SS clock contains `target_digit`."""
    if target_digit < 0 or target_digit > 9:
        return False
    total_sec = compute_clock_display_sec(remaining_sec)
    mm = total_sec // 60
    ss = total_sec % 60
    digit_char = str(int(target_digit))
    return digit_char in f"{ss:02d}" or digit_char in f"{mm:02d}:{ss:02d}"


def find_matching_release_timestamp(
    started_at: float,
    duration_sec: int,
    target_digit: int,
    *,
    should_match: bool = True,
    min_elapsed_sec: float = 1.0,
) -> float:
    """Find a deterministic wall-clock timestamp before timeout whose clock matches (or avoids) `target_digit`."""
    max_rem = max(1, int(duration_sec) - int(math.ceil(min_elapsed_sec)))
    for rem_sec in range(max_rem, 0, -1):
        matches = clock_contains_digit(float(rem_sec), target_digit)
        if matches == should_match:
            # Aim at the middle of that second for unambiguous evaluation.
            elapsed = float(duration_sec) - float(rem_sec) - 0.02
            if elapsed < 0.05:
                elapsed = float(duration_sec) - float(rem_sec) + 0.4
            return round(float(started_at) + max(0.05, elapsed), 3)
    raise SolvabilityInvariantError(
        f"Không tìm thấy thời điểm đồng hồ phù hợp cho chữ số {target_digit} (should_match={should_match})."
    )


# ---------------------------------------------------------------------------
# Dynamic Vietnamese Manual & Module Builders
# ---------------------------------------------------------------------------


def _parity_label_vi(parity: str) -> str:
    return "số lẻ" if parity == "odd" else "số chẵn"


def _build_wires_manual_section(rng: random.Random) -> ManualSection:
    """Generate dynamic conditional wire-cutting rules for 4, 5, and 6 wires."""
    tables_by_count: dict[str, list[dict[str, Any]]] = {}
    rule_items: list[ManualRuleItem] = []

    for count in (4, 5, 6):
        sampled = rng.sample(list(WIRE_COLORS), k=3)
        c1, c2, c3 = sampled[0], sampled[1], sampled[2]
        p1 = rng.choice(["odd", "even"])
        p2 = "even" if p1 == "odd" else "odd"
        pos2 = rng.randint(1, count)
        pos3 = rng.randint(1, count)
        pos4 = rng.randint(1, count)
        use_first_for_r3 = rng.random() < 0.5

        r3_action = "first_of_color" if use_first_for_r3 else "position"
        r3_instruction = (
            f"Cắt dây màu {COLOR_LABELS_VI[c3]} duy nhất đó"
            if use_first_for_r3
            else f"Cắt dây thứ {pos3} (tính từ trên xuống)"
        )

        count_rules = [
            {
                "type": "color_gt_1_and_parity",
                "color": c1,
                "parity": p1,
                "action": "last_of_color",
                "target_color": c1,
                "wire_index": None,
            },
            {
                "type": "no_color_and_parity",
                "color": c2,
                "parity": p2,
                "action": "position",
                "target_color": None,
                "wire_index": pos2,
            },
            {
                "type": "exact_one_color",
                "color": c3,
                "parity": None,
                "action": r3_action,
                "target_color": c3 if use_first_for_r3 else None,
                "wire_index": None if use_first_for_r3 else pos3,
            },
            {
                "type": "fallback",
                "color": None,
                "parity": None,
                "action": "position",
                "target_color": None,
                "wire_index": pos4,
            },
        ]
        tables_by_count[str(count)] = count_rules

        rule_items.extend(
            [
                ManualRuleItem(
                    condition=(
                        f"[{count} dây] Nếu có nhiều hơn 1 dây {COLOR_LABELS_VI[c1]} "
                        f"và chữ số cuối Serial là {_parity_label_vi(p1)}"
                    ),
                    instruction=f"Cắt dây {COLOR_LABELS_VI[c1]} cuối cùng",
                ),
                ManualRuleItem(
                    condition=(
                        f"[{count} dây] Ngược lại, nếu không có dây {COLOR_LABELS_VI[c2]} nào "
                        f"và chữ số cuối Serial là {_parity_label_vi(p2)}"
                    ),
                    instruction=f"Cắt dây thứ {pos2} (tính từ trên xuống)",
                ),
                ManualRuleItem(
                    condition=f"[{count} dây] Ngược lại, nếu có đúng 1 dây {COLOR_LABELS_VI[c3]}",
                    instruction=r3_instruction,
                ),
                ManualRuleItem(
                    condition=f"[{count} dây] Ngược lại (các trường hợp còn lại)",
                    instruction=f"Cắt dây thứ {pos4} (tính từ trên xuống)",
                ),
            ]
        )

    return ManualSection(
        kind="wires",
        title="1. Module Dây Điện Chuối (4–6 Dây)",
        summary="Xác định tổng số dây (tính từ trên xuống 1..6), màu từng dây và tính chẵn/lẻ của chữ số cuối mã Serial.",
        rules=rule_items,
        extra={"tables_by_count": tables_by_count},
    )


def _build_button_manual_section(rng: random.Random) -> ManualSection:
    """Generate dynamic button tap vs hold-release rules and LED strip digit table."""
    sampled_colors = rng.sample(list(BUTTON_COLORS), k=3)
    c_tap, c_hold, _ = sampled_colors[0], sampled_colors[1], sampled_colors[2]
    sampled_labels = rng.sample(list(BUTTON_LABELS), k=3)
    l_tap1, l_tap2, l_hold = sampled_labels[0], sampled_labels[1], sampled_labels[2]
    p_tap = rng.choice(["odd", "even"])

    decision_rules: list[dict[str, Any]] = [
        {"type": "color_and_label", "color": c_tap, "label": l_tap1, "mode": "tap"},
        {"type": "serial_parity_and_label", "parity": p_tap, "label": l_tap2, "mode": "tap"},
        {"type": "color_or_label", "color": c_hold, "label": l_hold, "mode": "hold_release"},
        {"type": "fallback", "mode": rng.choice(["tap", "hold_release"])},
    ]

    digits = list(HOLD_RELEASE_DIGITS)
    rng.shuffle(digits)
    strip_digit_map: dict[str, int] = {
        strip_color: digits[idx] for idx, strip_color in enumerate(STRIP_COLORS)
    }

    fallback_inst = (
        "Bấm rồi thả ngay lập tức (TAP)"
        if decision_rules[3]["mode"] == "tap"
        else "Nhấn GIỮ nút và xem màu dải đèn LED phát sáng"
    )

    rules: list[ManualRuleItem] = [
        ManualRuleItem(
            condition=f'Nếu nút màu {COLOR_LABELS_VI[c_tap]} và ghi chữ "{l_tap1}"',
            instruction="Bấm rồi thả ngay lập tức (TAP)",
        ),
        ManualRuleItem(
            condition=(
                f"Ngược lại, nếu chữ số cuối Serial là {_parity_label_vi(p_tap)} "
                f'và nút ghi chữ "{l_tap2}"'
            ),
            instruction="Bấm rồi thả ngay lập tức (TAP)",
        ),
        ManualRuleItem(
            condition=f'Ngược lại, nếu nút màu {COLOR_LABELS_VI[c_hold]} hoặc ghi chữ "{l_hold}"',
            instruction="Nhấn GIỮ nút và xem màu dải đèn LED phát sáng",
        ),
        ManualRuleItem(
            condition="Ngược lại (mọi trường hợp khác)",
            instruction=fallback_inst,
        ),
    ]

    for sc in STRIP_COLORS:
        rules.append(
            ManualRuleItem(
                condition=f"[Khi đang GIỮ nút] Dải đèn LED màu {COLOR_LABELS_VI[sc]}",
                instruction=f"Thả nút ở giây đồng hồ có chứa chữ số {strip_digit_map[sc]}",
            )
        )

    return ManualSection(
        kind="button",
        title="2. Module Nút Bấm Lớn & Dải Đèn LED",
        summary="Đọc màu nút + chữ trên nút để quyết định BẤM NHẢ (TAP) hay NHẤN GIỮ rồi thả đúng chữ số giây trên đồng hồ.",
        rules=rules,
        extra={
            "decision_rules": decision_rules,
            "strip_digit_map": strip_digit_map,
        },
    )


def _build_keypad_manual_section_and_keys(
    rng: random.Random,
) -> tuple[ManualSection, list[dict[str, Any]], list[int]]:
    """Generate 4 unambiguous 5-symbol jungle columns together with a 4-key keypad instance."""
    all_ids = [item["symbol_id"] for item in JUNGLE_SYMBOLS]
    shuffled_all = list(all_ids)
    rng.shuffle(shuffled_all)
    chosen_four = shuffled_all[:4]
    remaining_four = shuffled_all[4:]

    # Target column contains all 4 chosen symbols + 1 distractor, shuffled top-to-bottom.
    target_col = list(chosen_four) + [remaining_four[0]]
    rng.shuffle(target_col)

    # Other 3 columns each omit a distinct symbol from `chosen_four` so NO other column can contain all 4.
    distractor_cols: list[list[str]] = []
    for omit_idx in range(3):
        subset_three = [s for idx, s in enumerate(chosen_four) if idx != omit_idx]
        extra_two = rng.sample(remaining_four, k=2)
        col = subset_three + extra_two
        rng.shuffle(col)
        distractor_cols.append(col)

    columns = [target_col] + distractor_cols
    rng.shuffle(columns)

    # Physical 4 keys on the bomb in shuffled positions 0..3.
    physical_symbols = list(chosen_four)
    rng.shuffle(physical_symbols)
    keys: list[dict[str, Any]] = []
    for key_idx, sym_id in enumerate(physical_symbols):
        meta = SYMBOL_BY_ID[sym_id]
        keys.append(
            {
                "key_index": key_idx,
                "symbol_id": sym_id,
                "symbol_label": meta["symbol_label"],
                "braille_dots": list(meta["braille_dots"]),
                "pressed": False,
            }
        )

    # Find target column index after shuffle and derive key order.
    matching_col_indices = [
        idx for idx, col in enumerate(columns) if all(sym in col for sym in chosen_four)
    ]
    if len(matching_col_indices) != 1:
        raise SolvabilityInvariantError("Lỗi sinh cột Keypad: số cột khớp không phải duy nhất.")
    winning_col = columns[matching_col_indices[0]]
    expected_key_order = sorted(
        range(4),
        key=lambda k_idx: winning_col.index(keys[k_idx]["symbol_id"]),
    )

    rules: list[ManualRuleItem] = []
    columns_labeled: list[list[dict[str, Any]]] = []
    for col_idx, col in enumerate(columns, start=1):
        labels_chain = " → ".join(SYMBOL_BY_ID[s]["symbol_label"] for s in col)
        rules.append(
            ManualRuleItem(
                condition=f"Cột {col_idx}",
                instruction=f"Thứ tự bấm từ trái sang phải: {labels_chain}",
            )
        )
        columns_labeled.append(
            [
                {
                    "symbol_id": s,
                    "symbol_label": SYMBOL_BY_ID[s]["symbol_label"],
                    "braille_dots": list(SYMBOL_BY_ID[s]["braille_dots"]),
                }
                for s in col
            ]
        )

    braille_legend: dict[str, dict[str, Any]] = {}
    legend_parts: list[str] = []
    for item in JUNGLE_SYMBOLS:
        dots_str = ",".join(str(d) for d in item["braille_dots"])
        braille_legend[item["symbol_id"]] = {
            "symbol_label": item["symbol_label"],
            "braille_dots": list(item["braille_dots"]),
        }
        legend_parts.append(f"{item['symbol_label']} (chấm {dots_str})")

    rules.append(
        ManualRuleItem(
            condition="Bảng đối chiếu chấm nổi Braille (6 chấm 1..6)",
            instruction="; ".join(legend_parts),
        )
    )

    section = ManualSection(
        kind="keypad",
        title="3. Module Bàn Phím Cổ Ngữ Rừng Xanh (Braille)",
        summary="Tìm cột duy nhất chứa đủ 4 ký hiệu xuất hiện trên bàn phím, sau đó bấm 4 phím theo đúng thứ tự từ đầu cột đến cuối cột.",
        rules=rules,
        extra={
            "columns": columns,
            "columns_labeled": columns_labeled,
            "braille_legend": braille_legend,
        },
    )
    return section, keys, expected_key_order


def _random_non_identity_permutation(rng: random.Random, items: tuple[str, ...]) -> dict[str, str]:
    """Create a bijection over `items` guaranteed not to be the identity mapping."""
    pool = list(items)
    for _ in range(16):
        rng.shuffle(pool)
        if any(src != dst for src, dst in zip(items, pool)):
            return {src: dst for src, dst in zip(items, pool)}
    # Deterministic cycle fallback
    rotated = list(items[1:]) + [items[0]]
    return {src: dst for src, dst in zip(items, rotated)}


def _build_simon_manual_section(rng: random.Random) -> ManualSection:
    """Generate strike-indexed (0, 1, 2+ strikes) 4-color mapping table for Simon."""
    strike_color_map: dict[str, dict[str, str]] = {}
    seen_maps: list[dict[str, str]] = []
    for tier in ("0", "1", "2"):
        for _ in range(16):
            candidate = _random_non_identity_permutation(rng, SIMON_COLORS)
            if candidate not in seen_maps:
                strike_color_map[tier] = candidate
                seen_maps.append(candidate)
                break
        else:
            strike_color_map[tier] = _random_non_identity_permutation(rng, SIMON_COLORS)

    tier_titles = {
        "0": "Khi đang có 0 lỗi (0 Strike)",
        "1": "Khi đang có 1 lỗi (1 Strike)",
        "2": "Khi đang có từ 2 lỗi trở lên (2+ Strikes)",
    }
    rules: list[ManualRuleItem] = []
    for tier in ("0", "1", "2"):
        mapping = strike_color_map[tier]
        pairs = [
            f"Đèn {COLOR_LABELS_VI[src]} → Bấm nút màu {COLOR_LABELS_VI[dst]}"
            for src, dst in mapping.items()
        ]
        rules.append(
            ManualRuleItem(
                condition=tier_titles[tier],
                instruction=" | ".join(pairs),
            )
        )

    return ManualSection(
        kind="simon",
        title="4. Module Đàn Khỉ Simon (Chuỗi 3–4 Bước)",
        summary="Quan sát chuỗi đèn màu nhấp nháy, ánh xạ từng màu theo số lỗi (Strike) hiện tại của đội rồi bấm đúng thứ tự nút 1–4 tương ứng.",
        rules=rules,
        extra={"strike_color_map": strike_color_map},
    )


# ---------------------------------------------------------------------------
# Independent Mathematical Solver & Invariant Verifier
# ---------------------------------------------------------------------------


def _find_manual_section(
    manual: BombManual | dict[str, Any],
    kind: ModuleKind,
) -> dict[str, Any]:
    """Retrieve the section dictionary for `kind` from a BombManual model or dict."""
    manual_dict = manual.model_dump() if isinstance(manual, BombManual) else manual
    for section in manual_dict.get("sections") or []:
        if section.get("kind") == kind:
            return section
    raise SolvabilityInvariantError(f"Cẩm nang thiếu mục hướng dẫn cho module '{kind}'.")


def solve_module_from_manual(
    module: dict[str, Any],
    manual: BombManual | dict[str, Any],
    serial_code: str,
    *,
    strikes: int = 0,
) -> dict[str, Any]:
    """Independently derive a module's winning action(s) strictly from manual rules and observable state."""
    kind: ModuleKind = module["kind"]
    last_digit = get_serial_last_digit(serial_code)
    serial_parity = "odd" if (last_digit % 2 == 1) else "even"
    section = _find_manual_section(manual, kind)
    extra = section.get("extra") or {}

    if kind == "wires":
        wires = module.get("wires") or []
        wire_count = len(wires)
        if wire_count < 4 or wire_count > 6:
            raise SolvabilityInvariantError(f"Số lượng dây không hợp lệ (phải 4..6): {wire_count}")
        colors = [str(w["color"]) for w in wires]
        if any(c not in WIRE_COLORS for c in colors):
            raise SolvabilityInvariantError(f"Màu dây ngoài tập 6 màu cho phép: {colors}")

        rules = (extra.get("tables_by_count") or {}).get(str(wire_count))
        if not rules:
            raise SolvabilityInvariantError(f"Không có bảng luật cho {wire_count} dây.")

        target_wire_index: int | None = None
        for rule in rules:
            rtype = rule["type"]
            matched = False
            if rtype == "color_gt_1_and_parity":
                matched = colors.count(rule["color"]) > 1 and serial_parity == rule["parity"]
            elif rtype == "no_color_and_parity":
                matched = colors.count(rule["color"]) == 0 and serial_parity == rule["parity"]
            elif rtype == "exact_one_color":
                matched = colors.count(rule["color"]) == 1
            elif rtype == "fallback":
                matched = True

            if matched:
                action = rule["action"]
                if action == "last_of_color":
                    t_color = rule["target_color"]
                    indices = [idx + 1 for idx, c in enumerate(colors) if c == t_color]
                    if not indices:
                        raise SolvabilityInvariantError("Luật dây tham chiếu màu không tồn tại.")
                    target_wire_index = indices[-1]
                elif action == "first_of_color":
                    t_color = rule["target_color"]
                    indices = [idx + 1 for idx, c in enumerate(colors) if c == t_color]
                    if not indices:
                        raise SolvabilityInvariantError("Luật dây tham chiếu màu không tồn tại.")
                    target_wire_index = indices[0]
                else:
                    target_wire_index = int(rule["wire_index"])
                break

        if target_wire_index is None or not (1 <= target_wire_index <= wire_count):
            raise SolvabilityInvariantError(f"Không giải được dây cần cắt hợp lệ: {target_wire_index}")
        return {"target_wire_index": target_wire_index}

    if kind == "button":
        color = str(module.get("color", ""))
        label = str(module.get("label", ""))
        strip_color = str(module.get("assigned_strip_color", ""))
        if color not in BUTTON_COLORS or label not in BUTTON_LABELS:
            raise SolvabilityInvariantError(f"Thuộc tính nút bấm không hợp lệ: {color}, {label}")
        if strip_color not in STRIP_COLORS:
            raise SolvabilityInvariantError(f"Màu dải đèn LED không hợp lệ: {strip_color}")

        decision_rules = extra.get("decision_rules") or []
        strip_digit_map = extra.get("strip_digit_map") or {}
        derived_mode: str | None = None
        for rule in decision_rules:
            rtype = rule["type"]
            if rtype == "color_and_label" and color == rule["color"] and label == rule["label"]:
                derived_mode = rule["mode"]
                break
            if (
                rtype == "serial_parity_and_label"
                and serial_parity == rule["parity"]
                and label == rule["label"]
            ):
                derived_mode = rule["mode"]
                break
            if rtype == "color_or_label" and (color == rule["color"] or label == rule["label"]):
                derived_mode = rule["mode"]
                break
            if rtype == "fallback":
                derived_mode = rule["mode"]
                break

        if derived_mode not in ("tap", "hold_release"):
            raise SolvabilityInvariantError(f"Không xác định được thao tác nút: {derived_mode}")
        if derived_mode == "tap":
            return {"mode": "tap", "release_digit": None}

        if strip_color not in strip_digit_map:
            raise SolvabilityInvariantError(f"Thiếu chữ số giải cho màu đèn LED {strip_color}")
        release_digit = int(strip_digit_map[strip_color])
        if release_digit < 0 or release_digit > 9:
            raise SolvabilityInvariantError(f"Chữ số thả nút không hợp lệ: {release_digit}")
        return {"mode": "hold_release", "release_digit": release_digit}

    if kind == "keypad":
        keys = module.get("keys") or []
        if len(keys) != 4:
            raise SolvabilityInvariantError(f"Keypad phải có đúng 4 phím, nhận {len(keys)}")
        key_indices = [int(k["key_index"]) for k in keys]
        if key_indices != [0, 1, 2, 3]:
            raise SolvabilityInvariantError(f"Thứ tự key_index không hợp lệ: {key_indices}")

        symbol_ids = [str(k["symbol_id"]) for k in keys]
        if len(set(symbol_ids)) != 4 or any(s not in SYMBOL_BY_ID for s in symbol_ids):
            raise SolvabilityInvariantError(f"Ký hiệu keypad trùng hoặc không hợp lệ: {symbol_ids}")

        braille_legend = extra.get("braille_legend") or {}
        braille_tuples = []
        for k in keys:
            dots = list(k.get("braille_dots") or [])
            expected_dots = (braille_legend.get(k["symbol_id"]) or {}).get("braille_dots")
            if not dots or dots != expected_dots:
                raise SolvabilityInvariantError(f"Chấm nổi Braille không khớp Cẩm nang: {k}")
            braille_tuples.append(tuple(dots))
        if len(set(braille_tuples)) != 4:
            raise SolvabilityInvariantError("Các phím Keypad bị trùng mẫu chấm nổi Braille.")

        columns = extra.get("columns") or []
        matching_cols = [col for col in columns if all(sym in col for sym in symbol_ids)]
        if len(matching_cols) != 1:
            raise SolvabilityInvariantError(
                f"Keypad phải khớp duy nhất 1 cột trong Cẩm nang, tìm thấy {len(matching_cols)} cột."
            )
        winning_col = matching_cols[0]
        key_order = sorted(range(4), key=lambda idx: winning_col.index(symbol_ids[idx]))
        return {"key_order": key_order}

    if kind == "simon":
        pads = module.get("pads") or []
        flash_sequence = list(module.get("flash_sequence") or [])
        if len(pads) != 4:
            raise SolvabilityInvariantError("Simon phải có đúng 4 nút màu.")
        pad_indices = [int(p["simon_index"]) for p in pads]
        pad_colors = [str(p["color"]) for p in pads]
        if pad_indices != [1, 2, 3, 4] or set(pad_colors) != set(SIMON_COLORS):
            raise SolvabilityInvariantError(f"Cấu hình nút Simon không hợp lệ: {pads}")
        if len(flash_sequence) not in (3, 4) or any(c not in SIMON_COLORS for c in flash_sequence):
            raise SolvabilityInvariantError(f"Chuỗi nháy Simon không hợp lệ: {flash_sequence}")

        color_to_pad = {str(p["color"]): int(p["simon_index"]) for p in pads}
        expected_flash_indices = [color_to_pad[c] for c in flash_sequence]
        if list(module.get("flash_indices") or []) != expected_flash_indices:
            raise SolvabilityInvariantError("flash_indices không khớp với flash_sequence và bảng màu nút.")

        strike_color_map = extra.get("strike_color_map") or {}
        tier_key = str(min(max(0, int(strikes)), 2))
        tier_map = strike_color_map.get(tier_key)
        if not isinstance(tier_map, dict) or set(tier_map.keys()) != set(SIMON_COLORS):
            raise SolvabilityInvariantError(f"Bảng ánh xạ Simon thiếu bậc lỗi {tier_key}.")
        if set(tier_map.values()) != set(SIMON_COLORS):
            raise SolvabilityInvariantError(f"Bảng ánh xạ Simon bậc {tier_key} không phải song ánh.")

        pad_sequence = [color_to_pad[tier_map[c]] for c in flash_sequence]
        if any(p < 1 or p > 4 for p in pad_sequence):
            raise SolvabilityInvariantError(f"Chuỗi nút Simon vượt ngoài 1..4: {pad_sequence}")
        return {"pad_sequence": pad_sequence}

    raise SolvabilityInvariantError(f"Loại module không xác định: {kind}")


def verify_module_solvable(
    module: dict[str, Any],
    manual: BombManual | dict[str, Any],
    serial_code: str,
    *,
    max_strikes: int = 3,
) -> bool:
    """Verify a single module's stored authoritative solution matches the manual across valid strikes."""
    kind: ModuleKind = module["kind"]
    solution = module.get("solution") or {}

    if kind == "simon":
        seqs = solution.get("sequences_by_strike") or {}
        tiers_to_check = max(3, int(max_strikes))
        for s in range(tiers_to_check):
            tier_key = str(min(s, 2))
            derived = solve_module_from_manual(module, manual, serial_code, strikes=s)
            if seqs.get(tier_key) != derived["pad_sequence"]:
                raise SolvabilityInvariantError(
                    f"Lời giải Simon bậc strike={s} không khớp Cẩm nang: {seqs.get(tier_key)} != {derived['pad_sequence']}"
                )
        return True

    derived = solve_module_from_manual(module, manual, serial_code, strikes=0)
    if solution != derived:
        raise SolvabilityInvariantError(
            f"Lời giải module '{kind}' không khớp Cẩm nang: {solution} != {derived}"
        )
    return True


def verify_bomb_solvable(
    match_or_state: dict[str, Any],
    *,
    serial_code: str | None = None,
    max_strikes: int | None = None,
) -> bool:
    """Assert mathematical solvability AND simulate winning the entire bomb with 0 strikes."""
    state = match_or_state["state"] if isinstance(match_or_state.get("state"), dict) else match_or_state
    resolved_serial = serial_code or match_or_state.get("serial_code") or state.get("serial_code")
    if not isinstance(resolved_serial, str) or not resolved_serial:
        raise SolvabilityInvariantError("Thiếu mã serial_code để kiểm chứng nghiệm của bom.")
    get_serial_last_digit(resolved_serial)

    resolved_max_strikes = int(max_strikes or match_or_state.get("max_strikes") or 3)
    modules = state.get("modules") or []
    manual = state.get("manual")
    if not modules or not manual:
        raise SolvabilityInvariantError("Quả bom thiếu danh sách module hoặc Cẩm nang.")

    # Validate BombManual Pydantic schema integrity
    manual_model = manual if isinstance(manual, BombManual) else BombManual.model_validate(manual)

    for mod in modules:
        verify_module_solvable(mod, manual_model, resolved_serial, max_strikes=resolved_max_strikes)

    # End-to-end operational simulation on an isolated deep copy
    started_at = float(match_or_state.get("started_at") or 1_700_000_000.0)
    duration_sec = int(match_or_state.get("duration_sec") or 180)
    sim_match: dict[str, Any] = {
        "match_id": str(match_or_state.get("match_id") or "sim-verify"),
        "mode": match_or_state.get("mode", "campaign"),
        "campaign_level": match_or_state.get("campaign_level", 1),
        "random_difficulty": match_or_state.get("random_difficulty"),
        "demo_mode": bool(match_or_state.get("demo_mode", False)),
        "status": "playing",
        "serial_code": resolved_serial,
        "duration_sec": duration_sec,
        "max_strikes": resolved_max_strikes,
        "strikes": 0,
        "started_at": started_at,
        "ended_at": None,
        "elapsed_sec": 0.0,
        "state": copy.deepcopy(
            {
                "serial_code": resolved_serial,
                "modules": modules,
                "manual": manual_model.model_dump(),
                # Disable chaos hazards during pure puzzle-path verification
                "chaos": chaos_engine.create_initial_chaos_state(
                    blackout_enabled=False,
                    overheat_enabled=False,
                    started_at=started_at,
                ),
            }
        ),
    }

    sim_now = started_at + 1.0
    for mod in sim_match["state"]["modules"]:
        kind: ModuleKind = mod["kind"]
        mod_id = str(mod["module_id"])
        derived = solve_module_from_manual(mod, manual_model, resolved_serial, strikes=0)

        if kind == "wires":
            res = evaluate_module_action(
                sim_match,
                mod_id,
                {"action_type": "cut_wire", "wire_index": derived["target_wire_index"]},
                actor_role="blind",
                now=sim_now,
            )
            if not res.solved or res.strike_added:
                raise SolvabilityInvariantError("Mô phỏng gỡ dây thất bại.")

        elif kind == "button":
            if derived["mode"] == "tap":
                res = evaluate_module_action(
                    sim_match,
                    mod_id,
                    {"action_type": "button_tap"},
                    actor_role="blind",
                    now=sim_now,
                )
                if not res.solved or res.strike_added:
                    raise SolvabilityInvariantError("Mô phỏng bấm nhả nút (TAP) thất bại.")
            else:
                release_ts = find_matching_release_timestamp(
                    started_at,
                    duration_sec,
                    int(derived["release_digit"]),
                    should_match=True,
                    min_elapsed_sec=max(1.0, sim_now - started_at),
                )
                hold_res = evaluate_module_action(
                    sim_match,
                    mod_id,
                    {"action_type": "button_hold"},
                    actor_role="blind",
                    now=max(sim_now, release_ts - 0.5),
                )
                if hold_res.strike_added or not hold_res.is_held:
                    raise SolvabilityInvariantError("Mô phỏng nhấn giữ nút thất bại.")
                rel_res = evaluate_module_action(
                    sim_match,
                    mod_id,
                    {"action_type": "button_release"},
                    actor_role="blind",
                    now=release_ts,
                )
                if not rel_res.solved or rel_res.strike_added:
                    raise SolvabilityInvariantError("Mô phỏng thả nút đúng chữ số giây thất bại.")
                sim_now = release_ts + 0.1

        elif kind == "keypad":
            for k_idx in derived["key_order"]:
                res = evaluate_module_action(
                    sim_match,
                    mod_id,
                    {"action_type": "press_keypad", "key_index": k_idx},
                    actor_role="blind",
                    now=sim_now,
                )
                if res.strike_added:
                    raise SolvabilityInvariantError("Mô phỏng bấm bàn phím Braille bị cộng lỗi.")
            if not mod["solved"]:
                raise SolvabilityInvariantError("Mô phỏng bàn phím chưa chuyển sang hoàn thành.")

        elif kind == "simon":
            for pad_idx in derived["pad_sequence"]:
                res = evaluate_module_action(
                    sim_match,
                    mod_id,
                    {"action_type": "press_simon", "simon_index": pad_idx},
                    actor_role="blind",
                    now=sim_now,
                )
                if res.strike_added:
                    raise SolvabilityInvariantError("Mô phỏng bấm chuỗi Simon bị cộng lỗi.")
            if not mod["solved"]:
                raise SolvabilityInvariantError("Mô phỏng Simon chưa chuyển sang hoàn thành.")

    if sim_match["status"] != "won" or sim_match["strikes"] != 0:
        raise SolvabilityInvariantError(
            f"Mô phỏng toàn bộ quả bom không đạt trạng thái thắng: status={sim_match['status']}, strikes={sim_match['strikes']}"
        )
    return True


# ---------------------------------------------------------------------------
# Match & Bomb Generator
# ---------------------------------------------------------------------------


def _select_module_kinds(
    preset: MatchPresetSpec,
    mode: GameMode,
    rng: random.Random,
) -> list[ModuleKind]:
    """Select ordered module kinds for the match preset."""
    if preset.fixed_modules:
        kinds = list(preset.fixed_modules)
        if mode == "random":
            rng.shuffle(kinds)
        return kinds

    count = min(len(ALL_MODULE_KINDS), max(1, int(preset.module_count)))
    chosen = rng.sample(list(ALL_MODULE_KINDS), k=count)
    return chosen


def _choose_simon_sequence_length(
    mode: GameMode,
    campaign_level: int | None,
    random_difficulty: RandomDifficulty | None,
    rng: random.Random,
) -> int:
    """Select 3 or 4 steps for Simon flash sequence according to tier."""
    if mode == "campaign":
        lvl = int(campaign_level or 1)
        if lvl <= 3:
            return 3
        if lvl == 4:
            return rng.choice([3, 4])
        return 4
    if random_difficulty == "easy":
        return 3
    if random_difficulty == "medium":
        return rng.choice([3, 4])
    return 4


def _generate_module_instance(
    kind: ModuleKind,
    module_id: str,
    manual: BombManual,
    serial_code: str,
    *,
    keypad_keys: list[dict[str, Any]],
    keypad_order: list[int],
    simon_steps: int,
    rng: random.Random,
) -> dict[str, Any]:
    """Build an authoritative module dict whose solution is derived from `manual`."""
    if kind == "wires":
        wire_count = rng.choice([4, 5, 6])
        wires: list[dict[str, Any]] = []
        for idx in range(1, wire_count + 1):
            color = rng.choice(WIRE_COLORS)
            wires.append(
                {
                    "wire_index": idx,
                    "color": color,
                    "color_label": COLOR_LABELS_VI[color],
                    "is_cut": False,
                }
            )
        mod: dict[str, Any] = {
            "module_id": module_id,
            "kind": "wires",
            "solved": False,
            "wire_count": wire_count,
            "wires": wires,
        }
        mod["solution"] = solve_module_from_manual(mod, manual, serial_code)
        return mod

    if kind == "button":
        color = rng.choice(BUTTON_COLORS)
        label = rng.choice(BUTTON_LABELS)
        strip_color = rng.choice(STRIP_COLORS)
        mod = {
            "module_id": module_id,
            "kind": "button",
            "solved": False,
            "color": color,
            "color_label": COLOR_LABELS_VI[color],
            "label": label,
            "is_held": False,
            "assigned_strip_color": strip_color,
            "assigned_strip_color_label": COLOR_LABELS_VI[strip_color],
        }
        mod["solution"] = solve_module_from_manual(mod, manual, serial_code)
        return mod

    if kind == "keypad":
        mod = {
            "module_id": module_id,
            "kind": "keypad",
            "solved": False,
            "progress": 0,
            "keys": copy.deepcopy(keypad_keys),
            "solution": {"key_order": list(keypad_order)},
        }
        return mod

    if kind == "simon":
        pad_colors = list(SIMON_COLORS)
        rng.shuffle(pad_colors)
        pads: list[dict[str, Any]] = []
        color_to_pad: dict[str, int] = {}
        for idx, color in enumerate(pad_colors, start=1):
            pads.append(
                {
                    "simon_index": idx,
                    "color": color,
                    "color_label": COLOR_LABELS_VI[color],
                }
            )
            color_to_pad[color] = idx

        steps = 4 if simon_steps >= 4 else 3
        flash_sequence = [rng.choice(SIMON_COLORS) for _ in range(steps)]
        flash_indices = [color_to_pad[c] for c in flash_sequence]
        mod = {
            "module_id": module_id,
            "kind": "simon",
            "solved": False,
            "stage": 1,
            "total_stages": steps,
            "input_progress": 0,
            "pads": pads,
            "flash_sequence": flash_sequence,
            "flash_indices": flash_indices,
        }
        sequences_by_strike = {
            str(tier): solve_module_from_manual(mod, manual, serial_code, strikes=tier)["pad_sequence"]
            for tier in (0, 1, 2)
        }
        mod["solution"] = {"sequences_by_strike": sequences_by_strike}
        return mod

    raise InvalidActionError(f"Loại module không được hỗ trợ: {kind}")


def generate_match_payload(
    *,
    mode: GameMode = "campaign",
    campaign_level: int | None = 1,
    random_difficulty: RandomDifficulty | None = "easy",
    demo_mode: bool = False,
    match_id: str | None = None,
    started_at: float | None = None,
    seed: int | str | None = None,
) -> dict[str, Any]:
    """Generate a 100% solver-verified match payload across all 5 Campaign levels and 3 Random difficulties."""
    resolved_campaign_level = int(campaign_level if campaign_level is not None else 1) if mode == "campaign" else None
    resolved_random_diff: RandomDifficulty | None = (
        (random_difficulty or "easy") if mode == "random" else None
    )
    preset = get_match_preset(
        mode,
        campaign_level=resolved_campaign_level,
        random_difficulty=resolved_random_diff,
    )

    rng = random.Random(seed)
    start_ts = round(time.time() if started_at is None else float(started_at), 3)
    resolved_match_id = match_id or f"match-{uuid.uuid4().hex[:12]}"

    last_error: Exception | None = None
    for _ in range(8):
        try:
            serial_code = generate_serial_code(rng)
            edition_code = f"{rng.choice(SERIAL_LETTERS)}{rng.randint(10, 99)}{rng.choice(SERIAL_LETTERS)}"

            wires_sec = _build_wires_manual_section(rng)
            button_sec = _build_button_manual_section(rng)
            keypad_sec, keypad_keys, keypad_order = _build_keypad_manual_section_and_keys(rng)
            simon_sec = _build_simon_manual_section(rng)

            manual = BombManual(
                edition=f"Ấn bản Rừng Xanh #{edition_code}",
                title="Cẩm Nang Gỡ Bom Chuối",
                sections=[wires_sec, button_sec, keypad_sec, simon_sec],
                notes=[
                    "Chỉ Khỉ Mù mới chạm được vào quả bom; hãy đọc kỹ mô tả màu sắc từ Khỉ Điếc và chấm nổi Braille từ Khỉ Mù.",
                    "Khi số lỗi (Strike) thay đổi, bảng ánh xạ màu của Đàn Khỉ Simon sẽ đổi ngay theo hàng mới.",
                ],
            )

            selected_kinds = _select_module_kinds(preset, mode, rng)
            simon_steps = _choose_simon_sequence_length(
                mode,
                resolved_campaign_level,
                resolved_random_diff,
                rng,
            )
            modules: list[dict[str, Any]] = []
            for idx, kind in enumerate(selected_kinds, start=1):
                mod_id = f"mod-{idx}-{kind}"
                modules.append(
                    _generate_module_instance(
                        kind,
                        mod_id,
                        manual,
                        serial_code,
                        keypad_keys=keypad_keys,
                        keypad_order=keypad_order,
                        simon_steps=simon_steps,
                        rng=rng,
                    )
                )

            chaos_state = chaos_engine.create_initial_chaos_state(
                mode=mode,
                campaign_level=resolved_campaign_level,
                random_difficulty=resolved_random_diff,
                blackout_enabled=preset.blackout_enabled,
                overheat_enabled=preset.overheat_enabled,
                started_at=start_ts,
                rng=rng,
            )

            state: dict[str, Any] = {
                "serial_code": serial_code,
                "preset_key": preset.key,
                "title_vi": preset.title_vi,
                "modules": modules,
                "manual": manual.model_dump(),
                "chaos": chaos_state,
                "unlocked_next_level": None,
            }

            payload: dict[str, Any] = {
                "match_id": resolved_match_id,
                "mode": mode,
                "campaign_level": resolved_campaign_level,
                "random_difficulty": resolved_random_diff,
                "demo_mode": bool(demo_mode),
                "status": "playing",
                "serial_code": serial_code,
                "duration_sec": preset.duration_sec,
                "max_strikes": preset.max_strikes,
                "strikes": 0,
                "started_at": start_ts,
                "ended_at": None,
                "elapsed_sec": 0.0,
                "unlocked_next_level": None,
                "state": state,
            }

            # Mandatory mathematical & operational solvability invariant before returning
            verify_bomb_solvable(
                payload,
                serial_code=serial_code,
                max_strikes=preset.max_strikes,
            )
            return payload
        except SolvabilityInvariantError as exc:  # pragma: no cover
            last_error = exc
            continue

    raise SolvabilityInvariantError(
        f"Không thể sinh quả bom thỏa bất biến giải được sau 8 lần thử: {last_error}"
    )


# Alias for ergonomic imports
generate_bomb = generate_match_payload


# ---------------------------------------------------------------------------
# Match Clock, Chaos Tick & Defusal Action Evaluator
# ---------------------------------------------------------------------------


def _unwrap_match_and_state(match: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Extract mutable `state` dict from a match record (supporting `state` or `state_json`)."""
    if isinstance(match.get("state"), dict):
        return match["state"], False
    if isinstance(match.get("state_json"), str):
        parsed = json.loads(match["state_json"])
        match["state"] = parsed
        return parsed, True
    if isinstance(match.get("state_json"), dict):
        match["state"] = match["state_json"]
        return match["state"], False
    if "modules" in match and "manual" in match:
        return match, False
    raise InvalidActionError("Dữ liệu trạng thái ván đấu không hợp lệ.")


def _sync_state_json(match: dict[str, Any], state: dict[str, Any], had_json_str: bool) -> None:
    if had_json_str or isinstance(match.get("state_json"), str):
        match["state_json"] = json.dumps(state, ensure_ascii=False)


def compute_match_timing(
    started_at: float,
    duration_sec: int,
    *,
    ended_at: float | None = None,
    now: float | None = None,
) -> tuple[float, float]:
    """Return `(elapsed_sec, remaining_sec)` clamped cleanly to `[0, duration_sec]`."""
    current_now = time.time() if now is None else float(now)
    ref_time = float(ended_at) if ended_at is not None else current_now
    raw_elapsed = max(0.0, ref_time - float(started_at))
    dur = float(duration_sec)
    elapsed_sec = round(min(dur, raw_elapsed), 3)
    remaining_sec = round(max(0.0, dur - raw_elapsed), 3)
    return elapsed_sec, remaining_sec


def _reset_all_unfinished_simons(modules: list[dict[str, Any]]) -> None:
    """Reset partial input progress on active Simon modules whenever bomb strikes increment."""
    for mod in modules:
        if mod.get("kind") == "simon" and not mod.get("solved"):
            mod["input_progress"] = 0
            mod["stage"] = 1


def evaluate_match_tick(
    match: dict[str, Any],
    *,
    now: float | None = None,
) -> dict[str, Any]:
    """Advance countdown timer & chaos hazards deterministically at `now`, finalizing timeout/strike losses."""
    current_now = time.time() if now is None else float(now)
    state, had_json_str = _unwrap_match_and_state(match)
    started_at = float(match.get("started_at", current_now))
    duration_sec = int(match.get("duration_sec", 180))
    strikes = int(match.get("strikes", 0))
    max_strikes = int(match.get("max_strikes", 3))
    status: MatchStatus = match.get("status", "playing")
    mutated = False

    if status == "playing":
        chaos_dict = state.setdefault(
            "chaos",
            chaos_engine.create_initial_chaos_state(
                mode=match.get("mode", "campaign"),
                campaign_level=match.get("campaign_level"),
                random_difficulty=match.get("random_difficulty"),
                started_at=started_at,
            ),
        )
        chaos_tick = chaos_engine.advance_chaos(
            chaos_dict,
            started_at=started_at,
            duration_sec=duration_sec,
            strikes=strikes,
            max_strikes=max_strikes,
            match_status=status,
            now=current_now,
        )
        if chaos_tick["mutated"]:
            mutated = True
        if chaos_tick["strikes_added"] > 0:
            _reset_all_unfinished_simons(state.get("modules") or [])
            mutated = True

        strikes = int(chaos_tick["strikes"])
        status = chaos_tick["match_status"]
        match["strikes"] = strikes

        if strikes >= max_strikes and status == "playing":
            status = "lost"
            mutated = True

        if current_now >= started_at + float(duration_sec) and status == "playing":
            status = "lost"
            mutated = True

        if status != "playing":
            match["status"] = status
            end_ts = chaos_tick["lost_at"] or min(current_now, started_at + float(duration_sec))
            match["ended_at"] = round(float(end_ts), 3)
            chaos_dict["active_event"] = None
            chaos_dict.setdefault("blackout", {})["active"] = False
            chaos_dict.setdefault("overheat", {})["active"] = False
            chaos_dict.setdefault("overheat", {})["remaining_sec"] = None
            mutated = True

    elapsed_sec, remaining_sec = compute_match_timing(
        started_at,
        duration_sec,
        ended_at=match.get("ended_at"),
        now=current_now,
    )
    if status != "playing":
        match["elapsed_sec"] = elapsed_sec

    if mutated:
        _sync_state_json(match, state, had_json_str)

    return {
        "status": match.get("status", status),
        "strikes": int(match.get("strikes", strikes)),
        "max_strikes": max_strikes,
        "elapsed_sec": elapsed_sec,
        "remaining_sec": remaining_sec,
        "ended_at": match.get("ended_at"),
        "mutated": mutated,
    }


def _coerce_action_request(action: ModuleActionRequest | dict[str, Any]) -> ModuleActionRequest:
    if isinstance(action, ModuleActionRequest):
        return action
    if not isinstance(action, dict):
        raise InvalidActionError("Dữ liệu thao tác gỡ bom không hợp lệ.")
    try:
        return ModuleActionRequest.model_validate(action)
    except PydanticValidationError as exc:
        raise InvalidActionError(f"Tham số thao tác không hợp lệ: {exc.errors()[0]['msg']}") from exc


def evaluate_module_action(
    match: dict[str, Any],
    module_id: str,
    action: ModuleActionRequest | dict[str, Any],
    *,
    actor_role: str | None = "blind",
    now: float | None = None,
) -> ModuleActionResponse:
    """Evaluate a Blind defusal action on `wires`, `button`, `keypad`, or `simon`."""
    if actor_role != "blind":
        raise ActionRoleForbiddenError("Chỉ Khỉ Mù mới được phép thao tác gỡ bom.")

    current_now = time.time() if now is None else float(now)
    if match.get("status", "playing") != "playing":
        raise MatchNotPlayingError("Ván đấu đã kết thúc, không thể thao tác thêm.")

    req = _coerce_action_request(action)
    state, had_json_str = _unwrap_match_and_state(match)
    modules: list[dict[str, Any]] = state.get("modules") or []
    target_mod: dict[str, Any] | None = next(
        (m for m in modules if m.get("module_id") == module_id),
        None,
    )
    if target_mod is None:
        raise ModuleNotFoundError(f"Không tìm thấy module '{module_id}'.")

    # First evaluate clock & overdue chaos events up to `current_now`.
    tick = evaluate_match_tick(match, now=current_now)
    max_strikes = int(match.get("max_strikes", 3))
    kind: ModuleKind = target_mod["kind"]

    if tick["status"] != "playing":
        _sync_state_json(match, state, had_json_str)
        return ModuleActionResponse(
            ok=True,
            module_id=module_id,
            module_kind=kind,
            action_type=req.action_type,
            solved=bool(target_mod.get("solved", False)),
            strike_added=False,
            strikes=int(match["strikes"]),
            max_strikes=max_strikes,
            match_status=match["status"],
            is_held=bool(target_mod.get("is_held", False)),
            simon_stage=int(target_mod["stage"]) if kind == "simon" else None,
            simon_progress=int(target_mod["input_progress"]) if kind == "simon" else None,
            unlocked_next_level=None,
            message="Hết giờ hoặc đã chạm giới hạn lỗi! Bom chuối đã phát nổ.",
        )

    if target_mod.get("solved", False):
        raise InvalidActionError("Module này đã được gỡ hoàn tất trước đó.")

    strike_added = False
    message = ""
    started_at = float(match.get("started_at", current_now))
    duration_sec = int(match.get("duration_sec", 180))
    _, remaining_sec = compute_match_timing(started_at, duration_sec, now=current_now)

    # 1. WIRES
    if kind == "wires":
        if req.action_type != "cut_wire" or req.wire_index is None:
            raise InvalidActionError("Module dây điện yêu cầu thao tác 'cut_wire' kèm 'wire_index'.")
        wires = target_mod.get("wires") or []
        wire_count = len(wires)
        if req.wire_index < 1 or req.wire_index > wire_count:
            raise InvalidActionError(f"Chỉ số dây phải nằm trong khoảng 1..{wire_count}.")
        wire_item = wires[req.wire_index - 1]
        if wire_item.get("is_cut", False):
            raise InvalidActionError(f"Dây số {req.wire_index} đã bị cắt trước đó.")

        wire_item["is_cut"] = True
        expected_wire = int(target_mod["solution"]["target_wire_index"])
        if req.wire_index == expected_wire:
            target_mod["solved"] = True
            message = f"Cắt chính xác dây số {req.wire_index}! Module dây điện đã an toàn."
        else:
            strike_added = True
            message = f"Cắt sai dây số {req.wire_index}! Cộng 1 lỗi (Strike)."

    # 2. BUTTON
    elif kind == "button":
        if req.action_type not in ("button_tap", "button_hold", "button_release"):
            raise InvalidActionError("Thao tác không hợp lệ cho module nút bấm.")
        expected_mode = str(target_mod["solution"]["mode"])
        expected_digit = target_mod["solution"].get("release_digit")

        if req.action_type == "button_tap":
            target_mod["is_held"] = False
            if expected_mode == "tap":
                target_mod["solved"] = True
                message = "Bấm nhả chính xác! Module nút bấm đã hoàn tất."
            else:
                strike_added = True
                message = "Sai thao tác! Cẩm nang yêu cầu nhấn GIỮ nút chứ không phải bấm nhả."

        elif req.action_type == "button_hold":
            target_mod["is_held"] = True
            message = "Đang nhấn giữ nút. Khỉ Điếc hãy đọc màu dải đèn LED bên cạnh nút!"

        elif req.action_type == "button_release":
            if not target_mod.get("is_held", False):
                raise InvalidActionError("Nút chưa được nhấn giữ nên không thể thả.")
            target_mod["is_held"] = False
            if expected_mode != "hold_release":
                strike_added = True
                message = "Sai thao tác! Cẩm nang yêu cầu bấm nhả ngay (TAP), không phải nhấn giữ."
            else:
                req_digit = int(expected_digit)
                if clock_contains_digit(remaining_sec, req_digit):
                    target_mod["solved"] = True
                    clock_txt = format_countdown_clock(remaining_sec)
                    message = f"Thả nút chuẩn xác tại {clock_txt} (chứa số {req_digit})! Module nút bấm hoàn tất."
                else:
                    strike_added = True
                    clock_txt = format_countdown_clock(remaining_sec)
                    message = f"Thả nút sai thời điểm ({clock_txt} không chứa chữ số {req_digit})! Cộng 1 lỗi."

    # 3. KEYPAD
    elif kind == "keypad":
        if req.action_type != "press_keypad" or req.key_index is None:
            raise InvalidActionError("Module bàn phím yêu cầu 'press_keypad' kèm 'key_index' (0..3).")
        keys = target_mod.get("keys") or []
        if req.key_index < 0 or req.key_index >= len(keys):
            raise InvalidActionError("Chỉ số phím keypad phải từ 0 đến 3.")
        key_obj = keys[req.key_index]
        if key_obj.get("pressed", False):
            raise InvalidActionError("Phím này đã được kích hoạt rồi.")

        key_order: list[int] = list(target_mod["solution"]["key_order"])
        progress = int(target_mod.get("progress", 0))
        expected_key_idx = key_order[progress]

        if req.key_index == expected_key_idx:
            key_obj["pressed"] = True
            progress += 1
            target_mod["progress"] = progress
            if progress >= len(key_order):
                target_mod["solved"] = True
                message = "Đã bấm đủ 4 cổ ngữ đúng thứ tự! Module bàn phím hoàn tất."
            else:
                message = f"Đúng cổ ngữ ({progress}/4)! Tiếp tục phím kế tiếp."
        else:
            strike_added = True
            message = "Bấm sai thứ tự cột cổ ngữ trong Cẩm nang! Cộng 1 lỗi."

    # 4. SIMON
    elif kind == "simon":
        if req.action_type != "press_simon" or req.simon_index is None:
            raise InvalidActionError("Module Simon yêu cầu 'press_simon' kèm 'simon_index' (1..4).")
        if req.simon_index < 1 or req.simon_index > 4:
            raise InvalidActionError("Chỉ số nút Simon phải từ 1 đến 4.")

        current_strikes = int(match.get("strikes", 0))
        tier_key = str(min(max(0, current_strikes), 2))
        expected_seq: list[int] = list(
            target_mod["solution"]["sequences_by_strike"][tier_key]
        )
        total_stages = len(expected_seq)
        target_mod["total_stages"] = total_stages
        progress = int(target_mod.get("input_progress", 0))
        if progress < 0 or progress >= total_stages:
            progress = 0

        if req.simon_index == expected_seq[progress]:
            progress += 1
            target_mod["input_progress"] = progress
            if progress >= total_stages:
                target_mod["stage"] = total_stages
                target_mod["solved"] = True
                message = "Chuỗi Simon chính xác tuyệt đối! Module Đàn Khỉ hoàn tất."
            else:
                target_mod["stage"] = progress + 1
                message = f"Đúng bước {progress}/{total_stages}! Bấm nút tiếp theo trong chuỗi."
        else:
            strike_added = True
            target_mod["input_progress"] = 0
            target_mod["stage"] = 1
            message = "Bấm sai nút Simon! Cộng 1 lỗi và đặt lại tiến độ chuỗi từ đầu."

    else:  # pragma: no cover
        raise InvalidActionError(f"Loại module không hợp lệ: {kind}")

    # Update strikes & check win/loss transitions
    unlocked_next_level: int | None = None
    if strike_added:
        new_strikes = int(match.get("strikes", 0)) + 1
        match["strikes"] = new_strikes
        _reset_all_unfinished_simons(modules)
        if new_strikes >= max_strikes:
            match["status"] = "lost"
            match["ended_at"] = round(current_now, 3)
            match["elapsed_sec"] = round(min(float(duration_sec), max(0.0, current_now - started_at)), 3)
            chaos_dict = state.get("chaos") or {}
            chaos_dict["active_event"] = None
            chaos_dict.setdefault("blackout", {})["active"] = False
            chaos_dict.setdefault("overheat", {})["active"] = False
            chaos_dict.setdefault("overheat", {})["remaining_sec"] = None
            message = f"{message} BÙM! Đội đã chạm giới hạn {max_strikes} lỗi."
    elif all(bool(m.get("solved", False)) for m in modules):
        match["status"] = "won"
        match["ended_at"] = round(current_now, 3)
        match["elapsed_sec"] = round(min(float(duration_sec), max(0.0, current_now - started_at)), 3)
        chaos_dict = state.get("chaos") or {}
        chaos_dict["active_event"] = None
        chaos_dict.setdefault("blackout", {})["active"] = False
        chaos_dict.setdefault("overheat", {})["active"] = False
        chaos_dict.setdefault("overheat", {})["remaining_sec"] = None

        if match.get("mode") == "campaign":
            lvl = int(match.get("campaign_level") or 1)
            if 1 <= lvl < 5:
                unlocked_next_level = lvl + 1
        match["unlocked_next_level"] = unlocked_next_level
        state["unlocked_next_level"] = unlocked_next_level
        message = "Chúc mừng! Toàn bộ module đã được vô hiệu hóa, gỡ bom chuối thành công!"

    _sync_state_json(match, state, had_json_str)

    return ModuleActionResponse(
        ok=True,
        module_id=module_id,
        module_kind=kind,
        action_type=req.action_type,
        solved=bool(target_mod.get("solved", False)),
        strike_added=strike_added,
        strikes=int(match.get("strikes", 0)),
        max_strikes=max_strikes,
        match_status=match.get("status", "playing"),
        is_held=bool(target_mod.get("is_held", False)),
        simon_stage=int(target_mod["stage"]) if kind == "simon" else None,
        simon_progress=int(target_mod["input_progress"]) if kind == "simon" else None,
        unlocked_next_level=unlocked_next_level,
        message=message,
    )


# ---------------------------------------------------------------------------
# Asymmetric Role Projections (ADR-03 Helpers for RBAC / State Polling)
# ---------------------------------------------------------------------------


def project_blind_modules(modules: list[dict[str, Any]]) -> list[BlindModuleView]:
    """Project modules for Blind: tactile indices, held status, and Braille dots ONLY (zero colors/symbols)."""
    views: list[BlindModuleView] = []
    for mod in modules:
        kind = mod["kind"]
        if kind == "wires":
            views.append(
                BlindWiresModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    wire_count=len(mod.get("wires") or []),
                    wires=[
                        BlindWireItem(
                            wire_index=int(w["wire_index"]),
                            is_cut=bool(w.get("is_cut", False)),
                        )
                        for w in (mod.get("wires") or [])
                    ],
                )
            )
        elif kind == "button":
            views.append(
                BlindButtonModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    is_held=bool(mod.get("is_held", False)),
                )
            )
        elif kind == "keypad":
            views.append(
                BlindKeypadModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    keys=[
                        BlindKeypadKeyItem(
                            key_index=int(k["key_index"]),
                            pressed=bool(k.get("pressed", False)),
                            braille_dots=[int(d) for d in (k.get("braille_dots") or [])],
                        )
                        for k in (mod.get("keys") or [])
                    ],
                )
            )
        elif kind == "simon":
            views.append(
                BlindSimonModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    stage=max(1, int(mod.get("stage", 1))),
                    total_stages=max(1, int(mod.get("total_stages", 3))),
                    input_progress=max(0, int(mod.get("input_progress", 0))),
                    pads=[
                        BlindSimonPadItem(simon_index=int(p["simon_index"]))
                        for p in (mod.get("pads") or [])
                    ],
                )
            )
    return views


def project_deaf_modules(modules: list[dict[str, Any]]) -> list[DeafModuleView]:
    """Project modules for Deaf: full visual colors, labels, LED strip when held, symbols, and Simon flashes."""
    views: list[DeafModuleView] = []
    for mod in modules:
        kind = mod["kind"]
        if kind == "wires":
            views.append(
                DeafWiresModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    wire_count=len(mod.get("wires") or []),
                    wires=[
                        DeafWireItem(
                            wire_index=int(w["wire_index"]),
                            color=str(w["color"]),
                            color_label=str(w.get("color_label") or COLOR_LABELS_VI[w["color"]]),
                            is_cut=bool(w.get("is_cut", False)),
                        )
                        for w in (mod.get("wires") or [])
                    ],
                )
            )
        elif kind == "button":
            is_held = bool(mod.get("is_held", False))
            strip_color = str(mod["assigned_strip_color"]) if (is_held and mod.get("assigned_strip_color")) else None
            strip_label = (
                str(mod.get("assigned_strip_color_label") or COLOR_LABELS_VI[strip_color])
                if strip_color
                else None
            )
            views.append(
                DeafButtonModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    color=str(mod["color"]),
                    color_label=str(mod.get("color_label") or COLOR_LABELS_VI[mod["color"]]),
                    label=str(mod["label"]),
                    is_held=is_held,
                    strip_color=strip_color,
                    strip_color_label=strip_label,
                )
            )
        elif kind == "keypad":
            views.append(
                DeafKeypadModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    keys=[
                        DeafKeypadKeyItem(
                            key_index=int(k["key_index"]),
                            symbol_id=str(k["symbol_id"]),
                            symbol_label=str(k["symbol_label"]),
                            braille_dots=[int(d) for d in (k.get("braille_dots") or [])],
                            pressed=bool(k.get("pressed", False)),
                        )
                        for k in (mod.get("keys") or [])
                    ],
                )
            )
        elif kind == "simon":
            views.append(
                DeafSimonModuleView(
                    module_id=mod["module_id"],
                    solved=bool(mod.get("solved", False)),
                    stage=max(1, int(mod.get("stage", 1))),
                    total_stages=max(1, int(mod.get("total_stages", 3))),
                    input_progress=max(0, int(mod.get("input_progress", 0))),
                    pads=[
                        DeafSimonPadItem(
                            simon_index=int(p["simon_index"]),
                            color=str(p["color"]),
                            color_label=str(p.get("color_label") or COLOR_LABELS_VI[p["color"]]),
                        )
                        for p in (mod.get("pads") or [])
                    ],
                    flash_sequence=[str(c) for c in (mod.get("flash_sequence") or [])],
                    flash_indices=[int(i) for i in (mod.get("flash_indices") or [])],
                )
            )
    return views


def project_mute_modules(modules: list[dict[str, Any]]) -> list[MuteModuleSummaryView]:
    """Project modules for Mute/Spectator: non-visual completion summaries only."""
    return [
        MuteModuleSummaryView(
            module_id=str(mod["module_id"]),
            kind=mod["kind"],
            solved=bool(mod.get("solved", False)),
        )
        for mod in modules
    ]


def get_bomb_manual(match_or_state: dict[str, Any]) -> BombManual:
    """Extract validated BombManual schema from match or state dictionary."""
    state, _ = _unwrap_match_and_state(match_or_state)
    manual_raw = state.get("manual")
    if isinstance(manual_raw, BombManual):
        return manual_raw
    return BombManual.model_validate(manual_raw)


def project_match_for_role(
    match: dict[str, Any],
    role_view: RoleViewType,
    *,
    now: float | None = None,
) -> RoleMatchView:
    """Build role-filtered match view (BlindMatchView, DeafMatchView, MuteMatchView, or SpectatorMatchView)."""
    current_now = time.time() if now is None else float(now)
    state, _ = _unwrap_match_and_state(match)
    modules = state.get("modules") or []
    started_at = float(match["started_at"])
    duration_sec = int(match["duration_sec"])
    ended_at = float(match["ended_at"]) if match.get("ended_at") is not None else None
    elapsed_sec, remaining_sec = compute_match_timing(
        started_at,
        duration_sec,
        ended_at=ended_at,
        now=current_now,
    )
    chaos_model = chaos_engine.build_chaos_state_model(
        state.get("chaos"),
        started_at=started_at,
        now=current_now,
    )
    solved_count = sum(1 for m in modules if m.get("solved", False))
    unlocked_next = match.get("unlocked_next_level") or state.get("unlocked_next_level")

    common_kwargs: dict[str, Any] = {
        "match_id": str(match["match_id"]),
        "mode": match["mode"],
        "campaign_level": match.get("campaign_level"),
        "random_difficulty": match.get("random_difficulty"),
        "demo_mode": bool(match.get("demo_mode", False)),
        "status": match["status"],
        "duration_sec": duration_sec,
        "remaining_sec": remaining_sec,
        "elapsed_sec": elapsed_sec,
        "strikes": int(match.get("strikes", 0)),
        "max_strikes": int(match["max_strikes"]),
        "solved_count": solved_count,
        "total_modules": max(1, len(modules)),
        "started_at": started_at,
        "ended_at": ended_at,
        "unlocked_next_level": int(unlocked_next) if unlocked_next is not None else None,
        "chaos": chaos_model,
    }

    if role_view == "blind":
        return BlindMatchView(
            **common_kwargs,
            modules=project_blind_modules(modules),
        )
    if role_view == "deaf":
        serial = str(match.get("serial_code") or state.get("serial_code") or "")
        return DeafMatchView(
            **common_kwargs,
            serial_code=serial,
            modules=project_deaf_modules(modules),
        )
    if role_view == "mute":
        return MuteMatchView(
            **common_kwargs,
            modules=project_mute_modules(modules),
            manual=get_bomb_manual(state),
        )
    return SpectatorMatchView(
        **common_kwargs,
        modules=project_mute_modules(modules),
    )
