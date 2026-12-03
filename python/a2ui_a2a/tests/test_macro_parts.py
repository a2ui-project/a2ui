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

"""Tests for A2A part conversion, streaming, and AgentCard advertisement with macros."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any, Literal

import pytest

from a2ui.a2a import (
    get_a2ui_agent_extension,
    get_a2ui_data,
    get_a2ui_datapart,
    get_a2ui_messages,
    parse_content_to_parts,
    process_content_to_parts,
    stream_response_to_parts,
)
from a2ui.builder import v1_0 as builder_v1_0
from a2ui.catalog_transformers import (
    ComponentPruningTransformer,
    FunctionPruningTransformer,
)
from a2ui.core import (
    A2uiCatalogError,
    A2uiParseError,
    A2uiValidationError,
    Catalog,
    MessageProcessor,
    MessageProcessorOptions,
    RELAXED_VALIDATION,
    STRICT_VALIDATION,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion, v1_0 as schema_v1_0
from a2ui.processor import A2uiGenerator, A2uiRequestProcessor, CatalogConfig
from a2ui.transformers.macros import MacroExpander, macro
from a2ui.utils import RendererState


_MUSIC_CATALOG_ID = "https://example.com/catalogs/music/v1/catalog.json"


def _make_music_catalog() -> Catalog:
    return Catalog.from_json(
        {
            "catalogId": _MUSIC_CATALOG_ID,
            "protocolVersion": "1.0",
            "components": {
                "VinylCover": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "VinylCover"},
                        "album": {"type": "string"},
                    },
                    "required": ["component", "album"],
                    "additionalProperties": False,
                },
            },
            "functions": {},
        },
        protocol_version=ProtocolVersion.V1_0,
    )


class _VinylCover(builder_v1_0.ComponentBuilderNode, catalog_id=_MUSIC_CATALOG_ID):
    component: Literal["VinylCover"] = "VinylCover"
    album: str


def _part_text(part: Any) -> str | None:
    if hasattr(part, "root"):
        return getattr(part.root, "text", None)
    return getattr(part, "text", None) or None


def _all_components(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        comp
        for msg in messages
        for body in msg.values()
        if isinstance(body, dict)
        for comp in body.get("components", [])
    ]


async def _tokens(chunks: list[str]) -> AsyncIterator[str]:
    for chunk in chunks:
        yield chunk


@pytest.mark.asyncio
async def test_parse_content_to_parts_sync_pruning_and_async_macro_lowering():
    """CatalogConfig pruning stays sync in parse_content_to_parts; processor pipelines raise RuntimeError and run via process_content_to_parts."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    # 1. CatalogConfig pruning (pipeline is None) works synchronously in parse_content_to_parts
    sync_pruned_proc = A2uiRequestProcessor(
        catalogs=[
            CatalogConfig(
                basic,
                transformers=[ComponentPruningTransformer(["Column", "Text"])],
            ).transformed_catalog
        ],
    )
    assert sync_pruned_proc.pipeline is None
    pruned_parts = parse_content_to_parts(
        '<a2ui>\nsurface("s0")\nroot = Column([Text("Allowed")])\n</a2ui>',
        sync_pruned_proc,
    )
    pruned_msgs = get_a2ui_messages(pruned_parts)
    assert len(pruned_msgs) >= 1
    assert any(
        c.get("component") == "Text" and c.get("text") == "Allowed"
        for c in _all_components(pruned_msgs)
    )
    rejected_parts = parse_content_to_parts(
        '<a2ui>\nsurface("s0b")\nroot = Card(Text("Pruned"))\n</a2ui>',
        sync_pruned_proc,
        fallback_text="Card is hidden.",
    )
    assert len(rejected_parts) == 1
    assert get_a2ui_data(rejected_parts[0]) is None
    assert _part_text(rejected_parts[0]) == "Card is hidden."

    # 1b. Processor-level catalog-only pipeline raises RuntimeError on sync parse_content_to_parts,
    # and succeeds via process_content_to_parts.
    pruned_proc = A2uiRequestProcessor(
        catalogs=[basic],
        transformers=[ComponentPruningTransformer(["Column", "Text"])],
    )
    with pytest.raises(RuntimeError, match="process_content_to_parts"):
        parse_content_to_parts(
            '<a2ui>\nsurface("s0c")\nroot = Column([Text("Async")])\n</a2ui>',
            pruned_proc,
        )
    async_pruned_parts = await process_content_to_parts(
        '<a2ui>\nsurface("s0c")\nroot = Column([Text("Async")])\n</a2ui>',
        pruned_proc,
    )
    assert any(
        c.get("component") == "Text" and c.get("text") == "Async"
        for c in _all_components(get_a2ui_messages(async_pruned_parts))
    )

    @macro
    def AlbumCard(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    proc = A2uiRequestProcessor(
        catalogs=[basic, music],
        transformers=[
            ComponentPruningTransformer([]),
            FunctionPruningTransformer([]),
            MacroExpander([AlbumCard]),
        ],
    )
    content = (
        'Here is your album:\n<a2ui>\nsurface("s1")\nroot = AlbumCard("Kind of'
        ' Blue")\n</a2ui>'
    )
    # 2. Sync parse_content_to_parts fails loudly when a processor pipeline is configured
    with pytest.raises(RuntimeError, match="process_content_to_parts"):
        parse_content_to_parts(content, proc)

    # 3. Async process_content_to_parts lowers macros cleanly in exclusive hiding mode (supports parser= kwarg)
    parts = await process_content_to_parts(content, parser=proc)
    assert _part_text(parts[0]) == "Here is your album:"
    messages = get_a2ui_messages(parts)
    assert len(messages) >= 1
    comps = _all_components(messages)
    assert not any(c.get("component") == "AlbumCard" for c in comps)
    assert any(c.get("component") == "Card" for c in comps)
    assert any(
        c.get("component") == "VinylCover" and c.get("album") == "Kind of Blue"
        for c in comps
    )
    mp = MessageProcessor(
        [basic, music],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(messages)

    # 4. process_content_to_parts also accepts a raw Parser for API symmetry
    raw_parts = await process_content_to_parts(
        '<a2ui>\nsurface("s_raw")\nroot = Text("Direct")\n</a2ui>',
        parser=pruned_proc.parser,
    )
    assert any(
        c.get("component") == "Text" and c.get("text") == "Direct"
        for c in _all_components(get_a2ui_messages(raw_parts))
    )


@pytest.mark.asyncio
async def test_process_content_to_parts_and_async_stream_response_to_parts(caplog):
    """process_content_to_parts and stream_response_to_parts support async def macros, canvas state, version tagging, log redaction, and error paths."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    async def AsyncBadge(label: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        if label == "SECRET_BOOM":
            raise ValueError("rejected secret label SECRET_BOOM")
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        transformers=[MacroExpander([AsyncBadge])],
    )

    # 1. process_content_to_parts succeeds for valid async macro and preserves prose + lowered props
    parts = await process_content_to_parts(
        'Intro <a2ui>\nsurface("s1")\nroot = AsyncBadge("Ready")\n</a2ui>',
        proc,
    )
    assert _part_text(parts[0]) == "Intro"
    messages = get_a2ui_messages(parts)
    assert len(messages) >= 1
    comps = _all_components(messages)
    assert any(c.get("component") == "Card" for c in comps)
    assert any(c.get("component") == "Text" and c.get("text") == "Ready" for c in comps)
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(messages)

    # 2. process_content_to_parts falls back cleanly and redacts error text at WARNING level
    with caplog.at_level("WARNING"):
        fallback_parts = await process_content_to_parts(
            '<a2ui>\nsurface("s2")\nroot = AsyncBadge("SECRET_BOOM")\n</a2ui>',
            proc,
            fallback_text="Could not render badge.",
        )
    assert len(fallback_parts) == 1
    assert get_a2ui_data(fallback_parts[0]) is None
    assert _part_text(fallback_parts[0]) == "Could not render badge."
    assert "Failed to parse A2UI response" in caplog.text
    assert "SECRET_BOOM" not in caplog.text

    # 3. Caller-misuse errors propagate before try/except (TypeError on bad parser, A2uiCatalogError on mismatched state)
    with pytest.raises(TypeError, match="A2uiRequestProcessor or Parser"):
        parse_content_to_parts("hello", "not-a-parser")  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="A2uiRequestProcessor or Parser"):
        await process_content_to_parts("hello", "not-a-parser")  # type: ignore[arg-type]

    wrong_state = RendererState([music])
    with pytest.raises(A2uiCatalogError, match="does not match"):
        await process_content_to_parts("hello", proc, state=wrong_state)
    plain_proc = A2uiRequestProcessor(catalogs=[basic])
    with pytest.raises(A2uiCatalogError, match="does not match"):
        parse_content_to_parts("hello", plain_proc, state=wrong_state)

    # 4. Canvas RendererState multi-turn update + rollback on macro failure + version= override
    state = proc.create_state()
    turn1_parts = await process_content_to_parts(
        '<a2ui>\nsurface("canvas")\nbadge = AsyncBadge("Turn1")\nroot ='
        " Column([badge])\n</a2ui>",
        proc,
        version="0.9",
        state=state,
    )
    assert "canvas" in state.surface_ids
    a2ui_dp = next(dp for p in turn1_parts if (dp := get_a2ui_datapart(p)) is not None)
    assert a2ui_dp.metadata is not None
    assert a2ui_dp.metadata["mimeType"] == "application/json+a2ui"

    # Turn 2 fails macro -> falls back and leaves "canvas" untouched
    failed_turn = await process_content_to_parts(
        '<a2ui>\nsurface("canvas")\nbadge = AsyncBadge("SECRET_BOOM")\n</a2ui>',
        proc,
        fallback_text="Kept previous.",
        state=state,
    )
    assert [_part_text(p) for p in failed_turn] == ["Kept previous."]
    assert "canvas" in state.surface_ids

    # Turn 3 updates existing "canvas" surface cleanly
    turn3_parts = await process_content_to_parts(
        '<a2ui>\nsurface("canvas")\nbadge = AsyncBadge("Turn3")\n</a2ui>',
        proc,
        state=state,
    )
    turn3_msgs = get_a2ui_messages(turn3_parts)
    assert any(
        c.get("component") == "Text" and c.get("text") == "Turn3"
        for c in _all_components(turn3_msgs)
    )

    # 5. stream_response_to_parts supports AsyncResponseStream + version= forwarding
    streamed_parts = [
        part
        async for part in stream_response_to_parts(
            proc.create_stream(),
            _tokens([
                "Streaming: ",
                '<a2ui>\nsurface("s3")\n',
                'root = AsyncBadge("Streamed")\n',
                "</a2ui>",
            ]),
            version="1.0",
        )
    ]
    assert _part_text(streamed_parts[0]) == "Streaming:"
    streamed_msgs = get_a2ui_messages(streamed_parts)
    assert streamed_msgs
    assert any(
        c.get("component") == "Text" and c.get("text") == "Streamed"
        for c in _all_components(streamed_msgs)
    )
    stream_dp = next(
        dp for p in streamed_parts if (dp := get_a2ui_datapart(p)) is not None
    )
    assert stream_dp.metadata is not None
    assert stream_dp.metadata["mimeType"] == "application/a2ui+json"
    mp_stream = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=RELAXED_VALIDATION),
    )
    mp_stream.process_messages(streamed_msgs)
    surface = mp_stream.model.get_surface("s3")
    assert surface is not None
    surface.components_model.validate_components_update([], config=STRICT_VALIDATION)

    # 6. stream_response_to_parts with SyncToAsyncResponseStream (pipeline-free create_stream())
    sync_async_parts = [
        part
        async for part in stream_response_to_parts(
            plain_proc.create_stream(),
            _tokens(['<a2ui>\nsurface("s_plain")\nroot = Text("Plain")\n</a2ui>']),
        )
    ]
    assert any(
        c.get("component") == "Text" and c.get("text") == "Plain"
        for c in _all_components(get_a2ui_messages(sync_async_parts))
    )

    # 7. AsyncResponseStream error paths: failing macro, unclosed block, mid-stream token_stream error
    with pytest.raises(A2uiValidationError, match="SECRET_BOOM"):
        [
            p
            async for p in stream_response_to_parts(
                proc.create_stream(),
                _tokens([
                    '<a2ui>\nsurface("s_err")\nroot ='
                    ' AsyncBadge("SECRET_BOOM")\n</a2ui>'
                ]),
            )
        ]

    with pytest.raises(A2uiParseError):
        [
            p
            async for p in stream_response_to_parts(
                proc.create_stream(),
                _tokens(['<a2ui>\nsurface("s_unclosed")\nroot = AsyncBadge("Hi")']),
            )
        ]

    async def _failing_tokens() -> AsyncIterator[str]:
        yield '<a2ui>\nsurface("s_mid")\n'
        raise ConnectionError("stream interrupted")

    with pytest.raises(ConnectionError, match="stream interrupted"):
        [
            p
            async for p in stream_response_to_parts(
                proc.create_stream(), _failing_tokens()
            )
        ]


def test_agent_card_extension_advertises_only_transport_catalogs():
    """AgentCard A2UI extension built from A2uiGenerator.catalogs never leaks synthetic macro catalog IDs."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    def AlbumCard(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        transformers=[MacroExpander([AlbumCard])],
    )
    advertised_ids = [cfg.transformed_catalog.catalog_id for cfg in generator.catalogs]
    ext = get_a2ui_agent_extension(
        version=ProtocolVersion.V1_0,
        supported_catalog_ids=advertised_ids,
    )
    assert ext.params is not None
    assert ext.params["supportedCatalogIds"] == [
        basic.catalog_id,
        music.catalog_id,
    ]
    assert "macros" not in ext.params["supportedCatalogIds"]

    # Negotiating with those exact advertised IDs succeeds and attaches macros only to inference_catalogs
    caps = schema_v1_0.A2uiRendererCapabilities(
        v1_0=schema_v1_0.V10Capabilities(
            supported_catalog_ids=ext.params["supportedCatalogIds"]
        )
    )
    proc = generator.create_processor(caps)
    assert [c.catalog_id for c in proc.active_catalogs] == [
        basic.catalog_id,
        music.catalog_id,
    ]
    assert "macros" in [c.catalog_id for c in proc.inference_catalogs]
