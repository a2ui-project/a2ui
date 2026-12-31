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

void main() {
  group('isBot', () {
    test('detects bots by account type and login suffix', () {
      expect(isBot(const User(type: 'Bot', login: 'whatever')), isTrue);
      expect(
        isBot(const User(type: 'User', login: 'github-actions[bot]')),
        isTrue,
      );
    });

    test('treats real users and deleted accounts as human', () {
      expect(isBot(const User(type: 'User', login: 'alice')), isFalse);
      expect(isBot(null), isFalse);
    });
  });

  group('Item.withLabels', () {
    test('replaces labels while preserving all other fields', () {
      const author = User(login: 'alice', type: 'User');
      final original = Item(
        number: 12,
        state: 'closed',
        htmlUrl: 'https://github.com/a2ui-project/a2ui/pull/12',
        title: 'Fix crash',
        createdAt: DateTime.utc(2026, 6, 1, 9, 30),
        authorAssociation: 'CONTRIBUTOR',
        user: author,
        labels: const ['status: needs-triage'],
        assignees: const ['bob'],
        hasMilestone: true,
        isPullRequest: true,
        isDraft: true,
        commentCount: 5,
      );

      final Item updated = original.withLabels(const ['P1', 'type: bug']);

      expect(updated.labels, ['P1', 'type: bug']);
      expect(original.labels, ['status: needs-triage']);
      expect(updated.number, original.number);
      expect(updated.state, original.state);
      expect(updated.htmlUrl, original.htmlUrl);
      expect(updated.title, original.title);
      expect(updated.createdAt, original.createdAt);
      expect(updated.authorAssociation, original.authorAssociation);
      expect(updated.user, same(author));
      expect(updated.assignees, original.assignees);
      expect(updated.hasMilestone, original.hasMilestone);
      expect(updated.isPullRequest, original.isPullRequest);
      expect(updated.isDraft, original.isDraft);
      expect(updated.commentCount, original.commentCount);
    });
  });

  group('isApprovedByTeam', () {
    Contribution review(
      String state,
      int hour, {
      String login = 'ann',
      String association = 'MEMBER',
    }) => Contribution(
      createdAt: DateTime.utc(2026, 6, 1, hour),
      association: association,
      user: User(login: login, type: 'User'),
      reviewState: state,
    );

    test('is true when a team member approved', () {
      expect(isApprovedByTeam([review('APPROVED', 1)]), isTrue);
    });

    test('is false without reviews, or with comments only', () {
      expect(isApprovedByTeam([]), isFalse);
      expect(
        isApprovedByTeam([
          Contribution(
            createdAt: DateTime.utc(2026, 6, 1),
            association: 'MEMBER',
          ),
          review('COMMENTED', 1),
        ]),
        isFalse,
      );
    });

    test("takes each reviewer's latest verdict, whatever the order", () {
      expect(
        isApprovedByTeam([
          review('APPROVED', 2),
          review('CHANGES_REQUESTED', 1),
        ]),
        isTrue,
      );
      expect(
        isApprovedByTeam([
          review('CHANGES_REQUESTED', 2),
          review('APPROVED', 1),
        ]),
        isFalse,
      );
    });

    test('keeps an approval after a review that only comments', () {
      expect(
        isApprovedByTeam([review('APPROVED', 1), review('COMMENTED', 2)]),
        isTrue,
      );
    });

    test('drops a dismissed approval', () {
      expect(
        isApprovedByTeam([review('APPROVED', 1), review('DISMISSED', 2)]),
        isFalse,
      );
    });

    test("is false while another team member's latest review requests "
        'changes', () {
      expect(
        isApprovedByTeam([
          review('APPROVED', 2),
          review('CHANGES_REQUESTED', 1, login: 'bob'),
        ]),
        isFalse,
      );
    });

    test('ignores reviews from outside the team', () {
      expect(
        isApprovedByTeam([review('APPROVED', 1, association: 'CONTRIBUTOR')]),
        isFalse,
      );
      expect(
        isApprovedByTeam([
          review('APPROVED', 1),
          review('CHANGES_REQUESTED', 2, login: 'eve', association: 'NONE'),
        ]),
        isTrue,
      );
    });
  });
}
