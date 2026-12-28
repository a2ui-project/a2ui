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

"""Unit tests for incremental streaming of A2UI Express DSL responses."""

import pytest

from a2ui.core import A2uiIntegrityError
from a2ui.core import A2uiParseError
from a2ui.core import Catalog
from a2ui.core import MessageProcessor
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.express import DEFAULT_EXPRESS_PROGRESSIVE_KEYS
from a2ui.inference_formats.express import ExpressFormat
from a2ui.inference_formats.express import ExpressFormatFactory
from a2ui.inference_formats.express import ExpressParser
from a2ui.inference_formats.express.compiler import ExpressCompiler
from a2ui.inference_formats.express.compiler import ExpressScopeSession
from a2ui.inference_formats.express.response_stream import heal_progressive_fragment
from a2ui.inference_formats.express.response_stream import split_complete_statements
from a2ui.parser import A2uiCompilationError
from a2ui.parser import A2uiCompilationParseError
from a2ui.parser import TextPart
from a2ui.utils import RendererState


def _dump(parts):
    return [
        part.text
        if isinstance(part, TextPart)
        else [m.model_dump(by_alias=True, exclude_none=True) for m in part.a2ui]
        for part in parts
    ]


def test_split_complete_statements_handles_multiline_and_semicolons():
    buffer = (
        'surface("main")\n'
        "root = Column(\n"
        "  [t1, t2]\n"
        ")\n"
        't1 = Text("a"); t2 = Text("b")\n'
        't3 = Text("unclosed'
    )
    prefix, remainder = split_complete_statements(buffer)
    assert prefix == (
        'surface("main")\n'
        "root = Column(\n"
        "  [t1, t2]\n"
        ")\n"
        't1 = Text("a"); t2 = Text("b")\n'
    )
    assert remainder == 't3 = Text("unclosed'


def test_split_complete_statements_requires_identifier_boundary_for_raw_strings():
    # An identifier ending in `r`/`R` followed by `"` is not a raw string prefix.
    unclosed = 'x = bar"escaped \\";'
    assert split_complete_statements(unclosed) == ("", unclosed)

    unicode_unclosed = 'x = \U0001d400R"escaped \\";'
    assert split_complete_statements(unicode_unclosed) == ("", unicode_unclosed)

    closed = 'x = bar"escaped \\";"\ny = Text("ok")\n'
    assert split_complete_statements(closed) == (closed, "")

    raw_closed = 'x = r"C:\\"\ny = Text("ok")\n'
    assert split_complete_statements(raw_closed) == (raw_closed, "")


def test_heal_progressive_fragment_heals_positional_keyword_and_path():
    from a2ui.inference_formats.express.compiler import ExpressCompiler

    catalog = BasicCatalog(ProtocolVersion.V0_9)
    helpers = ExpressCompiler([catalog]).helpers
    keys = DEFAULT_EXPRESS_PROGRESSIVE_KEYS
    assert (
        heal_progressive_fragment('  t1 = Text("Hel', helpers, keys)
        == '  t1 = Text("Hel")'
    )
    assert (
        heal_progressive_fragment(
            '  t1 = Text(usageHint="h1", text="Hel\\', helpers, keys
        )
        == '  t1 = Text(usageHint="h1", text="Hel")'
    )
    assert (
        heal_progressive_fragment('  $/text = "Dra', helpers, keys)
        == '  $/text = "Dra"'
    )
    # A data path whose last segment is not a progressive key is not healed.
    assert heal_progressive_fragment('  $/status = "act', helpers, keys) is None
    # Non-progressive key is not healed.
    assert (
        heal_progressive_fragment('  b = Button("Save", id="bt', helpers, keys) is None
    )
    # Disabled progressive keys heal nothing.
    assert heal_progressive_fragment('  t1 = Text("Hel', helpers, frozenset()) is None
    # Triple-quoted string ending with a quote escapes the trailing quote before closing.
    assert heal_progressive_fragment(
        '  t1 = Text("""Hello "', helpers, keys
    ) == '  t1 = Text("""Hello \\"""" )'.replace(" )", ")")
    # Standalone function call keyword argument is not healed as a component slot.
    assert (
        heal_progressive_fragment(
            '  openUrl(url="tel:+1555', helpers, frozenset({"url"})
        )
        is None
    )


def test_express_format_and_factory_expose_progressive_keys():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    factory = ExpressFormatFactory(progressive_keys={"text"})
    assert factory.progressive_keys == frozenset({"text"})
    fmt = factory.create_format([catalog])
    assert fmt.progressive_keys == frozenset({"text"})
    assert fmt.supports_streaming is True
    parser = fmt.create_parser()
    assert parser.progressive_keys == frozenset({"text"})
    assert parser.supports_streaming is True


def test_express_stream_unwrapped_mode():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream(wrapped=False)

    parts1 = stream.feed("root = Column([t1])\n")
    assert len(parts1) == 1
    msgs1 = [m.model_dump(by_alias=True, exclude_none=True) for m in parts1[0].a2ui]
    assert len(msgs1) == 2
    assert "createSurface" in msgs1[0]
    assert msgs1[1]["updateComponents"]["components"] == [
        {"id": "root", "component": "Column", "children": ["t1"]}
    ]

    parts2 = stream.feed('t1 = Text("Hello")\n')
    assert len(parts2) == 1
    msgs2 = [m.model_dump(by_alias=True, exclude_none=True) for m in parts2[0].a2ui]
    assert msgs2 == [{
        "version": "v0.9",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{"id": "t1", "component": "Text", "text": "Hello"}],
        },
    }]
    assert stream.close() == []


def test_express_stream_rolls_back_unemitted_chunk_and_marks_emitted_checked():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    state = RendererState([catalog])
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream(state=state)

    parts1 = stream.feed('<a2ui>\nsurface("s1")\nroot = Column([missing])\n')
    assert len(parts1) == 1
    assert state.get_surface("s1") is not None

    with pytest.raises(A2uiIntegrityError):
        stream.feed('surface("s2")\nroot = Text("Unemitted")\n</a2ui>')

    # Emitted surface s1 stays in state, while unemitted surface s2 from the
    # failing chunk is rolled back by the transaction.
    assert state.get_surface("s1") is not None
    assert state.get_surface("s2") is None


def test_express_stream_closes_after_mid_block_parse_error():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream()

    with pytest.raises(A2uiCompilationParseError):
        stream.feed("<a2ui>\nroot = (\n</a2ui>")

    with pytest.raises(ValueError, match="closed"):
        stream.feed('After <a2ui>\nroot = Text("ok")\n</a2ui>')
    assert stream.close() == []


def test_express_stream_coalesces_complete_and_healed_component_updates():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream()

    stream.feed('<a2ui>\nsurface("s1")\nroot = Column([t1, t2])\n')
    parts = stream.feed('t1 = Text("First")\nt2 = Text("Sec')
    assert len(parts) == 1
    msgs = [m.model_dump(by_alias=True, exclude_none=True) for m in parts[0].a2ui]
    assert msgs == [{
        "version": "v0.9",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [
                {"id": "t1", "component": "Text", "text": "First"},
                {"id": "t2", "component": "Text", "text": "Sec"},
            ],
        },
    }]
    stream.feed('ond")\n</a2ui>')
    assert stream.close() == []


def test_express_stream_discards_speculative_healed_update_rejected_by_renderer_state():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1", progressive_keys={"variant"})
    stream = parser.open_stream()

    # "h" is not a valid variant enum value, so RendererState rejects the
    # speculative healed update without aborting the stream or losing t1.
    parts1 = stream.feed(
        '<a2ui>\nsurface("s1")\nroot = Column([t1, t2])\n'
        't1 = Text("First")\nt2 = Text("Second", variant="h'
    )
    assert len(parts1) == 1
    msgs1 = [m.model_dump(by_alias=True, exclude_none=True) for m in parts1[0].a2ui]
    assert len(msgs1) == 2
    assert "createSurface" in msgs1[0]
    assert msgs1[1]["updateComponents"]["components"] == [
        {"id": "root", "component": "Column", "children": ["t1", "t2"]},
        {"id": "t1", "component": "Text", "text": "First"},
    ]

    parts2 = stream.feed('1")\n</a2ui>')
    assert len(parts2) == 1
    msgs2 = [m.model_dump(by_alias=True, exclude_none=True) for m in parts2[0].a2ui]
    assert msgs2 == [{
        "version": "v0.9",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{
                "id": "t2",
                "component": "Text",
                "text": "Second",
                "variant": "h1",
            }],
        },
    }]
    assert stream.close() == []


def test_express_stream_unclosed_wrapped_block_raises_parse_error_on_close():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    state = RendererState([catalog])
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream(state=state)

    parts = stream.feed('<a2ui>\nsurface("s1")\nroot = Text("Ready")\n')
    assert len(parts) == 1
    assert state.get_surface("s1") is not None

    with pytest.raises(A2uiParseError):
        stream.close()
    assert state.get_surface("s1") is not None


def _stream_by_size(parser: ExpressParser, response: str, size: int):
    stream = parser.open_stream()
    out = []
    for i in range(0, len(response), size):
        out.extend(stream.feed(response[i : i + size]))
    out.extend(stream.close())
    return out


def _coalesce_text(parts):
    from a2ui.parser import TextPart

    out = []
    for part in parts:
        if isinstance(part, TextPart) and out and isinstance(out[-1], TextPart):
            out[-1] = TextPart(text=out[-1].text + part.text)
        else:
            out.append(part)
    return out


def test_express_stream_outer_fences_and_inline_backticks_chunk_invariance():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1", progressive_keys=frozenset())
    response = (
        'Intro with `inline` code:\n```a2ui\n<a2ui>\nsurface("s1")\nroot ='
        ' Text("One")\n</a2ui>\n```\n`<a2ui>`\nsurface("s1",'
        " update=true)\n$/title ="
        ' "Two"\n`</a2ui>`\n```a2ui\n<a2ui>\nsurface("s1", update=true)\n$/title'
        ' = "Three"\n</a2ui>\n```\nDone.'
    )
    expected = _dump(parser.parse_response(response))
    for size in (1, 2, 3, 5, 11, len(response)):
        streamed = _dump(_coalesce_text(_stream_by_size(parser, response, size)))
        assert streamed == expected


def test_express_stream_keeps_prose_code_block_before_a2ui_block():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1", progressive_keys=frozenset())
    response = (
        'Run:\n```sh\nls\n```\nAnd UI:\n<a2ui>\nsurface("s1")\nroot ='
        ' Text("Hi")\n</a2ui>'
    )
    assert _dump(_coalesce_text(_stream_by_size(parser, response, 2))) == _dump(
        parser.parse_response(response)
    )


def test_express_stream_holds_partial_open_tag_with_angle_bracket_in_attribute():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1", progressive_keys=frozenset())
    stream = parser.open_stream()
    assert _dump(stream.feed('Before <a2ui x="1 < 2"')) == ["Before"]
    assert len(stream.feed('>\nsurface("s1")\nroot = Text("Hi")\n</a2ui>')) == 1
    assert stream.close() == []


def test_express_stream_wraps_non_a2ui_error_from_compile():
    catalog = BasicCatalog(ProtocolVersion.V0_9)

    class BrokenParser(ExpressParser):

        def compile(self, format_content: str, *, is_final: bool = True):
            raise TypeError("unexpected")

    broken = BrokenParser([catalog], surface_id="s1", progressive_keys=frozenset())
    stream = broken.open_stream()
    with pytest.raises(A2uiCompilationError):
        stream.feed('<a2ui>surface("s1")</a2ui>')


def test_express_stream_two_scopes_same_block_restores_superseded_component():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    state = RendererState([catalog])
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream(state=state)

    parts1 = stream.feed(
        '<a2ui>\nsurface("s1")\nroot = Column([hdr, body])\nhdr = Text("V1")\n'
        'body = Text("Initial")\nsurface("s1", update=true)\nhdr = Text("Hel'
    )
    assert len(parts1) == 1
    parts2 = stream.feed('lo", id="body")\n</a2ui>')
    assert len(parts2) == 1
    msgs2 = [m.model_dump(by_alias=True, exclude_none=True) for m in parts2[0].a2ui]
    # Scope 1's hdr ("V1") is re-emitted alongside body ("Hello") so a
    # downstream wire consumer does not stay stuck on the provisional "Hel".
    assert msgs2 == [{
        "version": "v0.9",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [
                {"id": "body", "component": "Text", "text": "Hello"},
                {"id": "hdr", "component": "Text", "text": "V1"},
            ],
        },
    }]
    surface = state.get_surface("s1")
    assert surface is not None
    assert surface.components_model.get("hdr").properties["text"] == "V1"
    assert surface.components_model.get("body").properties["text"] == "Hello"


def test_express_stream_triple_quote_and_raw_triple_quote_healing():
    from a2ui.inference_formats.express.compiler import ExpressCompiler

    catalog = BasicCatalog(ProtocolVersion.V0_9)
    compiler = ExpressCompiler([catalog], version=ProtocolVersion.V0_9)
    assert (
        heal_progressive_fragment(
            'root = Text("""',
            compiler.helpers,
            frozenset({"text"}),
        )
        == 'root = Text("""""")'
    )
    assert (
        heal_progressive_fragment(
            'root = Text(r"""',
            compiler.helpers,
            frozenset({"text"}),
        )
        == 'root = Text(r"""""")'
    )
    assert (
        heal_progressive_fragment(
            'root = Text(r"""Hello "',
            compiler.helpers,
            frozenset({"text"}),
        )
        is None
    )


def test_express_stream_scanner_chunk_boundaries_for_raw_strings_and_comments():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1", progressive_keys=frozenset())
    response = (
        '<a2ui>\nsurface("s1")\n'
        '// comment with " quote\n'
        '-- sql comment with " quote\n'
        '/* block comment with </a2ui> and " quote */\n'
        'root = Text(r"raw </a2ui> text")\n'
        "</a2ui>\nAfter"
    )
    expected = _dump(_coalesce_text(_stream_by_size(parser, response, len(response))))
    for size in (1, 2, 3, 4, 7):
        assert (
            _dump(_coalesce_text(_stream_by_size(parser, response, size))) == expected
        )


def test_express_stream_inline_counter_shift_invalidates_cached_inline_ids():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="s1", progressive_keys=frozenset())
    stream = parser.open_stream()

    # Step 1: `a` is held waiting on `msg`; `root` is ready and its inline child
    # inside Column's list temporarily takes `_inline_1`.
    parts1 = stream.feed(
        '<a2ui>\nsurface("s1")\n'
        "a = Card(Column([Text(msg)]))\n"
        'root = Column([a, Text("Ready")])\n'
    )
    assert len(parts1) == 1

    # Step 2: `msg` arrives, so `a` compiles first and takes `_inline_1`, while
    # `root` re-compiles with `_inline_2` instead of reusing a stale cache entry.
    parts2 = stream.feed('msg = "Resolved"\n</a2ui>')
    assert len(parts2) == 1
    assert stream.close() == []


def test_express_stream_waits_for_deferred_surface_extensions_variable():
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    parser = ExpressParser([catalog], surface_id="s1")
    stream = parser.open_stream()

    parts1 = stream.feed(
        '<a2ui>\nsurface("s1", extensions=ext)\nroot = Text("Hello")\n'
    )
    assert parts1 == []

    parts2 = stream.feed('ext = {surfaceTheme: "dark"}\n</a2ui>')
    assert len(parts2) == 1
    msgs = [m.model_dump(by_alias=True, exclude_none=True) for m in parts2[0].a2ui]
    assert msgs == [{
        "version": "1.0",
        "createSurface": {
            "surfaceId": "s1",
            "catalogId": catalog.catalog_id,
            "components": [{"id": "root", "component": "Text", "text": "Hello"}],
            "metadata": {"extensions": {"surfaceTheme": "dark"}},
        },
    }]
    assert stream.close() == []


def test_express_stream_rejects_surface_extensions_on_non_creating_scope():
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    state = RendererState([catalog])
    parser = ExpressParser([catalog], surface_id="s1")
    seed_stream = parser.open_stream(state=state)
    seed_stream.feed('<a2ui>\nsurface("s1")\nroot = Text("Initial")\n</a2ui>')
    assert seed_stream.close() == []

    update_stream = parser.open_stream(state=state)
    assert (
        update_stream.feed(
            '<a2ui>\nsurface("s1", extensions={surfaceTheme: "dark"})\n'
            'c1 = Text("Updated")\n'
        )
        == []
    )
    with pytest.raises(A2uiCompilationError, match="surface-creating scope"):
        update_stream.feed("</a2ui>")

    data_only_stream = parser.open_stream()
    with pytest.raises(A2uiCompilationError, match="surface-creating scope"):
        data_only_stream.feed(
            '<a2ui>\nsurface("s1", extensions={surfaceTheme: "dark"})\n'
            '$/user = "Alice"\n</a2ui>'
        )


def test_express_stream_emits_update_components_for_rootless_component_scope():
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    compiler = ExpressCompiler([catalog], version="1.0")
    session = ExpressScopeSession(compiler, surface_id="s1", version="1.0")
    assert (
        session.compile_step(
            'c1 = Text("Updated")\n', is_final=False, existing_surfaces=()
        )
        == []
    )
    assert session.compile_step(
        'c1 = Text("Updated")\n', is_final=True, existing_surfaces=()
    ) == [{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{"id": "c1", "component": "Text", "text": "Updated"}],
        },
    }]

    state = RendererState([catalog])
    parser = ExpressParser([catalog], surface_id="s1")

    seed = parser.open_stream(state=state)
    seed.feed('<a2ui>\nsurface("s1")\nroot = Column([c1])\nc1 = Text("Old")\n</a2ui>')
    assert seed.close() == []

    # Wrapped rootless scope updates the existing surface on block close.
    update_stream = parser.open_stream(state=state)
    assert update_stream.feed("<a2ui>\nc1 = Text(label)\n") == []
    parts = update_stream.feed('label = "Updated"\n</a2ui>')
    assert len(parts) == 1
    msgs = [m.model_dump(by_alias=True, exclude_none=True) for m in parts[0].a2ui]
    assert msgs == [{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{"id": "c1", "component": "Text", "text": "Updated"}],
        },
    }]
    assert update_stream.close() == []

    # Unwrapped rootless scope emits updateComponents and closes cleanly.
    unwrapped = parser.open_stream(wrapped=False, state=state)
    assert unwrapped.feed('surface("s1")\nc1 = Text(label)\n') == []
    ready_parts = unwrapped.feed('label = "Again"')
    assert len(ready_parts) == 1
    ready_msgs = [
        m.model_dump(by_alias=True, exclude_none=True) for m in ready_parts[0].a2ui
    ]
    assert ready_msgs == [{
        "version": "1.0",
        "updateComponents": {
            "surfaceId": "s1",
            "components": [{"id": "c1", "component": "Text", "text": "Again"}],
        },
    }]
    assert unwrapped.close() == []


def _snapshot_surface_components(surface) -> list[dict]:
    if surface is None:
        return []
    cm = surface.components_model
    out = []
    for cid in cm.keys:
        comp = cm.get(cid)
        out.append({
            "id": comp.id,
            "type": comp.type,
            "catalog_id": comp.catalog.catalog_id if comp.catalog else None,
            "properties": comp.properties,
            "metadata": comp.metadata,
        })
    return out


def test_express_stream_superseded_baseline_reemits_and_matches_client():
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    parser = ExpressParser([catalog], surface_id="s1")
    create_block = (
        '<a2ui>\nsurface("s1")\nroot = Column([hdr, body])\n'
        'hdr = Text("Header")\nbody = Text("Initial")\n</a2ui>'
    )
    update_chunks = [
        '<a2ui>\nsurface("s1", update=true)\nhdr = Text("Upd',
        'ated", id="body")\n</a2ui>',
    ]

    for responses in (
        [[create_block, *update_chunks]],
        [[create_block], update_chunks],
    ):
        state = RendererState([catalog])
        client = MessageProcessor([catalog])
        all_sent = []
        for chunks in responses:
            stream = parser.open_stream(state=state)
            for chunk in chunks:
                for part in stream.feed(chunk):
                    if not isinstance(part, TextPart):
                        dumped = [
                            m.model_dump(by_alias=True, exclude_none=True)
                            for m in part.a2ui
                        ]
                        client.process_messages(dumped)
                        all_sent.extend(dumped)
                assert _snapshot_surface_components(
                    state.get_surface("s1")
                ) == _snapshot_surface_components(client.model.get_surface("s1"))
            assert stream.close() == []

        assert all_sent[-1] == {
            "version": "1.0",
            "updateComponents": {
                "surfaceId": "s1",
                "components": [
                    {"id": "body", "component": "Text", "text": "Updated"},
                    {"id": "hdr", "component": "Text", "text": "Header"},
                ],
            },
        }
        assert (
            state.get_surface("s1").components_model.get("hdr").properties["text"]
            == "Header"
        )
        assert (
            client.model.get_surface("s1")
            .components_model.get("hdr")
            .properties["text"]
            == "Header"
        )


def test_express_stream_superseded_new_provisional_id_stays_in_sync_with_client():
    catalog = BasicCatalog(ProtocolVersion.V0_9)
    parser = ExpressParser([catalog], surface_id="demo")
    state = RendererState([catalog])
    client = MessageProcessor([catalog])

    for chunks in (
        [
            '<a2ui>\nsurface("demo")\nroot = Column([title_heading])\n'
            'title_heading = Text("Hello", id="title-heading")\n</a2ui>'
        ],
        [
            '<a2ui>\nsurface("demo", update=true)\ntitle_heading = Text("Welcome ab',
            'oard", id="title-heading")\n</a2ui>',
        ],
    ):
        stream = parser.open_stream(state=state)
        for chunk in chunks:
            for part in stream.feed(chunk):
                if not isinstance(part, TextPart):
                    client.process_messages([
                        m.model_dump(by_alias=True, exclude_none=True)
                        for m in part.a2ui
                    ])
            assert _snapshot_surface_components(
                state.get_surface("demo")
            ) == _snapshot_surface_components(client.model.get_surface("demo"))
        assert stream.close() == []

    assert (
        state.get_surface("demo")
        .components_model.get("title-heading")
        .properties["text"]
        == "Welcome aboard"
    )
    assert (
        state.get_surface("demo")
        .components_model.get("title_heading")
        .properties["text"]
        == "Welcome ab"
    )


def test_express_stream_superseded_baseline_preserves_catalog_and_metadata():
    basic = BasicCatalog(ProtocolVersion.V1_0)
    secondary = Catalog.from_json(
        {
            "catalogId": "https://example.com/custom-v1.json",
            "protocolVersion": "1.0",
            "components": {
                "Badge": {
                    "type": "object",
                    "properties": {
                        "component": {"const": "Badge"},
                        "label": {"type": "string"},
                    },
                    "required": ["component", "label"],
                }
            },
        },
        protocol_version=ProtocolVersion.V1_0,
    )
    catalogs = [basic, secondary]
    parser = ExpressParser(catalogs, surface_id="s1")
    state = RendererState(catalogs)
    client = MessageProcessor(catalogs)

    stream1 = parser.open_stream(state=state)
    for part in stream1.feed(
        '<a2ui>\nsurface("s1")\nroot = Column([hdr, body])\n'
        'hdr = Badge(label="Orig", extensions={tag: "v1"})\n'
        'body = Text("Initial")\n</a2ui>'
    ):
        if not isinstance(part, TextPart):
            client.process_messages(
                [m.model_dump(by_alias=True, exclude_none=True) for m in part.a2ui]
            )
    assert stream1.close() == []

    stream2 = parser.open_stream(state=state)
    for chunk in (
        '<a2ui>\nsurface("s1", update=true)\nhdr = Text("Upd',
        'ated", id="body")\n</a2ui>',
    ):
        for part in stream2.feed(chunk):
            if not isinstance(part, TextPart):
                client.process_messages(
                    [m.model_dump(by_alias=True, exclude_none=True) for m in part.a2ui]
                )
        assert _snapshot_surface_components(
            state.get_surface("s1")
        ) == _snapshot_surface_components(client.model.get_surface("s1"))
    assert stream2.close() == []

    restored_hdr = client.model.get_surface("s1").components_model.get("hdr")
    assert restored_hdr.type == "Badge"
    assert restored_hdr.catalog.catalog_id == secondary.catalog_id
    assert restored_hdr.properties == {"label": "Orig"}
    assert restored_hdr.metadata == {"extensions": {"tag": "v1"}}


def test_express_stream_superseded_baseline_before_delete_surface():
    catalog = BasicCatalog(ProtocolVersion.V1_0)
    parser = ExpressParser([catalog], surface_id="s1")
    state = RendererState([catalog])
    client = MessageProcessor([catalog])

    stream = parser.open_stream(state=state)
    for chunk in (
        (
            '<a2ui>\nsurface("s1")\nroot = Column([hdr, body])\n'
            'hdr = Text("Header")\nbody = Text("Initial")\n</a2ui>'
        ),
        '<a2ui>\nsurface("s1", update=true)\nhdr = Text("Upd',
        'ated", id="body")\ndeleteSurface("s1")\n</a2ui>',
    ):
        for part in stream.feed(chunk):
            if not isinstance(part, TextPart):
                client.process_messages(
                    [m.model_dump(by_alias=True, exclude_none=True) for m in part.a2ui]
                )
        assert _snapshot_surface_components(
            state.get_surface("s1")
        ) == _snapshot_surface_components(client.model.get_surface("s1"))
    assert stream.close() == []
    assert state.get_surface("s1") is None
    assert client.model.get_surface("s1") is None
