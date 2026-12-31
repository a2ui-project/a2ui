// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import 'dart:convert';
import 'dart:io';

import 'package:a2ui_cli/a2ui_cli.dart';
import 'package:a2ui_core/a2ui_core.dart' show A2uiReturnType;
import 'package:path/path.dart' as p;
import 'package:test/test.dart';

String _findRepoRoot() {
  Directory dir = Directory.current;
  while (!File(p.join(dir.path, 'pubspec.yaml')).existsSync() ||
      !Directory(p.join(dir.path, 'specification')).existsSync()) {
    final Directory parent = dir.parent;
    if (parent.path == dir.path) break;
    dir = parent;
  }
  return dir.path;
}

void main() {
  final String repoRoot = _findRepoRoot();
  final String fixturesDir = p.join(repoRoot, 'dart/a2ui_cli/test/fixtures');

  group('CatalogAnalyzer & PythonEmitter Codegen Tests', () {
    test('data-driven golden file tests match exact byte-for-byte output', () {
      final goldenCases = <String, String>{
        'minimal.json': 'minimal.py',
        'empty_comp.json': 'empty_comp.py',
        'enums.json': 'enums.py',
        'keywords.json': 'keywords.py',
      };

      for (final MapEntry<String, String> entry in goldenCases.entries) {
        final String catalogPath = p.join(fixturesDir, 'catalogs', entry.key);
        final String goldenPath = p.join(
          fixturesDir,
          'goldens/python',
          entry.value,
        );

        final catalogJson = jsonDecode(
          File(catalogPath).readAsStringSync(),
        ) as Map<String, dynamic>;
        final catalog = CodegenCatalog.fromJson(catalogJson);
        final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
          catalog,
        );
        final emitter = PythonEmitter(analysed);
        final String generated = emitter.generate().trim();

        final String expected = File(goldenPath)
            .readAsStringSync()
            .replaceAll('\r\n', '\n')
            .trim();

        expect(
          generated,
          equals(expected),
          reason:
              'Generated Python for ${entry.key} did not match golden '
              '${entry.value}',
        );
      }
    });

    test(
      'generates catalog function wrappers with FunctionCall return values',
      () {
        final String catalogPath = p.join(
          fixturesDir,
          'catalogs/functions.json',
        );
        final catalogJson = jsonDecode(
          File(catalogPath).readAsStringSync(),
        ) as Map<String, dynamic>;
        final catalog = CodegenCatalog.fromJson(catalogJson);
        final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
          catalog,
        );
        final emitter = PythonEmitter(analysed);
        final String generated = emitter.generate();

        expect(generated, contains('class LinkButton(ComponentBuilderNode):'));
        expect(generated, contains('class OpenUrl(AnyFunctionCall):'));
        expect(
          generated,
          contains(
            'def __init__(self, *, url: str, target: Optional[str] = None, '
            '**kwargs: Any):',
          ),
        );
        expect(
          generated,
          contains('super().__init__(call="openUrl", args=args, **kwargs)'),
        );
        expect(generated, contains('r"""Opens a URL in the browser."""'));
        expect(generated, isNot(contains('call_id')));
        expect(generated, isNot(contains('def open_url(')));
      },
    );

    test('generates complex types with sequence and map properties', () {
      final String catalogPath = p.join(
        fixturesDir,
        'catalogs/nested_types.json',
      );
      final catalogJson = jsonDecode(
        File(catalogPath).readAsStringSync(),
      ) as Map<String, dynamic>;
      final catalog = CodegenCatalog.fromJson(catalogJson);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String generated = emitter.generate();

      expect(generated, contains('class ComplexCard(ComponentBuilderNode):'));
      expect(generated, contains('tags: Sequence[str]'));
      expect(
        generated,
        contains('metadata: Optional[Mapping[str, Any]] = None'),
      );
      expect(
        generated,
        contains('payload: Optional[Mapping[str, Any]] = None'),
      );
      expect(generated, isNot(contains('_serialize_prop')));
      expect(generated, isNot(contains('def to_dict(')));
    });

    test('supports custom base import and catalog name overrides', () {
      final String catalogPath = p.join(fixturesDir, 'catalogs/enums.json');
      final catalogJson = jsonDecode(
        File(catalogPath).readAsStringSync(),
      ) as Map<String, dynamic>;
      final catalog = CodegenCatalog.fromJson(catalogJson);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(
        analysed,
        baseImport: 'my_org.a2ui_custom_base',
        catalogName: 'custom_badge_catalog',
      );
      final String generated = emitter.generate();

      expect(generated, contains('from my_org.a2ui_custom_base import ('));
      expect(
        generated,
        contains('"""Type-safe A2UI builders for custom_badge_catalog'),
      );
    });

    test(
      'generates code from the authoritative official basic catalog schema',
      () {
        final String catalogPath = p.join(
          repoRoot,
          'catalogs/basic/v0_9_1/catalog.json',
        );
        final catalogJson = jsonDecode(
          File(catalogPath).readAsStringSync(),
        ) as Map<String, dynamic>;
        final catalog = CodegenCatalog.fromJson(catalogJson);
        final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
          catalog,
        );
        final emitter = PythonEmitter(analysed);
        final String generated = emitter.generate();

        expect(
          generated,
          contains('"""Type-safe A2UI builders for basic (version v0.9.1).'),
        );
        expect(generated, contains('class Button(ComponentBuilderNode):'));
        expect(generated, contains('class Card(ComponentBuilderNode):'));
        expect(generated, contains('class Column(ComponentBuilderNode):'));
        expect(generated, contains('class Row(ComponentBuilderNode):'));
        expect(generated, contains('class Text(ComponentBuilderNode):'));
        expect(generated, contains('class Modal(ComponentBuilderNode):'));
        expect(
          generated,
          contains('class ChoicePicker(ComponentBuilderNode):'),
        );
        expect(generated, contains('TextVariant = Annotated['));
        expect(
          generated,
          contains(
            'Literal["h1", "h2", "h3", "h4", "h5", "caption", "body"], '
            'OPEN_ENUM',
          ),
        );
        expect(generated, contains('child: Child'));
        expect(generated, contains('children: ChildList'));
        expect(
          generated,
          contains('checks: Optional[Sequence[CheckRule]] = None'),
        );
        expect(
          generated,
          contains('accessibility: Optional[AccessibilityAttributes] = None'),
        );
        expect(generated, contains('class TabItem(BuilderBaseModel):'));
        expect(
          generated,
          contains('class ChoicePickerOption(BuilderBaseModel):'),
        );
        expect(
          generated,
          contains('tabs: Sequence[TabItem] = Field(min_length=1)'),
        );
        expect(generated, contains('options: Sequence[ChoicePickerOption]'));
        expect(
          generated,
          contains('name: IconName | IconNameSvgPath | DataBinding'),
        );
        expect(
          generated,
          isNot(
            contains(
              'name: IconName | IconNameSvgPath | DataBinding | FunctionCall',
            ),
          ),
        );
        expect(generated, contains('alias="validationRegexp"'));
        expect(generated, contains('class OpenUrl(VoidFunctionCall):'));
        expect(generated, contains('class FormatString(StringFunctionCall):'));
        expect(generated, contains('class Required(BooleanFunctionCall):'));
        expect(
          generated,
          contains('def __init__(self, *, value: Any, **kwargs: Any):'),
        );
        expect(generated, contains('class And(BooleanFunctionCall):'));
        expect(generated, isNot(contains('def to_dict(')));
        expect(generated, isNot(contains('_serialize_prop')));
        expect(generated, isNot(contains('call_id')));
        expect(generated, isNot(contains('Slot')));
        expect(generated, isNot(contains('def open_url(')));
        expect(generated, contains('    UnknownComponent,'));
        expect(generated, isNot(contains('    deserialize,')));
        expect(generated, isNot(contains('    "deserialize",')));

        final String checkedInPath = p.join(
          repoRoot,
          'python/a2ui_agent/src/a2ui/builder/v0_9/catalogs/basic.py',
        );
        expect(
          generated,
          equals(File(checkedInPath).readAsStringSync()),
          reason:
              'Generated basic catalog output must match checked-in Python '
              'agent SDK file byte-for-byte. Regenerate with:\n'
              'dart run dart/a2ui_cli/bin/a2ui.dart codegen '
              '--catalog catalogs/basic/v0_9_1/catalog.json '
              '--out python/a2ui_agent/src/a2ui/builder/v0_9/catalogs/basic.py',
        );
      },
    );

    test('generates code from the authoritative v1.0 basic catalog schema', () {
      final String catalogPath = p.join(
        repoRoot,
        'catalogs/basic/v1/catalog.json',
      );
      final catalogJson = jsonDecode(
        File(catalogPath).readAsStringSync(),
      ) as Map<String, dynamic>;
      final catalog = CodegenCatalog.fromJson(catalogJson);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String generated = emitter.generate();

      expect(
        generated,
        contains('"""Type-safe A2UI builders for basic (version 1.0).'),
      );
      expect(generated, contains('from a2ui.builder.v1_0 import ('));
      expect(
        generated,
        contains('class Button(ComponentBuilderNode, catalog_id=CATALOG_ID):'),
      );
      expect(generated, contains('child: Child'));
      expect(
        generated,
        contains(
          'class TextField(ComponentBuilderNode, catalog_id=CATALOG_ID):',
        ),
      );
      expect(
        generated,
        contains('placeholder: Optional[DynamicString] = None'),
      );
      expect(
        generated,
        contains('class Slider(ComponentBuilderNode, catalog_id=CATALOG_ID):'),
      );
      expect(
        generated,
        contains('steps: Optional[int] = Field(default=None, ge=1)'),
      );
      expect(
        generated,
        contains(
          'class DateTimeInput(ComponentBuilderNode, catalog_id=CATALOG_ID):',
        ),
      );
      expect(generated, contains('min: Optional[DynamicString] = None'));
      expect(generated, contains('max: Optional[DynamicString] = None'));
      expect(
        generated,
        contains(
          'CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"',
        ),
      );
      expect(
        generated,
        contains('CATALOG_COMPONENTS: dict[str, type[ComponentBuilderNode]]'),
      );
      expect(
        generated,
        contains('class Video(ComponentBuilderNode, catalog_id=CATALOG_ID):'),
      );
      expect(generated, contains('alias="posterUrl"'));
      expect(
        generated,
        contains('class OpenUrl(VoidFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        generated,
        contains(
          'class FormatString(StringFunctionCall, catalog_id=CATALOG_ID):',
        ),
      );
      expect(
        generated,
        contains(
          'class Required(ValidationResultFunctionCall, catalog_id=CATALOG_ID):',
        ),
      );
      expect(
        generated,
        contains('class And(BooleanFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        generated,
        contains(
          'def __init__(self, *, value: DynamicValue | None, **kwargs: Any):',
        ),
      );
      expect(generated, contains('value: DynamicString | DynamicArray,'));

      final String checkedInPath = p.join(
        repoRoot,
        'python/a2ui_agent/src/a2ui/builder/v1_0/catalogs/basic.py',
      );
      expect(
        generated,
        equals(File(checkedInPath).readAsStringSync()),
        reason:
            'Generated v1.0 basic catalog output must match checked-in Python '
            'agent SDK file byte-for-byte. Regenerate with:\n'
            'dart run dart/a2ui_cli/bin/a2ui.dart codegen '
            '--catalog catalogs/basic/v1/catalog.json '
            '--out python/a2ui_agent/src/a2ui/builder/v1_0/catalogs/basic.py',
      );
    });

    test('snake_cases function parameters in Python function classes', () {
      final json = <String, Object?>{
        'catalogId': 'param_catalog',
        'protocolVersion': 'v0.9.1',
        'functions': {
          'paginate': {
            'description': 'Paginates items.',
            'properties': {
              'call': {'const': 'paginate'},
              'args': {
                'type': 'object',
                'properties': {
                  'pageSize': {'type': 'integer'},
                  'maxResults': {'type': 'integer'},
                },
                'required': ['pageSize'],
              },
            },
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();
      expect(code, contains('page_size: int'));
      expect(code, contains('max_results: Optional[int] = None'));
      expect(code, contains('"pageSize": page_size'));
      expect(code, contains('args["maxResults"] = max_results'));
    });

    test('sanitizes hyphenated properties and reserved Pydantic names', () {
      final json = <String, dynamic>{
        'catalogId': 'https://a2ui.org/catalogs/test/sanitize',
        'components': {
          'Widget': {
            'type': 'object',
            'properties': {
              'aria-label': {'type': 'string'},
              'content-type': {'type': 'string'},
              'schema': {'type': 'string'},
              'model_config': {'type': 'string'},
              'dict': {'type': 'string'},
            },
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();

      expect(code, contains('aria_label: Optional[str]'));
      expect(code, contains('alias="aria-label"'));
      expect(code, contains('content_type: Optional[str]'));
      expect(code, contains('alias="content-type"'));
      expect(code, contains('schema_: Optional[str]'));
      expect(code, contains('alias="schema"'));
      expect(code, contains('model_config_: Optional[str]'));
      expect(code, contains('alias="model_config"'));
      expect(code, contains('dict_: Optional[str]'));
      expect(code, contains('alias="dict"'));
    });

    test('disambiguates snake_case collision overwrites', () {
      final json = <String, dynamic>{
        'catalogId': 'https://a2ui.org/catalogs/test/collision',
        'components': {
          'Widget': {
            'type': 'object',
            'properties': {
              'foo_bar': {'type': 'string'},
              'fooBar': {'type': 'string'},
            },
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();

      expect(code, contains('foo_bar: Optional[str]'));
      expect(code, contains('foo_bar_2: Optional[str]'));
      expect(code, contains('alias="fooBar"'));
    });

    test('sanitizes self and kwargs in function parameter signatures', () {
      final json = <String, dynamic>{
        'catalogId': 'https://a2ui.org/catalogs/test/fn_reserved',
        'functions': {
          'customFunc': {
            'type': 'object',
            'properties': {
              'call': {'const': 'customFunc'},
              'args': {
                'type': 'object',
                'properties': {
                  'self': {'type': 'string'},
                  'kwargs': {'type': 'string'},
                },
                'required': ['self'],
              },
            },
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();

      expect(code, contains('self_: str'));
      expect(code, contains('kwargs_: Optional[str] = None'));
      expect(code, contains('"self": self_'));
      expect(code, contains('args["kwargs"] = kwargs_'));
    });

    test('disambiguates function parameter collisions and reserves args', () {
      final json = <String, dynamic>{
        'catalogId': 'https://a2ui.org/catalogs/test/fn_collision',
        'functions': {
          'queryData': {
            'type': 'object',
            'properties': {
              'call': {'const': 'queryData'},
              'args': {
                'type': 'object',
                'properties': {
                  'pageSize': {'type': 'number'},
                  'page_size': {'type': 'number'},
                  'args': {'type': 'string'},
                },
                'required': ['pageSize'],
              },
            },
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();

      expect(code, contains('page_size: float'));
      expect(code, contains('page_size_2: Optional[float] = None'));
      expect(code, contains('args_: Optional[str] = None'));
      expect(code, contains('"pageSize": page_size'));
      expect(code, contains('args["page_size"] = page_size_2'));
      expect(code, contains('args["args"] = args_'));
    });

    test('supports non-empty list and mapping literals in schema defaults', () {
      final json = <String, dynamic>{
        'catalogId': 'https://a2ui.org/catalogs/test/defaults',
        'components': {
          'Box': {
            'type': 'object',
            'properties': {
              'sizes': {
                'type': 'array',
                'items': {'type': 'string'},
                'default': ['s', 'm', 'l'],
              },
              'config': {
                'type': 'object',
                'default': {'theme': 'dark', 'count': 42},
              },
              'maxRows': {'type': 'integer', 'minimum': 1, 'default': 10},
              'title': {'type': 'string', 'default': 'Untitled'},
              'collapsed': {'type': 'boolean', 'default': false},
              'offset': {'type': 'integer', 'default': 0},
              'prefix': {'type': 'string', 'default': ''},
              'tags': {
                'type': 'array',
                'items': {'type': 'string'},
                'default': <String>[],
              },
              'meta': {'type': 'object', 'default': <String, dynamic>{}},
              'items': {
                'type': 'array',
                'items': {
                  'type': 'object',
                  'properties': {
                    'label': {'type': 'string'},
                    'active': {'type': 'boolean', 'default': false},
                  },
                  'required': ['label'],
                },
              },
            },
            'required': ['title'],
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();

      expect(code, contains('from pydantic import Field'));
      expect(
        code,
        contains(
          'sizes: Optional[Sequence[str]] = Field(\n'
          '        default=None, json_schema_extra={"default": ["s", "m", "l"]}\n'
          '    )',
        ),
      );
      expect(
        code,
        contains(
          'config: Optional[Mapping[str, Any]] = Field(\n'
          '        default=None, json_schema_extra={"default": {"theme": "dark", "count": 42}}\n'
          '    )',
        ),
      );
      expect(
        code,
        contains(
          'max_rows: Optional[int] = Field(\n'
          '        default=None, alias="maxRows", ge=1, json_schema_extra={"default": 10}\n'
          '    )',
        ),
      );
      // Required field with a schema default does not receive default=None.
      expect(code, contains('    title: str\n'));
      // Falsy defaults stay default=None and preserve their literal in json_schema_extra.
      expect(
        code,
        contains(
          'collapsed: Optional[bool] = Field(\n'
          '        default=None, json_schema_extra={"default": False}\n'
          '    )',
        ),
      );
      expect(
        code,
        contains(
          'offset: Optional[int] = Field('
          'default=None, json_schema_extra={"default": 0})',
        ),
      );
      expect(
        code,
        contains(
          'prefix: Optional[str] = Field('
          'default=None, json_schema_extra={"default": ""})',
        ),
      );
      expect(
        code,
        contains(
          'tags: Optional[Sequence[str]] = Field(\n'
          '        default=None, json_schema_extra={"default": []}\n'
          '    )',
        ),
      );
      expect(
        code,
        contains(
          'meta: Optional[Mapping[str, Any]] = Field(\n'
          '        default=None, json_schema_extra={"default": {}}\n'
          '    )',
        ),
      );
      // Inline array item-model properties also omit unauthored defaults.
      expect(
        code,
        contains(
          'class BoxItem(BuilderBaseModel):\n'
          '    r"""BoxItem item model."""\n'
          '\n'
          '    label: str\n'
          '    active: Optional[bool] = Field('
          'default=None, json_schema_extra={"default": False})',
        ),
      );

      // Default alone (no alias or bounds) still triggers `from pydantic import Field`.
      final String defaultOnlyCode = PythonEmitter(
        CatalogAnalyzer.analyzeCodegen(
          CodegenCatalog.fromJson({
            'catalogId': 'https://a2ui.org/catalogs/test/default_only',
            'components': {
              'Tag': {
                'type': 'object',
                'properties': {
                  'tone': {'type': 'string', 'default': 'neutral'},
                },
              },
            },
          }),
        ),
      ).generate();
      expect(defaultOnlyCode, contains('from pydantic import Field'));
      expect(
        defaultOnlyCode,
        contains(
          'tone: Optional[str] = Field('
          'default=None, json_schema_extra={"default": "neutral"})',
        ),
      );
    });

    test(
      'emits v1.0 @checks with AliasChoices and avoids envelope collisions for '
      'custom metadata, catalogId, accessibility, and checks properties',
      () {
        final json = <String, dynamic>{
          'catalogId': 'https://a2ui.org/catalogs/test/v1_envelope',
          'protocolVersion': '1.0',
          'components': {
            'CheckInput': {
              'type': 'object',
              'allOf': [
                {r'$ref': r'common_types.json#/$defs/Checkable'},
                {
                  'type': 'object',
                  'properties': {
                    'component': {'const': 'CheckInput'},
                    'label': {'type': 'string'},
                  },
                  'required': ['component', 'label'],
                },
              ],
            },
            'CustomProps': {
              'type': 'object',
              'allOf': [
                {r'$ref': r'common_types.json#/$defs/Checkable'},
                {
                  'type': 'object',
                  'properties': {
                    'component': {'const': 'CustomProps'},
                    'metadata': {'type': 'string'},
                    'catalogId': {'type': 'string'},
                    'accessibility': {'type': 'string'},
                    'checks': {'type': 'integer'},
                  },
                  'required': ['component', 'metadata'],
                },
              ],
            },
          },
        };
        final catalog = CodegenCatalog.fromJson(json);
        final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
          catalog,
        );
        final emitter = PythonEmitter(analysed);
        final String code = emitter.generate();

        expect(code, contains('from pydantic import AliasChoices, Field'));
        expect(
          code,
          contains(
            '    checks: Optional[Sequence[CheckRule]] = Field(\n'
            '        default=None,\n'
            '        serialization_alias="@checks",\n'
            '        validation_alias=AliasChoices("@checks", "checks"),\n'
            '    )',
          ),
        );
        expect(code, contains('    metadata_2: str = Field(alias="metadata")'));
        expect(
          code,
          contains(
            '    catalog_id_2: Optional[str] = Field(default=None, '
            'alias="catalogId")',
          ),
        );
        expect(
          code,
          contains(
            '    accessibility_2: Optional[str] = Field('
            'default=None, alias="accessibility")',
          ),
        );
        expect(
          code,
          contains(
            '    checks_2: Optional[int] = Field(default=None, '
            'alias="checks")',
          ),
        );
        expect(
          code,
          contains(
            '    checks: Optional[Sequence[CheckRule]] = Field(\n'
            '        default=None, serialization_alias="@checks", '
            'validation_alias="@checks"\n'
            '    )',
          ),
        );
      },
    );

    test('preserves numeric/boolean/float/nullable enums, bounds, allOf, and FunctionCall refs', () {
      final json = <String, dynamic>{
        'catalogId': 'https://a2ui.org/catalogs/test/enums_and_nullable',
        'protocolVersion': '1.0',
        'components': {
          'Rating': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Rating'},
              'stars': {
                'type': 'integer',
                'enum': [1, 2, 3, 4, 5],
              },
              'flag': {
                'type': 'boolean',
                'enum': [true, false],
              },
              'weight': {
                'type': 'number',
                'enum': [0.5, 1.0, 2.0],
              },
              'tier': {
                'enum': ['low', 'high', null],
              },
              'note': {
                'type': ['string', 'null'],
              },
              'score': {
                'allOf': [
                  {'type': 'integer'},
                  {'minimum': 0, 'maximum': 100},
                ],
              },
              'tags': {
                'type': 'array',
                'items': {'type': 'string'},
                'minItems': 1,
                'maxItems': 5,
              },
              'subtitle': {
                'anyOf': [
                  {r'$ref': r'common_types.json#/$defs/DynamicString'},
                  {'type': 'null'},
                ],
              },
              'callback': {r'$ref': r'common_types.json#/$defs/FunctionCall'},
              'level': {
                'anyOf': [
                  {'type': 'integer', 'minimum': 1, 'maximum': 9},
                  {'type': 'null'},
                ],
              },
              'percent': {
                'type': 'integer',
                'allOf': [
                  {'minimum': 0},
                  {'minimum': 10, 'maximum': 90},
                ],
              },
              'strictLabel': {
                'allOf': [
                  {
                    'type': ['string', 'null'],
                  },
                  {'type': 'string'},
                ],
              },
              'nullableBounded': {
                'allOf': [
                  {
                    'type': ['string', 'null'],
                  },
                  {'minLength': 1},
                ],
              },
            },
            'required': [
              'component',
              'stars',
              'note',
              'strictLabel',
              'nullableBounded',
            ],
          },
        },
        'functions': {
          'ping': {
            'type': 'object',
            'returnType': 'void',
            'properties': {
              '@call': {'const': 'ping'},
              'args': {
                'type': 'object',
                'properties': {
                  'reason': {
                    'type': ['string', 'null'],
                  },
                },
                'required': ['reason'],
              },
            },
          },
        },
      };
      final catalog = CodegenCatalog.fromJson(json);
      final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(catalog);
      final emitter = PythonEmitter(analysed);
      final String code = emitter.generate();

      // CATALOG_ID is emitted after imports (PEP 8 E402).
      expect(
        code.indexOf('from a2ui.builder.v1_0 import ('),
        lessThan(code.indexOf('CATALOG_ID =')),
      );
      expect(code, contains('RatingStars = Literal[1, 2, 3, 4, 5]'));
      expect(code, contains('RatingFlag = Literal[True, False]'));
      expect(code, contains('RatingWeight = float'));
      expect(
        code,
        contains('RatingTier = Annotated[Literal["low", "high"], OPEN_ENUM]'),
      );
      expect(code, contains('    tier: Optional[RatingTier] = None\n'));
      expect(code, contains('    note: Optional[str]\n'));
      expect(code, contains('ge=0, le=100'));
      expect(code, contains('min_length=1, max_length=5'));
      expect(code, contains('    subtitle: Optional[DynamicString] = None\n'));
      expect(code, contains('    callback: Optional[FunctionCall] = None\n'));
      expect(code, contains('reason: Optional[str]'));
      // Bounds survive a nullable anyOf branch and an outer-typed allOf, and
      // allOf keeps the tightest bound.
      expect(code, contains('ge=1, le=9'));
      expect(code, contains('ge=10, le=90'));
      expect(code, isNot(contains('ge=0, le=90')));
      // allOf nullability is an intersection across typed branches, ignoring
      // constraint-only branches.
      expect(
        code,
        contains('    strict_label: str = Field(alias="strictLabel")\n'),
      );
      expect(
        code,
        contains(
          '    nullable_bounded: Optional[str] = Field(alias="nullableBounded")\n',
        ),
      );
    });

    test('maps all 8 A2uiReturnType variants to return-typed FunctionCall bases', () {
      Map<String, dynamic> fnSchema(String name, String? ret) => {
        'type': 'object',
        'returnType': ?ret,
        'properties': {
          '@call': {'const': name},
          'args': {'type': 'object', 'properties': <String, dynamic>{}},
        },
      };
      final v10Catalog = CodegenCatalog.fromJson({
        'catalogId': 'https://a2ui.org/catalogs/test/all_returns',
        'protocolVersion': '1.0',
        'components': <String, dynamic>{},
        'functions': {
          'getStr': fnSchema('getStr', 'string'),
          'getNum': fnSchema('getNum', 'number'),
          'getBool': fnSchema('getBool', 'boolean'),
          'getArr': fnSchema('getArr', 'array'),
          'getObj': fnSchema('getObj', 'object'),
          'getVal': fnSchema('getVal', 'validationResult'),
          'doVoid': fnSchema('doVoid', 'void'),
          'getAny': fnSchema('getAny', 'any'),
        },
      });
      final String v10Code = PythonEmitter(
        CatalogAnalyzer.analyzeCodegen(v10Catalog),
      ).generate();
      expect(
        v10Code,
        contains('class GetStr(StringFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        v10Code,
        contains('class GetNum(NumberFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        v10Code,
        contains('class GetBool(BooleanFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        v10Code,
        contains('class GetArr(ArrayFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        v10Code,
        contains('class GetObj(ObjectFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        v10Code,
        contains(
          'class GetVal(ValidationResultFunctionCall, catalog_id=CATALOG_ID):',
        ),
      );
      expect(
        v10Code,
        contains('class DoVoid(VoidFunctionCall, catalog_id=CATALOG_ID):'),
      );
      expect(
        v10Code,
        contains('class GetAny(AnyFunctionCall, catalog_id=CATALOG_ID):'),
      );

      // v0.9 must not import or export v1.0-only ValidationResultFunctionCall,
      // and maps any validationResult returnKind to BooleanFunctionCall.
      final v09Catalog = CodegenCatalog.fromJson({
        'catalogId': 'https://a2ui.org/catalogs/test/v09_returns',
        'protocolVersion': '0.9',
        'components': <String, dynamic>{},
        'functions': {'getObj': fnSchema('getObj', 'object')},
      });
      final AnalysedCatalog analysedV09 = CatalogAnalyzer.analyzeCodegen(
        v09Catalog,
      );
      final String v09Code = PythonEmitter(
        AnalysedCatalog(
          catalogId: analysedV09.catalogId,
          specVersion: analysedV09.specVersion,
          components: analysedV09.components,
          functions: {
            ...analysedV09.functions,
            'getVal': const AnalysedFunctionApi(
              name: 'getVal',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.validationResult,
            ),
          },
          enums: analysedV09.enums,
          objectModels: analysedV09.objectModels,
        ),
      ).generate();
      expect(v09Code, contains('class GetObj(ObjectFunctionCall):'));
      expect(v09Code, contains('class GetVal(BooleanFunctionCall):'));
      expect(v09Code, isNot(contains('ValidationResultFunctionCall')));
    });

    test(
      'maps non-primitive DynamicType unions and v1.0 unconstrained function '
      'params without untyped FunctionCall holes',
      () {
        final v10Catalog = CodegenCatalog.fromJson({
          'catalogId': 'https://a2ui.org/catalogs/test/dynamic_unions',
          'protocolVersion': '1.0',
          'components': <String, dynamic>{},
          'functions': {
            'checkLen': {
              'type': 'object',
              'returnType': 'validationResult',
              'properties': {
                '@call': {'const': 'checkLen'},
                'args': {
                  'type': 'object',
                  'properties': {
                    'strOrArr': {
                      'oneOf': [
                        {'type': 'string'},
                        {'type': 'array'},
                        {r'$ref': r'common_types.json#/$defs/DataBinding'},
                        {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                      ],
                    },
                    'typedNums': {
                      'oneOf': [
                        {
                          'type': 'array',
                          'items': {'type': 'integer'},
                        },
                        {r'$ref': r'common_types.json#/$defs/DataBinding'},
                        {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                      ],
                    },
                    'anything': {'description': 'Unconstrained required.'},
                    'optAny': {'description': 'Unconstrained optional.'},
                  },
                  'required': ['strOrArr', 'typedNums', 'anything'],
                },
              },
            },
          },
        });
        final String v10Code = PythonEmitter(
          CatalogAnalyzer.analyzeCodegen(v10Catalog),
        ).generate();
        expect(v10Code, contains('str_or_arr: DynamicString | DynamicArray,'));
        expect(
          v10Code,
          contains(
            'typed_nums: Sequence[int] | DataBinding | NonVoidFunctionCall,',
          ),
        );
        expect(v10Code, contains('anything: DynamicValue | None,'));
        expect(v10Code, contains('opt_any: Optional[DynamicValue] = None,'));
        expect(v10Code, isNot(contains('| FunctionCall')));
      },
    );

    test(
      'stamps CATALOG_ID on v1.0 components and catalog functions but not v0.9',
      () {
        final v1Json = <String, dynamic>{
          'catalogId': 'https://example.com/catalogs/demo/v1/catalog.json',
          'protocolVersion': '1.0',
          'components': {
            'DemoTile': {
              'type': 'object',
              'properties': {
                'component': {'const': 'DemoTile'},
                'title': {'type': 'string'},
              },
              'required': ['component', 'title'],
            },
          },
          'functions': {
            'formatTitle': {
              'type': 'object',
              'properties': {
                'call': {'const': 'formatTitle'},
                'args': {
                  'type': 'object',
                  'properties': {
                    'value': {'type': 'string'},
                  },
                  'required': ['value'],
                },
              },
              'returnType': 'string',
            },
          },
        };
        final String v1Code = PythonEmitter(
          CatalogAnalyzer.analyzeCodegen(CodegenCatalog.fromJson(v1Json)),
        ).generate();

        expect(
          v1Code,
          contains(
            'class DemoTile(ComponentBuilderNode, catalog_id=CATALOG_ID):',
          ),
        );
        expect(
          v1Code,
          contains(
            'class FormatTitle(StringFunctionCall, catalog_id=CATALOG_ID):\n'
            '    r"""Invokes catalog function formatTitle."""\n'
            '\n'
            '    def __init__(self, *, value: str, **kwargs: Any):\n'
            '        super().__init__(call="formatTitle", args={"value": value}, **kwargs)',
          ),
        );

        // System @-prefixed functions and empty catalogId catalogs are not self-stamped,
        // and keyword / bare-@ function names sanitize into valid Python class names.
        const sysFnCatalog = AnalysedCatalog(
          catalogId: 'https://example.com/catalogs/demo/v1/catalog.json',
          specVersion: '1.0',
          components: {},
          functions: {
            '@index': AnalysedFunctionApi(
              name: '@index',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.number,
            ),
            'true': AnalysedFunctionApi(
              name: 'true',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.boolean,
            ),
            'false': AnalysedFunctionApi(
              name: 'false',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.boolean,
            ),
            'none': AnalysedFunctionApi(
              name: 'none',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.void_,
            ),
            '@': AnalysedFunctionApi(
              name: '@',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.any,
            ),
          },
          enums: {},
          objectModels: {},
        );
        final String sysCode = PythonEmitter(sysFnCatalog).generate();
        expect(sysCode, contains('class Index(NumberFunctionCall):'));
        expect(sysCode, contains('call="@index"'));
        expect(
          sysCode,
          contains('class True_(BooleanFunctionCall, catalog_id=CATALOG_ID):'),
        );
        expect(
          sysCode,
          contains('class False_(BooleanFunctionCall, catalog_id=CATALOG_ID):'),
        );
        expect(
          sysCode,
          contains('class None_(VoidFunctionCall, catalog_id=CATALOG_ID):'),
        );
        expect(sysCode, contains('class Function(AnyFunctionCall):'));
        expect(sysCode, contains('call="@"'));
        expect(sysCode, isNot(contains('class @')));
        expect(sysCode, isNot(contains('class True(')));
        expect(sysCode, isNot(contains('class False(')));
        expect(sysCode, isNot(contains('class None(')));

        const emptyIdCatalog = AnalysedCatalog(
          catalogId: '',
          specVersion: '1.0',
          components: {
            'Bare': AnalysedComponentApi(
              name: 'Bare',
              properties: {},
              requiredProperties: [],
            ),
          },
          functions: {
            'ping': AnalysedFunctionApi(
              name: 'ping',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.void_,
            ),
          },
          enums: {},
          objectModels: {},
        );
        final String emptyIdCode = PythonEmitter(emptyIdCatalog).generate();
        expect(emptyIdCode, contains('class Bare(ComponentBuilderNode):'));
        expect(emptyIdCode, contains('class Ping(VoidFunctionCall):'));
        expect(emptyIdCode, isNot(contains('catalog_id=CATALOG_ID')));

        final v09Json = Map<String, dynamic>.from(v1Json)
          ..['protocolVersion'] = 'v0.9.1';
        final String v09Code = PythonEmitter(
          CatalogAnalyzer.analyzeCodegen(CodegenCatalog.fromJson(v09Json)),
        ).generate();
        expect(v09Code, contains('class DemoTile(ComponentBuilderNode):'));
        expect(v09Code, contains('class FormatTitle(StringFunctionCall):'));
        expect(v09Code, isNot(contains('catalog_id=CATALOG_ID')));
      },
    );

    test(
      'wraps long Literal enums, disambiguates colliding function class names, '
      'and formats non-primitive enum literals',
      () {
        const catalog = AnalysedCatalog(
          catalogId: 'https://example.com/catalogs/emitter/v1/catalog.json',
          specVersion: '1.0',
          components: {
            'Alert': AnalysedComponentApi(
              name: 'Alert',
              properties: {
                'mode': PropertyDescriptor(
                  name: 'mode',
                  isRequired: false,
                  type: EnumType(
                    name: 'AlertMode',
                    values: [
                      1,
                      'informational_banner',
                      'confirmation_dialog',
                      'warning_notification',
                      'critical_interruption',
                      <String>['fallback'],
                    ],
                  ),
                ),
              },
              requiredProperties: [],
            ),
            'AlertFunction': AnalysedComponentApi(
              name: 'AlertFunction',
              properties: {},
              requiredProperties: [],
            ),
          },
          functions: {
            'alert': AnalysedFunctionApi(
              name: 'alert',
              parameters: {},
              requiredParameters: [],
              returnKind: A2uiReturnType.void_,
            ),
          },
          enums: {
            'AlertMode': EnumType(
              name: 'AlertMode',
              values: [
                1,
                'informational_banner',
                'confirmation_dialog',
                'warning_notification',
                'critical_interruption',
                <String>['fallback'],
              ],
            ),
          },
          objectModels: {},
        );

        final String code = PythonEmitter(catalog).generate();
        expect(
          code,
          contains('AlertMode = Literal[\n    1, "informational_banner"'),
        );
        expect(code, contains('"[fallback]"'));
        expect(
          code,
          contains(
            'class AlertFunction2(VoidFunctionCall, catalog_id=CATALOG_ID):',
          ),
        );
      },
    );

    test(
      'creates missing parent and output directories when emitting to disk',
      () {
        final AnalysedCatalog analysed = CatalogAnalyzer.analyzeCodegen(
          CodegenCatalog.fromJson({
            'catalogId': 'https://example.com/catalogs/mkdir/v1/catalog.json',
            'protocolVersion': '1.0',
            'components': <String, Object?>{},
          }),
        );
        final emitter = PythonEmitter(analysed);

        final Directory tmpDir = Directory.systemTemp.createTempSync(
          'codegen-mkdir-',
        );
        try {
          final String nestedFilePath = p.join(
            tmpDir.path,
            'nested_file_parent',
            'custom.py',
          );
          final List<String> writtenFile = emitter.emit(nestedFilePath);
          expect(writtenFile, equals([nestedFilePath]));
          expect(File(nestedFilePath).existsSync(), isTrue);

          final String nestedDirPath = p.join(tmpDir.path, 'nested_out_dir');
          final List<String> writtenDir = emitter.emit(nestedDirPath);
          expect(writtenDir, hasLength(1));
          expect(File(writtenDir.single).existsSync(), isTrue);
        } finally {
          tmpDir.deleteSync(recursive: true);
        }
      },
    );
  });

  group('typeToPython', () {
    test(
      'maps nested dynamic unions and non-canonical dynamic union options',
      () {
        const nestedWithCanonical = DynamicType(
          UnionType([
            UnionType([PrimitiveType(PrimitiveKind.string)]),
            DynamicType(PrimitiveType(PrimitiveKind.integer)),
            ObjectModelType('CustomItem'),
          ]),
        );
        expect(
          typeToPython(nestedWithCanonical),
          equals(
            'DynamicString | DynamicNumber | CustomItem | NonVoidFunctionCall',
          ),
        );

        const fallbackOnly = DynamicType(
          UnionType([ObjectModelType('ItemA'), ObjectModelType('ItemB')]),
        );
        expect(
          typeToPython(fallbackOnly),
          equals('ItemA | ItemB | DataBinding | NonVoidFunctionCall'),
        );
      },
    );
  });
}
