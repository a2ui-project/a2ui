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

import 'package:a2ui_core/a2ui_core.dart';
import 'package:test/test.dart';

void main() {
  group('DataModel (Dart-specific signal caching)', () {
    test('returns identical cached ReadonlySignal for equivalent paths', () {
      final model = DataModel({'foo': 'bar'});
      addTearDown(model.dispose);

      final ReadonlySignal<Object?> s1 = model.watch('/foo');
      final ReadonlySignal<Object?> s2 = model.watch('/foo/');
      final ReadonlySignal<Object?> s3 = model.watch('//foo//');

      expect(identical(s1, s2), isTrue);
      expect(identical(s1, s3), isTrue);
    });

    test('returns identical cached ReadonlySignal for relative and '
        'absolute equivalents', () {
      final model = DataModel({'foo': 'bar'});
      addTearDown(model.dispose);

      final ReadonlySignal<Object?> s1 = model.watch('/foo');
      final ReadonlySignal<Object?> s2 = model.watch('foo');

      expect(identical(s1, s2), isTrue);
    });
  });

  group('DataModel deep-copy ownership and Map normalization', () {
    test('a const seed does not make later writes throw', () {
      const seed = <String, Object?>{
        'form': <String, Object?>{'email': ''},
      };
      final model = DataModel(seed);
      addTearDown(model.dispose);

      model.set('/form/email', 'a@b.com');

      expect(model.get('/form/email'), 'a@b.com');
    });

    test('a const value set at the root behaves the same', () {
      const seed = <String, Object?>{
        'form': <String, Object?>{'email': ''},
      };
      final model = DataModel();
      addTearDown(model.dispose);
      model.set('', seed);

      model.set('/form/email', 'a@b.com');

      expect(model.get('/form/email'), 'a@b.com');
    });

    test('a const value set at a path behaves the same', () {
      const branch = <String, Object?>{'email': ''};
      final model = DataModel();
      addTearDown(model.dispose);
      model.set('/form', branch);

      model.set('/form/email', 'a@b.com');

      expect(model.get('/form/email'), 'a@b.com');
    });

    test('a const list set at a path behaves the same', () {
      const rows = <Object?>[
        <String, Object?>{'label': 'one'},
      ];
      final model = DataModel();
      addTearDown(model.dispose);
      model.set('/rows', rows);

      model.set('/rows/0/label', 'two');

      expect(model.get('/rows/0/label'), 'two');
    });

    test('mutating the seed afterwards does not reach inside the model', () {
      final seed = <String, Object?>{
        'form': <String, Object?>{'email': 'first'},
      };
      final model = DataModel(seed);
      addTearDown(model.dispose);

      (seed['form']! as Map<String, Object?>)['email'] = 'second';

      expect(model.get('/form/email'), 'first');
    });

    test('writing does not reach back out into the caller value', () {
      final value = <String, Object?>{'email': 'first'};
      final model = DataModel();
      addTearDown(model.dispose);
      model.set('/form', value);

      model.set('/form/email', 'second');

      expect(value['email'], 'first');
      expect(model.get('/form/email'), 'second');
    });

    test('normalizes untyped Map<dynamic, dynamic> on init and set for '
        'traversal', () {
      final decoded = <dynamic, dynamic>{
        'form': <dynamic, dynamic>{'email': 'a@b.com'},
      };
      final model = DataModel(decoded);
      addTearDown(model.dispose);

      expect(model.get('/form/email'), 'a@b.com');
      expect(model.hasPath('/form/email'), isTrue);

      model.set('/nested', <dynamic, dynamic>{});
      expect(model.hasPath('/nested'), isTrue);
      model.set('/nested/name', 'Alice');
      expect(model.get('/nested/name'), 'Alice');
      expect(model.hasPath('/nested/name'), isTrue);
    });

    test('a map with non-string keys is preserved as a value', () {
      final model = DataModel();
      addTearDown(model.dispose);
      model.set('/byIndex', {1: 'one', 2: 'two'});

      expect(model.get('/byIndex'), {1: 'one', 2: 'two'});
    });
  });

  group('DataModel root writes and primitive root guard', () {
    test(
      'set at root with primitive stores primitive and rejects child writes',
      () {
        final model = DataModel();
        addTearDown(model.dispose);

        model.set('/', 42);
        expect(model.get('/'), 42);
        expect(() => model.set('/a', 1), throwsA(isA<A2uiDataError>()));
        expect(model.get('/'), 42);

        model.set('/', null);
        expect(model.get('/'), <String, Object?>{});
        model.set('/a', 1);
        expect(model.get('/a'), 1);
      },
    );
  });

  group('DataModel delete, hasPath, and resolvePath', () {
    test('delete removes map key and notifies watchers', () {
      final model = DataModel({
        'a': {'b': 1, 'c': 2},
      });
      addTearDown(model.dispose);

      final ReadonlySignal<Object?> parentSignal = model.watch('/a');
      final ReadonlySignal<Object?> childSignal = model.watch('/a/b');
      expect(parentSignal.value, {'b': 1, 'c': 2});
      expect(childSignal.value, 1);

      model.delete('/a/b');

      expect(model.hasPath('/a/b'), isFalse);
      expect(model.get('/a/b'), isNull);
      expect(parentSignal.value, {'c': 2});
      expect(childSignal.value, isNull);
    });

    test(
      'delete nulls an in-bounds list slot and ignores one out of bounds',
      () {
        final model = DataModel({
          'items': ['x', 'y'],
        });
        addTearDown(model.dispose);

        model.delete('/items/0');
        expect(model.get('/items'), [null, 'y']);

        model.delete('/items/99');
        expect(model.get('/items'), [null, 'y']);
      },
    );

    test('hasPath distinguishes explicit null from absent key', () {
      final model = DataModel({
        'explicitNull': null,
        'items': ['a', null],
      });
      addTearDown(model.dispose);

      expect(model.hasPath('/'), isTrue);
      expect(model.hasPath('/explicitNull'), isTrue);
      expect(model.hasPath('/missingKey'), isFalse);
      expect(model.hasPath('/explicitNull/child'), isFalse);
      expect(model.hasPath('/items/0'), isTrue);
      expect(model.hasPath('/items/1'), isTrue);
      expect(model.hasPath('/items/2'), isFalse);
      expect(model.hasPath('/items/nonNumeric'), isFalse);
    });

    test(
      'static resolvePath resolves relative, absolute, empty, and dot paths',
      () {
        expect(DataModel.resolvePath('/abs/path', '/base'), '/abs/path');
        expect(DataModel.resolvePath('rel', '/base'), '/base/rel');
        expect(DataModel.resolvePath('rel/sub', '/base/'), '/base/rel/sub');
        expect(DataModel.resolvePath('rel/sub', '/base///'), '/base/rel/sub');
        expect(DataModel.resolvePath('standalone'), '/standalone');
        expect(DataModel.resolvePath('standalone', '/'), '/standalone');
        expect(DataModel.resolvePath('', '/user'), '/user');
        expect(DataModel.resolvePath('', '/user/'), '/user');
        expect(DataModel.resolvePath('.', '/user'), '/user');
        expect(DataModel.resolvePath('', '/'), '/');
        expect(DataModel.resolvePath('.', '/'), '/');
        expect(DataModel.resolvePath(''), '/');
        expect(DataModel.resolvePath('.'), '/');
      },
    );

    test(
      'get and set reject malformed tilde escapes directly on DataModel',
      () {
        final model = DataModel({'a': 1});
        addTearDown(model.dispose);

        expect(() => model.get('/a~2b'), throwsA(isA<A2uiDataError>()));
        expect(() => model.set('/a~', 1), throwsA(isA<A2uiDataError>()));
        expect(() => model.hasPath('/a~2b'), throwsA(isA<A2uiDataError>()));
        expect(() => model.delete('/a~'), throwsA(isA<A2uiDataError>()));
        expect(
          () => model.watch<Object?>('a~9/b'),
          throwsA(isA<A2uiDataError>()),
        );
        expect(() => model.get('/a~~0b'), throwsA(isA<A2uiDataError>()));
      },
    );
  });

  group('DataModel JSON Pointer parsing', () {
    test('unescapes ~1 and ~0 in segments and keeps them distinct from /', () {
      final model = DataModel();
      addTearDown(model.dispose);

      // Per RFC 6901 section 3, "/a~1b" is the single key "a/b" and
      // "/a~0b" is the single key "a~b"; neither is the two-key path /a/b.
      model.set('/a~1b', 1);
      model.set('/a~0b', 2);
      model.set('/a/b', 3);

      expect(model.get('/a~1b'), 1);
      expect(model.get('/a~0b'), 2);
      expect(model.get('/a/b'), 3);
      expect(model.get('/'), {
        'a/b': 1,
        'a~b': 2,
        'a': {'b': 3},
      });
      expect(
        identical(model.watch<Object?>('/a~1b'), model.watch<Object?>('/a/b')),
        isFalse,
      );
      expect(
        identical(model.watch<Object?>('/a~1b'), model.watch<Object?>('/a~1b')),
        isTrue,
      );
    });

    test('notifies a watcher whose key contains an escaped slash', () {
      final model = DataModel({'a/b': 'old'});
      addTearDown(model.dispose);

      final ReadonlySignal<Object?> sig = model.watch('/a~1b');
      expect(sig.value, 'old');
      model.set('/a~1b', 'new');
      expect(sig.value, 'new');
    });

    test('rejects prototype-pollution segments on every entry point', () {
      final model = DataModel({'safe': 1});
      addTearDown(model.dispose);

      for (final forbidden in const ['__proto__', 'constructor', 'prototype']) {
        expect(() => model.get('/$forbidden'), throwsA(isA<A2uiDataError>()));
        expect(
          () => model.set('/safe/$forbidden/x', 1),
          throwsA(isA<A2uiDataError>()),
        );
        expect(
          () => model.hasPath('a/$forbidden/b'),
          throwsA(isA<A2uiDataError>()),
        );
        expect(
          () => model.delete('/$forbidden'),
          throwsA(isA<A2uiDataError>()),
        );
        expect(
          () => model.watch<Object?>('/$forbidden'),
          throwsA(isA<A2uiDataError>()),
        );
      }
      expect(model.get('/'), {'safe': 1});
    });

    test('treats empty, root, and doubled-slash paths as the root or the same '
        'segments', () {
      final model = DataModel({'foo': 'bar'});
      addTearDown(model.dispose);

      expect(model.get(''), {'foo': 'bar'});
      expect(model.get('/'), {'foo': 'bar'});
      expect(model.get('//foo//'), 'bar');
      expect(model.hasPath(''), isTrue);
    });

    test(
      'subscribe reads value, notifies on change, and stops on unsubscribe',
      () {
        final model = DataModel({
          'user': {'name': 'Alice'},
        });
        addTearDown(model.dispose);

        final changes = <String?>[];
        final DataSubscription<String> sub = model.subscribe<String>(
          '/user/name',
          changes.add,
        );
        expect(sub, isA<Subscription>());
        expect(sub.value, 'Alice');
        expect(changes, isEmpty);

        model.set('/user/name', 'Bob');
        expect(sub.value, 'Bob');
        expect(changes, ['Bob']);

        sub.unsubscribe();
        sub.unsubscribe();
        model.set('/user/name', 'Charlie');
        expect(changes, ['Bob']);
      },
    );

    test('dispose unsubscribes active DataSubscriptions', () {
      final model = DataModel({'count': 1});
      final changes = <int?>[];
      model.subscribe<int>('/count', changes.add);

      model.set('/count', 2);
      expect(changes, [2]);

      model.dispose();
      model.set('/count', 3);
      expect(changes, [2]);
    });

    test('subscribe<T> coexists with watch<Object?> on the same path', () {
      final model = DataModel({'greeting': 'hello'});
      addTearDown(model.dispose);

      final ReadonlySignal<Object?> untyped = model.watch<Object?>('/greeting');
      final changes = <String?>[];
      final DataSubscription<String> sub = model.subscribe<String>(
        '/greeting',
        changes.add,
      );

      expect(untyped.value, 'hello');
      expect(sub.value, 'hello');

      model.set('/greeting', 'world');
      expect(untyped.value, 'world');
      expect(sub.value, 'world');
      expect(changes, ['world']);
    });

    test('subscribe<T> followed by watch<String> does not throw TypeError', () {
      final model = DataModel({'name': 'Ada'});
      addTearDown(model.dispose);

      final DataSubscription<String> sub = model.subscribe<String>(
        '/name',
        (_) {},
      );
      expect(sub.value, 'Ada');

      final ReadonlySignal<String?> typedWatcher = model.watch<String>('/name');
      expect(typedWatcher.value, 'Ada');

      final ReadonlySignal<String?> secondWatcher = model.watch<String>(
        '/name',
      );
      expect(identical(typedWatcher, secondWatcher), isTrue);

      model.set('/name', 'Grace');
      expect(typedWatcher.value, 'Grace');
      expect(sub.value, 'Grace');
    });

    test(
      'watch<String> followed by non-string set does not throw TypeError',
      () {
        final model = DataModel({'value': 'initial'});
        addTearDown(model.dispose);

        final ReadonlySignal<String?> watcher = model.watch<String>('/value');
        expect(watcher.value, 'initial');

        // Writing a non-string value (int) to the path must not throw.
        expect(() => model.set('/value', 42), returnsNormally);
        expect(model.get('/value'), 42);
      },
    );
  });

  group('DataModel atomic writes on invalid paths', () {
    const int overLimit = maxAutoVivifyIndex + 1;

    final cases = <({String name, Object? initial, String path})>[
      (
        name: 'empty root auto-vivified list',
        initial: <String, Object?>{},
        path: '/newArray/$overLimit',
      ),
      (
        name: 'deep auto-vivified list with trailing segment',
        initial: <String, Object?>{},
        path: '/a/newArray/$overLimit/field',
      ),
      (
        name: 'null intermediate map slot',
        initial: <String, Object?>{'user': null},
        path: '/user/items/$overLimit',
      ),
      (
        name: 'existing list padded before out-of-bounds child index',
        initial: <String, Object?>{
          'items': <Object?>['a'],
        },
        path: '/items/5/$overLimit',
      ),
      (
        name: 'null element inside existing list',
        initial: <String, Object?>{
          'items': <Object?>[null],
        },
        path: '/items/0/nested/$overLimit',
      ),
      (
        name: 'multi-dimensional auto-vivified lists',
        initial: <String, Object?>{},
        path: '/a/0/$overLimit',
      ),
      (
        name: 'list root padded before out-of-bounds child index',
        initial: <Object?>['a'],
        path: '/5/$overLimit',
      ),
      (
        name: 'non-numeric segment on nested existing list',
        initial: <String, Object?>{
          'items': <Object?>[
            <Object?>['a'],
          ],
        },
        path: '/items/0/bad',
      ),
      (
        name: 'primitive intermediate segment',
        initial: <String, Object?>{'a': 'primitive'},
        path: '/a/b/$overLimit',
      ),
    ];

    for (final testCase in cases) {
      test(
        'leaves state unchanged and skips notifications (${testCase.name})',
        () {
          final model = DataModel(testCase.initial);
          addTearDown(model.dispose);

          var notifications = 0;
          model.subscribe<Object?>('/', (_) => notifications++);

          expect(
            () => model.set(testCase.path, 'x'),
            throwsA(
              isA<A2uiDataError>().having(
                (A2uiDataError e) => e.path,
                'path',
                testCase.path,
              ),
            ),
          );

          expect(model.get('/'), equals(testCase.initial));
          if (testCase.initial is List<Object?>) {
            expect(
              (model.get('/')! as List<Object?>).length,
              (testCase.initial! as List<Object?>).length,
            );
          } else if (testCase.initial is Map<String, Object?>) {
            final Object? initialItems =
                (testCase.initial! as Map<String, Object?>)['items'];
            if (initialItems is List<Object?>) {
              expect(
                (model.get('/items')! as List<Object?>).length,
                initialItems.length,
              );
            }
          }
          expect(notifications, 0);
        },
      );
    }

    test(
      'allows large numeric keys on existing maps and exact maxAutoVivifyIndex',
      () {
        final model = DataModel(<String, Object?>{'map': <String, Object?>{}});
        addTearDown(model.dispose);

        model.set('/map/$overLimit', 'nested');
        model.set('/$overLimit', 'root');
        expect(model.get('/map/$overLimit'), 'nested');
        expect(model.get('/$overLimit'), 'root');

        model.set('/b/arr/$maxAutoVivifyIndex', 'boundary');
        expect(model.get('/b/arr/$maxAutoVivifyIndex'), 'boundary');
      },
    );
  });
}
