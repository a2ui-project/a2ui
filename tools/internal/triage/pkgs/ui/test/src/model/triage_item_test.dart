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

import 'package:flutter_test/flutter_test.dart';
import 'package:shared/shared.dart';
import 'package:ui/src/model/triage_item.dart';

import '../../support/fake_github.dart';

void main() {
  final String analysis = analysisComment(
    'root = TriageAnalysis(summary="A crash.", suggestion="Set P1.", '
    'added_labels=["P1"])',
  );

  TriageItem read(Map<String, Object?> node) => TriageItem.fromGraphQL(node);

  test('reads an issue', () {
    final TriageItem item = read(
      itemNode(
        12,
        title: 'Crash',
        labels: [needsTriageLabel, 'type: bug'],
        assignees: ['octocat'],
        linked: [13],
      ),
    );

    expect(item.number, 12);
    expect(item.title, 'Crash');
    expect(item.isPullRequest, isFalse);
    expect(item.isOpen, isTrue);
    expect(item.needsTriage, isTrue);
    expect(item.labels, [needsTriageLabel, 'type: bug']);
    expect(item.assignees, ['octocat']);
    expect(item.linkedItems, [a2ui(13)]);
    expect(item.author, 'author12');
    expect(item.name, 'Issue #12');
    expect(item.analysisStatus, AnalysisStatus.none);
  });

  test('reads the description and the comments, without the analysis '
      'comments', () {
    final TriageItem item = read(
      itemNode(
        12,
        body: 'Line 1\r\nLine 2',
        comments: [
          commentNode('First', at: day(2), login: 'reporter'),
          commentNode(analysis, at: day(3)),
          commentNode('Second\r\nline', at: day(4)),
        ],
      ),
    );

    expect(item.body, 'Line 1\nLine 2');
    expect(
      [for (final c in item.comments) (c.author, c.createdAt, c.body)],
      [('reporter', day(2), 'First'), ('octocat', day(4), 'Second\nline')],
    );
  });

  test('reads a pull request and the issues it closes', () {
    final TriageItem item = read(itemNode(13, pr: true, linked: [12]));

    expect(item.isPullRequest, isTrue);
    expect(item.isDraft, isFalse);
    expect(item.name, 'PR #13');
    expect(item.linkedItems, [a2ui(12)]);
    expect(read(itemNode(14, pr: true, draft: true)).isDraft, isTrue);
  });

  test('reads the lines and the files that a pull request changes', () {
    final TriageItem item = read(
      itemNode(
        13,
        pr: true,
        additions: 25,
        deletions: 11,
        files: ['lib/a.dart', 'README.md'],
      ),
    );

    expect(item.additions, 25);
    expect(item.deletions, 11);
    expect(item.changedFiles, ['lib/a.dart', 'README.md']);
  });

  test('an issue changes no lines and no files', () {
    final TriageItem item = read(itemNode(12));

    expect(item.additions, 0);
    expect(item.deletions, 0);
    expect(item.changedFiles, isEmpty);
  });

  group('changedFilesByExtension', () {
    Map<String, int> count(List<String> files) =>
        read(itemNode(13, pr: true, files: files)).changedFilesByExtension;

    test('has the most frequent extension first, and extensions with as '
        'many files in alphabetical order', () {
      expect(
        count([
          'docs/guide.md',
          'src/a.ts',
          'package.json',
          'src/b.ts',
          'CHANGELOG.md',
          'src/c.ts',
          'pubspec.yaml',
        ]).entries.map((e) => (e.key, e.value)),
        [('ts', 3), ('md', 2), ('json', 1), ('yaml', 1)],
      );
    });

    test('takes the extension after the last dot of the file name, in lower '
        'case', () {
      expect(
        count(['a.test.ts', 'v1.0/b.d.ts', 'README.MD', '.eslintrc.json']),
        {'ts': 2, 'md': 1, 'json': 1},
      );
    });

    test('counts files without an extension under an empty one', () {
      expect(count(['LICENSE', '.gitignore', 'v1.0/Makefile', 'a.ts']), {
        '': 3,
        'ts': 1,
      });
    });

    test('is empty when the pull request changes no files', () {
      expect(count([]), isEmpty);
    });
  });

  // Regression: a PR in flutter/genui that fixes an issue in a2ui was read
  // as the a2ui item with the same number.
  test('reads linked items in other repositories by their repository', () {
    final TriageItem item = read(itemNode(4378, crossLinked: [genui(1086)]));

    expect(item.linkedItems, [genui(1086)]);
    expect(item.linkedAndTargetedItems, [genui(1086)]);
    expect(shortNameOf(item.linkedItems.single), 'genui #1086');
  });

  test('keeps the closed issues that a PR closes apart', () {
    final TriageItem item = read(
      itemNode(13, pr: true, linked: [12], closedLinked: [11]),
    );

    expect(item.linkedItems, [a2ui(12)]);
    expect(item.closedLinkedItems, [a2ui(11)]);
  });

  group('kind', () {
    String targeting(String list, int number) => analysisComment(
      'root = TriageAnalysis(summary="A fix.", suggestion="Review it.", '
      '$list=[$number])',
    );

    test('counts the linked items', () {
      expect(read(itemNode(12, linked: [13])).kind, ItemKind.issueWithPrs);
      expect(read(itemNode(12)).kind, ItemKind.issueWithoutPrs);
      expect(
        read(itemNode(13, pr: true, linked: [12])).kind,
        ItemKind.prWithIssues,
      );
      expect(read(itemNode(13, pr: true)).kind, ItemKind.prWithoutIssues);
    });

    test('counts the issues that the analysis of a PR says it targets', () {
      final TriageItem item = read(
        itemNode(
          13,
          pr: true,
          comments: [commentNode(targeting('targeted_issues', 12), at: day(3))],
        ),
      );

      expect(item.linkedItems, isEmpty);
      expect(item.linkedAndTargetedItems, [a2ui(12)]);
      expect(item.kind, ItemKind.prWithIssues);
    });

    test('counts the PRs that the analysis of an issue says target it', () {
      final TriageItem item = read(
        itemNode(
          12,
          comments: [commentNode(targeting('targeting_prs', 13), at: day(3))],
        ),
      );

      expect(item.linkedAndTargetedItems, [a2ui(13)]);
      expect(item.kind, ItemKind.issueWithPrs);
    });

    test('does not repeat a linked item that the analysis lists', () {
      final TriageItem item = read(
        itemNode(
          13,
          pr: true,
          linked: [12],
          comments: [commentNode(targeting('targeted_issues', 12), at: day(3))],
        ),
      );

      expect(item.linkedAndTargetedItems, [a2ui(12)]);
    });

    test('ignores the list for the other kind of item', () {
      final TriageItem item = read(
        itemNode(
          13,
          pr: true,
          comments: [commentNode(targeting('targeting_prs', 14), at: day(3))],
        ),
      );

      expect(item.kind, ItemKind.prWithoutIssues);
    });
  });

  test('reads a current analysis', () {
    final TriageItem item = read(
      itemNode(
        12,
        comments: [
          commentNode('I see this too.', at: day(2), association: 'NONE'),
          commentNode(analysis, at: day(3)),
        ],
        timeline: [labeledEvent('type: bug', day(2))],
      ),
    );

    expect(item.analysisStatus, AnalysisStatus.current);
    expect(item.analysis!.analysis.addedLabels, ['P1']);
    expect(item.analysisUrl, isNotNull);
  });

  group('the analysis is outdated after', () {
    final cases = <String, Map<String, Object?>>{
      'a comment': itemNode(
        12,
        comments: [
          commentNode(analysis, at: day(3)),
          commentNode('More details.', at: day(4), association: 'NONE'),
        ],
      ),
      'a label change': itemNode(
        12,
        comments: [commentNode(analysis, at: day(3))],
        timeline: [labeledEvent('P2', day(4))],
      ),
      'a description edit': itemNode(
        12,
        lastEditedAt: day(4),
        comments: [commentNode(analysis, at: day(3))],
      ),
      'a PR review': itemNode(
        12,
        pr: true,
        comments: [commentNode(analysis, at: day(3))],
        reviews: [
          {'submittedAt': day(4).toIso8601String()},
        ],
      ),
      'a commit': itemNode(
        12,
        pr: true,
        comments: [commentNode(analysis, at: day(3))],
        timeline: [
          {
            '__typename': 'PullRequestCommit',
            'commit': {'committedDate': day(4).toIso8601String()},
          },
        ],
      ),
    };
    cases.forEach((String what, Map<String, Object?> node) {
      test(what, () {
        expect(read(node).analysisStatus, AnalysisStatus.outdated);
      });
    });
  });

  test('the analysis stays current after changes of needs-triage, other '
      'triage bot comments, and its own edit', () {
    final TriageItem item = read(
      itemNode(
        12,
        comments: [
          commentNode(analysis, at: day(3), editedAt: day(6)),
          commentNode('**From triage bot, ping:** @a', at: day(5)),
        ],
        timeline: [
          labeledEvent(needsTriageLabel, day(5)),
          labeledEvent('P1', day(5)),
        ],
      ),
    );

    expect(item.analysisStatus, AnalysisStatus.current);
  });

  test('ignores an analysis posted by someone outside the team', () {
    final TriageItem item = read(
      itemNode(
        12,
        comments: [commentNode(analysis, at: day(3), association: 'NONE')],
      ),
    );

    expect(item.analysisStatus, AnalysisStatus.none);
  });

  test('accepts an analysis posted by a bot', () {
    final TriageItem item = read(
      itemNode(
        12,
        comments: [
          commentNode(analysis, at: day(3), association: 'NONE', type: 'Bot'),
        ],
      ),
    );

    expect(item.analysisStatus, AnalysisStatus.current);
  });

  test('reports an invalid analysis', () {
    final TriageItem item = read(
      itemNode(
        12,
        comments: [
          commentNode(
            analysisComment('root = TriageAnalysis(summary="A")'),
            at: day(3),
          ),
        ],
      ),
    );

    expect(item.analysisStatus, AnalysisStatus.invalid);
    expect(item.analysis, isNull);
    expect(item.analysisError, isNotEmpty);
  });

  test('reads the latest comment for team discussion from a team member', () {
    final TriageItem item = read(
      itemNode(
        12,
        comments: [
          commentNode('${teamNoteHeading}Is this a P0?', at: day(2)),
          commentNode(
            '${teamNoteHeading}Or a P1?\r\n',
            at: day(3),
            login: 'hubot',
          ),
          commentNode(
            '${teamNoteHeading}Not from the team.',
            at: day(4),
            association: 'NONE',
          ),
          commentNode(analysis, at: day(5)),
        ],
      ),
    );

    expect(item.teamNote?.text, 'Or a P1?');
    expect(item.teamNote?.author, 'hubot');
    expect(item.analysisStatus, AnalysisStatus.current);
  });

  test('has no comment for team discussion without the heading', () {
    final TriageItem item = read(
      itemNode(12, comments: [commentNode('Is this a P0?', at: day(2))]),
    );

    expect(item.teamNote, isNull);
  });
}
