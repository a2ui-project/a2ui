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

import 'package:logging/logging.dart';
import 'package:url_launcher/url_launcher.dart';

final Logger _logger = Logger('openLink');

/// Opens [href], a web link, with the platform's default handler.
///
/// A link that cannot be parsed or opened is logged and dropped: tapping a
/// broken link should do nothing, not tear down the widget it sits in. Links
/// come from Markdown the model writes, where the text can hide the target,
/// so only `http` and `https` links open: not local files or other apps.
Future<void> openLink(String? href) async {
  if (href == null || href.isEmpty) return;

  final Uri? url = Uri.tryParse(href);
  if (url == null || !(url.isScheme('https') || url.isScheme('http'))) {
    _logger.warning('Ignoring a markdown link that is not a web URL: $href');
    return;
  }

  try {
    if (!await launchUrl(url)) {
      _logger.warning('Could not open $url.');
    }
  } catch (exception, stackTrace) {
    _logger.warning('Could not open $url.', exception, stackTrace);
  }
}
