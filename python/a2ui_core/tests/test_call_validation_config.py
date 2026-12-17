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

"""Tests `MessageProcessor.catalogs` and a validation config for one call.

The `test_v10_call_validation_config_*` conformance cases cover the rules a
call's config sets. These tests cover what is specific to this SDK: which entry
points take the config, that it never outlives its call, and that concurrent
calls on one processor keep their own configs.
"""

from __future__ import annotations

import asyncio
import threading
from typing import Any

import pytest

from a2ui.core.basic_catalog import v1_0
from a2ui.core.catalog import Catalog, FunctionImplementation
from a2ui.core.exceptions import A2uiValidationError
from a2ui.core.processing import (
    ExecutionContext,
    InternalCreateSurfaceOp,
    MessageProcessor,
    MessageProcessorOptions,
)
from a2ui.core.validation import RELAXED_VALIDATION, STRICT_VALIDATION

BASIC = v1_0.BasicCatalog()


def _with_orphan(surface_id: str) -> list[dict[str, Any]]:
    """A createSurface whose `orphan` component is not reachable from `root`."""
    return [{
        "version": "1.0",
        "createSurface": {
            "surfaceId": surface_id,
            "catalogId": BASIC.catalog_id,
            "components": [
                {"id": "root", "component": "Text", "text": "Root"},
                {"id": "orphan", "component": "Text", "text": "Orphan"},
            ],
        },
    }]


def _strict_processor() -> MessageProcessor:
    return MessageProcessor(
        [BASIC], options=MessageProcessorOptions(validation_config=STRICT_VALIDATION)
    )


RELAXED_CALL = ExecutionContext(validation_config=RELAXED_VALIDATION)


def test_call_config_replaces_processor_config_for_that_call_only() -> None:
    processor = _strict_processor()
    processor.process_messages(_with_orphan("relaxed"), RELAXED_CALL)
    assert processor.model.get_surface("relaxed") is not None

    with pytest.raises(A2uiValidationError):
        processor.process_messages(_with_orphan("strict"))
    assert processor.validation_config is STRICT_VALIDATION


def test_call_config_applies_to_process_messages_with_errors() -> None:
    processor = _strict_processor()
    assert (
        processor.process_messages_with_errors(_with_orphan("s1"), RELAXED_CALL) == []
    )
    assert processor.process_messages_with_errors(_with_orphan("s2")) != []


def test_call_config_is_restored_when_the_call_raises() -> None:
    processor = MessageProcessor([BASIC])
    strict_call = ExecutionContext(validation_config=STRICT_VALIDATION)
    with pytest.raises(A2uiValidationError):
        processor.process_messages(_with_orphan("s1"), strict_call)
    processor.process_messages(_with_orphan("s2"))
    assert processor.model.get_surface("s2") is not None


@pytest.mark.asyncio
async def test_call_config_applies_to_process_messages_async() -> None:
    processor = _strict_processor()
    await processor.process_messages_async(_with_orphan("s1"), RELAXED_CALL)
    assert processor.model.get_surface("s1") is not None
    with pytest.raises(A2uiValidationError):
        await processor.process_messages_async(_with_orphan("s2"))


@pytest.mark.asyncio
async def test_concurrent_calls_keep_their_own_configs() -> None:
    started = threading.Event()
    release = threading.Event()

    async def slow_fn(_args: dict[str, Any], _ctx: Any = None, _sig: Any = None) -> str:
        started.set()
        await asyncio.to_thread(release.wait, 2.0)
        return "ok"

    rpc_cat = Catalog(
        catalog_id=BASIC.catalog_id,
        protocol_version="1.0",
        components=list(BASIC.components.values()),
        functions=[
            *BASIC.functions.values(),
            FunctionImplementation(
                name="slow",
                return_type="string",
                schema={"type": "object", "properties": {}},
                execute=slow_fn,
                allowed_callers="rendererOrAgent",
            ),
        ],
    )
    processor = MessageProcessor(
        [rpc_cat],
        options=MessageProcessorOptions(
            validation_config=STRICT_VALIDATION,
            outbound_listener=lambda _msg: None,
        ),
    )
    relaxed_batch = [
        {
            "version": "1.0",
            "callRendererFunction": {
                "functionCallId": "c1",
                "callFunction": {
                    "@call": "slow",
                    "catalogId": BASIC.catalog_id,
                    "args": {},
                },
            },
        },
        *_with_orphan("relaxed_after_await"),
    ]

    relaxed_task = asyncio.create_task(
        processor.process_messages_async(relaxed_batch, RELAXED_CALL)
    )
    try:
        for _ in range(200):
            if started.is_set() or relaxed_task.done():
                break
            await asyncio.sleep(0.01)
        if not started.is_set():
            await relaxed_task
            pytest.fail("slow_fn was not entered")
        with pytest.raises(A2uiValidationError):
            await processor.process_messages_async(_with_orphan("strict_while_waiting"))
    finally:
        release.set()
    await relaxed_task
    assert processor.model.get_surface("relaxed_after_await") is not None


def test_nested_call_without_context_uses_processor_config() -> None:
    processor = _strict_processor()
    inner_error: list[Exception] = []

    def on_surface_created(surface: Any) -> None:
        if surface.id == "outer":
            try:
                processor.process_messages(_with_orphan("inner"))
            except A2uiValidationError as err:
                inner_error.append(err)

    processor.model.on_surface_created.subscribe(on_surface_created)
    processor.process_messages(
        [{
            "version": "1.0",
            "createSurface": {"surfaceId": "outer", "catalogId": BASIC.catalog_id},
        }],
        RELAXED_CALL,
    )
    assert len(inner_error) == 1
    assert processor.model.get_surface("inner") is None


def test_call_config_applies_to_process_operation() -> None:
    processor = _strict_processor()
    op = InternalCreateSurfaceOp(
        surface_id="s1",
        catalog_id=BASIC.catalog_id,
        components=[{"id": "stray", "component": "Text", "text": "Hi"}],
        version="1.0",
    )
    processor.process_operation(op, RELAXED_CALL)
    assert processor.model.get_surface("s1") is not None
    with pytest.raises(A2uiValidationError):
        processor.process_operation(
            InternalCreateSurfaceOp(
                surface_id="s2",
                catalog_id=BASIC.catalog_id,
                components=[{"id": "stray", "component": "Text", "text": "Hi"}],
                version="1.0",
            )
        )


@pytest.mark.asyncio
async def test_call_config_applies_to_process_operation_async() -> None:
    processor = _strict_processor()
    op = InternalCreateSurfaceOp(
        surface_id="s1",
        catalog_id=BASIC.catalog_id,
        components=[{"id": "stray", "component": "Text", "text": "Hi"}],
        version="1.0",
    )
    await processor.process_operation_async(op, RELAXED_CALL)
    assert processor.model.get_surface("s1") is not None
    with pytest.raises(A2uiValidationError):
        await processor.process_operation_async(
            InternalCreateSurfaceOp(
                surface_id="s2",
                catalog_id=BASIC.catalog_id,
                components=[{"id": "stray", "component": "Text", "text": "Hi"}],
                version="1.0",
            )
        )


def test_catalogs_lists_added_catalogs_in_priority_order() -> None:
    extra = Catalog(catalog_id="extra", protocol_version="1.0")
    processor = MessageProcessor([BASIC])
    processor.add_catalog(extra)
    assert [c.catalog_id for c in processor.catalogs] == [BASIC.catalog_id, "extra"]


def test_changing_catalogs_does_not_change_the_processor() -> None:
    processor = MessageProcessor([BASIC])
    processor.catalogs.append(Catalog(catalog_id="extra", protocol_version="1.0"))
    assert [c.catalog_id for c in processor.catalogs] == [BASIC.catalog_id]
    with pytest.raises(AttributeError):
        processor.catalogs = []  # type: ignore[misc]
    assert not hasattr(processor.rpc.catalogs, "append")
