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
import 'package:meta/meta.dart';

import 'models.dart';
import 'semantic_types.dart';

const BasicEnglishTypeClassifier _defaultClassifier =
    BasicEnglishTypeClassifier();
final RegExp _letterDigitSplitRe = RegExp(
  r'([A-Za-z])([0-9])|([0-9])([A-Za-z])',
);
const Set<String> _forbiddenPointerKeys = {
  '__proto__',
  'constructor',
  'prototype',
};
const int _maxInspectDepth = 32;
const int _maxInspectPointers = 4096;

/// Coarse JSON value type at a JSON Pointer path.
@experimental
enum PointerValueType {
  string('string'),
  number('number'),
  boolean('boolean'),
  array('array'),
  object('object');

  const PointerValueType(this.wireValue);

  final String wireValue;
}

/// Structural summary of a bindable JSON Pointer path in a data payload.
@experimental
@immutable
final class PointerSummary {
  PointerSummary({
    required this.path,
    required this.valueType,
    List<String> elementKeys = const [],
    String? semanticType,
    String key = '',
    String label = '',
    List<String> samplePointers = const [],
  }) : elementKeys = List<String>.unmodifiable(elementKeys),
       semanticType = semanticType ?? SemanticType.string.wireValue,
       key = key.isEmpty ? splitPointer(path).$2 : key,
       label = label.isEmpty
           ? humanizeKey(key.isEmpty ? splitPointer(path).$2 : key)
           : label,
       samplePointers = List<String>.unmodifiable(samplePointers);

  final String path;
  final PointerValueType valueType;
  final List<String> elementKeys;
  final String semanticType;
  final String key;
  final String label;
  final List<String> samplePointers;

  /// Returns a copy with updated optional fields.
  PointerSummary copyWith({
    List<String>? elementKeys,
    String? label,
    List<String>? samplePointers,
  }) => PointerSummary(
    path: path,
    valueType: valueType,
    elementKeys: elementKeys ?? this.elementKeys,
    semanticType: semanticType,
    key: key,
    label: label ?? this.label,
    samplePointers: samplePointers ?? this.samplePointers,
  );
}

String _escapeSegment(String key) =>
    key.replaceAll('~', '~0').replaceAll('/', '~1');

String _unescapeSegment(String segment) =>
    segment.replaceAll('~1', '/').replaceAll('~0', '~');

/// Splits a JSON Pointer into its parent pointer and unescaped last key.
@experimental
(String, String) splitPointer(String path) {
  final int lastSlash = path.lastIndexOf('/');
  if (lastSlash == -1) return ('', _unescapeSegment(path));
  return (
    path.substring(0, lastSlash),
    _unescapeSegment(path.substring(lastSlash + 1)),
  );
}

String _normalizePointerPath(String path) {
  if (!path.startsWith('/')) return path;
  int end = path.length;
  while (end > 1 && path[end - 1] == '/') {
    end--;
  }
  return path.substring(0, end);
}

PointerValueType? _classifyValueType(Object? value) {
  if (value is bool) return PointerValueType.boolean;
  if (value is num) return PointerValueType.number;
  if (value is String) return PointerValueType.string;
  if (value is Map) return PointerValueType.object;
  if (value is List) return PointerValueType.array;
  return null;
}

bool _isJsonValue(Object? value) =>
    value == null ||
    value is bool ||
    value is num ||
    value is String ||
    value is Map ||
    value is List;

const Set<String> _secretExactTokens = {
  'ssn',
  'iban',
  'secret',
  'secrets',
  'authorization',
  'bearer',
  'jwt',
  'csrf',
  'credential',
  'credentials',
  'passwd',
  'pwd',
  'passcode',
  'passphrase',
  'totp',
  'hmac',
  'dsn',
  'sid',
  'apikey',
  'apikeys',
  'accesskey',
  'accesskeys',
  'privatekey',
  'privatekeys',
  'secretkey',
  'secretkeys',
  'sessionid',
  'authtoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'bearertoken',
  'csrftoken',
  'clientsecret',
  'authheader',
  'cvv',
  'cvc',
};
const Set<String> _secretStandaloneTokens = {'pass', 'pin', 'signature'};
const Set<String> _secretSuffixTokens = {
  'pin',
  'password',
  'passwords',
  'secret',
  'secrets',
  'cookie',
  'cookies',
};
const Set<String> _passwordMetadataTokens = {
  'hint',
  'hints',
  'policy',
  'policies',
  'strength',
  'length',
  'rule',
  'rules',
  'requirement',
  'requirements',
  'required',
  'enabled',
  'set',
};
const Set<String> _authFlagSuffixes = {
  'enabled',
  'disabled',
  'required',
  'configured',
  'enrolled',
  'sent',
  'active',
};
const Set<String> _authFlagExactTokens = {'mfa', 'otp'};
const Set<String> _booleanFlagPrefixes = {
  'has',
  'is',
  'require',
  'requires',
  'allow',
  'allows',
  'enable',
  'enabled',
  'use',
  'uses',
};
const Set<String> _benignTokenPrefixes = {
  'page',
  'next',
  'prev',
  'previous',
  'cursor',
  'continuation',
  'design',
  'style',
  'theme',
  'color',
  'font',
  'spacing',
  'max',
  'min',
  'total',
  'input',
  'output',
  'prompt',
  'completion',
  'cached',
  'used',
  'remaining',
  'budget',
  'limit',
  'count',
};
const Set<String> _secretTokensPluralPrefixes = {
  'auth',
  'access',
  'refresh',
  'api',
  'secret',
  'session',
  'bearer',
  'csrf',
  'oauth',
  'id',
  'jwt',
  'reset',
  'verify',
  'verification',
  'recovery',
  'invite',
};
const Set<(String, String)> _secretTokenPairs = {
  ('access', 'key'),
  ('access', 'keys'),
  ('api', 'key'),
  ('api', 'keys'),
  ('api', 'signature'),
  ('auth', 'code'),
  ('auth', 'cookie'),
  ('auth', 'header'),
  ('auth', 'signature'),
  ('backup', 'code'),
  ('backup', 'codes'),
  ('card', 'number'),
  ('connection', 'string'),
  ('credit', 'card'),
  ('database', 'url'),
  ('db', 'url'),
  ('hmac', 'signature'),
  ('jwt', 'signature'),
  ('mfa', 'code'),
  ('pass', 'code'),
  ('password', 'confirm'),
  ('password', 'confirmation'),
  ('password', 'digest'),
  ('password', 'hash'),
  ('pin', 'code'),
  ('pin', 'codes'),
  ('pin', 'number'),
  ('pin', 'numbers'),
  ('private', 'key'),
  ('private', 'keys'),
  ('recovery', 'code'),
  ('recovery', 'codes'),
  ('request', 'signature'),
  ('routing', 'number'),
  ('secret', 'key'),
  ('secret', 'keys'),
  ('security', 'code'),
  ('session', 'cookie'),
  ('session', 'id'),
  ('set', 'cookie'),
  ('social', 'security'),
  ('account', 'number'),
  ('ssh', 'key'),
  ('ssh', 'keys'),
  ('verification', 'code'),
  ('verification', 'codes'),
  ('webhook', 'signature'),
};

final RegExp _allDigitsRe = RegExp(r'^\d+$');

List<String> _secretKeyTokens(String key) {
  final tokens = <String>[];
  for (final String base in splitKeyTokens(key)) {
    final String spaced = base.replaceAllMapped(
      _letterDigitSplitRe,
      (Match m) => '${m.group(1) ?? m.group(3)} ${m.group(2) ?? m.group(4)}',
    );
    for (final String part in spaced.split(RegExp(r'\s+'))) {
      if (part.isNotEmpty && !_allDigitsRe.hasMatch(part)) {
        tokens.add(part);
      }
    }
  }
  return tokens;
}

bool _isPasswordSecret(List<String> tokens) {
  if (!tokens.any((String t) => t == 'password' || t == 'passwords')) {
    return false;
  }
  if (tokens.length == 2 && _booleanFlagPrefixes.contains(tokens.first)) {
    return false;
  }
  for (var i = 0; i < tokens.length; i++) {
    if (tokens[i] == 'password' || tokens[i] == 'passwords') {
      final String? next = i + 1 < tokens.length ? tokens[i + 1] : null;
      if (next == null || !_passwordMetadataTokens.contains(next)) return true;
    }
  }
  return false;
}

bool _isAuthFlag(List<String> tokens) =>
    (tokens.length >= 2 && _authFlagSuffixes.contains(tokens.last)) ||
    (tokens.length == 2 && _booleanFlagPrefixes.contains(tokens.first));

bool _isSecretKeyName(String key) {
  final List<String> tokens = _secretKeyTokens(key);
  if (tokens.isEmpty) return false;
  if (tokens.length == 1 && _secretStandaloneTokens.contains(tokens.first)) {
    return true;
  }
  if (tokens.any(_secretExactTokens.contains)) return true;
  if (tokens.any(_authFlagExactTokens.contains) && !_isAuthFlag(tokens)) {
    return true;
  }
  if (_isPasswordSecret(tokens)) return true;
  final String last = tokens.last;
  if (last == 'token') {
    return tokens.length == 1 ||
        !_benignTokenPrefixes.contains(tokens[tokens.length - 2]);
  }
  if (last == 'tokens') {
    return tokens.length >= 2 &&
        _secretTokensPluralPrefixes.contains(tokens[tokens.length - 2]);
  }
  if (_secretSuffixTokens.contains(last) &&
      !(tokens.length == 2 && _booleanFlagPrefixes.contains(tokens.first))) {
    return true;
  }
  for (var i = 0; i < tokens.length - 1; i++) {
    if (_secretTokenPairs.contains((tokens[i], tokens[i + 1]))) return true;
  }
  return false;
}

bool _pathHasSecretSegment(String path) {
  if (path.isEmpty || path == '/') return false;
  for (final String rawSeg in path.substring(1).split('/')) {
    if (_isSecretKeyName(_unescapeSegment(rawSeg))) return true;
  }
  return false;
}

/// Whether [ptr] names a credential or identity number that must not be shown.
@experimental
bool isSecretPointer(PointerSummary ptr) =>
    _isSecretKeyName(ptr.key) || _pathHasSecretSegment(ptr.path);

bool _hasTokenSubsequence(List<String> tokens, List<String> seq) {
  final int n = seq.length;
  if (n == 0 || n > tokens.length) return false;
  for (var i = 0; i <= tokens.length - n; i++) {
    var match = true;
    for (var j = 0; j < n; j++) {
      if (tokens[i + j] != seq[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/// Decides whether a [PointerSummary] names a secret that must not be shown.
///
/// The decision tracks pass a custom filter additively with
/// [isSecretPointer], except for a [DefaultSecretFilter], whose allowlist
/// takes precedence over the built-in key list.
@experimental
abstract interface class SecretFilter {
  /// Wraps [predicate] as a [SecretFilter].
  const factory SecretFilter.from(bool Function(PointerSummary ptr) predicate) =
      FunctionSecretFilter;

  /// Returns `true` if [ptr] should be treated as secret.
  bool call(PointerSummary ptr);
}

/// A [SecretFilter] backed by a predicate function.
@experimental
final class FunctionSecretFilter implements SecretFilter {
  /// Creates a filter that delegates to [predicate].
  const FunctionSecretFilter(this.predicate);

  /// The predicate that decides whether a pointer is secret.
  final bool Function(PointerSummary ptr) predicate;

  @override
  bool call(PointerSummary ptr) => predicate(ptr);
}

const SecretFilter _builtInSecretFilter = FunctionSecretFilter(isSecretPointer);

/// Token-based secret pointer filter with optional extra keys and allowlist.
@experimental
final class DefaultSecretFilter implements SecretFilter {
  DefaultSecretFilter({
    Iterable<String> extraKeys = const [],
    Iterable<String> allowlist = const [],
  }) {
    final Set<String> normalizedAllow = {
      for (final String entry in allowlist) _normalizePointerPath(entry),
    };
    _extraTokenSeqs = [
      for (final String key in extraKeys)
        if (splitKeyTokens(key) case final List<String> toks
            when toks.isNotEmpty)
          toks,
    ];
    _allowlistPaths = {
      for (final String entry in normalizedAllow)
        if (entry.startsWith('/')) entry,
    };
    _allowlistKeys = {
      for (final String entry in normalizedAllow)
        if (!entry.startsWith('/')) entry,
    };
  }

  late final List<List<String>> _extraTokenSeqs;
  late final Set<String> _allowlistPaths;
  late final Set<String> _allowlistKeys;

  bool _segmentIsSecret(String segment) {
    if (_allowlistKeys.contains(segment)) return false;
    if (_isSecretKeyName(segment)) return true;
    if (_extraTokenSeqs.isNotEmpty) {
      final List<String> segTokens = splitKeyTokens(segment);
      return _extraTokenSeqs.any(
        (List<String> seq) => _hasTokenSubsequence(segTokens, seq),
      );
    }
    return false;
  }

  int _allowlistedPrefixDepth(String path) {
    var start = 0;
    for (final String p in _allowlistPaths) {
      if (!path.startsWith('$p/')) continue;
      final int depth = p
          .substring(1)
          .split('/')
          .where((String s) => s.isNotEmpty)
          .length;
      if (depth > start) start = depth;
    }
    return start;
  }

  /// Returns `true` if [ptr] should be treated as secret.
  @override
  bool call(PointerSummary ptr) {
    if (_allowlistPaths.contains(ptr.path)) return false;
    if (ptr.path.isEmpty || ptr.path == '/') return _segmentIsSecret(ptr.key);
    final List<String> segments = [
      for (final String seg in ptr.path.substring(1).split('/'))
        if (seg.isNotEmpty) _unescapeSegment(seg),
    ];
    final int start = _allowlistedPrefixDepth(ptr.path);
    return segments.sublist(start).any(_segmentIsSecret);
  }
}

/// A custom [SecretFilter] composed additively with [isSecretPointer], which
/// also hides every descendant of a map the custom filter marks secret.
final class _ComposedSecretFilter implements SecretFilter {
  const _ComposedSecretFilter(this._custom);

  final SecretFilter _custom;

  @override
  bool call(PointerSummary ptr) {
    if (isSecretPointer(ptr) || _custom(ptr)) return true;
    String parent = splitPointer(ptr.path).$1;
    while (parent.isNotEmpty) {
      final (String grandparent, String segKey) = splitPointer(parent);
      if (_custom(
        PointerSummary(
          path: parent,
          valueType: PointerValueType.object,
          key: segKey,
        ),
      )) {
        return true;
      }
      parent = grandparent;
    }
    return false;
  }
}

/// Composes a custom [isSecret] filter additively with [isSecretPointer].
///
/// Returns `null` for a `null` filter, and a [DefaultSecretFilter] or an
/// already composed filter unchanged.
SecretFilter? composeSecretFilter(SecretFilter? isSecret) => switch (isSecret) {
  null => null,
  DefaultSecretFilter() || _ComposedSecretFilter() => isSecret,
  _ => _ComposedSecretFilter(isSecret),
};

/// The effective predicate for [isSecret]: the composed filter, or
/// [isSecretPointer] when [isSecret] is `null`.
bool Function(PointerSummary) _effectiveSecretCheck(SecretFilter? isSecret) =>
    (composeSecretFilter(isSecret) ?? _builtInSecretFilter).call;

bool _isExcludedPath(String path, Set<String> exclude) {
  final String normPath = _normalizePointerPath(path);
  for (final ex in exclude) {
    if (ex == '/' || normPath == ex || normPath.startsWith('$ex/')) return true;
  }
  return false;
}

bool _isExcludedArrayColumn(
  String arrayPath,
  String elementKey,
  Set<String> exclude,
) {
  if (_isExcludedPath('$arrayPath/$elementKey', exclude)) return true;
  final firstElement = '$arrayPath/0/';
  final Set<String> matching = {
    for (final String ex in exclude)
      if (ex.startsWith(firstElement)) ex,
  };
  return _isExcludedPath('$firstElement$elementKey', matching);
}

int _firstImageIndex(List<Object?> items, [String? rawField]) {
  for (var i = 0; i < items.length; i++) {
    final Object? item = items[i];
    final Object? candidate = rawField != null && item is Map
        ? item[rawField]
        : item;
    if (candidate is String && candidate.trim().isNotEmpty) return i;
  }
  return 0;
}

void _collectArrayItemFields(
  Map<String, Object?> mapItem,
  List<String> elementKeys,
  Set<String> seenKeys,
  Map<String, PointerValueType> sampleTypes,
  Map<String, List<Object?>> valuesByKey,
  Map<String, List<Map<String, Object?>>> siblingsByKey,
) {
  for (final MapEntry<String, Object?> entry in mapItem.entries) {
    if (entry.key.isEmpty || _forbiddenPointerKeys.contains(entry.key)) {
      continue;
    }
    final String escKey = _escapeSegment(entry.key);
    if (seenKeys.add(escKey)) elementKeys.add(escKey);
    sampleTypes.putIfAbsent(
      escKey,
      () => _classifyValueType(entry.value) ?? PointerValueType.string,
    );
    valuesByKey.putIfAbsent(escKey, () => []).add(entry.value);
    siblingsByKey.putIfAbsent(escKey, () => []).add(mapItem);
  }
}

(PointerSummary, Map<String, PointerValueType>, Map<String, String>)
_summarizeArray(
  String path,
  List<Object?> items,
  PointerTypeClassifier classifier,
) {
  final elementKeys = <String>[];
  final seenKeys = <String>{};
  final sampleTypes = <String, PointerValueType>{};
  final valuesByKey = <String, List<Object?>>{};
  final siblingsByKey = <String, List<Map<String, Object?>>>{};
  for (final item in items) {
    if (item is Map) {
      _collectArrayItemFields(
        item.cast<String, Object?>(),
        elementKeys,
        seenKeys,
        sampleTypes,
        valuesByKey,
        siblingsByKey,
      );
    }
  }
  final String unescapedKey = splitPointer(path).$2;
  final elemSems = <String, String>{};
  final samplePointers = <String>[];
  for (final key in elementKeys) {
    final String rawField = _unescapeSegment(key);
    final String sem = classifier.classifyArrayFieldValues(
      valuesByKey[key] ?? const [],
      key: rawField,
      siblingsPerItem: siblingsByKey[key],
    );
    elemSems[key] = sem;
    if (sem == SemanticType.imageUrl.wireValue) {
      samplePointers.add('$path/${_firstImageIndex(items, rawField)}/$key');
    }
  }
  if (elementKeys.isEmpty && items.isNotEmpty) {
    final String scalarSem = classifier.classifyArrayFieldValues(
      items,
      key: unescapedKey,
    );
    if (scalarSem == SemanticType.imageUrl.wireValue) {
      samplePointers.add('$path/${_firstImageIndex(items)}');
    }
  }
  return (
    PointerSummary(
      path: path,
      valueType: PointerValueType.array,
      elementKeys: elementKeys,
      semanticType: items.isNotEmpty
          ? SemanticType.array.wireValue
          : SemanticType.empty.wireValue,
      key: unescapedKey,
      label: humanizeKey(unescapedKey),
      samplePointers: samplePointers,
    ),
    sampleTypes,
    elemSems,
  );
}

void _visitMappingEntry(
  Map<String, Object?> node,
  String rawKey,
  Object? value,
  String path,
  List<PointerSummary> out,
  Map<String, (Map<String, PointerValueType>, Map<String, String>)> arrayMeta, {
  required PointerTypeClassifier classifier,
  required int depth,
  required Set<Object> nextSeen,
}) {
  if (value is Map) {
    final Map<String, Object?> mapVal = value.cast<String, Object?>();
    out.add(
      PointerSummary(
        path: path,
        valueType: PointerValueType.object,
        semanticType: mapVal.isNotEmpty
            ? SemanticType.object.wireValue
            : SemanticType.empty.wireValue,
        key: rawKey,
        label: humanizeKey(rawKey),
      ),
    );
    if (mapVal.isNotEmpty && !nextSeen.contains(mapVal)) {
      _traverseMapping(
        mapVal,
        path,
        out,
        arrayMeta,
        classifier: classifier,
        depth: depth + 1,
        seen: nextSeen,
      );
    }
    return;
  }
  if (value is List) {
    final (
      PointerSummary summary,
      Map<String, PointerValueType> sampleTypes,
      Map<String, String> elemSems,
    ) = _summarizeArray(
      path,
      value,
      classifier,
    );
    arrayMeta[summary.path] = (sampleTypes, elemSems);
    out.add(summary);
    return;
  }
  final PointerValueType? scalarType = _classifyValueType(value);
  if (scalarType == null) return;
  out.add(
    PointerSummary(
      path: path,
      valueType: scalarType,
      semanticType: classifier.classifyScalarValue(
        value,
        key: rawKey,
        siblings: node,
      ),
      key: rawKey,
      label: humanizeKey(rawKey),
    ),
  );
}

void _traverseMapping(
  Map<String, Object?> node,
  String prefix,
  List<PointerSummary> out,
  Map<String, (Map<String, PointerValueType>, Map<String, String>)> arrayMeta, {
  required PointerTypeClassifier classifier,
  required int depth,
  required Set<Object> seen,
}) {
  if (depth >= _maxInspectDepth ||
      seen.contains(node) ||
      out.length >= _maxInspectPointers) {
    return;
  }
  final nextSeen = Set<Object>.identity()
    ..addAll(seen)
    ..add(node);
  for (final MapEntry<String, Object?> entry in node.entries) {
    if (out.length >= _maxInspectPointers) return;
    final String rawKey = entry.key;
    if (rawKey.isEmpty || _forbiddenPointerKeys.contains(rawKey)) continue;
    _visitMappingEntry(
      node,
      rawKey,
      entry.value,
      '$prefix/${_escapeSegment(rawKey)}',
      out,
      arrayMeta,
      classifier: classifier,
      depth: depth,
      nextSeen: nextSeen,
    );
  }
}

/// Inspects [data] into filtered, labeled, secret-redacted [PointerSummary]
/// entries.
///
/// A custom [isSecret] filter adds to [isSecretPointer] and also hides every
/// descendant of a map it marks secret.
@experimental
List<PointerSummary> inspectPointers(
  Map<String, Object?> data, {
  Iterable<String> exclude = const [],
  Iterable<String> mutablePaths = const [],
  Map<String, String>? labels,
  PointerTypeClassifier? classifier,
  SecretFilter? isSecret,
}) {
  final Set<String> excludeSet = {
    for (final String p in exclude) _normalizePointerPath(p),
  };
  final Set<String> mutableSet = {
    for (final String p in mutablePaths) _normalizePointerPath(p),
  };
  final PointerTypeClassifier activeClassifier =
      classifier ?? _defaultClassifier;
  final bool Function(PointerSummary) checkSecret = _effectiveSecretCheck(
    isSecret,
  );
  final raw = <PointerSummary>[];
  final arrayMeta =
      <String, (Map<String, PointerValueType>, Map<String, String>)>{};
  _traverseMapping(
    data,
    '',
    raw,
    arrayMeta,
    classifier: activeClassifier,
    depth: 0,
    seen: Set<Object>.identity(),
  );

  final cleaned = <PointerSummary>[];
  for (var p in raw) {
    if (_isExcludedPath(p.path, excludeSet)) continue;
    if (!mutableSet.contains(p.path) && checkSecret(p)) continue;
    if (labels != null && labels.containsKey(p.path)) {
      p = p.copyWith(label: labels[p.path]);
    }
    final (
      Map<String, PointerValueType> sampleTypes,
      Map<String, String> elemSems,
    ) = arrayMeta[p.path] ?? (const {}, const {});
    cleaned.add(
      _filterArraySecretsAndExcludes(
        p,
        excludeSet: excludeSet,
        mutableSet: mutableSet,
        sampleTypes: sampleTypes,
        elemSems: elemSems,
        checkSecret: checkSecret,
      ),
    );
  }
  return List<PointerSummary>.unmodifiable(cleaned);
}

bool _keepArraySamplePointer(
  String sp,
  String arrayPath,
  Set<String> excludeSet,
  Set<String> mutableSet,
  Set<String> keptKeySet,
  bool Function(PointerSummary) checkSecret,
) {
  if (_isExcludedPath(sp, excludeSet)) return false;
  final prefix = '$arrayPath/';
  if (sp.startsWith(prefix)) {
    final List<String> rest = sp.substring(prefix.length).split('/');
    if (rest.length >= 2 && _allDigitsRe.hasMatch(rest[0])) {
      return keptKeySet.contains(rest[1]);
    }
  }
  return mutableSet.contains(sp) ||
      !checkSecret(
        PointerSummary(path: sp, valueType: PointerValueType.string),
      );
}

PointerSummary _filterArraySecretsAndExcludes(
  PointerSummary ptr, {
  required Set<String> excludeSet,
  required Set<String> mutableSet,
  required Map<String, PointerValueType> sampleTypes,
  required Map<String, String> elemSems,
  required bool Function(PointerSummary) checkSecret,
}) {
  if (ptr.elementKeys.isEmpty && ptr.samplePointers.isEmpty) return ptr;
  final keptKeys = <String>[];
  for (final String k in ptr.elementKeys) {
    if (_isExcludedArrayColumn(ptr.path, k, excludeSet)) continue;
    if (mutableSet.contains('${ptr.path}/$k') ||
        mutableSet.contains('${ptr.path}/0/$k')) {
      keptKeys.add(k);
      continue;
    }
    final String unescaped = _unescapeSegment(k);
    final probe = PointerSummary(
      path: '${ptr.path}/0/$k',
      valueType: sampleTypes[k] ?? PointerValueType.string,
      semanticType: elemSems[k] ?? SemanticType.string.wireValue,
      key: unescaped,
      label: humanizeKey(unescaped),
    );
    if (!checkSecret(probe)) keptKeys.add(k);
  }
  final Set<String> keptKeySet = keptKeys.toSet();
  final keptSamples = <String>[
    for (final String sp in ptr.samplePointers)
      if (_keepArraySamplePointer(
        sp,
        ptr.path,
        excludeSet,
        mutableSet,
        keptKeySet,
        checkSecret,
      ))
        sp,
  ];
  return ptr.copyWith(elementKeys: keptKeys, samplePointers: keptSamples);
}

final class _RedactionState {
  _RedactionState({
    required this.exclude,
    required this.mutablePaths,
    required this.isSecret,
    required this.classifier,
  });

  final Set<String> exclude;
  final Set<String> mutablePaths;
  final bool Function(PointerSummary) isSecret;
  final PointerTypeClassifier classifier;
  final Set<Object> everSeen = Set<Object>.identity();
  int sharedBudget = _maxInspectPointers;
  bool truncated = false;

  bool dropsNonSecret(
    String path,
    String key,
    Object? value,
    String? arrayPath,
  ) {
    if (key.isEmpty || _forbiddenPointerKeys.contains(key)) return true;
    if (!_isJsonValue(value)) return true;
    if (_isExcludedPath(path, exclude)) return true;
    if (arrayPath != null &&
        _isExcludedArrayColumn(arrayPath, _escapeSegment(key), exclude)) {
      return true;
    }
    return false;
  }

  bool dropsSecret(
    String path,
    String key,
    Object? value,
    String? arrayPath,
    Map<String, Object?>? siblings,
  ) {
    if (mutablePaths.contains(path)) return false;
    final String escKey = _escapeSegment(key);
    if (arrayPath != null &&
        (mutablePaths.contains('$arrayPath/$escKey') ||
            mutablePaths.contains('$arrayPath/0/$escKey'))) {
      return false;
    }
    final PointerValueType? rawType = _classifyValueType(value);
    final String semType = switch (rawType) {
      PointerValueType.object =>
        (value! as Map).isNotEmpty
            ? SemanticType.object.wireValue
            : SemanticType.empty.wireValue,
      PointerValueType.array =>
        (value! as List).isNotEmpty
            ? SemanticType.array.wireValue
            : SemanticType.empty.wireValue,
      null => SemanticType.empty.wireValue,
      _ => classifier.classifyScalarValue(value, key: key, siblings: siblings),
    };
    return isSecret(
      PointerSummary(
        path: path,
        valueType: rawType ?? PointerValueType.string,
        semanticType: semType,
        key: key,
        label: humanizeKey(key),
      ),
    );
  }
}

bool _claimSharedBudget(Object container, _RedactionState state) {
  if (state.everSeen.add(container)) return true;
  if (state.sharedBudget <= 0) {
    state.truncated = true;
    return false;
  }
  state.sharedBudget--;
  return true;
}

void _redactMapEntry(
  Map<String, Object?> mapVal,
  MapEntry<String, Object?> entry,
  String childPath,
  _RedactionState state,
  Map<String, Object?> kept, {
  required String? arrayPath,
  required int depth,
  required int seqDepth,
  required Set<Object> nextSeen,
}) {
  if (state.dropsNonSecret(childPath, entry.key, entry.value, arrayPath)) {
    return;
  }
  final bool secret = state.dropsSecret(
    childPath,
    entry.key,
    entry.value,
    arrayPath,
    mapVal,
  );
  if (secret) {
    if (entry.value is Map && (entry.value! as Map).isNotEmpty) {
      final pruned =
          _redactValue(
                entry.value,
                childPath,
                state,
                depth: depth + 1,
                seqDepth: seqDepth,
                seen: nextSeen,
              )!
              as Map<String, Object?>;
      if (pruned.isNotEmpty) kept[entry.key] = pruned;
    }
    return;
  }
  kept[entry.key] = _redactValue(
    entry.value,
    childPath,
    state,
    depth: depth + 1,
    seqDepth: seqDepth,
    seen: nextSeen,
  );
}

Map<String, Object?> _redactMap(
  Map<Object?, Object?> value,
  String path,
  _RedactionState state, {
  required String? arrayPath,
  required int depth,
  required int seqDepth,
  required Set<Object> seen,
}) {
  if (depth >= _maxInspectDepth || seen.contains(value)) {
    return <String, Object?>{};
  }
  if (!_claimSharedBudget(value, state)) return <String, Object?>{};
  final nextSeen = Set<Object>.identity()
    ..addAll(seen)
    ..add(value);
  final Map<String, Object?> mapVal = value.cast<String, Object?>();
  final kept = <String, Object?>{};
  for (final MapEntry<String, Object?> entry in mapVal.entries) {
    _redactMapEntry(
      mapVal,
      entry,
      '$path/${_escapeSegment(entry.key)}',
      state,
      kept,
      arrayPath: arrayPath,
      depth: depth,
      seqDepth: seqDepth,
      nextSeen: nextSeen,
    );
  }
  return kept;
}

List<Object?> _redactList(
  List<Object?> value,
  String path,
  _RedactionState state, {
  required int depth,
  required int seqDepth,
  required Set<Object> seen,
}) {
  if (depth >= _maxInspectDepth ||
      seqDepth >= _maxInspectDepth ||
      seen.contains(value)) {
    return <Object?>[];
  }
  if (!_claimSharedBudget(value, state)) return <Object?>[];
  final nextSeen = Set<Object>.identity()
    ..addAll(seen)
    ..add(value);
  return [
    for (var i = 0; i < value.length; i++)
      _isExcludedPath('$path/$i', state.exclude) || !_isJsonValue(value[i])
          ? null
          : _redactValue(
              value[i],
              '$path/$i',
              state,
              arrayPath: path,
              depth: depth,
              seqDepth: seqDepth + 1,
              seen: nextSeen,
            ),
  ];
}

Object? _redactValue(
  Object? value,
  String path,
  _RedactionState state, {
  String? arrayPath,
  int depth = 0,
  int seqDepth = 0,
  required Set<Object> seen,
}) {
  if (value is Map) {
    return _redactMap(
      value,
      path,
      state,
      arrayPath: arrayPath,
      depth: depth,
      seqDepth: seqDepth,
      seen: seen,
    );
  }
  if (value is List) {
    return _redactList(
      value,
      path,
      state,
      depth: depth,
      seqDepth: seqDepth,
      seen: seen,
    );
  }
  return _isJsonValue(value) ? value : null;
}

/// Internal redaction returning `(redactedCopy, sharedBudgetExhausted)`.
(Map<String, Object?>, bool) redactPayloadWithStatus(
  Map<String, Object?> data, {
  Iterable<String> exclude = const [],
  Iterable<String> mutablePaths = const [],
  SecretFilter? isSecret,
  PointerTypeClassifier? classifier,
}) {
  final state = _RedactionState(
    exclude: {for (final String p in exclude) _normalizePointerPath(p)},
    mutablePaths: {
      for (final String p in mutablePaths) _normalizePointerPath(p),
    },
    isSecret: _effectiveSecretCheck(isSecret),
    classifier: classifier ?? _defaultClassifier,
  );
  final redacted =
      _redactValue(data, '', state, seen: Set<Object>.identity())!
          as Map<String, Object?>;
  return (redacted, state.truncated);
}

/// What [redactPayload] does when its shared-reference budget runs out.
@experimental
enum BudgetExhaustedPolicy {
  /// Returns the partial copy with the over-budget references emptied.
  truncate('truncate'),

  /// Throws an [A2uiValidationError].
  raise('raise');

  const BudgetExhaustedPolicy(this.wireValue);

  final String wireValue;
}

/// Copies [data] without excluded or secret fields.
///
/// A custom [isSecret] filter adds to [isSecretPointer] and also hides every
/// descendant of a map it marks secret.
@experimental
Map<String, Object?> redactPayload(
  Map<String, Object?> data, {
  Iterable<String> exclude = const [],
  Iterable<String> mutablePaths = const [],
  SecretFilter? isSecret,
  PointerTypeClassifier? classifier,
  BudgetExhaustedPolicy onBudgetExhausted = BudgetExhaustedPolicy.truncate,
}) {
  final (
    Map<String, Object?> redacted,
    bool truncated,
  ) = redactPayloadWithStatus(
    data,
    exclude: exclude,
    mutablePaths: mutablePaths,
    isSecret: isSecret,
    classifier: classifier,
  );
  if (truncated && onBudgetExhausted == BudgetExhaustedPolicy.raise) {
    throw A2uiValidationError(
      'Payload shared-reference redaction budget exhausted.',
    );
  }
  return redacted;
}
