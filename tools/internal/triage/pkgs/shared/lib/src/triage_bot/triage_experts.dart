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

/// The experts that the triage bot can suggest to assign an item to for
/// triage, in the order that spreads the items between them. See "Balanced
/// assignments for triage" in
/// `blueprints/features/triage_bot/analysis.blueprint.md`.
library;

import '../shared/batches.dart';
import '../shared/github_client.dart';
import '../shared/item.dart';
import '../shared/item_reader.dart';
import '../shared/labels.dart';
import '../shared/triage_bot_comment.dart';
import 'analysis.dart';
import 'analysis_comment.dart';

/// How many of the latest commits to an area tell who knows it.
const int _commitsRead = 20;

/// How many of those commits make their author a candidate.
const int _candidateCommits = 2;

/// The GitHub calls that the choice of an expert makes, besides reading the
/// items of the repository.
abstract interface class ExpertsGitHub implements ItemReader {
  /// The GitHub login of the author of each of the latest commits to [path],
  /// the latest commit first, or null for a commit whose author has no
  /// GitHub account.
  Future<List<String?>> commitAuthors(String path);

  /// Whether [login] is a team member: the repository accepts them as an
  /// assignee of any item. An item also accepts people outside the team
  /// who opened it or commented on it, so its own check does not tell.
  Future<bool> isTeamMember(String login);
}

/// An [ExpertsGitHub] that calls the GitHub REST API.
final class RestExpertsGitHub extends RestItemReader implements ExpertsGitHub {
  /// Calls GitHub with [client], for [repository], such as
  /// `a2ui-project/a2ui`.
  RestExpertsGitHub(super.client, super.repository);

  @override
  Future<List<String?>> commitAuthors(String path) async {
    final url = Uri(
      path: 'repos/$repository/commits',
      queryParameters: {'path': path, 'per_page': '$_commitsRead'},
    );
    return [
      for (final Object? commit in await client.rest('GET', '$url') as List)
        switch (commit) {
          {'author': {'login': final String login}} => login,
          _ => null,
        },
    ];
  }

  @override
  Future<bool> isTeamMember(String login) async {
    try {
      await client.rest(
        'GET',
        'repos/$repository/assignees/${Uri.encodeComponent(login)}',
      );
      return true;
    } on GitHubException catch (e) {
      if (e.statusCode == 404) return false;
      rethrow;
    }
  }
}

/// A team member who knows an area, and how much triage they have.
final class TriageExpert {
  const TriageExpert({
    required this.login,
    required this.commits,
    required this.suggested,
    required this.assigned,
  });

  final String login;

  /// How many of the latest commits to the area they wrote.
  final int commits;

  /// How many other items of the triage queue are suggested for them for
  /// triage: by the latest analyses, and by the run of the triage bot that
  /// asks.
  final int suggested;

  /// How many other open items they are assigned to with
  /// [assignedForTriageLabel].
  final int assigned;

  Map<String, Object?> toJson() => {
    'login': login,
    'commits': commits,
    'suggested': suggested,
    'assigned': assigned,
  };
}

/// The experts of an area, as `bin/triage_experts.dart` prints them: how
/// many commits to the area were read, and the experts, the one to suggest
/// first.
typedef TriageExperts = ({int commits, List<TriageExpert> experts});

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

/// The experts among [commitAuthors], the authors of the latest commits to
/// an area, the latest commit first, in the order to suggest them.
///
/// The candidates are the authors for whom [isTeamMember] holds and who
/// wrote at least 2 of the commits, or else at least 1, without
/// [itemAuthor], who does not triage their own item. The order spreads the
/// triage between them: first the fewest items in [suggested], then the
/// fewest in [assigned], then the most commits, then the latest commit.
///
/// Logins are compared ignoring case, as GitHub does, and the keys of
/// [suggested] and [assigned] are in lower case.
List<TriageExpert> rankExperts(
  List<String?> commitAuthors, {
  required bool Function(String login) isTeamMember,
  String? itemAuthor,
  Map<String, int> suggested = const {},
  Map<String, int> assigned = const {},
}) {
  final List<String> authors = commitAuthors.nonNulls.toList();
  final commits = <String, int>{};
  for (final login in authors) {
    commits[login] = (commits[login] ?? 0) + 1;
  }
  final List<String> team = [
    for (final String login in commits.keys)
      if (isTeamMember(login) &&
          login.toLowerCase() != itemAuthor?.toLowerCase())
        login,
  ];
  final bool Function(String) wroteEnough =
      team.any((login) => commits[login]! >= _candidateCommits)
      ? (login) => commits[login]! >= _candidateCommits
      : (_) => true;

  final List<TriageExpert> experts = [
    for (final String login in team)
      if (wroteEnough(login))
        TriageExpert(
          login: login,
          commits: commits[login]!,
          suggested: suggested[login.toLowerCase()] ?? 0,
          assigned: assigned[login.toLowerCase()] ?? 0,
        ),
  ];
  // The experts are in the order of their latest commits, so their place
  // in the list breaks the last tie.
  final List<int> order = List.generate(experts.length, (i) => i)
    ..sort((a, b) {
      final TriageExpert x = experts[a], y = experts[b];
      for (final int difference in [
        x.suggested - y.suggested,
        x.assigned - y.assigned,
        y.commits - x.commits,
        a - b,
      ]) {
        if (difference != 0) return difference;
      }
      return 0;
    });
  return [for (final int i in order) experts[i]];
}

/// The experts of the area at [path] to suggest for the triage of the item
/// with number [item], in the order to suggest them.
///
/// [suggestedInRun] are the experts that the run of the triage bot already
/// suggested for other items, each with the number of its item. They count
/// whether or not their analyses are posted, instead of the analyses that
/// those items have on GitHub. The analysis of [item] itself does not
/// count: the run is replacing it.
///
/// An analysis comment that does not parse counts as no analysis, as in the
/// triage UI, and [errorLog] says which one it is.
Future<TriageExperts> triageExperts(
  ExpertsGitHub github, {
  required int item,
  required String path,
  List<({int item, String login})> suggestedInRun = const [],
  required StringSink errorLog,
}) async {
  final Item current = await github.item(item);
  final List<String?> authors = await github.commitAuthors(path);
  final List<String> logins = authors.nonNulls.toSet().toList();
  final List<bool> inTeam = await inBatches(logins, github.isTeamMember);
  final Set<String> team = {
    for (var i = 0; i < logins.length; i++)
      if (inTeam[i]) logins[i],
  };

  final Set<int> decidedInRun = {
    item,
    for (final suggestion in suggestedInRun) suggestion.item,
  };
  final List<Item> open = [
    for (final Item other in await github.openItems())
      if (other.number != item) other,
  ];
  final List<Item> queue = [
    for (final Item other in open)
      if (other.labels.contains(needsTriageLabel) &&
          !other.isDraft &&
          !decidedInRun.contains(other.number))
        other,
  ];
  final List<List<String>> suggestedInQueue = await inBatches(queue, (
    Item other,
  ) async {
    final TriageAnalysis? analysis = _latestAnalysis(
      await github.comments(other.number),
      other,
      errorLog,
    );
    return analysis == null
        ? const <String>[]
        : suggestedForTriage(other, analysis);
  });

  return (
    commits: authors.length,
    experts: rankExperts(
      authors,
      isTeamMember: team.contains,
      itemAuthor: current.user?.login,
      suggested: _count([
        ...suggestedInQueue.expand((logins) => logins),
        for (final suggestion in suggestedInRun)
          if (suggestion.item != item) suggestion.login,
      ]),
      assigned: _count([
        for (final Item other in open)
          if (other.labels.contains(assignedForTriageLabel)) ...other.assignees,
      ]),
    ),
  );
}

/// How many times each of [logins] occurs, by the login in lower case.
Map<String, int> _count(Iterable<String> logins) {
  final counts = <String, int>{};
  for (final login in logins) {
    counts[login.toLowerCase()] = (counts[login.toLowerCase()] ?? 0) + 1;
  }
  return counts;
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
