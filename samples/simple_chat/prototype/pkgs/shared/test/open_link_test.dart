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

import 'package:flutter_test/flutter_test.dart';
import 'package:url_launcher_platform_interface/url_launcher_platform_interface.dart';

import 'package:shared_ui/shared_ui.dart';

import 'fake_url_launcher.dart';

void main() {
  late FakeUrlLauncher launcher;

  setUp(() {
    launcher = FakeUrlLauncher();
    UrlLauncherPlatform.instance = launcher;
  });

  test('opens web links', () async {
    await openLink('https://example.com/slim');
    await openLink('http://example.com/eco');

    expect(launcher.launched, [
      'https://example.com/slim',
      'http://example.com/eco',
    ]);
  });

  test('drops links that are missing, broken or not on the web', () async {
    for (final String? href in [
      null,
      '',
      'http://[broken',
      'file:///etc/hosts',
      'smb://server/share',
      'tel:123',
    ]) {
      await openLink(href);
    }

    expect(launcher.launched, isEmpty);
  });
}
