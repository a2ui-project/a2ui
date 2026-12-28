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
import 'package:ui/src/model/analysis_draft.dart';
import 'package:ui/src/model/triage_assignment.dart';
import 'package:ui/src/model/triage_item.dart';

import '../../support/fake_github.dart';

void main() {
  AnalysisDraft draftOf([TriageAnalysis analysis = const TriageAnalysis()]) {
    final draft = AnalysisDraft(analysis);
    addTearDown(draft.dispose);
    return draft;
  }

  test('assigns an item to one person, with the label and a reply that '
      'names the person', () {
    final issue = TriageItem.fromGraphQL(
      itemNode(
        12,
        labels: [needsTriageLabel, needsTeamInputLabel],
        assignees: ['stranger', 'hubot'],
      ),
    );
    final AnalysisDraft draft = draftOf(
      const TriageAnalysis(
        addedLabels: ['P2'],
        removedLabels: [needsTriageLabel],
      ),
    );

    assignForTriage(issue, draft, 'octocat');

    expect(draft.addedLabels, ['P2', assignedForTriageLabel]);
    expect(draft.removedLabels, [needsTriageLabel, needsTeamInputLabel]);
    expect(draft.newAssignees, ['octocat']);
    expect(draft.removedAssignees, ['stranger', 'hubot']);
    expect(
      draft.reply.text,
      'Assigning this issue to `octocat` to finish the triage.',
    );
    expect(draftedTriageAssignee(issue, draft), 'octocat');
  });

  test('keeps a person who is assigned already, and unassigns the '
      'others', () {
    final pr = TriageItem.fromGraphQL(
      itemNode(
        13,
        pr: true,
        labels: [assignedForTriageLabel],
        assignees: ['hubot', 'octocat'],
      ),
    );
    final AnalysisDraft draft = draftOf(
      const TriageAnalysis(addedLabels: [needsTeamInputLabel]),
    );
    // Assigned for triage, but to two people.
    expect(triageAssignee(pr), isNull);

    assignForTriage(pr, draft, 'octocat');

    // The item has the label already, and no longer goes to the team.
    expect(draft.addedLabels, isEmpty);
    expect(draft.newAssignees, isEmpty);
    expect(draft.removedAssignees, ['hubot']);
    expect(
      draft.reply.text,
      'Assigning this PR to `octocat` to finish the triage.',
    );
  });

  group('the reply', () {
    final issue = TriageItem.fromGraphQL(itemNode(12));

    test('stays as it is when it names the person', () {
      final AnalysisDraft draft = draftOf(
        const TriageAnalysis(reply: 'Assigning to `Octocat`, who knows it.'),
      );

      assignForTriage(issue, draft, 'octocat');

      expect(draft.reply.text, 'Assigning to `Octocat`, who knows it.');
    });

    test('names the person in place of the one assigned before', () {
      final AnalysisDraft draft = draftOf(
        const TriageAnalysis(
          reply:
              'Assigning this issue to `hubot`, who maintains `web_core`. '
              '@hubot-2 reported the same.',
          addedLabels: [assignedForTriageLabel],
          newAssignees: ['hubot'],
        ),
      );

      assignForTriage(issue, draft, 'octocat');

      expect(
        draft.reply.text,
        'Assigning this issue to `octocat`, who maintains `web_core`. '
        '@hubot-2 reported the same.',
      );
      expect(draft.newAssignees, ['octocat']);
    });

    test('becomes the assignment when it names nobody', () {
      final AnalysisDraft draft = draftOf(
        const TriageAnalysis(reply: 'Thanks for the report.\n'),
      );

      assignForTriage(issue, draft, 'octocat');

      expect(
        draft.reply.text,
        'Assigning this issue to `octocat` to finish the triage.',
      );
    });
  });

  test('choosing another person replaces the first one, and their reply', () {
    final issue = TriageItem.fromGraphQL(itemNode(12, assignees: ['stranger']));
    final AnalysisDraft draft = draftOf(
      const TriageAnalysis(reply: 'Thanks for the report.'),
    );
    assignForTriage(issue, draft, 'octocat');

    assignForTriage(issue, draft, 'hubot');

    expect(draft.addedLabels, [assignedForTriageLabel]);
    expect(draft.newAssignees, ['hubot']);
    expect(draft.removedAssignees, ['stranger']);
    expect(
      draft.reply.text,
      'Assigning this issue to `hubot` to finish the triage.',
    );
  });

  test('an item that is assigned to the person for triage already gets no '
      'reply about it', () {
    final issue = TriageItem.fromGraphQL(
      itemNode(12, labels: [assignedForTriageLabel], assignees: ['hubot']),
    );
    final AnalysisDraft draft = draftOf();
    expect(triageAssignee(issue), 'hubot');

    assignForTriage(issue, draft, 'hubot');
    expect(draft.hasChanges, isFalse);

    // Choosing another person and then this one again leaves no change.
    assignForTriage(issue, draft, 'octocat');
    expect(draft.removedAssignees, ['hubot']);
    assignForTriage(issue, draft, 'hubot');
    expect(draft.hasChanges, isFalse);
  });
}
