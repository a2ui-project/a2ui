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
import 'dart:convert';

import 'package:collection/collection.dart';
import 'package:json_schema_builder/json_schema_builder.dart'
    hide ValidationResult;

import '../core/catalog.dart';
import '../core/common.dart';
import '../core/component_model.dart';
import '../core/messages.dart';
import '../core/metadata.dart';
import '../core/validation_result.dart';
import '../primitives/errors.dart';
import '../primitives/event_notifier.dart';
import '../primitives/reactivity.dart';
import '../primitives/reference_schema.dart';
import '../security/url_schema.dart';
import '../security/url_security_policy.dart';
import 'component_context.dart';
import 'data_context.dart';
import 'resolved_binding.dart';

/// Represents the intended runtime behavior of a property parsed from
/// its schema.
enum Behavior { dynamic, action, structural, checkable, static, object, array }

class BehaviorNode {
  final Behavior type;
  final Map<String, BehaviorNode>? shape;
  final BehaviorNode? element;
  final bool isBoolean;
  final bool isString;

  /// How a [Behavior.dynamic] or [Behavior.static] property uses the URL it
  /// holds, when its schema marks it with `x-a2ui-url-context`. The binder
  /// passes every resolved value of such a property through the surface's
  /// URL security policy.
  final UrlContext? urlContext;

  /// Whether the schema declares the property's URL context, including
  /// `"none"`, which leaves [urlContext] null.
  final bool declaresUrlContext;

  /// For a [Behavior.object], the behavior of keys [shape] doesn't list,
  /// from a schema-valued `additionalProperties`. Kept only when it carries a
  /// URL context, so unlisted keys otherwise stay static.
  final BehaviorNode? catchall;

  /// For a [Behavior.object], the behaviors of keys matching a
  /// `patternProperties` pattern, tried in order before [catchall]. Kept only
  /// when one carries a URL context.
  final List<(RegExp, BehaviorNode)>? patterns;

  BehaviorNode(
    this.type, {
    this.shape,
    this.element,
    this.isBoolean = false,
    this.isString = false,
    this.urlContext,
    this.declaresUrlContext = false,
    this.catchall,
    this.patterns,
  });

  /// This node with the given fields replaced.
  BehaviorNode copyWith({
    Map<String, BehaviorNode>? shape,
    BehaviorNode? element,
    UrlContext? urlContext,
    bool? declaresUrlContext,
    BehaviorNode? catchall,
    List<(RegExp, BehaviorNode)>? patterns,
  }) => BehaviorNode(
    type,
    shape: shape ?? this.shape,
    element: element ?? this.element,
    isBoolean: isBoolean,
    isString: isString,
    urlContext: urlContext ?? this.urlContext,
    declaresUrlContext: declaresUrlContext ?? this.declaresUrlContext,
    catchall: catchall ?? this.catchall,
    patterns: patterns ?? this.patterns,
  );

  /// The behavior of the key [key] of a [Behavior.object] value.
  BehaviorNode childBehavior(String key) {
    final BehaviorNode? listed = shape?[key];
    if (listed != null) return listed;
    for (final (RegExp pattern, BehaviorNode node) in patterns ?? const []) {
      if (pattern.hasMatch(key)) return node;
    }
    return catchall ?? BehaviorNode(Behavior.static);
  }

  /// Whether a node below this one has a URL context.
  bool get carriesNestedUrl =>
      (shape?.values.any((node) => node.carriesUrl) ?? false) ||
      (element?.carriesUrl ?? false) ||
      (catchall?.carriesUrl ?? false) ||
      (patterns?.any((entry) => entry.$2.carriesUrl) ?? false);

  /// Whether this node or one below it has a URL context.
  bool get carriesUrl => urlContext != null || carriesNestedUrl;
}

Object? _coerceDynamicString(Object? value) {
  if (value is bool) return value ? 'true' : 'false';
  if (value is double) {
    if (value == 0) return '0';
    final s = value.toString();
    return s.endsWith('.0') ? s.substring(0, s.length - 2) : s;
  }
  if (value is num) return value.toString();
  if (value is Map || value is List) {
    try {
      return jsonEncode(value);
    } on Object {
      return value;
    }
  }
  return value;
}

/// An unresolved child reference and the data scope it would render against.
///
/// The binder emits one per entry of a static `ChildList` array or expanded
/// template, up to [maxDynamicChildListSize]. A descriptor is not a mounted
/// node and owns no lifecycle.
class ChildNode {
  /// The referenced component id.
  final String id;

  /// The absolute data path for this reference's component instance.
  final String basePath;

  /// The item's 0-based position when a template expanded this reference;
  /// null for an entry of a static id array.
  final int? index;

  ChildNode(this.id, this.basePath, {this.index});

  @override
  bool operator ==(Object other) =>
      other is ChildNode &&
      id == other.id &&
      basePath == other.basePath &&
      index == other.index;

  @override
  int get hashCode => Object.hash(id, basePath, index);

  /// Serializes the id and scope; [index] is implied by [basePath].
  Map<String, dynamic> toJson() => {'id': id, 'basePath': basePath};
}

/// Takes a component's raw JSON properties (which may contain data
/// bindings, function calls, and action definitions) and resolves them
/// into [ResolvedBinding] wrappers or literal shapes. The
/// resolved output updates automatically when underlying data changes.
class GenericBinder {
  final ComponentContext context;
  final Schema schema;
  late final BehaviorNode _behaviorTree;
  late final ReferenceSchemaReader _schemaReader;

  late final Signal<Map<String, dynamic>> _resolvedProps;
  final List<void Function()> _subscriptions = [];
  Subscription? _componentUpdatedSub;
  bool _isConnected = false;
  bool _disposed = false;

  // Actions resolve to closures, which cannot be compared by value; reusing
  // the closure while the raw payload is unchanged keeps unchanged action
  // props identical across rebuilds.
  final Map<String, ({Object? raw, NodeAction closure})> _actionClosures = {};
  static const DeepCollectionEquality _deepEquals = DeepCollectionEquality();

  /// The live properties for the component. Dynamic properties resolve to
  /// [ResolvedBinding] wrappers: a read-only [ResolvedBinding] for literals
  /// and function calls, a [WritableBinding] for path bindings, and a read-only
  /// null binding for omitted or null dynamic properties, including within
  /// existing nested objects and arrays. Absent or null non-dynamic containers
  /// are not synthesized. A path binding to missing data is still a
  /// [WritableBinding] whose value is null.
  ReadonlySignal<Map<String, dynamic>> get resolvedProps => _resolvedProps;

  GenericBinder(this.context, this.schema) {
    final Catalog<ComponentApi, FunctionImplementation> catalog = context
        .surface
        .resolveCatalog(context.componentModel.catalog);
    _schemaReader = ReferenceSchemaReader(
      schema.value,
      document: catalog.validationSchema,
      commonTypes: catalog.commonTypesSchema,
    );
    _behaviorTree = _withUrlPropertyOverrides(
      _withEnvelopeMixins(
        _scrapedBehaviorOf(catalog),
        isCheckable: catalog.isComponentCheckable(context.componentModel.type),
      ),
      catalog.id,
    );
    _resolvedProps = signal<Map<String, dynamic>>({});
    connect();
  }

  /// Connects to the component model for updates. No-op after [dispose].
  void connect() {
    if (_isConnected || _disposed) return;
    _isConnected = true;
    _componentUpdatedSub = context.componentModel.onUpdated.subscribe(
      _onComponentUpdated,
    );
    _rebuildAllBindings();
  }

  void _onComponentUpdated(ComponentModel _) => _rebuildAllBindings();

  void _rebuildAllBindings() {
    if (_disposed) return;
    batch(() {
      _disposeSubscriptions();

      final Map<String, dynamic> props = context.componentModel.properties;
      final Object? next = _resolveAndBind(props, _behaviorTree, [], false);
      if (!_disposed) {
        _resolvedProps.value = next as Map<String, dynamic>;
      }
    });
  }

  void _disposeSubscriptions() {
    final List<void Function()> subscriptions = List.of(_subscriptions);
    _subscriptions.clear();
    for (final dispose in subscriptions) {
      dispose();
    }
  }

  // subscribe evaluates synchronously. Evaluation may dispose this binder
  // before subscribe returns its cleanup; never acquire that cleanup afterward.
  // The initial synchronous pass captures initialValue without invoking
  // onValue, avoiding writes to stale _resolvedProps during a rebuild.
  Object? _subscribe(
    ReadonlySignal<Object?> source,
    void Function(Object?) onValue,
  ) {
    if (_disposed) return null;
    Object? initialValue;
    var isInitial = true;
    final void Function() unsubscribe = source.subscribe((value) {
      if (isInitial) {
        isInitial = false;
        initialValue = value;
        return;
      }
      if (!_disposed) onValue(value);
    });
    if (_disposed) {
      unsubscribe();
      return null;
    }
    _subscriptions.add(unsubscribe);
    return initialValue;
  }

  Object? _resolveAndBind(
    Object? value,
    BehaviorNode behavior,
    List<String> path,
    bool isSync, {
    Map<String, dynamic>? parentResult,
  }) {
    if (_disposed) return null;
    if (value == null &&
        !(behavior.type == Behavior.dynamic && behavior.isBoolean)) {
      return behavior.type == Behavior.dynamic
          ? const ResolvedBinding<Object?>(null)
          : null;
    }

    switch (behavior.type) {
      case Behavior.dynamic:
        final bool atLeastV10 = context.dataContext.atLeastV10;
        final ReadonlySignal<Object?> sig = context.dataContext.resolveSignal(
          value,
        );
        // When the protocol's binding key is present (without `componentId` in
        // pre-v1.0), cast its value to `String` so a malformed non-string path
        // (such as `{'path': 42}`) throws `TypeError` during materialization.
        final String? boundPath =
            value is Map &&
                (atLeastV10
                    ? value.containsKey('@path')
                    : (value.containsKey('path') &&
                          !value.containsKey('componentId')))
            ? (value[atLeastV10 ? '@path' : 'path'] as String)
            : null;
        ResolvedBinding<Object?> wrap(Object? current) {
          final Object? coerced = behavior.isBoolean
              ? coerceDynamicBoolean(current)
              : (behavior.isString && behavior.urlContext == null)
              ? _coerceDynamicString(current)
              : current;
          final Object? filtered = behavior.carriesUrl
              ? _filterDynamicUrls(coerced, behavior, path)
              : coerced;
          final Object? snapshot = _snapshotBindingValue(filtered);
          return boundPath == null
              ? ResolvedBinding<Object?>(snapshot)
              : WritableBinding<Object?>(
                  snapshot,
                  (newValue) => context.dataContext.set(
                    boundPath,
                    _mutableCopy(newValue),
                  ),
                  boundPath,
                );
        }
        final Object? current = isSync
            ? sig.value
            : _subscribe(sig, (newValue) {
                _updateDeepValue(path, wrap(newValue));
              });
        return _disposed ? null : wrap(current);

      case Behavior.action:
        final String cacheKey = path.join('/');
        final ({Object? raw, NodeAction closure})? cached =
            _actionClosures[cacheKey];
        if (cached != null && _deepEquals.equals(cached.raw, value)) {
          return cached.closure;
        }
        Future<void> closure([ActionDispatchOptions? options]) async {
          // The v0.9.1 and v1.0 `Action` schemas define only the
          // `{functionCall: {call, args}}` and `{event: {name, ...}}` forms.
          // The unwrapped `{call, args}` and `{name, ...}` forms are also
          // accepted on purpose, to match the TypeScript web_core binder.
          if (value is Map) {
            final Object? fc = value['functionCall'] is Map
                ? value['functionCall']
                : value;
            if (context.dataContext.isFunctionCall(fc)) {
              await _runLocalFunction(Map<String, dynamic>.from(fc as Map));
              return;
            }
          }
          var expressionFailed = false;
          final FutureOr<Object?> resolvedOrFuture = _resolveEventAction(
            context.dataContext.withUserActivation(),
            value,
            onExpressionFailed: () => expressionFailed = true,
          );
          final Object? resolved = resolvedOrFuture is Future
              ? await resolvedOrFuture
              : resolvedOrFuture;
          if (resolved is Map) {
            await context.dispatchAction(
              Map<String, dynamic>.from(resolved),
              metadata: options?.metadata,
            );
          } else if (!expressionFailed) {
            await context.surface.dispatchError(
              A2uiRendererError(
                code: 'INVALID_ACTION',
                surfaceId: context.surface.id,
                message:
                    'Invalid action payload in component '
                    "'${context.componentModel.id}': $value",
                details: value,
              ),
            );
          }
        }

        _actionClosures[cacheKey] = (raw: value, closure: closure);
        return closure;

      case Behavior.structural:
        if (value is Map &&
            value['path'] is String &&
            value['componentId'] is String &&
            value.keys.every((k) => k is String)) {
          final tpl = ChildListTemplate.fromJson(
            Map<String, dynamic>.from(value),
          );
          final ReadonlySignal<Object?> sig = context.dataContext.resolveSignal(
            context.dataContext.bindingFor(tpl.path),
          );

          List<ChildNode> resolveChildren(Object? val) {
            final List<Object?> list = val is List ? val.cast<Object?>() : [];
            final DataContext nestedCtx = context.dataContext.nested(tpl.path);
            final int count = list.length > maxDynamicChildListSize
                ? maxDynamicChildListSize
                : list.length;
            return List.generate(
              count,
              (i) => ChildNode(
                tpl.componentId,
                nestedCtx.resolvePath(i.toString()),
                index: i,
              ),
            );
          }

          final Object? current = isSync
              ? sig.value
              : _subscribe(sig, (newValue) {
                  _updateDeepValue(path, resolveChildren(newValue));
                });
          return _disposed ? null : resolveChildren(current);
        }
        if (value is List) {
          return value
              .take(maxDynamicChildListSize)
              .map((id) => ChildNode(id.toString(), context.dataContext.path))
              .toList();
        }
        return value;

      case Behavior.checkable:
        // A non-list value is treated as no rules, as in web_core and the
        // Python core. Schema validation of the property is the job of
        // PayloadValidator at message time, not of the binder.
        final List<Object?> rules = value is List
            ? value.cast<Object?>()
            : const <Object?>[];
        // A null slot is a rule whose condition awaits an agent response: it
        // neither passes nor fails until the response arrives, and
        // `validationPending` says so.
        final ruleResults = <ValidationResult?>[];

        void applyValidationState(
          void Function(String key, Object value) write,
        ) {
          final failedResults = <ValidationResult>[
            for (final ValidationResult? r in ruleResults)
              if (r != null && !r.valid) r,
          ];
          final errors = <String>[
            for (final ValidationResult r in failedResults)
              if ((r.severity ?? 'error') == 'error')
                r.message ?? 'Validation failed',
          ];
          write('isValid', errors.isEmpty);
          write('validationErrors', errors);
          write('validationResults', failedResults);
          write('validationPending', ruleResults.any((r) => r == null));
        }

        void updateValidationState() {
          final List<String> parentPath = path.isEmpty
              ? const []
              : path.sublist(0, path.length - 1);
          batch(() {
            applyValidationState(
              (key, val) => _updateDeepValue([...parentPath, key], val),
            );
          });
        }

        for (var i = 0; i < rules.length; i++) {
          if (_disposed) return null;
          final Object? rawRule = rules[i];
          if (rawRule is! Map || rawRule.keys.any((k) => k is! String)) {
            context.surface.dispatchError(
              A2uiRendererError(
                code: 'VALIDATION_FAILED',
                surfaceId: context.surface.id,
                path: '/${[...path, i.toString()].join('/')}',
                message:
                    'Check rule at index $i in component '
                    "'${context.componentModel.id}' must be an object, "
                    'got ${rawRule.runtimeType}.',
              ),
            );
            continue;
          }
          final Object? condition = rawRule.containsKey('condition')
              ? rawRule['condition']
              : rawRule;
          final bool isPathBound =
              condition is Map &&
              ((condition.containsKey('@path') &&
                      !condition.containsKey('@call')) ||
                  (condition.containsKey('path') &&
                      !condition.containsKey('call')));
          final Object? rawMessage = rawRule['message'];
          final String? ruleMessage =
              (rawMessage != null && rawMessage.toString().isNotEmpty)
              ? rawMessage.toString()
              : null;
          final String fallbackMessage = ruleMessage ?? 'Validation failed';
          final String? explicitMessage = isPathBound ? null : ruleMessage;

          final int slot = ruleResults.length;
          ruleResults.add(const ValidationResult(valid: true));

          ValidationResult? resultOf(DynamicValueState state) => state.pending
              ? null
              : ValidationResult.fromEvaluation(
                  state.value,
                  explicitMessage: explicitMessage,
                  fallbackMessage: fallbackMessage,
                );

          final Object? initial = isSync
              ? (
                  value: context.dataContext.resolveDynamicValue(condition),
                  pending: context.dataContext.isPendingAgentCall(condition),
                )
              : _subscribe(
                  context.dataContext.resolveSignalWithPending(condition),
                  (newValue) {
                    ruleResults[slot] = resultOf(
                      newValue! as DynamicValueState,
                    );
                    updateValidationState();
                  },
                );
          if (_disposed) return null;
          ruleResults[slot] = resultOf(initial! as DynamicValueState);
        }

        if (!_disposed && parentResult != null) {
          applyValidationState((key, val) => parentResult[key] = val);
        }

        // Return original rules for 'checks' property
        return value;

      case Behavior.object:
        if (value is! Map) {
          // A URL schema that also allows an object (a union) still checks a
          // value that isn't one.
          final UrlContext? urlContext = behavior.urlContext;
          return urlContext == null
              ? value
              : _filterUrl(value, path, urlContext);
        }
        final result = <String, dynamic>{};
        final Map<String, BehaviorNode> shape = behavior.shape ?? {};

        for (final MapEntry<Object?, Object?> entry in value.entries) {
          final Object? rawKey = entry.key;
          if (rawKey is! String) continue;
          final String key = rawKey;
          final BehaviorNode childBehavior = behavior.childBehavior(key);
          final Object? resolvedChild = _resolveAndBind(
            entry.value,
            childBehavior,
            [...path, key],
            isSync,
            parentResult: result,
          );
          if (childBehavior.type != Behavior.checkable) {
            result[key] = resolvedChild;
          }
        }

        // Dynamic props always have a binding, including omitted values. Only
        // visit objects already present; absent static containers stay absent.
        for (final MapEntry<String, BehaviorNode> entry in shape.entries) {
          if (entry.value.type == Behavior.dynamic &&
              !result.containsKey(entry.key)) {
            result[entry.key] = const ResolvedBinding<Object?>(null);
          }
        }

        return result;

      case Behavior.array:
        if (value is! List) {
          final UrlContext? urlContext = behavior.urlContext;
          return urlContext == null
              ? value
              : _filterUrl(value, path, urlContext);
        }
        final BehaviorNode elementBehavior =
            behavior.element ?? BehaviorNode(Behavior.static);
        return value
            .asMap()
            .entries
            .map(
              (e) => _resolveAndBind(e.value, elementBehavior, [
                ...path,
                e.key.toString(),
              ], isSync),
            )
            .toList();

      case Behavior.static:
        final UrlContext? urlContext = behavior.urlContext;
        return urlContext == null ? value : _filterUrl(value, path, urlContext);
    }
  }

  /// Passes a resolved value of a URL property through the surface's URL
  /// security policy. Components receive the result and don't check it
  /// again, which keeps a rewritten URL (such as a proxy URL) from being
  /// checked against the allowlist a second time.
  ///
  /// Returns the URL to use, null when a string is blocked, or [value]
  /// unchanged when it is not a string. A list, such as a binding that resolves
  /// to several URLs, is checked item by item, omitting blocked string items
  /// while preserving non-string items unchanged.
  Object? _filterUrl(Object? value, List<String> path, UrlContext urlContext) {
    if (value is List) {
      final out = <Object?>[];
      for (var i = 0; i < value.length; i++) {
        final Object? item = value[i];
        if (item is String) {
          final String? allowed = context.sanitizeUrl(
            item,
            urlContext,
            info: UrlCheckInfo(propertyName: _propertyNameOf([...path, '$i'])),
          );
          if (allowed != null) out.add(allowed);
        } else if (item is List) {
          out.add(_filterUrl(item, [...path, '$i'], urlContext));
        } else {
          out.add(item);
        }
      }
      return out;
    }
    if (value is! String) return value;
    return context.sanitizeUrl(
      value,
      urlContext,
      info: UrlCheckInfo(propertyName: _propertyNameOf(path)),
    );
  }

  /// Filters URLs inside a resolved [Behavior.dynamic] value according to
  /// [behavior]: a direct [BehaviorNode.urlContext] checks strings and string
  /// lists (omitting blocked string elements), while nested
  /// [BehaviorNode.element], [BehaviorNode.shape], [BehaviorNode.catchall],
  /// and [BehaviorNode.patterns] (preserved from container-level unions with
  /// `DataBinding`) filter nested arrays and maps in place.
  Object? _filterDynamicUrls(
    Object? value,
    BehaviorNode behavior,
    List<String> path,
  ) {
    if (behavior.urlContext != null) {
      final Object? filtered = _filterUrl(value, path, behavior.urlContext!);
      if (value is String || !behavior.carriesNestedUrl) return filtered;
      value = filtered;
    }
    if (value is List &&
        behavior.element != null &&
        behavior.element!.carriesUrl) {
      final BehaviorNode elem = behavior.element!;
      final omitBlockedStrings = elem.urlContext != null;
      final out = <Object?>[];
      for (var i = 0; i < value.length; i++) {
        final Object? item = value[i];
        if (omitBlockedStrings && item is String) {
          final String? allowed = context.sanitizeUrl(
            item,
            elem.urlContext!,
            info: UrlCheckInfo(propertyName: _propertyNameOf([...path, '$i'])),
          );
          if (allowed != null) out.add(allowed);
        } else {
          out.add(_filterDynamicUrls(item, elem, [...path, '$i']));
        }
      }
      return out;
    }
    if (value is Map &&
        ((behavior.shape?.values.any((n) => n.carriesUrl) ?? false) ||
            (behavior.catchall?.carriesUrl ?? false) ||
            (behavior.patterns?.any((e) => e.$2.carriesUrl) ?? false))) {
      final out = <Object?, Object?>{};
      for (final MapEntry<Object?, Object?> entry in value.entries) {
        final Object? key = entry.key;
        if (key is String) {
          final BehaviorNode child = behavior.childBehavior(key);
          out[key] = child.carriesUrl
              ? _filterDynamicUrls(entry.value, child, [...path, key])
              : entry.value;
        } else {
          out[key] = entry.value;
        }
      }
      return value.keys.every((k) => k is String)
          ? out.cast<String, Object?>()
          : out;
    }
    return value;
  }

  void _updateDeepValue(List<String> path, Object? newValue) {
    if (_disposed) return;
    _resolvedProps.value = _cloneAndUpdate(
      _resolvedProps.value,
      path,
      newValue,
    );
  }

  Map<String, dynamic> _cloneAndUpdate(
    Map<String, dynamic> map,
    List<String> path,
    Object? newValue,
  ) {
    if (path.isEmpty) return newValue as Map<String, dynamic>;

    final result = Map<String, dynamic>.from(map);
    Object? current = result;

    for (var i = 0; i < path.length - 1; i++) {
      final String key = path[i];
      if (current is Map) {
        current[key] = current[key] is Map
            ? Map<String, dynamic>.from(current[key] as Map)
            : (current[key] is List
                  ? List<Object?>.from(current[key] as Iterable)
                  : <String, dynamic>{});
        current = current[key];
      } else if (current is List) {
        final int idx = int.parse(key);
        current[idx] = current[idx] is Map
            ? Map<String, dynamic>.from(current[idx] as Map)
            : (current[idx] is List
                  ? List<Object?>.from(current[idx] as Iterable)
                  : <String, dynamic>{});
        current = current[idx];
      }
    }

    final String lastKey = path.last;
    if (current is Map) {
      current[lastKey] = newValue;
    } else if (current is List) {
      current[int.parse(lastKey)] = newValue;
    }

    return result;
  }

  /// Behavior trees already scraped, by catalog, then protocol generation
  /// (v1.0 and later or not), then component schema. A tree depends only on
  /// those, so every binder of a component type shares one instead of
  /// walking the schema again.
  static final Expando<Map<bool, Expando<BehaviorNode>>> _scrapedBehaviors =
      Expando('scraped behaviors');

  /// The behavior tree of [schema] in [catalog], scraped once and cached.
  BehaviorNode _scrapedBehaviorOf(
    Catalog<ComponentApi, FunctionImplementation> catalog,
  ) {
    final Expando<BehaviorNode> bySchema =
        (_scrapedBehaviors[catalog] ??= {})[context.dataContext.atLeastV10] ??=
            Expando();
    return bySchema[schema.value] ??= _scrapeSchemaBehavior(schema.value);
  }

  BehaviorNode _scrapeSchemaBehavior(
    Object? schema, [
    String? propertyName,
    Set<Object>? ancestors,
  ]) {
    final BehaviorNode behavior = _scrapeSchemaBehaviorIgnoringUrl(
      schema,
      propertyName,
      ancestors,
    );
    if (const {
      Behavior.action,
      Behavior.checkable,
      Behavior.structural,
    }.contains(behavior.type)) {
      return behavior;
    }
    // The annotation sits next to the property's `$ref`, on a schema the
    // reference or an `allOf` leads to, or on a union branch: a union with a
    // URL branch checks every value it takes, whichever branch it matches,
    // since the branches resolve as one behavior. Marks that differ resolve
    // to the stricter context, and `"none"` applies only when nothing marks
    // the property as a URL.
    var declared = false;
    UrlContext? context;
    for (final Object? node in [
      schema,
      if (schema != null) ..._schemaReader.schemas(schema),
      for (final Map<String, Object?> branch in _collectUnionBranches(schema))
        if (!identical(branch, schema)) ...[
          branch,
          ..._schemaReader.schemas(branch),
        ],
    ]) {
      final ({bool declared, UrlContext? context}) annotation = urlAnnotationOf(
        node,
      );
      declared = declared || annotation.declared;
      context = stricterUrlContext(context, annotation.context);
    }
    return declared ? _withUrlContext(behavior, context) : behavior;
  }

  BehaviorNode _scrapeSchemaBehaviorIgnoringUrl(
    Object? schema, [
    String? propertyName,
    Set<Object>? ancestors,
  ]) {
    final Set<Object> visiting = Set.identity()..addAll(ancestors ?? {});
    if (schema == null || !visiting.add(schema)) {
      return BehaviorNode(Behavior.static);
    }
    final List<Map<String, Object?>> schemasToInspect = _schemaReader.schemas(
      schema,
    );
    if (_schemaReader.referenceKind(schemasToInspect) is ListRef) {
      return BehaviorNode(Behavior.structural);
    }
    // A recursive local alias can point back through a property or array.
    // Those deeper occurrences stay literal rather than expanding forever.
    if (schemasToInspect.any((node) => ancestors?.contains(node) ?? false)) {
      return BehaviorNode(Behavior.static);
    }
    visiting.addAll(schemasToInspect);

    if (_schemaReader.isCheckable(schemasToInspect)) {
      return BehaviorNode(Behavior.checkable);
    }

    if (_schemaReader.referencesType(schemasToInspect, 'Action')) {
      return BehaviorNode(Behavior.action);
    }
    final bool atLeastV10 = context.dataContext.atLeastV10;
    final List<Map<String, Object?>> unionBranches = _collectUnionBranches(
      schema,
    );
    if (_schemaReader.referencesType(schemasToInspect, 'DynamicBoolean')) {
      return BehaviorNode(Behavior.dynamic, isBoolean: true);
    }
    if (_schemaReader.referencesType(schemasToInspect, 'DynamicString') &&
        !const [
          'DynamicValue',
          'DynamicNumber',
          'DynamicStringList',
        ].any((type) => _schemaReader.referencesType(schemasToInspect, type)) &&
        !unionBranches.any(
          (b) =>
              !_isDynamicBranch(b, atLeastV10: atLeastV10) &&
              _schemaReader.schemas(b).any(_isNonStringLiteralType),
        )) {
      return BehaviorNode(Behavior.dynamic, isString: true);
    }
    if (const [
      'DynamicValue',
      'DynamicNumber',
      'DynamicStringList',
    ].any((type) => _schemaReader.referencesType(schemasToInspect, type))) {
      return BehaviorNode(
        Behavior.dynamic,
        isString: _isAllOfStringRefinement(schema, propertyName, ancestors),
      );
    }

    // A component's own schema, the only one scraped without ancestors, is
    // never an action.
    if (ancestors != null && schemasToInspect.any(_isInlineAction)) {
      return BehaviorNode(Behavior.action);
    }

    if (unionBranches.any((b) => _isDynamicBranch(b, atLeastV10: atLeastV10))) {
      final bool hasBoolBranch = unionBranches.any(
        (b) =>
            !_isDynamicBranch(b, atLeastV10: atLeastV10) &&
            _schemaReader.schemas(b).any((s) => s['type'] == 'boolean'),
      );
      final bool hasNonBoolLiteral = unionBranches.any(
        (b) =>
            !_isDynamicBranch(b, atLeastV10: atLeastV10) &&
            _schemaReader.schemas(b).any(_isNonBooleanLiteralType),
      );
      final bool hasStringBranch = unionBranches.any(
        (b) =>
            !_isDynamicBranch(b, atLeastV10: atLeastV10) &&
            _schemaReader.schemas(b).any(_isStringLiteralType),
      );
      final bool hasNonStringLiteral = unionBranches.any(
        (b) =>
            !_isDynamicBranch(b, atLeastV10: atLeastV10) &&
            _schemaReader.schemas(b).any(_isNonStringLiteralType),
      );
      final branchAncestors = Set<Object>.identity()
        ..addAll(ancestors ?? const {})
        ..add(schema);
      BehaviorNode? mergedElement;
      Map<String, BehaviorNode>? mergedShape;
      BehaviorNode? mergedCatchall;
      List<(RegExp, BehaviorNode)>? mergedPatterns;
      for (final branch in unionBranches) {
        if (_isDynamicBranch(branch, atLeastV10: atLeastV10)) continue;
        final BehaviorNode branchNode = _scrapeSchemaBehavior(
          branch,
          propertyName,
          branchAncestors,
        );
        if (!branchNode.carriesUrl) continue;
        if (branchNode.element != null && branchNode.element!.carriesUrl) {
          mergedElement = mergedElement == null
              ? branchNode.element
              : _mergeUrlBehaviors(mergedElement, branchNode.element!);
        }
        if (branchNode.shape != null &&
            branchNode.shape!.values.any((n) => n.carriesUrl)) {
          mergedShape ??= <String, BehaviorNode>{};
          for (final MapEntry<String, BehaviorNode> entry
              in branchNode.shape!.entries) {
            if (!entry.value.carriesUrl) continue;
            final BehaviorNode? existing = mergedShape[entry.key];
            mergedShape[entry.key] = existing == null
                ? entry.value
                : _mergeUrlBehaviors(existing, entry.value);
          }
        }
        if (branchNode.catchall != null && branchNode.catchall!.carriesUrl) {
          mergedCatchall = mergedCatchall == null
              ? branchNode.catchall
              : _mergeUrlBehaviors(mergedCatchall, branchNode.catchall!);
        }
        if (branchNode.patterns != null &&
            branchNode.patterns!.any((e) => e.$2.carriesUrl)) {
          (mergedPatterns ??= []).addAll(branchNode.patterns!);
        }
      }
      return BehaviorNode(
        Behavior.dynamic,
        isBoolean: hasBoolBranch && !hasNonBoolLiteral,
        isString: !hasBoolBranch && hasStringBranch && !hasNonStringLiteral,
        element: mergedElement,
        shape: mergedShape,
        catchall: mergedCatchall,
        patterns: mergedPatterns,
      );
    }

    final Map<String, Object?> allProperties = _schemaReader.properties(
      schemasToInspect,
    );
    final bool isObject = schemasToInspect.any((s) => s['type'] == 'object');
    if (isObject || allProperties.isNotEmpty) {
      final shape = <String, BehaviorNode>{};
      for (final MapEntry<String, dynamic> entry in allProperties.entries) {
        shape[entry.key] = _scrapeSchemaBehavior(
          entry.value,
          entry.key,
          visiting,
        );
      }
      BehaviorNode? catchall;
      final patterns = <(RegExp, BehaviorNode)>[];
      for (final node in schemasToInspect) {
        final Object? additional = node['additionalProperties'];
        if (additional is Map && catchall == null) {
          catchall = _scrapeSchemaBehavior(additional, null, visiting);
        }
        final Object? patternProperties = node['patternProperties'];
        if (patternProperties is! Map) continue;
        for (final MapEntry<Object?, Object?> entry
            in patternProperties.entries) {
          final BehaviorNode child = _scrapeSchemaBehavior(
            entry.value,
            null,
            visiting,
          );
          RegExp pattern;
          try {
            pattern = RegExp('${entry.key}', unicode: true);
          } on FormatException {
            // A pattern Dart can't read applies to every key, so a URL
            // behind it is still checked.
            pattern = RegExp('');
          }
          patterns.add((pattern, child));
        }
      }
      return BehaviorNode(
        Behavior.object,
        shape: shape,
        catchall: (catchall?.carriesUrl ?? false) ? catchall : null,
        patterns: patterns.any((entry) => entry.$2.carriesUrl)
            ? patterns
            : null,
      );
    }

    final Object? items = _schemaReader.items(schemasToInspect);
    if (items != null) {
      return BehaviorNode(
        Behavior.array,
        element: _scrapeSchemaBehavior(items, null, visiting),
      );
    }

    return BehaviorNode(Behavior.static);
  }

  bool _isAllOfStringRefinement(
    Object? schema,
    String? propertyName,
    Set<Object>? ancestors,
  ) {
    final branchAncestors = Set<Object>.identity()
      ..addAll(ancestors ?? const {});
    var current = schema;
    while (current is Map && branchAncestors.add(current)) {
      final Object? allOf = current['allOf'];
      if (allOf is List &&
          allOf.any(
            (Object? branch) => _scrapeSchemaBehavior(
              branch,
              propertyName,
              branchAncestors,
            ).isString,
          )) {
        return true;
      }
      final Object? ref = current[r'$ref'];
      if (ref is! String) return false;
      final List<Map<String, Object?>> resolved = _schemaReader.schemas({
        r'$ref': ref,
      });
      if (resolved.length <= 1) return false;
      current = resolved[1];
    }
    return false;
  }

  bool _isDynamicBranch(
    Map<String, Object?> schema, {
    required bool atLeastV10,
  }) {
    final List<Map<String, Object?>> branchSchemas = _schemaReader.schemas(
      schema,
    );
    if (_schemaReader.referencesType(branchSchemas, 'DataBinding') ||
        _schemaReader.referencesType(branchSchemas, 'FunctionCall')) {
      return true;
    }
    final Map<String, Object?> props = _schemaReader.properties(branchSchemas);
    if (props.isEmpty) return false;
    final bool isBinding =
        props['componentId'] == null &&
        (atLeastV10 ? props['@path'] != null : props['path'] != null);
    final isCall = atLeastV10 ? props['@call'] != null : props['call'] != null;
    return isBinding || isCall;
  }

  List<Map<String, Object?>> _collectUnionBranches(Object? root) {
    final branches = <Map<String, Object?>>[];
    final Set<Object> seen = Set.identity();
    void visit(Object? current) {
      if (current is! Map || !seen.add(current)) return;
      final Map<String, Object?> node = current is Map<String, Object?>
          ? current
          : current.cast<String, Object?>();
      if (_schemaReader.referencesType([node], 'DataBinding') ||
          _schemaReader.referencesType([node], 'FunctionCall')) {
        branches.add(node);
        return;
      }
      final List<Object?>? unionList = _unionOptions(node);
      if (unionList != null) {
        unionList.forEach(visit);
        return;
      }
      final Map<String, Object?>? refUnionTarget = _resolvedUnionRefTarget(
        node,
      );
      if (refUnionTarget != null) {
        visit(refUnionTarget);
        return;
      }
      branches.add(node);
    }

    visit(root);
    return branches;
  }

  List<Object?>? _unionOptions(Map<String, Object?> node) {
    final Object? oneOf = node['oneOf'];
    final Object? anyOf = node['anyOf'];
    if (oneOf is! List && anyOf is! List) return null;
    return [if (oneOf is List) ...oneOf, if (anyOf is List) ...anyOf];
  }

  Map<String, Object?>? _resolvedUnionRefTarget(Map<String, Object?> node) {
    final Object? ref = node[r'$ref'];
    if (ref is! String) return null;
    final List<Map<String, Object?>> resolved = _schemaReader.schemas({
      r'$ref': ref,
    });
    if (resolved.length <= 1) return null;
    final Map<String, Object?> target = resolved[1];
    if (target['oneOf'] is List ||
        target['anyOf'] is List ||
        target[r'$ref'] is String) {
      return target;
    }
    return null;
  }

  /// Adds the `@accessibility` / `accessibility` and `@checks` / `checks`
  /// envelope mixin behaviors to a component's root behavior when its schema
  /// does not declare custom properties of those names.
  static BehaviorNode _withEnvelopeMixins(
    BehaviorNode root, {
    required bool isCheckable,
  }) {
    final Map<String, BehaviorNode>? shape = root.shape;
    if (root.type != Behavior.object || shape == null) {
      return root;
    }
    final accessibilityNode = BehaviorNode(
      Behavior.object,
      shape: {
        'label': BehaviorNode(Behavior.dynamic, isString: true),
        'description': BehaviorNode(Behavior.dynamic, isString: true),
        'hidden': BehaviorNode(Behavior.dynamic, isBoolean: true),
      },
    );
    final bool checkable =
        isCheckable ||
        shape['checks']?.type == Behavior.checkable ||
        shape['@checks']?.type == Behavior.checkable;
    return root.copyWith(
      shape: {
        ...shape,
        '@accessibility': accessibilityNode,
        if (!shape.containsKey(_accessibilityProperty))
          _accessibilityProperty: accessibilityNode,
        if (checkable) '@checks': BehaviorNode(Behavior.checkable),
        if (checkable && !shape.containsKey('checks'))
          'checks': BehaviorNode(Behavior.checkable),
      },
    );
  }

  static const String _accessibilityProperty = 'accessibility';

  /// [node] marked with the URL [context] (null for `"none"`). A mark on an
  /// object or list applies to every value below it that doesn't declare its
  /// own, and to the value itself when it isn't an object or list.
  static BehaviorNode _withUrlContext(BehaviorNode node, UrlContext? context) {
    BehaviorNode inherit(BehaviorNode child) =>
        child.declaresUrlContext ? child : _withUrlContext(child, context);
    final bool isValue =
        node.type == Behavior.dynamic || node.type == Behavior.static;
    if (!isValue &&
        node.type != Behavior.object &&
        node.type != Behavior.array) {
      return node;
    }
    return BehaviorNode(
      node.type,
      shape: node.shape?.map((key, child) => MapEntry(key, inherit(child))),
      element: node.element == null ? null : inherit(node.element!),
      isBoolean: node.isBoolean,
      isString: node.isString,
      urlContext: context,
      declaresUrlContext: true,
      catchall: node.type == Behavior.object
          ? inherit(node.catchall ?? BehaviorNode(Behavior.static))
          : null,
      patterns: node.patterns
          ?.map((entry) => (entry.$1, inherit(entry.$2)))
          .toList(),
    );
  }

  /// Merges the URL-carrying parts of two [BehaviorNode]s from different
  /// union branches, choosing the stricter [UrlContext] where both declare
  /// one.
  static BehaviorNode _mergeUrlBehaviors(BehaviorNode a, BehaviorNode b) {
    final Map<String, BehaviorNode>? shape;
    if (a.shape == null && b.shape == null) {
      shape = null;
    } else {
      shape = <String, BehaviorNode>{...?a.shape};
      for (final MapEntry<String, BehaviorNode> entry
          in (b.shape ?? const {}).entries) {
        final BehaviorNode? existing = shape[entry.key];
        shape[entry.key] = existing == null
            ? entry.value
            : _mergeUrlBehaviors(existing, entry.value);
      }
    }
    return BehaviorNode(
      a.type,
      shape: shape,
      element: a.element == null
          ? b.element
          : b.element == null
          ? a.element
          : _mergeUrlBehaviors(a.element!, b.element!),
      isBoolean: a.isBoolean,
      isString: a.isString,
      urlContext: stricterUrlContext(a.urlContext, b.urlContext),
      declaresUrlContext: a.declaresUrlContext || b.declaresUrlContext,
      catchall: a.catchall == null
          ? b.catchall
          : b.catchall == null
          ? a.catchall
          : _mergeUrlBehaviors(a.catchall!, b.catchall!),
      patterns: (a.patterns == null && b.patterns == null)
          ? null
          : [...?a.patterns, ...?b.patterns],
    );
  }

  /// Applies the host's [UrlSecurityPolicy.urlProperties] overrides for the
  /// component, which win over the catalog schema. Top-level properties
  /// resolved as values, lists or objects can be marked; a mark on a list or
  /// object covers the values inside.
  BehaviorNode _withUrlPropertyOverrides(BehaviorNode root, String catalogId) {
    final Map<String, BehaviorNode>? shape = root.shape;
    if (root.type != Behavior.object || shape == null) return root;
    final String type = context.componentModel.type;
    final Map<String, UrlContext?>? host =
        context.surface.urlSecurityPolicy.urlProperties?[catalogId]?[type];
    if (host == null) return root;

    final next = Map<String, BehaviorNode>.of(shape);
    host.forEach((property, urlContext) {
      final BehaviorNode node = root.childBehavior(property);
      if (!const {
        Behavior.dynamic,
        Behavior.static,
        Behavior.array,
        Behavior.object,
      }.contains(node.type)) {
        return;
      }
      next[property] = _withUrlContext(node, urlContext);
    });
    return root.copyWith(shape: next);
  }

  /// Runs a function action against the component's data context, within a
  /// user activation, and awaits its result.
  ///
  /// On a v1.0 surface a function no catalog implements is sent to the agent
  /// and awaited. Synchronous lookup, argument, and execution errors are
  /// reported through the context's error reporter. A function that returns
  /// a failing `Future` is reported through `SurfaceModel.dispatchError` as
  /// `EXECUTION_ERROR`, and an agent call that fails or times out as
  /// `EXPRESSION_ERROR` naming its `functionCallId`, so the error does not
  /// escape a renderer callback that doesn't await the action. An agent call
  /// that is cancelled, as when the surface is deleted, is not reported.
  Future<void> _runLocalFunction(Map<String, dynamic> functionCall) async {
    try {
      await context.dataContext.withUserActivation().evaluateFunctionCall(
        functionCall,
      );
    } catch (e) {
      if (e is A2uiRpcError && e.rpcCode == RpcErrorCode.cancelled) return;
      final Object? fnName = functionCall['@call'] ?? functionCall['call'];
      final String? functionCallId = e is A2uiRpcError
          ? e.functionCallId
          : null;
      await context.surface.dispatchError(
        A2uiRendererError(
          code: e is A2uiRpcError ? 'EXPRESSION_ERROR' : 'EXECUTION_ERROR',
          surfaceId: functionCallId == null ? context.surface.id : null,
          functionCallId: functionCallId,
          message:
              "Function '$fnName' failed in component "
              "'${context.componentModel.id}': $e",
        ),
      );
    }
  }

  FutureOr<Object?> _resolveEventAction(
    DataContext dataContext,
    Object? value, {
    void Function()? onExpressionFailed,
  }) {
    final FutureOr<Map<String, dynamic>?> direct = dataContext
        .resolveActionAsync(value, onExpressionFailed: onExpressionFailed);
    // A data binding resolves to null synchronously, so a pending result is
    // never one.
    if (direct is Future<Map<String, dynamic>?>) return direct;
    if (direct != null) return direct;
    if (dataContext.isDataBinding(value)) {
      return dataContext.resolveActionAsync(
        dataContext.resolveDynamicValue(value),
        onExpressionFailed: onExpressionFailed,
      );
    }
    return null;
  }

  /// Permanently disconnects this binder, including an interrupted rebuild.
  /// Later [connect] calls cannot reactivate it. Idempotent.
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _componentUpdatedSub?.unsubscribe();
    _componentUpdatedSub = null;
    _disposeSubscriptions();
  }
}

/// Writes a property path as [UrlCheckInfo.propertyName] does: dotted, with
/// `[]` for list items, such as `items[].imageUrl`.
String _propertyNameOf(List<String> path) {
  final buffer = StringBuffer();
  for (final segment in path) {
    if (_digitsOnly.hasMatch(segment)) {
      buffer.write('[]');
    } else {
      if (buffer.isNotEmpty) buffer.write('.');
      buffer.write(segment);
    }
  }
  return buffer.toString();
}

final RegExp _digitsOnly = RegExp(r'^\d+$');

/// The maximum number of children a `ChildList` expands to, whether a static id
/// array or a template bound to a very large array, bounding resource use.
const int maxDynamicChildListSize = 10000;

/// Copies container values handed to [WritableBinding.set], so a published
/// unmodifiable snapshot written back, or a partial copy still holding one,
/// is stored as a mutable container. Maps keep their keys, and a map with only
/// string keys is copied as a `Map<String, Object?>`. Opaque values keep their
/// identity.
Object? _mutableCopy(Object? value) {
  if (value is List) {
    return <Object?>[for (final Object? item in value) _mutableCopy(item)];
  }
  if (value is Map && value.keys.every((key) => key is String)) {
    return <String, Object?>{
      for (final MapEntry<Object?, Object?> entry in value.entries)
        entry.key as String: _mutableCopy(entry.value),
    };
  }
  if (value is Map) {
    return <Object?, Object?>{
      for (final MapEntry<Object?, Object?> entry in value.entries)
        entry.key: _mutableCopy(entry.value),
    };
  }
  return value;
}

/// Copies container values so later data-model writes cannot mutate an
/// already-emitted binding or hide a change from binding value comparison.
/// Copies are recursively unmodifiable; opaque values keep their identity.
Object? _snapshotBindingValue(Object? value) {
  if (value is List) {
    return List<Object?>.unmodifiable(value.map(_snapshotBindingValue));
  }
  // Keeps the Map<String, Object?> type, which the untyped branch would lose.
  if (value is Map<String, Object?>) {
    return UnmodifiableMapView(
      value.map((key, item) => MapEntry(key, _snapshotBindingValue(item))),
    );
  }
  if (value is Map) {
    return UnmodifiableMapView(
      value.map((key, item) => MapEntry(key, _snapshotBindingValue(item))),
    );
  }
  return value;
}

bool _isNonBooleanLiteralType(Map<String, Object?> schema) {
  final Object? type = schema['type'];
  return type is String && type != 'boolean' && type != 'null';
}

bool _isStringLiteralType(Map<String, Object?> schema) {
  final Object? type = schema['type'];
  return type == 'string' || (type is List && type.contains('string'));
}

bool _isNonStringLiteralType(Map<String, Object?> schema) {
  final Object? type = schema['type'];
  if (type is String) return type != 'string' && type != 'null';
  if (type is List) {
    return type.any((t) => t != 'string' && t != 'null');
  }
  return false;
}

/// Whether [schema] declares `event` or `functionCall` as its only property,
/// like each branch of the spec's `Action`.
bool _isInlineAction(Map<String, Object?> schema) {
  final Object? properties = schema['properties'];
  return properties is Map &&
      properties.length == 1 &&
      (properties.containsKey('event') ||
          properties.containsKey('functionCall'));
}
