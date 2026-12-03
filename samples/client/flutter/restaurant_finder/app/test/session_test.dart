// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_flutter/a2ui_flutter.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:restaurant_finder_client/main.dart';

const String _v09CatalogId =
    'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json';

class _FakeConnector implements A2uiAgentConnector {
  _FakeConnector(this._responses);

  final List<List<AgentToRendererMessage>> _responses;
  final List<String> sentTexts = [];
  final List<Map<String, Object?>> sentPayloads = [];
  int _index = 0;

  @override
  Uri get url => Uri.parse('http://localhost:10002');

  @override
  Duration get streamTimeout => const Duration(seconds: 60);

  @override
  Stream<AgentToRendererMessage> sendText(
    String text, {
    Map<String, Object?>? clientCapabilities,
  }) {
    sentTexts.add(text);
    return _nextResponse();
  }

  @override
  Stream<AgentToRendererMessage> sendData(
    Map<String, Object?> data, {
    Map<String, Object?>? clientCapabilities,
  }) {
    sentPayloads.add(data);
    return _nextResponse();
  }

  Stream<AgentToRendererMessage> _nextResponse() async* {
    final List<AgentToRendererMessage> batch = _responses[_index++];
    for (final message in batch) {
      yield message;
    }
  }
}

List<AgentToRendererMessage> _surfaceMessages({
  required String surfaceId,
  required String heading,
  String? buttonLabel,
  String? actionName,
}) {
  final components = <Map<String, Object?>>[
    {
      'id': 'root',
      'component': 'Column',
      'children': [
        'heading',
        if (buttonLabel != null && actionName != null) 'action-btn',
      ],
    },
    {'id': 'heading', 'component': 'Text', 'text': heading},
    if (buttonLabel != null && actionName != null) ...[
      {'id': 'action-label', 'component': 'Text', 'text': buttonLabel},
      {
        'id': 'action-btn',
        'component': 'Button',
        'child': 'action-label',
        'action': {
          'event': {'name': actionName},
        },
      },
    ],
  ];

  return [
    AgentToRendererMessage.fromJson({
      'version': 'v0.9',
      'createSurface': {'surfaceId': surfaceId, 'catalogId': _v09CatalogId},
    }),
    AgentToRendererMessage.fromJson({
      'version': 'v0.9',
      'updateComponents': {'surfaceId': surfaceId, 'components': components},
    }),
  ];
}

void main() {
  testWidgets(
    'surface actions clear prior surfaces before rendering the next step',
    (tester) async {
      final connector = _FakeConnector([
        _surfaceMessages(
          surfaceId: 'default',
          heading: 'Golden Dragon',
          buttonLabel: 'Book Now',
          actionName: 'book_restaurant',
        ),
        _surfaceMessages(
          surfaceId: 'booking-form',
          heading: 'Book a Table at Golden Dragon',
          buttonLabel: 'Submit Reservation',
          actionName: 'submit_booking',
        ),
        _surfaceMessages(
          surfaceId: 'confirmation',
          heading: 'Reservation Confirmed',
        ),
      ]);
      final session = RestaurantSession(connector: connector);
      addTearDown(session.dispose);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ListenableBuilder(
              listenable: session,
              builder: (context, _) => ListView(
                children: [
                  for (final String id in session.activeSurfaceIds)
                    if (session.surfaceFor(id) case final surface?)
                      A2uiSurface(key: ObjectKey(surface), surface: surface),
                ],
              ),
            ),
          ),
        ),
      );

      await session.sendMessage('Find me 3 Chinese restaurants in New York.');
      await tester.pumpAndSettle();

      expect(session.activeSurfaceIds, ['default']);
      expect(find.text('Golden Dragon'), findsOneWidget);
      expect(find.text('Book Now'), findsOneWidget);

      await tester.tap(find.text('Book Now'));
      await tester.pumpAndSettle();

      expect(connector.sentPayloads, hasLength(1));
      expect(
        (connector.sentPayloads.single['action']
            as Map<String, Object?>?)?['name'],
        'book_restaurant',
      );
      expect(session.activeSurfaceIds, ['booking-form']);
      expect(find.text('Golden Dragon'), findsNothing);
      expect(find.text('Book Now'), findsNothing);
      expect(find.text('Book a Table at Golden Dragon'), findsOneWidget);

      await tester.tap(find.text('Submit Reservation'));
      await tester.pumpAndSettle();

      expect(connector.sentPayloads, hasLength(2));
      expect(
        (connector.sentPayloads.last['action']
            as Map<String, Object?>?)?['name'],
        'submit_booking',
      );
      expect(session.activeSurfaceIds, ['confirmation']);
      expect(find.text('Book a Table at Golden Dragon'), findsNothing);
      expect(find.text('Reservation Confirmed'), findsOneWidget);
    },
  );

  test('sendMessage clears existing surfaces on a new text request', () async {
    final connector = _FakeConnector([
      _surfaceMessages(surfaceId: 'default', heading: 'First list'),
      _surfaceMessages(surfaceId: 'second', heading: 'Second list'),
    ]);
    final session = RestaurantSession(connector: connector);
    addTearDown(session.dispose);

    await session.sendMessage('Find Chinese restaurants');
    expect(session.activeSurfaceIds, ['default']);

    await session.sendMessage('Find Italian restaurants');
    expect(session.activeSurfaceIds, ['second']);
    expect(connector.sentTexts, [
      'Find Chinese restaurants',
      'Find Italian restaurants',
    ]);
  });
}
