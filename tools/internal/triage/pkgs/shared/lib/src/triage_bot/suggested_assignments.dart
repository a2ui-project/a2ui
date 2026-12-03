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

/// Whom the analyses of the triage queue suggest to assign for triage. The
/// triage bot reads it to spread its next suggestions between the people
/// who know an area. See "Balanced assignments for triage" in
/// `blueprints/features/triage_bot/analysis.blueprint.md`.
library;

import '../shared/batches.dart';
import '../shared/item.dart';
import '../shared/item_reader.dart';
import '../shared/labels.dart';
import '../shared/triage_bot_comment.dart';
import 'analysis.dart';
import 'analysis_comment.dart';

/// The people that [analysis] of [item] suggests to assign for triage: the
/// assignees that the item has once the analysis is applied, if the
/// analysis adds [assignedForTriageLabel], and nobody otherwise.
///
/// The assignees include the ones the item already has, since an analysis
/// adds only the label when the expert is assigned already.
List<String> suggestedForTriage(Item item, TriageAnalysis analysis) {
  if (!analysis.addedLabels.contains(assignedForTriageLabel)) return const [];
  final Set<String> removed = {
    for (final String login in analysis.removedAssignees) login.toLowerCase(),
  };
  final seen = <String>{};
  return [
    for (final String login in [...item.assignees, ...analysis.newAssignees])
      if (!removed.contains(login.toLowerCase()) &&
          seen.add(login.toLowerCase()))
        login,
  ];
}

/// The URLs of the items of the triage queue that their analyses suggest to
/// assign for triage, by the login of each person they suggest: the person
/// with the most items first, and people with as many items in alphabetical
/// order.
///
/// The triage queue is the open items with [needsTriageLabel], without draft
/// pull requests. An item's analysis is its latest analysis comment. An
/// analysis comment that does not parse counts as no analysis, as in the
/// triage UI, and [errorLog] says which one it is.
///
/// GitHub logins are not case-sensitive, so a person's items are together
/// however the analyses spell the login, under the first spelling read.
Future<Map<String, List<String>>> suggestedAssignments(
  ItemReader reader, {
  required StringSink errorLog,
}) async {
  final List<Item> queue = [
    for (final Item item in await reader.openItems())
      if (item.labels.contains(needsTriageLabel) && !item.isDraft) item,
  ];
  final List<List<String>> suggested = await inBatches(queue, (
    Item item,
  ) async {
    final TriageAnalysis? analysis = _latestAnalysis(
      await reader.comments(item.number),
      item,
      errorLog,
    );
    return analysis == null
        ? const <String>[]
        : suggestedForTriage(item, analysis);
  });

  final spelling = <String, String>{};
  final items = <String, List<String>>{};
  for (var i = 0; i < queue.length; i++) {
    for (final String login in suggested[i]) {
      final String person = spelling.putIfAbsent(
        login.toLowerCase(),
        () => login,
      );
      items.putIfAbsent(person, () => []).add(queue[i].htmlUrl);
    }
  }
  final List<String> people = items.keys.toList()
    ..sort((a, b) {
      final int byCount = items[b]!.length.compareTo(items[a]!.length);
      return byCount != 0
          ? byCount
          : a.toLowerCase().compareTo(b.toLowerCase());
    });
  return {for (final String person in people) person: items[person]!};
}

/// The analysis in the latest analysis comment among [comments] on [item],
/// or null if there is none or it does not parse.
TriageAnalysis? _latestAnalysis(
  List<Contribution> comments,
  Item item,
  StringSink errorLog,
) {
  final Contribution? comment = comments.reversed
      .where(
        (Contribution c) =>
            isTriageBotComment(
              body: c.body ?? '',
              association: c.association,
              byBot: isBot(c.user),
            ) &&
            hasA2uiBlock(c.body ?? ''),
      )
      .firstOrNull;
  if (comment == null) return null;
  try {
    return AnalysisPayload.parse(comment.body!).analysis;
  } on FormatException catch (e) {
    errorLog.writeln(
      'Ignoring the analysis of ${item.htmlUrl}, which is not valid: '
      '${e.message}',
    );
    return null;
  }
}
