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

/// The staleness pinger, from
/// `blueprints/features/triage_bot/staleness_ping.blueprint.md`.
library;

import 'package:shared/shared.dart';

import 'direct_messages.dart';
import 'github.dart';

/// A staleness ping, as a GitHub comment and as the item's entry in the
/// direct message to each assignee, which [directMessageText] makes.
typedef PingText = ({String comment, String chat});

/// The ping on [item], which is stale as [staleness] says at [now].
///
/// The comment mentions every assignee on GitHub. The entry for the direct
/// message has the item's number, title and link, and asks the assignee in
/// the same words.
PingText pingText(Item item, Staleness staleness, DateTime now) {
  final StaleCase staleCase = staleness.staleCase;
  final kind = item.isPullRequest ? 'PR' : 'issue';
  final String days = daysText(now.difference(staleness.since).inDays);
  final String ask = switch (staleCase) {
    StaleCase.assignedForTriage =>
      'this $kind was assigned to you for triage $days ago. Please finish '
          'the triage and remove `$assignedForTriageLabel`, or unassign '
          'yourself if someone else should do it.',
    StaleCase.p0Inactive =>
      'this `P0` issue has had no update from the team for $days. Please '
          'post an update.',
    StaleCase.p1Inactive =>
      'this `P1` issue has had no update from the team for $days. Please '
          'post an update, or change the priority or assignee if the plan '
          'has changed.',
    StaleCase.externalPrInactive =>
      'this PR from an out-of-team contributor has had no response from the '
          'team for $days. Please review it, or tell the author what is next.',
  };
  final message =
      '$ask If nothing changes in ${daysText(staleCase.graceDays)}, the $kind '
      'gets `$needsTriageLabel` and goes back to the weekly triage.';

  final String gitHubMentions = item.assignees.map((a) => '@$a').join(' ');
  return (
    comment:
        '**From triage bot, ping:** $gitHubMentions $message\n'
        '${pingMarker(staleCase)}\n',
    chat:
        '<${item.htmlUrl}|#${item.number}: ${_escapeForChat(item.title)}>\n'
        '${message[0].toUpperCase()}${message.substring(1)}',
  );
}

/// The direct message to an assignee, with the [entries] of the items that
/// a run pinged them on, as [pingText] makes them, so that each assignee
/// gets one message per run, however many items they have.
///
/// One entry follows the prefix directly. More entries go in a list under a
/// line that counts them.
///
/// Throws an [ArgumentError] if [entries] is empty.
String directMessageText(List<String> entries) {
  if (entries.isEmpty) {
    throw ArgumentError.value(entries, 'entries', 'Must not be empty.');
  }
  const prefix = '*From triage bot, ping:*';
  if (entries.length == 1) return '$prefix ${entries.single}';
  return '$prefix ${entries.length} items need your action:\n\n'
      '${entries.map((entry) => '• $entry').join('\n\n')}';
}

/// [text] on one line, with the characters that Google Chat reads as
/// formatting escaped, so that it cannot break out of the link it labels.
///
/// A `|` becomes the full-width `｜`, a plain character that looks the same,
/// rather than an HTML entity that Google Chat may show as typed.
String _escapeForChat(String text) => text
    .replaceAll(RegExp(r'\s*[\r\n\u2028\u2029]+\s*'), ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '｜');

/// What a run of the staleness pinger did: how many stale items had no
/// current ping, how many it pinged, and how many failed.
typedef PingRun = ({int due, int pinged, int failed});

/// Pings the assignees of every stale item in [github] that has no current
/// ping: posts a comment on the item, and, if [outbox] is given, adds one
/// direct message to each assignee that [chatUsers] maps to a Google
/// account, by lowercase login, as [parseChatUsers] reads it, with every
/// item that the run pinged them on. The triage bot sends the messages.
///
/// With [dryRun], it writes each comment and message to [log] instead of
/// posting or adding it.
///
/// The comments must come from a team member's account or a bot's, so that
/// they are triage bot comments: otherwise the flagger counts a ping as a
/// comment from outside the team, and the next run does not see it and
/// pings again. So if the first ping comes from anyone else, it deletes the
/// ping and stops.
///
/// It skips an item whose history does not load fully, and counts it as
/// failed: with comments missing, the item can look stale, or unpinged.
/// Right before it pings an item, it reads the item and its history again,
/// and skips the item if it is no longer due, as when another run of the
/// pinger has just pinged it.
///
/// It writes what it does to [log], and errors to [errorLog].
Future<PingRun> pingStaleItems(
  PingerGitHub github, {
  required DateTime now,
  required StringSink log,
  required StringSink errorLog,
  Outbox? outbox,
  Map<String, String> chatUsers = const {},
  bool dryRun = false,
}) async {
  log.writeln('A2UI staleness pinger started${dryRun ? ' (dry run)' : ''}');

  final List<Item> candidates = [
    for (final Item item in await github.openItems())
      if (staleCaseOf(item) != null) item,
  ];

  var pinged = 0;
  var failed = 0;
  final due = <({Item item, Staleness staleness})>[];
  for (final (:Item item, :ItemHistory history) in await inBatches(
    candidates,
    (Item item) async => (
      item: item,
      history: await fetchHistory(github, item, log: log, errorLog: errorLog),
    ),
  )) {
    // fetchHistory has logged the error.
    if (!history.complete) {
      failed += 1;
      continue;
    }
    if (_dueStaleness(item, history, now) case final Staleness staleness) {
      due.add((item: item, staleness: staleness));
    }
  }
  due.sort((a, b) => a.item.number.compareTo(b.item.number));

  // The entries of the direct messages, by Google account, in the order of
  // the first item that pings each assignee.
  final messages = <String, ({String login, List<String> entries})>{};
  void addEntries(List<String> assignees, String entry) {
    for (final login in assignees) {
      if (chatUsers[login.toLowerCase()] case final String to) {
        final List<String> entries = messages
            .putIfAbsent(to, () => (login: login, entries: []))
            .entries;
        // Two assignees can map to one Google account: list the item once.
        if (!entries.contains(entry)) entries.add(entry);
      }
    }
  }

  for (final (:Item item, staleness: Staleness listed) in due) {
    final StaleCase staleCase = listed.staleCase;
    final String url = item.htmlUrl;
    try {
      // Ping the item as it is now, rather than as the listing has it: since
      // the listing, the team may have answered, or another run may have
      // pinged it.
      final Item fresh = await github.item(item.number);
      final ItemHistory history = await fetchHistory(
        github,
        fresh,
        log: log,
        errorLog: errorLog,
      );
      if (!history.complete) {
        failed += 1;
        continue;
      }
      final Staleness? staleness = _dueStaleness(fresh, history, now);
      if (staleness == null || staleness.staleCase != staleCase) {
        log.writeln(
          'Skipped $url — it is no longer due for a ping, or the case '
          'changed, since the listing.',
        );
        continue;
      }
      final PingText text = pingText(fresh, staleness, now);
      final String mentioned = fresh.assignees.map((a) => '@$a').join(', ');

      if (dryRun) {
        pinged += 1;
        log.writeln(
          'Would ping $url — ${staleCase.marker}, mentioning $mentioned:\n'
          '${text.comment}',
        );
        addEntries(fresh.assignees, text.chat);
        continue;
      }

      final PostedComment posted = await github.comment(
        item.number,
        text.comment,
      );
      if (!isTriageBotComment(
        body: text.comment,
        association: posted.association,
        byBot: isBot(posted.user),
      )) {
        failed += 1;
        errorLog.writeln(
          'Stopped: the ping on $url was posted from an account that is '
          "neither a team member's nor a bot's (author association "
          '${posted.association}), so it would not count as a triage bot '
          "comment. Run the pinger with a team member's GitHub token.",
        );
        try {
          await github.deleteComment(posted.id);
          errorLog.writeln('Deleted ${posted.htmlUrl}.');
        } on Object catch (e) {
          errorLog.writeln('Failed to delete ${posted.htmlUrl}: $e');
        }
        break;
      }
      pinged += 1;
      log.writeln(
        'Pinged ${posted.htmlUrl} — ${staleCase.marker}, mentioned '
        '$mentioned.',
      );

      if (outbox == null) continue;
      for (final String login in fresh.assignees) {
        if (!chatUsers.containsKey(login.toLowerCase())) {
          log.writeln(
            'No direct message to @$login: TRIAGE_CHAT_USERS has no Google '
            'account for them.',
          );
        }
      }
      addEntries(fresh.assignees, text.chat);
    } on Object catch (e) {
      failed += 1;
      errorLog.writeln('Failed to ping $url: $e');
    }
  }

  // One message per assignee, after the loop, so that an assignee of
  // several stale items gets a single message with all of them. The loop
  // ends early only after it deleted a ping, so every entry here is for an
  // item that has its GitHub comment.
  for (final MapEntry(key: String to, value: (:String login, :entries))
      in messages.entries) {
    final String text = directMessageText(entries);
    if (dryRun) {
      log.writeln('Would message $to:\n$text');
    } else if (outbox != null) {
      try {
        await outbox.add((login: login, to: to, text: text));
      } on Object catch (e) {
        failed += 1;
        errorLog.writeln('Failed to add the direct message to $to: $e');
      }
    }
  }

  log.writeln(
    'A2UI staleness pinger completed: ${due.length} stale items without a '
    'current ping, $pinged ${dryRun ? 'would be pinged' : 'pinged'}, '
    '$failed failed',
  );
  return (due: due.length, pinged: pinged, failed: failed);
}

/// The staleness of [item], with [history], if it is stale at [now] and has
/// no current ping, or else null.
///
/// An overdue item is already back in triage, so a ping that gives the
/// assignees a grace period would promise what the flagger does not keep.
Staleness? _dueStaleness(Item item, ItemHistory history, DateTime now) =>
    switch (stalenessOf(
      item,
      history.contributions,
      assignedForTriageSince: history.assignedForTriageSince,
    )) {
      final Staleness staleness
          when staleness.isStale(now) &&
              !staleness.isOverdue(now) &&
              staleness.currentPing(history.pings) == null =>
        staleness,
      _ => null,
    };
