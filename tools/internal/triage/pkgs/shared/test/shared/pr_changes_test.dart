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

import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared/shared.dart';
import 'package:test/test.dart';

const String _pull = '/repos/a2ui-project/a2ui/pulls/7';

/// A client whose GitHub answers each request with [respond], and records
/// the paths of the requests, with their queries, in [requests].
GitHubClient clientWith(
  List<String> requests,
  http.Response Function(http.Request request) respond,
) => GitHubClient(
  token: 'token',
  httpClient: MockClient((request) async {
    requests.add(
      request.url.hasQuery
          ? '${request.url.path}?${request.url.query}'
          : request.url.path,
    );
    return respond(request);
  }),
);

http.Response json(Object? body, {Map<String, String> headers = const {}}) =>
    http.Response(jsonEncode(body), 200, headers: headers);

void main() {
  group('PrChanges.linesLine', () {
    test('has the lines that the pull request adds and removes', () {
      expect(
        const PrChanges(additions: 67, deletions: 5).linesLine,
        'Lines: +67 / -5',
      );
    });

    test('has zeros for a pull request that changes no lines', () {
      expect(const PrChanges().linesLine, 'Lines: +0 / -0');
    });
  });

  group('PrChanges.filesLine', () {
    String line(List<String> files) => PrChanges(files: files).filesLine;

    test('has the most frequent extension first, and extensions with as '
        'many files in alphabetical order', () {
      expect(
        line([
          'docs/guide.md',
          'src/a.ts',
          'package.json',
          'src/b.ts',
          'CHANGELOG.md',
          'src/c.ts',
          'pubspec.yaml',
        ]),
        'Files: 3 ts, 2 md, 1 json, 1 yaml',
      );
    });

    test('takes the extension after the last dot of the file name, in lower '
        'case', () {
      expect(
        line(['a.test.ts', 'v1.0/b.d.ts', 'README.MD', '.eslintrc.json']),
        'Files: 2 ts, 1 json, 1 md',
      );
    });

    test('counts files without an extension together', () {
      expect(
        line(['LICENSE', '.gitignore', 'v1.0/Makefile', 'a.ts']),
        'Files: 3 without extension, 1 ts',
      );
    });

    test('has the files without an extension before the extensions with as '
        'many files', () {
      expect(
        line(['lib/a.dart', 'lib/b.dart', 'README.md', 'LICENSE']),
        'Files: 2 dart, 1 without extension, 1 md',
      );
    });

    test('says that the pull request changes no files', () {
      expect(line([]), 'Files: none');
    });
  });

  group('fetchPrChanges', () {
    test('reads the URL, the lines and every page of the files', () async {
      final requests = <String>[];
      final GitHubClient client = clientWith(
        requests,
        (request) => switch (request.url.path) {
          _pull => json({
            'html_url': 'https://github.com/a2ui-project/a2ui/pull/7',
            'additions': 67,
            'deletions': 5,
          }),
          '$_pull/files' when request.url.queryParameters['page'] == '2' =>
            json([
              {'filename': 'README.md'},
            ]),
          '$_pull/files' => json(
            [
              {'filename': 'src/a.ts'},
              {'filename': 'src/b.ts'},
            ],
            headers: {
              'link':
                  '<https://api.github.com$_pull/files?per_page=100&page=2>; '
                  'rel="next"',
            },
          ),
          _ => http.Response('', 404),
        },
      );

      final ({String url, PrChanges changes}) pr = await fetchPrChanges(
        client,
        a2uiRepository,
        7,
      );

      expect(pr.url, 'https://github.com/a2ui-project/a2ui/pull/7');
      expect(pr.changes.linesLine, 'Lines: +67 / -5');
      expect(pr.changes.files, ['src/a.ts', 'src/b.ts', 'README.md']);
      expect(pr.changes.filesLine, 'Files: 2 ts, 1 md');
      expect(requests, [
        _pull,
        '$_pull/files?per_page=100',
        '$_pull/files?per_page=100&page=2',
      ]);
    });

    test('says that an issue is not a pull request', () async {
      final GitHubClient client = clientWith(
        [],
        (_) => http.Response(jsonEncode({'message': 'Not Found'}), 404),
      );

      await expectLater(
        fetchPrChanges(client, a2uiRepository, 7),
        throwsA(
          isA<GitHubException>().having(
            (e) => e.message,
            'message',
            '#7 is not a pull request in a2ui-project/a2ui.',
          ),
        ),
      );
    });

    test('passes on other failures of GitHub', () async {
      final GitHubClient client = clientWith(
        [],
        (_) => http.Response(jsonEncode({'message': 'Server Error'}), 500),
      );

      await expectLater(
        fetchPrChanges(client, a2uiRepository, 7),
        throwsA(
          isA<GitHubException>().having(
            (e) => e.message,
            'message',
            'GitHub answered 500: Server Error',
          ),
        ),
      );
    });
  });
}
