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

final class _FakeItemReader implements ItemReader {
  _FakeItemReader({
    this.commentsResult = const [],
    this.reviewsResult = const [],
    this.reviewCommentsResult = const [],
    this.eventsResult = const [],
    this.commentsError,
    this.reviewsError,
    this.reviewCommentsError,
    this.eventsError,
  });

  final List<Contribution> commentsResult;
  final List<Contribution> reviewsResult;
  final List<Contribution> reviewCommentsResult;
  final List<IssueEvent> eventsResult;
  final Exception? commentsError;
  final Exception? reviewsError;
  final Exception? reviewCommentsError;
  final Exception? eventsError;

  final List<String> calls = [];

  @override
  String get repository => 'a2ui-project/a2ui';

  @override
  Future<List<Item>> openItems() => throw UnimplementedError();

  @override
  Future<Item> item(int number) => throw UnimplementedError();

  @override
  Future<List<Contribution>> comments(int number) async {
    calls.add('comments:$number');
    if (commentsError != null) throw commentsError!;
    return commentsResult;
  }

  @override
  Future<List<Contribution>> reviews(int number) async {
    calls.add('reviews:$number');
    if (reviewsError != null) throw reviewsError!;
    return reviewsResult;
  }

  @override
  Future<List<Contribution>> reviewComments(int number) async {
    calls.add('reviewComments:$number');
    if (reviewCommentsError != null) throw reviewCommentsError!;
    return reviewCommentsResult;
  }

  @override
  Future<List<IssueEvent>> events(int number) async {
    calls.add('events:$number');
    if (eventsError != null) throw eventsError!;
    return eventsResult;
  }
}

Item _item({
  int number = 42,
  List<String> labels = const [],
  List<String> assignees = const [],
  bool isPullRequest = false,
  int commentCount = 0,
}) => Item(
  number: number,
  htmlUrl: 'https://github.com/a2ui-project/a2ui/issues/$number',
  createdAt: DateTime.utc(2026, 6, 1),
  authorAssociation: 'NONE',
  labels: labels,
  assignees: assignees,
  isPullRequest: isPullRequest,
  commentCount: commentCount,
);

void main() {
  group('fetchHistory', () {
    test(
      'skips comment, review, and event fetches when an issue needs none',
      () async {
        final reader = _FakeItemReader();
        final log = StringBuffer();
        final errorLog = StringBuffer();

        final ItemHistory history = await fetchHistory(
          reader,
          _item(),
          log: log,
          errorLog: errorLog,
        );

        expect(reader.calls, isEmpty);
        expect(history.contributions, isEmpty);
        expect(history.pings, isEmpty);
        expect(history.waitingSince, isNull);
        expect(history.assignedForTriageSince, isNull);
        expect(history.complete, isTrue);
        expect(log.toString(), isEmpty);
        expect(errorLog.toString(), isEmpty);
      },
    );

    test(
      'filters triage bot comments and extracts staleness pings for an issue',
      () async {
        final pingTime = DateTime.utc(2026, 6, 5, 12);
        final humanComment = Contribution(
          createdAt: DateTime.utc(2026, 6, 2),
          association: 'NONE',
          user: const User(login: 'reporter', type: 'User'),
          body: 'Here is a repro.',
        );
        final spoofedPrefix = Contribution(
          createdAt: DateTime.utc(2026, 6, 3),
          association: 'NONE',
          user: const User(login: 'outsider', type: 'User'),
          body:
              '**From triage bot:** not actually a bot '
              '${pingMarker(StaleCase.p1Inactive)}',
        );
        final botAnalysis = Contribution(
          createdAt: DateTime.utc(2026, 6, 4),
          association: 'MEMBER',
          user: const User(login: 'triager', type: 'User'),
          body: '**From triage bot, analysis:** looks valid.',
        );
        final botPing = Contribution(
          createdAt: pingTime,
          association: 'NONE',
          user: const User(login: 'triage-bot[bot]', type: 'Bot'),
          body:
              '**From triage bot, ping:** please check in.\n'
              '${pingMarker(StaleCase.assignedForTriage)}',
        );
        final reader = _FakeItemReader(
          commentsResult: [humanComment, spoofedPrefix, botAnalysis, botPing],
        );

        final ItemHistory history = await fetchHistory(
          reader,
          _item(commentCount: 4),
          log: StringBuffer(),
          errorLog: StringBuffer(),
        );

        expect(reader.calls, ['comments:42']);
        expect(history.contributions, [humanComment, spoofedPrefix]);
        expect(history.pings, hasLength(1));
        expect(history.pings.single.staleCase, StaleCase.assignedForTriage);
        expect(history.pings.single.createdAt, pingTime);
        expect(history.complete, isTrue);
      },
    );

    test(
      'combines comments, reviews, and review comments on a pull request',
      () async {
        final comment = Contribution(
          createdAt: DateTime.utc(2026, 6, 2),
          association: 'CONTRIBUTOR',
          user: const User(login: 'author', type: 'User'),
          body: 'Updated PR.',
        );
        final review = Contribution(
          createdAt: DateTime.utc(2026, 6, 3),
          association: 'MEMBER',
          user: const User(login: 'reviewer', type: 'User'),
          body: null,
          reviewState: 'APPROVED',
        );
        final reviewComment = Contribution(
          createdAt: DateTime.utc(2026, 6, 4),
          association: 'MEMBER',
          user: const User(login: 'reviewer', type: 'User'),
          body: 'Nice catch.',
        );
        final botReviewComment = Contribution(
          createdAt: DateTime.utc(2026, 6, 5),
          association: 'MEMBER',
          user: const User(login: 'triager', type: 'User'),
          body: '**From triage bot:** automated note.',
        );
        final reader = _FakeItemReader(
          commentsResult: [comment],
          reviewsResult: [review],
          reviewCommentsResult: [reviewComment, botReviewComment],
        );

        final ItemHistory history = await fetchHistory(
          reader,
          _item(isPullRequest: true, commentCount: 1),
          log: StringBuffer(),
          errorLog: StringBuffer(),
        );

        expect(
          reader.calls,
          unorderedEquals(['comments:42', 'reviews:42', 'reviewComments:42']),
        );
        expect(history.contributions, [comment, review, reviewComment]);
        expect(history.complete, isTrue);
      },
    );

    test(
      'computes timed label timestamps from latest label and current assignee '
      'events',
      () async {
        final olderWaiting = DateTime.utc(2026, 6, 1);
        final newerWaiting = DateTime.utc(2026, 6, 4);
        final labeledAssigned = DateTime.utc(2026, 6, 3);
        final reassignedCurrent = DateTime.utc(2026, 6, 6);
        final unassignedLater = DateTime.utc(2026, 6, 9);

        final reader = _FakeItemReader(
          eventsResult: [
            IssueEvent(
              event: 'labeled',
              label: waitingForAuthorResponseLabel,
              createdAt: newerWaiting,
            ),
            // Earlier event appearing later in the stream must not overwrite.
            IssueEvent(
              event: 'labeled',
              label: waitingForAuthorResponseLabel,
              createdAt: olderWaiting,
            ),
            IssueEvent(
              event: 'labeled',
              label: 'P1',
              createdAt: DateTime.utc(2026, 6, 8),
            ),
            IssueEvent(
              event: 'labeled',
              label: assignedForTriageLabel,
              createdAt: labeledAssigned,
            ),
            IssueEvent(
              event: 'assigned',
              assignee: 'alice',
              createdAt: DateTime.utc(2026, 6, 2),
            ),
            IssueEvent(
              event: 'assigned',
              assignee: 'alice',
              createdAt: reassignedCurrent,
            ),
            // Former assignee not in item.assignees is ignored.
            IssueEvent(
              event: 'assigned',
              assignee: 'former',
              createdAt: unassignedLater,
            ),
          ],
        );
        final log = StringBuffer();
        final errorLog = StringBuffer();

        final ItemHistory history = await fetchHistory(
          reader,
          _item(
            labels: const [
              waitingForAuthorResponseLabel,
              assignedForTriageLabel,
            ],
            assignees: const ['alice'],
          ),
          log: log,
          errorLog: errorLog,
        );

        expect(reader.calls, ['events:42']);
        expect(history.waitingSince, newerWaiting);
        expect(history.assignedForTriageSince, reassignedCurrent);
        expect(history.complete, isTrue);
        expect(log.toString(), isEmpty);
        expect(errorLog.toString(), isEmpty);
      },
    );

    test('keeps labeled time when assignment is earlier and logs missing timed '
        'labels', () async {
      final assignedEarlier = DateTime.utc(2026, 6, 2);
      final labeledLater = DateTime.utc(2026, 6, 5);
      final reader = _FakeItemReader(
        eventsResult: [
          IssueEvent(
            event: 'assigned',
            assignee: 'alice',
            createdAt: assignedEarlier,
          ),
          IssueEvent(
            event: 'labeled',
            label: assignedForTriageLabel,
            createdAt: labeledLater,
          ),
        ],
      );
      final log = StringBuffer();

      final ItemHistory history = await fetchHistory(
        reader,
        _item(
          labels: const [waitingForAuthorResponseLabel, assignedForTriageLabel],
          assignees: const ['alice'],
        ),
        log: log,
        errorLog: StringBuffer(),
      );

      expect(history.waitingSince, isNull);
      expect(history.assignedForTriageSince, labeledLater);
      expect(history.complete, isTrue);
      expect(
        log.toString(),
        contains("No '$waitingForAuthorResponseLabel' labeling recorded"),
      );
    });

    test('leaves assignedForTriageSince null when assignedForTriageLabel was '
        'never recorded even if an assignee event exists', () async {
      final reader = _FakeItemReader(
        eventsResult: [
          IssueEvent(
            event: 'assigned',
            assignee: 'alice',
            createdAt: DateTime.utc(2026, 6, 5),
          ),
        ],
      );
      final log = StringBuffer();

      final ItemHistory history = await fetchHistory(
        reader,
        _item(
          labels: const [assignedForTriageLabel],
          assignees: const ['alice'],
        ),
        log: log,
        errorLog: StringBuffer(),
      );

      expect(history.assignedForTriageSince, isNull);
      expect(history.complete, isTrue);
      expect(
        log.toString(),
        contains("No '$assignedForTriageLabel' labeling recorded"),
      );
    });

    test(
      'marks history incomplete and logs errors while preserving other sources',
      () async {
        final comment = Contribution(
          createdAt: DateTime.utc(2026, 6, 2),
          association: 'NONE',
          user: const User(login: 'reporter', type: 'User'),
          body: 'Still here.',
        );
        final reader = _FakeItemReader(
          commentsResult: [comment],
          reviewsError: Exception('reviews boom'),
          reviewCommentsError: Exception('review comments boom'),
          eventsError: Exception('events boom'),
        );
        final errorLog = StringBuffer();

        final ItemHistory history = await fetchHistory(
          reader,
          _item(
            isPullRequest: true,
            commentCount: 1,
            labels: const [waitingForAuthorResponseLabel],
          ),
          log: StringBuffer(),
          errorLog: errorLog,
        );

        expect(history.complete, isFalse);
        expect(history.contributions, [comment]);
        expect(history.waitingSince, isNull);
        expect(history.assignedForTriageSince, isNull);
        expect(
          errorLog.toString(),
          allOf(
            contains('Failed to fetch reviews for #42'),
            contains('Failed to fetch review comments for #42'),
            contains('Failed to fetch events for #42'),
          ),
        );

        final commentErrLog = StringBuffer();
        final ItemHistory failedComments = await fetchHistory(
          _FakeItemReader(commentsError: Exception('comments boom')),
          _item(commentCount: 1),
          log: StringBuffer(),
          errorLog: commentErrLog,
        );
        expect(failedComments.complete, isFalse);
        expect(failedComments.contributions, isEmpty);
        expect(
          commentErrLog.toString(),
          contains('Failed to fetch comments for #42'),
        );
      },
    );
  });
}
