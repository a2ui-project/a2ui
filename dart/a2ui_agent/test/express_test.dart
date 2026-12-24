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

import 'package:a2ui_agent/a2ui_agent.dart';
import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

/// Express prompting and parsing against the published v0.9 basic catalog.
///
/// The rules shared by every SDK are covered by the conformance suites, run
/// by `conformance/express_conformance_test.dart`. The cases here cover what
/// those suites do not: the v0.9 message shapes, decisions of this SDK, and
/// the checks `A2uiRequestProcessor` runs across blocks.
void main() {
  final CatalogApi basic = Catalog.fromJson(
    jsonDecode(
      File('../../catalogs/basic/v0_9/catalog.json').readAsStringSync(),
    ) as Map<String, Object?>,
  );
  final CatalogApi custom = Catalog.fromJson({
    'catalogId': 'https://example.com/custom.json',
    'components': {
      'Gauge': {
        'type': 'object',
        'properties': {
          'component': {'const': 'Gauge'},
          'value': {'type': 'number'},
        },
        'required': ['component', 'value'],
      },
    },
  });
  final CatalogApi v1Basic = Catalog.fromJson(
    jsonDecode(File('../../catalogs/basic/v1/catalog.json').readAsStringSync())
        as Map<String, Object?>,
    protocolVersion: A2uiProtocolVersion.v1_0,
  );
  final CatalogApi v1Custom = Catalog.fromJson({
    'catalogId': 'https://example.com/custom.json',
    'protocolVersion': '1.0',
    'components': {
      'Gauge': {
        'type': 'object',
        'properties': {
          'component': {'const': 'Gauge'},
          'value': {'type': 'number'},
        },
        'required': ['component', 'value'],
      },
    },
  });

  A2uiRequestProcessor processor([List<CatalogApi>? catalogs]) =>
      A2uiRequestProcessor(activeCatalogs: catalogs ?? [basic]);

  /// The messages one block compiles to, as JSON.
  List<Map<String, Object?>> compile(String block) {
    final List<ResponsePart> parts = processor().parseResponse(
      '<a2ui>\n$block\n</a2ui>',
    );
    return [for (final m in (parts.single as A2uiPart).a2ui) m.toJson()];
  }

  /// The components of the one surface a block creates.
  List<Object?> components(String block) {
    final List<Map<String, Object?>> messages = compile(block);
    return (messages[1]['updateComponents']! as Map)['components']! as List;
  }

  Matcher throwsError<T extends A2uiError>() => throwsA(isA<T>());

  group('compiles', () {
    test('a root into createSurface and updateComponents', () {
      expect(compile('root = Text("Hello")'), [
        {
          'version': 'v0.9',
          'createSurface': {
            'surfaceId': 'default_surface',
            'catalogId': basic.id,
            'sendDataModel': false,
          },
        },
        {
          'version': 'v0.9',
          'updateComponents': {
            'surfaceId': 'default_surface',
            'components': [
              {'id': 'root', 'component': 'Text', 'text': 'Hello'},
            ],
          },
        },
      ]);
    });

    test('children named by variable and written inline', () {
      expect(
        components('''
root = Column([title, Text("Inline")])
title = Card(Text("Nested"))
'''),
        [
          {
            'id': 'root',
            'component': 'Column',
            'children': ['title', 'root_children_1'],
          },
          {'id': 'root_children_1', 'component': 'Text', 'text': 'Inline'},
          {'id': 'title', 'component': 'Card', 'child': 'title_child'},
          {'id': 'title_child', 'component': 'Text', 'text': 'Nested'},
        ],
      );
    });

    test('keyword arguments, placeholders and nulls', () {
      expect(
        components('root = TextField("Email", _, null, validationRegexp=".+")'),
        [
          {
            'id': 'root',
            'component': 'TextField',
            'label': 'Email',
            'validationRegexp': '.+',
          },
        ],
      );
    });

    test('common property weight as kwarg', () {
      expect(components('root = Text("Hello", weight=2)'), [
        {'id': 'root', 'component': 'Text', 'text': 'Hello', 'weight': 2},
      ]);
    });

    test('string literals', () {
      expect(
        components(r'''
root = Column([a, b, c])
a = Text(r"C:\temp\n")
b = Text("Line 1\nLine \"2\"")
c = Text("""Say "hi" """)
'''),
        containsAll(<Object?>[
          {'id': 'a', 'component': 'Text', 'text': r'C:\temp\n'},
          {'id': 'b', 'component': 'Text', 'text': 'Line 1\nLine "2"'},
          {'id': 'c', 'component': 'Text', 'text': 'Say "hi" '},
        ]),
      );
    });

    test('checks on the bound value, with and without messages', () {
      final List<Object?> compiled = components(r'''
root = TextField("Zip", $/zip, checks=[?required, ?regex(r"^[0-9]{5}$", "Five digits"), ?length(5, 5)])
''');
      expect((compiled.single! as Map)['checks'], [
        {
          'condition': {
            'call': 'required',
            'args': {
              'value': {'path': '/zip'},
            },
          },
          'message': 'Required check failed',
        },
        {
          'condition': {
            'call': 'regex',
            'args': {
              'value': {'path': '/zip'},
              'pattern': r'^[0-9]{5}$',
            },
          },
          'message': 'Five digits',
        },
        {
          'condition': {
            'call': 'length',
            'args': {
              'value': {'path': '/zip'},
              'min': 5,
              'max': 5,
            },
          },
          'message': 'Length check failed',
        },
      ]);
    });

    test('data assignments into updateDataModel', () {
      expect(
        compile(r'''
$/user/name = "Ada"
$/items = [1, 2]
root = Text($/user/name)
''').last,
        {
          'version': 'v0.9',
          'updateDataModel': {
            'surfaceId': 'default_surface',
            'path': '/',
            'value': {
              'user': {'name': 'Ada'},
              'items': [1, 2],
            },
          },
        },
      );
    });

    test(
      'standalone data assignments emit targeted updateDataModel messages',
      () {
        final List<AgentToRendererMessage> messages = ExpressCompiler([basic])
            .compile(r'''
surface("main")
$/user/name = "Ada"
$/items/0 = "updated"
''');
        expect(
          [for (final m in messages) m.toJson()],
          [
            {
              'version': 'v0.9',
              'updateDataModel': {
                'surfaceId': 'main',
                'path': '/user/name',
                'value': 'Ada',
              },
            },
            {
              'version': 'v0.9',
              'updateDataModel': {
                'surfaceId': 'main',
                'path': '/items/0',
                'value': 'updated',
              },
            },
          ],
        );
      },
    );

    test('root data model replacement and array override on createSurface', () {
      expect(
        (compile(r'''
$/stale = "remove_me"
$/ = {items: ["a", "b"]}
$/items/1 = "B"
$/matrix/0/1 = "cell"
root = Text("hi")
''').last['updateDataModel']!
            as Map)['value'],
        {
          'items': ['a', 'B'],
          'matrix': [
            [null, 'cell'],
          ],
        },
      );
    });

    test(
      'rejects invalid list or primitive path traversal on createSurface',
      () {
        expect(
          () => compile(r'''
$/items = ["a", "b"]
$/items/foo = "bar"
root = Text("hi")
'''),
          throwsA(isA<A2uiValidationError>()),
        );
        expect(
          () => compile(r'''
$/user = "Ada"
$/user/name = "Lovelace"
root = Text("hi")
'''),
          throwsA(isA<A2uiValidationError>()),
        );
        expect(
          () => compile(r'''
$/items/99999 = "too_large"
root = Text("hi")
'''),
          throwsA(isA<A2uiValidationError>()),
        );
      },
    );

    test('data assignments into a map assigned earlier', () {
      expect(
        (compile(r'''
$/user = {name: "Ada"}
$/user/age = 36
$/action = Event("go")
$/action/event/extra = null
root = Text($/user/name)
''').last['updateDataModel']!
            as Map)['value'],
        {
          'user': {'name': 'Ada', 'age': 36},
          'action': {
            'event': {'name': 'go', 'extra': null},
          },
        },
      );
    });

    test('an integer too large for an int as a double', () {
      expect(components('root = Text("x", weight=99999999999999999999)'), [
        {'id': 'root', 'component': 'Text', 'text': 'x', 'weight': 1e20},
      ]);
    });

    test('line-wrapped identifiers, paths, and single-line strings', () {
      expect(
        components(
          'root = Column([card2\nRating], justify="start\n")\n'
          'card2\nRating = Card(lights\nCheckbox)\n'
          'lightsCheckbox = Text(\$/\nform/phone)',
        ),
        containsAll(<Object?>[
          {
            'id': 'root',
            'component': 'Column',
            'children': ['card2Rating'],
            'justify': 'start',
          },
          {'id': 'card2Rating', 'component': 'Card', 'child': 'lightsCheckbox'},
          {
            'id': 'lightsCheckbox',
            'component': 'Text',
            'text': {'path': '/form/phone'},
          },
        ]),
      );
    });

    test('positional numeric weight skipping non-numeric properties', () {
      expect(components('root = Column([a], 2)\na = Text("hi")'), [
        {
          'id': 'root',
          'component': 'Column',
          'children': ['a'],
          'weight': 2,
        },
        {'id': 'a', 'component': 'Text', 'text': 'hi'},
      ]);
    });

    test(
      'coerces string option literals when options uses oneOf with DataBinding '
      r'and local $defs item ref',
      () {
        final CatalogApi unionOptionsCatalog = Catalog.fromJson({
          r'$schema': 'https://json-schema.org/draft/2020-12/schema',
          'catalogId': 'test/union_options',
          'protocolVersion': '1.0',
          'components': {
            'ToggleGroup': {
              'type': 'object',
              'properties': {
                'component': {'const': 'ToggleGroup'},
                'options': {
                  'oneOf': [
                    {
                      'type': 'array',
                      'items': {r'$ref': r'#/$defs/SelectOption'},
                    },
                    {r'$ref': r'common_types.json#/$defs/DataBinding'},
                  ],
                },
              },
              'required': ['component', 'options'],
            },
          },
          r'$defs': {
            'SelectOption': {
              'type': 'object',
              'properties': {
                'label': {r'$ref': r'common_types.json#/$defs/DynamicString'},
                'value': {'type': 'string'},
              },
              'required': ['label', 'value'],
            },
          },
        });
        final compiler = ExpressCompiler([unionOptionsCatalog]);
        final List<AgentToRendererMessage> inlineMessages = compiler.compile(
          'root = ToggleGroup(["Day", "Week"])',
        );
        expect(
          (inlineMessages.single.toJson()['createSurface']!
              as Map)['components'],
          [
            {
              'id': 'root',
              'component': 'ToggleGroup',
              'options': [
                {'label': 'Day', 'value': 'Day'},
                {'label': 'Week', 'value': 'Week'},
              ],
            },
          ],
        );

        final List<AgentToRendererMessage> boundMessages = compiler.compile(
          r'root = ToggleGroup($/choices)',
        );
        expect(
          (boundMessages.single.toJson()['createSurface']!
              as Map)['components'],
          [
            {
              'id': 'root',
              'component': 'ToggleGroup',
              'options': {'@path': '/choices'},
            },
          ],
        );
      },
    );

    group('number literals', () {
      /// The `value` of a `Gauge` written with [literal].
      Object? gauge(String literal) {
        final List<ResponsePart> parts = processor([custom])
            .parseResponse('<a2ui>surface("g"); root = Gauge($literal)</a2ui>');
        final AgentToRendererMessage last =
            (parts.single as A2uiPart).a2ui.last;
        return (last as UpdateComponentsMessage).components.single['value'];
      }

      // Integer text (no '.', 'e' or 'E') is an exact int while it fits in
      // one; everything else is a double, read the way `double.parse` does.
      final cases = <String, (Object, Matcher)>{
        '.5': (0.5, isA<double>()),
        '-.25': (-0.25, isA<double>()),
        '1.': (1.0, isA<double>()),
        '+3': (3, isA<int>()),
        '1e2': (100.0, isA<double>()),
        '1E-2': (0.01, isA<double>()),
        '2.5e-7': (2.5e-7, isA<double>()),
        '9007199254740991': (9007199254740991, isA<int>()),
        '9007199254740993': (9007199254740993, isA<int>()),
        '18446744073709551616': (18446744073709552000.0, isA<double>()),
        '-0': (0, isA<int>()),
      };
      for (final MapEntry<String, (Object, Matcher)> entry in cases.entries) {
        test(entry.key, () {
          final Object? value = gauge(entry.key);
          expect(value, entry.value.$2);
          expect(value, entry.value.$1);
        });
      }

      test('out of the double range is a parse error', () {
        expect(() => gauge('1e999'), throwsError<A2uiParseError>());
        expect(() => gauge('-1e999'), throwsError<A2uiParseError>());
      });
    });
  });

  group('parses a response', () {
    test('checking each block against the surfaces earlier blocks built', () {
      final List<ResponsePart> parts = processor().parseResponse('''
Here it is.
```
<a2ui>
surface("s1")
root = Text("</a2ui> inside a string")
</a2ui>
```
And now some data.
<a2ui>
surface("s1")
\$/title = "Hello"
</a2ui>
<a2ui>deleteSurface("s1")</a2ui>
''');
      expect(parts, hasLength(5));
      expect((parts[0] as TextPart).text, 'Here it is.');
      expect((parts[1] as A2uiPart).a2ui.map((m) => m.runtimeType), [
        CreateSurfaceMessage,
        UpdateComponentsMessage,
      ]);
      expect((parts[2] as TextPart).text, 'And now some data.');
      expect((parts[3] as A2uiPart).a2ui.single, isA<UpdateDataModelMessage>());
      expect((parts[4] as A2uiPart).a2ui.single, isA<DeleteSurfaceMessage>());
    });

    test('rejects several v0.9 catalogs', () {
      expect(
        () => processor([basic, custom]),
        throwsA(isA<A2uiCatalogError>()),
      );
    });

    test('v1.0 surface and component extensions kwargs', () {
      final List<AgentToRendererMessage> compiled = ExpressCompiler([v1Basic])
          .compile(
            'surface("s", extensions={surf_ext: {version: 1}})\n'
            'root = Text("Hello", extensions={comp_ext: true})',
          );
      expect(compiled.single.toJson(), {
        'version': '1.0',
        'createSurface': {
          'surfaceId': 's',
          'catalogId': v1Basic.id,
          'sendDataModel': false,
          'metadata': {
            'extensions': {
              'surf_ext': {'version': 1},
            },
          },
          'components': [
            {
              'id': 'root',
              'component': 'Text',
              'text': 'Hello',
              '@metadata': {
                'extensions': {'comp_ext': true},
              },
            },
          ],
        },
      });
      expect(
        () =>
            ExpressCompiler([v1Basic])
                .compile('root = Text("Hello", extensions={"bad-key": true})'),
        throwsError<A2uiValidationError>(),
      );
      expect(
        () =>
            ExpressCompiler([basic])
                .compile('root = Text("Hello", extensions={comp_ext: true})'),
        throwsError<A2uiValidationError>(),
      );
      expect(
        () =>
            ExpressCompiler([v1Basic])
                .compile('root = Text("Hello", extensions=[1, 2])'),
        throwsError<A2uiValidationError>(),
      );
      final List<AgentToRendererMessage> viaVar = ExpressCompiler([v1Basic])
          .compile(
            'ext = {comp_ext: 42}\n'
            'root = Text("Hello", extensions=ext)',
          );
      expect(
        viaVar.single.toJson()['createSurface'],
        containsPair('components', [
          {
            'id': 'root',
            'component': 'Text',
            'text': 'Hello',
            '@metadata': {
              'extensions': {'comp_ext': 42},
            },
          },
        ]),
      );

      final CatalogApi extPropCatalog = Catalog.fromJson({
        'catalogId': 'https://example.com/ext_prop.json',
        'protocolVersion': '1.0',
        'components': {
          'FilePicker': {
            'type': 'object',
            'properties': {
              'component': {'const': 'FilePicker'},
              'extensions': {
                'type': 'array',
                'items': {'type': 'string'},
              },
            },
            'required': ['component', 'extensions'],
          },
        },
      });
      final List<AgentToRendererMessage> extPropCompiled = ExpressCompiler([
        extPropCatalog,
      ]).compile('root = FilePicker(extensions=[".png", ".jpg"])');
      expect(
        extPropCompiled.single.toJson()['createSurface'],
        containsPair('components', [
          {
            'id': 'root',
            'component': 'FilePicker',
            'extensions': ['.png', '.jpg'],
          },
        ]),
      );
    });

    test('compile accepts optional surfaceId override', () {
      final compiler = ExpressCompiler([v1Basic]);

      final List<AgentToRendererMessage> implicitSurface = compiler.compile(
        'root = Text("Hello")',
        surfaceId: 'custom_surface',
      );
      expect(
        (implicitSurface.single.toJson()['createSurface']! as Map)['surfaceId'],
        'custom_surface',
      );

      final List<AgentToRendererMessage> directiveWithoutId = compiler.compile(
        'surface(sendDataModel=true)\nroot = Text("Hello")',
        surfaceId: 'custom_surface',
      );
      expect(
        (directiveWithoutId.single.toJson()['createSurface']!
            as Map)['surfaceId'],
        'custom_surface',
      );

      final List<AgentToRendererMessage> explicitDirective = compiler.compile(
        'surface("explicit_surface")\nroot = Text("Hello")',
        surfaceId: 'custom_surface',
      );
      expect(
        (explicitDirective.single.toJson()['createSurface']!
            as Map)['surfaceId'],
        'explicit_surface',
      );

      final List<AgentToRendererMessage> dataOnly = compiler.compile(
        r'$/count = 1',
        surfaceId: 'data_surface',
      );
      expect(
        (dataOnly.single.toJson()['updateDataModel']! as Map)['surfaceId'],
        'data_surface',
      );

      final CatalogApi fnCatalog = Catalog.fromJson({
        'catalogId': 'https://example.com/fn_surface.json',
        'protocolVersion': '1.0',
        'components': {
          'Text': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Text'},
              'text': {'type': 'string'},
            },
            'required': ['component', 'text'],
          },
        },
        'functions': {
          'notify': {
            'description': 'Shows a notification.',
            'allowedCallers': 'agentOnly',
            'parameters': {
              'type': 'object',
              'properties': {
                'message': {'type': 'string'},
              },
              'required': ['message'],
            },
            'returnType': 'void',
          },
        },
      });
      final List<AgentToRendererMessage> callThenSurface = ExpressCompiler([
        fnCatalog,
      ]).compile('notify("Saved")\nroot = Text("Hi")', surfaceId: 'call_surf');
      expect(callThenSurface, hasLength(2));
      expect(
        (callThenSurface[1].toJson()['createSurface']! as Map)['surfaceId'],
        'call_surf',
      );
    });
  });

  group('rejects', () {
    final cases = <String, (String, Matcher)>{
      'a property given twice': (
        'root = Text("x", "h1", variant="h2")',
        throwsError<A2uiValidationError>(),
      ),
      // A block without root updates a surface an earlier response created,
      // which a processor checking one response on its own does not hold.
      'components without root': (
        r'$/title = "x"; title = Text($/title)',
        throwsError<A2uiIntegrityError>(),
      ),
      'too many arguments': (
        'root = Card(a, b); a = Text("A"); b = Text("B")',
        throwsError<A2uiValidationError>(),
      ),
      'an unassigned variable': (
        'root = Card(body)',
        throwsError<A2uiValidationError>(),
      ),
      'a block without root': (
        'title = Text("x")',
        throwsError<A2uiIntegrityError>(),
      ),
      'a block without components or data': (
        'surface("s1")',
        throwsError<A2uiValidationError>(),
      ),
      'a standalone function call, which v0.9 has no message for': (
        'openUrl("https://a2ui.org")',
        throwsError<A2uiValidationError>(),
      ),
      'a component nothing reaches from root': (
        'root = Text("x"); orphan = Text("y")',
        throwsError<A2uiIntegrityError>(),
      ),
      'two top-level components with the same explicit id': (
        'root = Column([a, b]); a = Text("x", id="dup"); '
            'b = Text("y", id="dup")',
        throwsError<A2uiValidationError>(),
      ),
      'two inline components with the same explicit id': (
        'root = Column([Text("x", id="dup"), Text("y", id="dup")])',
        throwsError<A2uiValidationError>(),
      ),
    };
    for (final MapEntry<String, (String, Matcher)> entry in cases.entries) {
      test(entry.key, () {
        expect(() => compile(entry.value.$1), entry.value.$2);
      });
    }
  });

  group('reports where a syntax error is', () {
    final cases = <String, (String, String)>{
      'one the parser finds': (
        'root = Text("x")\nb = Text("y"',
        "line 2, column 13: mismatched input '<EOF>'",
      ),
      'one the lexer finds': (
        'root = ^Text("x")',
        "line 1, column 8: token recognition error at: '^'",
      ),
      'an argument given twice': (
        'root = Text(text="a", text="b")',
        "line 1, column 23: argument 'text' is given twice.",
      ),
    };
    for (final MapEntry<String, (String, String)> entry in cases.entries) {
      test(entry.key, () {
        expect(
          () => compile(entry.value.$1),
          throwsA(
            isA<A2uiParseError>().having(
              (e) => e.message,
              'message',
              contains('Express syntax error at ${entry.value.$2}'),
            ),
          ),
        );
      });
    }
  });

  group('promptSnippet', () {
    test('annotates the catalog signatures', () {
      final String snippet = processor().promptSnippet;
      expect(
        snippet,
        contains(
          '• TextField(label, value?, variant? (static), '
          'validationRegexp? (static), '
          'weight? (static), checks?)',
        ),
      );
      expect(
        snippet,
        contains(
          '• Button(child (component ID), variant? (static), action (action), '
          'weight? (static), checks?)',
        ),
      );
      expect(snippet, contains('• formatString(value)'));
      expect(snippet, contains('• openUrl(url)'));
    });

    test('describes each function', () {
      expect(
        processor().promptSnippet,
        contains(
          '• required(value)\n'
          '  - Description: Checks that the value is not null, undefined, or '
          'empty.',
        ),
      );
    });

    test('describes only the statements of the allowed messages', () {
      String snippet(List<String> allowed) =>
          ExpressFormatFactory(allowedMessages: allowed)
              .createFormat([basic])
              .promptGenerator
              .generate();

      final String data = snippet(['updateDataModel']);
      expect(data, contains(r'$/path/to/key = "value"'));
      expect(data, contains('surface("dashboard-surface-1")'));
      expect(data, isNot(contains('root = ')));
      expect(data, isNot(contains('deleteSurface(')));
      expect(data, contains('\n6. Surface targeting'));

      final String update = snippet(['updateComponents']);
      expect(update, contains('_template('));
      expect(update, isNot(contains("reserved variable 'root'")));
      expect(update, isNot(contains('root = ComponentB(...)')));

      final String delete = snippet(['deleteSurface']);
      expect(delete, contains('deleteSurface("dashboard-surface-1")'));
      expect(delete, isNot(contains('surface(surfaceId)')));
    });

    test('rejects an allowed message v0.9 does not have', () {
      expect(
        () =>
            const ExpressFormatFactory(allowedMessages: ['callFunction'])
                .createFormat([basic])
                .promptGenerator
                .generate(),
        throwsA(isA<ArgumentError>()),
      );
    });

    test('names each catalog when there are several', () {
      final String snippet = processor([v1Basic, v1Custom]).promptSnippet;
      expect(snippet, contains('## Catalog `${v1Basic.id}`'));
      expect(snippet, contains('## Catalog `${v1Custom.id}`'));
      expect(snippet, contains('• Gauge(value (static))'));
    });

    test('omits Event userMessage= before v1.0', () {
      final String snippet = processor().promptSnippet;
      expect(
        snippet,
        contains(
          '8. Action events: represent server-side actions using the Event '
          'helper:\n'
          r'   Event("save_deal", {rep: $/form/rep})',
        ),
      );
      expect(snippet, isNot(contains('userMessage=')));
    });

    test('introspects oneOf and anyOf unions for object and array-of-objects '
        'property details', () {
      final CatalogApi charts = Catalog.fromJson({
        'catalogId': 'https://example.com/charts.json',
        'protocolVersion': '1.0',
        'components': {
          'LineChart': {
            'type': 'object',
            'description': 'Renders a line chart.',
            'properties': {
              'component': {'const': 'LineChart'},
              'series': {
                'description':
                    'Array of data series, where each series represents a '
                    'package or metric line.',
                'oneOf': [
                  {
                    'type': 'array',
                    'items': {
                      'type': 'object',
                      'properties': {
                        'name': {
                          'type': 'string',
                          'description': 'Name of the series',
                        },
                        'color': {
                          'type': 'string',
                          'description': 'Hex color code',
                        },
                        'data': {
                          'type': 'array',
                          'description': 'Points along the line',
                          'items': {
                            'type': 'object',
                            'properties': {
                              'date': {'type': 'string'},
                              'value': {'type': 'number'},
                            },
                            'required': ['value'],
                          },
                        },
                      },
                      'required': ['name', 'data'],
                    },
                  },
                  {r'$ref': r'common_types.json#/$defs/DataBinding'},
                ],
              },
              'points': {
                'anyOf': [
                  {r'$ref': r'common_types.json#/$defs/DataBinding'},
                  {
                    'type': 'array',
                    'items': {r'$ref': r'#/$defs/PointItem'},
                  },
                ],
              },
              'config': {
                'description': 'Chart configuration object.',
                'oneOf': [
                  {
                    'type': 'object',
                    'properties': {
                      'showLegend': {
                        'type': 'boolean',
                        'description': 'Whether to show the legend',
                      },
                      'yAxisLabel': {'type': 'string'},
                    },
                  },
                  {r'$ref': r'common_types.json#/$defs/DataBinding'},
                ],
              },
              'center': {
                'anyOf': [
                  {
                    'type': 'object',
                    'properties': {
                      'lat': {'type': 'number'},
                      'lng': {'type': 'number'},
                    },
                  },
                  {r'$ref': r'common_types.json#/$defs/DataBinding'},
                ],
              },
            },
            'required': ['component', 'series'],
          },
        },
        r'$defs': {
          'PointItem': {
            'type': 'object',
            'properties': {
              'x': {'type': 'number', 'description': 'X coordinate'},
              'y': {'type': 'number', 'description': 'Y coordinate'},
            },
            'required': ['x', 'y'],
          },
        },
      });

      final String snippet = processor([charts]).promptSnippet;
      expect(
        snippet,
        contains(
          '• LineChart(series, points?, config?, center?)\n'
          '  - Description: Renders a line chart.\n'
          '  - series: Array of data series, where each series represents a '
          'package or metric line.\n'
          '    List of maps keys:\n'
          '    * name - Name of the series\n'
          '    * color - Hex color code\n'
          '    * data - Points along the line\n'
          '      List of maps keys:\n'
          '      * date\n'
          '      * value\n'
          '  - points: List of maps with keys:\n'
          '    * x - X coordinate\n'
          '    * y - Y coordinate\n'
          '  - config: Chart configuration object.\n'
          '    Map keys:\n'
          '    * showLegend - Whether to show the legend\n'
          '    * yAxisLabel\n'
          '  - center: Map with keys:\n'
          '    * lat\n'
          '    * lng',
        ),
      );
    });

    test('handles locally flattened wire envelopes, allOf composition, local '
        r'enum $defs, and local $ref aliases to common_types', () {
      final CatalogApi flattened = Catalog.fromJson({
        'catalogId': 'https://example.com/flattened.json',
        'protocolVersion': '1.0',
        'components': {
          'CompositeWidget': {
            'type': 'object',
            'description':
                'Widget exercising flattened common_types and allOf schemas.',
            'properties': {
              'component': {'const': 'CompositeWidget'},
              'title': {
                'description': 'Display title.',
                r'$ref': r'#/$defs/common_types_DynamicString',
              },
              'iconName': {
                'description': 'Icon identifier.',
                'oneOf': [
                  {r'$ref': r'#/$defs/StandardIconEnum'},
                  {
                    'type': 'object',
                    'properties': {
                      'svgPath': {'type': 'string'},
                    },
                  },
                ],
              },
              'settings': {
                'description': 'Merged settings object.',
                'allOf': [
                  {r'$ref': r'#/$defs/BaseSettings'},
                  {
                    'type': 'object',
                    'properties': {
                      'theme': {'type': 'string', 'description': 'Color theme'},
                    },
                  },
                ],
              },
              'rows': {
                'type': 'array',
                'items': {
                  'allOf': [
                    {r'$ref': r'#/$defs/BaseRow'},
                    {
                      'properties': {
                        'badge': {
                          'type': 'string',
                          'description': 'Optional row badge',
                        },
                      },
                    },
                  ],
                },
              },
              'onTap': {r'$ref': r'#/$defs/LocalActionAlias'},
              'content': {r'$ref': r'#/$defs/LocalChildAlias'},
            },
            'required': ['component', 'title'],
          },
        },
        r'$defs': {
          'common_types_DataBinding': {
            'type': 'object',
            'properties': {
              '@path': {'type': 'string'},
            },
            'required': ['@path'],
          },
          'common_types_FunctionCall': {
            'type': 'object',
            'properties': {
              '@call': {'type': 'string'},
              'args': {'type': 'object'},
              'returnType': {'type': 'string'},
            },
            'required': ['@call'],
          },
          'common_types_DynamicString': {
            'oneOf': [
              {r'$ref': r'#/$defs/common_types_DataBinding'},
              {
                'allOf': [
                  {r'$ref': r'#/$defs/common_types_FunctionCall'},
                  {
                    'properties': {
                      'returnType': {'const': 'string'},
                    },
                  },
                ],
              },
              {
                'allOf': [
                  {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                  {
                    'properties': {
                      'returnType': {'const': 'string'},
                    },
                  },
                ],
              },
              {'type': 'string'},
            ],
          },
          'StandardIconEnum': {
            'type': 'string',
            'enum': ['home', 'search', 'settings'],
          },
          'BaseSettings': {
            'type': 'object',
            'properties': {
              'compact': {
                'type': 'boolean',
                'description': 'Use compact spacing',
              },
            },
          },
          'BaseRow': {
            'type': 'object',
            'properties': {
              'id': {'type': 'string', 'description': 'Row identifier'},
            },
          },
          'LocalActionAlias': {r'$ref': r'common_types.json#/$defs/Action'},
          'LocalChildAlias': {r'$ref': r'common_types.json#/$defs/ComponentId'},
        },
      });

      final String snippet = processor([flattened]).promptSnippet;
      expect(
        snippet,
        contains(
          '• CompositeWidget(title, iconName? (static), settings? (static), '
          'rows? (static), onTap? (action), content? (component ID))\n'
          '  - Description: Widget exercising flattened common_types and '
          'allOf schemas.\n'
          '  - title: Display title.\n'
          "  - iconName: Icon identifier. Must be one of: 'home', 'search', "
          "'settings'\n"
          '  - settings: Merged settings object.\n'
          '    Map keys:\n'
          '    * compact - Use compact spacing\n'
          '    * theme - Color theme\n'
          '  - rows: List of maps with keys:\n'
          '    * id - Row identifier\n'
          '    * badge - Optional row badge',
        ),
      );
      expect(snippet, isNot(contains('@path')));
      expect(snippet, isNot(contains('@call')));
      expect(snippet, isNot(contains('returnType')));
      expect(snippet, isNot(contains('svgPath')));
    });

    test('recursively expands 3-level nested BookingOverview properties', () {
      final CatalogApi booking = Catalog.fromJson({
        'catalogId': 'https://example.com/booking.json',
        'protocolVersion': '1.0',
        'components': {
          'BookingOverview': {
            'type': 'object',
            'description':
                'Displays a booking summary with a nested confirmation action.',
            'properties': {
              'component': {'const': 'BookingOverview'},
              'basketId': {
                'type': 'string',
                'description': 'Basket id from the booking tool result.',
              },
              'confirmAction': {
                'description': "The command the card's Confirm sends.",
                'anyOf': [
                  {
                    'type': 'object',
                    'properties': {
                      'command': {
                        'type': 'object',
                        'properties': {
                          'name': {'type': 'string'},
                          'attributes': {
                            'anyOf': [
                              {
                                'type': 'array',
                                'items': {
                                  'type': 'object',
                                  'properties': {
                                    'name': {'type': 'string'},
                                    'value': {
                                      'type': ['string', 'null'],
                                    },
                                  },
                                  'required': ['name'],
                                },
                              },
                              {'type': 'null'},
                            ],
                          },
                        },
                        'required': ['name'],
                      },
                    },
                    'required': ['command'],
                  },
                  {'type': 'null'},
                ],
              },
            },
            'required': ['component', 'basketId'],
          },
        },
      });

      final String snippet = processor([booking]).promptSnippet;
      expect(
        snippet,
        contains(
          '• BookingOverview(basketId (static), confirmAction? (static))\n'
          '  - Description: Displays a booking summary with a nested '
          'confirmation action.\n'
          '  - basketId: Basket id from the booking tool result.\n'
          "  - confirmAction: The command the card's Confirm sends.\n"
          '    Map keys:\n'
          '    * command\n'
          '      Map keys:\n'
          '      * name\n'
          '      * attributes\n'
          '        List of maps keys:\n'
          '        * name\n'
          '        * value',
        ),
      );
    });

    test(r'expands sibling $defs and shared in-memory property maps '
        'independently', () {
      final CatalogApi addresses = Catalog.fromJson({
        'catalogId': 'https://example.com/addresses.json',
        'protocolVersion': '1.0',
        'components': {
          'AddressPair': {
            'type': 'object',
            'properties': {
              'component': {'const': 'AddressPair'},
              'billing': {
                'description': 'Billing address.',
                r'$ref': r'#/$defs/Address',
              },
              'shipping': {
                'description': 'Shipping address.',
                r'$ref': r'#/$defs/Address',
              },
              'contacts': {
                'description': 'Primary and backup contacts.',
                'type': 'object',
                'properties': {
                  'primary': {'type': 'object'},
                  'backup': {'type': 'object'},
                },
              },
            },
            'required': ['component', 'billing'],
          },
        },
        r'$defs': {
          'Address': {
            'type': 'object',
            'properties': {
              'street': {'type': 'string'},
              'geo': {
                'type': 'object',
                'properties': {
                  'lat': {'type': 'number'},
                  'lng': {'type': 'number'},
                },
              },
            },
          },
        },
      });

      // Wire the exact same Map instance into two sibling sub-keys so we also
      // prove activePropertyMaps unwinds in its finally block.
      final sharedContact = <String, Object?>{
        'type': 'object',
        'properties': <String, Object?>{
          'email': {'type': 'string'},
        },
      };
      final resolvedProps =
          addresses.resolvedComponentSchema('AddressPair')!.value['properties']!
              as Map<Object?, Object?>;
      final contactsProps =
          (resolvedProps['contacts']! as Map<Object?, Object?>)['properties']!
              as Map<Object?, Object?>;
      contactsProps['primary'] = sharedContact;
      contactsProps['backup'] = sharedContact;

      final String snippet = processor([addresses]).promptSnippet;
      expect(
        snippet,
        contains(
          '  - billing: Billing address.\n'
          '    Map keys:\n'
          '    * street\n'
          '    * geo\n'
          '      Map keys:\n'
          '      * lat\n'
          '      * lng\n'
          '  - shipping: Shipping address.\n'
          '    Map keys:\n'
          '    * street\n'
          '    * geo\n'
          '      Map keys:\n'
          '      * lat\n'
          '      * lng\n'
          '  - contacts: Primary and backup contacts.\n'
          '    Map keys:\n'
          '    * primary\n'
          '      Map keys:\n'
          '      * email\n'
          '    * backup\n'
          '      Map keys:\n'
          '      * email',
        ),
      );
    });

    test('stops immediately on direct, mutual, and array in-memory cyclic '
        'property maps', () {
      final CatalogApi cyclicCat = Catalog.fromJson({
        'catalogId': 'https://example.com/in_memory_cycles.json',
        'protocolVersion': '1.0',
        'components': {
          'CyclicTree': {
            'type': 'object',
            'properties': {
              'component': {'const': 'CyclicTree'},
              'direct': {'description': 'Self-cyclic map.', 'type': 'object'},
              'mutual': {
                'description': 'Mutually cyclic maps.',
                'type': 'object',
              },
              'arrayCycle': {
                'description': 'Array self-cycle.',
                'type': 'object',
              },
            },
            'required': ['component'],
          },
        },
      });

      final resolvedProps =
          cyclicCat.resolvedComponentSchema('CyclicTree')!.value['properties']!
              as Map<Object?, Object?>;

      // Direct cycle: directNode.self -> directNode (Map<Object?, Object?>).
      final directProps = <Object?, Object?>{
        'label': <Object?, Object?>{'type': 'string'},
      };
      final directNode = <Object?, Object?>{
        'description': 'Self-cyclic map.',
        'type': 'object',
        'properties': directProps,
      };
      directProps['self'] = directNode;
      resolvedProps['direct'] = directNode;

      // Mutual cycle: nodeA.next -> nodeB, nodeB.back -> nodeA.
      final aProps = <Object?, Object?>{
        'labelA': <Object?, Object?>{'type': 'string'},
      };
      final bProps = <Object?, Object?>{
        'labelB': <Object?, Object?>{'type': 'string'},
      };
      final nodeA = <Object?, Object?>{
        'description': 'Mutually cyclic maps.',
        'type': 'object',
        'properties': aProps,
      };
      final nodeB = <Object?, Object?>{'type': 'object', 'properties': bProps};
      aProps['next'] = nodeB;
      bProps['back'] = nodeA;
      resolvedProps['mutual'] = nodeA;

      // Array self-cycle: treeNode.children.items -> treeNode.
      final treeProps = <Object?, Object?>{
        'title': <Object?, Object?>{'type': 'string'},
      };
      final treeNode = <Object?, Object?>{
        'description': 'Array self-cycle.',
        'type': 'object',
        'properties': treeProps,
      };
      treeProps['children'] = <Object?, Object?>{
        'type': 'array',
        'items': treeNode,
      };
      resolvedProps['arrayCycle'] = treeNode;

      final String snippet = processor([cyclicCat]).promptSnippet;
      expect(
        snippet,
        contains(
          '  - direct: Self-cyclic map.\n'
          '    Map keys:\n'
          '    * label\n'
          '    * self - Self-cyclic map.\n'
          '  - mutual: Mutually cyclic maps.\n'
          '    Map keys:\n'
          '    * labelA\n'
          '    * next\n'
          '      Map keys:\n'
          '      * labelB\n'
          '      * back - Mutually cyclic maps.\n'
          '  - arrayCycle: Array self-cycle.\n'
          '    Map keys:\n'
          '    * title\n'
          '    * children',
        ),
      );
      expect(RegExp(r'\* label\b').allMatches(snippet).length, 1);
      expect(RegExp(r'\* labelA\b').allMatches(snippet).length, 1);
      expect(RegExp(r'\* labelB\b').allMatches(snippet).length, 1);
      expect(RegExp(r'\* title\b').allMatches(snippet).length, 1);
    });

    test('skips nested wire envelopes and gives nested enums precedence', () {
      final CatalogApi nestedRules = Catalog.fromJson({
        'catalogId': 'https://example.com/nested_rules.json',
        'protocolVersion': '1.0',
        'components': {
          'NestedRulesWidget': {
            'type': 'object',
            'properties': {
              'component': {'const': 'NestedRulesWidget'},
              'payload': {
                'description': 'Structured payload with nested bindings.',
                'type': 'object',
                'properties': {
                  'dynamicTitle': {
                    'description': 'Bindable or callable title',
                    'oneOf': [
                      {
                        'type': 'object',
                        'properties': {
                          '@path': {'type': 'string'},
                        },
                        'required': ['@path'],
                      },
                      {
                        'type': 'object',
                        'properties': {
                          '@call': {'type': 'string'},
                          'args': {'type': 'object'},
                          'returnType': {'type': 'string'},
                        },
                        'required': ['@call'],
                      },
                      {'type': 'string'},
                    ],
                  },
                  'icon': {
                    'description': 'Icon choice',
                    'oneOf': [
                      {
                        'type': 'string',
                        'enum': ['star', 'heart'],
                      },
                      {
                        'type': 'object',
                        'properties': {
                          'svgPath': {'type': 'string'},
                        },
                      },
                    ],
                  },
                  'details': {
                    'type': 'object',
                    'properties': {
                      'code': {'type': 'string'},
                      'message': {'type': 'string'},
                    },
                  },
                },
              },
            },
            'required': ['component'],
          },
        },
      });

      final String snippet = processor([nestedRules]).promptSnippet;
      expect(
        snippet,
        contains(
          '  - payload: Structured payload with nested bindings.\n'
          '    Map keys:\n'
          '    * dynamicTitle - Bindable or callable title\n'
          '    * icon - Icon choice\n'
          '    * details\n'
          '      Map keys:\n'
          '      * code\n'
          '      * message',
        ),
      );
      expect(snippet, isNot(contains('* @path')));
      expect(snippet, isNot(contains('* @call')));
      expect(snippet, isNot(contains('returnType')));
      expect(snippet, isNot(contains('svgPath')));
    });

    test('truncates recursive nested property expansion at depth 20', () {
      Map<String, Object?> current = {'type': 'string'};
      for (var level = 22; level >= 1; level--) {
        current = {
          'type': 'object',
          'properties': {'level$level': current},
        };
      }
      final CatalogApi deep = Catalog.fromJson({
        'catalogId': 'https://example.com/deep.json',
        'protocolVersion': '1.0',
        'components': {
          'DeepChain': {
            'type': 'object',
            'properties': {
              'component': {'const': 'DeepChain'},
              'root': current,
            },
            'required': ['component', 'root'],
          },
        },
      });

      final String snippet = processor([deep]).promptSnippet;
      expect(snippet, contains('    * level1'));
      expect(snippet, contains('${' ' * 42}* level20'));
      expect(snippet, isNot(contains('* level21')));
      expect(snippet, isNot(contains('* level22')));
      expect(snippet, isNot(contains('${' ' * 44}Map keys:')));
    });
  });

  group('parser', () {
    final Parser parser = const ExpressFormatFactory().createFormat([
      basic,
    ]).createParser();

    test('finds an open block, and a closed one when asked', () {
      const open = 'Here: <a2ui>\nroot = Text("Hello")';
      expect(parser.hasFormatContent(open), isTrue);
      expect(parser.hasFormatContent(open, complete: true), isFalse);
      expect(parser.hasFormatContent('$open\n</a2ui>', complete: true), isTrue);
    });

    test('does not take a close tag in a string as the end of a block', () {
      expect(
        parser.hasFormatContent(
          '<a2ui>\nroot = Text("</a2ui>")',
          complete: true,
        ),
        isFalse,
      );
    });

    group('ends a block where the grammar ends strings and comments', () {
      final cases = <String, (String, String)>{
        'a comment, at a lone carriage return': (
          '<a2ui>\r# note\rroot = Text("x")\r</a2ui>',
          '# note\rroot = Text("x")',
        ),
        'a triple-quoted string without its closing quotes': (
          '<a2ui>root = Text("""x")</a2ui>',
          'root = Text("""x")',
        ),
        'a raw triple-quoted string without its closing quotes': (
          '<a2ui>root = Text(r"""x")</a2ui>',
          'root = Text(r"""x")',
        ),
        // `r"` followed by a line break is the name `r` and a string, which
        // reads `\"` as an escaped quote.
        'a raw string across a line break': (
          '<a2ui>x = r"\n\\"</a2ui>"\n</a2ui>',
          'x = r"\n\\"</a2ui>"',
        ),
        // `$r` is a path, so the string after it is not raw.
        'a raw string prefix inside a path': (
          '<a2ui>x = \$r"\\"</a2ui>"\n</a2ui>',
          'x = \$r"\\"</a2ui>"',
        ),
      };
      for (final MapEntry<String, (String, String)> entry in cases.entries) {
        test(entry.key, () {
          expect(
            parser.hasFormatContent(entry.value.$1, complete: true),
            isTrue,
          );
          expect(parser.unwrap(entry.value.$1), [
            isA<RawA2uiPart>()
                .having((p) => p.a2uiRaw, 'a2uiRaw', entry.value.$2)
                .having((p) => p.isFinal, 'isFinal', isTrue),
          ]);
        });
      }
    });

    test('reads a direct JSON block as text', () {
      const json = '<a2ui-json>[]</a2ui-json>';
      expect(parser.hasFormatContent(json), isFalse);
      expect(parser.hasFormatContent('Which city?'), isFalse);
      const response = '$json\n<a2ui>\nroot = Text("x")\n</a2ui>';
      expect(parser.hasFormatContent(response, complete: true), isTrue);
      expect(parser.unwrap(response), [
        isA<TextPart>().having((p) => p.text, 'text', json),
        isA<RawA2uiPart>().having(
          (p) => p.a2uiRaw,
          'a2uiRaw',
          'root = Text("x")',
        ),
      ]);
    });

    test('streams incrementally', () {
      expect(parser.supportsStreaming, isTrue);
      final ResponseStream stream = parser.openStream();
      expect(stream, isA<ExpressResponseStream>());
      final List<ResponsePart> first = stream.feed(
        'Intro <a2ui>\nroot = Text("Hel',
      );
      expect(first, hasLength(2));
      expect((first[0] as TextPart).text, 'Intro');
      final List<AgentToRendererMessage> firstMsgs =
          (first[1] as A2uiPart).a2ui;
      expect(firstMsgs, hasLength(2));
      expect(firstMsgs[0], isA<CreateSurfaceMessage>());
      expect((firstMsgs[1] as UpdateComponentsMessage).components, [
        {'id': 'root', 'component': 'Text', 'text': 'Hel'},
      ]);

      final List<ResponsePart> second = stream.feed('lo")\n</a2ui> Outro');
      expect(second, hasLength(2));
      expect(
        ((second[0] as A2uiPart).a2ui.single as UpdateComponentsMessage)
            .components,
        [
          {'id': 'root', 'component': 'Text', 'text': 'Hello'},
        ],
      );
      expect((second[1] as TextPart).text, 'Outro');

      final List<ResponsePart> tail = stream.close();
      expect(tail, isEmpty);
    });

    test('streams unwrapped blocks and rolls back failed chunks', () {
      final ResponseStream unwrapped = parser.openStream(wrapped: false);
      expect(unwrapped.feed('root = Text("Hi")\n'), hasLength(1));
      expect(unwrapped.close(), isEmpty);

      final state = RendererState([basic]);
      final ResponseStream failing = parser.openStream(state: state);
      expect(
        () => failing.feed('<a2ui>\nroot = UnknownComp("x")\n</a2ui>'),
        throwsError<A2uiValidationError>(),
      );
      expect(state.surfaceIds, isEmpty);
      expect(() => failing.feed('more'), throwsStateError);
    });

    test(
      'heals progressive strings and skips URLs and non-component calls',
      () {
        final ResponseStream stream = parser.openStream();
        final List<ResponsePart> first = stream.feed(
          '<a2ui>\nsurface("s1")\nroot = Text("""Hello "',
        );
        expect(first, hasLength(1));
        expect(
          ((first.single as A2uiPart).a2ui[1] as UpdateComponentsMessage)
              .components,
          [
            {'id': 'root', 'component': 'Text', 'text': 'Hello "'},
          ],
        );
        final List<ResponsePart> second = stream.feed('world""")\n</a2ui>');
        expect(second, hasLength(1));
        expect(stream.close(), isEmpty);

        final urlParser = ExpressParser([basic], progressiveKeys: {'url'});
        final ResponseStream urlStream = urlParser.openStream();
        expect(
          urlStream.feed(
            '<a2ui>\nsurface("s1")\nroot = Image("https://example.com/a',
          ),
          isEmpty,
        );
      },
    );

    test('throws A2uiParseError on close when a wrapped block is open', () {
      final ResponseStream stream = parser.openStream();
      expect(
        stream.feed('<a2ui>\nsurface("s1")\nroot = Text("Ready")\n'),
        hasLength(1),
      );
      expect(stream.close, throwsError<A2uiParseError>());
    });

    test('discards speculative healed update rejected by RendererState', () {
      final variantParser = ExpressParser(
        [basic],
        progressiveKeys: {'variant'},
      );
      final ResponseStream stream = variantParser.openStream();
      final List<ResponsePart> first = stream.feed(
        '<a2ui>\nsurface("s1")\nroot = Column([t1, t2])\n'
        't1 = Text("First")\nt2 = Text("Second", variant="h',
      );
      expect(first, hasLength(1));
      final List<ResponsePart> second = stream.feed('1")\n</a2ui>');
      expect(second, hasLength(1));
      expect(
        ((second.single as A2uiPart).a2ui.single as UpdateComponentsMessage)
            .components,
        [
          {'id': 't2', 'component': 'Text', 'text': 'Second', 'variant': 'h1'},
        ],
      );
      expect(stream.close(), isEmpty);
    });

    test('strips outer fences and inline backticks across chunk sizes '
        'and holds attribute <', () {
      final noProgParser = ExpressParser([basic], progressiveKeys: const {});
      const response =
          'Intro with `inline` code:\n'
          '```a2ui\n<a2ui>\nsurface("s1")\nroot = Text("One")\n</a2ui>\n```\n'
          '`<a2ui>`\nsurface("s1", update=true)\n\$/title = "Two"\n`</a2ui>`\n'
          '```a2ui\n<a2ui>\nsurface("s1", update=true)\n\$/title = "Three"\n</a2ui>\n```\n'
          'Done.';
      final List<ResponsePart> expected = noProgParser.parseResponse(response);
      for (final int size in [1, 2, 3, 5, 11, response.length]) {
        final ResponseStream s = noProgParser.openStream();
        final raw = <ResponsePart>[];
        for (var i = 0; i < response.length; i += size) {
          final int end = (i + size).clamp(0, response.length);
          raw.addAll(s.feed(response.substring(i, end)));
        }
        raw.addAll(s.close());
        final coalesced = <ResponsePart>[];
        for (final part in raw) {
          if (part is TextPart &&
              coalesced.isNotEmpty &&
              coalesced.last is TextPart) {
            final prev = coalesced.removeLast() as TextPart;
            coalesced.add(TextPart('${prev.text}${part.text}'));
          } else {
            coalesced.add(part);
          }
        }
        expect(coalesced, hasLength(expected.length));
        expect(
          (coalesced.first as TextPart).text,
          (expected.first as TextPart).text,
        );
        expect(
          (coalesced.last as TextPart).text,
          (expected.last as TextPart).text,
        );
      }

      final ResponseStream attrStream = noProgParser.openStream();
      expect(attrStream.feed('Before <a2ui x="1 < 2"'), [
        isA<TextPart>().having((p) => p.text, 'text', 'Before'),
      ]);
      expect(
        attrStream.feed('>\nsurface("s1")\nroot = Text("Hi")\n</a2ui>'),
        hasLength(1),
      );
      expect(attrStream.close(), isEmpty);
    });

    test('re-emits earlier scope component when superseded and handles '
        'triple-quote and scanner boundaries', () {
      final state = RendererState([basic]);
      final ResponseStream stream = parser.openStream(state: state);
      expect(
        stream.feed(
          '<a2ui>\nsurface("s1")\nroot = Column([hdr, body])\n'
          'hdr = Text("V1")\nbody = Text("Initial")\n'
          'surface("s1", update=true)\nhdr = Text("Hel',
        ),
        hasLength(1),
      );
      final List<ResponsePart> second = stream.feed('lo", id="body")\n</a2ui>');
      expect(second, hasLength(1));
      expect(
        ((second.single as A2uiPart).a2ui.single as UpdateComponentsMessage)
            .components,
        [
          {'id': 'body', 'component': 'Text', 'text': 'Hello'},
          {'id': 'hdr', 'component': 'Text', 'text': 'V1'},
        ],
      );
      expect(
        state.getSurface('s1')!.componentsModel.get('hdr')!.properties['text'],
        'V1',
      );
      expect(
        state.getSurface('s1')!.componentsModel.get('body')!.properties['text'],
        'Hello',
      );

      final ResponseStream emptyTriple = parser.openStream();
      final List<ResponsePart> healedEmpty = emptyTriple.feed(
        '<a2ui>\nsurface("s1")\nroot = Text("""',
      );
      expect(healedEmpty, hasLength(1));
      final ResponseStream rawTripleQuote = parser.openStream();
      expect(
        rawTripleQuote.feed('<a2ui>\nsurface("s1")\nroot = Text(r"""Hello "'),
        isEmpty,
      );
    });
  });

  group('public API', () {
    test('builds a format from its parts, as the factory does', () {
      final format = ExpressFormat(
        [basic],
        allowedMessages: ['createSurface', 'updateComponents'],
      );
      expect(format.promptGenerator.catalogs, [basic]);
      expect(
        format.promptGenerator.generate(),
        const ExpressFormatFactory(
          allowedMessages: ['createSurface', 'updateComponents'],
        ).createFormat([basic]).promptGenerator.generate(),
      );
      expect(format.createParser(), isA<ExpressParser>());
      expect(
        () => ExpressFormat([basic, basic]),
        throwsError<A2uiCatalogError>(),
      );
    });

    test('compiles and decompiles a block', () {
      final List<AgentToRendererMessage> messages = ExpressCompiler([basic])
          .compile('root = Text("Hello")');
      final String block = ExpressDecompiler([basic]).decompile(messages);
      expect(
        ExpressParser([basic]).compile(block).map((m) => m.toJson()),
        messages.map((m) => m.toJson()),
      );
    });
  });

  // A local mixin whose own `allOf` brings in the common types and adds
  // properties, as `MaterialComponentCommon` does in a composite catalog.
  group('a local mixin with a nested allOf', () {
    const commonTypes = 'https://a2ui.org/specification/v0_9/common_types.json';
    final CatalogApi material = Catalog.fromJson({
      'catalogId': 'https://example.com/material.json',
      r'$defs': {
        'MaterialComponentCommon': {
          'allOf': [
            {r'$ref': '$commonTypes#/\$defs/ComponentCommon'},
            {
              'type': 'object',
              'properties': {
                'weight': {'type': 'number'},
                'style': {'type': 'object'},
              },
            },
          ],
        },
      },
      'components': {
        'MaterialText': {
          'type': 'object',
          'allOf': [
            {r'$ref': r'#/$defs/MaterialComponentCommon'},
            {
              'type': 'object',
              'properties': {
                'component': {'const': 'MaterialText'},
                'text': {r'$ref': '$commonTypes#/\$defs/DynamicString'},
                'usageHint': {
                  'type': 'string',
                  'enum': ['h1', 'body'],
                },
              },
              'required': ['component', 'text'],
            },
          ],
          'unevaluatedProperties': false,
        },
        // Overrides the mixin's `style` with its own definition.
        'MaterialCard': {
          'type': 'object',
          'allOf': [
            {r'$ref': r'#/$defs/MaterialComponentCommon'},
            {
              'type': 'object',
              'properties': {
                'component': {'const': 'MaterialCard'},
                'child': {r'$ref': '$commonTypes#/\$defs/ComponentId'},
                'style': {
                  'type': 'string',
                  'enum': ['outlined', 'filled'],
                },
              },
              'required': ['component', 'child'],
            },
          ],
          'unevaluatedProperties': false,
        },
      },
    });

    List<Object?> compileMaterial(String block) {
      final List<ResponsePart> parts = processor([material]).parseResponse(
        '<a2ui>\nsurface("s", "${material.id}")\n$block\n</a2ui>',
      );
      final List<Map<String, Object?>> messages = [
        for (final m in (parts.single as A2uiPart).a2ui) m.toJson(),
      ];
      return (messages[1]['updateComponents']! as Map)['components']! as List;
    }

    test('includes the mixin properties in the signature', () {
      final String snippet = processor([material]).promptSnippet;
      expect(
        snippet,
        contains(
          '• MaterialText(style? (static), text, usageHint? (static), '
          'weight? (static))',
        ),
      );
      expect(
        snippet,
        contains(
          '• MaterialCard(style? (static), child (component ID), '
          'weight? (static))',
        ),
      );
    });

    test('maps positional arguments onto the mixin properties', () {
      expect(
        compileMaterial(
          'root = MaterialCard("filled", body, 2)\n'
          'body = MaterialText({"color": "red"}, "Hi", "h1", 3)',
        ),
        [
          {
            'id': 'root',
            'component': 'MaterialCard',
            'style': 'filled',
            'child': 'body',
            'weight': 2,
          },
          {
            'id': 'body',
            'component': 'MaterialText',
            'style': {'color': 'red'},
            'text': 'Hi',
            'usageHint': 'h1',
            'weight': 3,
          },
        ],
      );
    });

    test("prefers the component's own definition of a mixin property", () {
      final String snippet = processor([material]).promptSnippet;
      expect(snippet, contains("Must be one of: 'outlined', 'filled'"));
      expect(
        () => compileMaterial(
          'root = MaterialCard({"color": "red"}, body)\n'
          'body = MaterialText(text="Hi")',
        ),
        throwsError<A2uiValidationError>(),
      );
    });
  });

  group('Event arguments', () {
    final CatalogApi v1 = Catalog.fromJson({
      'catalogId': 'https://example.com/events.json',
      'protocolVersion': '1.0',
      'components': {
        'Text': {
          'type': 'object',
          'properties': {
            'component': {'const': 'Text'},
            'text': {r'$ref': r'common_types.json#/$defs/DynamicString'},
          },
          'required': ['component', 'text'],
        },
        'Button': {
          'type': 'object',
          'properties': {
            'component': {'const': 'Button'},
            'child': {r'$ref': r'common_types.json#/$defs/Child'},
            'action': {r'$ref': r'common_types.json#/$defs/Action'},
          },
          'required': ['component', 'child', 'action'],
        },
      },
      'functions': {
        'openUrl': {
          'type': 'object',
          'returnType': 'void',
          'properties': {
            '@call': {'const': 'openUrl'},
            'args': {
              'type': 'object',
              'properties': {
                'url': {'type': 'string'},
              },
              'required': ['url'],
            },
          },
          'required': ['@call', 'args'],
        },
      },
    });

    /// The action of the `root` Button [block] compiles to.
    Object? action(String block) {
      final List<AgentToRendererMessage> messages = ExpressCompiler([v1])
          .compile('$block\nlabel = Text("Go")');
      final components =
          (messages.single.toJson()['createSurface']! as Map)['components']!
              as List;
      return (components.first as Map)['action'];
    }

    test('compiles userMessage to the v1.0 event field', () {
      expect(
        action('root = Button(label, Event("reply", userMessage="Replying"))'),
        {
          'event': {'name': 'reply', 'userMessage': 'Replying'},
        },
      );
    });

    test('compiles a \$path userMessage beside a positional context', () {
      expect(
        action(
          r'root = Button(label, Event("go", {id: 1}, userMessage=$/draft))',
        ),
        {
          'event': {
            'name': 'go',
            'userMessage': {'@path': '/draft'},
            'context': {'id': 1},
          },
        },
      );
    });

    test('accepts context= as a keyword argument', () {
      expect(action('root = Button(label, Event("go", context={id: 1}))'), {
        'event': {
          'name': 'go',
          'context': {'id': 1},
        },
      });
    });

    test('rejects a context given both positionally and by keyword', () {
      expect(
        () =>
            action('root = Button(label, Event("go", {a: 1}, context={b: 2}))'),
        throwsError<A2uiValidationError>(),
      );
    });

    test('rejects an unknown keyword instead of dropping it', () {
      expect(
        () => action('root = Button(label, Event("go", message="hi"))'),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains("Event has no keyword parameter 'message'"),
          ),
        ),
      );
    });

    test('compiles a function call userMessage, as DynamicString allows', () {
      expect(
        action(
          'root = Button(label, Event("go", '
          'userMessage=openUrl("https://a2ui.org")))',
        ),
        {
          'event': {
            'name': 'go',
            'userMessage': {
              '@call': 'openUrl',
              'args': {'url': 'https://a2ui.org'},
            },
          },
        },
      );
    });

    test('rejects a userMessage that is not a DynamicString, naming it', () {
      expect(
        () => action('root = Button(label, Event("go", userMessage=42))'),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            'Event userMessage must be a string, a \$path data binding or a '
                'function call, got the number 42.',
          ),
        ),
      );
      expect(
        () => action('root = Button(label, Event("go", userMessage={a: 1}))'),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains('got a map literal.'),
          ),
        ),
      );
    });

    test('rejects userMessage before v1.0, whose Action has no such field', () {
      expect(
        () => compile(
          'root = Button(label, Event("go", userMessage="hi"))\n'
          'label = Text("Go")',
        ),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.message,
            'message',
            contains('userMessage requires protocol v1.0'),
          ),
        ),
      );
    });
  });

  group('action slots nested in list items', () {
    final CatalogApi links = Catalog.fromJson({
      'catalogId': 'https://example.com/links.json',
      'protocolVersion': '1.0',
      'components': {
        'Links': {
          'type': 'object',
          'properties': {
            'component': {'const': 'Links'},
            'items': {
              'type': 'array',
              'items': {
                'type': 'object',
                'properties': {
                  'label': {r'$ref': r'common_types.json#/$defs/DynamicString'},
                  'action': {r'$ref': r'common_types.json#/$defs/Action'},
                },
                'required': ['label', 'action'],
              },
            },
          },
          'required': ['component', 'items'],
        },
      },
      'functions': {
        'openUrl': {
          'type': 'object',
          'returnType': 'void',
          'properties': {
            '@call': {'const': 'openUrl'},
            'args': {
              'type': 'object',
              'properties': {
                'url': {'type': 'string'},
              },
              'required': ['url'],
            },
          },
          'required': ['@call', 'args'],
        },
      },
    });

    /// The items of the `root` Links [block] compiles to.
    Object? items(String block) {
      final List<AgentToRendererMessage> messages = ExpressCompiler([links])
          .compile(block);
      final components =
          (messages.single.toJson()['createSurface']! as Map)['components']!
              as List;
      return (components.single as Map)['items'];
    }

    const Map<String, Object?> docs = {
      'label': 'Docs',
      'action': {
        'functionCall': {
          '@call': 'openUrl',
          'args': {'url': 'https://a2ui.org'},
        },
      },
    };

    test('wraps a function call in functionCall inside a list item', () {
      expect(
        items(
          'root = Links([{label: "Docs", action: openUrl("https://a2ui.org")}, '
          '{label: "Go", action: Event("go")}])',
        ),
        [
          docs,
          {
            'label': 'Go',
            'action': {
              'event': {'name': 'go'},
            },
          },
        ],
      );
    });

    test('wraps a function call reached through a variable', () {
      expect(
        items(
          'docs = {label: "Docs", action: openUrl("https://a2ui.org")}\n'
          'root = Links([docs])',
        ),
        [docs],
      );
    });

    /// The `root` component [block] compiles to, against [catalog].
    Map<String, Object?> rootOf(CatalogApi catalog, String block) {
      final List<AgentToRendererMessage> messages = ExpressCompiler([catalog])
          .compile(block);
      final components =
          (messages.single.toJson()['createSurface']! as Map)['components']!
              as List;
      return (components.single as Map).cast<String, Object?>();
    }

    const Map<String, Object?> openUrlFunction = {
      'type': 'object',
      'returnType': 'void',
      'properties': {
        '@call': {'const': 'openUrl'},
        'args': {
          'type': 'object',
          'properties': {
            'url': {'type': 'string'},
          },
          'required': ['url'],
        },
      },
      'required': ['@call', 'args'],
    };
    const Map<String, Object?> wrappedOpenUrl = {
      'functionCall': {
        '@call': 'openUrl',
        'args': {'url': 'https://a2ui.org'},
      },
    };

    test(
      'resolves a property named items as a property, not the array items',
      () {
        // The item schema is reached through a local $ref too.
        final CatalogApi menu = Catalog.fromJson({
          'catalogId': 'https://example.com/menu.json',
          'protocolVersion': '1.0',
          'components': {
            'Menu': {
              'type': 'object',
              'properties': {
                'component': {'const': 'Menu'},
                'menu': {
                  'type': 'object',
                  'properties': {
                    'items': {
                      'type': 'array',
                      'items': {r'$ref': r'#/$defs/MenuItem'},
                    },
                  },
                },
              },
              'required': ['component', 'menu'],
            },
          },
          'functions': {'openUrl': openUrlFunction},
          r'$defs': {
            'MenuItem': {
              'type': 'object',
              'properties': {
                'label': {'type': 'string'},
                'action': {r'$ref': r'common_types.json#/$defs/Action'},
              },
              'required': ['label', 'action'],
            },
          },
        });
        expect(
          rootOf(
            menu,
            'root = Menu({items: [{label: "Docs", '
            'action: openUrl("https://a2ui.org")}]})',
          )['menu'],
          {
            'items': [
              {'label': 'Docs', 'action': wrappedOpenUrl},
            ],
          },
        );
      },
    );

    test('finds action slots through allOf, anyOf, additionalProperties', () {
      final CatalogApi mixins = Catalog.fromJson({
        'catalogId': 'https://example.com/mixins.json',
        'protocolVersion': '1.0',
        'components': {
          'Board': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Board'},
              // The item schema is an allOf of two mixins, one of which holds
              // the action under anyOf.
              'cards': {
                'type': 'array',
                'items': {
                  'allOf': [
                    {r'$ref': r'#/$defs/Labelled'},
                    {
                      'anyOf': [
                        {
                          'type': 'object',
                          'properties': {
                            'action': {
                              r'$ref': r'common_types.json#/$defs/Action',
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              },
              // Every entry of the map is an action.
              'shortcuts': {
                'type': 'object',
                'additionalProperties': {
                  r'$ref': r'common_types.json#/$defs/Action',
                },
              },
            },
            'required': ['component', 'cards'],
          },
        },
        'functions': {'openUrl': openUrlFunction},
        r'$defs': {
          'Labelled': {
            'type': 'object',
            'properties': {
              'label': {'type': 'string'},
            },
          },
        },
      });
      final Map<String, Object?> root = rootOf(
        mixins,
        'root = Board([{label: "Docs", action: openUrl("https://a2ui.org")}], '
        'shortcuts={help: openUrl("https://a2ui.org")})',
      );
      expect(root['cards'], [
        {'label': 'Docs', 'action': wrappedOpenUrl},
      ]);
      expect(root['shortcuts'], {'help': wrappedOpenUrl});
    });

    test('finds an action declared next to additionalProperties', () {
      final CatalogApi menu = Catalog.fromJson({
        'catalogId': 'https://example.com/menu.json',
        'protocolVersion': '1.0',
        'components': {
          'Menu': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Menu'},
              'entries': {
                'type': 'array',
                'items': {
                  'type': 'object',
                  'allOf': [
                    {
                      'properties': {
                        'label': {'type': 'string'},
                        'action': {r'$ref': r'common_types.json#/$defs/Action'},
                      },
                    },
                  ],
                  // Covers only the fields the allOf member does not declare.
                  'additionalProperties': {'description': 'Passed as written.'},
                },
              },
            },
            'required': ['component', 'entries'],
          },
        },
        'functions': {'openUrl': openUrlFunction},
      });
      expect(
        rootOf(
          menu,
          'root = Menu([{label: "Docs", action: openUrl("https://a2ui.org")}])',
        )['entries'],
        [
          {'label': 'Docs', 'action': wrappedOpenUrl},
        ],
      );
    });

    test('follows a definition that refers to itself without looping', () {
      final CatalogApi tree = Catalog.fromJson({
        'catalogId': 'https://example.com/tree.json',
        'protocolVersion': '1.0',
        'components': {
          'Tree': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Tree'},
              'nodes': {
                'type': 'array',
                'items': {r'$ref': r'#/$defs/Node'},
              },
            },
            'required': ['component', 'nodes'],
          },
        },
        'functions': {'openUrl': openUrlFunction},
        r'$defs': {
          'Node': {
            'type': 'object',
            'properties': {
              'label': {'type': 'string'},
              'action': {r'$ref': r'common_types.json#/$defs/Action'},
              'children': {
                'type': 'array',
                'items': {r'$ref': r'#/$defs/Node'},
              },
            },
          },
        },
      });
      expect(
        rootOf(
          tree,
          'root = Tree([{label: "a", children: [{label: "b", '
          'action: openUrl("https://a2ui.org")}]}])',
        )['nodes'],
        [
          {
            'label': 'a',
            'children': [
              {'label': 'b', 'action': wrappedOpenUrl},
            ],
          },
        ],
      );
    });

    test('keeps a function call outside an action slot as a plain call', () {
      expect(
        items(
          'root = Links([{label: openUrl("https://a2ui.org"), '
          'action: Event("go")}])',
        ),
        [
          {
            'label': {
              '@call': 'openUrl',
              'args': {'url': 'https://a2ui.org'},
            },
            'action': {
              'event': {'name': 'go'},
            },
          },
        ],
      );
    });
  });

  group('cyclic schema traversal guards', () {
    test('terminates on self-referential combinator definitions', () {
      final CatalogApi cyclic = Catalog.fromJson({
        'catalogId': 'https://example.com/cyclic.json',
        'protocolVersion': '1.0',
        'components': {
          'TreeWidget': {
            'type': 'object',
            'properties': {
              'component': {'const': 'TreeWidget'},
              'node': {r'$ref': r'#/$defs/CycleNode'},
            },
            'required': ['component', 'node'],
          },
        },
        r'$defs': {
          'CycleNode': {
            'oneOf': [
              {r'$ref': r'#/$defs/CycleNode'},
              {'type': 'string'},
            ],
          },
        },
      });
      final String snippet = processor([cyclic]).promptSnippet;
      expect(snippet, contains('• TreeWidget(node (static))'));
    });

    test('ignores non-list combinator values without throwing TypeError', () {
      final CatalogApi malformed = Catalog.fromJson({
        'catalogId': 'https://example.com/malformed.json',
        'protocolVersion': '1.0',
        'components': {
          'SafeWidget': {
            'type': 'object',
            'properties': {
              'component': {'const': 'SafeWidget'},
              'badUnion': {'oneOf': 'not-a-list', 'anyOf': 42},
            },
            'required': ['component', 'badUnion'],
          },
        },
      });
      final String snippet = processor([malformed]).promptSnippet;
      expect(snippet, contains('• SafeWidget(badUnion (static))'));
    });

    test('preserves domain maps, annotates flattened actions, and enforces '
        'version-strict path keys', () {
      final CatalogApi v1Cat = Catalog.fromJson({
        'catalogId': 'https://example.com/domain_v1.json',
        'protocolVersion': '1.0',
        'components': {
          'DomainWidget': {
            'type': 'object',
            'properties': {
              'component': {'const': 'DomainWidget'},
              'file': {
                'type': 'object',
                'properties': {
                  'path': {'type': 'string', 'description': 'File path'},
                },
              },
              'log': {
                'type': 'object',
                'properties': {
                  'event': {'type': 'string', 'description': 'Event name'},
                },
                'required': ['event'],
              },
              'flatAction': {
                'oneOf': [
                  {
                    'type': 'object',
                    'properties': {
                      'event': {
                        'type': 'object',
                        'properties': {
                          'name': {'type': 'string'},
                        },
                        'required': ['name'],
                      },
                    },
                    'required': ['event'],
                  },
                  {
                    'type': 'object',
                    'properties': {
                      'functionCall': {
                        'type': 'object',
                        'properties': {
                          '@call': {'type': 'string'},
                          'args': {'type': 'object'},
                        },
                        'required': ['@call'],
                      },
                    },
                    'required': ['functionCall'],
                  },
                ],
              },
              'barePath': {
                'type': 'object',
                'properties': {
                  'path': {'type': 'string'},
                },
                'required': ['path'],
              },
              'atPath': {
                'type': 'object',
                'properties': {
                  '@path': {'type': 'string'},
                },
                'required': ['@path'],
              },
            },
            'required': ['component'],
          },
        },
        'functions': {
          'openUrl': {
            'type': 'object',
            'returnType': 'void',
            'properties': {
              '@call': {'const': 'openUrl'},
              'args': {
                'type': 'object',
                'properties': {
                  'url': {'type': 'string'},
                },
                'required': ['url'],
              },
            },
            'required': ['@call', 'args'],
          },
        },
      });
      final String v1Snippet = processor([v1Cat]).promptSnippet;
      expect(
        v1Snippet,
        contains(
          '• DomainWidget(file? (static), log? (static), '
          'flatAction? (action), barePath? (static), atPath?)',
        ),
      );
      expect(v1Snippet, contains('* path - File path'));
      expect(v1Snippet, contains('* event - Event name'));

      final List<AgentToRendererMessage> compiled = ExpressCompiler([
        v1Cat,
      ]).compile('root = DomainWidget(flatAction=openUrl("https://a2ui.org"))');
      final Map<String, Object?> rootComp = compiled
          .whereType<CreateSurfaceMessage>()
          .single
          .components!
          .single;
      expect(rootComp['flatAction'], {
        'functionCall': {
          '@call': 'openUrl',
          'args': {'url': 'https://a2ui.org'},
        },
      });

      final CatalogApi v09Cat = Catalog.fromJson({
        'catalogId': 'https://example.com/domain_v09.json',
        'protocolVersion': '0.9',
        'components': {
          'V09Widget': {
            'type': 'object',
            'properties': {
              'component': {'const': 'V09Widget'},
              'barePath': {
                'type': 'object',
                'properties': {
                  'path': {'type': 'string'},
                },
                'required': ['path'],
              },
              'atPath': {
                'type': 'object',
                'properties': {
                  '@path': {'type': 'string'},
                },
                'required': ['@path'],
              },
            },
            'required': ['component'],
          },
        },
      });
      final String v09Snippet = processor([v09Cat]).promptSnippet;
      expect(v09Snippet, contains('• V09Widget(barePath?, atPath? (static))'));
    });

    test('handles in-memory cyclic Map<Object?, Object?> schemas', () {
      final cycleBranch = <Object?, Object?>{
        'oneOf': <Object?>[
          <Object?, Object?>{
            'type': 'object',
            'properties': <Object?, Object?>{
              'label': <Object?, Object?>{'type': 'string'},
            },
          },
        ],
      };
      final CatalogApi cyclicRaw = Catalog.fromJson({
        'catalogId': 'https://example.com/cyclic_raw.json',
        'protocolVersion': '1.0',
        'components': {
          'RawCycleWidget': {
            'type': 'object',
            'properties': {
              'component': {'const': 'RawCycleWidget'},
              'node': cycleBranch,
            },
            'required': ['component', 'node'],
          },
        },
      });
      (cycleBranch['oneOf']! as List<Object?>).insert(0, cycleBranch);
      final String snippet = processor([cyclicRaw]).promptSnippet;
      expect(snippet, contains('• RawCycleWidget(node (static))'));
    });

    test('deduplicates shared component property descriptions on BasicCatalog '
        'and stops on single-component catalogs', () {
      final String snippet = processor().promptSnippet;
      expect(snippet, contains('## Common Component Properties'));
      expect(
        snippet.indexOf('## Common Component Properties'),
        lessThan(snippet.indexOf('## Positional Component Signatures')),
      );
      final int weightDescCount = RegExp(
        '  - weight: The relative weight of this component',
      ).allMatches(snippet).length;
      expect(weightDescCount, 1);
      final int weightArgCount = RegExp(r'weight\? \(static\)')
          .allMatches(snippet)
          .length;
      expect(weightArgCount, basic.components.length);

      final CatalogApi singleComp = Catalog.fromJson({
        'catalogId': 'test/single_comp',
        'protocolVersion': '1.0',
        'components': {
          'Solo': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Solo'},
              'weight': {'type': 'number', 'description': 'Solo weight.'},
            },
            'required': ['component'],
          },
        },
      });
      final String singleSnippet = processor([singleComp]).promptSnippet;
      expect(singleSnippet, isNot(contains('Common Component Properties')));
      expect(singleSnippet, contains('  - weight: Solo weight.'));
    });

    test(
      'keeps sub-majority (2/4) properties inline and isolates multi-catalog '
      'common properties under ### heading',
      () {
        final CatalogApi subMajority = Catalog.fromJson({
          'catalogId': 'test/sub_majority',
          'protocolVersion': '1.0',
          'components': {
            'CompA': {
              'type': 'object',
              'properties': {
                'component': {'const': 'CompA'},
                'tag': {'type': 'string', 'description': 'Shared tag.'},
              },
              'required': ['component'],
            },
            'CompB': {
              'type': 'object',
              'properties': {
                'component': {'const': 'CompB'},
                'tag': {'type': 'string', 'description': 'Shared tag.'},
              },
              'required': ['component'],
            },
            'CompC': {
              'type': 'object',
              'properties': {
                'component': {'const': 'CompC'},
                'title': {'type': 'string'},
              },
              'required': ['component'],
            },
            'CompD': {
              'type': 'object',
              'properties': {
                'component': {'const': 'CompD'},
                'label': {'type': 'string'},
              },
              'required': ['component'],
            },
          },
        });
        final String subSnippet = processor([subMajority]).promptSnippet;
        expect(subSnippet, isNot(contains('Common Component Properties')));
        expect(
          RegExp(r'  - tag: Shared tag\.').allMatches(subSnippet).length,
          2,
        );

        final CatalogApi sharedCat = Catalog.fromJson({
          'catalogId': 'test/shared_props',
          'protocolVersion': '1.0',
          'components': {
            'Box': {
              'type': 'object',
              'properties': {
                'component': {'const': 'Box'},
                'zOrder': {'type': 'number', 'description': 'Stacking order.'},
                'alpha': {'type': 'number', 'description': 'Opacity level.'},
                'undocumented': {'type': 'string'},
              },
              'required': ['component'],
            },
            'Panel': {
              'type': 'object',
              'properties': {
                'component': {'const': 'Panel'},
                'zOrder': {'type': 'number', 'description': 'Stacking order.'},
                'alpha': {'type': 'number', 'description': 'Opacity level.'},
                'undocumented': {'type': 'string'},
              },
              'required': ['component'],
            },
            'Sheet': {
              'type': 'object',
              'properties': {
                'component': {'const': 'Sheet'},
                'zOrder': {
                  'type': 'number',
                  'description': 'Sheet-specific stacking order.',
                },
                'alpha': {'type': 'number', 'description': 'Opacity level.'},
                'undocumented': {'type': 'string'},
              },
              'required': ['component'],
            },
          },
        });
        final CatalogApi plainCat = Catalog.fromJson({
          'catalogId': 'test/plain_props',
          'protocolVersion': '1.0',
          'components': {
            'Only': {
              'type': 'object',
              'properties': {
                'component': {'const': 'Only'},
                'text': {'type': 'string', 'description': 'Text value.'},
              },
              'required': ['component'],
            },
          },
        });
        final String multiSnippet = processor([sharedCat, plainCat])
            .promptSnippet;
        final List<String> parts = multiSnippet.split(
          '## Catalog `test/plain_props`',
        );
        expect(parts.length, 2);
        final String sharedSection = parts[0];
        final String plainSection = parts[1];
        expect(
          sharedSection,
          contains(
            '### Common Component Properties\n\n'
            'Properties shared across components (listed in component '
            'signatures below when supported; component-specific notes '
            'override these):\n'
            '  - alpha: Opacity level.\n'
            '  - zOrder: Stacking order.',
          ),
        );
        expect(sharedSection, isNot(contains('  - undocumented:')));
        expect(
          RegExp(r'  - alpha: Opacity level\.')
              .allMatches(sharedSection)
              .length,
          1,
        );
        expect(
          RegExp(r'  - zOrder: Stacking order\.')
              .allMatches(sharedSection)
              .length,
          1,
        );
        expect(
          sharedSection,
          contains('  - zOrder: Sheet-specific stacking order.'),
        );
        expect(plainSection, isNot(contains('Common Component Properties')));
        expect(plainSection, contains('  - text: Text value.'));
      },
    );

    test('promotes 2/2 structured properties and skips promotion when another '
        'component leaves the same property undocumented', () {
      final CatalogApi twoComp = Catalog.fromJson({
        'catalogId': 'test/two_comp',
        'protocolVersion': '1.0',
        'components': {
          'CardA': {
            'type': 'object',
            'properties': {
              'component': {'const': 'CardA'},
              'layout': {
                'type': 'object',
                'description': 'Layout config.',
                'properties': {
                  'gap': {'type': 'number', 'description': 'Spacing in px'},
                },
              },
              'solo': {'type': 'string', 'description': 'Only on CardA.'},
            },
            'required': ['component'],
          },
          'CardB': {
            'type': 'object',
            'properties': {
              'component': {'const': 'CardB'},
              'layout': {
                'type': 'object',
                'description': 'Layout config.',
                'properties': {
                  'gap': {'type': 'number', 'description': 'Spacing in px'},
                },
              },
            },
            'required': ['component'],
          },
        },
      });
      final String twoSnippet = processor([twoComp]).promptSnippet;
      expect(
        twoSnippet,
        contains(
          '## Common Component Properties\n\n'
          'Properties shared across components (listed in component '
          'signatures below when supported; component-specific notes '
          'override these):\n'
          '  - layout: Layout config.\n'
          '    Map keys:\n'
          '    * gap - Spacing in px',
        ),
      );
      expect(
        RegExp(r'  - layout: Layout config\.').allMatches(twoSnippet).length,
        1,
      );
      expect(
        twoSnippet,
        contains(
          '• CardA(layout? (static), solo? (static))\n'
          '  - solo: Only on CardA.\n'
          '• CardB(layout? (static))',
        ),
      );

      final CatalogApi undocCat = Catalog.fromJson({
        'catalogId': 'test/undoc_prop',
        'protocolVersion': '1.0',
        'components': {
          'CompA': {
            'type': 'object',
            'properties': {
              'component': {'const': 'CompA'},
              'size': {'type': 'number', 'description': 'Font size in px.'},
            },
            'required': ['component'],
          },
          'CompB': {
            'type': 'object',
            'properties': {
              'component': {'const': 'CompB'},
              'size': {'type': 'number', 'description': 'Font size in px.'},
            },
            'required': ['component'],
          },
          'CompC': {
            'type': 'object',
            'properties': {
              'component': {'const': 'CompC'},
              'size': {'type': 'string'},
            },
            'required': ['component'],
          },
        },
      });
      final String undocSnippet = processor([undocCat]).promptSnippet;
      expect(undocSnippet, isNot(contains('Common Component Properties')));
      expect(
        RegExp(r'  - size: Font size in px\.').allMatches(undocSnippet).length,
        2,
      );
    });

    test('omits trailing separator for empty sub-key description and bounds '
        'diamond DAG expansion', () {
      final CatalogApi emptyDescCat = Catalog.fromJson({
        'catalogId': 'test/empty_desc',
        'protocolVersion': '1.0',
        'components': {
          'Panel': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Panel'},
              'config': {
                'type': 'object',
                'properties': {
                  'mode': {'type': 'string', 'description': ''},
                  'label': {'type': 'string', 'description': 'Visible label'},
                },
              },
            },
            'required': ['component'],
          },
        },
      });
      final String emptyDescSnippet = processor([emptyDescCat]).promptSnippet;
      expect(
        emptyDescSnippet,
        contains(
          '  - config: Map with keys:\n'
          '    * mode\n'
          '    * label - Visible label',
        ),
      );
      expect(emptyDescSnippet, isNot(contains('* mode -')));

      var node = <String, Object?>{
        'type': 'object',
        'properties': <String, Object?>{
          'leaf': <String, Object?>{'type': 'string'},
        },
      };
      for (var i = 0; i < 20; i++) {
        node = <String, Object?>{
          'type': 'object',
          'properties': <String, Object?>{'left': node, 'right': node},
        };
      }
      final CatalogApi diamondCat = Catalog.fromJson({
        'catalogId': 'test/diamond_dag',
        'protocolVersion': '1.0',
        'components': {
          'Diamond': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Diamond'},
              'root': <String, Object?>{
                'type': 'object',
                'properties': <String, Object?>{
                  'placeholder': {'type': 'string'},
                },
              },
            },
            'required': ['component'],
          },
        },
      });
      final diamondProps =
          diamondCat.resolvedComponentSchema('Diamond')!.value['properties']!
              as Map<Object?, Object?>;
      diamondProps['root'] = node;
      final String diamondSnippet = processor([diamondCat]).promptSnippet;
      final int nestedHeadings = RegExp(
        r'^ {6,}Map keys:$',
        multiLine: true,
      ).allMatches(diamondSnippet).length;
      expect(nestedHeadings, 256);
    });
  });

  group('raw string boundary streaming', () {
    test(
      'keeps non-BMP identifier ending in R from turning following quote raw '
      'across chunk boundaries',
      () {
        final parser = ExpressParser([v1Basic]);

        for (final chunks in [
          ['<a2ui>\n\u{1D400}R', '"escaped \\"</a2ui>\\""\n', '</a2ui>\nAfter'],
          ['<a2ui>\n\u{1D400}', 'R"escaped \\"</a2ui>\\""\n', '</a2ui>\nAfter'],
        ]) {
          final ExpressContinuingResponseStream stream = parser
              .openContinuingStream();
          expect(stream.feed(chunks[0]), isEmpty);
          expect(stream.isInBlock, isTrue);
          expect(stream.feed(chunks[1]), isEmpty);
          expect(stream.isInBlock, isTrue);
          final List<StreamPart> endParts = stream.feed(chunks[2]);
          expect(stream.isInBlock, isFalse);
          expect(endParts, hasLength(2));
          expect(endParts[0], isA<ErrorPart>());
          expect((endParts[1] as TextPart).text, 'After');
          expect(stream.close(), isEmpty);
        }
      },
    );
  });
}
