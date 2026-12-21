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

import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:ui/src/model/triage_item.dart';
import 'package:ui/src/model/triage_service.dart';

import '../../support/fake_github.dart';

void main() {
  // GitHub returns the files of a pull request 100 a page.
  final List<String> files = [for (var i = 0; i < 250; i++) 'lib/file_$i.dart'];
  late TriageService service;

  setUp(() {
    service = FakeGitHub([
      itemNode(20, pr: true, files: files),
      itemNode(21, pr: true, files: files.sublist(0, 100)),
      itemNode(10),
    ]).service();
  });

  test(
    'fetchQueue reads the files of a pull request from every page',
    () async {
      final List<TriageItem> queue = await service.fetchQueue();

      expect(
        {for (final i in queue) i.number: i.changedFiles},
        {10: isEmpty, 20: files, 21: files.sublist(0, 100)},
      );
    },
  );

  test('fetchQueue reads the further pages of the files of the pull requests '
      'of a page at the same time', () async {
    final github = FakeGitHub([
      itemNode(20, pr: true, files: files),
      itemNode(22, pr: true, files: files),
    ])..holdFiles = Completer<void>();

    final Future<List<TriageItem>> queue = github.service().fetchQueue();
    await pumpEventQueue();
    expect(github.filesRequestsOnHold, 2);

    github.holdFiles!.complete();
    expect(
      {for (final i in await queue) i.number: i.changedFiles},
      {20: files, 22: files},
    );
  });

  test('fetchQueue gives the further pages of files places in a batch only '
      'to the pull requests that have them', () async {
    final github = FakeGitHub([
      itemNode(20, pr: true, files: files),
      for (var n = 30; n < 40; n++) itemNode(n),
      itemNode(22, pr: true, files: files),
    ])..holdFiles = Completer<void>();

    final Future<List<TriageItem>> queue = github.service().fetchQueue();
    await pumpEventQueue();
    expect(github.filesRequestsOnHold, 2);

    github.holdFiles!.complete();
    expect((await queue).length, 12);
  });

  test('fetchQueue keeps the files read of a pull request that is deleted '
      'after its first page', () async {
    final github = FakeGitHub([
      itemNode(20, pr: true, files: files),
      itemNode(10),
    ])..deletedAfterFirstPage = {20};

    expect(
      {
        for (final i in await github.service().fetchQueue())
          i.number: i.changedFiles,
      },
      {10: isEmpty, 20: files.sublist(0, 100)},
    );
  });

  test('fetchItem reads the files of a pull request from every page', () async {
    expect((await service.fetchItem(a2ui(20)))!.changedFiles, files);
    expect(
      (await service.fetchItem(a2ui(21)))!.changedFiles,
      files.sublist(0, 100),
    );
    expect((await service.fetchItem(a2ui(10)))!.changedFiles, isEmpty);
  });
}
