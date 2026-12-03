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

// Prints whom the analyses of the triage queue of a2ui-project/a2ui suggest
// to assign for triage. The triage bot reads it to spread its next
// suggestions between the people who know an area.
//
// Usage, from the repository root:
//
//   dart run tools/internal/triage/pkgs/shared/bin/suggested_assignments.dart
//
// The output is a JSON array with one `{"login": ..., "items": [...]}` entry
// per person, the person with the most items first. The items are the URLs
// of the open items with `status: needs-triage` whose latest analysis adds
// `status: assigned-for-triage` and has the person among the assignees. A
// person without such items has no entry. It reads GitHub with
// `GITHUB_TOKEN` or `GH_TOKEN`, or else with the token of the account that
// `gh` is logged in to.
//
// It exits with code 1, and prints no JSON, if it cannot read the items.

import 'dart:convert';
import 'dart:io';

import 'package:shared/shared.dart';

Future<void> main() async {
  final client = GitHubClient(token: await findGitHubToken());
  try {
    final Map<String, List<String>> assignments = await suggestedAssignments(
      RestItemReader(client, a2uiRepository),
      errorLog: stderr,
    );
    stdout.writeln(
      const JsonEncoder.withIndent('  ').convert([
        for (final MapEntry(key: login, value: items) in assignments.entries)
          {'login': login, 'items': items},
      ]),
    );
  } on GitHubException catch (e) {
    stderr.writeln(e.message);
    exitCode = 1;
  } finally {
    client.close();
  }
}
