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

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared/shared.dart';
import 'package:shared/triage_experts.dart';
import 'package:test/test.dart';

Item item(
  int number, {
  List<String> labels = const [needsTriageLabel],
  List<String> assignees = const [],
  String author = 'reporter',
  bool isDraft = false,
}) => Item(
  number: number,
  htmlUrl: 'https://github.com/a2ui-project/a2ui/issues/$number',
  createdAt: DateTime.utc(2026, 11),
  authorAssociation: 'NONE',
  user: User(login: author, type: 'User'),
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

/// [item] with [count] comments, as GitHub lists it.
Item withCommentCount(Item item, int count) => Item(
  number: item.number,
  htmlUrl: item.htmlUrl,
  createdAt: item.createdAt,
  authorAssociation: item.authorAssociation,
  user: item.user,
  labels: item.labels,
  assignees: item.assignees,
  isPullRequest: item.isPullRequest,
  isDraft: item.isDraft,
  commentCount: count,
);

/// GitHub with the open [items], each with its comments, oldest first, the
/// [authors] of the latest commits to every path, and the [team].
final class FakeGitHub implements ExpertsGitHub {
  FakeGitHub(
    Map<Item, List<Contribution>> items, {
    this.authors = const [],
    this.team = const {},
  }) : items = {
         for (final MapEntry(key: item, value: comments) in items.entries)
           withCommentCount(item, comments.length): comments,
       };

  final Map<Item, List<Contribution>> items;
  final List<String?> authors;
  final Set<String> team;

  /// The paths whose commit authors were read.
  final List<String> paths = [];

  /// The labels whose open items were read.
  final List<String> labels = [];

  /// The items whose comments were read.
  final List<int> commented = [];

  @override
  Future<Item> item(int number) async =>
      items.keys.firstWhere((i) => i.number == number);

  @override
  Future<List<Item>> openItemsWithLabel(String label) async {
    labels.add(label);
    return [
      for (final Item item in items.keys)
        if (item.labels.contains(label)) item,
    ];
  }

  @override
  Future<List<Contribution>> comments(int number) async {
    commented.add(number);
    return items.entries.firstWhere((e) => e.key.number == number).value;
  }

  @override
  Future<List<String?>> commitAuthors(String path) async {
    paths.add(path);
    return authors;
  }

  /// The logins whose membership of the team was checked.
  final List<String> checked = [];

  @override
  Future<bool> isTeamMember(String login) async {
    checked.add(login);
    return team.contains(login);
  }
}

/// The experts as `(login, commits, suggested, assigned)`.
List<(String, int, int, int)> values(List<TriageExpert> experts) => [
  for (final e in experts) (e.login, e.commits, e.suggested, e.assigned),
];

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

  group('rankExperts', () {
    List<String> logins(
      List<String?> authors, {
      Set<String> team = const {'ann', 'bob', 'cat'},
      String? itemAuthor,
      Map<String, int> suggested = const {},
      Map<String, int> assigned = const {},
    }) => [
      for (final TriageExpert e in rankExperts(
        authors,
        isTeamMember: team.contains,
        itemAuthor: itemAuthor,
        suggested: suggested,
        assigned: assigned,
      ))
        e.login,
    ];

    test('takes the team members who wrote at least 2 of the commits', () {
      expect(logins(['ann', 'eve', 'bob', 'ann', 'eve', 'cat', 'bob', null]), [
        'ann',
        'bob',
      ]);
    });

    test('takes the team members who wrote 1, when none wrote 2', () {
      expect(logins(['eve', 'bob', 'eve', 'ann']), ['bob', 'ann']);
    });

    test('has nobody when no team member wrote a commit', () {
      expect(logins(['eve', 'eve', null]), isEmpty);
      expect(logins([]), isEmpty);
    });

    test('leaves out the author of the item, however the login is spelled', () {
      expect(logins(['ann', 'ann', 'bob', 'bob'], itemAuthor: 'ANN'), ['bob']);
    });

    test('puts the expert with the most commits first, when nobody has '
        'triage', () {
      expect(logins(['ann', 'bob', 'ann', 'bob', 'bob']), ['bob', 'ann']);
    });

    test('puts the expert with the latest commit first, among experts with '
        'as many commits', () {
      expect(logins(['bob', 'ann', 'cat', 'ann', 'bob', 'cat']), [
        'bob',
        'ann',
        'cat',
      ]);
    });

    test('puts the expert with fewer suggested items first, whatever the '
        'commits and the assigned items', () {
      expect(
        logins(
          ['bob', 'bob', 'bob', 'ann', 'ann', 'cat', 'cat'],
          suggested: {'bob': 1, 'cat': 2},
          assigned: {'ann': 9},
        ),
        ['ann', 'bob', 'cat'],
      );
    });

    test('puts the expert with fewer assigned items first, among experts '
        'with as many suggested items', () {
      expect(
        logins(
          ['bob', 'bob', 'bob', 'ann', 'ann', 'cat', 'cat'],
          suggested: {'ann': 1, 'bob': 1, 'cat': 1},
          assigned: {'bob': 12, 'cat': 3},
        ),
        ['ann', 'cat', 'bob'],
      );
    });

    test('says how many commits and items each expert has, comparing the '
        'logins without their case', () {
      expect(
        values(
          rankExperts(
            ['Ann', 'bob', 'Ann', 'bob', 'bob'],
            isTeamMember: (_) => true,
            suggested: {'ann': 2},
            assigned: {'ann': 1, 'bob': 4},
          ),
        ),
        [('bob', 3, 0, 4), ('Ann', 2, 2, 1)],
      );
    });
  });

  group('triageExperts', () {
    final log = StringBuffer();
    setUp(log.clear);

    const authors = ['ann', 'bob', 'ann', 'bob'];

    Future<List<(String, int, int, int)>> experts(
      Map<Item, List<Contribution>> items, {
      List<({int item, String login})> suggestedInRun = const [],
    }) async => values(
      (await triageExperts(
        FakeGitHub(items, authors: authors, team: {'ann', 'bob'}),
        item: 1,
        path: 'dart/a2ui_core',
        suggestedInRun: suggestedInRun,
        errorLog: log,
      )).experts,
    );

    test('reads the commits to the path, and says how many it read', () async {
      final github = FakeGitHub(
        {item(1): []},
        authors: ['ann', null, 'eve', 'ann'],
        team: {'ann'},
      );

      final TriageExperts result = await triageExperts(
        github,
        item: 1,
        path: 'dart/a2ui_core',
        errorLog: log,
      );

      expect(github.paths, ['dart/a2ui_core']);
      expect(result.commits, 4);
      expect(values(result.experts), [('ann', 2, 0, 0)]);
    });

    test('leaves out the author of the item', () async {
      expect(await experts({item(1, author: 'ann'): []}), [('bob', 2, 0, 0)]);
    });

    test(
      'reads no items when no one else in the team wrote a commit',
      () async {
        final github = FakeGitHub(
          {item(1, author: 'Ann'): []},
          authors: ['ann', 'eve', 'ann'],
          team: {'ann'},
        );

        final TriageExperts result = await triageExperts(
          github,
          item: 1,
          path: 'dart/a2ui_core',
          errorLog: log,
        );

        expect(result.commits, 3);
        expect(result.experts, isEmpty);
        expect(github.checked, ['eve']);
        expect(github.labels, isEmpty);
      },
    );

    test('reads the open items with the triage labels, and the comments of '
        'the ones that have comments', () async {
      final github = FakeGitHub(
        {
          item(1): [],
          item(2): [
            forTriage(['ann']),
          ],
          item(3): [],
        },
        authors: authors,
        team: {'ann', 'bob'},
      );

      await triageExperts(
        github,
        item: 1,
        path: 'dart/a2ui_core',
        errorLog: log,
      );

      expect(
        github.labels,
        unorderedEquals([needsTriageLabel, assignedForTriageLabel]),
      );
      expect(github.commented, [2]);
    });

    test('counts the items of the triage queue whose latest analysis '
        'suggests the expert for triage', () async {
      expect(
        await experts({
          item(1): [],
          item(2): [
            forTriage(['ann']),
          ],
          item(3, labels: [needsTriageLabel, needsTeamInputLabel]): [
            forTriage(['Ann']),
          ],
          // The latest analysis suggests someone else.
          item(4): [
            forTriage(['ann']),
            Contribution(
              createdAt: DateTime.utc(2026, 11, 3),
              association: 'NONE',
              body: 'Any news?',
            ),
            forTriage(['bob']),
          ],
          // The latest analysis no longer suggests anyone.
          item(5): [
            forTriage(['ann']),
            analysis('added_labels=["P2"]'),
          ],
          // Not in the triage queue.
          item(6, labels: ['P1']): [
            forTriage(['ann']),
          ],
          item(7, isDraft: true): [
            forTriage(['ann']),
          ],
        }),
        [('bob', 2, 1, 0), ('ann', 2, 2, 0)],
      );
      expect('$log', isEmpty);
    });

    test('does not count the analysis of the item itself', () async {
      expect(
        await experts({
          item(1): [
            forTriage(['ann']),
          ],
        }),
        [('ann', 2, 0, 0), ('bob', 2, 0, 0)],
      );
    });

    test('does not count an analysis from outside the team', () async {
      expect(
        await experts({
          item(1): [],
          item(2): [
            forTriage(['bob']),
            analysis(
              'added_labels=["$assignedForTriageLabel"], '
              'new_assignees=["ann"]',
              association: 'NONE',
            ),
          ],
        }),
        [('ann', 2, 0, 0), ('bob', 2, 1, 0)],
      );
    });

    test('does not count an analysis that is not valid, and says so', () async {
      expect(
        await experts({
          item(1): [],
          item(2): [
            forTriage(['ann']),
            analysis('close_as="duplicate"'),
          ],
        }),
        [('ann', 2, 0, 0), ('bob', 2, 0, 0)],
      );
      expect(
        '$log',
        contains(
          'Ignoring the analysis of '
          'https://github.com/a2ui-project/a2ui/issues/2',
        ),
      );
    });

    test('counts the open items that the expert is assigned to for triage, '
        'except the item itself', () async {
      expect(
        await experts({
          item(1, labels: [assignedForTriageLabel], assignees: ['ann']): [],
          item(2, labels: [assignedForTriageLabel], assignees: ['Ann', 'x']):
              [],
          item(3, labels: [assignedForTriageLabel], assignees: ['ann']): [],
          // Assigned, but not for triage.
          item(4, labels: ['P1'], assignees: ['ann']): [],
          // Draft pull requests have no triage.
          item(
            5,
            labels: [assignedForTriageLabel],
            assignees: ['ann'],
            isDraft: true,
          ): [],
        }),
        [('bob', 2, 0, 0), ('ann', 2, 0, 2)],
      );
    });

    test('counts an item that is assigned for triage once, while it is still '
        'in the triage queue', () async {
      expect(
        await experts({
          item(1): [],
          item(
            2,
            labels: [needsTriageLabel, assignedForTriageLabel],
            assignees: ['ann'],
          ): [
            forTriage(['ann']),
          ],
          // Not assigned yet, so its suggestion counts.
          item(3, labels: [needsTriageLabel, assignedForTriageLabel]): [
            forTriage(['bob']),
          ],
        }),
        [('ann', 2, 0, 1), ('bob', 2, 1, 0)],
      );
    });

    test('counts the suggestions of the run, in place of the analyses that '
        'their items have', () async {
      expect(
        await experts(
          {
            item(1): [],
            // The run suggests bob for it now, not ann.
            item(2): [
              forTriage(['ann']),
            ],
            item(3): [
              forTriage(['ann']),
            ],
          },
          suggestedInRun: [
            (item: 2, login: 'Bob'),
            // Not in the triage queue, or not posted yet.
            (item: 9, login: 'bob'),
            // The item itself is being decided.
            (item: 1, login: 'bob'),
          ],
        ),
        [('ann', 2, 1, 0), ('bob', 2, 2, 0)],
      );
    });
  });

  group('RestExpertsGitHub', () {
    late List<http.Request> requests;

    RestExpertsGitHub github(http.Response Function(http.Request) respond) =>
        RestExpertsGitHub(
          GitHubClient(
            token: 'token',
            httpClient: MockClient((request) async {
              requests.add(request);
              return respond(request);
            }),
          ),
          a2uiRepository,
        );

    setUp(() => requests = []);

    test('reads the authors of the last 20 commits to a path', () async {
      final List<String?> authors = await github(
        (_) => http.Response(
          jsonEncode([
            {
              'author': {'login': 'ann'},
            },
            // The author's email is not linked to a GitHub account.
            {'author': null},
            {
              'author': {'login': 'bob'},
            },
          ]),
          200,
        ),
      ).commitAuthors('dart/a2ui core');

      expect(authors, ['ann', null, 'bob']);
      expect(requests.single.url.path, '/repos/a2ui-project/a2ui/commits');
      expect(requests.single.url.queryParameters, {
        'path': 'dart/a2ui core',
        'per_page': '20',
      });
    });

    test('reads the open items with a label, from all their pages', () async {
      final List<Item> items = await github(
        (_) => http.Response(
          jsonEncode([
            {
              'number': 7,
              'html_url': 'https://github.com/a2ui-project/a2ui/issues/7',
              'created_at': '2026-11-01T00:00:00Z',
              'author_association': 'NONE',
              'labels': [
                {'name': needsTriageLabel},
              ],
              'comments': 2,
            },
          ]),
          200,
        ),
      ).openItemsWithLabel(needsTriageLabel);

      expect([for (final i in items) (i.number, i.commentCount)], [(7, 2)]);
      expect(requests.single.url.path, '/repos/a2ui-project/a2ui/issues');
      expect(requests.single.url.queryParameters, {
        'labels': needsTriageLabel,
        'state': 'open',
        'per_page': '100',
      });
    });

    test('takes someone the repository accepts as an assignee as a team '
        'member', () async {
      expect(
        await github((_) => http.Response('', 204)).isTeamMember('ann'),
        isTrue,
      );
      expect(
        requests.single.url.path,
        '/repos/a2ui-project/a2ui/assignees/ann',
      );
      expect(
        await github(
          (_) => http.Response('{"message": "Not Found"}', 404),
        ).isTeamMember('dependabot[bot]'),
        isFalse,
      );
      expect(
        requests.last.url.path,
        '/repos/a2ui-project/a2ui/assignees/dependabot%5Bbot%5D',
      );
    });

    test(
      'fails when GitHub cannot tell whether someone is a team member',
      () async {
        expect(
          github(
            (_) => http.Response('{"message": "Oops"}', 500),
          ).isTeamMember('ann'),
          throwsA(isA<GitHubException>()),
        );
      },
    );
  });
}
