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

// Prints the experts that the triage bot can suggest to assign an item of
// a2ui-project/a2ui to for triage, in the order that spreads the items
// between the team members who know the area.
//
// Usage, from the repository root:
//
//   dart run tools/internal/triage/pkgs/shared/bin/triage_experts.dart \
//     <number> <path> [<number>=<login>]...
//
// <number> is the item, and <path> the folder of its area, such as
// `dart/a2ui_flutter`. Each <number>=<login> is an expert that the same run
// of the triage bot already suggested for another item, so that it counts
// whether or not its analysis is posted.
//
// The output is a JSON object:
//
//   commits: how many of the latest commits to <path> were read, 20 at most.
//   experts: the team members who wrote at least 2 of them, or else at least
//     1, without the item's author. Each has its `login`, how many of the
//     commits it wrote in `commits`, how many other items of the triage
//     queue are suggested for it for triage in `suggested`, and how many
//     other open items it is assigned to for triage in `assigned`. The
//     expert to suggest is first: the one with the lowest `suggested`, then
//     the lowest `assigned`, then the highest `commits`, then the latest
//     commit.
//
// It reads GitHub with `GITHUB_TOKEN` or `GH_TOKEN`, or else with the token
// of the account that `gh` is logged in to.
//
// It exits with code 2 for wrong arguments, and with code 1, printing no
// JSON, if it cannot read GitHub.

import 'dart:convert';
import 'dart:io';

import 'package:shared/shared.dart';
import 'package:shared/triage_experts.dart';

Future<void> main(List<String> arguments) async {
  final ExpertArgs args;
  try {
    args = parseExpertArgs(arguments);
  } on FormatException catch (e) {
    stderr.writeln('${e.message}\n$expertUsage');
    exitCode = 2;
    return;
  }

  GitHubClient? client;
  try {
    client = GitHubClient(token: await findGitHubToken());
    final TriageExperts result = await triageExperts(
      RestExpertsGitHub(client, a2uiRepository),
      item: args.item,
      path: args.path,
      suggestedInRun: args.suggestedInRun,
      errorLog: stderr,
    );
    stdout.writeln(
      const JsonEncoder.withIndent('  ').convert({
        'path': args.path,
        'commits': result.commits,
        'experts': result.experts,
      }),
    );
  } on GitHubException catch (e) {
    stderr.writeln(e.message);
    exitCode = 1;
  } finally {
    client?.close();
  }
}
