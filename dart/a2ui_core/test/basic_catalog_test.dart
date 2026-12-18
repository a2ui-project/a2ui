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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

import '../tool/generate_basic_catalogs.dart' as codegen;
import 'conformance/conformance_harness.dart';

typedef _RendererCatalog = Catalog<ComponentApi, FunctionImplementation>;

/// Builds a data context that evaluates nested calls against [catalog].
DataContext _contextFor(
  _RendererCatalog catalog, {
  A2uiProtocolVersion? protocolVersion,
  DataModel? dataModel,
}) {
  return DataContext(
    dataModel ?? DataModel(),
    (name, args, context) => catalog.invoke(name, args, context),
    '/',
    protocolVersion: protocolVersion,
  );
}

/// Executes [name] from [catalog] and unwraps a reactive result.
Object? _call(
  _RendererCatalog catalog,
  String name,
  Map<String, dynamic> args, {
  DataContext? context,
}) {
  final Object? result = catalog.functions[name]!.execute(
    args,
    context ?? _contextFor(catalog),
  );
  return result is ReadonlySignal<Object?> ? result.value : result;
}

const _functionNames = {
  'required',
  'regex',
  'length',
  'numeric',
  'email',
  'formatString',
  'formatNumber',
  'formatCurrency',
  'formatDate',
  'pluralize',
  'openUrl',
  'and',
  'or',
  'not',
};

void main() {
  final _RendererCatalog v09 = BasicCatalog.v0_9();
  final _RendererCatalog v10 = BasicCatalog.v1_0();

  group('BasicCatalog identity', () {
    test('v0.9 matches the published catalog document', () {
      expect(
        v09.id,
        'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
      );
      expect(v09.functions.keys.toSet(), _functionNames);
      expect(v09.components.keys, contains('Text'));
      expect(v09.components, hasLength(18));
    });

    test('v1.0 matches the published catalog document', () {
      expect(
        v10.id,
        'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      );
      expect(v10.functions.keys.toSet(), _functionNames);
      expect(v10.components.keys, contains('Text'));
      expect(v10.components, hasLength(18));
    });

    test('validators return booleans in v0.9 and results in v1.0', () {
      for (final name in ['required', 'regex', 'length', 'numeric', 'email']) {
        expect(v09.functions[name]!.returnType, A2uiReturnType.boolean);
        expect(
          v10.functions[name]!.returnType,
          A2uiReturnType.validationResult,
        );
      }
      expect(v10.functions['openUrl']!.returnType, A2uiReturnType.void_);
      expect(v10.functions['formatDate']!.returnType, A2uiReturnType.string);
      expect(v10.functions['and']!.returnType, A2uiReturnType.boolean);
    });

    test('argument schemas use the catalog argument names', () {
      Map<String, Object?> props(_RendererCatalog c, String name) =>
          (c.functions[name]!.argumentSchema.value['properties']!
                  as Map<String, Object?>)
              .cast<String, Object?>();
      expect(props(v10, 'formatNumber').keys, [
        'value',
        'decimals',
        'grouping',
      ]);
      expect(props(v10, 'formatCurrency').keys, [
        'value',
        'currency',
        'decimals',
        'grouping',
      ]);
      expect(props(v10, 'formatDate').keys, ['value', 'format']);
      expect(props(v10, 'pluralize').keys, [
        'value',
        'zero',
        'one',
        'two',
        'few',
        'many',
        'other',
      ]);
      expect(props(v09, 'length').keys, ['value', 'min', 'max']);
      expect(props(v09, 'regex').keys, ['value', 'pattern']);
      expect(props(v09, 'openUrl').keys, ['url']);
      expect(props(v09, 'and').keys, ['values']);
    });
  });

  group('BasicCatalog published documents', () {
    /// The published catalog document a factory implements.
    Map<String, Object?> published(String path) =>
        jsonDecode(File(resolveConformancePath('../$path')).readAsStringSync())
            as Map<String, Object?>;

    test('the generated definitions are up to date', () async {
      for (final codegen.BasicCatalogSource entry in codegen.sources) {
        final String generated = await codegen.format(
          codegen.render(entry, published(entry.source)),
        );
        expect(
          File(entry.output).readAsStringSync(),
          equals(generated),
          reason:
              '${entry.output} is out of date with ${entry.source}. '
              'Run `dart run tool/generate_basic_catalogs.dart`.',
        );
      }
    });

    for (final (String label, _RendererCatalog catalog, String path) in [
      ('v0.9', v09, 'catalogs/basic/v0_9/catalog.json'),
      ('1.0', v10, 'catalogs/basic/v1/catalog.json'),
    ]) {
      test('$label implements every published function, and no other', () {
        final Map<String, Object?> document = published(path);
        final functions = document['functions']! as Map<String, Object?>;

        expect(catalog.functions.keys.toList(), functions.keys.toList());
        for (final MapEntry<String, FunctionImplementation> entry
            in catalog.functions.entries) {
          expect(entry.value.name, entry.key);
        }
      });

      test('$label function signatures are the published ones', () {
        final CatalogApi parsed = Catalog.fromJson(published(path));

        for (final String name in parsed.functions.keys) {
          final FunctionApi expected = parsed.functions[name]!;
          final FunctionImplementation actual = catalog.functions[name]!;
          expect(
            actual.description,
            expected.description,
            reason: '$name description',
          );
          expect(
            actual.description,
            isNotNull,
            reason: '$name description is non-null',
          );
          expect(
            actual.argumentSchema.value,
            expected.argumentSchema.value,
            reason: '$name argument schema',
          );
          expect(actual.returnType, expected.returnType, reason: name);
        }
      });

      test('$label writes the published document', () {
        expect(catalog.toJson(), equals(published(path)));
      });

      test('$label components are the published ones', () {
        final CatalogApi parsed = Catalog.fromJson(published(path));

        expect(catalog.components.keys, parsed.components.keys);
        for (final String name in parsed.components.keys) {
          expect(
            catalog.components[name]!.schema.value,
            parsed.components[name]!.schema.value,
            reason: '$name schema',
          );
        }
      });

      test('$label carries the published identity', () {
        final Map<String, Object?> document = published(path);

        expect(catalog.id, document['catalogId']);
        expect(catalog.schemaId, document[r'$id']);
        expect(catalog.title, document['title']);
        expect(catalog.description, document['description']);
      });
    }

    test('basic_catalog files do not import runtime engine layers', () {
      final dir = Directory('lib/src/basic_catalog');
      final List<File> dartFiles = dir
          .listSync(recursive: true)
          .whereType<File>()
          .where((file) => file.path.endsWith('.dart'))
          .toList();
      expect(dartFiles, isNotEmpty);

      final importPattern = RegExp(
        r'''^\s*(?:import|export)\s+['"]([^'"]+)['"]''',
        multiLine: true,
      );
      const forbiddenSegments = <String>[
        'processing/',
        'rendering/',
        'resolution/',
        'rpc/',
        'validation/',
      ];

      for (final file in dartFiles) {
        final String normalizedPath = file.path.replaceAll(r'\', '/');
        final String content = file.readAsStringSync();
        for (final RegExpMatch match in importPattern.allMatches(content)) {
          final String uri = match.group(1)!;
          final bool isAllowedException =
              (normalizedPath.endsWith(
                    'lib/src/basic_catalog/basic_catalog.dart',
                  ) ||
                  normalizedPath.endsWith(
                    'lib/src/basic_catalog/function_support.dart',
                  )) &&
              uri == '../resolution/data_context.dart';
          if (isAllowedException) continue;
          for (final segment in forbiddenSegments) {
            expect(
              uri,
              isNot(contains(segment)),
              reason: '$normalizedPath must not import or export $uri',
            );
          }
        }
      }

      final List<File> allLibFiles = Directory('lib')
          .listSync(recursive: true)
          .whereType<File>()
          .where((file) => file.path.endsWith('.dart'))
          .toList();
      const allowedInboundImporters = <String>{'lib/a2ui_core.dart'};
      for (final file in allLibFiles) {
        final String normalizedPath = file.path.replaceAll(r'\', '/');
        if (normalizedPath.contains('lib/src/basic_catalog/')) continue;
        if (allowedInboundImporters.any(normalizedPath.endsWith)) continue;
        final String content = file.readAsStringSync();
        for (final RegExpMatch match in importPattern.allMatches(content)) {
          final String uri = match.group(1)!;
          expect(
            uri,
            isNot(contains('basic_catalog')),
            reason: '$normalizedPath must not import or export $uri',
          );
        }
      }
    });
  });

  group('truthiness', () {
    for (final falsy in <Object?>[
      0,
      0.0,
      '',
      'false',
      'a',
      null,
      false,
      <Object?>[],
      {},
    ]) {
      test('not($falsy) is true', () {
        expect(_call(v10, 'not', {'value': falsy}), isTrue);
      });
    }
    for (final truthy in <Object?>[1, -1, 'true', 'True', 'TRUE', true]) {
      test('not($truthy) is false', () {
        expect(_call(v10, 'not', {'value': truthy}), isFalse);
      });
    }

    test('and and or coerce values', () {
      expect(
        _call(v09, 'and', {
          'values': [1, 'true'],
        }),
        isTrue,
      );
      expect(
        _call(v09, 'and', {
          'values': [1, 'yes'],
        }),
        isFalse,
      );
      expect(
        _call(v09, 'and', {
          'values': [1, ''],
        }),
        isFalse,
      );
      expect(
        _call(v09, 'or', {
          'values': [0, null],
        }),
        isFalse,
      );
      expect(
        _call(v09, 'or', {
          'values': [0, 'x'],
        }),
        isFalse,
      );
      expect(
        _call(v09, 'or', {
          'values': [0, 'True'],
        }),
        isTrue,
      );
    });

    test('and and or require at least two values', () {
      expect(
        () => _call(v10, 'and', {
          'values': [true],
        }),
        throwsA(isA<A2uiExpressionError>()),
      );
      expect(
        () => _call(v10, 'or', {'values': null}),
        throwsA(isA<A2uiExpressionError>()),
      );
    });

    group('reads validity from validation results', () {
      Object? required(Object? value) =>
          _call(v10, 'required', {'value': value});

      test('not() reads a result or {valid} map by its validity', () {
        bool truthy(Object? value) =>
            _call(v10, 'not', {'value': value}) == false;
        expect(truthy(const ValidationResult(valid: false)), isFalse);
        expect(truthy(const ValidationResult(valid: true)), isTrue);
        expect(truthy({'valid': true}), isTrue);
        expect(truthy({'valid': false}), isFalse);
        expect(truthy({'valid': 'yes'}), isFalse);
        expect(truthy({'other': 1}), isFalse);
        expect(truthy(<String, Object?>{}), isFalse);
      });

      test('not(required(value)) inverts the validity', () {
        expect(required(''), isA<ValidationResult>());
        expect(_call(v10, 'not', {'value': required('')}), isTrue);
        expect(_call(v10, 'not', {'value': required('x')}), isFalse);
      });

      test('or over two failing results is false', () {
        expect(
          _call(v10, 'or', {
            'values': [required(''), required(null)],
          }),
          isFalse,
        );
      });

      test('nested and(required, or(required, required)) follows the spec', () {
        bool buttonEnabled({
          required Object? terms,
          required Object? email,
          required Object? phone,
        }) =>
            _call(v10, 'and', {
                  'values': [
                    required(terms),
                    _call(v10, 'or', {
                      'values': [required(email), required(phone)],
                    }),
                  ],
                })!
                as bool;

        expect(buttonEnabled(terms: null, email: '', phone: ''), isFalse);
        expect(buttonEnabled(terms: true, email: '', phone: ''), isFalse);
        expect(buttonEnabled(terms: true, email: 'a@b.c', phone: ''), isTrue);
        expect(buttonEnabled(terms: true, email: '', phone: '555'), isTrue);
      });

      test('invoke checks a result operand as its validity', () {
        final DataContext context = _contextFor(
          v10,
          protocolVersion: A2uiProtocolVersion.v1_0,
        );
        expect(
          v10.invoke('and', {
            'values': [required('x'), required('')],
          }, context),
          isFalse,
        );
        expect(
          v10.invoke('or', {
            'values': [required(''), required('x')],
          }, context),
          isTrue,
        );
        expect(v10.invoke('not', {'value': required('')}, context), isTrue);
      });

      test('invoke checks a result object from the data model as its '
          'validity', () {
        final DataContext context = _contextFor(
          v10,
          protocolVersion: A2uiProtocolVersion.v1_0,
        );
        expect(
          v10.invoke('not', {
            'value': {'valid': false, 'message': 'Too short.'},
          }, context),
          isTrue,
        );
        expect(
          v10.invoke('and', {
            'values': [
              {'valid': true},
              {'valid': true, 'severity': 'warning', 'fieldPath': '/email'},
            ],
          }, context),
          isTrue,
        );
      });

      test('a v0.9 invoke also coerces a result object by its validity', () {
        expect(
          v09.invoke('not', {
            'value': {'valid': false},
          }, _contextFor(v09)),
          isTrue,
        );
      });

      test('v0.9 validators return booleans, so the result is unchanged', () {
        Object? requiredV09(Object? value) =>
            _call(v09, 'required', {'value': value});
        expect(requiredV09(''), isFalse);
        expect(
          _call(v09, 'and', {
            'values': [
              requiredV09(true),
              _call(v09, 'or', {
                'values': [requiredV09(''), requiredV09('')],
              }),
            ],
          }),
          isFalse,
        );
      });

      test('v0.9 coerces a {valid} map by its validity', () {
        expect(
          _call(v09, 'not', {
            'value': {'valid': false},
          }),
          isTrue,
        );
        expect(
          _call(v09, 'and', {
            'values': [
              {'valid': false},
              {'valid': false},
            ],
          }),
          isFalse,
        );
        expect(
          _call(v09, 'or', {
            'values': [
              {'valid': false},
              0,
            ],
          }),
          isFalse,
        );
        expect(
          _call(v09, 'or', {
            'values': [
              {'valid': true},
              0,
            ],
          }),
          isTrue,
        );
      });
    });
  });

  group('formatString coercion', () {
    final largeNumbers = <String, (double, String, String)>{
      'below 2^63': (
        9223372036854774784.0,
        '9223372036854774784',
        '9223372036854774784',
      ),
      '2^63': (
        9223372036854775808.0,
        '9223372036854776000',
        '9223372036854776000.0',
      ),
      '1e20': (1e20, '100000000000000000000', '100000000000000000000.0'),
      'below 1e21': (
        1e21 - 131072,
        '999999999999999900000',
        '999999999999999900000.0',
      ),
      '1e21': (1e21, '1e+21', '1e+21'),
      '-2^63': (
        -9223372036854775808.0,
        '-9223372036854775808',
        '-9223372036854775808',
      ),
      'below -2^63': (
        -9223372036854775808.0 - 2048,
        '-9223372036854778000',
        '-9223372036854778000.0',
      ),
      '-1e20': (-1e20, '-100000000000000000000', '-100000000000000000000.0'),
      'above -1e21': (
        -1e21 + 131072,
        '-999999999999999900000',
        '-999999999999999900000.0',
      ),
      '-1e21': (-1e21, '-1e+21', '-1e+21'),
      '1e300': (1e300, '1e+300', '1e+300'),
      '-1e300': (-1e300, '-1e+300', '-1e+300'),
    };
    for (final MapEntry<String, (double, String, String)> entry
        in largeNumbers.entries) {
      final (double number, String text, String json) = entry.value;
      final shapes = <String, (Object, String)>{
        'bare': (number, text),
        'list': ([number], '[$json]'),
        'object': ({'total': number}, '{"total":$json}'),
      };
      for (final MapEntry<String, (Object, String)> shape in shapes.entries) {
        test('interpolates ${entry.key} ${shape.key}', () {
          final dataModel = DataModel();
          dataModel.set('/v', shape.value.$1);
          final DataContext context = _contextFor(
            v10,
            protocolVersion: A2uiProtocolVersion.v1_0,
            dataModel: dataModel,
          );
          expect(
            context.resolveDynamicValue({
              '@call': 'formatString',
              'args': {'value': r'${/v}'},
            }),
            shape.value.$2,
          );
        });
      }
    }

    final cases = <String, (Object?, String)>{
      'integral double': (3.0, '3'),
      'fractional double': (2.5, '2.5'),
      'int': (7, '7'),
      'bool': (true, 'true'),
      'null': (null, ''),
      'map': (
        {
          'a': 1,
          'b': [true],
        },
        '{"a":1,"b":[true]}',
      ),
      'list': ([1, 'x'], '[1,"x"]'),
    };
    for (final MapEntry<String, (Object?, String)> entry in cases.entries) {
      test('interpolates a ${entry.key}', () {
        final dataModel = DataModel();
        dataModel.set('/v', entry.value.$1);
        final DataContext context = _contextFor(v09, dataModel: dataModel);
        expect(
          _call(v09, 'formatString', {'value': 'v=\${/v}'}, context: context),
          'v=${entry.value.$2}',
        );
      });
    }

    test('coerces a non-string template', () {
      expect(_call(v09, 'formatString', {'value': 42}), '42');
      expect(_call(v09, 'formatString', {'value': null}), '');
    });

    test('resolves paths and calls on a v1.0 context', () {
      final dataModel = DataModel();
      dataModel.set('/name', 'Ada');
      dataModel.set('/count', 2);
      final DataContext context = _contextFor(
        v10,
        protocolVersion: A2uiProtocolVersion.v1_0,
        dataModel: dataModel,
      );
      expect(
        _call(v10, 'formatString', {
          'value':
              r"${/name}: ${pluralize(value: /count, one: 'one', "
              r"other: 'many')} ${not(value: false)}",
        }, context: context),
        'Ada: many true',
      );
    });

    test('the processing FormatStringFunction delegates to the catalog', () {
      final dataModel = DataModel();
      dataModel.set('/name', 'Ada');
      final DataContext context = _contextFor(
        v10,
        protocolVersion: A2uiProtocolVersion.v1_0,
        dataModel: dataModel,
      );
      final Object? result = FormatStringFunction().execute({
        'value': r'Hi ${/name}',
      }, context);
      expect(
        result is ReadonlySignal<Object?> ? result.value : result,
        'Hi Ada',
      );
    });
  });

  group('validators', () {
    test('v1.0 length returns a ValidationResult', () {
      expect(
        _call(v10, 'length', {'value': 'hi', 'min': 3}),
        const ValidationResult(valid: false, message: 'Minimum length is 3.'),
      );
      expect(
        _call(v10, 'length', {'value': 'hello world', 'max': 5}),
        const ValidationResult(valid: false, message: 'Maximum length is 5.'),
      );
      expect(
        _call(v10, 'length', {
          'value': ['a', 'b'],
          'min': 2,
        }),
        const ValidationResult(valid: true),
      );
      expect(_call(v09, 'length', {'value': 'hi', 'min': 3}), isFalse);
    });

    test('required', () {
      expect(
        _call(v10, 'required', {'value': ''}),
        const ValidationResult(
          valid: false,
          message: 'This field is required.',
        ),
      );
      expect(
        _call(v10, 'required', {'value': <String, Object?>{}}),
        const ValidationResult(valid: true),
      );
      expect(_call(v09, 'required', {'value': <Object?>[]}), isFalse);
      expect(_call(v09, 'required', {'value': 0}), isTrue);
    });

    test('numeric', () {
      expect(
        _call(v10, 'numeric', {'value': 'abc'}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(
        _call(v10, 'numeric', {'value': 150, 'max': 100}),
        const ValidationResult(valid: false, message: 'Maximum value is 100.'),
      );
      expect(
        _call(v10, 'numeric', {'value': -5, 'min': 0}),
        const ValidationResult(valid: false, message: 'Minimum value is 0.'),
      );
      expect(
        _call(v10, 'numeric', {'value': '', 'min': 0, 'max': 10}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(
        _call(v10, 'numeric', {'value': '   ', 'min': 0, 'max': 10}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(
        _call(v10, 'numeric', {'value': 'Infinity', 'min': 0}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(
        _call(v10, 'numeric', {'value': '0x10', 'min': 0, 'max': 100}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(
        _call(v10, 'numeric', {'value': '1_000', 'min': 0, 'max': 2000}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(
        _call(v10, 'numeric', {'value': 'NaN', 'min': 0}),
        const ValidationResult(
          valid: false,
          message: 'Value must be a valid number.',
        ),
      );
      expect(_call(v10, 'formatNumber', {'value': 'Infinity'}), '');
      expect(
        _call(v10, 'formatCurrency', {'value': '-Infinity', 'currency': 'USD'}),
        '',
      );
      expect(_call(v09, 'numeric', {'value': '42.5', 'max': 100}), isTrue);
      expect(
        _call(v09, 'numeric', {'value': '', 'min': 0, 'max': 10}),
        isFalse,
      );
    });

    test(
      'invoke accepts numeric strings on value without widening decimals',
      () {
        final ctx10 = DataContext(
          DataModel(),
          v10.invoke,
          '/',
          protocolVersion: A2uiProtocolVersion.v1_0,
        );
        final ctx09 = DataContext(
          DataModel(),
          v09.invoke,
          '/',
          protocolVersion: A2uiProtocolVersion.v0_9,
        );
        expect(
          v10.invoke('numeric', {'value': '3', 'min': 1, 'max': 10}, ctx10),
          const ValidationResult(valid: true),
        );
        expect(
          v10.invoke('numeric', {'value': '', 'min': 0, 'max': 10}, ctx10),
          const ValidationResult(
            valid: false,
            message: 'Value must be a valid number.',
          ),
        );
        expect(
          v10.invoke('pluralize', {
            'value': '1',
            'one': 'item',
            'other': 'items',
          }, ctx10),
          'item',
        );
        expect(
          v10.invoke('formatNumber', {'value': '1234.5', 'decimals': 2}, ctx10),
          '1,234.50',
        );
        expect(
          v10.invoke('formatCurrency', {
            'value': '1234.5',
            'currency': 'USD',
            'decimals': 2,
          }, ctx10),
          r'$1,234.50',
        );
        expect(
          v09.invoke('numeric', {'value': '3', 'min': 1, 'max': 10}, ctx09),
          isTrue,
        );
        expect(
          () => v10.invoke('formatNumber', {
            'value': '1234.5',
            'decimals': '2',
          }, ctx10),
          throwsA(isA<A2uiExpressionError>()),
        );
      },
    );

    test('email validates address syntax', () {
      expect(_call(v09, 'email', {'value': 'user@example.com'}), isTrue);
      expect(_call(v09, 'email', {'value': 'test@test.c'}), isFalse);
      expect(_call(v09, 'email', {'value': 'invalid-email'}), isFalse);
      expect(_call(v09, 'email', {'value': 42}), isFalse);
      expect(
        _call(v10, 'email', {'value': 'nope'}),
        const ValidationResult(
          valid: false,
          code: 'INVALID_EMAIL',
          message:
              'Please enter a valid email address (e.g. user@example.com).',
          severity: 'error',
        ),
      );
      expect(
        _call(v10, 'email', {'value': 'a.b+c@d.io'}),
        const ValidationResult(valid: true),
      );
    });

    test('regex', () {
      expect(
        _call(v09, 'regex', {'value': '123', 'pattern': r'^\d+$'}),
        isTrue,
      );
      expect(
        _call(v10, 'regex', {'value': 'abc', 'pattern': r'^\d+$'}),
        const ValidationResult(
          valid: false,
          message: 'Value does not match required pattern.',
        ),
      );
      expect(
        () => _call(v09, 'regex', {'value': 'abc', 'pattern': '[invalid('}),
        throwsA(
          isA<A2uiExpressionError>().having(
            (e) => e.details,
            'details',
            isA<String>(),
          ),
        ),
      );
    });
  });

  group('formatNumber', () {
    test('applies decimals and grouping', () {
      expect(
        _call(v10, 'formatNumber', {'value': 1234.567, 'decimals': 2}),
        '1,234.57',
      );
      expect(
        _call(v10, 'formatNumber', {
          'value': 1234.567,
          'decimals': 0,
          'grouping': false,
        }),
        '1235',
      );
      expect(_call(v10, 'formatNumber', {'value': 1234.5678}), '1,234.568');
    });

    test('returns an empty string for a non-number', () {
      expect(_call(v10, 'formatNumber', {'value': 'nope'}), '');
    });

    test('reads a validation result as grouping by its validity', () {
      for (final name in ['formatNumber', 'formatCurrency']) {
        expect(
          _call(v10, name, {
            'value': 1234,
            'currency': 'USD',
            'grouping': const ValidationResult(valid: false),
          }),
          isNot(contains(',')),
          reason: name,
        );
        expect(
          _call(v10, name, {
            'value': 1234,
            'currency': 'USD',
            'grouping': {'valid': true},
          }),
          contains(','),
          reason: name,
        );
      }
    });

    test('uses the catalog locale', () {
      final _RendererCatalog german = BasicCatalog.v1_0(locale: 'de-DE');
      expect(
        _call(german, 'formatNumber', {'value': 1234.5, 'decimals': 2}),
        '1.234,50',
      );
    });

    test('falls back to en-US for an unknown locale', () {
      final _RendererCatalog unknown = BasicCatalog.v0_9(locale: 'xx-YY');
      expect(
        _call(unknown, 'formatNumber', {'value': 1234.5, 'decimals': 1}),
        '1,234.5',
      );
    });
  });

  group('formatCurrency', () {
    test('uses the currency symbol and the catalog locale', () {
      expect(
        _call(v10, 'formatCurrency', {'value': 1234.5, 'currency': 'EUR'}),
        '€1,234.50',
      );
      expect(
        _call(v10, 'formatCurrency', {
          'value': 1234.5,
          'currency': 'JPY',
          'decimals': 0,
        }),
        '¥1,235',
      );
      final _RendererCatalog german = BasicCatalog.v1_0(locale: 'de-DE');
      expect(
        _call(german, 'formatCurrency', {'value': 1234.5, 'currency': 'EUR'}),
        '1.234,50\u00a0€',
      );
    });

    test('formats with symbol, decimals and grouping', () {
      expect(
        _call(v10, 'formatCurrency', {
          'value': 1234.5,
          'currency': 'USD',
          'decimals': 2,
        }),
        r'$1,234.50',
      );
      expect(
        _call(v09, 'formatCurrency', {'value': 5, 'currency': 'usd'}),
        r'$5.00',
      );
      expect(
        _call(v10, 'formatCurrency', {
          'value': 1234.5,
          'currency': 'USD',
          'grouping': false,
        }),
        r'$1234.50',
      );
    });

    String format(String currency, String locale, [num value = 1234.5]) =>
        _call(BasicCatalog.v1_0(locale: locale), 'formatCurrency', {
              'value': value,
              'currency': currency,
            })!
            as String;

    test('shows a foreign currency with its own symbol or its code', () {
      expect(format('MXN', 'en-US'), r'MX$1,234.50');
      expect(format('CAD', 'en-US'), r'CA$1,234.50');
      expect(format('CNY', 'en-US'), 'CN¥1,234.50');
      expect(format('COP', 'en-US'), 'COP\u00a01,234.50');
      expect(format('COP', 'en-US', -5), '-COP\u00a05.00');
      expect(format('COP', 'de-DE'), '1.234,50\u00a0COP');
      // Bengali writes the symbol right after the amount.
      expect(format('COP', 'bn'), endsWith('\u00a0COP'));
      // `R` is the symbol of the rand, not a currency code.
      expect(format('R', 'en-ZA'), startsWith('R\u00a01'));
    });

    test("keeps the plain sign for the locale's own currency", () {
      expect(format('MXN', 'es-MX'), r'$1,234.50');
      expect(format('USD', 'es-MX'), r'US$1,234.50');
      expect(format('CNY', 'zh-CN'), '¥1,234.50');
      expect(format('JPY', 'zh-CN'), 'JP¥1,234.50');
    });

    test('never shows two currencies the same way', () {
      final List<String> currencies =
          'USD CAD AUD MXN COP CLP JPY CNY GBP GIP SEK NOK DKK INR PKR LKR'
              .split(' ');
      for (final locale in ['en-US', 'es-MX', 'fr-CA', 'zh-CN', 'sv-SE']) {
        expect(
          {for (final currency in currencies) format(currency, locale)},
          hasLength(currencies.length),
          reason: locale,
        );
      }
    });
  });

  group('formatDate', () {
    String format(Object? value, String pattern) =>
        _call(v10, 'formatDate', {'value': value, 'format': pattern})!
            as String;

    test('expands TR35 tokens in UTC', () {
      expect(format('2026-09-04T12:00:00Z', 'yyyy-MM-dd'), '2026-09-04');
      expect(
        format('2026-09-04T14:05:09Z', 'EEEE, MMMM d, yyyy h:mm a'),
        'Friday, September 4, 2026 2:05 PM',
      );
      expect(format('2026-09-04T14:05:09Z', 'E MMM yy ss'), 'Fri Sep 26 09');
      expect(
        format('2026-01-02T00:07:00Z', 'M/d hh:mm HH H'),
        '1/2 12:07 00 0',
      );
    });

    test('keeps the wall-clock time of an offset timestamp', () {
      expect(format('2026-09-04T23:30:00-05:00', 'yyyy-MM-dd'), '2026-09-04');
      expect(format('2026-09-04T23:30:00-05:00', 'HH:mm'), '23:30');
      expect(format('2026-09-04T23:30:00-0530', 'HH:mm'), '23:30');
      expect(
        format('2026-09-04T23:30:00+05', 'yyyy-MM-dd HH:mm'),
        '2026-09-04 23:30',
      );
      expect(format('2026-09-04T23:30+05', 'ISO'), '2026-09-04T18:30:00.000Z');
      expect(format('2026-09-04T23:30:00.5z', 'HH:mm'), '23:30');
    });

    test('treats a timestamp without an offset as UTC', () {
      expect(
        format('2026-09-04T23:30:00', 'yyyy-MM-dd HH:mm'),
        '2026-09-04 23:30',
      );
      expect(format('2026-09-04', 'MMM d'), 'Sep 4');
    });

    test('ISO emits the UTC instant', () {
      expect(
        format('2026-09-04T23:30:00-05:00', 'ISO'),
        '2026-09-05T04:30:00.000Z',
      );
      expect(
        format('2026-08-26T12:00:00.123456Z', 'ISO'),
        '2026-08-26T12:00:00.123Z',
      );
    });

    test('returns an empty string for missing or invalid input', () {
      expect(format(null, 'yyyy'), '');
      expect(format('', 'yyyy'), '');
      expect(format('not a date', 'yyyy'), '');
    });

    test('rejects dates whose fields do not survive parsing', () {
      // DateTime.parse would roll these over to March 2 and January 2027.
      expect(format('2026-02-30', 'yyyy-MM-dd'), '');
      expect(format('2026-13-01', 'yyyy-MM-dd'), '');
      expect(format('2026-02-30T12:00:00Z', 'yyyy-MM-dd'), '');
      expect(format('2026-02-29T00:00:00-05:00', 'yyyy-MM-dd'), '');
      expect(format('2026-01-01T25:00:00Z', 'HH'), '');
      // Leap days and month ends that exist are unaffected.
      expect(format('2024-02-29', 'yyyy-MM-dd'), '2024-02-29');
      expect(
        format('2026-01-31T23:59:59Z', 'yyyy-MM-dd HH:mm:ss'),
        '2026-01-31 23:59:59',
      );
    });
  });

  group('pluralize', () {
    test('selects explicit and CLDR categories', () {
      final forms = {'zero': 'none', 'one': 'one', 'other': 'many'};
      expect(_call(v10, 'pluralize', {...forms, 'value': 0}), 'none');
      expect(_call(v10, 'pluralize', {...forms, 'value': 1}), 'one');
      expect(_call(v10, 'pluralize', {...forms, 'value': 5}), 'many');
      expect(_call(v10, 'pluralize', {...forms, 'value': 1.5}), 'many');
      expect(
        _call(v10, 'pluralize', {'value': 0, 'one': 'one', 'other': 'many'}),
        'many',
      );
      expect(
        _call(v10, 'pluralize', {'value': 1, 'other': 'fallback'}),
        'fallback',
      );
    });

    test('preserves an explicit empty string', () {
      expect(
        _call(v10, 'pluralize', {'value': 0, 'zero': '', 'other': 'x'}),
        '',
      );
    });

    test('uses locale plural rules', () {
      final _RendererCatalog polish = BasicCatalog.v1_0(locale: 'pl');
      expect(
        _call(polish, 'pluralize', {
          'value': 3,
          'one': 'plik',
          'few': 'pliki',
          'many': 'plików',
          'other': 'pliku',
        }),
        'pliki',
      );
    });
  });

  group('openUrl', () {
    test('passes a validated Uri to the callback', () async {
      final opened = <Uri>[];
      final _RendererCatalog catalog = BasicCatalog.v1_0(openUrl: opened.add);
      expect(
        _call(catalog, 'openUrl', {'url': 'https://example.com/a'}),
        isNull,
      );
      expect(opened, [Uri.parse('https://example.com/a')]);
    });

    test('rejects disallowed and relative URLs', () {
      final opened = <Uri>[];
      final _RendererCatalog catalog = BasicCatalog.v0_9(openUrl: opened.add);
      for (final url in ['javascript:alert(1)', 'file:///etc/passwd', 'a/b']) {
        expect(
          () => _call(catalog, 'openUrl', {'url': url}),
          throwsA(isA<A2uiExpressionError>()),
          reason: url,
        );
      }
      expect(opened, isEmpty);
    });

    test('ignores an empty URL', () {
      final opened = <Uri>[];
      final _RendererCatalog catalog = BasicCatalog.v1_0(openUrl: opened.add);
      expect(_call(catalog, 'openUrl', {'url': ''}), isNull);
      expect(opened, isEmpty);
    });

    test('fails without a callback', () {
      expect(
        () => _call(v10, 'openUrl', {'url': 'mailto:a@b.co'}),
        throwsA(isA<A2uiExpressionError>()),
      );
    });

    test('returns the callback future so callers can await it', () async {
      var done = false;
      final _RendererCatalog catalog = BasicCatalog.v1_0(
        openUrl: (_) async {
          await Future<void>.delayed(Duration.zero);
          done = true;
        },
      );
      final Object? result = _call(catalog, 'openUrl', {'url': 'tel:+1555'});
      expect(result, isA<Future<void>>());
      await (result! as Future<void>);
      expect(done, isTrue);
    });
  });

  group('length array validation', () {
    test('v1.0 length accepts List values and checks min/max bounds', () {
      final DataContext context = _contextFor(
        v10,
        protocolVersion: A2uiProtocolVersion.v1_0,
      );
      expect(
        v10.invoke('length', {
          'value': <String>['A', 'B'],
          'min': 2,
          'max': 3,
        }, context),
        equals(const ValidationResult(valid: true)),
      );
      expect(
        v10.invoke('length', {
          'value': <String>[],
          'min': 2,
          'max': 3,
        }, context),
        equals(
          const ValidationResult(valid: false, message: 'Minimum length is 2.'),
        ),
      );
      expect(
        v10.invoke('length', {
          'value': <String>['A', 'B', 'C', 'D'],
          'min': 2,
          'max': 3,
        }, context),
        equals(
          const ValidationResult(valid: false, message: 'Maximum length is 3.'),
        ),
      );
    });

    test('v1.0 length rejects non-string, non-list values', () {
      final DataContext context = _contextFor(
        v10,
        protocolVersion: A2uiProtocolVersion.v1_0,
      );
      expect(
        () => v10.invoke('length', {'value': 42, 'min': 1}, context),
        throwsA(isA<A2uiExpressionError>()),
      );
    });
  });
}
