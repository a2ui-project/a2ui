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
import 'dart:io' as io;
import 'dart:math';

import 'package:path/path.dart' as p;

/// Current version of the first-run analytics notice.
///
/// Incrementing this value causes the notice to be displayed again and pauses
/// sending on that run until the new version is recorded.
const int currentAnalyticsNoticeVersion = 1;

/// Inactivity window after which a new analytics session begins.
const Duration analyticsSessionTimeout = Duration(minutes: 30);

/// Name of the JSON file storing analytics preferences inside the user state
/// directory.
const String analyticsStateFileName = 'analytics.json';

/// Name of the JSON file storing analytics client id and session metadata
/// inside the user state directory.
const String analyticsSessionFileName = 'analytics_session.json';

/// Notice printed to stderr on the first run when analytics is active.
const String analyticsFirstRunNotice = '''
The A2UI CLI sends pseudonymous usage data to Google through Google Analytics:
which commands you run and a few of their options, whether they succeed, how
long they take, the CLI version, your operating system and architecture, how
the CLI was installed, whether it runs in a terminal, and whether an AI coding
agent is running it. It never sends file paths, file contents, catalog names,
or error messages. Google uses this data to improve A2UI.

Nothing was sent this time. To turn analytics off, run:

    a2ui analytics disable

That command sends one final event and deletes your local id. To turn
analytics off without sending anything, set A2UI_DISABLE_ANALYTICS=1 or
DO_NOT_TRACK=1, or pass --suppress-analytics for a single run.

Details: https://github.com/a2ui-project/a2ui/tree/main/dart/a2ui_cli#analytics
This data is collected in accordance with the Google Privacy Policy
(https://policies.google.com/privacy).''';

final RegExp _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);

/// Generates a random RFC 4122 version 4 UUID string.
String generateClientId([Random? random]) {
  final Random rng = random ?? Random.secure();
  final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  String hex(int start, int end) {
    final buffer = StringBuffer();
    for (var i = start; i < end; i++) {
      buffer.write(bytes[i].toRadixString(16).padLeft(2, '0'));
    }
    return buffer.toString();
  }

  return '${hex(0, 4)}-${hex(4, 6)}-${hex(6, 8)}-${hex(8, 10)}-${hex(10, 16)}';
}

/// Persisted analytics preferences for one installation (`analytics.json`).
final class AnalyticsState {
  /// Whether analytics reporting is enabled in persisted preferences.
  final bool enabled;

  /// Highest notice version shown to the user, or `0` if none has been shown.
  final int noticeVersion;

  /// Whether the backing state file existed but could not be parsed.
  final bool isCorrupted;

  /// Creates an [AnalyticsState].
  const AnalyticsState({
    required this.enabled,
    required this.noticeVersion,
    this.isCorrupted = false,
  });

  /// Default state when no state file exists yet.
  const AnalyticsState.initial()
    : enabled = true,
      noticeVersion = 0,
      isCorrupted = false;

  /// Fail-closed state used when the state file exists but is malformed.
  const AnalyticsState.corrupted()
    : enabled = false,
      noticeVersion = 0,
      isCorrupted = true;

  /// Whether the first-run or updated notice must be shown before sending.
  bool get shouldShowNotice =>
      enabled && !isCorrupted && noticeVersion < currentAnalyticsNoticeVersion;

  /// Parses an [AnalyticsState] from decoded JSON, returning
  /// [AnalyticsState.corrupted] when `enabled` or `notice_version` are invalid.
  ///
  /// Extra keys are ignored.
  static AnalyticsState fromJson(Object? decoded) {
    if (decoded is! Map) {
      return const AnalyticsState.corrupted();
    }
    final Object? enabled = decoded['enabled'];
    final Object? noticeVersion = decoded['notice_version'];

    if (enabled is! bool || noticeVersion is! int || noticeVersion < 0) {
      return const AnalyticsState.corrupted();
    }

    return AnalyticsState(enabled: enabled, noticeVersion: noticeVersion);
  }

  /// Serializes this state to a JSON-encodable map.
  Map<String, Object?> toJson() => <String, Object?>{
    'enabled': enabled,
    'notice_version': noticeVersion,
  };
}

/// Persisted analytics installation id and session metadata
/// (`analytics_session.json`).
final class AnalyticsSession {
  /// Random installation identifier.
  final String clientId;

  /// Epoch milliseconds when the current 30-minute session began.
  final int sessionId;

  /// Epoch milliseconds of the last recorded event in the current session.
  final int lastPingMs;

  /// Creates an [AnalyticsSession].
  const AnalyticsSession({
    required this.clientId,
    required this.sessionId,
    required this.lastPingMs,
  });

  /// Parses an [AnalyticsSession] from decoded JSON, returning `null` when the
  /// structure or value types are invalid.
  static AnalyticsSession? fromJson(Object? decoded) {
    if (decoded is! Map) {
      return null;
    }
    final Object? clientId = decoded['client_id'];
    final Object? sessionId = decoded['session_id'];
    final Object? lastPingMs = decoded['last_ping_ms'];

    if (clientId is! String || !_uuidPattern.hasMatch(clientId)) {
      return null;
    }
    if (sessionId is! int || sessionId <= 0) {
      return null;
    }
    if (lastPingMs is! int || lastPingMs < 0) {
      return null;
    }

    return AnalyticsSession(
      clientId: clientId,
      sessionId: sessionId,
      lastPingMs: lastPingMs,
    );
  }

  /// Serializes this session to a JSON-encodable map.
  Map<String, Object?> toJson() => <String, Object?>{
    'client_id': clientId,
    'session_id': sessionId,
    'last_ping_ms': lastPingMs,
  };
}

/// Result of updating the persisted opt-in or opt-out preference.
typedef AnalyticsPreferenceUpdate = ({
  bool persisted,
  AnalyticsState previousState,
  AnalyticsState nextState,
  AnalyticsSession? previousSession,
});

/// Reads and writes `analytics.json` and `analytics_session.json` inside a
/// user state directory.
final class AnalyticsStateStore {
  /// Directory holding CLI state files (such as `~/.a2ui`).
  final io.Directory stateDirectory;

  final Random _random;

  /// Creates an [AnalyticsStateStore] backed by [stateDirectory].
  AnalyticsStateStore(this.stateDirectory, {Random? random})
    : _random = random ?? Random.secure();

  /// The `analytics.json` file inside [stateDirectory].
  io.File get stateFile =>
      io.File(p.join(stateDirectory.path, analyticsStateFileName));

  /// The `analytics_session.json` file inside [stateDirectory].
  io.File get sessionFile =>
      io.File(p.join(stateDirectory.path, analyticsSessionFileName));

  /// Probes whether [stateDirectory] can be created and written to by creating
  /// and deleting a uniquely named temporary file inside it.
  bool isWritable() {
    io.File? probeFile;
    try {
      if (!stateDirectory.existsSync()) {
        stateDirectory.createSync(recursive: true);
      }
      final int nonce = _random.nextInt(1 << 30);
      probeFile = io.File(
        p.join(
          stateDirectory.path,
          '$analyticsStateFileName.${io.pid}.$nonce.probe',
        ),
      );
      probeFile.createSync(exclusive: true);
      probeFile.deleteSync();
      probeFile = null;
      return true;
    } on io.FileSystemException {
      return false;
    } finally {
      if (probeFile != null) {
        try {
          if (probeFile.existsSync()) {
            probeFile.deleteSync();
          }
        } on io.FileSystemException {
          // Ignore best-effort cleanup failure.
        }
      }
    }
  }

  /// Reads [stateFile], returning [AnalyticsState.initial] when it does not
  /// exist, [AnalyticsState.corrupted] when its bytes are not valid UTF-8 or
  /// valid analytics JSON, and `null` when a filesystem error prevents reading.
  AnalyticsState? read() {
    try {
      if (!stateFile.existsSync()) {
        return const AnalyticsState.initial();
      }
      final String raw = utf8.decode(stateFile.readAsBytesSync());
      return AnalyticsState.fromJson(jsonDecode(raw));
    } on FormatException {
      return const AnalyticsState.corrupted();
    } on io.FileSystemException {
      return null;
    }
  }

  /// Atomically writes [state] to [stateFile], creating [stateDirectory] if
  /// needed.
  ///
  /// Returns `false` when the directory or file cannot be written.
  bool write(AnalyticsState state) =>
      _writeJsonFile(stateFile, analyticsStateFileName, state.toJson());

  /// Reads [sessionFile], returning `null` when it is missing, unreadable, or
  /// malformed.
  AnalyticsSession? readSession() {
    try {
      if (!sessionFile.existsSync()) {
        return null;
      }
      final String raw = utf8.decode(sessionFile.readAsBytesSync());
      return AnalyticsSession.fromJson(jsonDecode(raw));
    } on FormatException {
      return null;
    } on io.FileSystemException {
      return null;
    }
  }

  /// Atomically writes [session] to [sessionFile], creating [stateDirectory] if
  /// needed.
  ///
  /// Returns `false` when the directory or file cannot be written.
  bool writeSession(AnalyticsSession session) =>
      _writeJsonFile(sessionFile, analyticsSessionFileName, session.toJson());

  /// Deletes [sessionFile] if it exists, ignoring filesystem errors.
  void deleteSession() {
    try {
      if (sessionFile.existsSync()) {
        sessionFile.deleteSync();
      }
    } on io.FileSystemException {
      // Ignore best-effort deletion failure.
    }
  }

  bool _writeJsonFile(
    io.File targetFile,
    String fileName,
    Map<String, Object?> data,
  ) {
    io.File? tempFile;
    try {
      if (!stateDirectory.existsSync()) {
        stateDirectory.createSync(recursive: true);
      }
      final int nonce = _random.nextInt(1 << 30);
      tempFile = io.File(
        p.join(stateDirectory.path, '$fileName.${io.pid}.$nonce.tmp'),
      );
      final String encoded = const JsonEncoder.withIndent('  ').convert(data);
      tempFile.writeAsStringSync('$encoded\n');
      tempFile.renameSync(targetFile.path);
      tempFile = null;
      return true;
    } on io.FileSystemException {
      return false;
    } finally {
      if (tempFile != null) {
        try {
          if (tempFile.existsSync()) {
            tempFile.deleteSync();
          }
        } on io.FileSystemException {
          // Ignore best-effort cleanup failure.
        }
      }
    }
  }

  /// Records that [currentAnalyticsNoticeVersion] has been shown without
  /// creating a client id.
  ///
  /// Returns `false` if the state is disabled, corrupted, or cannot be written.
  bool markNoticeShown() {
    final AnalyticsState? current = read();
    if (current == null || current.isCorrupted || !current.enabled) {
      return false;
    }
    final int nextVersion = max(
      current.noticeVersion,
      currentAnalyticsNoticeVersion,
    );
    return write(AnalyticsState(enabled: true, noticeVersion: nextVersion));
  }

  /// Persists the user's [enabled] preference without changing
  /// [AnalyticsState.noticeVersion].
  ///
  /// Disabling deletes [sessionFile]. Enabling writes `enabled: true` without
  /// touching [sessionFile]. A corrupted state file is rewritten with
  /// `notice_version: 0`.
  AnalyticsPreferenceUpdate setEnabled(bool enabled) {
    final AnalyticsState? current = read();
    if (current == null) {
      const fallback = AnalyticsState.corrupted();
      return (
        persisted: false,
        previousState: fallback,
        nextState: fallback,
        previousSession: null,
      );
    }

    final int nextNoticeVersion = current.isCorrupted
        ? 0
        : current.noticeVersion;

    if (!enabled) {
      final AnalyticsSession? previousSession = readSession();
      final next = AnalyticsState(
        enabled: false,
        noticeVersion: nextNoticeVersion,
      );
      final bool ok = write(next);
      if (ok) {
        deleteSession();
      }
      return (
        persisted: ok,
        previousState: current,
        nextState: next,
        previousSession: previousSession,
      );
    }

    if (!current.isCorrupted && current.enabled) {
      try {
        if (stateFile.existsSync()) {
          return (
            persisted: true,
            previousState: current,
            nextState: current,
            previousSession: null,
          );
        }
      } on io.FileSystemException {
        return (
          persisted: false,
          previousState: current,
          nextState: current,
          previousSession: null,
        );
      }
    }

    final next = AnalyticsState(
      enabled: true,
      noticeVersion: nextNoticeVersion,
    );
    final bool ok = write(next);
    return (
      persisted: ok,
      previousState: current,
      nextState: next,
      previousSession: null,
    );
  }

  /// Ensures a persisted client id exists in [sessionFile] and returns the
  /// active session id for [now], rolling the session over after
  /// [analyticsSessionTimeout] of inactivity.
  ///
  /// Reads [stateFile] first and returns `null` if analytics is disabled,
  /// corrupted, or pending a notice, without writing [stateFile].
  ({String clientId, int sessionId})? ensureClientIdAndSession(DateTime now) {
    final AnalyticsState? current = read();
    if (current == null ||
        current.isCorrupted ||
        !current.enabled ||
        current.noticeVersion < currentAnalyticsNoticeVersion) {
      return null;
    }

    final AnalyticsSession? session = readSession();
    final int nowMs = now.millisecondsSinceEpoch;
    final String clientId = session?.clientId ?? generateClientId(_random);
    final int sessionId = resolveSessionId(session, now);

    final next = AnalyticsSession(
      clientId: clientId,
      sessionId: sessionId,
      lastPingMs: nowMs,
    );
    if (!writeSession(next)) {
      return null;
    }
    return (clientId: clientId, sessionId: sessionId);
  }

  /// Returns the active session id for [session] at [now], rolling over to
  /// [now] in epoch milliseconds after [analyticsSessionTimeout] of inactivity.
  int resolveSessionId(AnalyticsSession? session, DateTime now) {
    final int nowMs = now.millisecondsSinceEpoch;
    if (session != null) {
      final int elapsedMs = nowMs - session.lastPingMs;
      if (elapsedMs < analyticsSessionTimeout.inMilliseconds) {
        return session.sessionId;
      }
    }
    return nowMs;
  }
}
