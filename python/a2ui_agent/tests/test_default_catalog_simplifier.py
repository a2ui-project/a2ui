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

"""Tests for DefaultCatalogSimplifier wire-compaction transformer."""

from __future__ import annotations

import json
from typing import Literal

import pytest

from a2ui.builder import v0_9 as builder_v0_9
from a2ui.builder import v1_0 as builder_v1_0
from a2ui.catalog_transformers import DefaultCatalogSimplifier
from a2ui.core import (
    A2uiCatalogError,
    Catalog,
    MessageProcessor,
    MessageProcessorOptions,
    STRICT_VALIDATION,
)
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import (
    ProtocolVersion,
    v0_8 as schema_v0_8,
    v0_9 as schema_v0_9,
    v1_0 as schema_v1_0,
)
from a2ui.inference_formats import DirectJsonFormatFactory, ExpressFormatFactory
from a2ui.parser import A2uiPart, to_message_dicts
from a2ui.processor import A2uiRequestProcessor
from a2ui.transformers.macros import MacroExpander, macro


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


@pytest.mark.asyncio
async def test_simplifier_hoists_uniform_defaultless_surface_and_strips_nested_calls():
    """Uniform single-catalog defaultless surface hoists catalogId and strips @catalogId and nested function catalogId, keeping @index untouched."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    def ProfileBanner(name: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(
            child=builder_v1_0.Column(
                children=[
                    builder_v1_0.Text(
                        text=builder_v1_0.FormatString(value=f"Hello {name}")
                    ),
                    builder_v1_0.List(
                        children=builder_v1_0.DynamicChildList(
                            path="/items",
                            template=builder_v1_0.Text(
                                text=builder_v1_0.FunctionCall(call="@index")
                            ),
                        )
                    ),
                ]
            )
        )

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[
            DefaultCatalogSimplifier(),
            MacroExpander([ProfileBanner]),
        ],
    )
    payload = json.dumps([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": "https://a2ui.org/catalogs/macros",
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "main",
                "components": [
                    {"id": "root", "component": "ProfileBanner", "name": "Ada"}
                ],
            },
        },
    ])
    parts = await proc.process_response(payload, wrapped=False)
    assert isinstance(parts[0], A2uiPart)
    wire = to_message_dicts(parts[0].a2ui)

    assert wire[0]["createSurface"]["catalogId"] == basic.catalog_id
    comps = wire[1]["updateComponents"]["components"]
    assert all("@catalogId" not in c for c in comps)
    fmt_text = next(
        c
        for c in comps
        if isinstance(c.get("text"), dict) and c["text"].get("@call") == "formatString"
    )
    assert "catalogId" not in fmt_text["text"]
    idx_text = next(
        c
        for c in comps
        if isinstance(c.get("text"), dict) and c["text"].get("@call") == "@index"
    )
    assert "catalogId" not in idx_text["text"]

    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(wire)


@pytest.mark.asyncio
async def test_simplifier_preserves_multi_catalog_defaultless_surface():
    """A defaultless v1.0 surface mixing BasicCatalog and MusicCatalog is left untouched."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    def AlbumTile(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    proc = A2uiRequestProcessor(
        catalogs=[basic, music],
        format_factory=DirectJsonFormatFactory(),
        transformers=[
            DefaultCatalogSimplifier(),
            MacroExpander([AlbumTile]),
        ],
    )
    payload = json.dumps([
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "mix",
                "catalogId": "https://a2ui.org/catalogs/macros",
            },
        },
        {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "mix",
                "components": [
                    {"id": "root", "component": "AlbumTile", "album": "Blue"}
                ],
            },
        },
    ])
    parts = await proc.process_response(payload, wrapped=False)
    assert isinstance(parts[0], A2uiPart)
    wire = to_message_dicts(parts[0].a2ui)

    assert "catalogId" not in wire[0]["createSurface"]
    comps = wire[1]["updateComponents"]["components"]
    by_comp = {c["component"]: c for c in comps}
    assert by_comp["Card"]["@catalogId"] == basic.catalog_id
    assert by_comp["VinylCover"]["@catalogId"] == _MUSIC_CATALOG_ID


@pytest.mark.asyncio
async def test_simplifier_strips_redundant_ids_on_already_defaulted_surface():
    """When createSurface already sets catalogId=basic, redundant basic @catalogId is stripped while music @catalogId is preserved."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    music = _make_music_catalog()

    @macro
    def AlbumTile(album: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=_VinylCover(album=album))

    proc = A2uiRequestProcessor(
        catalogs=[basic, music],
        format_factory=DirectJsonFormatFactory(),
        transformers=[
            DefaultCatalogSimplifier(),
            MacroExpander([AlbumTile]),
        ],
    )
    payload = json.dumps([{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": basic.catalog_id,
            "components": [
                {
                    "id": "root",
                    "component": "Column",
                    "children": ["tile_1"],
                },
                {
                    "id": "tile_1",
                    "component": "AlbumTile",
                    "@catalogId": "https://a2ui.org/catalogs/macros",
                    "album": "Kind of Blue",
                },
            ],
        },
    }])
    parts = await proc.process_response(payload, wrapped=False)
    assert isinstance(parts[0], A2uiPart)
    wire = to_message_dicts(parts[0].a2ui)

    assert wire[0]["createSurface"]["catalogId"] == basic.catalog_id
    comps = wire[0]["createSurface"]["components"]
    by_comp = {c["component"]: c for c in comps}
    assert "@catalogId" not in by_comp["Column"]
    assert "@catalogId" not in by_comp["Card"]
    assert by_comp["VinylCover"]["@catalogId"] == _MUSIC_CATALOG_ID


@pytest.mark.asyncio
async def test_simplifier_canvas_turn1_and_turn2_and_v09_passthrough():
    """Compacted Turn 1 + uncompacted Turn 2 validate cleanly on a shared RendererState, and v0.9 passes through unchanged."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    async def AsyncBanner(label: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=label))

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=DirectJsonFormatFactory(),
        transformers=[
            DefaultCatalogSimplifier(),
            MacroExpander([AsyncBanner]),
        ],
    )
    state = proc.create_state()

    turn1 = await proc.process_response(
        json.dumps([{
            "version": "1.0",
            "createSurface": {
                "surfaceId": "canvas",
                "catalogId": "https://a2ui.org/catalogs/macros",
                "components": [
                    {"id": "root", "component": "AsyncBanner", "label": "V1"}
                ],
            },
        }]),
        wrapped=False,
        state=state,
    )
    assert isinstance(turn1[0], A2uiPart)
    wire1 = to_message_dicts(turn1[0].a2ui)
    assert wire1[0]["createSurface"]["catalogId"] == basic.catalog_id
    assert all("@catalogId" not in c for c in wire1[0]["createSurface"]["components"])

    # Turn 2 has no createSurface -> explicit @catalogId remains and validates cleanly against Turn 1's state.
    turn2 = await proc.process_response(
        json.dumps([{
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "canvas",
                "components": [{
                    "id": "root",
                    "component": "AsyncBanner",
                    "@catalogId": "https://a2ui.org/catalogs/macros",
                    "label": "V2",
                }],
            },
        }]),
        wrapped=False,
        state=state,
    )
    assert isinstance(turn2[0], A2uiPart)
    wire2 = to_message_dicts(turn2[0].a2ui)
    assert all(
        c["@catalogId"] == basic.catalog_id
        for c in wire2[0]["updateComponents"]["components"]
    )

    # v0.9 messages pass through unchanged
    v09_msg = schema_v0_9.CreateSurfaceMessage(
        version="v0.9.1",
        createSurface=schema_v0_9.CreateSurface(
            surfaceId="s09",
            catalogId=builder_v0_9.basic.CATALOG_ID,
        ),
    )
    simplifier = DefaultCatalogSimplifier()
    assert await simplifier.transform_to_transport([v09_msg]) == [v09_msg]


@pytest.mark.asyncio
async def test_simplifier_respects_delete_and_recreate_segment_boundaries():
    """deleteSurface and subsequent createSurface split lifecycle segments cleanly."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    simplifier = DefaultCatalogSimplifier()

    # Case 1: deleteSurface separates segment 1 (uniform basic) from segment 2 (updateComponents in music).
    msgs_with_delete = [
        schema_v1_0.CreateSurfaceMessage(
            version="1.0",
            createSurface=schema_v1_0.CreateSurface(
                surfaceId="s1",
                components=[{
                    "id": "root",
                    "component": "Text",
                    "@catalogId": basic.catalog_id,
                    "text": "First",
                }],
            ),
        ),
        schema_v1_0.DeleteSurfaceMessage(
            version="1.0",
            deleteSurface=schema_v1_0.DeleteSurface(surfaceId="s1"),
        ),
        schema_v1_0.CreateSurfaceMessage(
            version="1.0",
            createSurface=schema_v1_0.CreateSurface(
                surfaceId="s1",
                components=[{
                    "id": "t1",
                    "component": "Text",
                    "@catalogId": basic.catalog_id,
                    "text": "Second",
                }],
            ),
        ),
        schema_v1_0.UpdateComponentsMessage(
            version="1.0",
            updateComponents=schema_v1_0.UpdateComponents(
                surfaceId="s1",
                components=[{
                    "id": "v1",
                    "component": "VinylCover",
                    "@catalogId": _MUSIC_CATALOG_ID,
                    "album": "Blue",
                }],
            ),
        ),
    ]
    out_del = await simplifier.transform_to_transport(msgs_with_delete)
    wire_del = to_message_dicts(out_del)
    # Segment 1 (single-catalog) compacted.
    assert wire_del[0]["createSurface"]["catalogId"] == basic.catalog_id
    assert "@catalogId" not in wire_del[0]["createSurface"]["components"][0]
    # Segment 2 (mixed across createSurface + updateComponents) untouched.
    assert "catalogId" not in wire_del[2]["createSurface"]
    assert (
        wire_del[2]["createSurface"]["components"][0]["@catalogId"] == basic.catalog_id
    )
    assert (
        wire_del[3]["updateComponents"]["components"][0]["@catalogId"]
        == _MUSIC_CATALOG_ID
    )

    # Case 2: direct createSurface recreation without deleteSurface still splits segments.
    msgs_recreate = [
        schema_v1_0.CreateSurfaceMessage(
            version="1.0",
            createSurface=schema_v1_0.CreateSurface(
                surfaceId="s1",
                components=[{
                    "id": "root",
                    "component": "Text",
                    "@catalogId": basic.catalog_id,
                    "text": "First",
                }],
            ),
        ),
        schema_v1_0.CreateSurfaceMessage(
            version="1.0",
            createSurface=schema_v1_0.CreateSurface(
                surfaceId="s1",
                components=[{
                    "id": "t2",
                    "component": "Text",
                    "@catalogId": basic.catalog_id,
                    "text": "Recreated",
                }],
            ),
        ),
        schema_v1_0.UpdateComponentsMessage(
            version="1.0",
            updateComponents=schema_v1_0.UpdateComponents(
                surfaceId="s1",
                components=[{
                    "id": "v2",
                    "component": "VinylCover",
                    "@catalogId": _MUSIC_CATALOG_ID,
                    "album": "Blue",
                }],
            ),
        ),
    ]
    out_rec = await simplifier.transform_to_transport(msgs_recreate)
    wire_rec = to_message_dicts(out_rec)
    assert wire_rec[0]["createSurface"]["catalogId"] == basic.catalog_id
    assert "@catalogId" not in wire_rec[0]["createSurface"]["components"][0]
    assert "catalogId" not in wire_rec[1]["createSurface"]
    assert (
        wire_rec[2]["updateComponents"]["components"][0]["@catalogId"]
        == _MUSIC_CATALOG_ID
    )


@pytest.mark.asyncio
async def test_simplifier_does_not_hoist_cross_catalog_or_missing_annotations():
    """Defaultless surfaces do not hoist when nested calls cross catalogs or annotations are missing/empty."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    simplifier = DefaultCatalogSimplifier()

    # 1. Single-catalog components with a nested @call from a second catalog.
    cross_call_msg = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="cross",
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": {
                    "@call": "formatTrack",
                    "catalogId": _MUSIC_CATALOG_ID,
                    "args": {"name": "Blue"},
                },
            }],
        ),
    )
    out_cross = to_message_dicts(
        await simplifier.transform_to_transport([cross_call_msg])
    )
    assert "catalogId" not in out_cross[0]["createSurface"]
    comp_cross = out_cross[0]["createSurface"]["components"][0]
    assert comp_cross["@catalogId"] == basic.catalog_id
    assert comp_cross["text"]["catalogId"] == _MUSIC_CATALOG_ID

    # 2. Component missing @catalogId.
    missing_comp_cid = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="m1",
            components=[
                {
                    "id": "c1",
                    "component": "Text",
                    "@catalogId": basic.catalog_id,
                    "text": "ok",
                },
                {
                    "id": "c2",
                    "component": "Text",
                    "text": "missing",
                },
            ],
        ),
    )
    out_m1 = to_message_dicts(
        await simplifier.transform_to_transport([missing_comp_cid])
    )
    assert "catalogId" not in out_m1[0]["createSurface"]
    assert out_m1[0]["createSurface"]["components"][0]["@catalogId"] == basic.catalog_id

    # 3. Non-system @call missing catalogId.
    missing_fn_cid = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="m2",
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": {"@call": "formatString", "args": {"value": "hi"}},
            }],
        ),
    )
    out_m2 = to_message_dicts(await simplifier.transform_to_transport([missing_fn_cid]))
    assert "catalogId" not in out_m2[0]["createSurface"]
    assert out_m2[0]["createSurface"]["components"][0]["@catalogId"] == basic.catalog_id

    # 4. Malformed empty @call="" without catalogId blocks hoisting (matches core validator).
    empty_fn_name = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="m3",
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": {"@call": ""},
            }],
        ),
    )
    out_m3 = to_message_dicts(await simplifier.transform_to_transport([empty_fn_name]))
    assert "catalogId" not in out_m3[0]["createSurface"]
    assert out_m3[0]["createSurface"]["components"][0]["@catalogId"] == basic.catalog_id


@pytest.mark.asyncio
async def test_simplifier_strips_nested_calls_on_defaulted_surface_and_skips_system_and_metadata():
    """Already-defaulted surfaces strip matching nested @call catalogIds across all slots, keep cross-catalog/system calls, and ignore @metadata."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    simplifier = DefaultCatalogSimplifier()

    msg = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="s_def",
            catalogId=basic.catalog_id,
            components=[{
                "id": "btn",
                "component": "Button",
                "@catalogId": basic.catalog_id,
                "@metadata": {
                    "extensions": {
                        "@call": "formatString",
                        "catalogId": basic.catalog_id,
                    }
                },
                "@accessibility": {
                    "label": {
                        "@call": "formatString",
                        "catalogId": basic.catalog_id,
                        "args": {"value": "Submit"},
                    }
                },
                "@checks": [{
                    "condition": {
                        "@call": "required",
                        "catalogId": basic.catalog_id,
                        "args": {"value": {"@path": "/name"}},
                    },
                    "message": "Required",
                }],
                "action": {
                    "event": {
                        "name": "save",
                        "context": {
                            "same": {
                                "@call": "formatString",
                                "catalogId": basic.catalog_id,
                                "args": {
                                    "nestedSame": {
                                        "@call": "formatString",
                                        "catalogId": basic.catalog_id,
                                        "args": {"value": "inner"},
                                    },
                                    "nestedCross": {
                                        "@call": "formatTrack",
                                        "catalogId": _MUSIC_CATALOG_ID,
                                        "args": {"value": "outer"},
                                    },
                                },
                            },
                            "erroneousSystem": {
                                "@call": "@index",
                                "catalogId": basic.catalog_id,
                            },
                        },
                    }
                },
                "child": "lbl",
            }],
        ),
    )
    out = to_message_dicts(await simplifier.transform_to_transport([msg]))
    comp = out[0]["createSurface"]["components"][0]
    assert "@catalogId" not in comp
    # @metadata untouched
    assert comp["@metadata"]["extensions"]["catalogId"] == basic.catalog_id
    # @accessibility, @checks, action/args matching calls stripped
    assert "catalogId" not in comp["@accessibility"]["label"]
    assert "catalogId" not in comp["@checks"][0]["condition"]
    ctx = comp["action"]["event"]["context"]
    assert "catalogId" not in ctx["same"]
    assert "catalogId" not in ctx["same"]["args"]["nestedSame"]
    # Cross-catalog nested call preserved
    assert ctx["same"]["args"]["nestedCross"]["catalogId"] == _MUSIC_CATALOG_ID
    # Erroneous catalogId on system @index is NOT stripped (left for validator)
    assert ctx["erroneousSystem"]["catalogId"] == basic.catalog_id

    # Defaultless surface with @metadata containing an unannotated @call still hoists cleanly.
    meta_defaultless = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="s_meta",
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "@metadata": {"extensions": {"@call": "customUnannotated"}},
                "text": "hi",
            }],
        ),
    )
    out_meta = to_message_dicts(
        await simplifier.transform_to_transport([meta_defaultless])
    )
    assert out_meta[0]["createSurface"]["catalogId"] == basic.catalog_id
    assert "@catalogId" not in out_meta[0]["createSurface"]["components"][0]
    assert out_meta[0]["createSurface"]["components"][0]["@metadata"] == {
        "extensions": {"@call": "customUnannotated"}
    }


@pytest.mark.asyncio
async def test_simplifier_preserves_explicit_empty_catalog_id_and_conflicting_bare_catalog_id():
    """Simplifier never silently repairs createSurface.catalogId='' or dual @catalogId+catalogId components."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    simplifier = DefaultCatalogSimplifier()

    # 1. Explicit empty createSurface.catalogId="" must NOT be overwritten by hoisting.
    empty_cid_msg = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="empty_cid",
            catalogId="",
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": "hi",
            }],
        ),
    )
    out_empty = await simplifier.transform_to_transport([empty_cid_msg])
    wire_empty = to_message_dicts(out_empty)
    assert wire_empty[0]["createSurface"]["catalogId"] == ""
    assert (
        wire_empty[0]["createSurface"]["components"][0]["@catalogId"]
        == basic.catalog_id
    )
    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    with pytest.raises(A2uiCatalogError):
        mp.process_messages(wire_empty)

    # 2. Dual @catalogId + bare catalogId on defaultless surface must neither hoist nor strip @catalogId.
    dual_defaultless = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="dual_def",
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "catalogId": basic.catalog_id,
                "text": "hi",
            }],
        ),
    )
    wire_dual_def = to_message_dicts(
        await simplifier.transform_to_transport([dual_defaultless])
    )
    assert "catalogId" not in wire_dual_def[0]["createSurface"]
    comp_def = wire_dual_def[0]["createSurface"]["components"][0]
    assert comp_def["@catalogId"] == basic.catalog_id
    assert comp_def["catalogId"] == basic.catalog_id

    # 3. Dual @catalogId + bare catalogId on already-defaulted surface must keep @catalogId intact.
    dual_defaulted = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="dual_set",
            catalogId=basic.catalog_id,
            components=[{
                "id": "root",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "catalogId": _MUSIC_CATALOG_ID,
                "text": "hi",
            }],
        ),
    )
    wire_dual_set = to_message_dicts(
        await simplifier.transform_to_transport([dual_defaulted])
    )
    comp_set = wire_dual_set[0]["createSurface"]["components"][0]
    assert comp_set["@catalogId"] == basic.catalog_id
    assert comp_set["catalogId"] == _MUSIC_CATALOG_ID


@pytest.mark.asyncio
async def test_simplifier_boundary_cases_interleaved_surfaces_and_immutability():
    """Covers empty batches, component-less createSurface, callRendererFunction, v0.8, interleaved surfaces, immutability, and transform_to_inference."""
    basic = BasicCatalog(ProtocolVersion.V1_0)
    simplifier = DefaultCatalogSimplifier()

    # Empty batch
    assert await simplifier.transform_to_transport([]) == []

    # Component-less createSurface + callRendererFunction + v0.8 passthrough
    empty_cs = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(surfaceId="no_comps"),
    )
    call_fn = schema_v1_0.CallRendererFunctionMessage(
        version="1.0",
        callRendererFunction=schema_v1_0.CallRendererFunction(
            surfaceId="s_a",
            functionCallId="fc1",
            callFunction={
                "@call": "openUrl",
                "catalogId": basic.catalog_id,
                "args": {"url": "https://example.com"},
            },
        ),
    )
    v08_msg = schema_v0_8.BeginRenderingMessage(
        beginRendering=schema_v0_8.BeginRendering(surfaceId="s08", root="root")
    )

    # Interleaved multi-surface batch: s_a uniform basic, s_b mixed basic+music.
    s_a_cs = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="s_a",
            components=[{
                "id": "r1",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": "A1",
            }],
        ),
    )
    s_b_cs = schema_v1_0.CreateSurfaceMessage(
        version="1.0",
        createSurface=schema_v1_0.CreateSurface(
            surfaceId="s_b",
            components=[{
                "id": "r2",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": "B1",
            }],
        ),
    )
    s_a_uc = schema_v1_0.UpdateComponentsMessage(
        version="1.0",
        updateComponents=schema_v1_0.UpdateComponents(
            surfaceId="s_a",
            components=[{
                "id": "r1b",
                "component": "Text",
                "@catalogId": basic.catalog_id,
                "text": "A2",
            }],
        ),
    )
    s_b_uc = schema_v1_0.UpdateComponentsMessage(
        version="1.0",
        updateComponents=schema_v1_0.UpdateComponents(
            surfaceId="s_b",
            components=[{
                "id": "v1",
                "component": "VinylCover",
                "@catalogId": _MUSIC_CATALOG_ID,
                "album": "Blue",
            }],
        ),
    )

    batch = [empty_cs, s_a_cs, s_b_cs, s_a_uc, s_b_uc, call_fn, v08_msg]
    before_snapshot = to_message_dicts(batch)
    out = await simplifier.transform_to_transport(batch)
    # Input immutability
    assert to_message_dicts(batch) == before_snapshot
    # transform_to_inference is identity
    assert await simplifier.transform_to_inference(batch) == batch

    wire = to_message_dicts(out)
    # empty_cs untouched
    assert "catalogId" not in wire[0]["createSurface"]
    # s_a hoisted & stripped across createSurface + updateComponents
    assert wire[1]["createSurface"]["catalogId"] == basic.catalog_id
    assert "@catalogId" not in wire[1]["createSurface"]["components"][0]
    assert "@catalogId" not in wire[3]["updateComponents"]["components"][0]
    # s_b untouched
    assert "catalogId" not in wire[2]["createSurface"]
    assert wire[2]["createSurface"]["components"][0]["@catalogId"] == basic.catalog_id
    assert (
        wire[4]["updateComponents"]["components"][0]["@catalogId"] == _MUSIC_CATALOG_ID
    )
    # callRendererFunction.callFunction.catalogId preserved
    assert (
        wire[5]["callRendererFunction"]["callFunction"]["catalogId"] == basic.catalog_id
    )
    # v0.8 untouched
    assert out[6] is v08_msg


@pytest.mark.asyncio
async def test_simplifier_express_create_stream_integration():
    """DefaultCatalogSimplifier works cleanly with ExpressFormatFactory and create_stream()."""
    basic = BasicCatalog(ProtocolVersion.V1_0)

    @macro
    async def HeroCard(title: str) -> builder_v1_0.Card:
        return builder_v1_0.Card(child=builder_v1_0.Text(text=title))

    proc = A2uiRequestProcessor(
        catalogs=[basic],
        format_factory=ExpressFormatFactory(),
        transformers=[
            DefaultCatalogSimplifier(),
            MacroExpander([HeroCard]),
        ],
    )
    express_text = (
        "<a2ui>\n"
        'surface("hero", catalog="https://a2ui.org/catalogs/macros")\n'
        'root = HeroCard(title="Hello Stream")\n'
        "</a2ui>"
    )
    all_messages = []
    stream = proc.create_stream()
    for i in range(0, len(express_text), 17):
        for part in await stream.feed(express_text[i : i + 17]):
            if isinstance(part, A2uiPart):
                all_messages.extend(part.a2ui)
    for part in await stream.close():
        if isinstance(part, A2uiPart):
            all_messages.extend(part.a2ui)

    wire = to_message_dicts(all_messages)
    cs_msgs = [m for m in wire if "createSurface" in m]
    assert len(cs_msgs) == 1
    assert cs_msgs[0]["createSurface"]["catalogId"] == basic.catalog_id
    all_comps = [
        c
        for m in wire
        for c in (
            m.get("createSurface", {}).get("components")
            or m.get("updateComponents", {}).get("components")
            or []
        )
    ]
    assert all_comps
    assert all("@catalogId" not in c for c in all_comps)

    mp = MessageProcessor(
        [basic],
        options=MessageProcessorOptions(validation_config=STRICT_VALIDATION),
    )
    mp.process_messages(wire)
