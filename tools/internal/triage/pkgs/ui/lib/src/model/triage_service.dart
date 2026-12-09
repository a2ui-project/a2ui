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

import '../github/json.dart';
import '../github/queries.dart';
import 'triage_item.dart';

/// The labels of the repository and the people who can be assigned to its
/// items, to complete what the triager types.
final class RepositoryInfo {
  const RepositoryInfo({
    this.labels = const [],
    this.labelColors = const {},
    this.assignableUsers = const [],
    this.milestones = const {},
  });

  final List<String> labels;

  /// The color of each label, as GitHub gives it: six hex digits, such as
  /// `d73a4a`.
  final Map<String, String> labelColors;
  final List<String> assignableUsers;

  /// The number of each open milestone, by title, soonest due first.
  final Map<String, int> milestones;
}

/// Reads and changes the items of [a2uiRepository] and [genuiRepository] on
/// GitHub.
class TriageService {
  TriageService(this._client);

  final GitHubClient _client;

  /// The `owner` and `name` variables of a query about [repository].
  static Map<String, Object?> _variables(String repository) {
    final [String owner, String name] = repository.split('/');
    return {'owner': owner, 'name': name};
  }

  String _issuePath(ItemRef item) =>
      'repos/${item.repository}/issues/${item.number}';

  /// The open items with `status: needs-triage` or
  /// `status: needs-team-input`: the issues and pull requests in
  /// [a2uiRepository], and the pull requests in [genuiRepository]. Draft
  /// pull requests are left out: they are not triage work until their
  /// authors mark them ready for review.
  ///
  /// GitHub search requires a query to name the kind of item, so issues and
  /// pull requests are searched apart.
  Future<List<TriageItem>> fetchQueue() async {
    final List<List<TriageItem>> found = await [
      for (final label in [needsTriageLabel, needsTeamInputLabel]) ...[
        _searchItems('repo:$a2uiRepository is:issue is:open label:"$label"'),
        _searchItems(
          'repo:$a2uiRepository is:pr is:open label:"$label" -draft:true',
        ),
        _searchItems(
          'repo:$genuiRepository is:pr is:open label:"$label" -draft:true',
        ),
      ],
    ].wait;
    final seen = <ItemRef>{};
    return [
      for (final items in found)
        for (final i in items)
          if (seen.add(i.ref)) i,
    ];
  }

  /// The items that match [query], a GitHub search query, from every page
  /// of results.
  Future<List<TriageItem>> _searchItems(String query) async {
    final items = <TriageItem>[];
    String? cursor;
    do {
      final Map<String, Object?> search = asMap(
        (await _client.graphql(searchQuery, {
          'query': query,
          'cursor': cursor,
        }))['search'],
      );
      // Several pull requests of a page can have further pages of files.
      // Only those take a place in a batch, so that they load together.
      final List<Map<String, Object?>> nodes = nodesOf(search);
      final List<int> paginated = [
        for (var i = 0; i < nodes.length; i++)
          if (nodes[i]['files'] != null &&
              nextCursorOf(nodes[i]['files']) != null)
            i,
      ];
      final List<Map<String, Object?>> expanded = await inBatches(
        paginated,
        (int i) => _withAllFiles(nodes[i]),
      );
      for (var i = 0; i < paginated.length; i++) {
        nodes[paginated[i]] = expanded[i];
      }
      items.addAll(nodes.map(TriageItem.fromGraphQL));
      cursor = nextCursorOf(search);
    } while (cursor != null);
    return items;
  }

  /// [node], an item of [searchQuery] or [itemQuery], with every file that a
  /// pull request changes. GitHub returns 100 files a page, and the node
  /// has the first page.
  Future<Map<String, Object?>> _withAllFiles(Map<String, Object?> node) async {
    Object? page = node['files'];
    if (page == null) return node;
    String? cursor = nextCursorOf(page);
    if (cursor == null) return node;
    final List<Map<String, Object?>> files = nodesOf(page);
    while (cursor != null) {
      // The pull request can be deleted or transferred after the first
      // page, and then it has no further pages.
      final Object? pr = (await _client.graphql(pullRequestFilesQuery, {
        'id': node['id'],
        'cursor': cursor,
      }))['node'];
      if (pr == null) break;
      final Object? next = asMap(pr)['files'];
      if (next == null) break;
      page = next;
      files.addAll(nodesOf(page));
      cursor = nextCursorOf(page);
    }
    // The files read, with no page to follow.
    return {
      ...node,
      'files': {
        ...asMap(page),
        'nodes': files,
        'pageInfo': const {'hasNextPage': false, 'endCursor': null},
      },
    };
  }

  /// The item that [item] refers to, or null if there is none.
  Future<TriageItem?> fetchItem(ItemRef item) async {
    final Map<String, Object?> data = await _client.graphql(itemQuery, {
      ..._variables(item.repository),
      'number': item.number,
    });
    final Object? node = asMap(data['repository'])['issueOrPullRequest'];
    return node == null
        ? null
        : TriageItem.fromGraphQL(await _withAllFiles(asMap(node)));
  }

  /// The labels, assignable people and open milestones of [name], such as
  /// `a2ui-project/a2ui`.
  Future<RepositoryInfo> fetchRepositoryInfo(String name) async {
    final Map<String, Object?> repository = asMap(
      (await _client.graphql(repositoryQuery, _variables(name)))['repository'],
    );
    final List<Map<String, Object?>> labels = nodesOf(repository['labels']);
    return RepositoryInfo(
      labels: [for (final label in labels) label['name']! as String],
      labelColors: {
        for (final label in labels)
          if (label['color'] case final String color)
            label['name']! as String: color,
      },
      assignableUsers: [
        for (final Map<String, Object?> user in nodesOf(
          repository['assignableUsers'],
        ))
          user['login']! as String,
      ]..sort(),
      milestones: {
        for (final Map<String, Object?> m in nodesOf(repository['milestones']))
          m['title']! as String: m['number']! as int,
      },
    );
  }

  /// Sets the milestone with [milestone] number on the item, or removes
  /// the item's milestone if [milestone] is null.
  Future<void> setMilestone(ItemRef item, int? milestone) =>
      _client.rest('PATCH', _issuePath(item), {'milestone': milestone});

  Future<void> postComment(ItemRef item, String body) =>
      _client.rest('POST', '${_issuePath(item)}/comments', {'body': body});

  /// Removes [labels], skipping the ones the item does not have.
  Future<void> removeLabels(ItemRef item, List<String> labels) async {
    for (final label in labels) {
      try {
        await _client.rest(
          'DELETE',
          '${_issuePath(item)}/labels/${Uri.encodeComponent(label)}',
        );
      } on GitHubException catch (e) {
        if (e.statusCode != 404) rethrow;
      }
    }
  }

  Future<void> addLabels(ItemRef item, List<String> labels) =>
      _client.rest('POST', '${_issuePath(item)}/labels', {'labels': labels});

  Future<void> removeAssignees(ItemRef item, List<String> logins) => _client
      .rest('DELETE', '${_issuePath(item)}/assignees', {'assignees': logins});

  /// Assigns [logins] to the item.
  ///
  /// GitHub skips the people it cannot assign without an error, so this
  /// throws a [GitHubException] that names them.
  Future<void> addAssignees(ItemRef item, List<String> logins) async {
    final Map<String, Object?> issue = asMap(
      await _client.rest('POST', '${_issuePath(item)}/assignees', {
        'assignees': logins,
      }),
    );
    final Set<String> assigned = {
      for (final Object? user in asList(issue['assignees']))
        (loginOf(user) ?? '').toLowerCase(),
    };
    final List<String> skipped = [
      for (final login in logins)
        if (!assigned.contains(login.toLowerCase())) login,
    ];
    if (skipped.isNotEmpty) {
      throw GitHubException(
        'GitHub did not assign ${skipped.join(', ')}. Only team members, and '
        'people who opened or commented on the item, can be assigned.',
      );
    }
  }

  /// Requests a review of the pull request [item] from [logins].
  Future<void> requestReviewers(ItemRef item, List<String> logins) =>
      _client.rest(
        'POST',
        'repos/${item.repository}/pulls/${item.number}/requested_reviewers',
        {'reviewers': logins},
      );

  /// Closes [item]: an issue with [closeAs], one of
  /// [TriageCloseReason.values], and a pull request without a reason.
  Future<void> close(
    TriageItem item,
    String closeAs, {
    int? duplicateOf,
  }) async {
    if (item.isPullRequest) {
      await _client.graphql(closePullRequestMutation, {'id': item.id});
      return;
    }
    String? duplicateId;
    if (closeAs == TriageCloseReason.duplicate && duplicateOf != null) {
      final Object? issue = asMap(
        (await _client.graphql(issueIdQuery, {
          ..._variables(item.repository),
          'number': duplicateOf,
        }))['repository'],
      )['issue'];
      if (issue == null) {
        throw GitHubException('#$duplicateOf is not an issue.');
      }
      duplicateId = asMap(issue)['id']! as String;
    }
    await _client.graphql(closeIssueMutation, {
      'id': item.id,
      'reason': closeAs.toUpperCase(),
      'duplicateOf': duplicateId,
    });
  }
}
