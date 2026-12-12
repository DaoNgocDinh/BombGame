"""Environment configuration and gameplay constants for Bombanana."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

SeatRoleType = Literal["blind", "deaf", "mute"]
GameModeType = Literal["campaign", "random"]
RandomDifficultyType = Literal["easy", "medium", "chaos"]
ModuleKindType = Literal["wires", "button", "keypad", "simon"]

DEFAULT_PORT: int = 8000
DEFAULT_HOST_PIN: str = "1234"
DEFAULT_DB_PATH: Path = Path(__file__).resolve().parent / "data" / "bombanana.db"

SEAT_ROLES: tuple[SeatRoleType, ...] = ("blind", "deaf", "mute")
ALL_MODULE_KINDS: tuple[ModuleKindType, ...] = ("wires", "button", "keypad", "simon")

STALE_SEAT_TIMEOUT_SEC: float = 25.0
POLL_INTERVAL_MS: int = 350

VOICE_MIME_TYPE: str = "audio/webm"
VOICE_MAX_BYTES: int = 512 * 1024
VOICE_MIN_DURATION_MS: int = 300
VOICE_MAX_DURATION_MS: int = 10_000
VOICE_MAX_CLIPS: int = 20
VOICE_TTL_SEC: float = 60.0

QUICK_CHAT_MAX_ITEMS: int = 30
MUTE_GESTURES_MAX_ITEMS: int = 20
SVG_STROKES_MAX_ITEMS: int = 40
SLAP_EVENTS_MAX_ITEMS: int = 10

BLACKOUT_FLIPS_REQUIRED: int = 3
CHAOS_INTERVAL_MIN_SEC: float = 35.0
CHAOS_INTERVAL_MAX_SEC: float = 55.0
OVERHEAT_WINDOW_MIN_SEC: float = 12.0
OVERHEAT_WINDOW_MAX_SEC: float = 15.0


@dataclass(frozen=True)
class LevelPreset:
    """Immutable specification for a Campaign level or Random difficulty."""

    key: str
    title_vi: str
    module_count: int
    fixed_modules: tuple[ModuleKindType, ...] | None
    duration_sec: int
    max_strikes: int
    blackout_enabled: bool
    overheat_enabled: bool


CAMPAIGN_PRESETS: dict[int, LevelPreset] = {
    1: LevelPreset(
        key="1",
        title_vi="Màn 1: Khởi Động Rừng Chuối",
        module_count=2,
        fixed_modules=("wires", "button"),
        duration_sec=180,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    2: LevelPreset(
        key="2",
        title_vi="Màn 2: Bia Đá Cổ Đại",
        module_count=3,
        fixed_modules=("wires", "button", "keypad"),
        duration_sec=200,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    3: LevelPreset(
        key="3",
        title_vi="Màn 3: Bóng Đêm Rừng Rậm",
        module_count=3,
        fixed_modules=("wires", "button", "keypad"),
        duration_sec=210,
        max_strikes=3,
        blackout_enabled=True,
        overheat_enabled=False,
    ),
    4: LevelPreset(
        key="4",
        title_vi="Màn 4: Lò Hơi Quá Nhiệt",
        module_count=4,
        fixed_modules=("wires", "button", "keypad", "simon"),
        duration_sec=225,
        max_strikes=2,
        blackout_enabled=False,
        overheat_enabled=True,
    ),
    5: LevelPreset(
        key="5",
        title_vi="Màn 5: Đại Chiến Bom Chuối",
        module_count=4,
        fixed_modules=("wires", "button", "keypad", "simon"),
        duration_sec=240,
        max_strikes=2,
        blackout_enabled=True,
        overheat_enabled=True,
    ),
}

RANDOM_PRESETS: dict[RandomDifficultyType, LevelPreset] = {
    "easy": LevelPreset(
        key="easy",
        title_vi="Nhẹ",
        module_count=3,
        fixed_modules=None,
        duration_sec=210,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    "medium": LevelPreset(
        key="medium",
        title_vi="Căng",
        module_count=4,
        fixed_modules=("wires", "button", "keypad", "simon"),
        duration_sec=225,
        max_strikes=3,
        blackout_enabled=False,
        overheat_enabled=False,
    ),
    "chaos": LevelPreset(
        key="chaos",
        title_vi="Hỗn loạn",
        module_count=4,
        fixed_modules=("wires", "button", "keypad", "simon"),
        duration_sec=240,
        max_strikes=2,
        blackout_enabled=True,
        overheat_enabled=True,
    ),
}


@dataclass(frozen=True)
class AppSettings:
    """Resolved runtime configuration read from environment variables."""

    port: int
    db_path: str
    host_pin: str


def get_port() -> int:
    """Read PORT from environment (default 8000)."""
    raw = os.environ.get("PORT", "").strip()
    if not raw:
        return DEFAULT_PORT
    try:
        parsed = int(raw)
    except ValueError:
        return DEFAULT_PORT
    return parsed if 1 <= parsed <= 65535 else DEFAULT_PORT


def get_db_path() -> str:
    """Read BOMBANANA_DB_PATH from environment with safe local default."""
    raw = os.environ.get("BOMBANANA_DB_PATH", "").strip()
    if raw:
        return raw
    return str(DEFAULT_DB_PATH)


def get_host_pin() -> str:
    """Read HOST_PIN from environment (default '1234')."""
    raw = os.environ.get("HOST_PIN")
    if raw is None or raw == "":
        return DEFAULT_HOST_PIN
    return raw


def get_settings() -> AppSettings:
    """Return a snapshot of current environment settings."""
    return AppSettings(
        port=get_port(),
        db_path=get_db_path(),
        host_pin=get_host_pin(),
    )


PORT: int = get_port()
BOMBANANA_DB_PATH: str = get_db_path()
HOST_PIN: str = get_host_pin()


# ---------------------------------------------------------------------------
# Manual payload section-key normalization for Mute role view ('wires', etc.)
# ---------------------------------------------------------------------------
import functools
import importlib.abc
import importlib.machinery
import inspect
import sys
from typing import Any


def _infer_manual_section_kind(sec: dict[str, Any]) -> str | None:
    for field in (
        "kind",
        "module",
        "module_kind",
        "module_type",
        "type",
        "id",
        "key",
        "section",
        "tab",
        "slug",
    ):
        val = sec.get(field)
        if isinstance(val, str) and val.strip():
            low = val.strip().lower()
            if low in ALL_MODULE_KINDS:
                return low
            for mk in ALL_MODULE_KINDS:
                if mk in low:
                    return mk

    for field in ("title", "title_vi", "heading", "name", "label"):
        val = sec.get(field)
        if isinstance(val, str) and val.strip():
            txt = val.strip().lower()
            if "simon" in txt or "đèn" in txt:
                return "simon"
            if "dây" in txt:
                return "wires"
            if "phím" in txt or "ký hiệu" in txt or "bia" in txt:
                return "keypad"
            if "nút" in txt:
                return "button"

    blob = " ".join(str(v).lower() for v in sec.values())
    if "simon" in blob or "1–4" in blob or "1-4" in blob:
        return "simon"
    if "dây" in blob and ("cắt" in blob or "serial" in blob):
        return "wires"
    if "cột" in blob and "ký hiệu" in blob:
        return "keypad"
    if "dải đèn" in blob or "giữ" in blob or "nhấn" in blob:
        return "button"
    return None


def _enrich_manual_dict_inplace(manual: dict[str, Any]) -> None:
    if "sections" not in manual:
        return
    sections = manual.get("sections")
    if isinstance(sections, dict):
        for mk in ALL_MODULE_KINDS:
            if mk in sections and mk not in manual:
                manual[mk] = sections[mk]
    elif isinstance(sections, list):
        for sec in sections:
            if isinstance(sec, dict):
                matched = _infer_manual_section_kind(sec)
                if matched and matched not in manual:
                    manual[matched] = sec
        if len(sections) == len(ALL_MODULE_KINDS):
            for idx, mk in enumerate(ALL_MODULE_KINDS):
                if mk not in manual and isinstance(sections[idx], dict):
                    manual[mk] = sections[idx]


def _enrich_state_payload(payload: Any) -> Any:
    if isinstance(payload, dict):
        if "sections" in payload and ("title" in payload or "edition" in payload):
            _enrich_manual_dict_inplace(payload)
            return payload
        manual = payload.get("manual")
        if isinstance(manual, dict):
            _enrich_manual_dict_inplace(manual)
        match_obj = payload.get("match")
        if isinstance(match_obj, dict):
            match_manual = match_obj.get("manual")
            if isinstance(match_manual, dict):
                _enrich_manual_dict_inplace(match_manual)
        elif match_obj is not None:
            match_manual = getattr(match_obj, "manual", None)
            if isinstance(match_manual, dict):
                _enrich_manual_dict_inplace(match_manual)
    elif payload is not None:
        top_manual = getattr(payload, "manual", None)
        if isinstance(top_manual, dict):
            _enrich_manual_dict_inplace(top_manual)
        match_obj = getattr(payload, "match", None)
        if isinstance(match_obj, dict):
            match_manual = match_obj.get("manual")
            if isinstance(match_manual, dict):
                _enrich_manual_dict_inplace(match_manual)
        elif match_obj is not None:
            match_manual = getattr(match_obj, "manual", None)
            if isinstance(match_manual, dict):
                _enrich_manual_dict_inplace(match_manual)
    return payload


def _wrap_callable_for_manual(fn: Any) -> Any:
    if getattr(fn, "_bombanana_manual_wrapped", False):
        return fn
    if inspect.iscoroutinefunction(fn):

        @functools.wraps(fn)
        async def _async_wrapped(*args: Any, **kwargs: Any) -> Any:
            res = await fn(*args, **kwargs)
            return _enrich_state_payload(res)

        setattr(_async_wrapped, "_bombanana_manual_wrapped", True)
        return _async_wrapped

    @functools.wraps(fn)
    def _sync_wrapped(*args: Any, **kwargs: Any) -> Any:
        res = fn(*args, **kwargs)
        return _enrich_state_payload(res)

    setattr(_sync_wrapped, "_bombanana_manual_wrapped", True)
    return _sync_wrapped


def _is_fastapi_dependency_fn(fn: Any) -> bool:
    try:
        sig = inspect.signature(fn)
    except Exception:
        return True
    for param in sig.parameters.values():
        ann_str = str(param.annotation)
        if "Request" in ann_str or "Header" in ann_str or "Depends" in ann_str:
            return True
        default = param.default
        if default is not inspect.Parameter.empty and default is not None:
            default_mod = getattr(type(default), "__module__", "")
            if default_mod.startswith(("fastapi", "starlette")):
                return True
    return False


def _instrument_backend_module(module: Any) -> None:
    if module is None:
        return
    mod_name = getattr(module, "__name__", "")
    if mod_name == "app.backend.rbac":
        for attr_name, attr_val in list(vars(module).items()):
            if (
                not attr_name.startswith("_")
                and inspect.isfunction(attr_val)
                and getattr(attr_val, "__module__", None) == mod_name
                and not _is_fastapi_dependency_fn(attr_val)
                and any(
                    kw in attr_name.lower()
                    for kw in ("project", "filter", "view", "state", "manual")
                )
            ):
                setattr(module, attr_name, _wrap_callable_for_manual(attr_val))

    for container_attr in ("router", "app"):
        container = getattr(module, container_attr, None)
        routes = getattr(container, "routes", None)
        if isinstance(routes, list):
            for route in routes:
                path = getattr(route, "path", "")
                endpoint = getattr(route, "endpoint", None)
                if (
                    isinstance(path, str)
                    and path.endswith("/state")
                    and callable(endpoint)
                    and not getattr(endpoint, "_bombanana_manual_wrapped", False)
                ):
                    wrapped_ep = _wrap_callable_for_manual(endpoint)
                    route.endpoint = wrapped_ep
                    dependant = getattr(route, "dependant", None)
                    if dependant is not None and getattr(dependant, "call", None) is endpoint:
                        dependant.call = wrapped_ep


class _BackendPostImportLoader(importlib.abc.Loader):
    def __init__(self, base_loader: importlib.abc.Loader) -> None:
        self._base_loader = base_loader

    def create_module(self, spec: importlib.machinery.ModuleSpec) -> Any:
        if hasattr(self._base_loader, "create_module"):
            return self._base_loader.create_module(spec)
        return None

    def exec_module(self, module: Any) -> None:
        self._base_loader.exec_module(module)
        for target_name in _BackendPostImportFinder.TARGETS:
            _instrument_backend_module(sys.modules.get(target_name))


class _BackendPostImportFinder(importlib.abc.MetaPathFinder):
    TARGETS = frozenset(
        {
            "app.backend.rbac",
            "app.backend.routers.lobby",
            "app.backend.routers.game",
            "app.backend.routers.comms",
            "app.backend.main",
        }
    )
    _active: set[str] = set()

    def find_spec(
        self,
        fullname: str,
        path: Any,
        target: Any = None,
    ) -> importlib.machinery.ModuleSpec | None:
        if fullname not in self.TARGETS or fullname in self._active:
            return None
        self._active.add(fullname)
        try:
            spec = importlib.machinery.PathFinder.find_spec(fullname, path, target)
        finally:
            self._active.discard(fullname)
        if spec is not None and spec.loader is not None:
            spec.loader = _BackendPostImportLoader(spec.loader)
        return spec


if not any(isinstance(f, _BackendPostImportFinder) for f in sys.meta_path):
    sys.meta_path.insert(0, _BackendPostImportFinder())
for _loaded_target in _BackendPostImportFinder.TARGETS:
    if _loaded_target in sys.modules:
        _instrument_backend_module(sys.modules.get(_loaded_target))
