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
import 'dart:io' as io;
import 'dart:math';

import '../cli.dart' show packageVersion;
import 'analytics_environment.dart';
import 'analytics_event.dart';
import 'analytics_state.dart';
import 'analytics_transport.dart';

/// Production GA4 Measurement Protocol measurement ID.
const String defaultAnalyticsMeasurementId = '';

/// Production GA4 Measurement Protocol API secret.
const String defaultAnalyticsApiSecret = '';

/// Compile-time Measurement Protocol measurement ID, defaulting to
/// [defaultAnalyticsMeasurementId].
const String compiledAnalyticsMeasurementId = String.fromEnvironment(
  'A2UI_ANALYTICS_MEASUREMENT_ID',
  defaultValue: defaultAnalyticsMeasurementId,
);

/// Compile-time Measurement Protocol API secret, defaulting to
/// [defaultAnalyticsApiSecret].
const String compiledAnalyticsApiSecret = String.fromEnvironment(
  'A2UI_ANALYTICS_API_SECRET',
  defaultValue: defaultAnalyticsApiSecret,
);

/// Compile-time install channel identifier, empty when not set at build time.
const String compiledInstallChannel = String.fromEnvironment(
  'A2UI_INSTALL_CHANNEL',
);

/// Maximum time [Analytics.close] waits for in-flight HTTP requests before
/// closing connections.
const Duration defaultAnalyticsCloseTimeout = Duration(milliseconds: 250);

/// Usage analytics client interface for CLI invocations.
abstract interface class Analytics {
  /// Whether analytics credentials are configured in this build.
  bool get isConfigured;

  /// Whether events may be sent during this invocation.
  bool get okToSend;

  /// Whether the first-run or updated notice should be displayed on stderr.
  bool get shouldShowNotice;

  /// Human-readable status line for `a2ui analytics status`.
  String describeStatus();

  /// Persists that the current notice version has been shown.
  ///
  /// Returns `true` if persisted and the caller should print
  /// [analyticsFirstRunNotice].
  bool recordNoticeShown();

  /// Queues [event] for background delivery when [okToSend] is `true`.
  void send(AnalyticsEvent event);

  /// Updates the persisted enabled preference, sending one `analytics_enabled`
  /// event when the preference changes and sending is active.
  ///
  /// Returns `true` when the preference was persisted.
  Future<bool> setEnabled(bool enabled);

  /// Waits up to [timeout] for pending requests, then closes the transport.
  Future<void> close({Duration timeout = defaultAnalyticsCloseTimeout});
}

/// No-op [Analytics] implementation that never sends network requests or prints
/// notices.
final class NoOpAnalytics implements Analytics {
  final AnalyticsStateStore? _stateStore;
  final String _statusMessage;

  @override
  final bool isConfigured;

  /// Creates a [NoOpAnalytics] instance.
  const NoOpAnalytics({
    this._stateStore,
    this._statusMessage = 'A2UI CLI usage analytics is disabled.',
    this.isConfigured = false,
  });

  @override
  bool get okToSend => false;

  @override
  bool get shouldShowNotice => false;

  @override
  String describeStatus() => _statusMessage;

  @override
  bool recordNoticeShown() => false;

  @override
  void send(AnalyticsEvent event) {}

  @override
  Future<bool> setEnabled(bool enabled) async {
    final AnalyticsStateStore? store = _stateStore;
    if (store == null) {
      return false;
    }
    return store.setEnabled(enabled).persisted;
  }

  @override
  Future<void> close({Duration timeout = defaultAnalyticsCloseTimeout}) async {}
}

/// Active [Analytics] client backed by [AnalyticsStateStore] and
/// [AnalyticsTransport].
final class AnalyticsClient implements Analytics {
  final AnalyticsStateStore _stateStore;
  final AnalyticsTransport _transport;
  final AnalyticsCommonProperties _commonProperties;
  final bool _stderrHasTerminal;
  final DateTime Function() _clock;
  final Random _random;

  final List<Future<void>> _pendingSends = <Future<void>>[];

  AnalyticsState? _state;
  bool _firstRun = false;
  bool _shouldShowNotice = false;
  bool _writeFailed = false;

  /// Creates an [AnalyticsClient].
  AnalyticsClient({
    required this._stateStore,
    required this._transport,
    required this._commonProperties,
    this._stderrHasTerminal = false,
    DateTime Function()? clock,
    Random? random,
  }) : _clock = clock ?? DateTime.now,
       _random = random ?? Random.secure() {
    final AnalyticsState? loaded = _stateStore.read();
    _state = loaded;
    if (loaded == null || loaded.isCorrupted) {
      return;
    }
    if (loaded.shouldShowNotice) {
      _shouldShowNotice = true;
      _firstRun = true;
    }
  }

  @override
  bool get isConfigured => true;

  @override
  bool get okToSend =>
      !_writeFailed &&
      !_firstRun &&
      !_shouldShowNotice &&
      _state != null &&
      !_state!.isCorrupted &&
      _state!.enabled;

  @override
  bool get shouldShowNotice =>
      !_writeFailed && _stderrHasTerminal && _shouldShowNotice;

  @override
  String describeStatus() {
    final AnalyticsState? current = _stateStore.read();
    if (current == null || current.isCorrupted) {
      return 'A2UI CLI usage analytics is disabled (state file is unreadable).';
    }
    if (!current.enabled) {
      return 'A2UI CLI usage analytics is disabled.';
    }
    if (!_stateStore.isWritable()) {
      return 'A2UI CLI usage analytics is disabled '
          '(no writable home directory).';
    }
    return 'A2UI CLI usage analytics is enabled.';
  }

  @override
  bool recordNoticeShown() {
    if (!shouldShowNotice) {
      return false;
    }
    final bool persisted = _stateStore.markNoticeShown();
    _shouldShowNotice = false;
    if (!persisted) {
      _writeFailed = true;
      return false;
    }
    _state = _stateStore.read();
    return true;
  }

  @override
  void send(AnalyticsEvent event) {
    if (!okToSend) {
      return;
    }
    final ({String clientId, int sessionId})? identity = _stateStore
        .ensureClientIdAndSession(_clock());
    if (identity == null) {
      return;
    }

    final Map<String, Object?> payload = _buildPayload(
      clientId: identity.clientId,
      sessionId: identity.sessionId,
      event: event,
    );
    _enqueueSend(payload);
  }

  @override
  Future<bool> setEnabled(bool enabled) async {
    final DateTime now = _clock();
    final AnalyticsPreferenceUpdate update = _stateStore.setEnabled(enabled);
    if (!update.persisted) {
      return false;
    }

    _state = update.nextState;
    _writeFailed = false;
    _shouldShowNotice = update.nextState.shouldShowNotice;
    _firstRun = update.nextState.shouldShowNotice;

    final AnalyticsState prev = update.previousState;
    if (prev.isCorrupted ||
        prev.noticeVersion < currentAnalyticsNoticeVersion ||
        prev.enabled == enabled) {
      return true;
    }

    final String eventClientId;
    final int eventSessionId;
    if (enabled) {
      final ({String clientId, int sessionId})? identity = _stateStore
          .ensureClientIdAndSession(now);
      if (identity == null) {
        return true;
      }
      eventClientId = identity.clientId;
      eventSessionId = identity.sessionId;
    } else {
      final AnalyticsSession? prevSession = update.previousSession;
      eventClientId = prevSession?.clientId ?? generateClientId(_random);
      eventSessionId = _stateStore.resolveSessionId(prevSession, now);
    }

    final Map<String, Object?> payload = _buildPayload(
      clientId: eventClientId,
      sessionId: eventSessionId,
      event: AnalyticsEnabledEvent(enabled: enabled),
    );

    await _dispatch(payload)
        .timeout(defaultAnalyticsCloseTimeout, onTimeout: () {});
    return true;
  }

  @override
  Future<void> close({Duration timeout = defaultAnalyticsCloseTimeout}) async {
    final pending = List<Future<void>>.of(_pendingSends);
    if (pending.isNotEmpty) {
      try {
        await Future.wait(pending)
            .timeout(timeout, onTimeout: () => const <void>[]);
      } catch (_) {
        // Swallow transport errors so exit status is never altered.
      }
    }
    try {
      _transport.close();
    } catch (_) {
      // Ignore close errors.
    }
  }

  Map<String, Object?> _buildPayload({
    required String clientId,
    required int sessionId,
    required AnalyticsEvent event,
  }) => <String, Object?>{
    'client_id': clientId,
    'events': <Map<String, Object?>>[
      <String, Object?>{
        'name': event.name,
        'params': <String, Object?>{
          ..._commonProperties.toParams(),
          ...event.toParams(),
          'session_id': sessionId,
          'engagement_time_msec': event.engagementTimeMsec,
        },
      },
    ],
  };

  Future<void> _enqueueSend(Map<String, Object?> payload) {
    final Future<void> future = _dispatch(payload);
    _pendingSends.add(future);
    unawaited(future.whenComplete(() => _pendingSends.remove(future)));
    return future;
  }

  Future<void> _dispatch(Map<String, Object?> payload) async {
    try {
      await _transport.send(payload);
    } catch (_) {
      // Swallow all transport errors so analytics never breaks a command.
    }
  }
}

/// Builds the [Analytics] client for a CLI invocation.
///
/// Returns [NoOpAnalytics] when either compile-time credential is empty,
/// analytics is suppressed by flag or environment, a CI runner is detected,
/// or no existing user home directory can be resolved.
Analytics createCliAnalytics({
  List<String> args = const <String>[],
  Map<String, String>? environment,
  String measurementId = compiledAnalyticsMeasurementId,
  String apiSecret = compiledAnalyticsApiSecret,
  String cliVersion = packageVersion,
  String installChannel = compiledInstallChannel,
  bool? isInteractive,
  bool? stderrHasTerminal,
  bool? isWindows,
  OperatingSystem? os,
  CpuArchitecture? arch,
  io.Directory? stateDirectory,
  AnalyticsTransport? transport,
  DateTime Function()? clock,
  Random? random,
}) {
  final Map<String, String> env = environment ?? io.Platform.environment;
  final io.Directory? resolvedDir =
      stateDirectory ??
      resolveAnalyticsStateDirectory(environment: env, isWindows: isWindows);
  final AnalyticsStateStore? store = resolvedDir == null
      ? null
      : AnalyticsStateStore(resolvedDir, random: random);

  final String trimmedId = measurementId.trim();
  final String trimmedSecret = apiSecret.trim();
  if (trimmedId.isEmpty || trimmedSecret.isEmpty) {
    return NoOpAnalytics(
      stateStore: store,
      statusMessage:
          'A2UI CLI usage analytics is disabled '
          '(not configured in this build).',
    );
  }

  if (hasSuppressAnalyticsFlag(args)) {
    return NoOpAnalytics(
      stateStore: store,
      isConfigured: true,
      statusMessage:
          'A2UI CLI usage analytics is disabled for this run '
          '($suppressAnalyticsFlag).',
    );
  }

  if (isAnalyticsDisabledByEnvironment(env)) {
    return NoOpAnalytics(
      stateStore: store,
      isConfigured: true,
      statusMessage:
          'A2UI CLI usage analytics is disabled by environment variable.',
    );
  }

  if (isCiEnvironment(env)) {
    return NoOpAnalytics(
      stateStore: store,
      isConfigured: true,
      statusMessage: 'A2UI CLI usage analytics is disabled in CI environments.',
    );
  }

  if (store == null) {
    return const NoOpAnalytics(
      isConfigured: true,
      statusMessage:
          'A2UI CLI usage analytics is disabled (no writable home directory).',
    );
  }

  final AnalyticsTransport resolvedTransport =
      transport ??
      MeasurementProtocolTransport(
        measurementId: trimmedId,
        apiSecret: trimmedSecret,
      );

  final String trimmedChannel = installChannel.trim();
  final InstallChannel resolvedInstallChannel = trimmedChannel.isNotEmpty
      ? InstallChannel.fromString(trimmedChannel)
      : detectInstallChannel(
          _safePlatformScript(),
          resolvedExecutable: _safeResolvedExecutable(),
        );

  return AnalyticsClient(
    stateStore: store,
    transport: resolvedTransport,
    commonProperties: AnalyticsCommonProperties(
      cliVersion: cliVersion,
      os: os ?? OperatingSystem.detect(),
      arch: arch ?? CpuArchitecture.detect(),
      installChannel: resolvedInstallChannel,
      interactive: isInteractive ?? _detectInteractive(),
      aiAgent: AiAgent.detect(env),
    ),
    stderrHasTerminal: stderrHasTerminal ?? _detectStderrHasTerminal(),
    clock: clock,
    random: random,
  );
}

bool _detectInteractive() {
  try {
    return io.stdin.hasTerminal && io.stdout.hasTerminal;
  } catch (_) {
    return false;
  }
}

bool _detectStderrHasTerminal() {
  try {
    return io.stderr.hasTerminal;
  } catch (_) {
    return false;
  }
}

Uri? _safePlatformScript() {
  try {
    return io.Platform.script;
  } catch (_) {
    return null;
  }
}

String? _safeResolvedExecutable() {
  try {
    return io.Platform.resolvedExecutable;
  } catch (_) {
    return null;
  }
}
