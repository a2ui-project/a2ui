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

import 'package:shared/triage_experts.dart';
import 'package:test/test.dart';

void main() {
  test('reads the item and the path', () {
    final ExpertArgs args = parseExpertArgs(['12', 'dart/a2ui_flutter']);

    expect(args.item, 12);
    expect(args.path, 'dart/a2ui_flutter');
    expect(args.suggestedInRun, isEmpty);
  });

  test('reads the earlier suggestions of the run', () {
    final ExpertArgs args = parseExpertArgs([
      '#12',
      'docs/site',
      '7=octocat',
      '#8=@hubot-2',
    ]);

    expect(args.item, 12);
    expect(args.suggestedInRun, [
      (item: 7, login: 'octocat'),
      (item: 8, login: 'hubot-2'),
    ]);
  });

  test('takes the slashes around the path away', () {
    expect(parseExpertArgs(['12', '/dart/a2ui_core/']).path, 'dart/a2ui_core');
  });

  group('fails for', () {
    void fails(List<String> args, String message) => expect(
      () => parseExpertArgs(args),
      throwsA(
        isA<FormatException>().having((e) => e.message, 'message', message),
      ),
    );

    test('a missing item or path', () {
      fails([], 'Give the number of the item and a path.');
      fails(['12'], 'Give the number of the item and a path.');
    });

    test('an item that is not a number', () {
      fails(
        ['https://github.com/a2ui-project/a2ui/issues/12', 'docs'],
        "'https://github.com/a2ui-project/a2ui/issues/12' is not the number "
        'of an item.',
      );
    });

    test('an empty path', () {
      fails(['12', '/'], 'The path is empty. Give the folder of the area.');
    });

    test('an earlier suggestion without an item or a login', () {
      fails([
        '12',
        'docs',
        'octocat',
      ], "'octocat' is not an earlier suggestion, as in '123=octocat'.");
      fails([
        '12',
        'docs',
        '7=',
      ], "'7=' is not an earlier suggestion, as in '123=octocat'.");
    });
  });
}
