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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:a2ui_core/src/core/catalog.dart' show SchemaOnlyFunction;
import 'package:fake_async/fake_async.dart';
import 'package:json_schema_builder/json_schema_builder.dart';
import 'package:test/test.dart';

/// A catalog function whose behavior and metadata the test chooses.
class _Fn extends FunctionImplementation {
  _Fn(
    String name,
    this.body, {
    Schema? argumentSchema,
    super.allowedCallers = AllowedCallers.rendererOrAgent,
    super.requiresUserActivation,
  }) : super(name: name, argumentSchema: argumentSchema ?? Schema.object());

  final Object? Function(Map<String, dynamic> args, DataContext context) body;

  @override
  Object? execute(
    Map<String, dynamic> args,
    DataContext context, [
    CancellationSignal? cancellationSignal,
  ]) => body(args, context);
}

Catalog<ComponentApi, FunctionImplementation> _catalog(
  String id,
  List<FunctionImplementation> functions, {
  String? protocolVersion = '1.0',
}) => Catalog<ComponentApi, FunctionImplementation>(
  id: id,
  components: const [],
  functions: functions,
  protocolVersion: protocolVersion != null
      ? A2uiProtocolVersion.tryParseSemVer(protocolVersion)
      : null,
);

CallRendererFunctionMessage _inbound(
  String name, {
  String? catalogId = 'basic',
  Map<String, Object?> args = const {},
  String id = 'call-1',
  String version = '1.0',
}) => CallRendererFunctionMessage(
  version: version,
  functionCallId: id,
  callFunction: {'@call': name, 'catalogId': ?catalogId, 'args': args},
);

void main() {
  late List<RendererToAgentMessage> sent;
  late Catalog<ComponentApi, FunctionImplementation> catalog;

  setUp(() {
    sent = [];
    catalog = _catalog('basic', [
      _Fn('echo', (args, _) => args['value']),
      _Fn(
        'rendererOnly',
        (_, _) => 'local',
        allowedCallers: AllowedCallers.rendererOnly,
      ),
      _Fn(
        'agentOnly',
        (_, _) => 'agent',
        allowedCallers: AllowedCallers.agentOnly,
      ),
      _Fn('gated', (_, _) => 'opened', requiresUserActivation: true),
      _Fn('boom', (_, _) => throw StateError('kaboom')),
      _Fn('boomA2ui', (_, _) => throw A2uiDataError('data gone')),
      _Fn('boomEmpty', (_, _) => throw A2uiError('')),
      _Fn('later', (_, _) => Future<Object?>.delayed(Duration.zero, () => 42)),
      _Fn('sig', (_, _) => signal<Object?>('from-signal')),
      _Fn('nothing', (_, _) => null),
      _Fn(
        'typed',
        (args, _) => (args['amount'] as num) * 2,
        argumentSchema: Schema.fromMap({
          'type': 'object',
          'properties': {
            'amount': {'type': 'number'},
          },
          'required': ['amount'],
        }),
      ),
    ]);
  });

  RpcHandler handler({bool withListener = true, Duration? defaultTimeout}) {
    final h = RpcHandler(
      catalogs: [catalog],
      outboundListener: withListener ? sent.add : null,
      defaultTimeout: defaultTimeout ?? const Duration(seconds: 30),
    );
    addTearDown(h.dispose);
    return h;
  }

  TypeMatcher<A2uiRpcError> rpcError(
    RpcErrorCode code, {
    String? functionCallId,
  }) => isA<A2uiRpcError>()
      .having((e) => e.rpcCode, 'rpcCode', code)
      .having((e) => e.code, 'code', code.wireValue)
      .having(
        (e) => e.functionCallId,
        'functionCallId',
        functionCallId ?? anything,
      );

  group('RpcErrorCode', () {
    test('round-trips through its wire value', () {
      for (final RpcErrorCode code in RpcErrorCode.values) {
        expect(RpcErrorCode.tryParse(code.wireValue), code);
      }
      expect(RpcErrorCode.timeout.wireValue, 'TIMEOUT');
      expect(
        RpcErrorCode.invalidFunctionCall.wireValue,
        'INVALID_FUNCTION_CALL',
      );
      expect(RpcErrorCode.tryParse('NOPE'), isNull);
    });

    test('A2uiRpcError carries the code and call id', () {
      final error = A2uiRpcError(
        'nope',
        RpcErrorCode.timeout,
        functionCallId: 'c1',
        details: {'x': 1},
      );
      expect(error.code, 'TIMEOUT');
      expect(error.toString(), allOf(contains('TIMEOUT'), contains('c1')));
      expect(error.details, {'x': 1});
    });
  });

  group('callAgentFunction', () {
    test(
      'emits a callAgentFunction message and completes on response',
      () async {
        final RpcHandler h = handler();
        final call = FunctionCall(
          call: 'queryInventory',
          args: {'sku': 'X'},
          catalogId: 'store',
        );
        final Future<Object?> future = h.callAgentFunction(
          's1',
          call,
          options: const CallOptions(functionCallId: 'id-1'),
        );
        expect(h.pendingCallCount, 1);
        expect(sent, hasLength(1));
        final message = sent.single as CallAgentFunctionMessage;
        expect(message.toJson(), {
          'version': '1.0',
          'callAgentFunction': {
            'surfaceId': 's1',
            'functionCallId': 'id-1',
            'callFunction': {
              '@call': 'queryInventory',
              'args': {'sku': 'X'},
              'catalogId': 'store',
            },
          },
        });
        h.handleAgentFunctionResponse(
          AgentFunctionResponseMessage(
            version: '1.0',
            response: const A2uiFunctionResponse.value('id-1', {'inStock': 2}),
          ),
        );
        expect(await future, {'inStock': 2});
        expect(h.pendingCallCount, 0);
      },
    );

    test(
      'immediately cancels when given an already-cancelled signal',
      () async {
        final RpcHandler h = handler();
        final signal = CancellationSignal()..cancel();
        await expectLater(
          h.callAgentFunction(
            's1',
            FunctionCall(call: 'queryInventory', args: const {}),
            options: CallOptions(
              functionCallId: 'pre-cancelled',
              signal: signal,
            ),
          ),
          throwsA(
            rpcError(RpcErrorCode.cancelled, functionCallId: 'pre-cancelled'),
          ),
        );
        expect(sent, isEmpty);
        expect(h.pendingCallCount, 0);
      },
    );

    test('completes when outboundListener returns a Future', () async {
      final delivered = Completer<void>();
      final h = RpcHandler(
        catalogs: [catalog],
        outboundListener: (message) async {
          await Future<void>.microtask(() {});
          sent.add(message);
          delivered.complete();
        },
      );
      addTearDown(h.dispose);

      final Future<Object?> future = h.callAgentFunction(
        's1',
        FunctionCall(call: 'ping', args: const {}),
        options: const CallOptions(functionCallId: 'async-send'),
      );
      await delivered.future;
      expect(sent, hasLength(1));

      h.handleAgentFunctionResponse(
        AgentFunctionResponseMessage(
          version: '1.0',
          response: const A2uiFunctionResponse.value('async-send', 'pong'),
        ),
      );
      expect(await future, 'pong');
    });

    test('generates unique ids when none is given', () async {
      final RpcHandler h = handler();
      // Settled with CANCELLED when the handler is disposed.
      h.callAgentFunction('s', FunctionCall(call: 'a', args: {})).ignore();
      h.callAgentFunction('s', FunctionCall(call: 'a', args: {})).ignore();
      final Set<String> ids = sent
          .cast<CallAgentFunctionMessage>()
          .map((m) => m.functionCallId)
          .toSet();
      expect(ids, hasLength(2));
      expect(ids.every((id) => id.isNotEmpty), isTrue);
      expect(h.pendingCallCount, 2);
      h.dispose();
    });

    test('uses the version from CallOptions', () {
      final RpcHandler h = handler();
      h
          .callAgentFunction(
            's',
            FunctionCall(call: 'a', args: {}),
            options: const CallOptions(version: A2uiProtocolVersion.v1_0),
          )
          .ignore();
      expect(sent.single.version, '1.0');
    });

    test('fails with NO_LISTENER without a listener', () async {
      final RpcHandler h = handler(withListener: false);
      await expectLater(
        h.callAgentFunction('s', FunctionCall(call: 'a', args: {})),
        throwsA(rpcError(RpcErrorCode.noListener)),
      );
    });

    test('fails with INVALID_FUNCTION_CALL for an empty name', () async {
      final RpcHandler h = handler();
      await expectLater(
        h.callAgentFunction('s', FunctionCall(call: '', args: {})),
        throwsA(rpcError(RpcErrorCode.invalidFunctionCall)),
      );
      expect(sent, isEmpty);
    });

    test('fails with DUPLICATE for a pending id', () async {
      final RpcHandler h = handler();
      final Future<Object?> first = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: const CallOptions(functionCallId: 'dup'),
      );
      await expectLater(
        h.callAgentFunction(
          's',
          FunctionCall(call: 'b', args: {}),
          options: const CallOptions(functionCallId: 'dup'),
        ),
        throwsA(rpcError(RpcErrorCode.duplicate, functionCallId: 'dup')),
      );
      expect(sent, hasLength(1));
      h.handleAgentFunctionResponse(
        AgentFunctionResponseMessage(
          version: '1.0',
          response: const A2uiFunctionResponse.value('dup', 1),
        ),
      );
      expect(await first, 1);
    });

    test('times out after the default timeout', () {
      fakeAsync((async) {
        final RpcHandler h = handler();
        Object? error;
        h
            .callAgentFunction('s', FunctionCall(call: 'slow', args: {}))
            .catchError((Object e) {
              error = e;
              return null;
            });
        async.elapse(const Duration(seconds: 29));
        expect(error, isNull);
        async.elapse(const Duration(seconds: 1));
        expect(error, rpcError(RpcErrorCode.timeout));
        expect((error! as A2uiRpcError).message, contains('slow'));
        expect(h.pendingCallCount, 0);
      });
    });

    test('times out after CallOptions.timeout', () {
      fakeAsync((async) {
        final RpcHandler h = handler();
        Object? error;
        h
            .callAgentFunction(
              's',
              FunctionCall(call: 'slow', args: {}),
              options: const CallOptions(timeout: Duration(milliseconds: 10)),
            )
            .catchError((Object e) {
              error = e;
              return null;
            });
        async.elapse(const Duration(milliseconds: 10));
        expect(error, rpcError(RpcErrorCode.timeout));
      });
    });

    test('sets no timer when the timeout is zero', () {
      fakeAsync((async) {
        final RpcHandler h = handler();
        unawaited(
          h.callAgentFunction(
            's',
            FunctionCall(call: 'slow', args: {}),
            options: const CallOptions(timeout: Duration.zero),
          ),
        );
        expect(async.pendingTimers, isEmpty);
        async.elapse(const Duration(hours: 1));
        expect(h.pendingCallCount, 1);
        h.dispose();
      });
    });

    test('is cancelled through a CancellationSignal', () async {
      final RpcHandler h = handler();
      final signal = CancellationSignal();
      final Future<Object?> future = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: CallOptions(signal: signal, functionCallId: 'c'),
      );
      signal.cancel();
      await expectLater(
        future,
        throwsA(rpcError(RpcErrorCode.cancelled, functionCallId: 'c')),
      );
      expect(h.pendingCallCount, 0);
    });

    test('dispose cancels pending calls and rejects later ones', () async {
      final RpcHandler h = handler();
      final Future<Object?> future = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: const CallOptions(functionCallId: 'p1'),
      );
      h.dispose();
      h.dispose();
      expect(h.isDisposed, isTrue);
      await expectLater(
        future,
        throwsA(
          rpcError(
            RpcErrorCode.cancelled,
            functionCallId: 'p1',
          ).having((e) => e.message, 'message', contains('p1')),
        ),
      );
      await expectLater(
        h.callAgentFunction('s', FunctionCall(call: 'a', args: {})),
        throwsA(rpcError(RpcErrorCode.disposed)),
      );
    });

    test('dispose with a reason names it in each cancellation', () async {
      final RpcHandler h = handler();
      final Future<Object?> future = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: const CallOptions(functionCallId: 'p1'),
      );
      expect(sent, hasLength(1));
      h.dispose('session closed');
      await expectLater(
        future,
        throwsA(
          rpcError(RpcErrorCode.cancelled, functionCallId: 'p1').having(
            (e) => e.message,
            'message',
            "Call 'p1' was cancelled because the RpcHandler was disposed: "
                'session closed.',
          ),
        ),
      );
      // The listener is dropped and later calls are refused.
      await expectLater(
        h.callAgentFunction('s', FunctionCall(call: 'a', args: {})),
        throwsA(rpcError(RpcErrorCode.disposed)),
      );
      expect(sent, hasLength(1));
      expect(h.pendingCallCount, 0);
    });

    test('dispose without a reason keeps the plain message', () async {
      final RpcHandler h = handler();
      final Future<Object?> future = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: const CallOptions(functionCallId: 'p1'),
      );
      h.dispose('');
      await expectLater(
        future,
        throwsA(
          rpcError(RpcErrorCode.cancelled, functionCallId: 'p1').having(
            (e) => e.message,
            'message',
            "Call 'p1' was cancelled because the RpcHandler was disposed.",
          ),
        ),
      );
    });

    test('a listener that throws synchronously fails the call', () async {
      final h = RpcHandler(
        catalogs: [catalog],
        outboundListener: (_) => throw StateError('transport down'),
      );
      addTearDown(h.dispose);
      await expectLater(
        h.callAgentFunction('s', FunctionCall(call: 'a', args: {})),
        throwsA(isA<StateError>()),
      );
      expect(h.pendingCallCount, 0);
    });

    test('a listener whose future fails fails the call', () async {
      final h = RpcHandler(
        catalogs: [catalog],
        outboundListener: (_) async => throw StateError('send failed'),
      );
      addTearDown(h.dispose);
      await expectLater(
        h.callAgentFunction('s', FunctionCall(call: 'a', args: {})),
        throwsA(isA<StateError>()),
      );
      expect(h.pendingCallCount, 0);
    });
  });

  group('handleAgentFunctionResponse', () {
    test('ignores an unknown id', () {
      final RpcHandler h = handler();
      h.handleAgentFunctionResponse(
        AgentFunctionResponseMessage(
          version: '1.0',
          response: const A2uiFunctionResponse.value('nope', 1),
        ),
      );
      expect(h.pendingCallCount, 0);
    });

    test('completes with a known error code', () async {
      final RpcHandler h = handler();
      final Future<Object?> future = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: const CallOptions(functionCallId: 'e1'),
      );
      h.handleAgentFunctionResponse(
        AgentFunctionResponseMessage(
          version: '1.0',
          response: const A2uiFunctionResponse.error(
            'e1',
            A2uiFunctionResponseError(code: 'EXECUTION_ERROR', message: 'bad'),
          ),
        ),
      );
      await expectLater(
        future,
        throwsA(
          rpcError(
            RpcErrorCode.executionError,
            functionCallId: 'e1',
          ).having((e) => e.message, 'message', 'bad'),
        ),
      );
    });

    test('maps an unknown error code to unknownError with details', () async {
      final RpcHandler h = handler();
      final Future<Object?> future = h.callAgentFunction(
        's',
        FunctionCall(call: 'a', args: {}),
        options: const CallOptions(functionCallId: 'e2'),
      );
      h.handleAgentFunctionResponse(
        AgentFunctionResponseMessage(
          version: '1.0',
          response: const A2uiFunctionResponse.error(
            'e2',
            A2uiFunctionResponseError(code: 'CUSTOM_THING', message: 'odd'),
          ),
        ),
      );
      await expectLater(
        future,
        throwsA(
          rpcError(RpcErrorCode.unknownError).having(
            (e) => e.details,
            'details',
            {'code': 'CUSTOM_THING', 'message': 'odd'},
          ),
        ),
      );
    });
  });

  group('handleCallRendererFunction', () {
    late SurfaceModel<ComponentApi> surface;

    setUp(() {
      surface = SurfaceModel<ComponentApi>(
        'surf',
        defaultCatalog: catalog,
        protocolVersion: '1.0',
      );
      addTearDown(surface.dispose);
    });

    Future<A2uiFunctionResponse> run(
      RpcHandler h,
      CallRendererFunctionMessage message, {
      bool withSurface = true,
      bool isUserActivated = false,
    }) async {
      final RendererFunctionResponseMessage response = await h
          .handleCallRendererFunction(
            message,
            surface: withSurface ? surface : null,
            context: ExecutionContext(isUserActivated: isUserActivated),
          );
      expect(response.version, message.version);
      expect(sent, contains(same(response)));
      return response.response;
    }

    void expectError(
      A2uiFunctionResponse response,
      RpcErrorCode code,
      String messagePart,
    ) {
      expect(response.error, isNotNull, reason: 'expected an error');
      expect(response.error!.code, code.wireValue);
      expect(response.error!.message, contains(messagePart));
    }

    test('runs a rendererOrAgent function and returns its value', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('echo', args: {'value': 7}),
      );
      expect(r.functionCallId, 'call-1');
      expect(r.value, 7);
      expect(r.error, isNull);
    });

    test('runs an agentOnly function', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('agentOnly'),
      );
      expect(r.value, 'agent');
    });

    test('refuses a rendererOnly function', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('rendererOnly'),
      );
      expectError(
        r,
        RpcErrorCode.invalidFunctionCall,
        "Function 'rendererOnly' cannot be called by agent "
        '(allowedCallers is rendererOnly).',
      );
    });

    test('refuses a gated function without user activation', () async {
      final A2uiFunctionResponse r = await run(handler(), _inbound('gated'));
      expectError(
        r,
        RpcErrorCode.invalidFunctionCall,
        "Function 'gated' requires user activation context to execute.",
      );
    });

    test('runs a gated function with user activation', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('gated'),
        isUserActivated: true,
      );
      expect(r.value, 'opened');
    });

    test('reports an unknown catalog', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('echo', catalogId: 'missing'),
      );
      expectError(
        r,
        RpcErrorCode.invalidFunctionCall,
        'Catalog not found: missing',
      );
    });

    test(
      'resolves a catalog from the handler list when the surface lacks it',
      () async {
        final Catalog<ComponentApi, FunctionImplementation> other = _catalog(
          'other',
          [_Fn('ping', (_, _) => 'pong')],
        );
        final h = RpcHandler(
          catalogs: [catalog, other],
          outboundListener: sent.add,
        );
        addTearDown(h.dispose);
        final A2uiFunctionResponse r = await run(
          h,
          _inbound('ping', catalogId: 'other'),
        );
        expect(r.value, 'pong');
      },
    );

    test('reports an unknown function', () async {
      final A2uiFunctionResponse r = await run(handler(), _inbound('nope'));
      expectError(
        r,
        RpcErrorCode.invalidFunctionCall,
        'Function not found: nope',
      );
    });

    test('refuses a schema-only function', () async {
      final h = RpcHandler(
        catalogs: [
          _catalog('basic', [
            SchemaOnlyFunction(
              name: 'remote',
              argumentSchema: Schema.object(),
              allowedCallers: AllowedCallers.rendererOrAgent,
            ),
          ]),
        ],
        outboundListener: sent.add,
      );
      addTearDown(h.dispose);
      final A2uiFunctionResponse r = await run(
        h,
        _inbound('remote'),
        withSurface: false,
      );
      expectError(
        r,
        RpcErrorCode.invalidFunctionCall,
        "Function 'remote' in catalog 'basic' is schema-only",
      );
    });

    test('runs the handler catalog function that the surface catalog of the '
        'same id declares schema-only', () async {
      final shared = SurfaceModel<ComponentApi>(
        'shared',
        defaultCatalog: _catalog('basic', [
          SchemaOnlyFunction(
            name: 'echo',
            argumentSchema: Schema.object(),
            allowedCallers: AllowedCallers.rendererOrAgent,
          ),
        ]),
        protocolVersion: '1.0',
      );
      addTearDown(shared.dispose);
      final RendererFunctionResponseMessage response = await handler()
          .handleCallRendererFunction(
            _inbound('echo', args: {'value': 'local'}),
            surface: shared,
          );
      expect(response.response.value, 'local');
    });

    test('reports no catalog when catalogId is omitted', () async {
      final A2uiFunctionResponse rHeadless = await run(
        handler(),
        _inbound('echo', catalogId: null),
        withSurface: false,
      );
      expectError(
        rHeadless,
        RpcErrorCode.invalidFunctionCall,
        'No catalog available for function resolution.',
      );

      final A2uiFunctionResponse rSurface = await run(
        handler(),
        _inbound('echo', catalogId: null),
        withSurface: true,
      );
      expectError(
        rSurface,
        RpcErrorCode.invalidFunctionCall,
        'No catalog available for function resolution.',
      );
    });

    test('runs headless with an explicit catalogId', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('echo', catalogId: 'basic', args: {'value': 'x'}),
        withSurface: false,
      );
      expect(r.value, 'x');
    });

    test('reports a protocol version mismatch', () async {
      final Catalog<ComponentApi, FunctionImplementation> v09Catalog = _catalog(
        'v09',
        [_Fn('echo', (a, _) => a['value'])],
        protocolVersion: 'v0.9',
      );
      final Catalog<ComponentApi, FunctionImplementation> unversioned =
          _catalog('old', [
            _Fn('echo', (a, _) => a['value']),
          ], protocolVersion: null);
      final h = RpcHandler(
        catalogs: [v09Catalog, unversioned],
        outboundListener: sent.add,
      );
      addTearDown(h.dispose);
      for (final id in ['v09', 'old']) {
        final A2uiFunctionResponse r = await run(
          h,
          _inbound('echo', catalogId: id),
          withSurface: false,
        );
        expectError(
          r,
          RpcErrorCode.invalidFunctionCall,
          'does not match message protocol version',
        );
        expect(r.error!.message, contains(id));
      }
    });

    test('reports invalid arguments', () async {
      final A2uiFunctionResponse r = await run(
        handler(),
        _inbound('typed', args: {'amount': 'lots'}),
      );
      expectError(
        r,
        RpcErrorCode.invalidFunctionCall,
        "Invalid function arguments for 'typed'",
      );
    });

    test(
      'reports malformed callFunction payload as INVALID_FUNCTION_CALL',
      () async {
        final A2uiFunctionResponse r = await run(
          handler(),
          CallRendererFunctionMessage(
            version: '1.0',
            functionCallId: 'bad-payload',
            callFunction: const <String, Object?>{'@call': 42},
          ),
        );
        expectError(r, RpcErrorCode.invalidFunctionCall, '@call');
      },
    );

    test('resolves cross-catalog nested calls against surface and headless '
        'contexts', () async {
      final Catalog<ComponentApi, FunctionImplementation> secondary = _catalog(
        'secondary',
        [
          _Fn(
            'tag',
            (_, _) => 'from-secondary',
            allowedCallers: AllowedCallers.rendererOrAgent,
          ),
          _Fn(
            'secretDefault',
            (_, _) => 'nope',
            allowedCallers: AllowedCallers.rendererOnly,
          ),
        ],
      );
      final multiSurface = SurfaceModel<ComponentApi>(
        'multi',
        defaultCatalog: secondary,
        availableCatalogs: [catalog],
        protocolVersion: '1.0',
      );
      addTearDown(multiSurface.dispose);

      final h = RpcHandler(
        catalogs: [catalog, secondary],
        outboundListener: sent.add,
      );
      addTearDown(h.dispose);

      // Nested call resolves a function from the surface's defaultCatalog
      // (indexed in availableCatalogs) when the outer call targets `basic`.
      final RendererFunctionResponseMessage defaultFallback = await h
          .handleCallRendererFunction(
            _inbound(
              'echo',
              catalogId: 'basic',
              id: 'cross-default',
              args: {
                'value': {
                  '@call': 'tag',
                  'catalogId': 'secondary',
                  'args': <String, Object?>{},
                },
              },
            ),
            surface: multiSurface,
          );
      expect(defaultFallback.response.error, isNull);
      expect(defaultFallback.response.value, 'from-secondary');

      // Nested rendererOnly function in surface.defaultCatalog is rejected.
      final RendererFunctionResponseMessage forbiddenDefault = await h
          .handleCallRendererFunction(
            _inbound(
              'echo',
              catalogId: 'basic',
              id: 'cross-forbidden',
              args: {
                'value': {
                  '@call': 'secretDefault',
                  'catalogId': 'secondary',
                  'args': <String, Object?>{},
                },
              },
            ),
            surface: multiSurface,
          );
      expectError(
        forbiddenDefault.response,
        RpcErrorCode.invalidFunctionCall,
        'rendererOnly',
      );

      // Nested call with non-map args still inspects inner calls.
      final RendererFunctionResponseMessage nonMapArgs = await h
          .handleCallRendererFunction(
            _inbound(
              'echo',
              catalogId: 'basic',
              id: 'non-map-args',
              args: {
                'value': {
                  '@call': 'echo',
                  'catalogId': 123,
                  'args': [
                    {
                      '@call': 'rendererOnly',
                      'catalogId': 'basic',
                      'args': <String, Object?>{},
                    },
                  ],
                },
              },
            ),
            surface: multiSurface,
          );
      expectError(
        nonMapArgs.response,
        RpcErrorCode.invalidFunctionCall,
        'rendererOnly',
      );

      // Headless nested call in the active catalog succeeds; unknown catalog
      // fails closed.
      final A2uiFunctionResponse headlessSame = await run(
        h,
        _inbound(
          'echo',
          catalogId: 'basic',
          id: 'headless-same',
          args: {
            'value': {
              '@call': 'echo',
              'catalogId': 'basic',
              'args': {'value': 'ok'},
            },
          },
        ),
        withSurface: false,
      );
      expect(headlessSame.error, isNull);
      expect(headlessSame.value, 'ok');

      final A2uiFunctionResponse headlessUnknown = await run(
        h,
        _inbound(
          'echo',
          catalogId: 'basic',
          id: 'headless-unknown',
          args: {
            'value': {
              '@call': 'echo',
              'catalogId': 'does-not-exist',
              'args': {'value': 'x'},
            },
          },
        ),
        withSurface: false,
      );
      expectError(
        headlessUnknown,
        RpcErrorCode.executionError,
        'Catalog not found: does-not-exist',
      );
    });

    test(
      'preserves A2uiRpcError thrown directly by a target function',
      () async {
        final Catalog<ComponentApi, FunctionImplementation> custom = _catalog(
          'custom',
          [
            _Fn(
              'throwsRpc',
              (_, _) => throw A2uiRpcError(
                'custom rpc failure',
                RpcErrorCode.timeout,
              ),
            ),
          ],
        );
        final h = RpcHandler(catalogs: [custom], outboundListener: sent.add);
        addTearDown(h.dispose);

        final A2uiFunctionResponse r = await run(
          h,
          _inbound('throwsRpc', catalogId: 'custom'),
          withSurface: false,
        );
        expectError(r, RpcErrorCode.timeout, 'custom rpc failure');
      },
    );

    test('rejects a forbidden nested call invoked inside a target function via '
        'resolveDynamicValue', () async {
      final Catalog<ComponentApi, FunctionImplementation> custom = _catalog(
        'custom',
        [
          _Fn(
            'callsForbidden',
            (_, ctx) => ctx.resolveDynamicValue(<String, Object?>{
              '@call': 'secret',
              'catalogId': 'custom',
              'args': <String, Object?>{},
            }),
            allowedCallers: AllowedCallers.rendererOrAgent,
          ),
          _Fn(
            'secret',
            (_, _) => 'top-secret',
            allowedCallers: AllowedCallers.rendererOnly,
          ),
        ],
      );
      final h = RpcHandler(catalogs: [custom], outboundListener: sent.add);
      addTearDown(h.dispose);

      final A2uiFunctionResponse r = await run(
        h,
        _inbound('callsForbidden', catalogId: 'custom'),
        withSurface: false,
      );
      expectError(r, RpcErrorCode.invalidFunctionCall, 'rendererOnly');
    });

    test('reports a throwing implementation as EXECUTION_ERROR', () async {
      final A2uiFunctionResponse r = await run(handler(), _inbound('boom'));
      expectError(r, RpcErrorCode.executionError, 'kaboom');
      final A2uiFunctionResponse r2 = await run(
        handler(),
        _inbound('boomA2ui'),
      );
      expectError(r2, RpcErrorCode.executionError, 'data gone');
      final A2uiFunctionResponse r3 = await run(
        handler(),
        _inbound('boomEmpty'),
      );
      expectError(
        r3,
        RpcErrorCode.executionError,
        'An error occurred during function execution.',
      );
    });

    test(
      'a nested argument failing without a message has a fallback text',
      () async {
        final A2uiFunctionResponse r = await run(
          handler(),
          _inbound(
            'echo',
            args: {
              'value': {'@call': 'boomEmpty', 'args': <String, Object?>{}},
            },
          ),
        );
        expectError(
          r,
          RpcErrorCode.executionError,
          'An argument of the function call could not be resolved.',
        );
      },
    );

    test('awaits an async implementation', () async {
      final A2uiFunctionResponse r = await run(handler(), _inbound('later'));
      expect(r.value, 42);
    });

    test('unwraps a signal-valued result', () async {
      final A2uiFunctionResponse r = await run(handler(), _inbound('sig'));
      expect(r.value, 'from-signal');
    });

    test('returns a null result as a value response', () async {
      final A2uiFunctionResponse r = await run(handler(), _inbound('nothing'));
      expect(r.error, isNull);
      expect(r.toJson(), {'functionCallId': 'call-1', 'value': null});
    });

    test('still returns the response when the listener throws', () async {
      final h = RpcHandler(
        catalogs: [catalog],
        outboundListener: (_) => throw StateError('nope'),
      );
      addTearDown(h.dispose);
      final RendererFunctionResponseMessage response = await h
          .handleCallRendererFunction(
            _inbound('echo', args: {'value': 1}),
            surface: surface,
          );
      expect(response.response.value, 1);
    });

    test('answers DISPOSED after dispose', () async {
      final RpcHandler h = handler();
      h.dispose();
      final RendererFunctionResponseMessage response = await h
          .handleCallRendererFunction(_inbound('echo'), surface: surface);
      expect(response.response.error!.code, 'DISPOSED');
    });

    test('runs the function against the surface data model', () async {
      surface.dataModel.set('/count', 3);
      final Catalog<ComponentApi, FunctionImplementation> reading = _catalog(
        'reading',
        [_Fn('read', (_, ctx) => ctx.dataModel.get('/count'))],
      );
      final h = RpcHandler(catalogs: [reading], outboundListener: sent.add);
      addTearDown(h.dispose);
      final A2uiFunctionResponse r = await run(
        h,
        _inbound('read', catalogId: 'reading'),
      );
      expect(r.value, 3);
    });

    test('resolves dynamic @path and @call expressions in arguments', () async {
      surface.dataModel.set('/user/name', 'Alice');
      final A2uiFunctionResponse withSurface = await run(
        handler(),
        _inbound(
          'echo',
          catalogId: 'basic',
          args: {
            'value': {'@path': '/user/name'},
          },
        ),
      );
      expect(withSurface.value, 'Alice');

      final A2uiFunctionResponse headless = await run(
        handler(),
        _inbound(
          'echo',
          catalogId: 'basic',
          args: {
            'value': {'@path': '/user/name'},
          },
        ),
        withSurface: false,
      );
      expect(headless.value, isNull);
      expect(headless.error, isNull);

      final A2uiFunctionResponse indexErr = await run(
        handler(),
        _inbound(
          'echo',
          catalogId: 'basic',
          args: {
            'value': {'@call': '@index'},
          },
        ),
        withSurface: false,
      );
      expectError(
        indexErr,
        RpcErrorCode.executionError,
        '@index function can only be evaluated inside a collection template',
      );
    });

    test('resolves formatString template calls in a standalone handler catalog '
        'when surface lacks that catalog', () async {
      surface.dataModel.set('/count', 2);
      final Catalog<ComponentApi, FunctionImplementation> basic =
          BasicCatalog.v1_0();
      final FunctionImplementation fs = basic.functions['formatString']!;
      final FunctionImplementation rawPluralize = basic.functions['pluralize']!;
      final FunctionImplementation pluralize = _Fn(
        'pluralize',
        rawPluralize.execute,
        argumentSchema: rawPluralize.argumentSchema,
        allowedCallers: AllowedCallers.rendererOrAgent,
      );
      final Catalog<ComponentApi, FunctionImplementation> standalone = _catalog(
        'standalone-fmt',
        [
          _Fn(
            'formatString',
            fs.execute,
            allowedCallers: AllowedCallers.rendererOrAgent,
          ),
          pluralize,
        ],
      );
      final h = RpcHandler(
        catalogs: [catalog, standalone],
        outboundListener: sent.add,
      );
      addTearDown(h.dispose);

      final A2uiFunctionResponse r = await run(
        h,
        _inbound(
          'formatString',
          catalogId: 'standalone-fmt',
          args: {
            'value':
                r'Count ${/count}: '
                r"${pluralize(value: /count, one: 'drop', other: 'drops')}",
          },
        ),
        withSurface: true,
      );
      expect(r.error, isNull);
      expect(r.value, 'Count 2: drops');

      // Dynamic `@call` inside `call.args` targeting `standalone-fmt` resolves
      // before the outer RPC function executes.
      final Catalog<ComponentApi, FunctionImplementation> echoStandalone =
          _catalog('standalone-echo', [
            _Fn(
              'echo',
              (args, _) => args['value'],
              allowedCallers: AllowedCallers.agentOnly,
            ),
            _Fn(
              'formatString',
              fs.execute,
              allowedCallers: AllowedCallers.rendererOrAgent,
            ),
            pluralize,
          ]);
      final echoHandler = RpcHandler(
        catalogs: [catalog, echoStandalone],
        outboundListener: sent.add,
      );
      addTearDown(echoHandler.dispose);
      final A2uiFunctionResponse argRes = await run(
        echoHandler,
        _inbound(
          'echo',
          catalogId: 'standalone-echo',
          args: {
            'value': {
              '@call': 'formatString',
              'catalogId': 'standalone-echo',
              'args': {
                'value':
                    r'Arg: '
                    r"${pluralize(value: /count, one: 'drop', other: 'drops')}",
              },
            },
          },
        ),
        withSurface: true,
      );
      expect(argRes.error, isNull);
      expect(argRes.value, 'Arg: drops');

      // Pruned surface catalog sharing `basic` ID omits an agent-callable RPC
      // function registered on `RpcHandler.catalogs`:
      final Catalog<ComponentApi, FunctionImplementation> fullRpcBasic =
          _catalog('basic', [
            ...catalog.functions.values,
            _Fn(
              'rpcTemplate',
              fs.execute,
              allowedCallers: AllowedCallers.agentOnly,
            ),
            pluralize,
          ]);
      final prunedHandler = RpcHandler(
        catalogs: [fullRpcBasic],
        outboundListener: sent.add,
      );
      addTearDown(prunedHandler.dispose);
      final A2uiFunctionResponse prunedRes = await run(
        prunedHandler,
        _inbound(
          'rpcTemplate',
          catalogId: 'basic',
          args: {
            'value':
                r'Pruned: '
                r"${pluralize(value: /count, one: 'drop', other: 'drops')}",
          },
        ),
        withSurface: true,
      );
      expect(prunedRes.error, isNull);
      expect(prunedRes.value, 'Pruned: drops');

      // Concurrent async `handleCallRendererFunction` calls across two catalogs
      // on a shared surface (and surface-less) keep their own catalog scopes.
      final Catalog<ComponentApi, FunctionImplementation> asyncCatA = _catalog(
        'async-cat-a',
        [
          _Fn('asyncFormat', (args, ctx) async {
            await Future<void>.delayed(const Duration(milliseconds: 5));
            final Object? res = fs.execute(args, ctx);
            return res is ReadonlySignal ? res.value : res;
          }, allowedCallers: AllowedCallers.rendererOrAgent),
          _Fn(
            'tag',
            (args, ctx) => 'A',
            allowedCallers: AllowedCallers.rendererOrAgent,
          ),
        ],
      );
      final Catalog<ComponentApi, FunctionImplementation> asyncCatB = _catalog(
        'async-cat-b',
        [
          _Fn('asyncFormat', (args, ctx) async {
            await Future<void>.delayed(const Duration(milliseconds: 1));
            final Object? res = fs.execute(args, ctx);
            return res is ReadonlySignal ? res.value : res;
          }, allowedCallers: AllowedCallers.rendererOrAgent),
          _Fn(
            'tag',
            (args, ctx) => 'B',
            allowedCallers: AllowedCallers.rendererOrAgent,
          ),
        ],
      );
      final concurrentHandler = RpcHandler(
        catalogs: [catalog, asyncCatA, asyncCatB],
        outboundListener: sent.add,
      );
      addTearDown(concurrentHandler.dispose);
      final List<A2uiFunctionResponse> concurrentRes = await Future.wait([
        run(
          concurrentHandler,
          _inbound(
            'asyncFormat',
            catalogId: 'async-cat-a',
            id: 'conc-1',
            args: {'value': r'Surface:${tag()}'},
          ),
          withSurface: true,
        ),
        run(
          concurrentHandler,
          _inbound(
            'asyncFormat',
            catalogId: 'async-cat-b',
            id: 'conc-2',
            args: {'value': r'Surface:${tag()}'},
          ),
          withSurface: true,
        ),
        run(
          concurrentHandler,
          _inbound(
            'asyncFormat',
            catalogId: 'async-cat-a',
            id: 'conc-3',
            args: {'value': r'Headless:${tag()}'},
          ),
          withSurface: false,
        ),
        run(
          concurrentHandler,
          _inbound(
            'asyncFormat',
            catalogId: 'async-cat-b',
            id: 'conc-4',
            args: {'value': r'Headless:${tag()}'},
          ),
          withSurface: false,
        ),
      ]);
      expect(concurrentRes[0].value, 'Surface:A');
      expect(concurrentRes[1].value, 'Surface:B');
      expect(concurrentRes[2].value, 'Headless:A');
      expect(concurrentRes[3].value, 'Headless:B');
    });

    test('rejects nested rendererOnly calls before sibling arguments execute '
        'and enforces agent caller boundary on DataModel templates', () async {
      final sideEffects = <String>[];
      final FunctionImplementation fs =
          BasicCatalog.v1_0().functions['formatString']!;
      final Catalog<ComponentApi, FunctionImplementation> boundaryCat =
          _catalog('boundary-cat', [
            _Fn('mutatingAllowed', (_, _) {
              sideEffects.add('mutated');
              return 'ok';
            }, allowedCallers: AllowedCallers.rendererOrAgent),
            _Fn('secretRendererOnly', (_, _) {
              sideEffects.add('leaked');
              return 'SECRET';
            }, allowedCallers: AllowedCallers.rendererOnly),
            _Fn(
              'agentOnlyFn',
              (_, _) => 'AGENT_SECRET',
              allowedCallers: AllowedCallers.agentOnly,
            ),
            _Fn(
              'echoAll',
              (args, _) => Map<String, Object?>.from(args),
              allowedCallers: AllowedCallers.rendererOrAgent,
            ),
            _Fn(
              'renderTpl',
              fs.execute,
              argumentSchema: fs.argumentSchema,
              allowedCallers: AllowedCallers.rendererOrAgent,
            ),
          ]);
      final boundarySurface = SurfaceModel<ComponentApi>(
        's-boundary',
        defaultCatalog: boundaryCat,
        availableCatalogs: [boundaryCat],
        protocolVersion: '1.0',
      );
      boundarySurface.dataModel.set('/tpl', r'Leak: ${secretRendererOnly()}');
      final h = RpcHandler(catalogs: [boundaryCat], outboundListener: sent.add);
      addTearDown(h.dispose);

      // 1. Sibling `mutatingAllowed` must not run when a sibling nested
      // `@call` targets a `rendererOnly` function.
      final RendererFunctionResponseMessage siblingRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-sibling',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'echoAll',
                'catalogId': 'boundary-cat',
                'args': {
                  'first': {
                    '@call': 'mutatingAllowed',
                    'catalogId': 'boundary-cat',
                    'args': <String, Object?>{},
                  },
                  'second': [
                    {
                      '@call': 'secretRendererOnly',
                      'catalogId': 'boundary-cat',
                      'args': <String, Object?>{},
                    },
                  ],
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(
        siblingRes.response.error?.code,
        RpcErrorCode.invalidFunctionCall.wireValue,
      );
      expect(sideEffects, isEmpty);

      // 2. Dynamic `${secretRendererOnly()}` read via `@path` from DataModel
      // fails with `INVALID_FUNCTION_CALL`.
      final RendererFunctionResponseMessage tplRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-tpl',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'renderTpl',
                'catalogId': 'boundary-cat',
                'args': {
                  'value': {'@path': '/tpl'},
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(
        tplRes.response.error?.code,
        RpcErrorCode.invalidFunctionCall.wireValue,
      );
      expect(sideEffects, isEmpty);

      // 3. Nested `agentOnly` call succeeds under `callRendererFunction`.
      final RendererFunctionResponseMessage agentRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-agent',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'echoAll',
                'catalogId': 'boundary-cat',
                'args': {
                  'token': {
                    '@call': 'agentOnlyFn',
                    'catalogId': 'boundary-cat',
                    'args': <String, Object?>{},
                  },
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(agentRes.response.error, isNull);
      expect(agentRes.response.value, {'token': 'AGENT_SECRET'});

      // 4. 600 chained `@call` wrappers reject `secretRendererOnly` before
      // sibling runs, and >1000 levels fail closed with `EXECUTION_ERROR`.
      Object deepForbidden = <String, Object?>{
        '@call': 'secretRendererOnly',
        'catalogId': 'boundary-cat',
        'args': <String, Object?>{},
      };
      for (var i = 0; i < 600; i++) {
        deepForbidden = <String, Object?>{
          '@call': 'echoAll',
          'catalogId': 'boundary-cat',
          'args': <String, Object?>{'inner': deepForbidden},
        };
      }
      final RendererFunctionResponseMessage deepRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-deep-600',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'echoAll',
                'catalogId': 'boundary-cat',
                'args': {
                  'first': {
                    '@call': 'mutatingAllowed',
                    'catalogId': 'boundary-cat',
                    'args': <String, Object?>{},
                  },
                  'second': deepForbidden,
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(
        deepRes.response.error?.code,
        RpcErrorCode.invalidFunctionCall.wireValue,
      );
      expect(sideEffects, isEmpty);

      Object overDeep = 'leaf';
      for (var i = 0; i < 1005; i++) {
        overDeep = <Object>[overDeep];
      }
      final RendererFunctionResponseMessage overDeepRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-over-deep',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'echoAll',
                'catalogId': 'boundary-cat',
                'args': {
                  'first': {
                    '@call': 'mutatingAllowed',
                    'catalogId': 'boundary-cat',
                    'args': <String, Object?>{},
                  },
                  'second': overDeep,
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(
        overDeepRes.response.error?.code,
        RpcErrorCode.executionError.wireValue,
      );
      expect(sideEffects, isEmpty);

      // 5. Renderer-side `agentOnly` error leaves `details` null.
      expect(
        () => boundaryCat.invoke(
          'agentOnlyFn',
          const {},
          DataContext(boundarySurface.dataModel, boundaryCat.invoke, '/'),
        ),
        throwsA(
          isA<A2uiExpressionError>().having(
            (e) => e.details,
            'details',
            isNull,
          ),
        ),
      );

      // 6. Mixed-error template prioritizes `INVALID_FUNCTION_CALL` over an
      // earlier unknown-function error, and nested side-effecting args do not
      // run before the forbidden call is rejected.
      final RendererFunctionResponseMessage mixedTplRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-mixed-tpl',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'renderTpl',
                'catalogId': 'boundary-cat',
                'args': {'value': r'${noSuchFn()}${secretRendererOnly()}'},
              },
            ),
            surface: boundarySurface,
          );
      expect(
        mixedTplRes.response.error?.code,
        RpcErrorCode.invalidFunctionCall.wireValue,
      );

      final RendererFunctionResponseMessage eagerArgRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-eager-arg',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'renderTpl',
                'catalogId': 'boundary-cat',
                'args': {
                  'value': r'${secretRendererOnly(label: mutatingAllowed())}',
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(
        eagerArgRes.response.error?.code,
        RpcErrorCode.invalidFunctionCall.wireValue,
      );
      expect(sideEffects, isEmpty);

      // 7. Over-deep sibling alongside a shallow forbidden call still returns
      // `INVALID_FUNCTION_CALL` deterministically.
      final RendererFunctionResponseMessage mixedDepthRes = await h
          .handleCallRendererFunction(
            CallRendererFunctionMessage(
              version: '1.0',
              functionCallId: 'nested-depth-and-forbidden',
              surfaceId: 's-boundary',
              callFunction: {
                '@call': 'echoAll',
                'catalogId': 'boundary-cat',
                'args': {
                  'first': overDeep,
                  'second': {
                    '@call': 'secretRendererOnly',
                    'catalogId': 'boundary-cat',
                    'args': <String, Object?>{},
                  },
                },
              },
            ),
            surface: boundarySurface,
          );
      expect(
        mixedDepthRes.response.error?.code,
        RpcErrorCode.invalidFunctionCall.wireValue,
      );
      expect(sideEffects, isEmpty);
    });
  });
}
