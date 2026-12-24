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

/// Direct JSON prompting and parsing against the published v0.9 basic
/// catalog.
///
/// The rules shared by every SDK are covered by the conformance suites, run
/// by `conformance/direct_json_conformance_test.dart`. The cases here cover
/// what those suites do not: the v0.9 message shapes and catalog, decisions
/// of this SDK, and errors.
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

  /// A catalog of protocol v1.0, which does not mix with the v0.9 ones.
  final CatalogApi v1_0Catalog = Catalog.fromJson({
    'catalogId': 'https://example.com/v1.json',
    'protocolVersion': '1.0',
    'components': <String, Object?>{},
  });

  DirectJsonParser parser({
    Set<String> progressiveKeys = const {},
    bool bufferIncompleteComponents = false,
  }) => DirectJsonParser(
    [basic, custom],
    progressiveKeys: progressiveKeys,
    bufferIncompleteComponents: bufferIncompleteComponents,
  );

  /// The messages one payload compiles to, as JSON, checked on their own
  /// with [validatePayload].
  List<Map<String, Object?>> compile(String payload) {
    final List<AgentToRendererMessage> messages = parser().compile(payload);
    validatePayload([basic, custom], messages);
    return [for (final AgentToRendererMessage m in messages) m.toJson()];
  }

  String create(String surfaceId, [String? catalogId]) => jsonEncode({
    'version': 'v0.9',
    'createSurface': {
      'surfaceId': surfaceId,
      'catalogId': catalogId ?? basic.id,
    },
  });

  String update(String surfaceId, List<Map<String, Object?>> components) =>
      jsonEncode({
        'version': 'v0.9',
        'updateComponents': {'surfaceId': surfaceId, 'components': components},
      });

  /// The JSON of the message [create] writes, as the parser returns it.
  Map<String, Object?> created(String surfaceId) => {
    'version': 'v0.9',
    'createSurface': {
      'surfaceId': surfaceId,
      'catalogId': basic.id,
      'sendDataModel': false,
    },
  };

  Matcher throwsError<T extends A2uiError>() => throwsA(isA<T>());

  group('compile', () {
    test('only translates, leaving the checks to a renderer state', () {
      final payload =
          '[${update('s', [
            {'id': 'root', 'component': 'NoSuchType'},
          ])}]';
      expect(parser().compile(payload), hasLength(1));
      expect(
        () => parser().parseResponse(payload, wrapped: false),
        throwsError<A2uiValidationError>(),
      );
    });

    test('keeps a curly quote inside a string of valid JSON', () {
      final List<Map<String, Object?>> messages = compile(
        '[${update('s', [
          {'id': 'root', 'component': 'Text', 'text': 'She said “hi”'},
        ])}]',
      );
      final components =
          (messages.single['updateComponents']! as Map)['components']! as List;
      expect((components.single as Map)['text'], 'She said “hi”');
    });

    test('reads a raw line break inside a string', () {
      final List<Map<String, Object?>> messages = compile(
        '[{"version": "v0.9", "updateComponents": {"surfaceId": "s", '
        '"components": [{"id": "root", "component": "Column", '
        '"children\n": ["work\nText"]}, {"id": "\nworkText\n", '
        '"component": "Text", "text": "Line 1\nLine 2"}]}}]',
      );
      expect(jsonEncode(messages), contains(r'Line 1\nLine 2'));
      expect(jsonEncode(messages), contains('"workText"'));
    });

    test('removes a markdown fence around an unwrapped payload', () {
      expect(
        compile('```json\n[${create('s')}]\n```').single['createSurface'],
        {'surfaceId': 's', 'catalogId': basic.id, 'sendDataModel': false},
      );
    });

    test('checks a component against the catalog its surface names', () {
      expect(
        () => compile(
          '[${create('g', custom.id)}, ${update('g', [
            {'id': 'root', 'component': 'Text', 'text': 'x'},
          ])}]',
        ),
        throwsError<A2uiValidationError>(),
      );
      expect(
        compile(
          '[${create('g', custom.id)}, ${update('g', [
            {'id': 'root', 'component': 'Gauge', 'value': 0.5},
          ])}]',
        ),
        hasLength(2),
      );
    });

    test('checks an update of an earlier surface against the catalog '
        'declaring its components', () {
      expect(
        compile(
          '[${update('g', [
            {'id': 'root', 'component': 'Gauge', 'value': 0.5},
          ])}]',
        ),
        hasLength(1),
      );
    });

    final Map<String, String> rejected = {
      'a property the component does not declare': update('s', [
        {'id': 'root', 'component': 'Text', 'text': 'x', 'color': 'red'},
      ]),
      'a function the catalog does not declare': update('s', [
        {
          'id': 'root',
          'component': 'Text',
          'text': {
            'call': 'shout',
            'args': {'value': 'x'},
          },
        },
      ]),
      'arguments a function does not take': update('s', [
        {
          'id': 'root',
          'component': 'Text',
          'text': {
            'call': 'formatString',
            'args': {'value': 'x', 'loud': true},
          },
        },
      ]),
      'function arguments that are not an object': update('s', [
        {
          'id': 'root',
          'component': 'Text',
          'text': {'call': 'formatString', 'args': 'x'},
        },
      ]),
      'a check calling an unknown function': update('s', [
        {
          'id': 'root',
          'component': 'TextField',
          'label': 'Email',
          'checks': [
            {
              'condition': {
                'call': 'isEmail',
                'args': {'value': 'x'},
              },
              'message': 'Bad email',
            },
          ],
        },
      ]),
      'a surface naming an inactive catalog': create(
        's',
        'https://example.com/other.json',
      ),
      'a theme the catalog does not allow': jsonEncode({
        'version': 'v0.9',
        'createSurface': {
          'surfaceId': 's',
          'catalogId': basic.id,
          'theme': {'primaryColor': 'red'},
        },
      }),
      'a field the envelope does not declare': jsonEncode({
        'version': 'v0.9',
        'deleteSurface': {'surfaceId': 's'},
        'note': 'x',
      }),
      'a field the message does not declare': jsonEncode({
        'version': 'v0.9',
        'deleteSurface': {'surfaceId': 's', 'force': true},
      }),
      'an update without components': update('s', []),
      'a message that is not an object': '"deleteSurface"',
      'two message types in one message': jsonEncode({
        'version': 'v0.9',
        'deleteSurface': {'surfaceId': 's'},
        'createSurface': {'surfaceId': 's', 'catalogId': basic.id},
      }),
    };
    for (final MapEntry<String, String> entry in rejected.entries) {
      test('rejects ${entry.key}', () {
        expect(
          () => compile('[${entry.value}]'),
          throwsError<A2uiValidationError>(),
        );
      });
    }

    test('rejects a payload that is not JSON with a parse error', () {
      for (final payload in ['[{"version": "v0.9",', '{} {}', '[1, 2,, 3]']) {
        expect(() => compile(payload), throwsError<A2uiParseError>());
      }
    });

    test('rejects a number out of range with a parse error', () {
      expect(
        () => compile(
          '[{"version": "v0.9", "updateDataModel": '
          '{"surfaceId": "s", "path": "/x", "value": 1e400}}]',
        ),
        throwsError<A2uiParseError>(),
      );
    });

    test('rejects a payload without catalogs', () {
      expect(
        () => DirectJsonParser([]).compile('[${create('s')}]'),
        throwsError<A2uiCatalogError>(),
      );
    });

    test('rejects catalogs of different versions, even with no messages', () {
      final mixed = DirectJsonParser([basic, v1_0Catalog]);
      for (final payload in ['[]', '[${create('s')}]']) {
        expect(
          () => mixed.compile(payload),
          throwsError<A2uiCatalogError>(),
          reason: payload,
        );
      }
    });
  });

  group('decompile', () {
    test('writes one message per line, and an empty payload as []', () {
      final List<AgentToRendererMessage> messages = parser().compile(
        '[${create('s')}, {"version": "v0.9", "deleteSurface": '
        '{"surfaceId": "s"}}]',
      );
      final String written = parser().decompile(messages);
      expect(written.split('\n'), hasLength(4));
      expect(
        parser().compile(written).map((m) => m.toJson()),
        messages.map((m) => m.toJson()),
      );
      expect(parser().decompile(const []), '[]');
    });
  });

  group('unwrap', () {
    test('reads an Express payload as text', () {
      const express = '<a2ui>root = Text("x")</a2ui>';
      expect(parser().hasFormatContent(express), isFalse);
      expect(parser().unwrap(express), [
        isA<TextPart>().having((p) => p.text, 'text', express),
      ]);
      expect(parser().parseResponse('Here: <a2ui>\nroot = Text("x")'), [
        isA<TextPart>().having(
          (p) => p.text,
          'text',
          'Here: <a2ui>\nroot = Text("x")',
        ),
      ]);
    });

    test('finds an open block, and a closed one when asked', () {
      const open = 'Here: <a2ui-json>[{"version": "v0.9"';
      expect(parser().hasFormatContent(open), isTrue);
      expect(parser().hasFormatContent(open, complete: true), isFalse);
      expect(
        parser().hasFormatContent('$open}]</a2ui-json>', complete: true),
        isTrue,
      );
      expect(parser().hasFormatContent('No tags'), isFalse);
    });

    test('does not take a close tag in a string as the end of a block', () {
      expect(
        parser().hasFormatContent(
          '<a2ui-json>[{"text": "</a2ui-json>"',
          complete: true,
        ),
        isFalse,
      );
    });
  });

  group('openStream', () {
    /// A state holding surface `s` on the basic catalog, with no components.
    RendererState canvas() =>
        RendererState([basic, custom])..apply(parser().compile(create('s')));

    List<List<Object?>> stream(
      List<String> chunks, {
      Set<String> progressiveKeys = const {},
      bool bufferIncompleteComponents = false,
      bool wrapped = true,
      bool onCanvas = false,
    }) {
      final DirectJsonResponseStream reader = parser(
        progressiveKeys: progressiveKeys,
        bufferIncompleteComponents: bufferIncompleteComponents,
      ).openStream(wrapped: wrapped, state: onCanvas ? canvas() : null);
      return [
        for (final String chunk in chunks)
          [
            for (final ResponsePart part in reader.feed(chunk))
              switch (part) {
                TextPart(:final String text) => text,
                A2uiPart(:final List<AgentToRendererMessage> a2ui) => [
                  for (final AgentToRendererMessage m in a2ui) m.toJson(),
                ],
              },
          ],
      ];
    }

    test('holds an open tag with attributes until it closes', () {
      expect(
        stream([
          'Here <a2ui-json version=',
          '"v0.9">[${create('s')}]</a2ui-json>',
        ]),
        [
          ['Here'],
          [
            [created('s')],
          ],
        ],
      );
    });

    test('emits the whitespace inside a run, and drops it before a tag', () {
      expect(stream(['One  ', ' two ', '<a2ui-json>']), [
        ['One'],
        ['   two'],
        <Object?>[],
      ]);
    });

    test('preserves lone backtick chunks in text', () {
      expect(stream(['Use ', '`', 'Text', '`', ' for labels.']), [
        ['Use'],
        <Object?>[],
        [' `Text'],
        <Object?>[],
        ['` for labels.'],
      ]);
    });

    test('drops an escape that is cut short in a healed string', () {
      final List<List<Object?>> steps = stream(
        [
          '<a2ui-json>[{"version": "v0.9", "updateComponents": {"surfaceId": '
              r'"s", "components": [{"id": "root", "component": "Text", '
              r'"text": "Tab\',
          r't\u00',
          r'e9"}]}}]</a2ui-json>',
        ],
        progressiveKeys: {'text'},
        onCanvas: true,
      );
      String textOf(List<Object?> step) =>
          (((((step.single! as List).single! as Map)['updateComponents']!
                              as Map)['components']!
                          as List)
                      .single
                  as Map)['text']!
              as String;
      expect(textOf(steps[0]), 'Tab');
      expect(textOf(steps[1]), 'Tab\t');
      expect(textOf(steps[2]), 'Tab\té');
    });

    const partialText =
        '<a2ui-json>[{"version": "v0.9", "updateComponents": {"surfaceId": '
        '"s", "components": [{"id": "root", "component": "Text", "text": "Hel';

    test('heals a component while it arrives by default, as v0.9 does', () {
      expect(
        stream(
          [partialText, 'lo"}]}}]</a2ui-json>'],
          progressiveKeys: {'text'},
          onCanvas: true,
        ),
        [
          [
            [
              jsonDecode(
                update('s', [
                  {'id': 'root', 'component': 'Text', 'text': 'Hel'},
                ]),
              ),
            ],
          ],
          [
            [
              jsonDecode(
                update('s', [
                  {'id': 'root', 'component': 'Text', 'text': 'Hello'},
                ]),
              ),
            ],
          ],
        ],
      );
    });

    test('reports an error in a component that kept growing at its index', () {
      expect(
        () => stream(
          [
            '<a2ui-json>[{"version": "v0.9", "updateComponents": {"surfaceId": '
                '"s", "components": [{"id": "root", "component": "Text", '
                '"text": "Hi"}, {"id": "a", "component": "Text", "text": "Hel',
            'lo", "extra": 1}]}}]</a2ui-json>',
          ],
          progressiveKeys: {'text'},
          onCanvas: true,
        ),
        throwsA(
          isA<A2uiValidationError>()
              .having((e) => e.path, 'path', '/components/1/extra')
              .having((e) => e.errors.single.path, 'detail', '/extra'),
        ),
      );
    });

    test('holds a component back until it closes when buffering', () {
      expect(
        stream(
          [partialText, 'lo"}', ']}}]</a2ui-json>'],
          progressiveKeys: {'text'},
          bufferIncompleteComponents: true,
          onCanvas: true,
        ),
        [
          <Object?>[],
          [
            [
              jsonDecode(
                update('s', [
                  {'id': 'root', 'component': 'Text', 'text': 'Hello'},
                ]),
              ),
            ],
          ],
          <Object?>[],
        ],
      );
    });

    test('drops only the component cut in its id when buffering', () {
      expect(
        stream(
          [
            '<a2ui-json>[{"version": "v0.9", "updateComponents": {"surfaceId": '
                '"s", "components": [{"id": "root", "component": "Text", '
                '"text": "A"}, {"id": "ro',
          ],
          bufferIncompleteComponents: true,
          onCanvas: true,
        ),
        [
          [
            [
              jsonDecode(
                update('s', [
                  {'id': 'root', 'component': 'Text', 'text': 'A'},
                ]),
              ),
            ],
          ],
        ],
      );
    });

    test('still heals a data model when buffering components', () {
      expect(
        stream(
          [
            '<a2ui-json>[{"version": "v0.9", "updateDataModel": {"surfaceId": '
                '"s", "value": {"greeting": "Hel',
          ],
          progressiveKeys: {'greeting'},
          bufferIncompleteComponents: true,
          onCanvas: true,
        ),
        [
          [
            [
              {
                'version': 'v0.9',
                'updateDataModel': {
                  'surfaceId': 's',
                  'value': {'greeting': 'Hel'},
                },
              },
            ],
          ],
        ],
      );
    });

    test('holds back a growing data model once its value nests too deep', () {
      final DirectJsonResponseStream reader = parser().openStream();
      expect(
        reader.feed(
          '<a2ui-json>[${create('s')}, {"version": "v0.9", "updateDataModel": '
          '{"surfaceId": "s", "value": {"a": [1, ',
        ),
        isNotEmpty,
      );
      expect(reader.feed('[' * 60), isEmpty);
      expect(
        () => reader.feed('${']' * 61}}}}]</a2ui-json>'),
        throwsError<A2uiRecursionError>(),
      );
    });

    test('checks a later message against the value a data model closed '
        'with', () {
      final DirectJsonResponseStream reader = parser().openStream();
      expect(
        reader.feed(
          '<a2ui-json>[${create('s')}, {"version": "v0.9", "updateDataModel": '
          '{"surfaceId": "s", "path": "/items", "value": [',
        ),
        isNotEmpty,
      );
      expect(reader.feed('1, 2]}}, '), isNotEmpty);
      // The first item is a number, which has no property to set.
      expect(
        reader.feed(
          '{"version": "v0.9", "updateDataModel": {"surfaceId": "s", '
          '"path": "/items/0/name", "value": "x"}}',
        ),
        isEmpty,
      );
      // The state reports the core's data error as a validation error.
      expect(
        () => reader.feed(']</a2ui-json>'),
        throwsA(
          isA<A2uiValidationError>().having(
            (e) => e.cause,
            'cause',
            isA<A2uiDataError>(),
          ),
        ),
      );
    });

    test('reads a block wrapped in a markdown fence', () {
      expect(
        stream(['<a2ui-json>\n``', '`json\n[${create('s')}]\n```</a2ui-json>']),
        [
          <Object?>[],
          [
            [created('s')],
          ],
        ],
      );
    });

    test('reads a fenced block streamed a character at a time', () {
      final response =
          '<a2ui-json>\n```json\n[${create('s')}, '
          '${update('s', [
            {'id': 'root', 'component': 'Text', 'text': 'Hi'},
          ])}]\n```\n</a2ui-json>';
      expect(
        [for (final List<Object?> step in stream(response.split(''))) ...step],
        [
          [created('s')],
          [
            jsonDecode(
              update('s', [
                {'id': 'root', 'component': 'Text', 'text': 'Hi'},
              ]),
            ),
          ],
        ],
      );
    });

    test('checks a streamed component against the catalog its surface '
        'names', () {
      final List<List<Object?>> steps = stream([
        '<a2ui-json>[${create('g', custom.id)}, ',
        update('g', [
          {'id': 'root', 'component': 'Gauge', 'value': 0.5},
        ]),
      ]);
      expect(steps[0], hasLength(1));
      expect(steps[1], hasLength(1));
    });

    test('streams an Express payload as text', () {
      final DirectJsonResponseStream reader = parser().openStream();
      expect(reader.feed('Here <a2ui'), [
        isA<TextPart>().having((p) => p.text, 'text', 'Here'),
      ]);
      expect(reader.feed('>root = Text("x")</a2ui>'), [
        isA<TextPart>().having(
          (p) => p.text,
          'text',
          ' <a2ui>root = Text("x")</a2ui>',
        ),
      ]);
    });

    test('emits nothing for a number out of range until the block closes '
        'with a parse error', () {
      final DirectJsonResponseStream reader = parser().openStream();
      expect(
        reader.feed(
          '<a2ui-json>[${create('s')}, {"version": "v0.9", '
          '"updateDataModel": {"surfaceId": "s", "path": "/x", "value": 1e400',
        ),
        [isA<A2uiPart>()],
      );
      expect(reader.feed('}}'), isEmpty);
      expect(() => reader.feed(']</a2ui-json>'), throwsError<A2uiParseError>());
    });

    test('rejects catalogs of different versions when it opens', () {
      final mixed = DirectJsonParser([basic, v1_0Catalog]);
      for (final wrapped in [true, false]) {
        expect(
          () => mixed.openStream(wrapped: wrapped),
          throwsError<A2uiCatalogError>(),
          reason: 'wrapped: $wrapped',
        );
      }
    });

    test('emits the text it held back as a possible tag when it closes', () {
      final DirectJsonResponseStream reader = parser().openStream();
      expect(reader.feed('Use <a2ui'), [
        isA<TextPart>().having((p) => p.text, 'text', 'Use'),
      ]);
      expect(reader.close(), [
        isA<TextPart>().having((p) => p.text, 'text', ' <a2ui'),
      ]);
    });

    test('throws a parse error when it closes inside a block', () {
      final DirectJsonResponseStream reader = parser().openStream();
      reader.feed('<a2ui-json>[${create('s')}');
      expect(reader.close, throwsError<A2uiParseError>());
    });

    test('checks the tree of an unwrapped stream when it closes', () {
      final DirectJsonResponseStream reader = parser().openStream(
        wrapped: false,
      );
      reader.feed(
        '[${create('s')}, ${update('s', [
          {'id': 'root', 'component': 'Text', 'text': 'Hi'},
          {'id': 'orphan', 'component': 'Text', 'text': 'Hi'},
        ])}]',
      );
      expect(reader.close, throwsError<A2uiIntegrityError>());
    });

    test('ends when a chunk is rejected', () {
      final DirectJsonResponseStream reader = parser().openStream();
      expect(
        () => reader.feed('<a2ui-json>[${create('s')}, {]</a2ui-json>'),
        throwsError<A2uiParseError>(),
      );
      expect(() => reader.feed('more'), throwsStateError);
      expect(reader.close(), isEmpty);
    });

    test('applies what it emits to the state it is given', () {
      final state = RendererState([basic, custom]);
      final DirectJsonResponseStream reader = parser().openStream(state: state);
      reader.feed(
        '<a2ui-json>[${create('s')}, ${update('s', [
          {'id': 'root', 'component': 'Text', 'text': 'Hi'},
        ])}]</a2ui-json>',
      );
      reader.close();
      expect(reader.state, same(state));
      expect(state.getSurface('s')!.componentsModel.keys, ['root']);
    });

    test('passes on an error of a custom state that it cannot correct', () {
      for (final A2uiValidationError error in [
        A2uiValidationError('no', path: '/surfaceId'),
        _CustomError('no', path: '/components/0/text'),
      ]) {
        final state = _RejectingState([basic, custom], error)
          ..apply(parser().compile(create('s')));
        final DirectJsonResponseStream reader = parser().openStream(
          state: state,
        );
        reader.feed(
          '<a2ui-json>[{"version": "v0.9", "updateComponents": {"surfaceId": '
          '"s", "components": [{"id": "root", "component": "Text", '
          '"text": "Hi"}, ',
        );
        expect(
          () => reader.feed(
            '{"id": "a", "component": "Text", "text": "A"}]}}]</a2ui-json>',
          ),
          throwsA(same(error)),
        );
      }
    });

    test('lets one parser read several responses', () {
      final InferenceFormat format = const DirectJsonFormatFactory()
          .createFormat([basic]);
      final Parser shared = format.createParser();
      expect(shared.supportsStreaming, isTrue);
      shared.openStream().feed('<a2ui-json>[');
      expect(shared.openStream().feed('Hello'), [isA<TextPart>()]);
    });

    test('passes bufferIncompleteComponents from the factory to parsers', () {
      final Parser buffering = const DirectJsonFormatFactory(
        progressiveKeys: {'text'},
        bufferIncompleteComponents: true,
      ).createFormat([basic]).createParser();
      expect(buffering.openStream(state: canvas()).feed(partialText), isEmpty);
      final Parser healing = const DirectJsonFormatFactory(
        progressiveKeys: {'text'},
      ).createFormat([basic]).createParser();
      expect(healing.openStream(state: canvas()).feed(partialText), [
        isA<A2uiPart>(),
      ]);
    });
  });

  group('promptSnippet', () {
    String snippet({
      List<CatalogApi>? catalogs,
      List<String>? allowedMessages,
      List<List<AgentToRendererMessage>> examples = const [],
    }) =>
        DirectJsonFormatFactory(allowedMessages: allowedMessages)
            .createFormat(catalogs ?? [basic], examples: examples)
            .promptGenerator
            .generate();

    test('embeds the published v0.9 message schema', () {
      final Object? published = jsonDecode(
        File('../../specification/v0_9/json/server_to_client.json')
            .readAsStringSync(),
      );
      expect(snippet(), contains(jsonEncode(published)));
    });

    test('gives a v0.9.1 catalog the v0.9.1 message schema', () {
      final String text = snippet(
        catalogs: [
          Catalog.fromJson({
            'catalogId': 'https://example.com/v0_9_1.json',
            'protocolVersion': '0.9.1',
            'components': <String, Object?>{},
          }),
        ],
      );
      expect(
        text,
        contains(
          '"\$id":"https://a2ui.org/specification/v0_9_1/server_to_client.json"',
        ),
      );
      expect(text, contains('"version":{"enum":["v0.9","v0.9.1"]}'));
    });

    // v1.0 validators require UAX 31 component IDs; earlier versions allow
    // hyphens, so only v1.0 prompts state the rule.
    for (final (String version, bool hasRule) in [
      ('0.9', false),
      ('0.9.1', false),
      ('1.0', true),
    ]) {
      test('states the component ID rule only from v1.0 ($version)', () {
        final String text = snippet(
          catalogs: [
            Catalog.fromJson({
              'catalogId': 'https://example.com/v$version.json',
              'protocolVersion': version,
              'components': <String, Object?>{},
            }),
          ],
        );
        expect(
          text.contains('- Component IDs MUST be identifiers made of letters'),
          hasRule,
        );
      });
    }

    test('embeds the common types and the catalog', () {
      final String text = snippet();
      expect(
        text,
        contains(
          '### Common Types Schema:\n'
          '{"\$schema":"https://json-schema.org/draft/2020-12/schema",'
          '"\$id":"https://a2ui.org/specification/v0_9/common_types.json"',
        ),
      );
      expect(text, contains(jsonEncode(basic.toJson())));
      expect(text, contains('"version":{"const":"v0.9"}'));
    });

    test('prunes the message schema to the allowed messages', () {
      final String text = snippet(allowedMessages: ['updateDataModel']);
      expect(
        text,
        contains('"oneOf":[{"\$ref":"#/\$defs/UpdateDataModelMessage"}]'),
      );
      for (final pruned in [
        'CreateSurfaceMessage',
        'UpdateComponentsMessage',
        'DeleteSurfaceMessage',
      ]) {
        expect(text, isNot(contains(pruned)));
      }
    });

    test('rejects an allowlist naming no v0.9 message', () {
      expect(
        () => snippet(allowedMessages: ['callFunction']),
        throwsA(isA<ArgumentError>()),
      );
    });

    test('rejects v1.0 helper definitions in the allowlist', () {
      final CatalogApi v10 = Catalog.fromJson(
        jsonDecode(
          File(
            '../../conformance/test_data/catalogs/simplified_catalog_v1_0.json',
          ).readAsStringSync(),
        ) as Map<String, Object?>,
      );
      for (final helper in ['Component', 'ComponentsList', 'component']) {
        expect(
          () => snippet(catalogs: [v10], allowedMessages: [helper]),
          throwsA(isA<ArgumentError>()),
          reason: '$helper is not a message',
        );
      }
      final String text = snippet(
        catalogs: [v10],
        allowedMessages: ['updateComponents'],
      );
      expect(
        text,
        contains('"oneOf":[{"\$ref":"#/\$defs/UpdateComponentsMessage"}]'),
      );
      expect(text, contains('"ComponentsList"'));
    });

    test('shows each example as a payload the parser reads back', () {
      final List<AgentToRendererMessage> example = parser().compile(
        '[${create('greeting')}, ${update('greeting', [
          {'id': 'root', 'component': 'Text', 'text': 'Hi'},
        ])}]',
      );
      final String text = snippet(examples: [example]);
      final List<ResponsePart> parts = parser().parseResponse(
        text.substring(text.indexOf('### Examples:')),
      );
      expect(
        parts.whereType<A2uiPart>().single.a2ui.map((m) => m.toJson()),
        example.map((m) => m.toJson()),
      );
    });
  });

  group('A2uiRequestProcessor', () {
    test('parses direct JSON when configured with DirectJsonFormatFactory', () {
      final processor = A2uiRequestProcessor(
        activeCatalogs: [basic],
        formatFactory: const DirectJsonFormatFactory(),
      );
      expect(processor.promptSnippet, contains('<a2ui-json>'));
      final List<ResponsePart> parts = processor.parseResponse(
        'Here:<a2ui-json>[${create('s')}, ${update('s', [
          {'id': 'root', 'component': 'Text', 'text': 'Hi'},
        ])}]</a2ui-json>',
      );
      expect(parts.first, isA<TextPart>());
      expect((parts.last as A2uiPart).a2ui, hasLength(2));
    });

    test('rejects a response the renderer would reject', () {
      final processor = A2uiRequestProcessor(
        activeCatalogs: [basic],
        formatFactory: const DirectJsonFormatFactory(),
      );
      expect(
        () => processor.parseResponse(
          '<a2ui-json>[${create('s')}, ${update('s', [
            {'id': 'root', 'component': 'Text', 'text': 'Hi'},
            {'id': 'orphan', 'component': 'Text', 'text': 'Hi'},
          ])}]</a2ui-json>',
        ),
        throwsError<A2uiIntegrityError>(),
      );
    });
  });
}

/// A state that throws [error] for an update with a component `a`.
class _RejectingState extends RendererState {
  _RejectingState(super.catalogs, this.error);

  final A2uiValidationError error;

  @override
  List<String> apply(Iterable<AgentToRendererMessage> messages) {
    for (final UpdateComponentsMessage message
        in messages.whereType<UpdateComponentsMessage>()) {
      if (message.components.any((c) => c['id'] == 'a')) throw error;
    }
    return super.apply(messages);
  }
}

class _CustomError extends A2uiValidationError {
  _CustomError(super.message, {super.path});
}
