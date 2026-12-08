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

import 'package:meta/meta.dart';

import 'models.dart';

final RegExp _camelSplitRe = RegExp(r'([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])');
final RegExp _keySepRe = RegExp(r'[\s_\-/~.:]+');
final RegExp _emailRe = RegExp(r'^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$');
final RegExp _phoneRe = RegExp(
  r'^(?:\+\d[\d\s().-]{6,18}\d|\(\d{3}\)\s*\d{3}[-\s]\d{4}|'
  r'\d{3}[-\s]\d{3}[-\s]\d{4})$',
);
final RegExp _httpUrlRe = RegExp(
  r'^(?:https?://|www\.)\S+$',
  caseSensitive: false,
);
final RegExp _uuidRe = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-'
  r'[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
);
final RegExp _hexHashRe = RegExp(r'^[0-9a-fA-F]{32,64}$');
final RegExp _isoDateRe = RegExp(r'^\d{4}-\d{2}-\d{2}$');
final RegExp _slashDateRe = RegExp(r'^\d{1,2}/\d{1,2}/\d{4}$');
final RegExp _monthDateRe = RegExp(
  r'^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+'
  r'\d{1,2},?\s+\d{4}$',
  caseSensitive: false,
);
final RegExp _isoDatetimeRe = RegExp(
  r'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?'
  r'(?:Z|[+-]\d{2}:?\d{2})?$',
);
final RegExp _timeRe = RegExp(
  r'^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[APap][Mm])?$',
);
final RegExp _dateRangeRe = RegExp(
  r'^(?:\d{4}-\d{2}-\d{2}\s*(?:\.\.|/|to|–|—|-)\s*\d{4}-\d{2}-\d{2}'
  r'|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}'
  r'\s*(?:to|–|—|-)\s*(?:(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)'
  r'[a-z]*\s+)?\d{1,2}(?:,?\s+\d{4})?)$',
  caseSensitive: false,
);
final RegExp _isoDurationRe = RegExp(
  r'^P(?=\d|T\d)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?'
  r'(?:T(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$',
);
final RegExp _humanDurationRe = RegExp(
  r'^\d+(?:\.\d+)?\s*(?:ms|msec|milliseconds?|s|secs?|seconds?|m|mins?|'
  r'minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)'
  r'(?:\s+\d+\s*(?:s|secs?|m|mins?|h|hrs?|d|days?))*$',
  caseSensitive: false,
);
final RegExp _relativeTimeRe = RegExp(
  r'^(?:just now|yesterday|today|tomorrow'
  r'|\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|'
  r'w|wks?|weeks?|mo|months?|y|yrs?|years?)\s+ago'
  r'|in\s+\d+\s*(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|'
  r'w|wks?|weeks?|mo|months?|y|yrs?|years?))$',
  caseSensitive: false,
);
final RegExp _hexColorRe = RegExp(
  r'^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$',
);
final RegExp _cssColorRe = RegExp(
  r'^(?:rgb|rgba|hsl|hsla|oklch)\([^)]+\)$',
  caseSensitive: false,
);
final RegExp _currencyStrRe = RegExp(
  r'^(?:[$€£¥₹]\s*-?\d[\d,]*(?:\.\d+)?'
  r'|(?:USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|INR)\s+-?\d[\d,]*(?:\.\d+)?'
  r'|-?\d[\d,]*(?:\.\d+)?\s+(?:USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|INR))$',
  caseSensitive: false,
);
final RegExp _percentStrRe = RegExp(r'^[+-]?\d+(?:\.\d+)?\s*%$');
final RegExp _ratingStrRe = RegExp(
  r'^(?:\d+(?:\.\d+)?\s*(?:/|out of)\s*(?:5|10)|[★☆]{3,10})$',
  caseSensitive: false,
);
final RegExp _ratioStrRe = RegExp(
  r'^\d+(?:\.\d+)?\s*(?:/|:|of)\s*\d+(?:\.\d+)?$',
  caseSensitive: false,
);
final RegExp _quantityStrRe = RegExp(
  r'^[+-]?\d[\d,]*(?:\.\d+)?\s*'
  r'(?:kWh|Wh|MWh|kW|MW|W|kg|g|mg|lb|lbs|oz|km|m|cm|mm|mi|ft|in|'
  r'GB|MB|KB|TB|PB|GiB|MiB|Mbps|Gbps|Hz|kHz|MHz|GHz|bpm|rpm|'
  r'kcal|cal|L|mL|ml|gal|fl\s*oz|°C|°F|K|psi|bar|hPa|dB|ppm|pts|px|rem|em)$',
);
final RegExp _markdownSyntaxRe = RegExp(
  r'(?:^#{1,6}\s+\S|\*\*[^*\n]+\*\*|\[[^\[\]\n]{1,256}\]\(https?://[^()\s]{1,1024}\)|'
  r'^[ \t]*[-*][ \t]+\S)',
  multiLine: true,
);
final RegExp _codeSyntaxRe = RegExp(
  r'(?:^```|^(?:def|function)\s+\w+\(|^class\s+[A-Z]\w*[\s:(]|'
  r'^(?:import|from)\s+[\w.]+\s+(?:import|as)\b|^(?:const|let|var)\s+\w+\s*=)',
  multiLine: true,
);
final RegExp _sqlClauseRe = RegExp(
  r'^(?:SELECT\s+(?:\*|[A-Za-z_][\w.,\s*()]{0,120})\s+FROM\s+[A-Za-z_][\w.]*'
  r'|INSERT\s+INTO\s+[A-Za-z_][\w.]*'
  r'|UPDATE\s+[A-Za-z_][\w.]*\s+SET\s+[A-Za-z_][\w.]*\s*='
  r'|DELETE\s+FROM\s+[A-Za-z_][\w.]*)\b',
);
final RegExp _digitRe = RegExp(r'\d');

const Set<String> _imageExts = {
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.avif',
  '.bmp',
  '.ico',
};
const Set<String> _videoExts = {
  '.mp4',
  '.webm',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.m3u8',
};
const Set<String> _audioExts = {
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.m4a',
  '.aac',
  '.opus',
};
const Set<String> _documentExts = {
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.csv',
  '.rtf',
  '.odt',
  '.epub',
};

const Set<String> _imageKeyHints = {
  'logo',
  'icon',
  'avatar',
  'portrait',
  'cover',
  'poster',
  'thumbnail',
  'banner',
  'hero',
  'image',
  'img',
  'photo',
  'picture',
  'thumb',
  'artwork',
  'illustration',
};
const Set<String> _videoKeyHints = {
  'video',
  'clip',
  'trailer',
  'stream',
  'movie',
  'recording',
  'footage',
};
const Set<String> _audioKeyHints = {
  'audio',
  'track',
  'song',
  'podcast',
  'voice',
  'sound',
  'voicemail',
};
const Set<String> _documentKeyHints = {
  'document',
  'doc',
  'pdf',
  'invoice',
  'receipt',
  'report',
  'contract',
  'resume',
  'attachment',
  'syllabus',
  'manual',
  'datasheet',
};
const Set<String> _urlKeyHints = {
  'url',
  'uri',
  'href',
  'link',
  'website',
  'homepage',
  'endpoint',
  'callback',
  'webhook',
};
const Set<String> _phoneKeyHints = {
  'phone',
  'tel',
  'telephone',
  'mobile',
  'cell',
  'fax',
  'hotline',
  'contact_phone',
};
const Set<String> _dateRangeKeyHints = {
  'date_range',
  'daterange',
  'stay_dates',
  'booking_window',
  'date_window',
};
const Set<String> _dateKeyHints = {
  'date',
  'birthdate',
  'birthday',
  'dob',
  'arrives',
  'departs',
  'check_in',
  'check_out',
  'due_date',
  'expires_on',
};
const Set<String> _timeKeyHints = {
  'time',
  'start_time',
  'end_time',
  'check_in_time',
  'departure_time',
  'arrival_time',
};
const Set<String> _durationSecondsKeyHints = {
  'duration',
  'duration_sec',
  'duration_seconds',
  'skip',
  'skip_forward',
  'skip_backward',
  'timeout',
  'timeout_sec',
  'ttl',
  'ttl_seconds',
};
const Set<String> _durationUnitTokens = {
  'ms',
  'msec',
  'milliseconds',
  'sec',
  'secs',
  'seconds',
  'mins',
  'minutes',
};
const Set<String> _durationMinPrefixTokens = {
  'duration',
  'time',
  'runtime',
  'wait',
  'eta',
  'elapsed',
  'timeout',
  'interval',
  'cook',
  'prep',
  'flight',
  'drive',
  'walk',
};
const Set<String> _boundedKeyHints = {
  'progress',
  'battery',
  'capacity',
  'quota',
  'completion',
};
const Set<String> _ratingKeyHints = {
  'rating',
  'stars',
  'score',
  'review_score',
  'satisfaction',
};
const Set<String> _currencyKeyHints = {
  'price',
  'cost',
  'amount',
  'fee',
  'subtotal',
  'tax',
  'balance',
  'salary',
  'budget',
  'revenue',
  'spend',
  'payment',
  'charge',
  'discount',
  'tip',
  'fare',
  'rent',
  'wage',
};
const Set<String> _percentKeyHints = {
  'percent',
  'percentage',
  'pct',
  'apr',
  'apy',
  'yield',
  'margin',
  'tax_rate',
  'discount_rate',
  'completion_rate',
  'error_rate',
};
const Set<String> _ratioKeyHints = {
  'ratio',
  'share',
  'fraction',
  'proportion',
  'probability',
  'confidence',
  'likelihood',
  'odds',
};
const Set<String> _countKeyHints = {
  'count',
  'num',
  'total_count',
  'items',
  'qty',
  'seats',
  'guests',
  'followers',
  'views',
  'likes',
  'comments',
  'retries',
  'attempts',
  'page_count',
  'word_count',
};
const Set<String> _keyUnitSuffixes = {
  'kg',
  'g',
  'mg',
  'lb',
  'lbs',
  'oz',
  'km',
  'cm',
  'mm',
  'mi',
  'ft',
  'gb',
  'mb',
  'kb',
  'tb',
  'kwh',
  'wh',
  'kw',
  'mhz',
  'ghz',
  'bpm',
  'rpm',
  'kcal',
  'cal',
  'ml',
  'celsius',
  'fahrenheit',
  'psi',
};
const Set<String> _currencyCodes = {
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'CAD',
  'AUD',
  'CHF',
  'CNY',
  'INR',
  'MXN',
  'BRL',
};
const Set<String> _currencySuffixTokens = {
  'usd',
  'eur',
  'gbp',
  'jpy',
  'cad',
  'aud',
  'chf',
  'cny',
  'inr',
};
const Set<String> _preservedAcronyms = {
  'usd',
  'cpu',
  'id',
  'url',
  'uri',
  'api',
  'ip',
  'ram',
  'gpu',
  'ms',
  'kb',
  'mb',
  'gb',
  'tb',
  'utc',
};
const Set<String> _colorKeyHints = {
  'color',
  'colour',
  'bg_color',
  'background_color',
  'text_color',
  'fill_color',
  'stroke_color',
  'accent_color',
  'tint',
};
const Set<String> _statusKeyHints = {
  'status',
  'state',
  'health',
  'phase',
  'stage',
  'severity',
  'condition',
  'availability',
  'lifecycle',
};
const Set<String> _statusValues = {
  'active',
  'inactive',
  'pending',
  'completed',
  'complete',
  'failed',
  'error',
  'ok',
  'healthy',
  'degraded',
  'unhealthy',
  'critical',
  'warning',
  'online',
  'offline',
  'running',
  'stopped',
  'paused',
  'cancelled',
  'canceled',
  'approved',
  'rejected',
  'draft',
  'published',
  'archived',
  'open',
  'closed',
  'resolved',
  'in_progress',
  'in progress',
  'queued',
  'scheduled',
  'expired',
  'overdue',
  'paid',
  'unpaid',
  'processing',
  'shipped',
  'delivered',
};
const Set<String> _enumKeyHints = {
  'enum',
  'category',
  'type',
  'kind',
  'tier',
  'plan',
  'role',
  'mode',
  'currency',
  'method',
  'channel',
  'environment',
  'env',
  'direction',
  'side',
  'priority',
};
const Set<String> _codeKeyHints = {
  'code_snippet',
  'script',
  'sql_query',
  'sql',
  'regex',
  'command',
  'cmd',
  'shell',
  'expression',
  'expr',
  'formula',
  'source_code',
};
const Set<String> _markdownKeyHints = {'markdown', 'md', 'rich_text'};
const Set<String> _longTextKeyHints = {
  'about',
  'bio',
  'biography',
  'description',
  'summary',
  'overview',
  'body',
  'content',
  'notes',
  'comment',
  'message',
  'review',
  'excerpt',
  'snippet',
  'abstract',
  'details',
  'instructions',
  'instruction',
  'story',
};
const Set<String> _identifierKeyHints = {
  'id',
  'uuid',
  'guid',
  'uid',
  'slug',
  'sku',
  'isbn',
  'asin',
  'vin',
  'iban',
  'ssn',
  'account_id',
  'user_id',
  'order_id',
  'transaction_id',
  'reference_id',
  'ref_id',
  'tracking_number',
  'serial_number',
  'token',
  'api_key',
  'hash',
  'checksum',
  'sha',
  'commit',
  'revision',
};
const Set<String> _nameKeyHints = {
  'name',
  'full_name',
  'fullname',
  'first_name',
  'firstname',
  'last_name',
  'lastname',
  'display_name',
  'username',
  'author',
  'artist',
  'creator',
  'owner',
  'vendor',
  'merchant',
  'company',
  'brand',
  'organization',
};
const Set<String> _titleKeyHints = {
  'title',
  'headline',
  'heading',
  'subtitle',
  'subheading',
  'subject',
  'topic',
  'tagline',
};

/// Splits a camelCase, PascalCase, or snake_case key into lowercase tokens.
List<String> splitKeyTokens(String key) {
  if (key.isEmpty) return const [];
  final String spaced = key.replaceAllMapped(
    _camelSplitRe,
    (Match m) => '${m.group(1) ?? m.group(3)} ${m.group(2) ?? m.group(4)}',
  );
  return [
    for (final String part in spaced.split(_keySepRe))
      if (part.isNotEmpty) part.toLowerCase(),
  ];
}

/// Formats a raw JSON key or pointer segment as a human-readable label.
@experimental
String humanizeKey(String key) {
  final List<String> tokens = splitKeyTokens(key);
  if (tokens.isEmpty) return '';
  return [
    for (var i = 0; i < tokens.length; i++)
      _preservedAcronyms.contains(tokens[i])
          ? tokens[i].toUpperCase()
          : (i == 0
                ? '${tokens[i][0].toUpperCase()}${tokens[i].substring(1)}'
                : tokens[i]),
  ].join(' ');
}

String? _matchKeyHint(List<String> tokens, Set<String> hints) {
  if (tokens.isEmpty) return null;
  final String joined = tokens.join('_');
  if (hints.contains(joined)) return joined;
  for (final token in tokens) {
    if (hints.contains(token)) return token;
  }
  return null;
}

String _urlExtension(String text) {
  String path;
  if (text.contains('://')) {
    path = Uri.tryParse(text)?.path ?? text.split('?').first;
  } else {
    path = text.split('?').first;
  }
  final int dot = path.lastIndexOf('.');
  return dot == -1 ? '' : path.substring(dot).toLowerCase();
}

const List<(SemanticType, Set<String>, Set<String>)> _mediaRules = [
  (SemanticType.imageUrl, _imageExts, _imageKeyHints),
  (SemanticType.videoUrl, _videoExts, _videoKeyHints),
  (SemanticType.audioUrl, _audioExts, _audioKeyHints),
  (SemanticType.documentUrl, _documentExts, _documentKeyHints),
];

SemanticType? _matchMediaExtension(String ext) {
  if (ext.isEmpty) return null;
  for (final (SemanticType sem, Set<String> exts, _) in _mediaRules) {
    if (exts.contains(ext)) return sem;
  }
  return null;
}

SemanticType? _matchMediaKeyHint(List<String> tokens) {
  for (final (SemanticType sem, _, Set<String> hints) in _mediaRules) {
    if (_matchKeyHint(tokens, hints) != null) return sem;
  }
  return null;
}

SemanticType? _detectUrlOrMedia(String text, List<String> tokens) {
  if (text.startsWith('data:image/')) return SemanticType.imageUrl;
  final bool isHttp = _httpUrlRe.hasMatch(text);
  final bool isUrlLike = isHttp || text.startsWith('/');
  final bool hasWs = text.contains(RegExp(r'\s'));
  final String ext = text.contains('.') && (isUrlLike || !hasWs)
      ? _urlExtension(text)
      : '';
  final SemanticType? byExt = _matchMediaExtension(ext);
  if (byExt != null) return byExt;
  if (isUrlLike) {
    final SemanticType? byHint = _matchMediaKeyHint(tokens);
    if (byHint != null) return byHint;
  }
  if (isHttp) return SemanticType.url;
  if (text.startsWith('/') &&
      text.length > 1 &&
      _matchKeyHint(tokens, _urlKeyHints) != null) {
    return SemanticType.url;
  }
  return null;
}

SemanticType? _detectEmailOrPhone(String text, List<String> tokens) {
  final String lower = text.toLowerCase();
  if (lower.startsWith('mailto:') || _emailRe.hasMatch(text)) {
    return SemanticType.email;
  }
  if (lower.startsWith('tel:') || _phoneRe.hasMatch(text)) {
    return SemanticType.phone;
  }
  if (_matchKeyHint(tokens, _phoneKeyHints) != null &&
      _digitRe.allMatches(text).length >= 7) {
    return SemanticType.phone;
  }
  return null;
}

SemanticType? _detectTimeFromString(String text, List<String> tokens) {
  final int digitCount = _digitRe.allMatches(text).length;
  if (_dateRangeRe.hasMatch(text) ||
      (_matchKeyHint(tokens, _dateRangeKeyHints) != null && digitCount > 0)) {
    return SemanticType.dateRange;
  }
  if (_isoDatetimeRe.hasMatch(text)) return SemanticType.datetime;
  if (_isoDateRe.hasMatch(text) ||
      _slashDateRe.hasMatch(text) ||
      _monthDateRe.hasMatch(text) ||
      (_matchKeyHint(tokens, _dateKeyHints) != null && digitCount >= 4)) {
    return SemanticType.date;
  }
  if (_timeRe.hasMatch(text) ||
      (_matchKeyHint(tokens, _timeKeyHints) != null && digitCount > 0)) {
    return SemanticType.time;
  }
  if (_relativeTimeRe.hasMatch(text)) return SemanticType.relativeTime;
  if (_isoDurationRe.hasMatch(text) || _humanDurationRe.hasMatch(text)) {
    return SemanticType.duration;
  }
  return null;
}

SemanticType? _detectDurationFromNumber(num value, List<String> tokens) {
  if (tokens.isEmpty) return null;
  if (tokens.length >= 2 && _durationUnitTokens.contains(tokens.last)) {
    return SemanticType.duration;
  }
  if (tokens.length >= 2 &&
      tokens.last == 'min' &&
      tokens
          .sublist(0, tokens.length - 1)
          .any(_durationMinPrefixTokens.contains)) {
    return SemanticType.duration;
  }
  if (_matchKeyHint(tokens, _durationSecondsKeyHints) != null && value >= 0) {
    return SemanticType.duration;
  }
  return null;
}

SemanticType? _detectQuantityFromString(String text, List<String> tokens) {
  if (_currencyStrRe.hasMatch(text)) return SemanticType.currency;
  if (_percentStrRe.hasMatch(text)) return SemanticType.percent;
  if (_ratingStrRe.hasMatch(text)) return SemanticType.rating;
  if (_ratioStrRe.hasMatch(text)) return SemanticType.ratio;
  if (_quantityStrRe.hasMatch(text)) return SemanticType.quantity;
  if (_matchKeyHint(tokens, _ratingKeyHints) != null &&
      double.tryParse(text) != null) {
    return SemanticType.rating;
  }
  return null;
}

SemanticType? _detectBoundedNumber(
  num value,
  String key,
  List<String> tokens,
  Map<String, Object?>? siblings,
) {
  const boundKeys = {'min', 'max', 'limit', 'quota', 'total', 'step'};
  if (siblings != null && !boundKeys.contains(key.toLowerCase())) {
    final Object rawMin = siblings['min'] ?? 0;
    final Object? rawMax =
        siblings['max'] ?? siblings['limit'] ?? siblings['quota'];
    if (rawMin is num &&
        rawMax is num &&
        rawMin < rawMax &&
        rawMin <= value &&
        value <= rawMax) {
      return SemanticType.bounded;
    }
  }
  if (_matchKeyHint(tokens, _boundedKeyHints) != null &&
      value >= 0 &&
      value <= 100) {
    return SemanticType.bounded;
  }
  return null;
}

SemanticType _detectQuantityFromNumber(
  num value,
  String key,
  List<String> tokens,
  Map<String, Object?>? siblings,
) {
  final SemanticType? bounded = _detectBoundedNumber(
    value,
    key,
    tokens,
    siblings,
  );
  if (bounded != null) return bounded;
  if (_matchKeyHint(tokens, _ratingKeyHints) != null) {
    return SemanticType.rating;
  }
  if (_matchKeyHint(tokens, _percentKeyHints) != null) {
    return SemanticType.percent;
  }
  if (_matchKeyHint(tokens, _ratioKeyHints) != null) {
    return SemanticType.ratio;
  }
  if (_matchKeyHint(tokens, _currencyKeyHints) != null ||
      (tokens.length >= 2 && _currencySuffixTokens.contains(tokens.last))) {
    return SemanticType.currency;
  }
  final Object? unitVal = siblings?['unit'];
  if (unitVal is String &&
      unitVal.trim().isNotEmpty &&
      key.toLowerCase() != 'unit') {
    return SemanticType.quantity;
  }
  if (tokens.length >= 2 && _keyUnitSuffixes.contains(tokens.last)) {
    return SemanticType.quantity;
  }
  if (value is int) {
    return _matchKeyHint(tokens, _countKeyHints) != null
        ? SemanticType.count
        : SemanticType.integer;
  }
  return SemanticType.number;
}

SemanticType? _detectStateFromString(String text, List<String> tokens) {
  if (_hexColorRe.hasMatch(text) ||
      _cssColorRe.hasMatch(text) ||
      (_matchKeyHint(tokens, _colorKeyHints) != null && text.length <= 24)) {
    return SemanticType.color;
  }
  final String normalized = text.trim().toLowerCase();
  if (_statusValues.contains(normalized) ||
      (_matchKeyHint(tokens, _statusKeyHints) != null &&
          text.length <= 32 &&
          !normalized.contains(' '))) {
    return SemanticType.status;
  }
  final String? enumHint = _matchKeyHint(tokens, _enumKeyHints);
  if (_currencyCodes.contains(text.toUpperCase()) &&
      (enumHint == 'currency' || text == text.toUpperCase())) {
    return SemanticType.enumValue;
  }
  if (enumHint != null && text.length <= 24 && !text.contains('\n')) {
    return SemanticType.enumValue;
  }
  return null;
}

bool _looksLikeSql(String text) =>
    text.split('\n').any((String line) => _sqlClauseRe.hasMatch(line.trim()));

bool _isIdentifierText(String text, List<String> tokens) {
  if (_uuidRe.hasMatch(text) || _hexHashRe.hasMatch(text)) return true;
  if (tokens.isEmpty || text.trim().contains(' ') || text.length > 64) {
    return false;
  }
  return _matchKeyHint(tokens, _identifierKeyHints) != null ||
      (tokens.length >= 2 && tokens.last == 'id');
}

bool _isLongText(String text, List<String> tokens) {
  final int wordCount = text.split(RegExp(r'\s+')).length;
  if (wordCount >= 15 || text.length >= 120) return true;
  final longHint = _matchKeyHint(tokens, _longTextKeyHints) != null;
  return longHint && (wordCount >= 3 || text.length >= 20);
}

SemanticType _detectText(String text, List<String> tokens) {
  if (_matchKeyHint(tokens, _codeKeyHints) != null ||
      _codeSyntaxRe.hasMatch(text) ||
      _looksLikeSql(text)) {
    return SemanticType.code;
  }
  if (_matchKeyHint(tokens, _markdownKeyHints) != null ||
      _markdownSyntaxRe.hasMatch(text)) {
    return SemanticType.markdown;
  }
  if (_isLongText(text, tokens)) return SemanticType.longText;
  if (_isIdentifierText(text, tokens)) return SemanticType.identifier;
  if (_matchKeyHint(tokens, _nameKeyHints) != null && text.length <= 80) {
    return SemanticType.name;
  }
  if (_matchKeyHint(tokens, _titleKeyHints) != null && text.length <= 140) {
    return SemanticType.title;
  }
  return SemanticType.string;
}

SemanticType? _classifyContainer(Object? value) {
  if (value == null) return SemanticType.empty;
  if (value is Map) {
    return value.isNotEmpty ? SemanticType.object : SemanticType.empty;
  }
  if (value is List) {
    return value.isNotEmpty ? SemanticType.array : SemanticType.empty;
  }
  return null;
}

/// Classifies a scalar or container value into a [SemanticType].
@experimental
SemanticType classifyScalar(
  Object? value, {
  String key = '',
  Map<String, Object?>? siblings,
}) {
  final SemanticType? container = _classifyContainer(value);
  if (container != null) return container;
  if (value is bool) return SemanticType.boolean;
  final List<String> tokens = splitKeyTokens(key);
  if (value is num) {
    return _detectDurationFromNumber(value, tokens) ??
        _detectQuantityFromNumber(value, key, tokens, siblings);
  }
  if (value is String) {
    final String stripped = value.trim();
    if (stripped.isEmpty) return SemanticType.empty;
    return _detectUrlOrMedia(stripped, tokens) ??
        _detectTimeFromString(stripped, tokens) ??
        _detectEmailOrPhone(stripped, tokens) ??
        _detectQuantityFromString(stripped, tokens) ??
        _detectStateFromString(stripped, tokens) ??
        _detectText(stripped, tokens);
  }
  return SemanticType.string;
}

bool _isEmptyArrayEntry(Object? val) =>
    val == null ||
    (val is String && val.trim().isEmpty) ||
    _classifyContainer(val) == SemanticType.empty;

SemanticType _refineStringColumnType(
  List<(Object, Map<String, Object?>?)> nonEmpty,
  SemanticType firstType,
  String key,
) {
  final List<String> normalized = [
    for (final (Object v, _) in nonEmpty) (v as String).trim().toLowerCase(),
  ];
  if (normalized.every(_statusValues.contains)) return SemanticType.status;
  final Set<String> distinct = normalized.toSet();
  if (distinct.isNotEmpty &&
      distinct.length <= 12 &&
      distinct.length * 2 <= normalized.length) {
    return SemanticType.enumValue;
  }
  if (firstType == SemanticType.status &&
      _matchKeyHint(splitKeyTokens(key), _statusKeyHints) == null) {
    return SemanticType.string;
  }
  return firstType;
}

/// Classifies a column of values across array elements into a [SemanticType].
@experimental
SemanticType classifyArrayField(
  List<Object?> values, {
  String key = '',
  List<Map<String, Object?>>? siblingsPerItem,
}) {
  final nonEmpty = <(Object, Map<String, Object?>?)>[];
  for (var i = 0; i < values.length; i++) {
    final Object? val = values[i];
    if (_isEmptyArrayEntry(val)) continue;
    final Map<String, Object?>? sib =
        siblingsPerItem != null && i < siblingsPerItem.length
        ? siblingsPerItem[i]
        : null;
    nonEmpty.add((val!, sib));
  }
  if (nonEmpty.isEmpty) return SemanticType.empty;

  final (Object firstVal, Map<String, Object?>? firstSib) = nonEmpty.first;
  final SemanticType firstType = classifyScalar(
    firstVal,
    key: key,
    siblings: firstSib,
  );
  const Set<SemanticType> stringLike = {
    SemanticType.string,
    SemanticType.status,
    SemanticType.enumValue,
  };
  if (stringLike.contains(firstType) &&
      nonEmpty.every(((Object, Map<String, Object?>?) e) => e.$1 is String)) {
    return _refineStringColumnType(nonEmpty, firstType, key);
  }
  if (firstType == SemanticType.integer &&
      nonEmpty.any(((Object, Map<String, Object?>?) e) => e.$1 is double)) {
    return SemanticType.number;
  }
  return firstType;
}

/// Protocol for classifying payload values into semantic type strings.
@experimental
abstract interface class PointerTypeClassifier {
  String classifyScalarValue(
    Object? value, {
    String key = '',
    Map<String, Object?>? siblings,
  });

  String classifyArrayFieldValues(
    List<Object?> values, {
    String key = '',
    List<Map<String, Object?>>? siblingsPerItem,
  });
}

/// Default English-heuristic [PointerTypeClassifier] implementation.
@experimental
final class BasicEnglishTypeClassifier implements PointerTypeClassifier {
  const BasicEnglishTypeClassifier();

  @override
  String classifyScalarValue(
    Object? value, {
    String key = '',
    Map<String, Object?>? siblings,
  }) => classifyScalar(value, key: key, siblings: siblings).wireValue;

  @override
  String classifyArrayFieldValues(
    List<Object?> values, {
    String key = '',
    List<Map<String, Object?>>? siblingsPerItem,
  }) => classifyArrayField(
    values,
    key: key,
    siblingsPerItem: siblingsPerItem,
  ).wireValue;
}
