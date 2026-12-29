# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Return-type sentinels and runtime validators for typed FunctionCall subclasses."""

from __future__ import annotations

import inspect
import logging
import re
import threading
from typing import Any, get_type_hints
import weakref

from pydantic import AfterValidator, BaseModel, TypeAdapter, ValidationError

logger = logging.getLogger(__name__)

# Mirrors `toSnakeCase` in dart/a2ui_cli, which names the generated parameters.
_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")
_ARG_ADAPTERS_LOCK = threading.Lock()
_ARG_ADAPTERS_CACHE: weakref.WeakKeyDictionary[
    type[Any], dict[str, TypeAdapter[Any]]
] = weakref.WeakKeyDictionary()


class ValueReturn:
    """Base sentinel for value-producing function return types."""


class StringReturn(ValueReturn):
    """Sentinel for functions returning a string."""


class NumberReturn(ValueReturn):
    """Sentinel for functions returning a number."""


class BooleanReturn(ValueReturn):
    """Sentinel for functions returning a boolean."""


class ArrayReturn(ValueReturn):
    """Sentinel for functions returning an array."""


class ObjectReturn(ValueReturn):
    """Sentinel for functions returning an object."""


class VoidReturn:
    """Sentinel for side-effect-only functions returning no value."""


def validate_function_return_type(
    allowed: frozenset[str],
    *,
    infer_return_type: str | None = None,
) -> AfterValidator:
    """Returns a Pydantic validator rejecting FunctionCall instances with incompatible return types.

    Class-level ``_declared_return_type == "any"`` (e.g. ``AnyFunctionCall``)
    is universally assignable because it omits ``returnType`` on the wire.
    Explicit ``returnType`` fields must strictly match ``allowed`` so invalid
    v0.9 wire payloads like ``{"call": "x", "returnType": "any"}`` are rejected
    on typed ``DynamicString`` / ``DynamicNumber`` / ``DynamicBoolean`` slots.
    When ``infer_return_type`` is given and an untyped v0.9 ``FunctionCall``
    has no declared or explicit return type, sets ``return_type`` on a copy
    without marking the field set (matching ``a2ui.core``'s ``ReturnType``
    inference so it stays off the wire).
    """
    expected_desc = ", ".join(sorted(allowed))

    def _validate(value: Any) -> Any:
        declared = getattr(type(value), "_declared_return_type", None)
        if declared is not None and declared != "any" and declared not in allowed:
            call_name = getattr(value, "call", type(value).__name__)
            raise ValueError(
                f"FunctionCall {call_name!r} has return type {declared!r},"
                f" expected one of: {expected_desc}."
            )
        model_fields_set = getattr(value, "model_fields_set", ())
        if "return_type" in model_fields_set:
            explicit = getattr(value, "return_type", None)
            if explicit is not None and explicit not in allowed:
                call_name = getattr(value, "call", type(value).__name__)
                raise ValueError(
                    f"FunctionCall {call_name!r} has returnType {explicit!r},"
                    f" expected one of: {expected_desc}."
                )
        elif (
            infer_return_type is not None
            and declared is None
            and hasattr(value, "return_type")
            and getattr(value, "return_type", None) != infer_return_type
        ):
            value = value.model_copy()
            object.__setattr__(value, "return_type", infer_return_type)
        return value

    return AfterValidator(_validate)


def coerce_core_model(
    cls: type[BaseModel], core_cls: type[BaseModel], data: Any
) -> Any:
    """Coerces a core schema model instance into a dict preserving typed field values."""
    if isinstance(data, core_cls) and not isinstance(data, cls):
        out: dict[str, Any] = {k: getattr(data, k) for k in data.model_fields_set}
        if data.model_extra:
            out.update(data.model_extra)
        return out
    return data


def _resolve_init_type_hints(
    owner: type[Any], init: Any, *, warn_on_error: bool
) -> tuple[dict[str, Any], bool]:
    """Resolves ``init`` type annotations, falling back to enclosing frames and closures.

    Returns ``(hints, resolved_ok)``. When forward references cannot be resolved
    yet, returns ``({}, False)`` so the caller avoids permanently caching an
    empty adapter map.
    """
    try:
        return get_type_hints(init, include_extras=True), True
    except NameError:
        localns: dict[str, Any] = {}
        frame = inspect.currentframe()
        f = frame.f_back if frame is not None else None
        try:
            scope_dicts: list[dict[str, Any]] = []
            qualname = getattr(init, "__qualname__", "")
            enclosing_names = {
                seg for seg in qualname.split(".")[:-1] if seg != "<locals>"
            }
            init_code = getattr(init, "__code__", None)
            init_filename = getattr(init_code, "co_filename", None)
            while f is not None and enclosing_names:
                if (
                    f.f_code.co_filename == init_filename
                    and f.f_code.co_name in enclosing_names
                ):
                    scope_dicts.append(f.f_locals)
                f = f.f_back
            for scope_dict in reversed(scope_dicts):
                localns.update(scope_dict)
        finally:
            del f
            del frame

        closure = getattr(init, "__closure__", None)
        code = getattr(init, "__code__", None)
        if closure and code and code.co_freevars:
            for var_name, cell in zip(code.co_freevars, closure):
                try:
                    localns[var_name] = cell.cell_contents
                except ValueError:
                    pass

        try:
            return get_type_hints(init, localns=localns, include_extras=True), True
        except Exception as err:
            if warn_on_error:
                logger.warning(
                    "Could not resolve type annotations for %s.__init__: %s",
                    owner.__qualname__,
                    err,
                )
            return {}, False
    except Exception as err:
        if warn_on_error:
            logger.warning(
                "Could not inspect type annotations for %s.__init__: %s",
                owner.__qualname__,
                err,
            )
        return {}, False


def _compiled_arg_adapters(
    cls: type[Any], *, warn_on_error: bool = True
) -> dict[str, TypeAdapter[Any]]:
    """Builds cached Pydantic ``TypeAdapter``s from a typed ``FunctionCall`` subclass's ``__init__``."""
    # A thin subclass of a generated function class inherits its ``__init__``.
    owner = next(
        (klass for klass in cls.__mro__ if "__init__" in klass.__dict__),
        None,
    )
    if owner is None:
        return {}
    with _ARG_ADAPTERS_LOCK:
        cached = _ARG_ADAPTERS_CACHE.get(owner)
    if cached is not None:
        return cached
    init = owner.__dict__["__init__"]
    adapters: dict[str, TypeAdapter[Any]] = {}
    resolved_ok = True
    if init is not BaseModel.__init__:
        hints, resolved_ok = _resolve_init_type_hints(
            owner, init, warn_on_error=warn_on_error
        )
        if hints:
            sig = inspect.signature(init)
            for param_name, param in sig.parameters.items():
                if param_name == "self" or param.kind in (
                    inspect.Parameter.VAR_POSITIONAL,
                    inspect.Parameter.VAR_KEYWORD,
                ):
                    continue
                hint = hints.get(param_name)
                if hint is None or hint is Any:
                    continue
                try:
                    adapter: TypeAdapter[Any] = TypeAdapter(hint)
                except Exception:
                    continue
                adapters[param_name] = adapter
                stripped = param_name.rstrip("_")
                if stripped and stripped not in adapters:
                    adapters[stripped] = adapter
    if not resolved_ok:
        return {}
    with _ARG_ADAPTERS_LOCK:
        return _ARG_ADAPTERS_CACHE.setdefault(owner, adapters)


def precompile_arg_adapters(cls: type[Any]) -> None:
    """Eagerly resolves argument adapters for locally-defined subclasses while enclosing frames are live."""
    if "<locals>" in cls.__qualname__ and "__init__" in cls.__dict__:
        _compiled_arg_adapters(cls, warn_on_error=False)


def _to_snake_case(name: str) -> str:
    return _CAMEL_BOUNDARY_RE.sub(r"\1_\2", name.replace("-", "_")).lower()


def validate_typed_function_args(
    instance: Any, context: dict[str, Any] | None = None
) -> Any:
    """Validates ``instance.args`` against the ``__init__`` annotations of ``type(instance)``.

    Also rejects an explicit ``returnType`` that contradicts the class's declared
    return type, and stores coerced argument values back into ``args``.

    Raises:
        ValueError: If an argument or the explicit ``returnType`` is invalid.
    """
    declared = getattr(type(instance), "_declared_return_type", None)
    if (
        declared not in (None, "any")
        and "return_type" in getattr(instance, "model_fields_set", ())
        and getattr(instance, "return_type", None) not in (None, declared)
    ):
        raise ValueError(
            f"{type(instance).__name__} returns {declared!r}, but returnType is"
            f" {instance.return_type!r}."
        )
    args = getattr(instance, "args", None)
    if not isinstance(args, dict) or not args:
        return instance
    adapters = _compiled_arg_adapters(type(instance))
    if not adapters:
        return instance
    for key, val in list(args.items()):
        adapter = adapters.get(key)
        if adapter is None:
            snake = _to_snake_case(key)
            adapter = adapters.get(snake) or adapters.get(f"{snake}_")
        if adapter is not None:
            try:
                validated = adapter.validate_python(val, context=context)
            except ValidationError as exc:
                raise ValueError(
                    f"Invalid argument {key!r} for {type(instance).__name__}: {exc}"
                ) from exc
            # Keep the validated form (coerced primitives, models for nested
            # dicts, inferred v0.9 return types) so the wire matches the check.
            if validated is not val:
                args[key] = validated
    return instance
