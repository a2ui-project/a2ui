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

import 'github_client.dart';

/// What a pull request changes: the lines it adds and removes, and its
/// files.
///
/// The triage UI and the analysis comments show it as [linesLine] and
/// [filesLine]. See `blueprints/core.blueprint.md`.
final class PrChanges {
  const PrChanges({
    this.additions = 0,
    this.deletions = 0,
    this.files = const [],
  });

  /// How many lines the pull request adds.
  final int additions;

  /// How many lines the pull request removes.
  final int deletions;

  /// The paths of the files that the pull request changes.
  final List<String> files;

  /// The lines that the pull request adds and removes, as in
  /// "Lines: +25 / -11".
  String get linesLine => 'Lines: +$additions / -$deletions';

  /// How many of the [files] have each extension, as in
  /// "Files: 25 ts, 11 json": the most frequent extension first, and
  /// extensions with as many files in alphabetical order.
  ///
  /// The extension is in lower case, without the dot. A file without one,
  /// such as `LICENSE` or `.gitignore`, counts under "without extension",
  /// which comes before the extensions with as many files. A pull request
  /// that changes no files has "Files: none".
  String get filesLine {
    // By extension, which is empty for a file without one.
    final counts = <String, int>{};
    for (final String path in files) {
      final String name = path.split('/').last;
      final int dot = name.lastIndexOf('.');
      final String extension = dot > 0
          ? name.substring(dot + 1).toLowerCase()
          : '';
      counts[extension] = (counts[extension] ?? 0) + 1;
    }
    if (counts.isEmpty) return 'Files: none';
    final List<String> extensions = counts.keys.toList()
      ..sort((a, b) {
        final int byCount = counts[b]!.compareTo(counts[a]!);
        return byCount != 0 ? byCount : a.compareTo(b);
      });
    final List<String> parts = [
      for (final String extension in extensions)
        '${counts[extension]} '
            '${extension.isEmpty ? 'without extension' : extension}',
    ];
    return 'Files: ${parts.join(', ')}';
  }
}

/// The URL of the pull request with [number] in [repository], such as
/// `a2ui-project/a2ui`, and what it changes, read from GitHub with [client].
///
/// Throws a [GitHubException] if [number] is not a pull request.
Future<({String url, PrChanges changes})> fetchPrChanges(
  GitHubClient client,
  String repository,
  int number,
) async {
  final path = 'repos/$repository/pulls/$number';
  final Map<String, Object?> pr;
  try {
    pr = await client.rest('GET', path) as Map<String, Object?>;
  } on GitHubException catch (e) {
    if (e.statusCode != 404) rethrow;
    throw GitHubException(
      '#$number is not a pull request in $repository.',
      statusCode: 404,
    );
  }
  return (
    url: pr['html_url']! as String,
    changes: PrChanges(
      additions: pr['additions']! as int,
      deletions: pr['deletions']! as int,
      files: [
        for (final Object? page in await client.restPages(
          '$path/files?per_page=100',
        ))
          for (final Object? file in page! as List<Object?>)
            (file! as Map<String, Object?>)['filename']! as String,
      ],
    ),
  );
}
