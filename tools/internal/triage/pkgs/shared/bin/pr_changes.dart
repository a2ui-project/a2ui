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

// Prints what each given pull request of a2ui-project/a2ui changes, in the
// two lines that the triage UI shows. The triage bot copies them into its
// analysis comment.
//
// Usage, from the repository root:
//
//   dart run tools/internal/triage/pkgs/shared/bin/pr_changes.dart <number>...
//
// The output is a JSON array with one entry per pull request, in the order
// given:
//
//   url: the pull request.
//   lines: the lines it adds and removes, as in "Lines: +67 / -5".
//   files: how many files of each extension it changes, the most frequent
//     extension first, as in "Files: 2 ts, 1 md".
//
// It reads GitHub with `GITHUB_TOKEN` or `GH_TOKEN`, or else with the token
// of the account that `gh` is logged in to.
//
// It exits with code 1, and prints no JSON, if it cannot read a pull
// request, for example because the number is an issue.

import 'dart:convert';
import 'dart:io';

import 'package:shared/shared.dart';

const String _usage =
    'Usage: dart run tools/internal/triage/pkgs/shared/bin/pr_changes.dart '
    '<number>...';

final RegExp _number = RegExp(r'^#?(\d+)$');

Future<void> main(List<String> args) async {
  final List<int> numbers = [
    for (final String arg in args)
      if (_number.firstMatch(arg) case final RegExpMatch match)
        int.parse(match[1]!),
  ];
  if (args.isEmpty || numbers.length != args.length) {
    stderr.writeln('Give the numbers of the pull requests.\n$_usage');
    exitCode = 2;
    return;
  }

  GitHubClient? client;
  try {
    final GitHubClient github = client = GitHubClient(
      token: await findGitHubToken(),
    );
    final List<({String url, PrChanges changes})> prs = await inBatches(
      numbers,
      (int number) => fetchPrChanges(github, a2uiRepository, number),
    );
    stdout.writeln(
      const JsonEncoder.withIndent('  ').convert([
        for (final pr in prs)
          {
            'url': pr.url,
            'lines': pr.changes.linesLine,
            'files': pr.changes.filesLine,
          },
      ]),
    );
  } on GitHubException catch (e) {
    stderr.writeln(e.message);
    exitCode = 1;
  } finally {
    client?.close();
  }
}
