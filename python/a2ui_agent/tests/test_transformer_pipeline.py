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

"""Tests for #2865 TransformerPipeline, A2uiGenerator/A2uiRequestProcessor integration, and macro-safe streaming."""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
import json
from typing import Any, Literal

import pytest

from a2ui.builder import v0_9 as builder_v0_9
from a2ui.builder import v1_0 as builder_v1_0
from a2ui.catalog_transformers import (
    CatalogMessageTransformer,
    ComponentPruningTransformer,
    FunctionPruningTransformer,
    MessageTransformer,
    TransformerPipeline,
)
from a2ui.core import (
    A2uiCatalogError,
    A2uiError,
    A2uiValidationError,
    Catalog,
    MessageProcessor,
    MessageProcessorOptions,
    RELAXED_VALIDATION,
    STRICT_VALIDATION,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import (
    A2uiRendererCapabilities,
    AgentToRendererMessage,
    ProtocolVersion,
    v1_0 as schema_v1_0,
)
from a2ui.inference_formats import (
    AtomFormatFactory,
    DirectJsonFormatFactory,
    ElementalFormatFactory,
    ExpressFormatFactory,
)
from a2ui.parser import (
    A2uiPart,
    ErrorPart,
    TextPart,
    to_message_dicts,
    to_message_models,
)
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
            "functions": {
                "playTrack": {
                    "type": "object",
                    "returnType": "void",
                    "properties": {
                        "@call": {"const": "playTrack"},
                        "args": {
                            "type": "object",
                            "properties": {"trackId": {"type": "string"}},
                            "required": ["trackId"],
                            "additionalProperties": False,
                        },
                    },
                    "required": ["@call", "args"],
                    "additionalProperties": False,
                },
            },
        },
        protocol_version=ProtocolVersion.V1_0,
    )


class _VinylCover(builder_v1_0.ComponentBuilderNode, catalog_id=_MUSIC_CATALOG_ID):
    component: Literal["VinylCover"] = "VinylCover"
    album: str


def _v10_caps(*catalog_ids: str) -> A2uiRendererCapabilities:
    return schema_v1_0.A2uiRendererCapabilities(
        v1_0=schema_v1_0.V10Capabilities(supported_catalog_ids=list(catalog_ids))
    )


def test_pruning_transformers_support_catalog_id_filter():
    """ComponentPruningTransformer and FunctionPruningTransformer honor catalog_id filtering."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    comp_pruner = ComponentPruningTransformer(
        ["Column", "Text"], catalog_id=basic.catalog_id
    )
    fn_pruner = FunctionPruningTransformer([], catalog_id=music.catalog_id)

    pipeline = TransformerPipeline([comp_pruner, fn_pruner])
    transformed = pipeline.transform_catalogs([basic, music])

    assert set(transformed[0].components) == {"Column", "Text"}
    assert set(transformed[0].functions) == set(basic.functions)
    assert set(transformed[1].components) == {"VinylCover"}
    assert set(transformed[1].functions) == set()


@pytest.mark.asyncio
async def test_transformer_pipeline_ordering_and_validation():
    """Pipeline runs catalog transforms forward, to_transport reverse, and to_inference forward."""
    events: list[str] = []

    class _TagTransformer(MessageTransformer):

        def __init__(self, tag: str) -> None:
            self.tag = tag

        async def transform_to_transport(
            self,
            messages: Sequence[AgentToRendererMessage],
        ) -> list[AgentToRendererMessage]:
            events.append(f"to_transport:{self.tag}")
            return list(messages)

        async def transform_to_inference(
            self, messages: Sequence[AgentToRendererMessage]
        ) -> list[AgentToRendererMessage]:
            events.append(f"to_inference:{self.tag}")
            return list(messages)

    p = TransformerPipeline([
        TransformerPipeline([_TagTransformer("first")]),
        _TagTransformer("second"),
    ])
    assert p.has_message_transforms is True
    await p.transform_to_transport([])
    await p.transform_to_inference([])
    assert events == [
        "to_transport:second",
        "to_transport:first",
        "to_inference:first",
        "to_inference:second",
    ]

    # Default MessageTransformer methods are async identity pass-throughs.
    identity = MessageTransformer()
    assert await identity.transform_to_transport([]) == []
    assert await identity.transform_to_inference([]) == []

    with pytest.raises(TypeError, match="CatalogTransformer or MessageTransformer"):
        TransformerPipeline(["not-a-transformer"])  # type: ignore[list-item]


@pytest.mark.asyncio
async def test_catalog_only_pruning_sync_via_catalog_config_and_async_via_pipeline():
    """CatalogConfig pruning stays synchronous; processor-level pipelines require process_response()/create_stream()."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    # 1. Existing CatalogConfig pruning keeps processor.pipeline is None and stays synchronous.
    sync_proc = A2uiGenerator(
        catalogs=[
            CatalogConfig(
                basic,
                transformers=[ComponentPruningTransformer(["Column", "Text"])],
            )
        ],
        inference_format_factory=ExpressFormatFactory(),
    ).create_processor(_v10_caps(basic.catalog_id))
    assert sync_proc.pipeline is None

    sync_parts = sync_proc.parse_response(
        '<a2ui>\nsurface("s0")\nroot = Column([Text("Sync")])\n</a2ui>'
    )
    assert any(isinstance(p, A2uiPart) for p in sync_parts)
    sync_stream = sync_proc.open_stream()
    sync_stream_parts = (
        sync_stream.feed(
            '<a2ui>\nsurface("s0b")\nroot = Column([Text("SyncStream")])\n</a2ui>'
        )
        + sync_stream.close()
    )
    assert any(isinstance(p, A2uiPart) for p in sync_stream_parts)
    with pytest.raises(A2uiValidationError):
        sync_proc.parse_response(
            '<a2ui>\nsurface("s0c")\nroot = Card(Text("Denied"))\n</a2ui>'
        )

    # 2. Processor-level catalog-only pipeline raises RuntimeError on sync methods and runs async.
    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[ComponentPruningTransformer(["Column", "Text"])],
    )
    assert proc.pipeline is not None
    assert proc.pipeline.has_message_transforms is False

    with pytest.raises(RuntimeError, match="process_response"):
        proc.parse_response(
            '<a2ui>\nsurface("s1")\nroot = Column([Text("Hello")])\n</a2ui>'
        )
    with pytest.raises(RuntimeError, match="create_stream"):
        proc.open_stream()

    parts = await proc.process_response(
        '<a2ui>\nsurface("s1")\nroot = Column([Text("Hello")])\n</a2ui>'
    )
    assert any(isinstance(p, A2uiPart) for p in parts)

    stream = proc.create_stream()
    stream_parts = (
        await stream.feed(
            '<a2ui>\nsurface("s2")\nroot = Column([Text("World")])\n</a2ui>'
        )
        + await stream.close()
    )
    assert any(isinstance(p, A2uiPart) for p in stream_parts)

    # Pruned components (Card) are still rejected via process_response().
    with pytest.raises(A2uiValidationError):
        await proc.process_response(
            '<a2ui>\nsurface("s3")\nroot = Card(Text("Denied"))\n</a2ui>'
        )


@pytest.mark.asyncio
async def test_pruning_before_macro_expander_preserves_transport_stamping():
    """Hiding a catalog's raw primitives before MacroExpander still allows macros to emit and stamp them."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    def AlbumCard(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        transformers=[
            ComponentPruningTransformer(
                ["Column", "Row", "Text"], catalog_id=basic.catalog_id
            ),
            ComponentPruningTransformer([], catalog_id=music.catalog_id),
            MacroExpander([AlbumCard]),
        ],
    )
    proc = generator.create_processor(_v10_caps(basic.catalog_id, music.catalog_id))
    assert [c.catalog_id for c in proc.active_catalogs] == [
        basic.catalog_id,
        music.catalog_id,
    ]
    assert set(proc.inference_catalogs[0].components) == {"Column", "Row", "Text"}
    assert set(proc.inference_catalogs[1].components) == set()
    assert "AlbumCard" in proc.inference_catalogs[2].components

    # LLM cannot emit raw VinylCover (hidden from inference catalogs).
    with pytest.raises(A2uiValidationError):
        await proc.process_response(
            '<a2ui>\nsurface("s1")\nroot = VinylCover("Kind of Blue")\n</a2ui>'
        )

    # LLM CAN emit AlbumCard, which lowers to Card (basic) + VinylCover (music).
    parts = await proc.process_response(
        '<a2ui>\nsurface("s1")\nroot = Column([AlbumCard("Kind of Blue")])\n</a2ui>'
    )
    a2ui_parts = [p for p in parts if isinstance(p, A2uiPart)]
    assert len(a2ui_parts) == 1
    mp = MessageProcessor(
        [basic, music],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(to_message_dicts(a2ui_parts[0].a2ui))


@pytest.mark.asyncio
async def test_shared_generator_concurrent_sessions_do_not_mutate_macro_expander():
    """Binding one shared MacroExpander across sessions with different catalogs never leaks state."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    def TitleBadge(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    shared_expander = MacroExpander([TitleBadge])
    assert isinstance(shared_expander, CatalogMessageTransformer)

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        transformers=[shared_expander],
    )
    proc_basic_only = generator.create_processor(_v10_caps(basic.catalog_id))
    proc_both = generator.create_processor(
        _v10_caps(basic.catalog_id, music.catalog_id)
    )

    assert len(proc_basic_only.active_catalogs) == 1
    assert len(proc_both.active_catalogs) == 2

    # Parsing on proc_basic_only still lowers cleanly even after proc_both bound.
    parts_basic = await proc_basic_only.process_response(
        '<a2ui>\nsurface("main")\nroot = TitleBadge("Solo")\n</a2ui>'
    )
    parts_both = await proc_both.process_response(
        '<a2ui>\nsurface("main")\nroot = Column([TitleBadge("Duo"),'
        ' VinylCover("Blue")])\n</a2ui>'
    )
    assert isinstance(parts_basic[0], A2uiPart)
    assert isinstance(parts_both[0], A2uiPart)

    # Shared expander stays completely stateless across sessions.
    assert proc_basic_only.pipeline is not None
    assert proc_both.pipeline is not None
    assert proc_basic_only.pipeline.transformers == (shared_expander,)
    assert proc_both.pipeline.transformers == (shared_expander,)


def test_generator_transformer_factory_and_mutual_exclusion():
    """A2uiGenerator supports transformer_factory and rejects passing both transformers and transformer_factory."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    def MusicTile(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=title))

    @macro
    def PlainTile(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    with pytest.raises(ValueError, match="not both"):
        A2uiGenerator(
            catalogs=[CatalogConfig(basic)],
            transformers=[MacroExpander([PlainTile])],
            transformer_factory=lambda _cats: [MacroExpander([PlainTile])],
        )

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic), CatalogConfig(music)],
        transformer_factory=lambda cats: (
            [MacroExpander([MusicTile])]
            if any(c.catalog_id == _MUSIC_CATALOG_ID for c in cats)
            else [MacroExpander([PlainTile])]
        ),
    )

    proc_plain = generator.create_processor(_v10_caps(basic.catalog_id))
    proc_music = generator.create_processor(
        _v10_caps(basic.catalog_id, music.catalog_id)
    )
    assert "PlainTile" in proc_plain.prompt_snippet
    assert "MusicTile" not in proc_plain.prompt_snippet
    assert "MusicTile" in proc_music.prompt_snippet
    assert "PlainTile" not in proc_music.prompt_snippet


@pytest.mark.asyncio
async def test_multi_turn_canvas_state_and_transactional_rollback():
    """Fresh per-turn processors sharing a RendererState preserve inference surface defaults and roll back on failure."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def CheckedBadge(label: str) -> builder_v1_0.Card:
        if label == "BOOM":
            raise ValueError("boom")
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    generator = A2uiGenerator(
        catalogs=[CatalogConfig(basic)],
        transformers=[MacroExpander([CheckedBadge])],
    )
    caps = _v10_caps(basic.catalog_id)
    canvas_state = generator.create_processor(caps).create_state()

    # Turn 1: create surface "s1" via fresh processor
    proc1 = generator.create_processor(caps, state=canvas_state)
    assert proc1.accepts_state(canvas_state)
    turn1 = await proc1.process_response(
        '<a2ui>\nsurface("s1")\nroot = CheckedBadge("Initial")\n</a2ui>'
    )
    assert isinstance(turn1[0], A2uiPart)
    assert "s1" in canvas_state.surface_ids

    # Turn 2: fresh processor updates existing surface "s1" via DirectJSON updateComponents
    proc2 = generator.create_processor(
        caps,
        inference_format_factory=DirectJsonFormatFactory(),
        state=canvas_state,
    )
    turn2_payload = json.dumps([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{
                "id": "root",
                "component": "CheckedBadge",
                "@catalogId": "https://a2ui.org/catalogs/macros",
                "label": "Updated",
            }],
        },
    }])
    turn2 = await proc2.process_response(f"<a2ui-json>\n{turn2_payload}\n</a2ui-json>")
    assert isinstance(turn2[0], A2uiPart)

    # Turn 3: failing macro expansion rolls back transport state cleanly
    proc3 = generator.create_processor(caps, state=canvas_state)
    with pytest.raises(A2uiValidationError, match="boom"):
        await proc3.process_response(
            '<a2ui>\nsurface("s2")\nroot = CheckedBadge("BOOM")\n</a2ui>'
        )
    assert "s2" not in canvas_state.surface_ids
    assert "s1" in canvas_state.surface_ids


@pytest.mark.asyncio
async def test_process_response_with_async_macro_and_all_four_formats():
    """Sync and async macros work through A2uiRequestProcessor across Express, DirectJson, Elemental, and Atom."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    async def AsyncGreeting(name: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        return builder_v1_0.Card(child=builder_v1_0.Text(text=f"Hello, {name}!"))

    @macro
    def SyncGreeting(name: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=f"Hi, {name}!"))

    # Async macro via process_response in Express + Direct JSON
    proc_express = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([AsyncGreeting])],
    )
    parts = await proc_express.process_response(
        '<a2ui>\nsurface("main")\nroot = AsyncGreeting("Ada")\n</a2ui>'
    )
    assert isinstance(parts[0], A2uiPart)
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(to_message_dicts(parts[0].a2ui))

    # Sync parse_response and open_stream fail loudly whenever message transformers are configured
    with pytest.raises(RuntimeError, match="process_response"):
        proc_express.parse_response(
            '<a2ui>\nsurface("main")\nroot = AsyncGreeting("Ada")\n</a2ui>'
        )
    with pytest.raises(RuntimeError, match="create_stream"):
        proc_express.open_stream()

    # Sync def macro also requires process_response / create_stream because MessageTransformer is async-only
    proc_sync_macro = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([SyncGreeting])],
    )
    with pytest.raises(RuntimeError, match="process_response"):
        proc_sync_macro.parse_response(
            '<a2ui>\nsurface("main")\nroot = SyncGreeting("Ada")\n</a2ui>'
        )
    sync_parts = await proc_sync_macro.process_response(
        '<a2ui>\nsurface("main")\nroot = SyncGreeting("Ada")\n</a2ui>'
    )
    assert isinstance(sync_parts[0], A2uiPart)

    # Stateless assume_unknown_surfaces=True accepts updateComponents without createSurface
    proc_dj = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[MacroExpander([AsyncGreeting])],
    )
    update_only = json.dumps([{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "existing_surface",
            "components": [{
                "id": "root",
                "component": "AsyncGreeting",
                "@catalogId": "https://a2ui.org/catalogs/macros",
                "name": "Grace",
            }],
        },
    }])
    stateless_parts = await proc_dj.process_response(
        update_only, wrapped=False, assume_unknown_surfaces=True
    )
    assert isinstance(stateless_parts[0], A2uiPart)

    # Elemental & Atom formats also work end-to-end with macros via process_response
    proc_elem = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ElementalFormatFactory(),
        transformers=[MacroExpander([SyncGreeting])],
    )
    assert "SyncGreeting" in proc_elem.prompt_snippet
    elem_parts = await proc_elem.process_response(
        '<a2ui><body id="e1"><ui-sync-greeting id="root" name="Ada" /></body></a2ui>'
    )
    assert any(
        isinstance(p, A2uiPart)
        and any(
            c.get("component") == "Text" and c.get("text") == "Hi, Ada!"
            for m in to_message_dicts(p.a2ui)
            for c in m.get("createSurface", {}).get("components", []) + m.get(
                "updateComponents", {}
            ).get("components", [])
        )
        for p in elem_parts
    )

    proc_atom = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=AtomFormatFactory(),
        transformers=[MacroExpander([SyncGreeting])],
    )
    assert "SyncGreeting" in proc_atom.prompt_snippet
    atom_parts = await proc_atom.process_response(
        '<a2ui>(surface "a1")\n(SyncGreeting :name "Linus")</a2ui>'
    )
    assert any(
        isinstance(p, A2uiPart)
        and any(
            c.get("component") == "Text" and c.get("text") == "Hi, Linus!"
            for m in to_message_dicts(p.a2ui)
            for c in m.get("createSurface", {}).get("components", []) + m.get(
                "updateComponents", {}
            ).get("components", [])
        )
        for p in atom_parts
    )


@pytest.mark.asyncio
async def test_express_streaming_suppresses_progressive_healing_and_holds_forward_refs():
    """Express streaming never heals macro strings mid-token and holds macros with unresolved forward child refs."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    calls: list[tuple[str, str]] = []

    @macro
    def SmartPanel(text: str, child: builder_v1_0.Child) -> builder_v1_0.Column:
        child_id = child.id if isinstance(child, builder_v1_0.ComponentRef) else ""
        calls.append((text, child_id or ""))
        return builder_v1_0.Column(children=[builder_v1_0.Text(text=text), child])

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([SmartPanel])],
    )
    stream = proc.create_stream()

    # Chunk 1: partial string inside SmartPanel (has param named `text` matching progressive_keys!)
    p1 = await stream.feed('<a2ui>\nsurface("s1")\nroot = SmartPanel("Hel')
    assert not any(isinstance(p, A2uiPart) for p in p1)
    assert calls == []

    # Chunk 2: SmartPanel closes referencing `body`, AND `body` starts streaming progressively!
    # Speculative healing of `body` must NOT release held SmartPanel prematurely.
    p2 = await stream.feed('lo", body)\nbody = Text("Wor')
    assert calls == []

    # Chunk 3: `body` finishes with an explicit custom id; SmartPanel now resolves ONCE with final id,
    # and provisional `body` is dropped cleanly from transport_state!
    p3 = await stream.feed('ld", id="custom_body")\n</a2ui>')
    p4 = await stream.close()

    assert calls == [("Hello", "custom_body")]
    assert "s1" in stream.state.surface_ids
    all_msgs = [
        m for p in (*p1, *p2, *p3, *p4) if isinstance(p, A2uiPart) for m in p.a2ui
    ]
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(to_message_dicts(all_msgs))


@pytest.mark.asyncio
async def test_express_streaming_after_rejected_block_continue_and_async_stream():
    """after_rejected_block='continue' skips the failed macro block and recovers on the next block; create_stream runs async macros."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    async def AsyncBox(label: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        if label == "FAIL":
            raise ValueError("bad label")
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([AsyncBox])],
    )

    # Async stream with after_rejected_block="continue" across two blocks in chunks
    astream = proc.create_stream(after_rejected_block="continue")
    parts: list[Any] = []
    parts.extend(
        await astream.feed('Intro <a2ui>\nsurface("bad")\nroot = AsyncBox("FAIL")\n')
    )
    parts.extend(await astream.feed('extra = Text("ignored")\n</a2ui> Mid '))
    parts.extend(
        await astream.feed('<a2ui>\nsurface("good")\nroot = AsyncBox("OK")\n</a2ui>')
    )
    parts.extend(await astream.close())

    assert any(isinstance(p, ErrorPart) for p in parts)
    assert any(isinstance(p, TextPart) and "Mid" in p.text for p in parts)
    a2ui_parts = [p for p in parts if isinstance(p, A2uiPart)]
    assert len(a2ui_parts) == 1
    assert "good" in astream.state.surface_ids

    # Sync open_stream fails loudly immediately when message transformers are configured
    with pytest.raises(RuntimeError, match="create_stream"):
        proc.open_stream()


@pytest.mark.asyncio
async def test_direct_json_streaming_deduplicates_cumulative_macros_and_buffers_v09():
    """DirectJSON streaming executes each macro once despite cumulative component lists and buffers v0.9 partial macro objects."""
    basic_v10 = BasicCatalog(ProtocolVersion.V1_0)
    calls_v10: list[str] = []

    @macro
    async def AsyncItem(label: str) -> builder_v1_0.Card:
        await asyncio.sleep(0)
        calls_v10.append(label)
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    proc_v10 = A2uiRequestProcessor(
        catalogs=[basic_v10],
        format_factory=DirectJsonFormatFactory(),
        transformers=[MacroExpander([AsyncItem])],
    )
    astream = proc_v10.create_stream()
    chunks = [
        '<a2ui-json>[{"version":"1.0","createSurface":{"surfaceId":"s1"}},',
        '{"version":"1.0","updateComponents":{"surfaceId":"s1","components":[',
        '{"id":"c1","component":"AsyncItem","@catalogId":"https://a2ui.org/catalogs/macros","label":"One"},',
        '{"id":"c2","component":"AsyncItem","@catalogId":"https://a2ui.org/catalogs/macros","label":"Two"},',
        '{"id":"root","component":"Column","@catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json","children":["c1","c2"]}',
        "]}}]</a2ui-json>",
    ]
    out: list[Any] = []
    for chunk in chunks:
        out.extend(await astream.feed(chunk))
    out.extend(await astream.close())

    assert calls_v10 == ["One", "Two"]
    all_msgs = [m for p in out if isinstance(p, A2uiPart) for m in p.a2ui]
    mp = MessageProcessor(
        [basic_v10],
        options=MessageProcessorOptions(validation_config=RELAXED_VALIDATION),
    )
    mp.process_messages(to_message_dicts(all_msgs))
    surface = mp.model.get_surface("s1")
    assert surface is not None
    assert "root" in surface.components_model
    assert "c1" in surface.components_model
    assert "c2" in surface.components_model
    # Verify final strict integrity after all streamed chunks have arrived
    surface.components_model.validate_components_update([], config=STRICT_VALIDATION)

    # v0.9 Direct JSON buffers incomplete macro objects instead of expanding mid-object
    basic_v09 = BasicCatalog(ProtocolVersion.V0_9_1)
    calls_v09: list[str] = []

    @macro
    def V09Badge(text: str) -> builder_v0_9.Card:
        calls_v09.append(text)
        return builder_v0_9.Card(child=builder_v0_9.Text(text=text))

    # Progressive `text` healing would expand the macro mid-string without
    # force_buffer_components, so this exercises the buffering.
    proc_v09 = A2uiRequestProcessor(
        catalogs=[basic_v09],
        format_factory=DirectJsonFormatFactory(progressive_keys={"text"}),
        transformers=[MacroExpander([V09Badge])],
    )
    stream_v09 = proc_v09.create_stream()
    await stream_v09.feed(
        f'<a2ui-json>[{{"version":"v0.9","createSurface":{{"surfaceId":"s1","catalogId":"{basic_v09.catalog_id}"}}}},'
        '{"version":"v0.9","updateComponents":{"surfaceId":"s1","components":[{"id":"root","component":"V09Badge","text":"Hel'
    )
    assert calls_v09 == []
    await stream_v09.feed('lo"}]}}]</a2ui-json>')
    await stream_v09.close()
    assert calls_v09 == ["Hello"]


@pytest.mark.asyncio
async def test_express_multi_turn_canvas_streaming_uses_initial_surfaces():
    """Turn 2 Express streaming on an existing surface emits updateComponents without duplicate createSurface."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def Banner(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([Banner])],
        state=RendererState([basic]),
    )
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=RELAXED_VALIDATION),
    )

    # Turn 1 stream: creates canvas surface "dash" with a macro child under root
    s1 = proc.create_stream()
    turn1_parts = (
        await s1.feed(
            '<a2ui>\nsurface("dash")\nbanner = Banner("Turn 1")\nroot ='
            " Column([banner])\n</a2ui>"
        )
        + await s1.close()
    )
    turn1_msgs = to_message_dicts(
        [m for p in turn1_parts if isinstance(p, A2uiPart) for m in p.a2ui]
    )
    assert any("createSurface" in m for m in turn1_msgs)
    mp.process_messages(turn1_msgs)

    # Turn 2 stream on the same processor/state: updates existing "banner" without redefining root
    s2 = proc.create_stream()
    turn2_parts = (
        await s2.feed('<a2ui>\nsurface("dash")\nbanner = Banner("Turn 2")\n</a2ui>')
        + await s2.close()
    )
    turn2_msgs = to_message_dicts(
        [m for p in turn2_parts if isinstance(p, A2uiPart) for m in p.a2ui]
    )
    assert not any("createSurface" in m for m in turn2_msgs)
    assert any("updateComponents" in m for m in turn2_msgs)
    mp.process_messages(turn2_msgs)
    surface = mp.model.get_surface("dash")
    assert surface is not None
    surface.components_model.validate_components_update([], config=STRICT_VALIDATION)


@pytest.mark.asyncio
async def test_single_chunk_multi_block_checks_topology_at_first_block_boundary():
    """Block-close topology failure rolls back without emitting the bad closing A2uiPart or rejecting Block 2."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def DanglingBox(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.ComponentRef(id="missing_child"))

    @macro
    def Box(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([DanglingBox, Box])],
    )

    # 1. Single chunk closes a topology-failing block (DanglingBox) and opens Block 2 across chunks.
    stream = proc.create_stream(after_rejected_block="continue")
    p1 = await stream.feed(
        '<a2ui>\nsurface("bad")\nroot = DanglingBox("Oops")\n</a2ui>'
        ' between <a2ui>\nsurface("ok")\nchild = Box("Good")\n'
    )
    p2 = await stream.feed("root = Column([child])\n</a2ui>")
    p3 = await stream.close()
    parts = [*p1, *p2, *p3]

    assert any(isinstance(p, ErrorPart) for p in parts)
    assert any(isinstance(p, TextPart) and "between" in p.text for p in parts)
    a2ui_parts = [p for p in parts if isinstance(p, A2uiPart)]
    # The failing closing A2uiPart for "bad" must NEVER be emitted into parts!
    emitted_sids = {
        m.get("createSurface", {}).get("surfaceId")
        or m.get("updateComponents", {}).get("surfaceId")
        for p in a2ui_parts
        for m in to_message_dicts(p.a2ui)
    }
    assert emitted_sids == {"ok"}
    assert "ok" in stream.state.surface_ids
    assert "bad" not in stream.state.surface_ids

    # 2. Under after_rejected_block="end", topology failure must not leak bad A2uiPart into partial_results.
    end_stream = proc.create_stream(after_rejected_block="end")
    with pytest.raises(A2uiError) as exc_info:
        await end_stream.feed(
            'Lead <a2ui>\nsurface("bad")\nroot = DanglingBox("Oops")\n</a2ui>'
        )
    partial = getattr(exc_info.value, "partial_results", [])
    assert not any(isinstance(p, A2uiPart) for p in partial)
    assert "bad" not in end_stream.state.surface_ids


@pytest.mark.asyncio
async def test_streaming_edge_cases_provisional_supersede_delete_recreate_cancel_and_concurrency():
    """Covers provisional drop propagation, delete+recreate, rejected retry, cancel/non-A2uiError, pipeline.transform, Turn-2 surface catalogs, and concurrent process_response."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    # 1. Catalog-only create_stream: provisional id= superseding drops stale component from transport_state,
    # and pruned components are rejected.
    pruned_proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[ComponentPruningTransformer(["Column", "Text"])],
    )
    pruned_s = pruned_proc.create_stream()
    pruned_out = (
        await pruned_s.feed(
            '<a2ui>\nsurface("s1")\nroot = Column([body])\nbody = Text("Hel'
        )
        + await pruned_s.feed('lo", id="custom_body")\n</a2ui>')
        + await pruned_s.close()
    )
    assert any(isinstance(p, A2uiPart) for p in pruned_out)
    assert "s1" in pruned_s.state.surface_ids

    with pytest.raises(A2uiError):
        bad_stream = pruned_proc.create_stream()
        await bad_stream.feed('<a2ui>\nsurface("s2")\nroot = Card(Text("No"))\n</a2ui>')
        await bad_stream.close()

    # 2. Live initial_surfaces: (a) retrying same surfaceId after rejected macro block;
    # (b) deleting an existing surface and recreating it incrementally in Block 2.
    @macro
    def RetryBox(label: str) -> builder_v1_0.Card:
        if label == "FAIL":
            raise ValueError("fail first")
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    retry_state = RendererState([basic])
    retry_proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([RetryBox])],
        state=retry_state,
    )
    rs = retry_proc.create_stream(after_rejected_block="continue")
    r_parts = (
        await rs.feed('<a2ui>\nsurface("s1")\nroot = RetryBox("FAIL")\n</a2ui>')
        + await rs.feed('<a2ui>\nsurface("s1")\nc = RetryBox("OK")\n')
        + await rs.feed("root = Column([c])\n</a2ui>")
        + await rs.close()
    )
    assert any(isinstance(p, ErrorPart) for p in r_parts)
    assert "s1" in retry_state.surface_ids

    # Delete existing surface "s1" in Block 1 and recreate incrementally in Block 2.
    ds = retry_proc.create_stream()
    d_parts = (
        await ds.feed('<a2ui>\ndeleteSurface("s1")\n</a2ui>')
        + await ds.feed('<a2ui>\nsurface("s1")\nc = RetryBox("Reborn")\n')
        + await ds.feed("root = Column([c])\n</a2ui>")
        + await ds.close()
    )
    assert any(isinstance(p, A2uiPart) for p in d_parts)
    assert "s1" in retry_state.surface_ids

    # 3. DirectJSON deleteSurface + recreate same component in same block does not drop cached component.
    dj_proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[MacroExpander([RetryBox])],
    )
    dj_stream = dj_proc.create_stream()
    same_comp = {
        "id": "root",
        "component": "RetryBox",
        "@catalogId": "https://a2ui.org/catalogs/macros",
        "label": "Same",
    }
    recreate_payload = json.dumps([
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "components": [same_comp]},
        },
        {"version": "1.0", "deleteSurface": {"surfaceId": "s1"}},
        {
            "version": "1.0",
            "createSurface": {"surfaceId": "s1", "components": [same_comp]},
        },
    ])
    dj_parts = (
        await dj_stream.feed(f"<a2ui-json>{recreate_payload}</a2ui-json>")
        + await dj_stream.close()
    )
    assert "s1" in dj_stream.state.surface_ids
    assert any(isinstance(p, A2uiPart) for p in dj_parts)

    # 4. Non-A2uiError and CancelledError close the stream cleanly and mark state checked.
    class ExplodingTransformer(MessageTransformer):

        def __init__(self, exc: BaseException) -> None:
            self._exc = exc

        async def transform_to_transport(
            self, messages: Sequence[AgentToRendererMessage]
        ) -> list[AgentToRendererMessage]:
            raise self._exc

    for exc_to_raise in (RuntimeError("boom"), asyncio.CancelledError()):
        err_proc = A2uiRequestProcessor(
            catalogs=[basic],
            format_factory=ExpressFormatFactory(),
            transformers=[ExplodingTransformer(exc_to_raise)],
        )
        es = err_proc.create_stream()
        with pytest.raises(type(exc_to_raise)):
            await es.feed('<a2ui>\nsurface("s1")\nroot = Text("Hi")\n</a2ui>')
        assert not es.is_in_block
        with pytest.raises(ValueError, match="closed"):
            await es.feed("more")

    # 5. Filtering MessageTransformer returning [] emits no empty A2uiPart in process_response.
    class DropAllTransformer(MessageTransformer):

        async def transform_to_transport(
            self, messages: Sequence[AgentToRendererMessage]
        ) -> list[AgentToRendererMessage]:
            return []

    drop_proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[DropAllTransformer()],
    )
    dropped = await drop_proc.process_response(
        'Prose <a2ui>\nsurface("s1")\nroot = Text("Hi")\n</a2ui>'
    )
    assert all(isinstance(p, TextPart) for p in dropped)

    # 6. TransformerPipeline.transform(catalog) rejects multi-catalog v1.0 MacroExpander output.
    v10_pipeline = TransformerPipeline([MacroExpander([RetryBox])])
    with pytest.raises(A2uiCatalogError, match="transform_catalogs"):
        v10_pipeline.transform(basic)
    single_pipeline = TransformerPipeline([ComponentPruningTransformer(["Text"])])
    assert "Text" in single_pipeline.transform(basic).components

    # 7. Pipeline-free SyncToAsyncResponseStream, process_response, and wrapped=False streaming.
    plain_proc = A2uiRequestProcessor(
        catalogs=[basic], format_factory=ExpressFormatFactory()
    )
    plain_parsed = await plain_proc.process_response(
        '<a2ui>\nsurface("p1")\nroot = Text("Plain")\n</a2ui>'
    )
    assert any(isinstance(p, A2uiPart) for p in plain_parsed)
    plain_stream = plain_proc.create_stream(wrapped=False)
    plain_stream_parts = (
        await plain_stream.feed('surface("p2")\nroot = Text("Unwrapped")\n')
        + await plain_stream.close()
    )
    assert any(isinstance(p, A2uiPart) for p in plain_stream_parts)
    assert "p2" in plain_stream.state.surface_ids

    # 8. Turn-2 inference_state inherits defaultless v1.0 surface_catalogs (rejects unannotated update).
    canvas_state = RendererState([basic])
    canvas_dj = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[MacroExpander([RetryBox])],
        state=canvas_state,
    )
    await canvas_dj.process_response(
        json.dumps([{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "def_none",
                "components": [same_comp],
            },
        }]),
        wrapped=False,
    )
    assert canvas_state.surface_catalogs["def_none"] is None
    with pytest.raises(A2uiError):
        await canvas_dj.process_response(
            json.dumps([{
                "version": "1.0",
                "updateComponents": {
                    "surfaceId": "def_none",
                    "components": [
                        {"id": "root", "component": "RetryBox", "label": "NoCat"}
                    ],
                },
            }]),
            wrapped=False,
        )

    # 9. Concurrent process_response calls sharing a bound RendererState do not corrupt each other.
    slow_started = asyncio.Event()
    fast_done = asyncio.Event()

    @macro
    async def SlowFail(label: str) -> builder_v1_0.Text:
        slow_started.set()
        await fast_done.wait()
        raise ValueError("slow fail")

    @macro
    async def FastOk(label: str) -> builder_v1_0.Text:
        await slow_started.wait()
        return builder_v1_0.Text(text=label)

    shared_state = RendererState([basic])
    conc_proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[MacroExpander([SlowFail, FastOk])],
        state=shared_state,
    )

    async def run_bad() -> None:
        with pytest.raises(A2uiValidationError, match="slow fail"):
            await conc_proc.process_response(
                '<a2ui>\nsurface("s_bad")\nroot = SlowFail("x")\n</a2ui>'
            )

    async def run_good() -> None:
        await conc_proc.process_response(
            '<a2ui>\nsurface("s_good")\nroot = FastOk("ok")\n</a2ui>'
        )
        fast_done.set()

    await asyncio.gather(run_bad(), run_good())
    assert "s_good" in shared_state.surface_ids
    assert "s_bad" not in shared_state.surface_ids


@pytest.mark.asyncio
async def test_single_chunk_multi_block_streams_sync_state_between_blocks():
    """Blocks in one chunk see the transport state committed by earlier blocks."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def RetryBox(label: str) -> builder_v1_0.Card:
        if label == "FAIL":
            raise ValueError("fail first")
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    def _proc(state: RendererState, factory: Any = None) -> A2uiRequestProcessor:
        return A2uiRequestProcessor(
            catalogs=[basic],
            format_factory=factory or ExpressFormatFactory(),
            transformers=[MacroExpander([RetryBox])],
            state=state,
        )

    # 1. Express delete + incremental recreate in one chunk.
    state = RendererState([basic])
    proc = _proc(state)
    seed = proc.create_stream()
    await seed.feed('<a2ui>\nsurface("s1")\nroot = RetryBox("V1")\n</a2ui>')
    await seed.close()
    stream = proc.create_stream()
    parts = await stream.feed(
        '<a2ui>\ndeleteSurface("s1")\n</a2ui><a2ui>\nsurface("s1")\nc ='
        ' RetryBox("Reborn")\n'
    )
    parts += await stream.feed("root = Column([c])\n</a2ui>")
    parts += await stream.close()
    assert not any(isinstance(p, ErrorPart) for p in parts)
    assert "s1" in state.surface_ids

    # 2. Express failed block + same-surface retry in one chunk.
    retry_state = RendererState([basic])
    retry = _proc(retry_state).create_stream(after_rejected_block="continue")
    r_parts = await retry.feed(
        '<a2ui>\nsurface("s1")\nroot ='
        ' RetryBox("FAIL")\n</a2ui><a2ui>\nsurface("s1")\nroot ='
        ' RetryBox("OK")\n</a2ui>'
    )
    r_parts += await retry.close()
    assert sum(isinstance(p, ErrorPart) for p in r_parts) == 1
    assert "s1" in retry_state.surface_ids

    # 3. Direct JSON failed block + same-surface retry in one chunk.
    def _dj_block(label: str) -> str:
        return (
            "<a2ui-json>"
            + json.dumps([{
                "version": "1.0",
                "createSurface": {
                    "surfaceId": "s1",
                    "components": [{
                        "id": "root",
                        "component": "RetryBox",
                        "@catalogId": "https://a2ui.org/catalogs/macros",
                        "label": label,
                    }],
                },
            }])
            + "</a2ui-json>"
        )

    dj_state = RendererState([basic])
    dj = _proc(dj_state, DirectJsonFormatFactory()).create_stream(
        after_rejected_block="continue"
    )
    dj_parts = await dj.feed(_dj_block("FAIL") + _dj_block("OK"))
    dj_parts += await dj.close()
    assert sum(isinstance(p, ErrorPart) for p in dj_parts) == 1
    assert "s1" in dj_state.surface_ids

    # 4. A closing tag split across chunks is still a block boundary.
    split_state = RendererState([basic])
    split = _proc(split_state).create_stream(after_rejected_block="continue")
    s_parts = await split.feed('<a2ui>\nsurface("s1")\nroot = RetryBox("FAIL")\n</a2')
    s_parts += await split.feed(
        'ui><a2ui>\nsurface("s1")\nroot = RetryBox("OK")\n</a2ui>'
    )
    s_parts += await split.close()
    assert sum(isinstance(p, ErrorPart) for p in s_parts) == 1
    assert "s1" in split_state.surface_ids


@pytest.mark.asyncio
async def test_streaming_checks_topology_only_after_lowering():
    """create_stream checks trees on the transport state after transformers run."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    class AddRootTransformer(MessageTransformer):
        """Gives a surface whose block has no root one, wrapping its components."""

        async def transform_to_transport(
            self, messages: Sequence[AgentToRendererMessage]
        ) -> list[AgentToRendererMessage]:
            out: list[AgentToRendererMessage] = []
            for msg in to_message_dicts(messages):
                body = msg.get("createSurface")
                if isinstance(body, dict) and body.get("components"):
                    comps = body["components"]
                    if not any(c.get("id") == "root" for c in comps):
                        comps = [
                            *comps,
                            {
                                "id": "root",
                                "component": "Column",
                                "@catalogId": basic.catalog_id,
                                "children": [c["id"] for c in comps],
                            },
                        ]
                        msg = {**msg, "createSurface": {**body, "components": comps}}
                out.extend(to_message_models([msg]))
            return out

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[AddRootTransformer()],
    )
    payload = json.dumps([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": basic.catalog_id,
            "components": [{"id": "t1", "component": "Text", "text": "Hi"}],
        },
    }])
    stream = proc.create_stream()
    parts = await stream.feed(f"<a2ui-json>{payload}</a2ui-json>")
    parts += await stream.close()
    assert not any(isinstance(p, ErrorPart) for p in parts)
    assert "root" in stream.state.get_surface("s1").components_model


def test_macro_expander_transform_and_catalog_config_guard():
    """MacroExpander.transform matches TransformerPipeline.transform; CatalogConfig rejects message transformers."""

    @macro
    def Badge(label: str) -> builder_v1_0.Text:
        return builder_v1_0.Text(text=label)

    expander = MacroExpander([Badge])
    with pytest.raises(A2uiCatalogError, match="transform_catalogs"):
        expander.transform(BasicCatalog(ProtocolVersion.V1_0))
    with pytest.raises(TypeError, match="A2uiGenerator"):
        CatalogConfig(BasicCatalog(ProtocolVersion.V1_0), transformers=[expander])
    with pytest.raises(TypeError, match="not a CatalogTransformer"):
        CatalogConfig(
            BasicCatalog(ProtocolVersion.V1_0),
            transformers=[object()],  # type: ignore[list-item]
        )

    @macro
    def BadgeV09(label: str) -> builder_v0_9.Text:
        return builder_v0_9.Text(text=label)

    v09 = MacroExpander([BadgeV09]).transform(BasicCatalog(ProtocolVersion.V0_9_1))
    assert "BadgeV09" in v09.components


def test_generator_rejects_mixing_catalog_config_and_pipeline_transformers():
    """A2uiGenerator rejects combining non-empty CatalogConfig.transformers with pipeline transformers."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    pruned_cfg = CatalogConfig(
        basic, transformers=[ComponentPruningTransformer(["Text"])]
    )
    stage = ComponentPruningTransformer(["Text"], catalog_id=basic.catalog_id)

    with pytest.raises(ValueError, match="CatalogConfig.transformers"):
        A2uiGenerator(catalogs=[pruned_cfg], transformers=[stage])
    with pytest.raises(ValueError, match="CatalogConfig.transformers"):
        A2uiGenerator(catalogs=[pruned_cfg], transformer_factory=lambda _cats: [stage])

    # Non-empty CatalogConfig.transformers remains valid without active pipeline stages.
    assert A2uiGenerator(catalogs=[pruned_cfg]).transformers is None
    assert A2uiGenerator(catalogs=[pruned_cfg], transformers=[]).transformers is None


@pytest.mark.asyncio
async def test_request_processor_honors_macro_expander_max_concurrency():
    """A2uiRequestProcessor.process_response respects MacroExpander's constructor max_concurrency."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    active = 0
    peak = 0
    reached_cap = asyncio.Event()

    @macro
    async def SlowMacro(idx: int) -> builder_v1_0.Text:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 2:
            reached_cap.set()
        try:
            await asyncio.wait_for(reached_cap.wait(), timeout=2.0)
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            return builder_v1_0.Text(text=f"item-{idx}")
        finally:
            active -= 1

    expander = MacroExpander([SlowMacro], max_concurrency=2)
    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[expander],
    )
    payload = json.dumps([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "components": [
                {
                    "id": "root",
                    "component": "Column",
                    "@catalogId": basic.catalog_id,
                    "children": [f"m{i}" for i in range(5)],
                },
                *[
                    {
                        "id": f"m{i}",
                        "component": "SlowMacro",
                        "@catalogId": expander.macro_catalog_id,
                        "idx": i,
                    }
                    for i in range(5)
                ],
            ],
        },
    }])
    parts = await proc.process_response(f"<a2ui-json>{payload}</a2ui-json>")
    assert not any(isinstance(p, ErrorPart) for p in parts)
    assert peak == 2
