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
import 'package:json_schema_builder/json_schema_builder.dart'
    hide ValidationResult;
import 'package:test/test.dart';

import 'support/test_catalog.dart';

/// A catalog function that hands its resolved arguments to [onExecute].
class _SpyFunction extends FunctionImplementation {
  _SpyFunction(String name, this.onExecute)
    : super(name: name, argumentSchema: Schema.object());

  final Object? Function(Map<String, dynamic> args) onExecute;

  @override
  Object? execute(
    Map<String, dynamic> args,
    DataContext context, [
    CancellationSignal? cancellationSignal,
  ]) => onExecute(args);
}

void main() {
  group('GenericBinder', () {
    late TestCatalog catalog;
    late SurfaceModel surface;

    setUp(() {
      catalog = TestCatalog();
      surface = SurfaceModel('s1', defaultCatalog: catalog);
    });

    test('resolves dynamic properties', () {
      final comp = ComponentModel('c1', 'Text', {
        'text': {'path': '/val'},
      });
      surface.componentsModel.addComponent(comp);
      surface.dataModel.set('/val', 'initial');

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestTextApi().schema);

      expect(
        (binder.resolvedProps.value['text'] as ResolvedBinding<Object?>).value,
        'initial',
      );

      surface.dataModel.set('/val', 'updated');
      expect(
        (binder.resolvedProps.value['text'] as ResolvedBinding<Object?>).value,
        'updated',
      );
    });

    test('resolves actions into callbacks', () async {
      String? actionName;
      surface.onAction.subscribe((action) {
        actionName = action.name;
      });

      final comp = ComponentModel('c1', 'Button', {
        'child': 'c2',
        'action': {
          'event': {'name': 'test_action'},
        },
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestButtonApi().schema);

      final Object? action = binder.resolvedProps.value['action'];
      expect(action, isA<Function>());
      await (action as Function)();

      expect(actionName, 'test_action');
    });

    group('local function actions', () {
      final calls = <Map<String, dynamic>>[];
      late SurfaceModel spySurface;
      final actions = <A2uiRendererAction>[];
      final errors = <A2uiRendererError>[];

      setUp(() {
        calls.clear();
        actions.clear();
        errors.clear();
        spySurface = SurfaceModel(
          's2',
          defaultCatalog: Catalog<ComponentApi, FunctionImplementation>(
            id: 'test',
            components: [TestButtonApi()],
            functions: [
              _SpyFunction('spy', (args) {
                calls.add(args);
                return null;
              }),
              _SpyFunction('failAsync', (_) async {
                await Future<void>.delayed(Duration.zero);
                throw StateError('async failure');
              }),
              _SpyFunction('slow', (args) async {
                await Future<void>.delayed(Duration.zero);
                calls.add({'slow': true, ...args});
                return null;
              }),
            ],
          ),
        );
        spySurface.onAction.subscribe(actions.add);
        spySurface.onError.subscribe(errors.add);
        spySurface.dataModel.set('/items', [
          {'label': 'first'},
          {'label': 'second'},
        ]);
      });

      Future<void> invokeAction(
        Map<String, dynamic> action, {
        String? basePath,
      }) async {
        final comp = ComponentModel('c1', 'Button', {
          'child': 'c2',
          'action': action,
        });
        spySurface.componentsModel.addComponent(comp);
        final context = ComponentContext(spySurface, comp, basePath: basePath);
        final binder = GenericBinder(context, TestButtonApi().schema);
        final Object? callback = binder.resolvedProps.value['action'];
        expect(callback, isA<Future<void> Function()>());
        await (callback as Future<void> Function())();
      }

      test('runs functionCall against the component data context', () async {
        await invokeAction({
          'functionCall': {
            'call': 'spy',
            'args': {
              'label': {'path': 'label'},
              'literal': 7,
            },
          },
        }, basePath: '/items/1');

        expect(calls, [
          {'label': 'second', 'literal': 7},
        ]);
        expect(actions, isEmpty);
        expect(errors, isEmpty);
      });

      test('runs unwrapped call against the component data context', () async {
        await invokeAction({
          'call': 'spy',
          'args': {
            'label': {'path': 'label'},
          },
        }, basePath: '/items/0');

        expect(calls, [
          {'label': 'first'},
        ]);
        expect(actions, isEmpty);
        expect(errors, isEmpty);
      });

      test('awaits a function that returns a Future', () async {
        await invokeAction({
          'functionCall': {
            'call': 'slow',
            'args': {'n': 1},
          },
        });

        expect(calls, [
          {'slow': true, 'n': 1},
        ]);
      });

      test('reports a missing function through onError', () async {
        await invokeAction({
          'functionCall': {'call': 'doesNotExist', 'args': <String, Object?>{}},
        });

        expect(actions, isEmpty);
        expect(errors, hasLength(1));
        expect(errors.single.code, 'EXPRESSION_ERROR');
        expect(errors.single.surfaceId, 's2');
        expect(errors.single.message, contains('doesNotExist'));
      });

      test('reports an async function failure through onError', () async {
        await invokeAction({
          'functionCall': {'call': 'failAsync', 'args': <String, Object?>{}},
        });

        expect(actions, isEmpty);
        expect(errors, hasLength(1));
        expect(errors.single.message, contains('async failure'));
      });
    });

    test('resolves each context entry as a separate dynamic value', () async {
      A2uiRendererAction? dispatchedAction;
      surface.onAction.subscribe((action) {
        dispatchedAction = action;
      });
      surface.dataModel.set('/tab', 'general');

      final comp = ComponentModel('c1', 'Button', {
        'child': 'c2',
        'action': {
          'event': {
            'name': 'navigate',
            'context': {
              'path': '/settings',
              'call': 'literal',
              'tab': {'path': '/tab'},
            },
          },
        },
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestButtonApi().schema);
      await (binder.resolvedProps.value['action'] as Future<void> Function())();

      expect(dispatchedAction, isNotNull);
      expect(dispatchedAction!.context, {
        'path': '/settings',
        'call': 'literal',
        'tab': 'general',
      });
    });

    test('resolves direct name action with userMessage and context', () async {
      A2uiRendererAction? dispatchedAction;
      surface.onAction.subscribe((action) {
        dispatchedAction = action;
      });

      surface.dataModel.set('/userId', 'u123');
      surface.dataModel.set('/msg', 'Sending message');

      final comp = ComponentModel('c1', 'Button', {
        'child': 'c2',
        'action': {
          'name': 'submit_direct',
          'userMessage': {'path': '/msg'},
          'context': {
            'user': {'path': '/userId'},
          },
        },
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestButtonApi().schema);

      final Object? action = binder.resolvedProps.value['action'];
      expect(action, isA<Function>());
      await (action as Function)();

      expect(dispatchedAction, isNotNull);
      expect(dispatchedAction!.name, 'submit_direct');
      expect(dispatchedAction!.userMessage, 'Sending message');
      expect(dispatchedAction!.context, {'user': 'u123'});
    });

    test('writes back a nested map with non-string keys', () {
      final comp = ComponentModel('c1', 'Text', {
        'text': {'path': '/val'},
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestTextApi().schema);
      final binding =
          binder.resolvedProps.value['text'] as WritableBinding<Object?>;

      binding.set({
        'byName': {'a': 1},
        'byIndex': {1: 'one'},
      });

      final written = surface.dataModel.get('/val') as Map;
      expect(written['byName'], isA<Map<String, Object?>>());
      expect(written['byIndex'], {1: 'one'});
    });

    test('writes back a snapshot holding a map with non-string keys', () {
      surface.dataModel.set('/val', {
        'byIndex': {1: 'one'},
      });
      final comp = ComponentModel('c1', 'Text', {
        'text': {'path': '/val'},
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestTextApi().schema);
      final binding =
          binder.resolvedProps.value['text'] as WritableBinding<Object?>;

      binding.set(binding.value);

      expect(surface.dataModel.get('/val'), {
        'byIndex': {1: 'one'},
      });
    });

    test('resolves structural children', () {
      final comp = ComponentModel('c1', 'Row', {
        'children': ['child1', 'child2'],
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestRowApi().schema);

      final children =
          binder.resolvedProps.value['children'] as List<ChildNode>;
      expect(children.length, 2);
      expect(children[0].id, 'child1');
      expect(children[1].id, 'child2');
    });

    test('caps a static child id list at maxDynamicChildListSize', () {
      final comp = ComponentModel('c1', 'Row', {
        'children': [
          for (int i = 0; i < maxDynamicChildListSize + 5; i++) 'child$i',
        ],
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestRowApi().schema);

      final children =
          binder.resolvedProps.value['children'] as List<ChildNode>;
      expect(children, hasLength(maxDynamicChildListSize));
      expect(children.last.id, 'child${maxDynamicChildListSize - 1}');
    });

    test('caps a static child id list nested in array items', () {
      final comp = ComponentModel('c1', 'Groups', {
        'groups': [
          {
            'children': [
              for (int i = 0; i < maxDynamicChildListSize + 3; i++) 'child$i',
            ],
          },
        ],
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(
        context,
        Schema.object(
          properties: {
            'groups': Schema.list(
              items: Schema.object(
                properties: {'children': CommonSchemas.childList},
              ),
            ),
          },
        ),
      );

      final groups = binder.resolvedProps.value['groups'] as List;
      final children = (groups.single as Map)['children'] as List<ChildNode>;
      expect(children, hasLength(maxDynamicChildListSize));
    });

    test('resolves checkable validation', () async {
      final comp = ComponentModel('c1', 'TextField', {
        'label': 'Name',
        'checks': [
          {
            'condition': {'path': '/valid'},
            'message': 'Must be valid',
          },
        ],
      });
      surface.componentsModel.addComponent(comp);
      surface.dataModel.set('/valid', false);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestTextFieldApi().schema);

      expect(binder.resolvedProps.value['isValid'], false);
      expect(binder.resolvedProps.value['validationErrors'], ['Must be valid']);
      expect(binder.resolvedProps.value['validationResults'], [
        const ValidationResult(
          valid: false,
          message: 'Must be valid',
          severity: 'error',
        ),
      ]);

      surface.dataModel.set('/valid', true);
      expect(binder.resolvedProps.value['isValid'], true);
      expect(binder.resolvedProps.value['validationErrors'], isEmpty);
      expect(binder.resolvedProps.value['validationResults'], isEmpty);
      binder.dispose();
    });

    test('evaluates checks returning ValidationResult maps and instances', () {
      final customCatalog = Catalog<ComponentApi, FunctionImplementation>(
        id: 'validation-test',
        components: [TestTextFieldApi()],
        functions: [_SpyFunction('checkResult', (args) => args['result'])],
      );
      final SurfaceModel<ComponentApi> customSurface = SurfaceModel(
        's-val',
        defaultCatalog: customCatalog,
      );
      customSurface.dataModel.set('/r1', {'valid': true});
      customSurface.dataModel.set('/r2', {
        'valid': false,
        'message': 'Function error message',
        'code': 'ERR_CUSTOM',
        'severity': 'error',
      });
      customSurface.dataModel.set('/r3', {
        'valid': false,
        'message': 'Weak password',
        'code': 'WARN_WEAK',
        'severity': 'warning',
      });
      customSurface.dataModel.set('/r4', {
        'valid': false,
        'message': 'Helpful hint',
        'code': 'INFO_HINT',
        'severity': 'info',
      });
      customSurface.dataModel.set('/r5', {'valid': false});

      final comp = ComponentModel('c1', 'TextField', {
        'label': 'Input',
        'checks': [
          {
            'condition': {
              'call': 'checkResult',
              'args': {
                'result': {'path': '/r1'},
              },
            },
            'message': 'Fallback 1',
          },
          {
            'condition': {
              'call': 'checkResult',
              'args': {
                'result': {'path': '/r2'},
              },
            },
          },
          {
            'condition': {
              'call': 'checkResult',
              'args': {
                'result': {'path': '/r3'},
              },
            },
          },
          {
            'condition': {
              'call': 'checkResult',
              'args': {
                'result': {'path': '/r4'},
              },
            },
          },
          {
            'condition': {
              'call': 'checkResult',
              'args': {
                'result': {'path': '/r5'},
              },
            },
            'message': 'Fallback 5',
          },
          {
            'condition': {
              'call': 'checkResult',
              'args': {
                'result': {'path': '/r2'},
              },
            },
            'message': 'Explicit rule override',
          },
          {
            'condition': {'path': '/r2'},
            'message': 'Path fallback ignored when message present',
          },
        ],
      });
      customSurface.componentsModel.addComponent(comp);

      final context = ComponentContext(customSurface, comp);
      final binder = GenericBinder(context, TestTextFieldApi().schema);

      expect(binder.resolvedProps.value['isValid'], isFalse);
      expect(binder.resolvedProps.value['validationErrors'], [
        'Function error message',
        'Fallback 5',
        'Explicit rule override',
        'Function error message',
      ]);
      expect(binder.resolvedProps.value['validationResults'], [
        const ValidationResult(
          valid: false,
          message: 'Function error message',
          code: 'ERR_CUSTOM',
          severity: 'error',
        ),
        const ValidationResult(
          valid: false,
          message: 'Weak password',
          code: 'WARN_WEAK',
          severity: 'warning',
        ),
        const ValidationResult(
          valid: false,
          message: 'Helpful hint',
          code: 'INFO_HINT',
          severity: 'info',
        ),
        const ValidationResult(
          valid: false,
          message: 'Fallback 5',
          severity: 'error',
        ),
        const ValidationResult(
          valid: false,
          message: 'Explicit rule override',
          code: 'ERR_CUSTOM',
          severity: 'error',
        ),
        const ValidationResult(
          valid: false,
          message: 'Function error message',
          code: 'ERR_CUSTOM',
          severity: 'error',
        ),
      ]);

      // Resolve errors while keeping warning and info active: isValid becomes
      // true.
      customSurface.dataModel.set('/r2', {'valid': true});
      customSurface.dataModel.set('/r5', const ValidationResult(valid: true));
      expect(binder.resolvedProps.value['isValid'], isTrue);
      expect(binder.resolvedProps.value['validationErrors'], isEmpty);
      expect(binder.resolvedProps.value['validationResults'], [
        const ValidationResult(
          valid: false,
          message: 'Weak password',
          code: 'WARN_WEAK',
          severity: 'warning',
        ),
        const ValidationResult(
          valid: false,
          message: 'Helpful hint',
          code: 'INFO_HINT',
          severity: 'info',
        ),
      ]);

      binder.dispose();
      customSurface.dispose();
    });

    test(
      'reports validation error for non-map rule entries in checks',
      () async {
        final errors = <A2uiRendererError>[];
        surface.onError.subscribe(errors.add);
        surface.dataModel.set('/valid', false);

        final comp = ComponentModel('c1', 'TextField', {
          'label': 'Name',
          'checks': [
            42,
            'not-a-rule-map',
            {
              'condition': {'path': '/valid'},
              'message': 'Must be valid',
            },
          ],
        });
        surface.componentsModel.addComponent(comp);

        final context = ComponentContext(surface, comp);
        final binder = GenericBinder(context, TestTextFieldApi().schema);
        await Future<void>.delayed(Duration.zero);

        expect(errors, hasLength(2));
        expect(errors[0].code, 'VALIDATION_FAILED');
        expect(errors[0].path, '/checks/0');
        expect(errors[1].code, 'VALIDATION_FAILED');
        expect(errors[1].path, '/checks/1');

        expect(binder.resolvedProps.value['isValid'], isFalse);
        expect(binder.resolvedProps.value['validationErrors'], [
          'Must be valid',
        ]);
        expect(binder.resolvedProps.value['validationResults'], [
          const ValidationResult(
            valid: false,
            message: 'Must be valid',
            severity: 'error',
          ),
        ]);

        binder.dispose();
      },
    );

    test('ValidationResult serializes and compares by value', () {
      final parsed = ValidationResult.fromJson({
        'valid': false,
        'message': 'Invalid input',
        'code': 'ERR_INVALID',
        'severity': 'warning',
      });
      const expected = ValidationResult(
        valid: false,
        message: 'Invalid input',
        code: 'ERR_INVALID',
        severity: 'warning',
      );
      expect(parsed, equals(expected));
      expect(parsed.hashCode, equals(expected.hashCode));
      expect(parsed.toJson(), {
        'valid': false,
        'message': 'Invalid input',
        'code': 'ERR_INVALID',
        'severity': 'warning',
      });
      expect(const ValidationResult(valid: true).toJson(), {'valid': true});
      expect(ValidationResult.fromEvaluation(true).toJson(), {'valid': true});
      expect(
        ValidationResult.fromJson({'valid': true, 'severity': 'error'})
            .severity,
        isNull,
      );
      expect(
        () => ValidationResult(valid: true, severity: 'error'),
        throwsA(isA<AssertionError>()),
      );
      expect(
        () => ValidationResult(valid: false, severity: 'invalid'),
        throwsA(isA<AssertionError>()),
      );
    });

    test('treats non-list checks as no rules', () {
      final errors = <A2uiRendererError>[];
      surface.onError.subscribe(errors.add);

      final comp = ComponentModel('c1', 'TextField', {
        'label': 'Name',
        'checks': 'not-a-list',
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestTextFieldApi().schema);

      expect(binder.resolvedProps.value['isValid'], isTrue);
      expect(binder.resolvedProps.value['validationErrors'], isEmpty);
      expect(binder.resolvedProps.value['validationResults'], isEmpty);
      expect(errors, isEmpty);
    });

    test(
      'handles non-map and untyped map entries in checks without TypeError',
      () async {
        final errors = <A2uiRendererError>[];
        surface.onError.subscribe(errors.add);

        final comp = ComponentModel('c1', 'TextField', {
          'label': 'Name',
          'checks': <Object?>[
            'not-a-map',
            <Object?, Object?>{
              'condition': <Object?, Object?>{'path': '/valid'},
              'message': 'Must be valid',
            },
          ],
        });
        surface.componentsModel.addComponent(comp);
        surface.dataModel.set('/valid', false);

        final context = ComponentContext(surface, comp);
        final binder = GenericBinder(context, TestTextFieldApi().schema);

        await Future<void>.delayed(const Duration(milliseconds: 10));

        expect(binder.resolvedProps.value['isValid'], isFalse);
        expect(binder.resolvedProps.value['validationErrors'], [
          'Must be valid',
        ]);
        expect(errors, isNotEmpty);
        expect(errors.first.code, 'VALIDATION_FAILED');

        surface.dataModel.set('/valid', true);
        expect(binder.resolvedProps.value['isValid'], isTrue);
        expect(binder.resolvedProps.value['validationErrors'], isEmpty);
      },
    );

    test('v1.0 @path produces WritableBinding while plain path is '
        'read-only', () {
      final v1Surface = SurfaceModel<ComponentApi>(
        's-v1',
        defaultCatalog: catalog.copyWith(
          protocolVersion: A2uiProtocolVersion.v1_0,
        ),
        protocolVersion: '1.0',
      );
      addTearDown(v1Surface.dispose);
      v1Surface.dataModel.set('/val', 'initial');

      final comp = ComponentModel('c1', 'Text', {
        'text': {'@path': '/val'},
      });
      v1Surface.componentsModel.addComponent(comp);

      final context = ComponentContext(v1Surface, comp);
      final binder = GenericBinder(context, TestTextApi().schema);

      final Object? binding = binder.resolvedProps.value['text'];
      expect(binding, isA<WritableBinding<Object?>>());
      final writable = binding as WritableBinding<Object?>;
      expect(writable.value, 'initial');
      expect(writable.path, '/val');

      writable.set('updated-v1');
      expect(v1Surface.dataModel.get('/val'), 'updated-v1');

      // Plain {'path': '/val'} in v1.0 is a literal map, not a WritableBinding.
      final comp2 = ComponentModel('c2', 'Text', {
        'text': {'path': '/val'},
      });
      v1Surface.componentsModel.addComponent(comp2);
      final binder2 = GenericBinder(
        ComponentContext(v1Surface, comp2),
        TestTextApi().schema,
      );
      final Object? plainBinding = binder2.resolvedProps.value['text'];
      expect(plainBinding, isNot(isA<WritableBinding<Object?>>()));
      expect(
        (plainBinding as ResolvedBinding<Object?>).value,
        '{"path":"/val"}',
      );
    });

    test(
      'v1.0 local function actions execute @call and reject plain call',
      () async {
        final calls = <Map<String, dynamic>>[];
        final actions = <A2uiRendererAction>[];
        final errors = <A2uiRendererError>[];
        final v1Surface = SurfaceModel<ComponentApi>(
          's-v1-fn',
          protocolVersion: '1.0',
          defaultCatalog: Catalog<ComponentApi, FunctionImplementation>(
            id: 'test-v1',
            protocolVersion: A2uiProtocolVersion.v1_0,
            components: [TestButtonApi()],
            functions: [
              _SpyFunction('spy', (args) {
                calls.add(args);
                return null;
              }),
              _SpyFunction('failAsync', (_) async {
                await Future<void>.delayed(Duration.zero);
                throw StateError('v1 async boom');
              }),
            ],
          ),
        );
        addTearDown(v1Surface.dispose);
        v1Surface.onAction.subscribe(actions.add);
        v1Surface.onError.subscribe(errors.add);
        v1Surface.dataModel.set('/items/0/label', 'v1-item');

        Future<void> invokeV1Action(
          Map<String, dynamic> action, {
          String? basePath,
        }) async {
          final comp = ComponentModel('c1', 'Button', {
            'child': 'c2',
            'action': action,
          });
          v1Surface.componentsModel.removeComponent('c1');
          v1Surface.componentsModel.addComponent(comp);
          final ctx = ComponentContext(v1Surface, comp, basePath: basePath);
          final binder = GenericBinder(ctx, TestButtonApi().schema);
          final callback =
              binder.resolvedProps.value['action'] as Future<void> Function();
          await callback();
          binder.dispose();
        }

        await invokeV1Action({
          'functionCall': {
            '@call': 'spy',
            'args': {
              'label': {'@path': 'label'},
            },
          },
        }, basePath: '/items/0');
        expect(calls, [
          {'label': 'v1-item'},
        ]);
        expect(actions, isEmpty);
        expect(errors, isEmpty);

        calls.clear();
        await invokeV1Action({
          '@call': 'spy',
          'args': {
            'label': {'@path': 'label'},
          },
        }, basePath: '/items/0');
        expect(calls, [
          {'label': 'v1-item'},
        ]);

        // Async failure in v1.0 @call reports function name in error message.
        await invokeV1Action({
          'functionCall': {'@call': 'failAsync', 'args': <String, Object?>{}},
        });
        expect(errors, hasLength(1));
        expect(errors.single.message, contains('failAsync'));

        // Plain 'call' in v1.0 is not a function call; fails action dispatch.
        errors.clear();
        calls.clear();
        await invokeV1Action({
          'functionCall': {'call': 'spy', 'args': <String, Object?>{}},
        });
        expect(calls, isEmpty);
        expect(actions, isEmpty);
        expect(errors, hasLength(1));
        expect(errors.single.code, 'INVALID_ACTION');
      },
    );

    test('v1.0 ChildListTemplate expands items using bindingFor', () {
      final v1Surface = SurfaceModel<ComponentApi>(
        's-v1-tpl',
        defaultCatalog: catalog.copyWith(
          protocolVersion: A2uiProtocolVersion.v1_0,
        ),
        protocolVersion: '1.0',
      );
      addTearDown(v1Surface.dispose);
      v1Surface.dataModel.set('/todos', [
        {'title': 'One'},
        {'title': 'Two'},
      ]);

      final comp = ComponentModel('c1', 'Row', {
        'children': {'path': '/todos', 'componentId': 'todo-item'},
      });
      v1Surface.componentsModel.addComponent(comp);

      final context = ComponentContext(v1Surface, comp);
      final binder = GenericBinder(context, TestRowApi().schema);

      final children =
          binder.resolvedProps.value['children'] as List<ChildNode>;
      expect(children, [
        ChildNode('todo-item', '/todos/0', index: 0),
        ChildNode('todo-item', '/todos/1', index: 1),
      ]);

      v1Surface.dataModel.set('/todos', [
        {'title': 'One'},
        {'title': 'Two'},
        {'title': 'Three'},
      ]);
      final updated = binder.resolvedProps.value['children'] as List<ChildNode>;
      expect(updated, hasLength(3));
      expect(updated[2], ChildNode('todo-item', '/todos/2', index: 2));
    });

    test('reports unrecognized action payloads via onError', () async {
      final actions = <A2uiRendererAction>[];
      final errors = <A2uiRendererError>[];
      surface.onAction.subscribe(actions.add);
      surface.onError.subscribe(errors.add);

      final comp = ComponentModel('c1', 'Button', {
        'child': 'c2',
        'action': {'unexpected': 'payload'},
      });
      surface.componentsModel.addComponent(comp);

      final context = ComponentContext(surface, comp);
      final binder = GenericBinder(context, TestButtonApi().schema);
      final callback =
          binder.resolvedProps.value['action'] as Future<void> Function();
      await callback();

      expect(actions, isEmpty);
      expect(errors, hasLength(1));
      expect(errors.single.code, 'INVALID_ACTION');
      expect(errors.single.surfaceId, 's1');
    });

    test(
      'resolves dynamic binding to an action payload before dispatching',
      () async {
        final actions = <A2uiRendererAction>[];
        final errors = <A2uiRendererError>[];
        surface.onAction.subscribe(actions.add);
        surface.onError.subscribe(errors.add);
        surface.dataModel.set('/boundAction', {
          'event': {
            'name': 'bound_submit',
            'context': {'from': 'binding'},
          },
        });

        final comp = ComponentModel('c1', 'Button', {
          'child': 'c2',
          'action': {'path': '/boundAction'},
        });
        surface.componentsModel.addComponent(comp);

        final context = ComponentContext(surface, comp);
        final binder = GenericBinder(context, TestButtonApi().schema);
        final callback =
            binder.resolvedProps.value['action'] as Future<void> Function();
        await callback();

        expect(errors, isEmpty);
        expect(actions, hasLength(1));
        expect(actions.single.name, 'bound_submit');
        expect(actions.single.context, {'from': 'binding'});
      },
    );

    group('inline actions', () {
      Map<String, dynamic> bind(
        Map<String, Schema> properties,
        Map<String, dynamic> props,
      ) {
        final comp = ComponentModel('c1', 'Select', props);
        surface.componentsModel.addComponent(comp);
        final binder = GenericBinder(
          ComponentContext(surface, comp),
          Schema.object(properties: properties),
        );
        return binder.resolvedProps.value;
      }

      test('keeps top-level event and functionCall strings as literals', () {
        final Map<String, dynamic> props = bind(
          {
            'label': Schema.string(),
            'event': Schema.string(),
            'functionCall': Schema.string(),
          },
          {'label': 'Pick', 'event': 'picked', 'functionCall': 'pick'},
        );

        expect(props['label'], 'Pick');
        expect(props['event'], 'picked');
        expect(props['functionCall'], 'pick');
      });

      test('does not bind a component whose only property is event', () {
        final Map<String, dynamic> props = bind(
          {'event': Schema.string()},
          {'event': 'picked'},
        );

        expect(props['event'], 'picked');
      });

      test('keeps list items that declare event as plain maps', () {
        final Map<String, dynamic> props = bind(
          {
            'options': Schema.list(
              items: Schema.object(
                properties: {
                  'label': Schema.string(),
                  'event': Schema.string(),
                },
              ),
            ),
          },
          {
            'options': [
              {'label': 'Red', 'event': 'red'},
              {'label': 'Blue', 'event': 'blue'},
            ],
          },
        );

        expect(props['options'], [
          {'label': 'Red', 'event': 'red'},
          {'label': 'Blue', 'event': 'blue'},
        ]);
      });

      test(
        'binds a schema whose only property is event or functionCall',
        () async {
          final actions = <A2uiRendererAction>[];
          surface.onAction.subscribe(actions.add);

          final Map<String, dynamic> props = bind(
            {
              'onPick': Schema.object(
                properties: {
                  'event': Schema.object(properties: {'name': Schema.string()}),
                },
              ),
              'onRun': Schema.object(
                properties: {'functionCall': Schema.object()},
              ),
            },
            {
              'onPick': {
                'event': {'name': 'picked'},
              },
              'onRun': {
                'functionCall': {'call': 'capitalize'},
              },
            },
          );

          expect(props['onRun'], isA<Future<void> Function()>());
          final Object? onPick = props['onPick'];
          expect(onPick, isA<Future<void> Function()>());
          await (onPick as Future<void> Function())();
          expect(actions.single.name, 'picked');
        },
      );
    });

    test(
      'resolves direct DataBinding/FunctionCall schemas and boolean unions',
      () {
        final CatalogApi parsed = Catalog.fromJson({
          r'$schema': 'https://json-schema.org/draft/2020-12/schema',
          'protocolVersion': '1.0',
          'catalogId': 'test/direct_dynamic',
          'components': {
            'Probe': {
              'type': 'object',
              'properties': {
                'component': {'const': 'Probe'},
                'binding': {r'$ref': r'common_types.json#/$defs/DataBinding'},
                'computed': {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                'flag': {
                  'oneOf': [
                    {'type': 'boolean'},
                    {r'$ref': r'common_types.json#/$defs/DataBinding'},
                    {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                  ],
                },
                'constrainedFlag': {
                  'oneOf': [
                    {'type': 'boolean'},
                    {r'$ref': r'common_types.json#/$defs/DataBinding'},
                    {
                      'allOf': [
                        {r'$ref': r'common_types.json#/$defs/FunctionCall'},
                        {
                          'type': 'object',
                          'properties': {
                            'returnType': {'const': 'boolean'},
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        });
        final customCatalog = Catalog<ComponentApi, FunctionImplementation>(
          id: parsed.id,
          protocolVersion: parsed.protocolVersion,
          components: parsed.components.values.toList(),
          functions: [_SpyFunction('shout', (args) => '${args['label']}!')],
        );
        final v1Surface = SurfaceModel<ComponentApi>(
          's_v1',
          defaultCatalog: customCatalog,
          protocolVersion: '1.0',
        );
        v1Surface.dataModel.set('/name', 'Ada');
        v1Surface.dataModel.set('/flag', {'valid': false, 'message': 'No'});
        final comp = ComponentModel('c_probe', 'Probe', {
          'binding': {'@path': '/name'},
          'computed': {
            '@call': 'shout',
            'args': {
              'label': {'@path': '/name'},
            },
          },
          'flag': {'@path': '/flag'},
          'constrainedFlag': {'@path': '/flag'},
        });
        v1Surface.componentsModel.addComponent(comp);

        final binder = GenericBinder(
          ComponentContext(v1Surface, comp),
          customCatalog.components['Probe']!.schema,
        );
        final initialBinding =
            binder.resolvedProps.value['binding']! as WritableBinding<Object?>;
        expect(initialBinding.value, 'Ada');
        expect(
          (binder.resolvedProps.value['computed']! as ResolvedBinding<Object?>)
              .value,
          'Ada!',
        );
        expect(
          (binder.resolvedProps.value['flag']! as ResolvedBinding<Object?>)
              .value,
          isFalse,
        );
        expect(
          (binder.resolvedProps.value['constrainedFlag']!
                  as ResolvedBinding<Object?>)
              .value,
          isFalse,
        );

        initialBinding.set('Grace');
        expect(v1Surface.dataModel.get('/name'), 'Grace');
        expect(
          (binder.resolvedProps.value['binding']! as WritableBinding<Object?>)
              .value,
          'Grace',
        );
        expect(
          (binder.resolvedProps.value['computed']! as ResolvedBinding<Object?>)
              .value,
          'Grace!',
        );
        binder.dispose();
        v1Surface.dispose();
      },
    );

    test('coerces DynamicString primitives and edge-case doubles while '
        'preserving null, containers, and mixed unions', () {
      final CatalogApi parsed = Catalog.fromJson({
        r'$schema': 'https://json-schema.org/draft/2020-12/schema',
        'protocolVersion': '1.0',
        'catalogId': 'test/dynamic_string_coercion',
        'components': {
          'Probe': {
            'type': 'object',
            'properties': {
              'component': {'const': 'Probe'},
              'text': {r'$ref': r'common_types.json#/$defs/DynamicString'},
              'nullableInline': {
                'oneOf': [
                  {'type': 'string'},
                  {'type': 'null'},
                  {r'$ref': r'common_types.json#/$defs/DataBinding'},
                ],
              },
              'nullableDynamic': {
                'oneOf': [
                  {r'$ref': r'common_types.json#/$defs/DynamicString'},
                  {'type': 'null'},
                ],
              },
              'allOfRefined': {
                'allOf': [
                  {r'$ref': r'common_types.json#/$defs/DynamicValue'},
                  {r'$ref': r'common_types.json#/$defs/DynamicString'},
                ],
              },
              'mixedDynamic': {
                'oneOf': [
                  {r'$ref': r'common_types.json#/$defs/DynamicString'},
                  {r'$ref': r'common_types.json#/$defs/DynamicNumber'},
                ],
              },
              'mixedLiteral': {
                'oneOf': [
                  {r'$ref': r'common_types.json#/$defs/DynamicString'},
                  {'type': 'number'},
                ],
              },
            },
          },
        },
      });
      final customCatalog = Catalog<ComponentApi, FunctionImplementation>(
        id: parsed.id,
        protocolVersion: parsed.protocolVersion,
        components: parsed.components.values.toList(),
      );
      final v1Surface = SurfaceModel<ComponentApi>(
        's_coerce',
        defaultCatalog: customCatalog,
        protocolVersion: '1.0',
      );
      v1Surface.dataModel.set('/val', true);
      v1Surface.dataModel.set('/nullable', 7);
      v1Surface.dataModel.set('/allof', false);
      v1Surface.dataModel.set('/num', 42);
      v1Surface.dataModel.set('/a11yLabel', true);
      v1Surface.dataModel.set('/a11yDesc', 3.5);

      final comp = ComponentModel('c_coerce', 'Probe', {
        'text': {'@path': '/val'},
        'nullableInline': {'@path': '/nullable'},
        'nullableDynamic': {'@path': '/nullable'},
        'allOfRefined': {'@path': '/allof'},
        'mixedDynamic': {'@path': '/num'},
        'mixedLiteral': {'@path': '/num'},
        '@accessibility': {
          'label': {'@path': '/a11yLabel'},
          'description': {'@path': '/a11yDesc'},
        },
      });
      v1Surface.componentsModel.addComponent(comp);

      final binder = GenericBinder(
        ComponentContext(v1Surface, comp),
        customCatalog.components['Probe']!.schema,
      );

      Object? readProp(String key) =>
          (binder.resolvedProps.value[key]! as ResolvedBinding<Object?>).value;
      Object? readA11y(String key) =>
          ((binder.resolvedProps.value['@accessibility']!
                      as Map<String, dynamic>)[key]!
                  as ResolvedBinding<Object?>)
              .value;

      expect(readProp('text'), 'true');
      expect(readProp('nullableInline'), '7');
      expect(readProp('nullableDynamic'), '7');
      expect(readProp('allOfRefined'), 'false');
      // Mixed unions must not coerce numeric values into strings.
      expect(readProp('mixedDynamic'), 42);
      expect(readProp('mixedLiteral'), 42);
      expect(readA11y('label'), 'true');
      expect(readA11y('description'), '3.5');

      final cases = <(Object?, Object?)>[
        (false, 'false'),
        (0, '0'),
        (0.0, '0'),
        (-0.0, '0'),
        (1.0, '1'),
        (-42, '-42'),
        (3.14, '3.14'),
        (1e-5, '0.00001'),
        (1e-6, '0.000001'),
        (1e-7, '1e-7'),
        (double.nan, 'NaN'),
        (double.infinity, 'Infinity'),
        (double.negativeInfinity, '-Infinity'),
        (1e19, '10000000000000000000'),
        (1e21, '1e+21'),
        (1e25, '1e+25'),
        (-1e25, '-1e+25'),
        (null, null),
        ({'nested': 1}, '{"nested":1}'),
        ([1, 2], '[1,2]'),
      ];
      for (final (Object? raw, Object? expected) in cases) {
        v1Surface.dataModel.set('/val', raw);
        expect(readProp('text'), expected);
      }

      // Reactive updates on @accessibility coerce to strings.
      v1Surface.dataModel.set('/a11yLabel', 404);
      v1Surface.dataModel.set('/a11yDesc', false);
      expect(readA11y('label'), '404');
      expect(readA11y('description'), 'false');

      binder.dispose();
      v1Surface.dispose();
    });
  });
}
