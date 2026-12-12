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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:a2ui_flutter/basic_catalog.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:material_ui/material_ui.dart';
import 'package:video_player/video_player.dart';

import 'support/fake_video_player_platform.dart';
import 'support/image_server.dart';
import 'support/surface_harness.dart';

/// A v1.0 `createSurface` message on the basic catalog that carries
/// [components] and [dataModel].
Map<String, Object?> _createSurface(
  List<Map<String, Object?>> components, {
  Map<String, Object?>? dataModel,
}) => {
  'version': '1.0',
  'createSurface': {
    'surfaceId': testSurfaceId,
    'catalogId': BasicCatalog.v1_0Id,
    'components': components,
    'dataModel': ?dataModel,
  },
};

/// A v1.0 `updateComponents` message carrying [components].
Map<String, Object?> _updateComponents(
  List<Map<String, Object?>> components,
) => {
  'version': '1.0',
  'updateComponents': {'surfaceId': testSurfaceId, 'components': components},
};

/// Renders [components] on a v1.0 surface of [catalog], the v1.0 basic
/// catalog unless given another.
Future<SurfaceHarness> _pump(
  WidgetTester tester,
  List<Map<String, Object?>> components, {
  Map<String, Object?>? dataModel,
  CatalogImplementation? catalog,
  ValidationConfig? validationConfig = ValidationConfig.strict,
  A2uiFallbacks? fallbacks,
}) => pumpSurface(
  tester,
  [_createSurface(components, dataModel: dataModel)],
  catalog: catalog ?? basicCatalog(),
  validationConfig: validationConfig,
  fallbacks: fallbacks,
);

Map<String, Object?> _bind(String path) => {'@path': path};

void main() {
  testWidgets('renders a createSurface carrying its components and data', (
    tester,
  ) async {
    final SurfaceHarness harness = await _pump(
      tester,
      [
        {
          'id': 'root',
          'component': 'Text',
          'text': {
            '@call': 'formatString',
            'args': {'value': r'Hello, ${/name}'},
          },
        },
      ],
      dataModel: {'name': 'Ada'},
    );

    expect(find.text('Hello, Ada'), findsOneWidget);
    expect(harness.errors, isEmpty);
  });

  testWidgets('shows fallbacks in the basic containers, a slot each', (
    tester,
  ) async {
    await _pump(
      tester,
      [
        {
          'id': 'root',
          'component': 'Column',
          'children': ['a', 'late', 'card', 'b'],
        },
        {'id': 'a', 'component': 'Text', 'text': 'A'},
        {'id': 'card', 'component': 'Card', 'child': 'weird'},
        {'id': 'weird', 'component': 'StarRating'},
        {'id': 'b', 'component': 'Text', 'text': 'B'},
      ],
      validationConfig: const ValidationConfig(
        allowDanglingReferences: true,
        allowUnknownElements: true,
      ),
      fallbacks: A2uiFallbacks(
        pending: (context, info) =>
            Text('pending ${info.componentId} in ${info.parentComponentType}'),
        error: (context, info) => Text(
          '${info.error.type} ${info.error.componentType} in '
          '${info.parentComponentType}',
        ),
      ),
    );

    expect(find.text('pending late in Column'), findsOneWidget);
    expect(find.text('unknown-type StarRating in Card'), findsOneWidget);
    expect(
      tester.getTopLeft(find.text('pending late in Column')).dy,
      tester.getBottomLeft(find.text('A')).dy + 8,
    );
  });

  testWidgets('shows each template item its @index', (tester) async {
    await _pump(
      tester,
      [
        {
          'id': 'root',
          'component': 'List',
          'children': {'componentId': 'item', 'path': '/items'},
        },
        {
          'id': 'item',
          'component': 'Text',
          'text': {
            '@call': '@index',
            'args': {'offset': 1},
          },
        },
      ],
      dataModel: {
        'items': ['a', 'b'],
      },
    );

    expect(find.text('1'), findsOneWidget);
    expect(find.text('2'), findsOneWidget);
  });

  group('user activation', () {
    testWidgets('runs openUrl from a tap', (tester) async {
      final opened = <Uri>[];
      final SurfaceHarness harness = await _pump(tester, [
        {
          'id': 'root',
          'component': 'Button',
          'child': 'label',
          'action': {
            'functionCall': {
              '@call': 'openUrl',
              'args': {'url': 'https://example.com/docs'},
            },
          },
        },
        {'id': 'label', 'component': 'Text', 'text': 'Docs'},
      ], catalog: basicCatalog(openUrl: opened.add));

      await tester.tap(find.text('Docs'));
      await tester.pump();

      expect(opened, [Uri.parse('https://example.com/docs')]);
      expect(harness.actions, isEmpty);
      expect(harness.errors, isEmpty);
    });

    testWidgets('refuses openUrl bound to a property', (tester) async {
      final opened = <Uri>[];
      final SurfaceHarness harness = await _pump(tester, [
        {
          'id': 'root',
          'component': 'Text',
          'text': {
            '@call': 'openUrl',
            'args': {'url': 'https://example.com/docs'},
          },
        },
      ], catalog: basicCatalog(openUrl: opened.add));

      expect(opened, isEmpty);
      expect(harness.errorCodes, ['EXPRESSION_ERROR']);
    });
  });

  group('checks', () {
    List<Map<String, Object?>> form(Object? condition) => [
      {
        'id': 'root',
        'component': 'Column',
        'children': ['name', 'send'],
      },
      {
        'id': 'name',
        'component': 'TextField',
        'label': 'Name',
        'value': _bind('/name'),
        'checks': [
          {'condition': condition, 'message': 'Name is required.'},
        ],
      },
      {
        'id': 'send',
        'component': 'Button',
        'child': 'sendLabel',
        'action': {
          'event': {'name': 'send'},
        },
        'checks': [
          {'condition': condition, 'message': 'Name is required.'},
        ],
      },
      {'id': 'sendLabel', 'component': 'Text', 'text': 'Send'},
    ];

    bool sendEnabled(WidgetTester tester) =>
        tester.widget<OutlinedButton>(find.byType(OutlinedButton)).enabled;

    InputDecoration decoration(WidgetTester tester) =>
        tester.widget<TextField>(find.byType(TextField)).decoration!;

    testWidgets('a failing rule disables the button and shows an error', (
      tester,
    ) async {
      final SurfaceHarness harness = await _pump(
        tester,
        form({
          '@call': 'required',
          'args': {'value': _bind('/name')},
        }),
        dataModel: {'name': ''},
      );

      expect(sendEnabled(tester), isFalse);
      expect(decoration(tester).errorText, isNotNull);

      await tester.enterText(find.byType(TextField), 'Ada');
      await tester.pump();

      expect(harness.data('/name'), 'Ada');
      expect(sendEnabled(tester), isTrue);
      expect(decoration(tester).errorText, isNull);
    });

    testWidgets('a warning result leaves the button enabled and shows a hint', (
      tester,
    ) async {
      await _pump(
        tester,
        form(_bind('/check')),
        dataModel: {
          'name': 'Al',
          'check': {
            'valid': false,
            'severity': 'warning',
            'message': 'Short names are often typos.',
          },
        },
      );

      expect(sendEnabled(tester), isTrue);
      expect(decoration(tester).helperText, 'Short names are often typos.');
      expect(decoration(tester).errorText, isNull);
      expect(find.byType(Tooltip), findsNothing);
    });

    testWidgets('the other inputs show an info result as a hint, and an '
        'error in its place', (tester) async {
      final List<Map<String, Object?>> checks = [
        {'condition': _bind('/error'), 'message': 'Fix this.'},
        {'condition': _bind('/warning')},
      ];
      final SurfaceHarness harness = await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Column',
            'children': ['check', 'slider', 'picker', 'date'],
          },
          {
            'id': 'check',
            'component': 'CheckBox',
            'label': 'Subscribe',
            'value': _bind('/subscribe'),
            'checks': checks,
          },
          {
            'id': 'slider',
            'component': 'Slider',
            'value': _bind('/volume'),
            'max': 10,
            'checks': checks,
          },
          {
            'id': 'picker',
            'component': 'ChoicePicker',
            'options': [
              {'label': 'Red', 'value': 'red'},
            ],
            'value': _bind('/colors'),
            'checks': checks,
          },
          {
            'id': 'date',
            'component': 'DateTimeInput',
            'value': _bind('/date'),
            'checks': checks,
          },
        ],
        dataModel: {
          'subscribe': false,
          'volume': 3,
          'colors': <String>[],
          'date': '',
          'error': true,
          'warning': {
            'valid': false,
            'severity': 'info',
            'message': 'Check this.',
          },
        },
      );

      expect(find.text('Check this.'), findsNWidgets(4));
      expect(find.text('Fix this.'), findsNothing);

      harness.surface().dataModel.set('/error', false);
      // DateTimeInput's field fades its hint out.
      await tester.pumpAndSettle();

      expect(find.text('Fix this.'), findsNWidgets(4));
      expect(find.text('Check this.'), findsNothing);
    });

    testWidgets('a false boolean result acts as an error', (tester) async {
      await _pump(
        tester,
        form(_bind('/ok')),
        dataModel: {'name': '', 'ok': false},
      );

      expect(sendEnabled(tester), isFalse);
      expect(decoration(tester).errorText, 'Name is required.');
      expect(decoration(tester).helperText, isNull);
    });
  });

  group('accessibility', () {
    testWidgets('marks a polite or assertive component as a live region', (
      tester,
    ) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pump(tester, [
        {
          'id': 'root',
          'component': 'Column',
          'children': ['polite', 'assertive', 'off'],
        },
        {
          'id': 'assertive',
          'component': 'Text',
          'text': 'Offline',
          'accessibility': {'label': 'Status', 'live': 'assertive'},
        },
        {
          'id': 'polite',
          'component': 'Text',
          'text': '3 new',
          'accessibility': {'label': 'Unread', 'live': 'polite'},
        },
        {
          'id': 'off',
          'component': 'Text',
          'text': 'Archive',
          'accessibility': {'label': 'Old', 'live': 'off'},
        },
      ]);

      expect(
        tester.getSemantics(find.bySemanticsLabel(RegExp('^Unread'))),
        isSemantics(isLiveRegion: true),
      );
      expect(
        tester.getSemantics(find.bySemanticsLabel(RegExp('^Status'))),
        isSemantics(isLiveRegion: true),
      );
      expect(
        tester.getSemantics(find.bySemanticsLabel(RegExp('^Old'))),
        isSemantics(isLiveRegion: false),
      );
      semantics.dispose();
    });

    testWidgets('hides a component while its bound hidden is true', (
      tester,
    ) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      final SurfaceHarness harness = await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Text',
            'text': 'Secret',
            'accessibility': {'hidden': _bind('/hidden')},
          },
        ],
        dataModel: {'hidden': true},
      );

      expect(find.text('Secret'), findsOneWidget);
      expect(find.bySemanticsLabel('Secret'), findsNothing);

      harness.surface().dataModel.set('/hidden', false);
      await tester.pump();

      expect(find.bySemanticsLabel('Secret'), findsOneWidget);
      semantics.dispose();
    });

    testWidgets('reads a hidden that is a validation result by its validity', (
      tester,
    ) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pump(tester, [
        {
          'id': 'root',
          'component': 'Text',
          'text': 'Secret',
          'accessibility': {
            'hidden': {
              '@call': 'required',
              'args': {'value': 'x'},
            },
          },
        },
      ]);

      expect(find.text('Secret'), findsOneWidget);
      expect(find.bySemanticsLabel('Secret'), findsNothing);
      semantics.dispose();
    });

    testWidgets(
      'ignores a custom object-valued accessibility property on a v1.0 '
      'component when @accessibility is omitted',
      (tester) async {
        const customCatalogId = 'https://example.com/custom-a11y.json';
        Map<Object?, Object?>? seenAccessibility;
        final CatalogImplementation customCatalog = CatalogImplementation(
          id: customCatalogId,
          protocolVersion: A2uiProtocolVersion.v1_0,
          components: [
            ComponentImplementation(
              name: 'CustomVenue',
              schema: Schema.object(
                properties: {
                  'accessibility': Schema.object(
                    properties: {
                      'label': CommonSchemasV1.dynamicString,
                      'description': Schema.string(),
                      'live': Schema.string(),
                      'hidden': Schema.boolean(),
                    },
                  ),
                },
              ),
              builder: (context, node, props, buildChild) {
                final Object? raw = props.value('accessibility');
                seenAccessibility = raw is Map
                    ? Map<Object?, Object?>.from(raw)
                    : null;
                final String? customLabel = raw is Map
                    ? ComponentProps.asString(raw['label'])
                    : null;
                return Text(customLabel ?? 'none');
              },
            ),
          ],
        );

        final SemanticsHandle semantics = tester.ensureSemantics();
        final SurfaceHarness harness = await pumpSurface(
          tester,
          [
            {
              'version': '1.0',
              'createSurface': {
                'surfaceId': testSurfaceId,
                'catalogId': customCatalogId,
                'dataModel': {'venueLabel': 'Step-free entrance'},
                'components': [
                  {
                    'id': 'root',
                    'component': 'CustomVenue',
                    'accessibility': {
                      'label': _bind('/venueLabel'),
                      'description': 'Ramp at main door',
                      'live': 'polite',
                      'hidden': true,
                    },
                  },
                ],
              },
            },
          ],
          catalog: customCatalog,
          validationConfig: ValidationConfig.strict,
        );

        expect(harness.errors, isEmpty);
        expect(seenAccessibility?['description'], 'Ramp at main door');
        // Because custom accessibility.hidden is not protocol @accessibility,
        // the component stays visible in the semantics tree with its label.
        expect(find.text('Step-free entrance'), findsOneWidget);
        expect(find.bySemanticsLabel('Step-free entrance'), findsOneWidget);
        expect(
          tester.getSemantics(find.bySemanticsLabel('Step-free entrance')),
          isSemantics(hint: '', isLiveRegion: false),
        );

        // When @accessibility is also provided, NodeView applies @accessibility
        // while keeping the custom accessibility map intact for the builder.
        harness.processor.processMessages([
          _updateComponents([
            {
              'id': 'root',
              'component': 'CustomVenue',
              'accessibility': {
                'label': _bind('/venueLabel'),
                'description': 'Ramp at main door',
                'live': 'assertive',
              },
              '@accessibility': {
                'label': 'Venue card',
                'description': 'Protocol description',
                'live': 'polite',
              },
            },
          ]),
        ]);
        await tester.pump();

        expect(seenAccessibility?['description'], 'Ramp at main door');
        expect(
          tester.getSemantics(find.bySemanticsLabel(RegExp('^Venue card'))),
          matchesSemantics(
            label: 'Venue card\nStep-free entrance',
            hint: 'Protocol description',
            isLiveRegion: true,
          ),
        );

        // Future 1.x surface versions (outside the closed enum) also keep
        // bare custom accessibility isolated from protocol semantics even when
        // no defaultCatalog is configured.
        final futureSurface = SurfaceModel<ComponentImplementation>(
          'future-v1-1',
          availableCatalogs: [customCatalog],
          protocolVersion: '1.1',
        );
        addTearDown(futureSurface.dispose);
        futureSurface.componentsModel.addComponent(
          ComponentModel('root', 'CustomVenue', {
            'accessibility': {
              'label': 'Future entrance',
              'description': 'Lift at east door',
              'live': 'polite',
              'hidden': true,
            },
          }, catalog: customCatalogId),
        );
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(body: A2uiSurface(surface: futureSurface)),
          ),
        );
        expect(find.bySemanticsLabel('Future entrance'), findsOneWidget);
        expect(
          tester.getSemantics(find.bySemanticsLabel('Future entrance')),
          isSemantics(hint: '', isLiveRegion: false),
        );
        semantics.dispose();
      },
    );
  });

  group('basic components', () {
    testWidgets('TextField does not check validationRegexp', (tester) async {
      await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'TextField',
            'label': 'Zip',
            'value': _bind('/zip'),
            'validationRegexp': '[0-9]{5}',
          },
        ],
        dataModel: {'zip': ''},
        validationConfig: null,
      );

      await tester.enterText(find.byType(TextField), 'abc');
      await tester.pump();

      expect(
        tester.widget<TextField>(find.byType(TextField)).decoration!.errorText,
        isNull,
      );
    });

    testWidgets('TextField shows its placeholder beside its label', (
      tester,
    ) async {
      await _pump(tester, [
        {
          'id': 'root',
          'component': 'TextField',
          'label': 'Zip',
          'value': {'@path': '/zip'},
          'placeholder': '94043',
        },
      ]);

      final AnimatedOpacity placeholder = tester.widget(
        find
            .ancestor(
              of: find.text('94043'),
              matching: find.byType(AnimatedOpacity),
            )
            .first,
      );
      expect(placeholder.opacity, 1);
    });

    testWidgets('Slider moves in its steps', (tester) async {
      final SurfaceHarness harness = await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Slider',
            'label': 'Volume',
            'value': _bind('/volume'),
            'min': 0,
            'max': 1,
            'steps': 10,
          },
        ],
        dataModel: {'volume': 0},
      );

      final Slider slider = tester.widget<Slider>(find.byType(Slider));
      expect(slider.divisions, 10);

      slider.onChanged!(0.31);
      expect(harness.data('/volume'), 0.3);
    });

    testWidgets('Slider reads values on its steps', (tester) async {
      final SemanticsHandle semantics = tester.ensureSemantics();
      await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Slider',
            'label': 'Volume',
            'value': _bind('/volume'),
            'min': 0,
            'max': 1,
            'steps': 10,
          },
        ],
        dataModel: {'volume': 0.7},
      );

      expect(
        tester.getSemantics(find.byType(Slider)),
        isSemantics(value: '0.7', increasedValue: '0.8', decreasedValue: '0.6'),
      );
      semantics.dispose();
    });

    testWidgets('Slider snaps to more than 1000 steps', (tester) async {
      final SurfaceHarness harness = await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Slider',
            'value': _bind('/volume'),
            'max': 1,
            'steps': 1001,
          },
        ],
        dataModel: {'volume': 0},
      );

      final Slider slider = tester.widget<Slider>(find.byType(Slider));
      expect(slider.divisions, 1001);

      slider.onChanged!(0.5);
      expect(harness.data('/volume'), 501 / 1001);
    });

    testWidgets('Icon follows a bound svgPath', (tester) async {
      final SurfaceHarness harness = await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Icon',
            'name': {'svgPath': _bind('/path')},
          },
        ],
        dataModel: {'path': 'M0 0h12v12H0z'},
      );

      expect(find.byType(Icon), findsNothing);

      harness.surface().dataModel.set('/path', 'not a path');
      await tester.pump();

      expect(find.byIcon(Icons.help_outline), findsOneWidget);
    });

    testWidgets('Video shows its poster until playback starts', (tester) async {
      final platform = FakeVideoPlayerPlatform()..install();
      const poster = 'https://example.com/poster.png';
      final Finder posterImage = find.byWidgetPredicate(
        (w) =>
            w is Image &&
            w.image is NetworkImage &&
            (w.image as NetworkImage).url == poster,
      );
      await withImageServer(ImageServer({}, fallback: widePng), () async {
        await _pump(tester, [
          {
            'id': 'root',
            'component': 'Video',
            'url': 'https://example.com/trailer.mp4',
            'posterUrl': poster,
          },
        ]);
        expect(posterImage, findsOneWidget);

        platform.initialize(0);
        await tester.pump();
        expect(posterImage, findsOneWidget);

        await tester.tap(find.byIcon(Icons.play_arrow));
        await tester.pump();
        expect(posterImage, findsNothing);
        expect(find.byType(VideoPlayer), findsOneWidget);

        // Paused at 0:00, the video has still been played.
        await tester.tap(find.byIcon(Icons.pause));
        await tester.pump();
        expect(posterImage, findsNothing);
        expect(find.byType(VideoPlayer), findsOneWidget);
      });
    });

    testWidgets('Video shows the video once ready when its poster fails to '
        'load', (tester) async {
      final platform = FakeVideoPlayerPlatform()..install();
      await withImageServer(ImageServer({}), () async {
        await _pump(tester, [
          {
            'id': 'root',
            'component': 'Video',
            'url': 'https://example.com/trailer.mp4',
            'posterUrl': 'https://example.com/missing.png',
          },
        ]);
        await settleImages(tester);
        expect(find.byType(VideoPlayer), findsNothing);

        platform.initialize(0);
        await tester.pump();

        expect(find.byType(VideoPlayer), findsOneWidget);
      });
    });

    testWidgets('Video drops its poster when the video fails', (tester) async {
      final platform = FakeVideoPlayerPlatform()..install();
      await withImageServer(ImageServer({}, fallback: widePng), () async {
        await _pump(tester, [
          {
            'id': 'root',
            'component': 'Video',
            'url': 'https://example.com/trailer.mp4',
            'posterUrl': 'https://example.com/poster.png',
          },
        ]);
        expect(find.byType(Image), findsOneWidget);

        platform.fail(0);
        await tester.pump();

        expect(find.byType(Image), findsNothing);
        expect(find.byIcon(Icons.videocam_off), findsOneWidget);
      });
    });
  });

  group('properties the agent got wrong', () {
    // A literal is checked against the component's schema while the message
    // is processed, so one of the wrong type is rejected before it reaches a
    // widget. What a bound path holds is not checked, so the values a widget
    // must survive arrive through bindings.

    // Replaces a rendered Text with the component and expects the update to be
    // rejected and reported, leaving the Text in place. The processor has no
    // validation config: the schema check does not depend on one.
    Future<void> expectRejected(
      WidgetTester tester,
      Map<String, Object?> component,
    ) async {
      final SurfaceHarness harness = await _pump(tester, [
        {'id': 'root', 'component': 'Text', 'text': 'Before'},
      ], validationConfig: null);

      expect(
        () => harness.process([
          _updateComponents([
            {'id': 'root', ...component},
          ]),
        ]),
        throwsA(isA<A2uiValidationError>()),
      );
      await tester.pump();

      expect(tester.takeException(), isNull);
      expect(find.text('Before'), findsOneWidget);
      expect(harness.errorCodes, ['VALIDATION_FAILED']);
    }

    Slider slider(WidgetTester tester) =>
        tester.widget<Slider>(find.byType(Slider));

    testWidgets('Slider shows a value above max at max', (tester) async {
      await _pump(tester, [
        {'id': 'root', 'component': 'Slider', 'value': 42, 'min': 0, 'max': 10},
      ]);

      expect(tester.takeException(), isNull);
      expect(slider(tester).max, 10);
      expect(slider(tester).value, 10);
    });

    testWidgets('Slider shows a max below min as an empty range', (
      tester,
    ) async {
      await _pump(tester, [
        {'id': 'root', 'component': 'Slider', 'value': 0, 'min': 0, 'max': -1},
      ]);

      expect(tester.takeException(), isNull);
      expect(slider(tester).min, 0);
      expect(slider(tester).max, 0);
      expect(slider(tester).value, 0);
    });

    for (final (String name, Object? value) in [
      ('a string', 'ten'),
      ('a list', <Object?>[]),
    ]) {
      testWidgets('Slider starts at min when the bound value is $name', (
        tester,
      ) async {
        await _pump(
          tester,
          [
            {
              'id': 'root',
              'component': 'Slider',
              'min': 2,
              'max': 8,
              'value': _bind('/volume'),
            },
          ],
          dataModel: {'volume': value},
        );

        expect(tester.takeException(), isNull);
        expect(slider(tester).value, 2);
      });
    }

    Future<void> pumpTextField(WidgetTester tester, Object? value) => _pump(
      tester,
      [
        {
          'id': 'root',
          'component': 'TextField',
          'label': 'Name',
          'value': _bind('/name'),
        },
      ],
      dataModel: {'name': value},
    );

    String fieldText(WidgetTester tester) =>
        tester.widget<TextField>(find.byType(TextField)).controller!.text;

    testWidgets('TextField is empty when the bound value is a list', (
      tester,
    ) async {
      await pumpTextField(tester, <Object?>[]);

      expect(tester.takeException(), isNull);
      expect(fieldText(tester), isEmpty);
    });

    testWidgets('TextField shows a bound number as text', (tester) async {
      await pumpTextField(tester, 42);

      expect(tester.takeException(), isNull);
      expect(fieldText(tester), '42');
    });

    Future<void> pumpDateTimeInput(WidgetTester tester, Object? value) => _pump(
      tester,
      [
        {'id': 'root', 'component': 'DateTimeInput', 'value': _bind('/date')},
      ],
      dataModel: {'date': value},
    );

    testWidgets('DateTimeInput is empty when the bound value is a list', (
      tester,
    ) async {
      await pumpDateTimeInput(tester, <Object?>[]);

      expect(tester.takeException(), isNull);
      expect(
        tester.widget<InputDecorator>(find.byType(InputDecorator)).isEmpty,
        isTrue,
      );
    });

    testWidgets('DateTimeInput renders a bound number', (tester) async {
      await pumpDateTimeInput(tester, 42);

      expect(tester.takeException(), isNull);
      expect(find.byType(InputDecorator), findsOneWidget);
    });

    testWidgets('Tabs shows an empty title when the bound title is a list', (
      tester,
    ) async {
      await _pump(
        tester,
        [
          {
            'id': 'root',
            'component': 'Tabs',
            'tabs': [
              {'title': _bind('/title'), 'child': 'inbox'},
            ],
          },
          {'id': 'inbox', 'component': 'Text', 'text': 'Inbox'},
        ],
        dataModel: {'title': <Object?>[]},
      );

      expect(tester.takeException(), isNull);
      expect(tester.widget<Tab>(find.byType(Tab)).text, isEmpty);
      expect(find.text('Inbox'), findsOneWidget);
    });

    for (final (String type, String name, Map<String, Object?> props) in [
      ('Slider', 'a max that is a string', {'value': 0.5, 'max': 'ten'}),
      ('Slider', 'a max that is a list', {'value': 0.5, 'max': <Object?>[]}),
      ('Slider', 'a max bound to a path', {'value': 0.5, 'max': _bind('/max')}),
      (
        'Slider',
        'checks that are a string',
        {'value': 0.5, 'max': 1, 'checks': 'required'},
      ),
      (
        'TextField',
        'a variant that is a list',
        {'label': 'Name', 'value': '', 'variant': <Object?>[]},
      ),
      (
        'TextField',
        'a variant that is a number',
        {'label': 'Name', 'value': '', 'variant': 42},
      ),
      ('DateTimeInput', 'a value that is a number', {'value': 42}),
      ('DateTimeInput', 'a value that is a list', {'value': <Object?>[]}),
      (
        'DateTimeInput',
        'an enableDate that is a string',
        {'value': '2026-01-15', 'enableDate': 'yes'},
      ),
      ('Tabs', 'tabs that are a string', {'tabs': 'one'}),
      ('Tabs', 'tabs that are a number', {'tabs': 7}),
      ('Tabs', 'a payload without tabs', {}),
      ('Tabs', 'an empty list of tabs', {'tabs': <Object?>[]}),
      (
        'Tabs',
        'a tab that names no child',
        {
          'tabs': [
            {'title': 'One'},
          ],
        },
      ),
      (
        'Tabs',
        'a tab that is not an object',
        {
          'tabs': [
            {'title': 'First', 'child': 'first'},
            42,
            {'title': 'Third', 'child': 'third'},
          ],
        },
      ),
    ]) {
      testWidgets('$type rejects $name before it renders', (tester) async {
        await expectRejected(tester, {'component': type, ...props});
      });
    }
  });
}
