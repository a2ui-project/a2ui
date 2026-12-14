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

/// Allowlisted command outcomes mapped from CLI exit codes.
enum CommandOutcome {
  success('success'),
  failure('failure'),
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
      : _splitPath(scriptUri.path);
  if (scriptSegments.contains('global_packages')) {
    return InstallChannel.pub;
  }
  final List<String> executableSegments = resolvedExecutable == null
      ? const <String>[]
      : _splitPath(resolvedExecutable);
  final int bundles = executableSegments.indexOf('app-bundles');
  if (bundles >= 0 &&
      bundles + 2 < executableSegments.length &&
      executableSegments[bundles + 2] == 'hosted') {
    return InstallChannel.pub;
  }
  return InstallChannel.other;
}

List<String> _splitPath(String path) =>
    Uri.decodeComponent(path).split(RegExp(r'[/\\]'));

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

/// Longest string value Google Analytics accepts for an event parameter.
const int _maxParamLength = 100;

final RegExp _stackFramePattern = RegExp(
  r'\(((?:package|dart):[A-Za-z0-9_./\-]+):(\d+)(?::\d+)?\)\s*$',
);

/// Returns the runtime type name of [error] for the `exception_type` event
/// parameter.
String exceptionTypeLabel(Object error) {
  final typeName = error.runtimeType.toString();
  return typeName.length <= _maxParamLength
      ? typeName
      : typeName.substring(0, _maxParamLength);
}

/// Returns one source location from [stackTrace] for the `exception_frame`
/// event parameter, as `<library URI>:<line>`, or `null` when no frame
/// qualifies.
///
/// Only frames in `package:` and `dart:` libraries qualify, because other
/// URIs are file paths on the user's machine. The first frame in an A2UI
/// package is preferred over frames above it.
String? exceptionFrameLabel(StackTrace stackTrace) {
  String? first;
  for (final String line in stackTrace.toString().split('\n')) {
    final RegExpMatch? match = _stackFramePattern.firstMatch(line);
    if (match == null) {
      continue;
    }
    final String library = match.group(1)!;
    final location = '$library:${match.group(2)}';
    if (location.length > _maxParamLength) {
      continue;
    }
    if (library.startsWith('package:a2ui_')) {
      return location;
    }
    first ??= location;
  }
  return first;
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

  /// Outcome mapped from the command's exit code.
  final CommandOutcome outcome;

  /// Command execution duration in milliseconds.
  final int durationMs;

  /// Target language for `codegen` runs, or `null` for other commands.
  final CodegenLanguage? lang;

  /// Value of `--fatal-warnings` for `lint` runs, or `null` for other commands.
  final bool? fatalWarnings;

  /// Runtime type name of the exception that ended the command, or `null`
  /// when no exception did.
  final String? exceptionType;

  /// Source location the exception came from, or `null` when no exception
  /// ended the command or its stack trace has no usable frame.
  final String? exceptionFrame;

  /// Creates a [CommandFinishedEvent].
  const CommandFinishedEvent({
    required this.command,
    required this.outcome,
    required this.durationMs,
    this.lang,
    this.fatalWarnings,
    this.exceptionType,
    this.exceptionFrame,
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
    'exception_type': ?exceptionType,
    'exception_frame': ?exceptionFrame,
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
