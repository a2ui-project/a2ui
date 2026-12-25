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


import pytest
from a2ui.core import A2uiValidationError, Catalog
from a2ui.core.basic_catalog import BasicCatalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.direct_json import (
    DEFAULT_PROGRESSIVE_KEYS,
    DEFAULT_WORKFLOW_RULES,
    DirectJsonFormat,
    DirectJsonParser,
)
from a2ui.utils import resolve_catalogs
from a2ui.inference_formats.express import ExpressFormat, ExpressParser
from a2ui.inference_formats.experimental.elemental import (
    ElementalFormat,
    ElementalParser,
)


@pytest.fixture
def test_catalog():
    return Catalog.from_json(
        {
            "catalogId": "https://a2ui.org/test_catalog",
            "components": {
                "Text": {
                    "properties": {"text": {"type": "string", "positionalIndex": 0}}
                }
            },
            "functions": {
                "openUrl": {
                    "properties": {"url": {"type": "string", "positionalIndex": 0}}
                }
            },
        },
        protocol_version=ProtocolVersion.V0_9,
    )


def test_schema_strategy_prompt_generation(test_catalog):
    from a2ui.processor import CatalogConfig, InMemoryCatalogProvider

    config = CatalogConfig(
        InMemoryCatalogProvider(
            test_catalog.to_json(), protocol_version=ProtocolVersion.V0_9
        ).load()
    )
    catalogs = resolve_catalogs(
        [config],
        {"v0.9": {"supportedCatalogIds": ["https://a2ui.org/test_catalog"]}},
    )

    direct_json_format = DirectJsonFormat(catalogs)
    prompt = direct_json_format.prompt_generator.generate()
    assert "### Catalog Schema:" in prompt


def test_schema_strategy_prompt_shows_the_protocol_schemas_once(test_catalog):
    direct_json_format = DirectJsonFormat(
        [test_catalog, BasicCatalog(ProtocolVersion.V0_9)]
    )

    prompt = direct_json_format.prompt_generator.generate()
    base_rules = direct_json_format.prompt_generator.generate_base_rules()
    instructions = direct_json_format.prompt_generator.generate_catalog_instructions()

    for text in (prompt, base_rules + instructions):
        assert text.count("### Agent to Renderer Schema:") == 1
        assert text.count("### Common Types Schema:") <= 1
        assert text.count("### Catalog Schema:") == 2


def test_schema_strategy_base_rules_hold_the_protocol_schemas(test_catalog):
    generator = DirectJsonFormat(
        [test_catalog, BasicCatalog(ProtocolVersion.V0_9)]
    ).prompt_generator

    base_rules = generator.generate_base_rules()
    assert base_rules.startswith(DEFAULT_WORKFLOW_RULES)
    assert "### Agent to Renderer Schema:" in base_rules
    assert "### Catalog Schema:" not in base_rules

    for catalog in (None, test_catalog):
        instructions = generator.generate_catalog_instructions(catalog=catalog)
        assert "### Agent to Renderer Schema:" not in instructions
        assert "### Common Types Schema:" not in instructions
    assert (
        generator.generate_catalog_instructions(catalog=test_catalog).count(
            "### Catalog Schema:"
        )
        == 1
    )


@pytest.mark.parametrize(
    "version, has_rule",
    [(ProtocolVersion.V0_9, False), (ProtocolVersion.V1_0, True)],
)
def test_schema_strategy_base_rules_state_the_component_id_rule_from_v1_0(
    version, has_rule
):
    # v1.0 validators require UAX #31 component IDs; earlier versions allow
    # hyphens, so only v1.0 prompts carry the rule.
    rules = DirectJsonFormat(
        [BasicCatalog(version)]
    ).prompt_generator.generate_base_rules()

    assert ("Component IDs MUST be identifiers" in rules) is has_rule
    assert rules.startswith(DEFAULT_WORKFLOW_RULES)


def test_schema_strategy_base_rules_keep_only_the_allowed_messages(
    test_catalog,
):
    generator = DirectJsonFormat([test_catalog]).prompt_generator
    pruned_generator = DirectJsonFormat(
        [test_catalog], allowed_messages=["CreateSurfaceMessage"]
    ).prompt_generator

    every_message = generator.generate_base_rules()
    overridden = generator.generate_base_rules(
        allowed_messages=["CreateSurfaceMessage"]
    )

    assert "UpdateDataModelMessage" in every_message
    assert "CreateSurfaceMessage" in overridden
    assert "UpdateDataModelMessage" not in overridden
    # The generator's own allowlist is the default, and the argument overrides it.
    assert pruned_generator.generate_base_rules() == overridden
    assert (
        pruned_generator.generate_base_rules(
            allowed_messages=["CreateSurfaceMessage", "UpdateDataModelMessage"]
        ).count("UpdateDataModelMessage")
        > 0
    )


def test_schema_parser(test_catalog):
    parser = DirectJsonParser([test_catalog])
    parsed = parser.parse_response(
        '<a2ui-json>[{"version": "v0.9", "createSurface": {"surfaceId": "main",'
        ' "catalogId": "https://a2ui.org/test_catalog"}}]</a2ui-json>'
    )
    assert len(parsed) == 1
    assert parsed[0].a2ui is not None


def test_schema_parser_rejects_an_invalid_payload(test_catalog):
    parser = DirectJsonParser([test_catalog])
    with pytest.raises(A2uiValidationError):
        parser.parse_response(
            '<a2ui-json>[{"version": "v0.9", "createSurface": {"surfaceId": "main",'
            ' "catalogId": "https://a2ui.org/test_catalog"}}, {"version": "v0.9",'
            ' "updateComponents": {"surfaceId": "main", "components": [{"id":'
            ' "root", "component": "Unknown"}]}}]</a2ui-json>'
        )


def test_schema_parser_with_nested_close_tag(test_catalog):
    parser = DirectJsonParser([test_catalog])
    # The JSON string literal itself contains '</a2ui-json>'
    response = (
        '<a2ui-json>[{\n  "version": "v0.9",\n  "createSurface": {\n   '
        ' "surfaceId": "main",\n    "catalogId":'
        ' "https://a2ui.org/test_catalog"\n  }\n}, {\n  "version": "v0.9",\n '
        ' "updateComponents": {\n    "surfaceId": "main",\n    "components": [{\n'
        '      "id": "root",\n      "component": "Text",\n      "text": "This is'
        ' a literal close tag: </a2ui-json> inside a string."\n    }]\n '
        " }\n}]</a2ui-json>"
    )
    parsed = parser.parse_response(response)
    assert len(parsed) == 1
    assert parsed[0].a2ui is not None
    dump = parsed[0].a2ui[1].model_dump(by_alias=True, exclude_none=True)
    assert dump["updateComponents"]["components"][0]["text"] == (
        "This is a literal close tag: </a2ui-json> inside a string."
    )


def test_direct_json_parser_extracts_tagged_block(test_catalog, monkeypatch):
    monkeypatch.setenv("A2UI_VERSION_1_0", "true")
    parser = DirectJsonFormat([test_catalog]).create_parser()
    parsed = parser.parse_response(
        '<a2ui-json>[{"version": "v0.9", "createSurface": {"surfaceId": "main",'
        ' "catalogId": "https://a2ui.org/test_catalog"}}]</a2ui-json>'
    )
    a2ui_parts = [p for p in parsed if p.a2ui is not None]
    assert len(a2ui_parts) == 1


def test_supports_streaming_property(test_catalog):
    from a2ui.processor import CatalogConfig, InMemoryCatalogProvider

    config = CatalogConfig(
        InMemoryCatalogProvider(
            test_catalog.to_json(), protocol_version=ProtocolVersion.V0_9
        ).load()
    )

    # 1. DirectJsonFormat parser supports streaming
    direct_json_fmt = DirectJsonFormat([config.transformed_catalog])
    assert direct_json_fmt.supports_streaming is True
    assert direct_json_fmt.create_parser().supports_streaming is True

    # 2. ExpressFormat parser supports streaming
    express_fmt = ExpressFormat([test_catalog])
    assert express_fmt.supports_streaming is True
    assert express_fmt.create_parser().supports_streaming is True

    # 3. ElementalFormat parser does not support streaming
    elemental_fmt = ElementalFormat([test_catalog])
    assert elemental_fmt.supports_streaming is False
    assert elemental_fmt.create_parser().supports_streaming is False


def test_open_stream_raises_not_implemented(test_catalog):
    from a2ui.inference_formats.express import ExpressResponseStream

    express_parser = ExpressParser([test_catalog])
    assert isinstance(express_parser.open_stream(), ExpressResponseStream)

    elemental_parser = ElementalParser([test_catalog])
    with pytest.raises(NotImplementedError) as exc_info:
        elemental_parser.open_stream()
    assert "Streaming is not supported by ElementalParser" in str(exc_info.value)


def test_direct_json_round_trips_multiple_decompiled_blocks() -> None:
    from a2ui.inference_formats import to_message_models

    catalog = BasicCatalog(ProtocolVersion.V1_0)
    parser = DirectJsonParser([catalog])
    create = to_message_models([{
        "version": "1.0",
        "createSurface": {"surfaceId": "main", "catalogId": catalog.catalog_id},
    }])
    delete = to_message_models(
        [{"version": "1.0", "deleteSurface": {"surfaceId": "main"}}]
    )

    wrapped = parser.wrap_decompiled_blocks([
        parser.decompile(create),
        parser.decompile(delete),
    ])

    assert [part.a2ui for part in parser.parse_response(wrapped)] == [create, delete]
    assert parser.wrap_decompiled_blocks([]) == ""


def test_decompiler_delegation(test_catalog):
    from a2ui.inference_formats._shared import to_message_models
    from a2ui.processor import CatalogConfig

    config = CatalogConfig(test_catalog)
    # Verify Direct JSON Parser Decompile
    direct_json_fmt = DirectJsonFormat([config.transformed_catalog])
    payload = {
        "version": "v0.9",
        "createSurface": {
            "surfaceId": "main",
            "catalogId": "https://a2ui.org/test_catalog",
        },
    }
    direct_decompile = direct_json_fmt.create_parser().decompile(
        to_message_models([payload])
    )
    assert "createSurface" in direct_decompile
    assert "main" in direct_decompile

    # Verify Express Parser Decompile
    express_fmt = ExpressFormat([test_catalog])
    expr_parser = express_fmt.create_parser()
    envelopes = [
        {
            "version": "v0.9",
            "createSurface": {
                "surfaceId": "main",
                "catalogId": "https://a2ui.org/test_catalog",
            },
        },
        {
            "version": "v0.9",
            "updateComponents": {
                "surfaceId": "main",
                "components": [{
                    "id": "root",
                    "component": "Text",
                    "text": "Hello World",
                }],
            },
        },
    ]
    decompiled_dsl = expr_parser.decompile(to_message_models(envelopes))
    assert 'root = Text("Hello World")' in decompiled_dsl

    # Verify wrap_decompiled_blocks implementation
    assert (
        expr_parser.wrap_decompiled_blocks(["a = 1", "b = 2"])
        == "<a2ui>\na = 1\nb = 2\n</a2ui>"
    )

    # A generator whose hooks render nothing renders an empty snippet.
    from a2ui.prompt import PromptGenerator

    class DummyPromptGenerator(PromptGenerator):

        @property
        def catalogs(self):
            return []

    assert DummyPromptGenerator().generate() == ""

    # Verify invalid catalog_id check
    from a2ui.core import A2uiCatalogError
    from a2ui.processor import InMemoryCatalogProvider

    with pytest.raises(A2uiCatalogError) as ctx:
        _ = InMemoryCatalogProvider({"catalogId": 12345}, protocol_version="1.0").load()
    assert "not a non-empty string" in str(ctx.value)

    # An empty allowlist keeps nothing. Keeping everything means not pruning.
    from a2ui.catalog_transformers import ComponentPruningTransformer
    from a2ui.utils import prune_messages_schema

    assert not ComponentPruningTransformer([]).transform(test_catalog).components
    assert prune_messages_schema({}, "0.9", []) == {}


def test_direct_json_prompt_describes_every_catalog():
    catalogs = [
        Catalog.from_json(
            {"catalogId": catalog_id, "components": {}}, protocol_version="0.9"
        )
        for catalog_id in ("a", "b")
    ]
    direct_json_format = DirectJsonFormat(catalogs)

    prompt = direct_json_format.prompt_generator.generate()

    assert '"catalogId":"a"' in prompt
    assert '"catalogId":"b"' in prompt
    assert direct_json_format.catalogs == list(catalogs)
    assert direct_json_format.create_parser().catalogs == list(catalogs)


def test_direct_json_format_passes_all_catalogs_to_v1_0_parsers():
    catalogs = [
        Catalog.from_json(
            {"catalogId": catalog_id, "components": {}}, protocol_version="1.0"
        )
        for catalog_id in ("a", "b")
    ]
    direct_json_format = DirectJsonFormat(catalogs)

    assert direct_json_format.catalogs == list(catalogs)
    assert direct_json_format.create_parser().catalogs == list(catalogs)


_CUT_TEXT_CHUNK = (
    '<a2ui-json>[{"version": "v0.9", "createSurface": {"surfaceId": "s1",'
    ' "catalogId": "%s"}}, {"version": "v0.9", "updateComponents":'
    ' {"surfaceId": "s1", "components": [{"id": "root", "component": "Text",'
    ' "text": "Hel'
)


@pytest.mark.parametrize(
    ("progressive_keys", "healed"),
    [(DEFAULT_PROGRESSIVE_KEYS, True), (frozenset(), False)],
    ids=["default", "healing_off"],
)
def test_direct_json_format_progressive_keys_reach_its_parser(progressive_keys, healed):
    catalog = BasicCatalog("0.9")
    direct_json_format = DirectJsonFormat([catalog], progressive_keys=progressive_keys)

    parts = (
        direct_json_format.create_parser()
        .open_stream()
        .feed(_CUT_TEXT_CHUNK % catalog.catalog_id)
    )
    messages = [
        message.model_dump(by_alias=True, exclude_none=True)
        for part in parts
        for message in getattr(part, "a2ui", None) or []
    ]
    assert any("updateComponents" in message for message in messages) == healed
