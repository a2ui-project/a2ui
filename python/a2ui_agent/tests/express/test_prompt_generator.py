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

"""Unit tests focusing on the A2UI Express Prompt Generator."""

import json
import os
import tempfile
import unittest

from a2ui.core import Catalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.express import ExpressFormat


class TestExpressPromptGenerator(unittest.TestCase):
    """Test suite covering Express prompt generation, examples pruning, and validation."""

    def setUp(self):
        self.catalog = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://a2ui.org/test_catalog",
            catalog_schema={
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
        )
        self.tmp_dir = tempfile.TemporaryDirectory()

    def tearDown(self):
        self.tmp_dir.cleanup()

    def test_express_prompt_generator_property(self):
        express_format = ExpressFormat([self.catalog])
        generator = express_format.prompt_generator

        prompt = generator.generate()
        self.assertIn("# A2UI Express DSL Output Contract", prompt)
        self.assertIn("Text(", prompt)

    def test_express_allowed_messages_accepts_pascal_case_names(self):
        generator = ExpressFormat([self.catalog]).prompt_generator
        equivalents = [
            (["createSurface"], ["CreateSurfaceMessage"]),
            (["updateComponents"], ["UpdateComponentsMessage"]),
            (["updateDataModel"], ["UpdateDataModelMessage"]),
            (
                ["createSurface", "updateComponents"],
                ["CreateSurfaceMessage", "UpdateComponentsMessage"],
            ),
        ]
        for camel, pascal in equivalents:
            with self.subTest(allowed_messages=pascal):
                self.assertEqual(
                    generator.generate_base_rules(allowed_messages=pascal),
                    generator.generate_base_rules(allowed_messages=camel),
                )
        # The filtered rules differ from the unfiltered ones, so the equalities
        # above do not hold only because the names were ignored.
        self.assertNotEqual(
            generator.generate_base_rules(allowed_messages=["CreateSurfaceMessage"]),
            generator.generate_base_rules(),
        )

    def test_catalog_description_before_generate(self):
        express_format = ExpressFormat([self.catalog])
        generator = express_format.prompt_generator
        desc = generator.generate_catalog_instructions(include_schema=True)
        self.assertIn("Text(", desc)

    def test_express_allowed_components_pruning(self):
        from a2ui.catalog_transformers import ComponentPruningTransformer

        pruned_catalog = ComponentPruningTransformer(["Button"]).transform(self.catalog)
        express_format = ExpressFormat([pruned_catalog])
        generator = express_format.prompt_generator

        # Only allow other component tags, Text should be pruned out
        prompt = generator.generate()
        self.assertNotIn("Text(", prompt)

    def test_express_include_examples_transformation(self):
        from a2ui.inference_formats import to_message_models

        example_payload = {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "welcome",
                "catalogId": self.catalog.catalog_id,
                "components": [
                    {"id": "root", "component": "Text", "text": "Hello World"}
                ],
            },
        }
        md_content = (
            f"Some markdown text.\n\n```json\n{json.dumps(example_payload)}\n```\n"
        )
        md_file_path = os.path.join(self.tmp_dir.name, "examples.md")
        with open(md_file_path, "w", encoding="utf-8") as f:
            f.write(md_content)

        express_format = ExpressFormat(
            [self.catalog], examples=[to_message_models([example_payload])]
        )
        generator = express_format.prompt_generator

        prompt = generator.generate()

        # Verify examples are included and decompiled
        self.assertIn("### Examples:", prompt)
        self.assertIn('root = Text("Hello World")', prompt)

        # Also verify transform_examples on markdown content
        transformed = generator.transform_examples(md_content)
        self.assertIn('root = Text("Hello World")', transformed)

    def test_express_examples_validation(self):
        from a2ui.inference_formats import to_message_models
        from a2ui.utils import load_examples

        # Write a valid standard A2UI JSON example file
        example_payload = {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "welcome",
                "catalogId": self.catalog.catalog_id,
                "components": [
                    {"id": "root", "component": "Text", "text": "Hello World"}
                ],
            },
        }
        json_file_path = os.path.join(self.tmp_dir.name, "example_1.json")
        with open(json_file_path, "w", encoding="utf-8") as f:
            json.dump(example_payload, f)

        loaded_md = load_examples([self.catalog], self.tmp_dir.name, validate=True)
        express_format = ExpressFormat(
            [self.catalog], examples=[to_message_models([example_payload])]
        )
        generator = express_format.prompt_generator

        prompt = generator.generate()

        self.assertIn("### Examples:", prompt)
        self.assertIn("---BEGIN example_1---", generator.transform_examples(loaded_md))

    def test_express_transform_examples_edge_cases(self):
        """Test transform_examples with JSON array blocks, non-A2UI JSON, and invalid JSON."""
        express_format = ExpressFormat([self.catalog])
        generator = express_format.prompt_generator

        # 1. JSON array block
        array_md = (
            '```json\n[{"version": "1.0", "deleteSurface": {"surfaceId": "s1"}}]\n```'
        )
        trans_array = generator.transform_examples(array_md)
        self.assertIn('deleteSurface("s1")', trans_array)

        # 2. Non-A2UI JSON block
        non_a2ui_md = '```json\n{"foo": "bar"}\n```'
        self.assertEqual(generator.transform_examples(non_a2ui_md), non_a2ui_md)

        # 3. Invalid JSON block
        invalid_md = "```json\n{invalid}\n```"
        self.assertEqual(generator.transform_examples(invalid_md), invalid_md)

    def test_express_signatures_with_object_properties(self):
        """Test component signatures generation for object properties with map keys."""
        cat_map_obj = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://a2ui.org/map_catalog",
            catalog_schema={
                "catalogId": "https://a2ui.org/map_catalog",
                "components": {
                    "MapComp": {
                        "properties": {
                            "config": {
                                "type": "object",
                                "properties": {
                                    "key1": {
                                        "type": "string",
                                        "description": "Key 1 desc",
                                    },
                                },
                            }
                        }
                    }
                },
            },
        )
        fmt = ExpressFormat([cat_map_obj])
        sigs = fmt.prompt_generator.generate_catalog_instructions()
        self.assertIn("MapComp", sigs)
        self.assertIn("Map with keys:", sigs)

    def test_express_schema_helper_methods(self):
        from a2ui.inference_formats._shared import (
            CatalogSchemaHelper as ExpressCatalogSchemaHelper,
        )

        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test",
            catalog_schema={
                "catalogId": "test",
                "components": {
                    "Button": {
                        "description": "Button component",
                        "properties": {
                            "label": {"type": "string"},
                            "action": {"$ref": "common_types.json#/$defs/Action"},
                            "children": {"$ref": "common_types.json#/$defs/ChildList"},
                            "child": {"$ref": "common_types.json#/$defs/Child"},
                        },
                    },
                    "Card": {
                        "properties": {
                            "content": {
                                "oneOf": [
                                    {"$ref": "common_types.json#/$defs/ChildList"}
                                ]
                            }
                        }
                    },
                },
                "functions": {
                    "openUrl": {
                        "description": "Opens URL",
                        "properties": {
                            "args": {"properties": {"url": {"type": "string"}}}
                        },
                    }
                },
            },
        )
        helper = ExpressCatalogSchemaHelper(cat)
        self.assertEqual(helper.get_component_description("Button"), "Button component")
        self.assertEqual(helper.get_function_description("openUrl"), "Opens URL")
        self.assertEqual(helper.get_property_type("Button", "action"), "Action")
        self.assertEqual(helper.get_property_type("Button", "children"), "ChildList")
        self.assertEqual(helper.get_property_type("Button", "child"), "Child")
        self.assertEqual(helper.get_property_type("Card", "content"), "ChildList")
        self.assertEqual(
            helper.get_function_property_schema("openUrl", "url"),
            {"type": "string"},
        )

    def test_express_standalone_call_rule_lists_only_agent_callable_functions(self):
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="conformance/allowed_callers",
            catalog_schema={
                "catalogId": "conformance/allowed_callers",
                "protocolVersion": "1.0",
                "components": {
                    "Text": {
                        "properties": {
                            "component": {"const": "Text"},
                            "text": {"type": "string"},
                        },
                        "required": ["component", "text"],
                    }
                },
                "functions": {
                    "notifyAgent": {
                        "returnType": "void",
                        "allowedCallers": "agentOnly",
                        "properties": {
                            "@call": {"const": "notifyAgent"},
                            "args": {"type": "object", "properties": {}},
                        },
                    },
                    "showToast": {
                        "returnType": "void",
                        "allowedCallers": "rendererOrAgent",
                        "properties": {
                            "@call": {"const": "showToast"},
                            "args": {"type": "object", "properties": {}},
                        },
                    },
                    "formatValue": {
                        "returnType": "string",
                        "properties": {
                            "@call": {"const": "formatValue"},
                            "args": {"type": "object", "properties": {}},
                        },
                    },
                    "launch": {
                        "returnType": "void",
                        "allowedCallers": "rendererOnly",
                        "requiresUserActivation": True,
                        "properties": {
                            "@call": {"const": "launch"},
                            "args": {"type": "object", "properties": {}},
                        },
                    },
                },
            },
        )
        generator = ExpressFormat([cat]).prompt_generator
        rules = generator.generate_base_rules()
        self.assertIn(
            "Only these functions can be called this way: `notifyAgent`, `showToast`.",
            rules,
        )
        self.assertNotIn("`formatValue`", rules)
        self.assertNotIn("`launch`", rules)
        filtered = generator.generate_base_rules(
            allowed_messages=["createSurface", "updateComponents"]
        )
        self.assertNotIn("Only these functions can be called this way", filtered)

    def test_express_multi_catalog_rules_renumber_sequentially_with_callable_functions(
        self,
    ):
        import re

        cat_a = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/cat_a",
            catalog_schema={
                "catalogId": "test/cat_a",
                "protocolVersion": "1.0",
                "components": {
                    "Text": {
                        "properties": {
                            "component": {"const": "Text"},
                            "text": {"type": "string"},
                        },
                        "required": ["component", "text"],
                    }
                },
                "functions": {
                    "showToast": {
                        "returnType": "void",
                        "allowedCallers": "rendererOrAgent",
                        "properties": {
                            "@call": {"const": "showToast"},
                            "args": {"type": "object", "properties": {}},
                        },
                    }
                },
            },
        )
        cat_b = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/cat_b",
            catalog_schema={
                "catalogId": "test/cat_b",
                "protocolVersion": "1.0",
                "components": {
                    "Badge": {
                        "properties": {
                            "component": {"const": "Badge"},
                            "label": {"type": "string"},
                        },
                        "required": ["component", "label"],
                    }
                },
                "functions": {},
            },
        )
        generator = ExpressFormat([cat_a, cat_b]).prompt_generator
        rules = generator.generate_base_rules()
        numbers = [int(m) for m in re.findall(r"(?m)^(\d+)\. ", rules)]
        self.assertEqual(numbers, list(range(1, len(numbers) + 1)))
        self.assertIn("## Multiple Catalogs", rules)
        self.assertIn(
            "Only these functions can be called this way: `showToast`.", rules
        )

        filtered = generator.generate_base_rules(
            allowed_messages=["createSurface", "updateComponents"]
        )
        filtered_numbers = [int(m) for m in re.findall(r"(?m)^(\d+)\. ", filtered)]
        self.assertEqual(filtered_numbers, list(range(1, len(filtered_numbers) + 1)))
        self.assertIn("## Multiple Catalogs", filtered)
        self.assertNotIn("Only these functions can be called this way", filtered)
        self.assertNotIn("deleteSurface(", filtered)

    def test_express_signatures_with_one_of_and_any_of_unions(self):
        """Introspects oneOf and anyOf unions for object and array-of-objects property details."""
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/charts.json",
            catalog_schema={
                "catalogId": "https://example.com/charts.json",
                "protocolVersion": "1.0",
                "components": {
                    "LineChart": {
                        "type": "object",
                        "description": "Renders a line chart.",
                        "properties": {
                            "component": {"const": "LineChart"},
                            "series": {
                                "description": (
                                    "Array of data series, where each series"
                                    " represents a package or metric line."
                                ),
                                "oneOf": [
                                    {
                                        "type": "array",
                                        "items": {
                                            "type": "object",
                                            "properties": {
                                                "name": {
                                                    "type": "string",
                                                    "description": "Name of the series",
                                                },
                                                "color": {
                                                    "type": "string",
                                                    "description": "Hex color code",
                                                },
                                                "data": {
                                                    "type": "array",
                                                    "description": (
                                                        "Points along the line"
                                                    ),
                                                    "items": {
                                                        "type": "object",
                                                        "properties": {
                                                            "date": {"type": "string"},
                                                            "value": {"type": "number"},
                                                        },
                                                        "required": ["value"],
                                                    },
                                                },
                                            },
                                            "required": ["name", "data"],
                                        },
                                    },
                                    {
                                        "$ref": "common_types.json#/$defs/DataBinding",
                                    },
                                ],
                            },
                            "points": {
                                "anyOf": [
                                    {
                                        "$ref": "common_types.json#/$defs/DataBinding",
                                    },
                                    {
                                        "type": "array",
                                        "items": {
                                            "$ref": "#/$defs/PointItem",
                                        },
                                    },
                                ],
                            },
                            "config": {
                                "description": "Chart configuration object.",
                                "oneOf": [
                                    {
                                        "type": "object",
                                        "properties": {
                                            "showLegend": {
                                                "type": "boolean",
                                                "description": (
                                                    "Whether to show the legend"
                                                ),
                                            },
                                            "yAxisLabel": {"type": "string"},
                                        },
                                    },
                                    {
                                        "$ref": "common_types.json#/$defs/DataBinding",
                                    },
                                ],
                            },
                            "center": {
                                "anyOf": [
                                    {
                                        "type": "object",
                                        "properties": {
                                            "lat": {"type": "number"},
                                            "lng": {"type": "number"},
                                        },
                                    },
                                    {
                                        "$ref": "common_types.json#/$defs/DataBinding",
                                    },
                                ],
                            },
                        },
                        "required": ["component", "series"],
                    },
                },
                "$defs": {
                    "PointItem": {
                        "type": "object",
                        "properties": {
                            "x": {"type": "number", "description": "X coordinate"},
                            "y": {"type": "number", "description": "Y coordinate"},
                        },
                        "required": ["x", "y"],
                    },
                },
            },
        )

        instructions = ExpressFormat(
            [cat]
        ).prompt_generator.generate_catalog_instructions(catalog=cat)
        self.assertIn(
            "• LineChart(series, points?, config?, center?)\n"
            "  - Description: Renders a line chart.\n"
            "  - series: Array of data series, where each series represents a"
            " package or metric line.\n"
            "    List of maps keys:\n"
            "    * name - Name of the series\n"
            "    * color - Hex color code\n"
            "    * data - Points along the line\n"
            "      List of maps keys:\n"
            "      * date\n"
            "      * value\n"
            "  - points: List of maps with keys:\n"
            "    * x - X coordinate\n"
            "    * y - Y coordinate\n"
            "  - config: Chart configuration object.\n"
            "    Map keys:\n"
            "    * showLegend - Whether to show the legend\n"
            "    * yAxisLabel\n"
            "  - center: Map with keys:\n"
            "    * lat\n"
            "    * lng",
            instructions,
        )

    def test_express_signatures_with_flattened_envelopes_and_all_of(self):
        """Handles locally flattened wire envelopes, allOf composition, local enum $defs, and local $ref aliases."""
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/flattened.json",
            catalog_schema={
                "catalogId": "https://example.com/flattened.json",
                "protocolVersion": "1.0",
                "components": {
                    "CompositeWidget": {
                        "type": "object",
                        "description": (
                            "Widget exercising flattened common_types and allOf"
                            " schemas."
                        ),
                        "properties": {
                            "component": {"const": "CompositeWidget"},
                            "title": {
                                "description": "Display title.",
                                "$ref": "#/$defs/common_types_DynamicString",
                            },
                            "iconName": {
                                "description": "Icon identifier.",
                                "oneOf": [
                                    {"$ref": "#/$defs/StandardIconEnum"},
                                    {
                                        "type": "object",
                                        "properties": {
                                            "svgPath": {"type": "string"},
                                        },
                                    },
                                ],
                            },
                            "settings": {
                                "description": "Merged settings object.",
                                "allOf": [
                                    {"$ref": "#/$defs/BaseSettings"},
                                    {
                                        "type": "object",
                                        "properties": {
                                            "theme": {
                                                "type": "string",
                                                "description": "Color theme",
                                            },
                                        },
                                    },
                                ],
                            },
                            "rows": {
                                "type": "array",
                                "items": {
                                    "allOf": [
                                        {"$ref": "#/$defs/BaseRow"},
                                        {
                                            "properties": {
                                                "badge": {
                                                    "type": "string",
                                                    "description": "Optional row badge",
                                                },
                                            },
                                        },
                                    ],
                                },
                            },
                            "onTap": {
                                "$ref": "#/$defs/LocalActionAlias",
                            },
                            "content": {
                                "$ref": "#/$defs/LocalChildAlias",
                            },
                        },
                        "required": ["component", "title"],
                    },
                },
                "$defs": {
                    "common_types_DataBinding": {
                        "type": "object",
                        "properties": {
                            "@path": {"type": "string"},
                        },
                        "required": ["@path"],
                    },
                    "common_types_FunctionCall": {
                        "type": "object",
                        "properties": {
                            "@call": {"type": "string"},
                            "args": {"type": "object"},
                            "returnType": {"type": "string"},
                        },
                        "required": ["@call"],
                    },
                    "common_types_DynamicString": {
                        "oneOf": [
                            {"$ref": "#/$defs/common_types_DataBinding"},
                            {
                                "allOf": [
                                    {"$ref": "#/$defs/common_types_FunctionCall"},
                                    {"properties": {"returnType": {"const": "string"}}},
                                ],
                            },
                            {
                                "allOf": [
                                    {"$ref": "common_types.json#/$defs/FunctionCall"},
                                    {"properties": {"returnType": {"const": "string"}}},
                                ],
                            },
                            {"type": "string"},
                        ],
                    },
                    "StandardIconEnum": {
                        "type": "string",
                        "enum": ["home", "search", "settings"],
                    },
                    "BaseSettings": {
                        "type": "object",
                        "properties": {
                            "compact": {
                                "type": "boolean",
                                "description": "Use compact spacing",
                            },
                        },
                    },
                    "BaseRow": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string", "description": "Row identifier"},
                        },
                    },
                    "LocalActionAlias": {
                        "$ref": "common_types.json#/$defs/Action",
                    },
                    "LocalChildAlias": {
                        "$ref": "common_types.json#/$defs/ComponentId",
                    },
                },
            },
        )

        instructions = ExpressFormat(
            [cat]
        ).prompt_generator.generate_catalog_instructions(catalog=cat)
        self.assertIn(
            "• CompositeWidget(title, iconName? (static), settings? (static),"
            " rows? (static), onTap? (static), content? (component ID))\n"
            "  - Description: Widget exercising flattened common_types and allOf"
            " schemas.\n"
            "  - title: Display title.\n"
            "  - iconName: Icon identifier. Must be one of: 'home', 'search',"
            " 'settings'\n"
            "  - settings: Merged settings object.\n"
            "    Map keys:\n"
            "    * compact - Use compact spacing\n"
            "    * theme - Color theme\n"
            "  - rows: List of maps with keys:\n"
            "    * id - Row identifier\n"
            "    * badge - Optional row badge",
            instructions,
        )
        self.assertNotIn("@path", instructions)
        self.assertNotIn("@call", instructions)
        self.assertNotIn("returnType", instructions)
        self.assertNotIn("svgPath", instructions)

    def test_cyclic_one_of_schema_terminates_without_recursion_error(self):
        """Ensures cyclic oneOf/anyOf/allOf schemas terminate without RecursionError."""
        from a2ui.inference_formats._shared import (
            CatalogSchemaHelper,
            is_action_slot,
        )
        from a2ui.inference_formats.express.prompt_generator import (
            _get_schema_enum,
            _resolve_object_properties,
            _resolve_structured_property,
            _schema_allows_databinding,
        )

        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/cyclic.json",
            catalog_schema={
                "catalogId": "https://example.com/cyclic.json",
                "protocolVersion": "1.0",
                "components": {
                    "TreeWidget": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "TreeWidget"},
                            "node": {"$ref": "#/$defs/TreeNode"},
                        },
                        "required": ["component", "node"],
                    }
                },
                "$defs": {
                    "TreeNode": {
                        "oneOf": [
                            {"$ref": "#/$defs/TreeNode"},
                            {
                                "type": "object",
                                "properties": {
                                    "label": {"type": "string"},
                                },
                            },
                        ]
                    }
                },
            },
        )
        helper = CatalogSchemaHelper(cat)
        # Mutate the in-memory property schema to create an actual Python dict cycle
        cyclic_schema = helper.components["TreeWidget"]["properties"]["node"]
        cyclic_schema["oneOf"].insert(0, cyclic_schema)

        self.assertIsNone(helper.get_property_type("TreeWidget", "node"))
        self.assertFalse(is_action_slot(cyclic_schema))
        self.assertFalse(_schema_allows_databinding(cyclic_schema))
        self.assertIsNone(_get_schema_enum(cyclic_schema))
        self.assertEqual(
            _resolve_object_properties(cyclic_schema),
            {"label": {"type": "string"}},
        )
        self.assertEqual(
            _resolve_structured_property(cyclic_schema),
            ("object", {"label": {"type": "string"}}),
        )
        instructions = ExpressFormat(
            [cat]
        ).prompt_generator.generate_catalog_instructions(catalog=cat)
        self.assertIn("TreeWidget(node (static))", instructions)
        self.assertIn("* label", instructions)

    def test_diamond_all_of_deduplication_and_domain_maps_and_version_strict_paths(
        self,
    ):
        """Deduplicates diamond allOf mixins, keeps domain map keys, and enforces versioned path keys."""
        from a2ui.inference_formats._shared.schema_helper import (
            _ordered_component_sub_schemas,
        )

        shared_base = {
            "type": "object",
            "properties": {"shared": {"type": "string"}},
        }
        mixin_a = {"allOf": [shared_base]}
        mixin_b = {"allOf": [shared_base]}
        diamond = {
            "type": "object",
            "properties": {"component": {"const": "Diamond"}},
            "allOf": [mixin_a, mixin_b],
        }
        ordered = _ordered_component_sub_schemas(diamond)
        self.assertEqual(sum(1 for sub in ordered if sub is shared_base), 1)

        v1_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/domain_v1.json",
            catalog_schema={
                "catalogId": "https://example.com/domain_v1.json",
                "protocolVersion": "1.0",
                "components": {
                    "DomainWidget": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "DomainWidget"},
                            "file": {
                                "type": "object",
                                "properties": {
                                    "path": {
                                        "type": "string",
                                        "description": "File path",
                                    }
                                },
                            },
                            "log": {
                                "type": "object",
                                "properties": {
                                    "event": {
                                        "type": "string",
                                        "description": "Event name",
                                    }
                                },
                                "required": ["event"],
                            },
                            "flatAction": {
                                "oneOf": [
                                    {
                                        "type": "object",
                                        "properties": {
                                            "event": {
                                                "type": "object",
                                                "properties": {
                                                    "name": {"type": "string"}
                                                },
                                                "required": ["name"],
                                            }
                                        },
                                        "required": ["event"],
                                    },
                                    {
                                        "type": "object",
                                        "properties": {
                                            "functionCall": {
                                                "type": "object",
                                                "properties": {
                                                    "@call": {"type": "string"}
                                                },
                                                "required": ["@call"],
                                            }
                                        },
                                        "required": ["functionCall"],
                                    },
                                ]
                            },
                            "barePath": {
                                "type": "object",
                                "properties": {"path": {"type": "string"}},
                                "required": ["path"],
                            },
                        },
                        "required": ["component"],
                    }
                },
            },
        )
        v1_instructions = ExpressFormat(
            [v1_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=v1_cat)
        self.assertIn(
            "• DomainWidget(file? (static), log? (static), flatAction? (static),"
            " barePath? (static))",
            v1_instructions,
        )
        self.assertIn("* path - File path", v1_instructions)
        self.assertIn("* event - Event name", v1_instructions)
        self.assertNotIn("functionCall", v1_instructions)

        v09_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V0_9,
            catalog_id="https://example.com/domain_v09.json",
            catalog_schema={
                "catalogId": "https://example.com/domain_v09.json",
                "protocolVersion": "0.9",
                "components": {
                    "V09Widget": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "V09Widget"},
                            "barePath": {
                                "type": "object",
                                "properties": {"path": {"type": "string"}},
                                "required": ["path"],
                            },
                            "atPathOnly": {
                                "type": "object",
                                "properties": {"@path": {"type": "string"}},
                                "required": ["@path"],
                            },
                        },
                        "required": ["component"],
                    }
                },
            },
        )
        v09_instructions = ExpressFormat(
            [v09_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=v09_cat)
        self.assertIn(
            "• V09Widget(barePath?, atPathOnly? (static))",
            v09_instructions,
        )

    def test_express_common_component_properties_basic_catalogs_and_pruning(self):
        """Deduplicates shared weight description on v1.0 and v0.9 BasicCatalogs and stops when pruned to one component."""
        from a2ui.catalog_transformers import ComponentPruningTransformer
        from a2ui.core.basic_catalog import BasicCatalog

        for version in (ProtocolVersion.V1_0, ProtocolVersion.V0_9):
            basic = BasicCatalog(version)
            instructions = ExpressFormat(
                [basic]
            ).prompt_generator.generate_catalog_instructions(catalog=basic)
            self.assertIn("## Common Component Properties", instructions)
            self.assertEqual(
                instructions.count("  - weight: The relative weight of this component"),
                1,
                f"Expected single weight description for {version}",
            )
            self.assertLess(
                instructions.index("## Common Component Properties"),
                instructions.index("## Positional Component Signatures"),
            )
            self.assertEqual(
                instructions.count("weight? (static)"),
                len(basic.components),
                f"Expected weight? (static) in every signature for {version}",
            )
            # Sub-majority shared descriptions (2/18) remain inline.
            self.assertEqual(
                instructions.count("  - label: The text label for the input field."),
                2,
            )

        pruned = ComponentPruningTransformer(["Text"]).transform(
            BasicCatalog(ProtocolVersion.V1_0)
        )
        pruned_instructions = ExpressFormat(
            [pruned]
        ).prompt_generator.generate_catalog_instructions(catalog=pruned)
        self.assertNotIn("## Common Component Properties", pruned_instructions)
        self.assertEqual(
            pruned_instructions.count(
                "  - weight: The relative weight of this component"
            ),
            1,
        )

    def test_express_common_component_properties_thresholds_overrides_and_multi_catalog(
        self,
    ):
        """Checks sub-majority non-promotion, alphabetical sorting, overrides, empty details, and multi-catalog isolation."""
        sub_majority_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/sub_majority",
            catalog_schema={
                "catalogId": "test/sub_majority",
                "protocolVersion": "1.0",
                "components": {
                    "CompA": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompA"},
                            "tag": {"type": "string", "description": "Shared tag."},
                        },
                        "required": ["component"],
                    },
                    "CompB": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompB"},
                            "tag": {"type": "string", "description": "Shared tag."},
                        },
                        "required": ["component"],
                    },
                    "CompC": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompC"},
                            "title": {"type": "string"},
                        },
                        "required": ["component"],
                    },
                    "CompD": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompD"},
                            "label": {"type": "string"},
                        },
                        "required": ["component"],
                    },
                },
            },
        )
        sub_instructions = ExpressFormat(
            [sub_majority_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=sub_majority_cat)
        self.assertNotIn("## Common Component Properties", sub_instructions)
        self.assertEqual(sub_instructions.count("  - tag: Shared tag."), 2)

        shared_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/shared_props",
            catalog_schema={
                "catalogId": "test/shared_props",
                "protocolVersion": "1.0",
                "components": {
                    "Box": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Box"},
                            "zOrder": {
                                "type": "number",
                                "description": "Stacking order.",
                            },
                            "alpha": {
                                "type": "number",
                                "description": "Opacity level.",
                            },
                            "undocumented": {"type": "string"},
                        },
                        "required": ["component"],
                    },
                    "Panel": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Panel"},
                            "zOrder": {
                                "type": "number",
                                "description": "Stacking order.",
                            },
                            "alpha": {
                                "type": "number",
                                "description": "Opacity level.",
                            },
                            "undocumented": {"type": "string"},
                        },
                        "required": ["component"],
                    },
                    "Sheet": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Sheet"},
                            "zOrder": {
                                "type": "number",
                                "description": "Sheet-specific stacking order.",
                            },
                            "alpha": {
                                "type": "number",
                                "description": "Opacity level.",
                            },
                            "undocumented": {"type": "string"},
                        },
                        "required": ["component"],
                    },
                },
            },
        )
        plain_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/plain_props",
            catalog_schema={
                "catalogId": "test/plain_props",
                "protocolVersion": "1.0",
                "components": {
                    "Only": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Only"},
                            "text": {"type": "string", "description": "Text value."},
                        },
                        "required": ["component"],
                    }
                },
            },
        )
        multi_instructions = ExpressFormat(
            [shared_cat, plain_cat]
        ).prompt_generator.generate_catalog_instructions()
        shared_section, plain_section = multi_instructions.split(
            "# Catalog `test/plain_props`"
        )
        self.assertIn(
            "## Common Component Properties\n\n"
            "Properties shared across components (listed in component signatures"
            " below when supported; component-specific notes override these):\n"
            "  - alpha: Opacity level.\n"
            "  - zOrder: Stacking order.",
            shared_section,
        )
        self.assertNotIn("  - undocumented:", shared_section)
        self.assertEqual(shared_section.count("  - alpha: Opacity level."), 1)
        self.assertEqual(shared_section.count("  - zOrder: Stacking order."), 1)
        self.assertIn("  - zOrder: Sheet-specific stacking order.", shared_section)
        self.assertNotIn("## Common Component Properties", plain_section)
        self.assertIn("  - text: Text value.", plain_section)

    def test_express_common_component_properties_two_component_boundary_and_undocumented_guard(
        self,
    ):
        """Promotes 2/2 structured properties, keeps 1/2 inline, and skips promotion when another component leaves the same property undocumented."""
        two_comp_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/two_comp",
            catalog_schema={
                "catalogId": "test/two_comp",
                "protocolVersion": "1.0",
                "components": {
                    "CardA": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CardA"},
                            "layout": {
                                "type": "object",
                                "description": "Layout config.",
                                "properties": {
                                    "gap": {
                                        "type": "number",
                                        "description": "Spacing in px",
                                    }
                                },
                            },
                            "solo": {"type": "string", "description": "Only on CardA."},
                        },
                        "required": ["component"],
                    },
                    "CardB": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CardB"},
                            "layout": {
                                "type": "object",
                                "description": "Layout config.",
                                "properties": {
                                    "gap": {
                                        "type": "number",
                                        "description": "Spacing in px",
                                    }
                                },
                            },
                        },
                        "required": ["component"],
                    },
                },
            },
        )
        two_instructions = ExpressFormat(
            [two_comp_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=two_comp_cat)
        self.assertIn(
            "## Common Component Properties\n\n"
            "Properties shared across components (listed in component signatures"
            " below when supported; component-specific notes override these):\n"
            "  - layout: Layout config.\n"
            "    Map keys:\n"
            "    * gap - Spacing in px",
            two_instructions,
        )
        self.assertEqual(two_instructions.count("  - layout: Layout config."), 1)
        self.assertIn(
            "• CardA(layout? (static), solo? (static))\n"
            "  - solo: Only on CardA.\n"
            "• CardB(layout? (static))",
            two_instructions,
        )

        undoc_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="test/undoc_prop",
            catalog_schema={
                "catalogId": "test/undoc_prop",
                "protocolVersion": "1.0",
                "components": {
                    "CompA": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompA"},
                            "size": {
                                "type": "number",
                                "description": "Font size in px.",
                            },
                        },
                        "required": ["component"],
                    },
                    "CompB": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompB"},
                            "size": {
                                "type": "number",
                                "description": "Font size in px.",
                            },
                        },
                        "required": ["component"],
                    },
                    "CompC": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "CompC"},
                            "size": {"type": "string"},
                        },
                        "required": ["component"],
                    },
                },
            },
        )
        undoc_instructions = ExpressFormat(
            [undoc_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=undoc_cat)
        self.assertNotIn("## Common Component Properties", undoc_instructions)
        self.assertEqual(undoc_instructions.count("  - size: Font size in px."), 2)

    def test_express_signatures_nested_booking_overview_and_sibling_defs_reuse(self):
        """Expands 3-level BookingOverview nesting and reuses sibling $defs across properties."""
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/nested_booking.json",
            catalog_schema={
                "catalogId": "https://example.com/nested_booking.json",
                "protocolVersion": "1.0",
                "components": {
                    "BookingOverview": {
                        "type": "object",
                        "description": (
                            "Displays a booking summary with a nested confirmation"
                            " action."
                        ),
                        "properties": {
                            "component": {"const": "BookingOverview"},
                            "basketId": {
                                "type": "string",
                                "description": (
                                    "Basket id from the booking tool result."
                                ),
                            },
                            "confirmAction": {
                                "description": "The command the card's Confirm sends.",
                                "anyOf": [
                                    {
                                        "type": "object",
                                        "properties": {
                                            "command": {
                                                "type": "object",
                                                "properties": {
                                                    "name": {"type": "string"},
                                                    "attributes": {
                                                        "anyOf": [
                                                            {
                                                                "type": "array",
                                                                "items": {
                                                                    "type": "object",
                                                                    "properties": {
                                                                        "name": {
                                                                            "type": (
                                                                                "string"
                                                                            )
                                                                        },
                                                                        "value": {
                                                                            "type": [
                                                                                "string",
                                                                                "null",
                                                                            ]
                                                                        },
                                                                    },
                                                                    "required": [
                                                                        "name"
                                                                    ],
                                                                },
                                                            },
                                                            {"type": "null"},
                                                        ]
                                                    },
                                                },
                                                "required": ["name"],
                                            }
                                        },
                                        "required": ["command"],
                                    },
                                    {"type": "null"},
                                ],
                            },
                        },
                        "required": ["component", "basketId"],
                    },
                    "AddressPair": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "AddressPair"},
                            "billing": {
                                "description": "Billing address.",
                                "$ref": "#/$defs/Address",
                            },
                            "shipping": {
                                "description": "Shipping address.",
                                "$ref": "#/$defs/Address",
                            },
                        },
                        "required": ["component", "billing"],
                    },
                },
                "$defs": {
                    "Address": {
                        "type": "object",
                        "properties": {
                            "street": {"type": "string"},
                            "geo": {
                                "type": "object",
                                "properties": {
                                    "lat": {"type": "number"},
                                    "lng": {"type": "number"},
                                },
                            },
                        },
                    }
                },
            },
        )
        instructions = ExpressFormat(
            [cat]
        ).prompt_generator.generate_catalog_instructions(catalog=cat)
        self.assertIn(
            "• BookingOverview(basketId (static), confirmAction? (static))\n"
            "  - Description: Displays a booking summary with a nested"
            " confirmation action.\n"
            "  - basketId: Basket id from the booking tool result.\n"
            "  - confirmAction: The command the card's Confirm sends.\n"
            "    Map keys:\n"
            "    * command\n"
            "      Map keys:\n"
            "      * name\n"
            "      * attributes\n"
            "        List of maps keys:\n"
            "        * name\n"
            "        * value",
            instructions,
        )
        self.assertIn(
            "  - billing: Billing address.\n"
            "    Map keys:\n"
            "    * street\n"
            "    * geo\n"
            "      Map keys:\n"
            "      * lat\n"
            "      * lng\n"
            "  - shipping: Shipping address.\n"
            "    Map keys:\n"
            "    * street\n"
            "    * geo\n"
            "      Map keys:\n"
            "      * lat\n"
            "      * lng",
            instructions,
        )

    def test_express_signatures_in_memory_cyclic_and_shared_property_maps(self):
        """Stops immediately on direct/mutual in-memory cycles while unwinding for shared sibling maps."""
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/in_memory_cycles.json",
            catalog_schema={
                "catalogId": "https://example.com/in_memory_cycles.json",
                "protocolVersion": "1.0",
                "components": {
                    "GraphWidget": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "GraphWidget"},
                            "rootNode": {
                                "description": "Direct self-cyclic tree.",
                                "type": "object",
                                "properties": {
                                    "label": {"type": "string"},
                                    "children": {
                                        "type": "array",
                                        "items": {"type": "object"},
                                    },
                                },
                            },
                            "mutual": {
                                "description": "Mutually cyclic objects.",
                                "type": "object",
                                "properties": {
                                    "alphaName": {"type": "string"},
                                    "beta": {
                                        "type": "object",
                                        "properties": {
                                            "betaTag": {"type": "string"},
                                            "backToAlpha": {"type": "object"},
                                        },
                                    },
                                },
                            },
                            "sharedSiblings": {
                                "description": "Siblings sharing one property dict.",
                                "type": "object",
                                "properties": {
                                    "first": {"type": "object"},
                                    "second": {"type": "object"},
                                },
                            },
                        },
                        "required": ["component", "rootNode"],
                    }
                },
            },
        )
        generator = ExpressFormat([cat]).prompt_generator
        props = generator.helpers[cat.catalog_id].components["GraphWidget"][
            "properties"
        ]
        # Direct self-cycle: children.items.properties IS rootNode.properties
        root_props = props["rootNode"]["properties"]
        root_props["children"]["items"]["properties"] = root_props

        # Mutual cycle: alpha -> beta -> alpha
        alpha_props = props["mutual"]["properties"]
        alpha_props["beta"]["properties"]["backToAlpha"]["properties"] = alpha_props

        # Non-cyclic sibling reuse of the exact same dict object identity
        shared_leaf_props = {
            "street": {"type": "string"},
            "city": {"type": "string"},
        }
        sibling_props = props["sharedSiblings"]["properties"]
        sibling_props["first"]["properties"] = shared_leaf_props
        sibling_props["second"]["properties"] = shared_leaf_props

        instructions = generator.generate_catalog_instructions(catalog=cat)
        self.assertIn(
            "  - rootNode: Direct self-cyclic tree.\n"
            "    Map keys:\n"
            "    * label\n"
            "    * children\n"
            "  - mutual: Mutually cyclic objects.\n"
            "    Map keys:\n"
            "    * alphaName\n"
            "    * beta\n"
            "      Map keys:\n"
            "      * betaTag\n"
            "      * backToAlpha\n"
            "  - sharedSiblings: Siblings sharing one property dict.\n"
            "    Map keys:\n"
            "    * first\n"
            "      Map keys:\n"
            "      * street\n"
            "      * city\n"
            "    * second\n"
            "      Map keys:\n"
            "      * street\n"
            "      * city",
            instructions,
        )
        self.assertNotIn("      List of maps keys:", instructions)
        self.assertNotIn("        Map keys:", instructions)

    def test_express_signatures_nested_wire_envelopes_and_enum_precedence(self):
        """Skips nested protocol wire envelopes and honors enum precedence inside sub-keys."""
        v1_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/nested_guards_v1.json",
            catalog_schema={
                "catalogId": "https://example.com/nested_guards_v1.json",
                "protocolVersion": "1.0",
                "components": {
                    "GuardWidget": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "GuardWidget"},
                            "config": {
                                "description": "Widget configuration.",
                                "type": "object",
                                "properties": {
                                    "dynamicTitle": {
                                        "description": "Bound title",
                                        "oneOf": [
                                            {"type": "string"},
                                            {
                                                "type": "object",
                                                "properties": {
                                                    "@path": {"type": "string"}
                                                },
                                                "required": ["@path"],
                                            },
                                        ],
                                    },
                                    "computed": {
                                        "type": "object",
                                        "properties": {
                                            "@call": {"type": "string"},
                                            "args": {"type": "object"},
                                        },
                                        "required": ["@call"],
                                    },
                                    "icon": {
                                        "description": "Icon choice",
                                        "oneOf": [
                                            {
                                                "type": "string",
                                                "enum": ["home", "search"],
                                            },
                                            {
                                                "type": "object",
                                                "properties": {
                                                    "svgPath": {"type": "string"}
                                                },
                                            },
                                        ],
                                    },
                                    "nested": {
                                        "type": "object",
                                        "properties": {
                                            "realKey": {
                                                "type": "string",
                                                "description": "Kept nested key",
                                            }
                                        },
                                    },
                                },
                            },
                        },
                        "required": ["component"],
                    }
                },
            },
        )
        v1_instructions = ExpressFormat(
            [v1_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=v1_cat)
        self.assertIn(
            "  - config: Widget configuration.\n"
            "    Map keys:\n"
            "    * dynamicTitle - Bound title\n"
            "    * computed\n"
            "    * icon - Icon choice\n"
            "    * nested\n"
            "      Map keys:\n"
            "      * realKey - Kept nested key",
            v1_instructions,
        )
        self.assertNotIn("@path", v1_instructions)
        self.assertNotIn("@call", v1_instructions)
        self.assertNotIn("svgPath", v1_instructions)

        v09_cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V0_9,
            catalog_id="https://example.com/nested_guards_v09.json",
            catalog_schema={
                "catalogId": "https://example.com/nested_guards_v09.json",
                "protocolVersion": "0.9",
                "components": {
                    "V09Nested": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "V09Nested"},
                            "config": {
                                "type": "object",
                                "properties": {
                                    "bound": {
                                        "type": "object",
                                        "properties": {"path": {"type": "string"}},
                                        "required": ["path"],
                                    },
                                    "fnCall": {
                                        "type": "object",
                                        "properties": {
                                            "call": {"type": "string"},
                                            "args": {"type": "object"},
                                        },
                                        "required": ["call"],
                                    },
                                },
                            },
                        },
                        "required": ["component"],
                    }
                },
            },
        )
        v09_instructions = ExpressFormat(
            [v09_cat]
        ).prompt_generator.generate_catalog_instructions(catalog=v09_cat)
        self.assertIn(
            "  - config: Map with keys:\n    * bound\n    * fnCall",
            v09_instructions,
        )
        self.assertNotIn("* path", v09_instructions)
        self.assertNotIn("* call", v09_instructions)

    def test_express_signatures_depth_cap_truncates_at_20(self):
        """Expands nested structured keys up to depth 20 and omits depth 21 and beyond."""
        schema: dict[str, object] = {"type": "string"}
        for level in range(22, 0, -1):
            schema = {
                "type": "object",
                "properties": {f"level{level}": schema},
            }
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/deep_chain.json",
            catalog_schema={
                "catalogId": "https://example.com/deep_chain.json",
                "protocolVersion": "1.0",
                "components": {
                    "DeepChain": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "DeepChain"},
                            "root": schema,
                        },
                        "required": ["component", "root"],
                    }
                },
            },
        )
        instructions = ExpressFormat(
            [cat]
        ).prompt_generator.generate_catalog_instructions(catalog=cat)
        self.assertIn("    * level1\n      Map keys:\n      * level2", instructions)
        self.assertIn(f"{' ' * 42}* level20", instructions)
        self.assertNotIn("* level21", instructions)
        self.assertNotIn("* level22", instructions)
        self.assertNotIn(f"{' ' * 44}Map keys:", instructions)

    def test_express_signatures_expansion_budget_bounds_diamond_dag(self):
        """Caps nested structured expansions per property on non-cyclic diamond DAGs."""
        node: dict[str, object] = {
            "type": "object",
            "properties": {"leaf": {"type": "string"}},
        }
        for _ in range(20):
            node = {
                "type": "object",
                "properties": {"left": node, "right": node},
            }
        cat = Catalog.from_json(
            protocol_version=ProtocolVersion.V1_0,
            catalog_id="https://example.com/diamond_dag.json",
            catalog_schema={
                "catalogId": "https://example.com/diamond_dag.json",
                "protocolVersion": "1.0",
                "components": {
                    "Diamond": {
                        "type": "object",
                        "properties": {
                            "component": {"const": "Diamond"},
                            "root": {
                                "type": "object",
                                "properties": {"placeholder": {"type": "string"}},
                            },
                        },
                        "required": ["component", "root"],
                    }
                },
            },
        )
        generator = ExpressFormat([cat]).prompt_generator
        generator.helpers[cat.catalog_id].components["Diamond"]["properties"][
            "root"
        ] = node
        instructions = generator.generate_catalog_instructions(catalog=cat)
        nested_headings = [
            line
            for line in instructions.splitlines()
            if line.startswith("      ") and line.endswith("Map keys:")
        ]
        self.assertEqual(len(nested_headings), 256)


if __name__ == "__main__":
    unittest.main()
