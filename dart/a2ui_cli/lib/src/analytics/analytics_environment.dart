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

import 'dart:io' as io;

import 'package:path/path.dart' as p;

/// Environment variable that disables CLI analytics when set to a truthy value.
const String disableAnalyticsEnvVar = 'A2UI_DISABLE_ANALYTICS';

/// Community-standard environment variable that disables CLI analytics.
const String doNotTrackEnvVar = 'DO_NOT_TRACK';

/// CLI flag that suppresses analytics for a single invocation.
const String suppressAnalyticsFlag = '--suppress-analytics';

/// Allowlisted AI coding agent identifiers reported on analytics events.
enum AiAgent {
  aider('Aider'),
  amp('Amp'),
  antigravity('Antigravity'),
  augment('Augment'),
  claudeCode('Claude Code'),
  codex('Codex'),
  copilot('Copilot'),
  cursor('Cursor'),
  devin('Devin'),
  gemini('Gemini'),
  openCode('OpenCode'),
  pi('Pi'),
  replit('Replit'),
  other('other'),
  none('none');

  /// Wire value sent for the `ai_agent` event parameter.
  final String label;

  const AiAgent(this.label);

  /// Detects the AI coding agent executing the process from [environment].
  ///
  /// Free-text values in `AGENT` or `AI_AGENT` are mapped to [AiAgent.other]
  /// and never returned verbatim. Returns [AiAgent.none] when no known agent
  /// variable is present.
  static AiAgent detect(Map<String, String> environment) {
    if (environment.containsKey('CLAUDECODE') ||
        environment.containsKey('CLAUDE_CODE') ||
        environment.containsKey('CLAUDE_CODE_IS_COWORK')) {
      return claudeCode;
    }

    if (environment.containsKey('ANTIGRAVITY_AGENT')) {
      return antigravity;
    }

    if (environment.containsKey('GEMINI_AGENT') ||
        environment.containsKey('GEMINI_CLI')) {
      return gemini;
    }

    final String? cursorAgent = environment['CURSOR_AGENT']?.trim();
    if ((cursorAgent != null &&
            cursorAgent.isNotEmpty &&
            cursorAgent != '0' &&
            cursorAgent.toLowerCase() != 'false') ||
        environment['CURSOR_EXTENSION_HOST_ROLE'] == 'agent-exec') {
      return cursor;
    }

    if (environment.keys.any(
      (String key) =>
          key.startsWith('COPILOT_') || key.startsWith('GITHUB_COPILOT'),
    )) {
      return copilot;
    }

    if (environment.containsKey('AIDER') ||
        environment.keys.any((String key) => key.startsWith('AIDER_'))) {
      return aider;
    }

    if (environment.containsKey('DEVIN') ||
        environment.containsKey('DEVIN_WORKSPACE_ID')) {
      return devin;
    }

    if (environment.containsKey('AMP_CURRENT_THREAD_ID')) {
      return amp;
    }

    if (environment.containsKey('AUGMENT_AGENT')) {
      return augment;
    }

    if (environment.containsKey('CODEX_CI') ||
        environment.containsKey('CODEX_SANDBOX') ||
        environment.containsKey('CODEX_THREAD_ID')) {
      return codex;
    }

    if (environment.containsKey('OPENCODE') ||
        environment.containsKey('OPENCODE_CLIENT')) {
      return openCode;
    }

    if (environment.containsKey('PI_CODING_AGENT')) {
      return pi;
    }

    if (environment.containsKey('REPL_ID')) {
      return replit;
    }

    final String? agent = environment['AGENT'];
    if (agent != null && agent.isNotEmpty) {
      return other;
    }

    final String? aiAgent = environment['AI_AGENT'];
    if (aiAgent != null && aiAgent.isNotEmpty) {
      return other;
    }

    if (environment.containsKey('SWE_AGENT')) {
      return other;
    }

    return none;
  }
}

/// Returns `true` when [environment] indicates an automated CI or bot runner.
bool isCiEnvironment(Map<String, String> environment) {
  return _isTruthyEnvValue(environment['BOT']) ||
      _isTruthyEnvValue(environment['CI']) ||
      environment['TRAVIS'] == 'true' ||
      environment['CONTINUOUS_INTEGRATION'] == 'true' ||
      environment.containsKey('APPVEYOR') ||
      environment.containsKey('BUILDKITE') ||
      environment.containsKey('BUILDBOT_BUILDERNAME') ||
      environment.containsKey('CIRCLECI') ||
      environment.containsKey('CIRRUS_CI') ||
      (environment.containsKey('AWS_REGION') &&
          environment.containsKey('CODEBUILD_INITIATOR')) ||
      environment.containsKey('JENKINS_URL') ||
      environment.containsKey('GITHUB_ACTIONS') ||
      environment.containsKey('GITLAB_CI') ||
      environment['CHROME_HEADLESS'] == '1' ||
      environment.containsKey('SWARMING_TASK_ID') ||
      environment.containsKey('TF_BUILD') ||
      environment.containsKey('AZURE_HTTP_USER_AGENT');
}

/// Returns `true` when [disableAnalyticsEnvVar] or [doNotTrackEnvVar] disables
/// analytics in [environment].
bool isAnalyticsDisabledByEnvironment(Map<String, String> environment) {
  return _isTruthyEnvValue(environment[disableAnalyticsEnvVar]) ||
      _isTruthyEnvValue(environment[doNotTrackEnvVar]);
}

bool _isTruthyEnvValue(String? rawValue) {
  if (rawValue == null) {
    return false;
  }
  final String normalized = rawValue.trim().toLowerCase();
  return normalized.isNotEmpty && normalized != '0' && normalized != 'false';
}

/// Returns `true` when [args] contains [suppressAnalyticsFlag] or a
/// `--suppress-analytics=<value>` argument before any `--` separator.
bool hasSuppressAnalyticsFlag(List<String> args) {
  for (final arg in args) {
    if (arg == '--') {
      return false;
    }
    if (arg == suppressAnalyticsFlag ||
        arg.startsWith('$suppressAnalyticsFlag=')) {
      return true;
    }
  }
  return false;
}

/// Resolves the per-user state directory (`~/.a2ui` on Unix/macOS,
/// `%APPDATA%\a2ui` on Windows).
///
/// Returns `null` when the platform home variable is unset, empty, or points
/// to a directory that does not exist.
io.Directory? resolveAnalyticsStateDirectory({
  required Map<String, String> environment,
  bool? isWindows,
}) {
  final bool windows = isWindows ?? io.Platform.isWindows;
  final String? baseDirPath;
  final String childName;
  if (windows) {
    baseDirPath = environment['APPDATA'];
    childName = 'a2ui';
  } else {
    baseDirPath = environment['HOME'];
    childName = '.a2ui';
  }

  if (baseDirPath == null || baseDirPath.trim().isEmpty) {
    return null;
  }

  try {
    final baseDir = io.Directory(baseDirPath);
    if (!baseDir.existsSync()) {
      return null;
    }
    return io.Directory(p.join(baseDir.path, childName));
  } on io.FileSystemException {
    return null;
  }
}
