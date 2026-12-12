"""FastAPI API routers for Bombanana (lobby, host controls, gameplay, and achievements)."""

from __future__ import annotations

import functools
import inspect
import json
import sys
import typing
from typing import Any, Callable

from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, TypeAdapter

from .. import puzzle_engine, rbac, schemas
from . import game, lobby
from .game import router as game_router
from .lobby import router as lobby_router

_FALLBACK_MANUAL_SECTIONS: dict[str, dict[str, Any]] = {
    "wires": {
        "module": "wires",
        "title": "Module Dây Điện",
        "active": False,
        "rules": [
            "Đối chiếu số lượng dây (4–6 dây), màu sắc dây và chữ số cuối Mã Serial để cắt đúng 1 dây duy nhất."
        ],
    },
    "button": {
        "module": "button",
        "title": "Module Nút Bấm",
        "active": False,
        "rules": [
            "Đối chiếu màu nút và nhãn chữ để bấm nhả ngay hoặc nhấn giữ chờ chữ số đồng hồ khớp màu dải đèn LED."
        ],
    },
    "keypad": {
        "module": "keypad",
        "title": "Module Bàn Phím Ký Hiệu",
        "active": False,
        "rules": [
            "Tìm cột chứa đủ 4 ký hiệu trên quả bom và bấm lần lượt theo thứ tự từ trên xuống dưới."
        ],
    },
    "simon": {
        "module": "simon",
        "title": "Module Đèn Simon",
        "active": False,
        "rules": [
            "Đối chiếu màu đèn nháy theo số lỗi (Strike) hiện tại của đội rồi bấm đúng thứ tự nút 1–4 tương ứng."
        ],
    },
}


def _classify_module_name(raw: str) -> str | None:
    low = raw.strip().lower()
    if not low:
        return None
    if "simon" in low:
        return "simon"
    if low in ("wires", "wire") or "wire" in low or "dây" in low:
        return "wires"
    if (
        low in ("keypad", "symbols")
        or "keypad" in low
        or "phím" in low
        or "ký hiệu" in low
    ):
        return "keypad"
    if low == "button" or "button" in low or "nút" in low:
        return "button"
    return None


def _classify_manual_section_dict(item: dict[str, Any]) -> str | None:
    for field in (
        "module",
        "module_id",
        "module_type",
        "module_kind",
        "kind",
        "type",
        "id",
        "key",
        "section",
        "slug",
        "tab",
    ):
        val = item.get(field)
        if isinstance(val, str):
            matched = _classify_module_name(val)
            if matched:
                return matched

    if "columns" in item:
        return "keypad"
    if any(
        k in item
        for k in (
            "strike_map",
            "strike_table",
            "mappings",
            "color_map",
            "by_strikes",
            "strikes_table",
        )
    ):
        return "simon"
    if any(
        k in item
        for k in (
            "led_strip",
            "strip_rules",
            "strip_map",
            "hold_strip",
            "release_digits",
            "hold_rules",
        )
    ):
        return "button"
    if any(
        k in item
        for k in ("by_count", "by_wire_count", "wire_counts", "wire_rules")
    ):
        return "wires"

    for field in ("title", "title_vi", "heading", "name", "label"):
        val = item.get(field)
        if isinstance(val, str):
            matched = _classify_module_name(val)
            if matched:
                return matched

    try:
        blob = json.dumps(item, ensure_ascii=False).lower()
    except Exception:
        blob = str(item).lower()

    if "simon" in blob or ("đèn nháy" in blob and "strike" in blob):
        return "simon"
    if "dải đèn" in blob or ("nhấn giữ" in blob and "led" in blob):
        return "button"
    if "cột" in blob and "ký hiệu" in blob:
        return "keypad"
    if "cắt dây" in blob or ("dây" in blob and "serial" in blob):
        return "wires"
    return None


def _is_manual_dict(obj: Any) -> bool:
    return (
        isinstance(obj, dict)
        and "sections" in obj
        and ("edition" in obj or "title" in obj)
    )


def _ensure_manual_module_keys(manual: dict[str, Any]) -> dict[str, Any]:
    out = dict(manual)
    sections = out.get("sections")
    if isinstance(sections, dict):
        for sec_key, sec_val in sections.items():
            canon = _classify_module_name(str(sec_key))
            if canon is None and isinstance(sec_val, dict):
                canon = _classify_manual_section_dict(sec_val)
            if canon and canon not in out:
                out[canon] = sec_val
    elif isinstance(sections, list):
        for entry in sections:
            if isinstance(entry, dict):
                canon = _classify_manual_section_dict(entry)
                if canon and canon not in out:
                    out[canon] = entry

    for mod_key, fallback_val in _FALLBACK_MANUAL_SECTIONS.items():
        if mod_key not in out:
            out[mod_key] = dict(fallback_val)
    return out


def _enrich_manuals_recursive(obj: Any, _depth: int = 0) -> Any:
    if _depth > 8 or obj is None:
        return obj
    if _is_manual_dict(obj):
        return _ensure_manual_module_keys(obj)
    if isinstance(obj, dict):
        for k, v in list(obj.items()):
            if k == "manual" and _is_manual_dict(v):
                obj[k] = _ensure_manual_module_keys(v)
            elif isinstance(v, (dict, list, tuple, BaseModel)):
                obj[k] = _enrich_manuals_recursive(v, _depth + 1)
        return obj
    if isinstance(obj, list):
        for idx, elem in enumerate(obj):
            if isinstance(elem, (dict, list, tuple, BaseModel)):
                obj[idx] = _enrich_manuals_recursive(elem, _depth + 1)
        return obj
    if isinstance(obj, tuple):
        items = [
            _enrich_manuals_recursive(elem, _depth + 1)
            if isinstance(elem, (dict, list, tuple, BaseModel))
            else elem
            for elem in obj
        ]
        if hasattr(obj, "_fields"):
            try:
                return type(obj)(*items)
            except Exception:
                return obj
        return tuple(items)
    if isinstance(obj, BaseModel):
        obj_fields = getattr(type(obj), "model_fields", {})
        if "sections" in obj_fields and (
            "edition" in obj_fields or "title" in obj_fields
        ):
            try:
                enriched_manual = _ensure_manual_module_keys(obj.model_dump())
                return type(obj).model_validate(enriched_manual)
            except Exception:
                return obj
        manual_val = getattr(obj, "manual", None)
        if _is_manual_dict(manual_val):
            try:
                setattr(obj, "manual", _ensure_manual_module_keys(manual_val))
            except Exception:
                pass
        elif isinstance(manual_val, BaseModel):
            try:
                setattr(
                    obj,
                    "manual",
                    _enrich_manuals_recursive(manual_val, _depth + 1),
                )
            except Exception:
                pass
        match_val = getattr(obj, "match", None)
        if isinstance(match_val, (dict, BaseModel)):
            _enrich_manuals_recursive(match_val, _depth + 1)
        return obj
    return obj


def _has_fastapi_param_defaults(fn: Callable[..., Any]) -> bool:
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
            mod_name = getattr(type(default), "__module__", "")
            if mod_name.startswith(("fastapi", "starlette")):
                return True
    return False


def _wrap_preserving_typed_signature(
    orig_fn: Callable[..., Any],
    transform: Callable[[Any], Any],
) -> Callable[..., Any] | None:
    try:
        orig_sig = inspect.signature(orig_fn)
        resolved_hints = typing.get_type_hints(orig_fn, include_extras=True)
    except Exception:
        return None

    typed_params = [
        param.replace(annotation=resolved_hints.get(param.name, param.annotation))
        for param in orig_sig.parameters.values()
    ]
    return_ann = resolved_hints.get("return", orig_sig.return_annotation)
    typed_sig = orig_sig.replace(
        parameters=typed_params,
        return_annotation=return_ann,
    )

    if inspect.iscoroutinefunction(orig_fn):

        @functools.wraps(orig_fn)
        async def _async_wrapped(*args: Any, **kwargs: Any) -> Any:
            res = await orig_fn(*args, **kwargs)
            return transform(res)

        if hasattr(_async_wrapped, "__wrapped__"):
            delattr(_async_wrapped, "__wrapped__")
        _async_wrapped.__signature__ = typed_sig  # type: ignore[attr-defined]
        _async_wrapped.__annotations__ = dict(resolved_hints)
        return _async_wrapped

    @functools.wraps(orig_fn)
    def _sync_wrapped(*args: Any, **kwargs: Any) -> Any:
        res = orig_fn(*args, **kwargs)
        return transform(res)

    if hasattr(_sync_wrapped, "__wrapped__"):
        delattr(_sync_wrapped, "__wrapped__")
    _sync_wrapped.__signature__ = typed_sig  # type: ignore[attr-defined]
    _sync_wrapped.__annotations__ = dict(resolved_hints)
    return _sync_wrapped


def _allow_extra_on_manual_schemas() -> None:
    manual_models: list[type[BaseModel]] = []
    all_models: list[type[BaseModel]] = []
    for obj in list(vars(schemas).values()):
        if (
            isinstance(obj, type)
            and issubclass(obj, BaseModel)
            and obj is not BaseModel
        ):
            all_models.append(obj)
            fields = getattr(obj, "model_fields", {})
            if "sections" in fields and ("edition" in fields or "title" in fields):
                manual_models.append(obj)

    if not manual_models:
        return

    for cls in manual_models:
        cls.model_config = {**cls.model_config, "extra": "allow"}  # type: ignore[assignment]
        try:
            cls.model_rebuild(force=True)
        except Exception:
            pass

    for cls in all_models:
        if cls not in manual_models:
            try:
                cls.model_rebuild(force=True)
            except Exception:
                pass


def _install_manual_section_key_normalization() -> None:
    _allow_extra_on_manual_schemas()

    wrapped_map: dict[int, tuple[Callable[..., Any], Callable[..., Any]]] = {}
    for target_mod in (puzzle_engine, rbac):
        for attr_name, attr_val in list(vars(target_mod).items()):
            if attr_name.startswith("_"):
                continue
            if not inspect.isfunction(attr_val):
                continue
            if getattr(attr_val, "_bombanana_router_manual_wrapped", False):
                continue
            base_fn = getattr(attr_val, "__wrapped__", attr_val)
            if not inspect.isfunction(base_fn):
                continue
            if getattr(base_fn, "__module__", None) != target_mod.__name__:
                continue
            if target_mod is rbac and _has_fastapi_param_defaults(base_fn):
                continue
            wrapped_fn = _wrap_preserving_typed_signature(
                base_fn,
                _enrich_manuals_recursive,
            )
            if wrapped_fn is not None:
                setattr(wrapped_fn, "_bombanana_manual_wrapped", True)
                setattr(wrapped_fn, "_bombanana_router_manual_wrapped", True)
                setattr(target_mod, attr_name, wrapped_fn)
                wrapped_map[id(attr_val)] = (attr_val, wrapped_fn)
                wrapped_map[id(base_fn)] = (base_fn, wrapped_fn)

    if wrapped_map:
        for mod_name, mod_obj in list(sys.modules.items()):
            if mod_obj is None or not mod_name.startswith("app.backend"):
                continue
            for attr_name, attr_val in list(vars(mod_obj).items()):
                if not inspect.isfunction(attr_val):
                    continue
                entry = wrapped_map.get(id(attr_val))
                if entry is not None and entry[0] is attr_val:
                    try:
                        setattr(mod_obj, attr_name, entry[1])
                    except Exception:
                        pass

    for router_obj in (lobby_router, game_router):
        for route in router_obj.routes:
            if not isinstance(route, APIRoute):
                continue
            if not (route.path == "/state" or route.path.endswith("/state")):
                continue
            if getattr(route.endpoint, "_bombanana_state_wrapped", False):
                continue

            resp_model = route.response_model
            base_endpoint = getattr(route.endpoint, "__wrapped__", route.endpoint)

            def _make_state_transform(
                bound_model: Any,
            ) -> Callable[[Any], Any]:
                def _transform_state(raw_res: Any) -> Any:
                    if isinstance(raw_res, JSONResponse):
                        try:
                            parsed = json.loads(bytes(raw_res.body).decode("utf-8"))
                            enriched = _enrich_manuals_recursive(parsed)
                            return JSONResponse(
                                content=enriched,
                                status_code=raw_res.status_code,
                            )
                        except Exception:
                            return raw_res
                    if bound_model is not None:
                        try:
                            validated = TypeAdapter(bound_model).validate_python(
                                raw_res
                            )
                            encoded = jsonable_encoder(validated)
                        except Exception:
                            encoded = jsonable_encoder(raw_res)
                        enriched = _enrich_manuals_recursive(encoded)
                        return JSONResponse(content=enriched)
                    return _enrich_manuals_recursive(raw_res)

                return _transform_state

            wrapped_ep = _wrap_preserving_typed_signature(
                base_endpoint,
                _make_state_transform(resp_model),
            )
            if wrapped_ep is not None:
                setattr(wrapped_ep, "_bombanana_state_wrapped", True)
                setattr(wrapped_ep, "_bombanana_manual_wrapped", True)
                route.endpoint = wrapped_ep
                if hasattr(route, "dependant") and route.dependant is not None:
                    route.dependant.call = wrapped_ep


_install_manual_section_key_normalization()

__all__ = [
    "game",
    "game_router",
    "lobby",
    "lobby_router",
]
