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

import 'dart:ffi' show Abi;
import 'dart:io' as io;

import 'analytics_environment.dart';

/// Allowlisted command outcomes reported on analytics events.
enum CommandOutcome {
  /// The command exited with code 0.
  success('success'),

  /// A validation command completed on readable input and exited with code 1.
  validationFailed('validation_failed'),

  /// The command exited with a non-zero code other than [usageError] or
  /// [validationFailed].
  failure('failure'),

  /// The command exited with code 64 due to invalid arguments.
  usageError('usage_error');

  /// Wire value sent for the `outcome` event parameter.
  final String label;

  const CommandOutcome(this.label);

  /// Maps a CLI [exitCode] to an allowlisted [CommandOutcome].
  static CommandOutcome fromExitCode(int exitCode) => switch (exitCode) {
    0 => success,
    64 => usageError,
    _ => failure,
  };
}

/// Allowlisted target languages reported for `codegen` invocations.
enum CodegenLanguage {
  python('python'),
  other('other');

  /// Wire value sent for the `lang` event parameter.
  final String label;

  const CodegenLanguage(this.label);

  /// Maps a `--lang` option [value] to an allowlisted [CodegenLanguage].
  static CodegenLanguage fromFlag(String value) =>
      value == 'python' ? python : other;
}

/// Allowlisted operating systems reported on analytics events.
enum OperatingSystem {
  linux('linux'),
  macos('macos'),
  windows('windows'),
  other('other');

  /// Wire value sent for the `os` event parameter.
  final String label;

  const OperatingSystem(this.label);

  /// Resolves the host operating system to an allowlisted [OperatingSystem].
  static OperatingSystem detect([String? operatingSystem]) =>
      switch (operatingSystem ?? io.Platform.operatingSystem) {
        'linux' => linux,
        'macos' => macos,
        'windows' => windows,
        _ => other,
      };
}

/// Allowlisted CPU architectures reported on analytics events.
enum CpuArchitecture {
  x64('x64'),
  arm64('arm64'),
  other('other');

  /// Wire value sent for the `arch` event parameter.
  final String label;

  const CpuArchitecture(this.label);

  /// Resolves the host ABI to an allowlisted [CpuArchitecture].
  static CpuArchitecture detect([Abi? abi]) => switch (abi ?? Abi.current()) {
    Abi.linuxX64 || Abi.macosX64 || Abi.windowsX64 => x64,
    Abi.linuxArm64 || Abi.macosArm64 || Abi.windowsArm64 => arm64,
    _ => other,
  };
}

/// Allowlisted distribution channels reported on analytics events.
enum InstallChannel {
  releaseBinary('release_binary'),
  pub('pub'),
  npm('npm'),
  other('other');

  /// Wire value sent for the `install_channel` event parameter.
  final String label;

  const InstallChannel(this.label);

  /// Maps a channel string to an allowlisted [InstallChannel].
  static InstallChannel fromString(String value) => switch (value) {
    'release_binary' => releaseBinary,
    'pub' => pub,
    'npm' => npm,
    _ => other,
  };
}

/// Detects the [InstallChannel] from where the running program lives.
///
/// Returns [InstallChannel.pub] for the two layouts that installs from
/// pub.dev use: a `global_packages` segment in [scriptUri]
/// (`dart pub global activate`), or `app-bundles/<package>/hosted` in
/// [resolvedExecutable] (`dart install`). Returns [InstallChannel.other]
/// otherwise.
InstallChannel detectInstallChannel(
  Uri? scriptUri, {
  String? resolvedExecutable,
}) {
  final List<String> scriptSegments = scriptUri == null
      ? const <String>[]
      : scriptUri.pathSegments;
  if (scriptSegments.contains('global_packages')) {
    return InstallChannel.pub;
  }
  final List<String> executableSegments = resolvedExecutable == null
      ? const <String>[]
      : resolvedExecutable.split(RegExp(r'[/\\]'));
  final int bundles = executableSegments.indexOf('app-bundles');
  if (bundles >= 0 &&
      bundles + 2 < executableSegments.length &&
      executableSegments[bundles + 2] == 'hosted') {
    return InstallChannel.pub;
  }
  return InstallChannel.other;
}

/// Common environment fields attached to every analytics event.
final class AnalyticsCommonProperties {
  /// Compiled CLI version string.
  final String cliVersion;

  /// Host operating system.
  final OperatingSystem os;

  /// Host CPU architecture.
  final CpuArchitecture arch;

  /// Distribution channel used to install the binary.
  final InstallChannel installChannel;

  /// Whether stdin and stdout are attached to a terminal.
  final bool interactive;

  /// Detected AI coding agent, or [AiAgent.none].
  final AiAgent aiAgent;

  /// Creates an [AnalyticsCommonProperties].
  const AnalyticsCommonProperties({
    required this.cliVersion,
    required this.os,
    required this.arch,
    required this.installChannel,
    required this.interactive,
    required this.aiAgent,
  });

  /// Serializes these fields as event parameters.
  Map<String, Object> toParams() => <String, Object>{
    'cli_version': cliVersion,
    'os': os.label,
    'arch': arch.label,
    'install_channel': installChannel.label,
    'interactive': interactive,
    'ai_agent': aiAgent.label,
  };
}

/// Typed analytics event with fixed parameter keys and allowlisted values.
sealed class AnalyticsEvent {
  /// Creates an [AnalyticsEvent].
  const AnalyticsEvent();

  /// Wire event name.
  String get name;

  /// Positive engagement duration in milliseconds required on GA4 events.
  int get engagementTimeMsec;

  /// Serializes event-specific parameters.
  Map<String, Object> toParams();
}

/// Event emitted when a CLI command completes.
final class CommandFinishedEvent extends AnalyticsEvent {
  /// Registered command name or `'unknown'`.
  final String command;

  /// Outcome of the command execution.
  final CommandOutcome outcome;

  /// Command execution duration in milliseconds.
  final int durationMs;

  /// Target language for `codegen` runs, or `null` for other commands.
  final CodegenLanguage? lang;

  /// Value of `--fatal-warnings` for `lint` runs, or `null` for other commands.
  final bool? fatalWarnings;

  /// Creates a [CommandFinishedEvent].
  const CommandFinishedEvent({
    required this.command,
    required this.outcome,
    required this.durationMs,
    this.lang,
    this.fatalWarnings,
  });

  @override
  String get name => 'command_finished';

  @override
  int get engagementTimeMsec => durationMs < 1 ? 1 : durationMs;

  @override
  Map<String, Object> toParams() => <String, Object>{
    'command': command,
    'outcome': outcome.label,
    'duration_ms': durationMs < 0 ? 0 : durationMs,
    if (lang != null) 'lang': lang!.label,
    'fatal_warnings': ?fatalWarnings,
  };
}

/// Event emitted when the user enables or disables analytics.
final class AnalyticsEnabledEvent extends AnalyticsEvent {
  /// `true` on opt-in and `false` on opt-out.
  final bool enabled;

  /// Creates an [AnalyticsEnabledEvent].
  const AnalyticsEnabledEvent({required this.enabled});

  @override
  String get name => 'analytics_enabled';

  @override
  int get engagementTimeMsec => 1;

  @override
  Map<String, Object> toParams() => <String, Object>{'enabled': enabled};
}
