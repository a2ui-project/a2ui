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

/// The arguments of `bin/triage_experts.dart`: the number of the item, the
/// path of its area, and the experts that the run already suggested for
/// other items.
typedef ExpertArgs = ({
  int item,
  String path,
  List<({int item, String login})> suggestedInRun,
});

/// How to run `bin/triage_experts.dart`.
const String expertUsage =
    'Usage: dart run tools/internal/triage/pkgs/shared/bin/triage_experts.dart '
    '<number> <path> [<number>=<login>]...';

final RegExp _number = RegExp(r'^#?(\d+)$');

final RegExp _suggestion = RegExp(r'^#?(\d+)=@?([A-Za-z0-9-]+)$');

/// Reads the arguments of `bin/triage_experts.dart` from [args].
///
/// Throws a [FormatException] that says what is wrong.
ExpertArgs parseExpertArgs(List<String> args) {
  if (args.length < 2) {
    throw const FormatException('Give the number of the item and a path.');
  }
  final RegExpMatch? number = _number.firstMatch(args[0]);
  if (number == null) {
    throw FormatException("'${args[0]}' is not the number of an item.");
  }
  // GitHub takes the path of a folder without slashes around it.
  final String path = args[1].replaceAll(RegExp(r'^/+|/+$'), '');
  if (path.isEmpty) {
    throw const FormatException(
      'The path is empty. Give the folder of the area.',
    );
  }
  return (
    item: int.parse(number[1]!),
    path: path,
    suggestedInRun: [
      for (final String arg in args.skip(2))
        switch (_suggestion.firstMatch(arg)) {
          final RegExpMatch match => (
            item: int.parse(match[1]!),
            login: match[2]!,
          ),
          null => throw FormatException(
            "'$arg' is not an earlier suggestion, as in '123=octocat'.",
          ),
        },
    ],
  );
}
