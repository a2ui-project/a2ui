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

import 'package:shared/shared.dart';
import 'package:test/test.dart';

String url(int number) => 'https://github.com/a2ui-project/a2ui/issues/$number';

Item item(
  int number, {
  List<String> labels = const [needsTriageLabel],
  List<String> assignees = const [],
  bool isDraft = false,
}) => Item(
  number: number,
  htmlUrl: url(number),
  createdAt: DateTime.utc(2026, 11),
  authorAssociation: 'NONE',
  labels: labels,
  assignees: assignees,
  isPullRequest: isDraft,
  isDraft: isDraft,
);

/// An analysis comment by a team member, with [properties] in its component.
Contribution analysis(String properties, {String association = 'MEMBER'}) =>
    Contribution(
      createdAt: DateTime.utc(2026, 11, 2),
      association: association,
      body:
          '''
**From triage bot, analysis:**

```
<a2ui>
root = TriageAnalysis(summary="A crash.", suggestion="Decide.", $properties)
</a2ui>
```
''',
    );

/// An analysis that suggests assigning [logins] for triage.
Contribution forTriage(List<String> logins) => analysis(
  'added_labels=["$assignedForTriageLabel"], '
  'new_assignees=[${logins.map((l) => '"$l"').join(', ')}]',
);

/// The open items of a repository, each with its comments, oldest first.
final class FakeReader implements ItemReader {
  FakeReader(this.items);

  final Map<Item, List<Contribution>> items;

  @override
  Future<List<Item>> openItems() async => items.keys.toList();

  @override
  Future<List<Contribution>> comments(int number) async =>
      items.entries.firstWhere((e) => e.key.number == number).value;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  group('suggestedForTriage', () {
    List<String> suggested(Item item, Contribution comment) =>
        suggestedForTriage(item, AnalysisPayload.parse(comment.body!).analysis);

    test('is the new assignees of an analysis that adds the label', () {
      expect(suggested(item(1), forTriage(['ann', 'bob'])), ['ann', 'bob']);
    });

    test('is nobody when the analysis does not add the label', () {
      expect(
        suggested(
          item(1),
          analysis('added_labels=["P1"], new_assignees=["ann"]'),
        ),
        isEmpty,
      );
    });

    test('has the assignees that the item keeps, once', () {
      expect(
        suggested(
          item(1, assignees: ['ann', 'bob', 'cat']),
          analysis(
            'added_labels=["$assignedForTriageLabel"], '
            'new_assignees=["Ann", "dan"], removed_assignees=["BOB"]',
          ),
        ),
        ['ann', 'cat', 'dan'],
      );
    });
  });

  group('suggestedAssignments', () {
    final log = StringBuffer();
    setUp(log.clear);

    Future<Map<String, List<String>>> assignments(
      Map<Item, List<Contribution>> items,
    ) => suggestedAssignments(FakeReader(items), errorLog: log);

    test('lists the items of each person, the person with the most items '
        'first, and people with as many items by login', () async {
      final Map<String, List<String>> result = await assignments({
        item(1): [
          forTriage(['bob']),
        ],
        item(2): [
          forTriage(['cat', 'ann']),
        ],
        item(3): [
          forTriage(['cat']),
        ],
      });

      expect(result.keys, ['cat', 'ann', 'bob']);
      expect(result, {
        'cat': [url(2), url(3)],
        'ann': [url(2)],
        'bob': [url(1)],
      });
      expect('$log', isEmpty);
    });

    test(
      'reads only the open items that need triage, without draft PRs',
      () async {
        expect(
          await assignments({
            item(1): [
              forTriage(['ann']),
            ],
            item(2, labels: [needsTriageLabel, needsTeamInputLabel]): [
              forTriage(['ann']),
            ],
            item(3, labels: ['P1']): [
              forTriage(['ann']),
            ],
            item(4, isDraft: true): [
              forTriage(['ann']),
            ],
          }),
          {
            'ann': [url(1), url(2)],
          },
        );
      },
    );

    test('reads the latest analysis of an item', () async {
      expect(
        await assignments({
          item(1): [
            forTriage(['ann']),
            Contribution(
              createdAt: DateTime.utc(2026, 11, 3),
              association: 'NONE',
              body: 'Any news?',
            ),
            forTriage(['bob']),
          ],
          // The latest analysis no longer suggests anyone.
          item(2): [
            forTriage(['ann']),
            analysis('added_labels=["P2"]'),
          ],
          item(3): [],
        }),
        {
          'bob': [url(1)],
        },
      );
    });

    test('ignores an analysis from outside the team', () async {
      expect(
        await assignments({
          item(1): [
            forTriage(['ann']),
            analysis(
              'added_labels=["$assignedForTriageLabel"], '
              'new_assignees=["mallory"]',
              association: 'NONE',
            ),
          ],
        }),
        {
          'ann': [url(1)],
        },
      );
    });

    test('ignores an analysis that is not valid, and says so', () async {
      expect(
        await assignments({
          item(1): [
            forTriage(['ann']),
            analysis('close_as="duplicate"'),
          ],
        }),
        isEmpty,
      );
      expect('$log', contains('Ignoring the analysis of ${url(1)}'));
    });

    test('counts a login once, however the analyses spell it', () async {
      expect(
        await assignments({
          item(1): [
            forTriage(['Ann']),
          ],
          item(2): [
            forTriage(['ann']),
          ],
        }),
        {
          'Ann': [url(1), url(2)],
        },
      );
    });

    test(
      'counts the assignee of an item whose analysis adds only the label',
      () async {
        expect(
          await assignments({
            item(1, assignees: ['ann']): [
              analysis('added_labels=["$assignedForTriageLabel"]'),
            ],
          }),
          {
            'ann': [url(1)],
          },
        );
      },
    );
  });
}
