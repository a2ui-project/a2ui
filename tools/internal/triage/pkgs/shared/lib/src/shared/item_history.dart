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

import 'item.dart';
import 'item_reader.dart';
import 'labels.dart';
import 'staleness.dart';
import 'triage_bot_comment.dart';

/// What the flagger and the staleness pinger read about an item, besides
/// the item itself.
final class ItemHistory {
  const ItemHistory({
    this.contributions = const [],
    this.pings = const [],
    this.waitingSince,
    this.assignedForTriageSince,
    this.complete = true,
  });

  /// The comments, reviews and review comments, except triage bot comments.
  final List<Contribution> contributions;

  /// The staleness pings: triage bot comments that the staleness pinger
  /// posted.
  final List<Ping> pings;

  /// When [waitingForAuthorResponseLabel] was last added, or null when that
  /// is unknown.
  final DateTime? waitingSince;

  /// When the triage assignment started: when [assignedForTriageLabel] was
  /// last added, or when one of the item's assignees was last assigned, if
  /// that is later. Null when the labeling is unknown.
  final DateTime? assignedForTriageSince;

  /// Whether every part of the history loaded. A part that fails to load
  /// counts as empty.
  final bool complete;
}

/// Reads the contributions to [item], its staleness pings, and when its timed
/// labels were added.
///
/// The history of the item is read only when it has a label whose age
/// matters, so that the other items cost no extra call. Errors go to
/// [errorLog], and the other messages to [log].
Future<ItemHistory> fetchHistory(
  ItemReader github,
  Item item, {
  required StringSink log,
  required StringSink errorLog,
}) async {
  final List<String> timedLabels = [
    waitingForAuthorResponseLabel,
    assignedForTriageLabel,
  ].where(item.labels.contains).toList();
  final (_Contributions read, _TimedEvents? events) = await (
    _contributions(github, item, errorLog),
    timedLabels.isEmpty
        ? Future<_TimedEvents?>.value(const (
            addedAt: <String, DateTime>{},
            assignedAt: null,
          ))
        : _timedEvents(github, item, timedLabels, log, errorLog),
  ).wait;
  return ItemHistory(
    contributions: read.contributions,
    pings: read.pings,
    waitingSince: events?.addedAt[waitingForAuthorResponseLabel],
    assignedForTriageSince: _later(
      events?.addedAt[assignedForTriageLabel],
      events?.assignedAt,
    ),
    complete: read.complete && events != null,
  );
}

/// [labeled], or [assigned] if it is later. Null when [labeled] is null: an
/// assignment alone does not say when the triage assignment started.
DateTime? _later(DateTime? labeled, DateTime? assigned) =>
    labeled != null && assigned != null && assigned.isAfter(labeled)
    ? assigned
    : labeled;

typedef _Contributions = ({
  List<Contribution> contributions,
  List<Ping> pings,
  bool complete,
});

/// Every contribution to [item] that people see, except triage bot comments
/// (see [isTriageBotComment]), and the staleness pings among the comments.
///
/// For an issue, that is its comments. A pull request also has reviews and
/// review comments: an author often answers in a review thread without a
/// top-level comment, so that reading only the comments would leave
/// [waitingForAuthorResponseLabel] on a pull request that is answered.
///
/// A source that fails to load counts as empty, so that one failure does
/// not stop the whole run.
Future<_Contributions> _contributions(
  ItemReader github,
  Item item,
  StringSink errorLog,
) async {
  final int number = item.number;
  var complete = true;

  Future<List<Contribution>> read(
    String what,
    Future<List<Contribution>> Function(int number) fetch,
  ) async {
    try {
      return await fetch(number);
    } on Object catch (e) {
      errorLog.writeln('Failed to fetch $what for #$number: $e');
      complete = false;
      return const [];
    }
  }

  // The listing has the number of comments, so an item without comments
  // needs no call for them. Reviews and review comments exist only on pull
  // requests, and the listing has no count of them.
  final (
    List<Contribution> comments,
    List<Contribution> reviews,
    List<Contribution> reviewComments,
  ) = await (
    item.commentCount > 0
        ? read('comments', github.comments)
        : Future.value(const <Contribution>[]),
    item.isPullRequest
        ? read('reviews', github.reviews)
        : Future.value(const <Contribution>[]),
    item.isPullRequest
        ? read('review comments', github.reviewComments)
        : Future.value(const <Contribution>[]),
  ).wait;

  return (
    contributions: [
      for (final contribution in [...comments, ...reviews, ...reviewComments])
        if (!isTriageBotComment(
          body: contribution.body ?? '',
          association: contribution.association,
          byBot: isBot(contribution.user),
        ))
          contribution,
    ],
    pings: [for (final comment in comments) ?pingOf(comment)],
    complete: complete,
  );
}

/// When each timed label was last added to an item, by label name, and when
/// one of the item's assignees was last assigned, or null if nobody was.
typedef _TimedEvents = ({Map<String, DateTime> addedAt, DateTime? assignedAt});

/// When each label in [names] was last added to [item], and when one of its
/// assignees was last assigned, or null if the history fails to load.
///
/// A label is missing from the result when the history has no record of it
/// being added.
///
/// Only the latest labeling counts. An item can be parked, answered, and
/// parked again, and each round needs its own answer; the reply to the first
/// round must not answer the second. Likewise, adding
/// [assignedForTriageLabel] again starts a new triage assignment.
///
/// So does assigning someone: the new assignee gets the whole time to
/// triage the item, not what the earlier assignee left of it. Only the
/// assignments of people who are still assigned count, so that assigning
/// someone and unassigning them again changes nothing. Unassigning someone
/// starts nothing either: whoever stays assigned had the item all along.
Future<_TimedEvents?> _timedEvents(
  ItemReader github,
  Item item,
  List<String> names,
  StringSink log,
  StringSink errorLog,
) async {
  final addedAt = <String, DateTime>{};
  DateTime? assignedAt;
  try {
    for (final IssueEvent event in await github.events(item.number)) {
      if (event.event == 'assigned' &&
          item.assignees.contains(event.assignee) &&
          (assignedAt == null || event.createdAt.isAfter(assignedAt))) {
        assignedAt = event.createdAt;
      }
      final String? name = event.label;
      if (event.event != 'labeled' || name == null || !names.contains(name)) {
        continue;
      }
      if (addedAt[name] case final DateTime time
          when !event.createdAt.isAfter(time)) {
        continue;
      }
      addedAt[name] = event.createdAt;
    }
  } on Object catch (e) {
    errorLog.writeln('Failed to fetch events for #${item.number}: $e');
    return null;
  }

  for (final name in names) {
    if (!addedAt.containsKey(name)) {
      log.writeln(
        "No '$name' labeling recorded on ${item.htmlUrl}; "
        'leaving it as it is.',
      );
    }
  }
  return (addedAt: addedAt, assignedAt: assignedAt);
}
