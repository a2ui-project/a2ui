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

"""End-to-end integration and round-trip verification tests for A2UI Elemental Parser."""

import unittest

from a2ui.core import A2uiParseError, Catalog
from a2ui.core.schema import ProtocolVersion
from a2ui.inference_formats.experimental.elemental import ElementalParser
from a2ui.parser import A2uiCompilationError


class TestElementalIntegration(unittest.TestCase):
    """End-to-end integration test suite validating ElementalParser."""

    def setUp(self):
        """Initializes a standard test catalog."""
        self.catalog = Catalog.from_json(
            protocol_version=ProtocolVersion.V0_9,
            catalog_id="https://a2ui.org/test_catalog",
            catalog_schema={
                "catalogId": "https://a2ui.org/test_catalog",
                "components": {
                    "Column": {
                        "properties": {
                            "children": {
                                "$ref": "common_types.json#/$defs/ChildList",
                                "positionalIndex": 0,
                            }
                        }
                    },
                    "Text": {
                        "properties": {"text": {"type": "string", "positionalIndex": 0}}
                    },
                },
                "functions": {},
            },
        )

    def test_elemental_parser_happy_path(self):
        """Verifies parsing of a complete Elemental HTML block."""
        content = (
            "Here is the UI:\n"
            "<a2ui>\n"
            '  <body id="welcome">\n'
            '    <ui-Column id="root">\n'
            '      <ui-Text text="Hello" />\n'
            "    </ui-Column>\n"
            "  </body>\n"
            "</a2ui>"
        )

        parts = ElementalParser([self.catalog]).parse_response(content)
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[0].text, "Here is the UI:")
        self.assertIsNotNone(parts[1].a2ui)

        # A v0.9 catalog makes a new surface compile to `createSurface`
        # followed by `updateComponents`, both stamped with version v0.9.
        messages = [
            m.model_dump(by_alias=True, exclude_none=True) for m in parts[1].a2ui
        ]
        self.assertEqual([m["version"] for m in messages], ["v0.9", "v0.9"])
        self.assertEqual(
            messages[0]["createSurface"],
            {"surfaceId": "welcome", "catalogId": "https://a2ui.org/test_catalog"},
        )
        self.assertEqual(messages[1]["updateComponents"]["surfaceId"], "welcome")
        compiled_components = messages[1]["updateComponents"]["components"]
        self.assertEqual(len(compiled_components), 2)
        by_id = {c["id"]: c for c in compiled_components}
        self.assertEqual(set(by_id), {"root", "comp_1"})
        self.assertEqual(by_id["root"]["children"], ["comp_1"])
        self.assertEqual(by_id["comp_1"]["text"], "Hello")

    def test_elemental_parser_preserves_custom_surface_id(self):
        """Verifies parsing preserves surface ID defined on `<a2ui>` start tag attributes."""
        content = (
            "Here is the UI:\n"
            "<a2ui>\n"
            '  <body id="my-custom-surface-id">\n'
            '    <ui-Column id="root">\n'
            '      <ui-Text text="Hello" />\n'
            "    </ui-Column>\n"
            "  </body>\n"
            "</a2ui>"
        )

        parts = ElementalParser([self.catalog]).parse_response(content)
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts[0].text, "Here is the UI:")
        self.assertIsNotNone(parts[1].a2ui)

        messages = [
            m.model_dump(by_alias=True, exclude_none=True) for m in parts[1].a2ui
        ]
        create_surface = messages[0]["createSurface"]
        self.assertEqual(create_surface["surfaceId"], "my-custom-surface-id")
        update_components = messages[1]["updateComponents"]
        self.assertEqual(update_components["surfaceId"], "my-custom-surface-id")
        self.assertEqual(len(update_components["components"]), 2)

    def test_elemental_parser_unclosed_tag_parsing(self):
        """Verify parse_response rejects unclosed tags while compile(is_final=False) tolerates them."""
        truncated_response = (
            'Conversational preamble:\n<a2ui>\n  <body id="welcome">\n   '
            ' <ui-Column>\n      <ui-Text text="Hello"'
        )

        parser = ElementalParser([self.catalog])
        with self.assertRaises(A2uiParseError) as ctx:
            parser.parse_response(truncated_response)
        self.assertEqual(len(ctx.exception.partial_results), 1)
        self.assertEqual(
            ctx.exception.partial_results[0].text, "Conversational preamble:"
        )

        raw_parts = parser.unwrap(truncated_response)
        self.assertEqual(len(raw_parts), 2)
        self.assertFalse(raw_parts[1].is_final)
        messages = [
            m.model_dump(by_alias=True, exclude_none=True)
            for m in parser.compile(raw_parts[1].part.a2ui_raw, is_final=False)
        ]
        compiled_components = messages[1]["updateComponents"]["components"]
        # Column and Text should both be parsed. Text is closed gracefully.
        self.assertEqual(len(compiled_components), 2)
        by_id = {c["id"]: c for c in compiled_components}
        self.assertEqual(set(by_id), {"comp_1", "comp_2"})
        texts = [c for c in compiled_components if c["component"] == "Text"]
        self.assertEqual([c["text"] for c in texts], ["Hello"])

    def test_elemental_parser_compilation_error_handling(self):
        """Verify that parsing invalid Elemental HTML raises A2uiCompilationError."""
        # Test component validation error (e.g. component not in catalog)
        invalid_response = (
            "Preceding conversation text.\n"
            "<a2ui>\n"
            '  <body id="welcome">\n'
            "    <ui-UnknownComponent>Text</ui-UnknownComponent>\n"
            "  </body>\n"
            "</a2ui>"
        )

        with self.assertRaises(A2uiCompilationError) as ctx:
            ElementalParser([self.catalog]).parse_response(invalid_response)

        exc = ctx.exception
        self.assertEqual(len(exc.partial_results), 1)
        self.assertEqual(exc.partial_results[0].text, "Preceding conversation text.")
        self.assertIn("UnknownComponent", exc.raw_content)

        # Test multi-block scenario where first compiles and second fails
        multi_response = (
            "First block:\n"
            "<a2ui>\n"
            '  <body id="welcome">\n'
            "    <ui-Text>First</ui-Text>\n"
            "  </body>\n"
            "</a2ui>\n"
            "Second block:\n"
            "<a2ui>\n"
            '  <body id="welcome">\n'
            "    <ui-UnknownComponent>Second</ui-UnknownComponent>\n"
            "  </body>\n"
            "</a2ui>"
        )

        with self.assertRaises(A2uiCompilationError) as ctx:
            ElementalParser([self.catalog]).parse_response(multi_response)

        exc_multi = ctx.exception
        self.assertEqual(len(exc_multi.partial_results), 3)
        self.assertEqual(exc_multi.partial_results[0].text, "First block:")
        self.assertIsNotNone(exc_multi.partial_results[1].a2ui)
        self.assertEqual(exc_multi.partial_results[2].text, "Second block:")
        self.assertIn("UnknownComponent", exc_multi.raw_content)


if __name__ == "__main__":
    unittest.main()
