# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#      https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Tests for `A2uiTransformer` composition on `A2uiRequestProcessor` and `A2uiGenerator`."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
import json

import pytest

from a2ui.agent import (
    A2uiGenerator,
    A2uiPart,
    A2uiRequestProcessor,
    A2uiTransformer,
    CatalogConfig,
    DirectJsonFormatFactory,
    ErrorPart,
    MacroExpander,
    RawA2uiPart,
    RawResponsePart,
    RendererState,
    TextPart,
    macro,
    read_renderer_capabilities,
    to_message_dicts,
    to_message_models,
)
from a2ui.builder.v1_0 import Card, Column, Text
from a2ui.core import A2uiCatalogError, A2uiValidationError, CatalogApi
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import (
    AgentToRendererMessage,
    ProtocolVersion,
)

MACRO_CATALOG_ID = "urn:test:metrics"


@macro
def MetricTile(label: str, value: str) -> Card:
    """Renders a metric tile."""
    return Card(child=Column(children=[Text(text=label), Text(text=value)]))


class _RedactingTransformer(A2uiTransformer):
    """Replaces any occurrence of `SECRET` in text component values."""

    def __init__(self, *, fail_on_token: str | None = None) -> None:
        self._fail_on_token = fail_on_token
        self.calls: list[dict[str, str | None]] = []

    def transform_messages(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        surface_catalogs: Mapping[str, str | None] | None = None,
    ) -> list[AgentToRendererMessage]:
        self.calls.append(dict(surface_catalogs or {}))
        dicts = to_message_dicts(messages)
        for msg in dicts:
            update = msg.get("updateComponents")
            if not isinstance(update, dict):
                continue
            for comp in update.get("components", []):
                text = comp.get("text")
                if not isinstance(text, str):
                    continue
                if self._fail_on_token and self._fail_on_token in text:
                    raise A2uiValidationError("Blocked secret token in text")
                comp["text"] = text.replace("SECRET", "[REDACTED]")
        return to_message_models(dicts)


class _RecordingOrderTransformer(A2uiTransformer):
    """Records call ordering for catalog and message transforms."""

    def __init__(self, name: str, log: list[str]) -> None:
        self._name = name
        self._log = log

    def transform_catalogs(self, catalogs: Sequence[CatalogApi]) -> list[CatalogApi]:
        self._log.append(f"cat:{self._name}")
        return list(catalogs)

    def transform_messages(
        self,
        messages: Sequence[AgentToRendererMessage],
        *,
        surface_catalogs: Mapping[str, str | None] | None = None,
    ) -> list[AgentToRendererMessage]:
        del surface_catalogs
        self._log.append(f"msg:{self._name}")
        return list(messages)


class _EmptyCatalogTransformer(A2uiTransformer):

    def transform_catalogs(self, catalogs: Sequence[CatalogApi]) -> list[CatalogApi]:
        del catalogs
        return []


def _wrap_json_block(
    processor: A2uiRequestProcessor, payload: list[dict[str, object]]
) -> str:
    return processor.parser.wrap(
        [RawResponsePart(part=RawA2uiPart(a2ui_raw=json.dumps(payload)))]
    )


def test_macro_and_redactor_compose_multi_turn_sidecar_surface() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    expander = MacroExpander(
        [MetricTile],
        catalog_id=MACRO_CATALOG_ID,
        base_catalogs=[basic],
        on_error="raise",
    )
    redactor = _RedactingTransformer()
    state = RendererState([basic])
    processor = A2uiRequestProcessor(
        [basic],
        format_factory=DirectJsonFormatFactory(),
        state=state,
        transformers=[redactor, expander],
    )

    assert len(processor.inference_catalogs) == 2
    assert processor.inference_catalogs[1].catalog_id == MACRO_CATALOG_ID
    assert "MetricTile" in processor.prompt_snippet

    turn1 = _wrap_json_block(
        processor,
        [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "catalogId": MACRO_CATALOG_ID,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s1",
                    "components": [{
                        "id": "root",
                        "component": "MetricTile",
                        "label": "API Key",
                        "value": "SECRET",
                    }],
                },
            },
        ],
    )
    parts1 = processor.parse_response(turn1)
    assert len(parts1) == 1
    assert isinstance(parts1[0], A2uiPart)
    dumped1 = to_message_dicts(parts1[0].a2ui)
    texts1 = [
        c.get("text")
        for c in dumped1[1]["updateComponents"]["components"]
        if c.get("component") == "Text"
    ]
    assert texts1 == ["API Key", "[REDACTED]"]
    assert state.get_surface("s1") is not None

    # Turn 2 updates the sidecar macro surface without repeating createSurface.
    turn2 = _wrap_json_block(
        processor,
        [
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s1",
                    "components": [{
                        "id": "root",
                        "component": "MetricTile",
                        "label": "Status",
                        "value": "OK",
                    }],
                },
            },
        ],
    )
    parts2 = processor.parse_response(turn2)
    assert len(parts2) == 1
    assert isinstance(parts2[0], A2uiPart)
    dumped2 = to_message_dicts(parts2[0].a2ui)
    texts2 = [
        c.get("text")
        for c in dumped2[0]["updateComponents"]["components"]
        if c.get("component") == "Text"
    ]
    assert texts2 == ["Status", "OK"]


def test_parse_response_rolls_back_on_transformer_error() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    redactor = _RedactingTransformer(fail_on_token="BOOM")
    state = RendererState([basic])
    processor = A2uiRequestProcessor(
        [basic],
        format_factory=DirectJsonFormatFactory(),
        state=state,
        transformers=[redactor],
    )

    bad_turn = "Hello " + _wrap_json_block(
        processor,
        [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s_fail",
                    "catalogId": basic.catalog_id,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s_fail",
                    "components": [{"id": "root", "component": "Text", "text": "BOOM"}],
                },
            },
        ],
    )
    with pytest.raises(A2uiValidationError, match="Blocked secret token") as exc:
        processor.parse_response(bad_turn)

    assert state.get_surface("s_fail") is None
    assert getattr(exc.value, "partial_results") == [TextPart(text="Hello")]


def test_open_stream_transforms_and_handles_rejected_blocks() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    expander = MacroExpander(
        [MetricTile],
        catalog_id=MACRO_CATALOG_ID,
        base_catalogs=[basic],
        on_error="raise",
    )
    redactor = _RedactingTransformer(fail_on_token="BOOM")
    state = RendererState([basic])
    processor = A2uiRequestProcessor(
        [basic],
        format_factory=DirectJsonFormatFactory(),
        state=state,
        transformers=[redactor, expander],
    )

    good_block = _wrap_json_block(
        processor,
        [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s_stream",
                    "catalogId": MACRO_CATALOG_ID,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s_stream",
                    "components": [{
                        "id": "root",
                        "component": "MetricTile",
                        "label": "Token",
                        "value": "SECRET",
                    }],
                },
            },
        ],
    )
    bad_block = _wrap_json_block(
        processor,
        [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s_bad",
                    "catalogId": MACRO_CATALOG_ID,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s_bad",
                    "components": [{
                        "id": "root",
                        "component": "MetricTile",
                        "label": "Fail",
                        "value": "BOOM",
                    }],
                },
            },
        ],
    )

    # Continue mode emits ErrorPart for bad_block and preserves good_block.
    stream = processor.open_stream(after_rejected_block="continue")
    emitted = stream.feed(good_block) + stream.feed(bad_block) + stream.close()
    assert any(isinstance(p, A2uiPart) for p in emitted)
    assert any(isinstance(p, ErrorPart) for p in emitted)
    assert state.get_surface("s_stream") is not None
    assert state.get_surface("s_bad") is None

    # End mode raises on bad_block and rolls back its transport surface.
    end_state = RendererState([basic])
    end_processor = A2uiRequestProcessor(
        [basic],
        format_factory=DirectJsonFormatFactory(),
        state=end_state,
        transformers=[redactor, expander],
    )
    end_stream = end_processor.open_stream(after_rejected_block="end")
    with pytest.raises(A2uiValidationError, match="Blocked secret token"):
        end_stream.feed(bad_block)
    assert end_state.get_surface("s_bad") is None


def test_transformer_order_is_forward_for_catalogs_and_reverse_for_messages() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    log: list[str] = []
    t1 = _RecordingOrderTransformer("t1", log)
    t2 = _RecordingOrderTransformer("t2", log)

    processor = A2uiRequestProcessor(
        [basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[t1, t2],
    )
    turn = _wrap_json_block(
        processor,
        [
            {
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s_ord",
                    "catalogId": basic.catalog_id,
                },
            },
            {
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "s_ord",
                    "components": [{"id": "root", "component": "Text", "text": "Hi"}],
                },
            },
        ],
    )
    processor.parse_response(turn)
    assert log == ["cat:t1", "cat:t2", "msg:t2", "msg:t1"]


def test_empty_catalog_transformer_raises_catalog_error() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    with pytest.raises(A2uiCatalogError):
        A2uiRequestProcessor(
            [basic],
            format_factory=DirectJsonFormatFactory(),
            transformers=[_EmptyCatalogTransformer()],
        )


def test_generator_passes_transformers_to_processor() -> None:
    basic = BasicCatalog(ProtocolVersion.V1_0)
    redactor = _RedactingTransformer()
    generator = A2uiGenerator(
        [CatalogConfig(catalog=basic)],
        inference_format_factory=DirectJsonFormatFactory(),
        transformers=[redactor],
    )
    caps = read_renderer_capabilities({
        "a2uiRendererCapabilities": {"1.0": {"supportedCatalogIds": [basic.catalog_id]}}
    })
    assert caps is not None
    proc = generator.create_processor(caps)
    assert proc.transformers == (redactor,)
