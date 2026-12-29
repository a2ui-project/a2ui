/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/** Maximum allowed pattern length in Unicode code points. */
export const MAX_REGEX_PATTERN_CODE_POINTS = 256;

/** Maximum allowed input value length in Unicode code points. */
export const MAX_REGEX_VALUE_CODE_POINTS = 4096;

/** Closed inclusive Unicode scalar range `[start, end]`. */
export interface CodePointRange {
  readonly start: number;
  readonly end: number;
}

/** Zero-width anchor kinds supported by the A2UI regex dialect. */
export type AnchorKind = 'start' | 'end' | 'wordBoundary' | 'notWordBoundary';

/** Abstract syntax tree node for the A2UI portable regex subset. */
export type RegexNode =
  | {readonly kind: 'empty'}
  | {readonly kind: 'charSet'; readonly ranges: readonly CodePointRange[]}
  | {readonly kind: 'group'; readonly capturing: boolean; readonly child: RegexNode}
  | {readonly kind: 'lookahead'; readonly negated: boolean; readonly child: RegexNode}
  | {readonly kind: 'anchor'; readonly anchor: AnchorKind}
  | {readonly kind: 'concat'; readonly items: readonly RegexNode[]}
  | {readonly kind: 'alt'; readonly branches: readonly RegexNode[]}
  | {
      readonly kind: 'repeat';
      readonly child: RegexNode;
      readonly min: number;
      readonly max: number | null;
      readonly lazy: boolean;
    };

/** Rejection tokens produced by the A2UI regex subset parser and safety guard. */
export type RegexRejection =
  | 'UNSUPPORTED_SYNTAX'
  | 'PATTERN_TOO_LONG'
  | 'NESTED_QUANTIFIER'
  | 'OVERLAPPING_ALTERNATION'
  | 'ADJACENT_OVERLAP';

/** Result of parsing and checking an A2UI regex pattern. */
export type RegexAnalysisResult =
  | {readonly ok: true; readonly tree: RegexNode}
  | {
      readonly ok: false;
      readonly reason: RegexRejection;
      readonly detail: string;
    };

/** Error raised when a pattern fails A2UI regex subset parsing. */
export class RegexSyntaxError extends Error {
  readonly unsupported: boolean;

  constructor(message: string, unsupported = false) {
    super(message);
    this.name = 'RegexSyntaxError';
    this.unsupported = unsupported;
  }
}

const SURROGATE_RANGE: CodePointRange = {start: 0xd800, end: 0xdfff};
const MAX_CODE_POINT = 0x10ffff;
const MAX_QUANTIFIER_BOUND = 65535;
/** Maximum allowed repetition count on a zero-width body (e.g. `(?:){N}`). */
const MAX_ZERO_WIDTH_REPEAT = 16;
/** Literal/anchor run length charged as a single unit before scaling with `prefixBacktrack`. */
const UNIT_LITERAL_RUN_CHUNK = 16;
/** Maximum variable span (`max - min`) allowed on a bounded repeat adjacent to an overlapping unbounded repeat. */
const MAX_ADJACENT_BOUNDED_SPAN = 64;
/** Maximum cumulative bounded-only backtracking choice factor (catches e.g. `a?` repeated 13+ times). */
const MAX_BOUNDED_CHOICES = MAX_REGEX_VALUE_CODE_POINTS;
/**
 * Bounded-choice multiplier charged when a backtracking unbounded quantifier precedes downstream
 * bounded repeats (prevents e.g. `^.*(?:a|aa){12}z$` from taking ~250–350ms on max-length input
 * while still allowing `^.*(?:foo|bar|baz){1,5}$` and `^.*foo.*bar$`).
 */
const UNBOUNDED_BOUNDED_CHOICE_FACTOR = 16;
/**
 * Maximum worst-case backtracking work budget across unanchored start offsets, unbounded
 * quantifiers, bounded repeats, and lookaheads (`4 * N^2`, allowing single-quadratic patterns such
 * as email/URL validators while rejecting cubic and `N^2 * k` blowups).
 */
const MAX_BACKTRACK_WORK = 4 * MAX_REGEX_VALUE_CODE_POINTS * MAX_REGEX_VALUE_CODE_POINTS;

const DIGIT_RANGES: readonly CodePointRange[] = [{start: 0x30, end: 0x39}];
const WORD_RANGES: readonly CodePointRange[] = [
  {start: 0x30, end: 0x39},
  {start: 0x41, end: 0x5a},
  {start: 0x5f, end: 0x5f},
  {start: 0x61, end: 0x7a},
];
const SPACE_RANGES: readonly CodePointRange[] = [
  {start: 0x09, end: 0x0d},
  {start: 0x20, end: 0x20},
  {start: 0xa0, end: 0xa0},
  {start: 0x1680, end: 0x1680},
  {start: 0x2000, end: 0x200a},
  {start: 0x2028, end: 0x2029},
  {start: 0x202f, end: 0x202f},
  {start: 0x205f, end: 0x205f},
  {start: 0x3000, end: 0x3000},
  {start: 0xfeff, end: 0xfeff},
];
const LINE_TERMINATOR_RANGES: readonly CodePointRange[] = [
  {start: 0x0a, end: 0x0a},
  {start: 0x0d, end: 0x0d},
  {start: 0x2028, end: 0x2029},
];

const SYNTAX_CHARS = new Set<number>([
  0x5e, // ^
  0x24, // $
  0x5c, // \
  0x2e, // .
  0x2a, // *
  0x2b, // +
  0x3f, // ?
  0x28, // (
  0x29, // )
  0x5b, // [
  0x5d, // ]
  0x7b, // {
  0x7d, // }
  0x7c, // |
  0x2f, // /
]);

const CONTROL_ESCAPES = new Map<number, number>([
  [0x74, 0x09], // \t
  [0x6e, 0x0a], // \n
  [0x76, 0x0b], // \v
  [0x66, 0x0c], // \f
  [0x72, 0x0d], // \r
]);

function excludeSurrogates(r: CodePointRange): CodePointRange[] {
  if (r.start > r.end) return [];
  if (r.end < SURROGATE_RANGE.start || r.start > SURROGATE_RANGE.end) return [r];
  const out: CodePointRange[] = [];
  if (r.start < SURROGATE_RANGE.start) {
    out.push({start: r.start, end: SURROGATE_RANGE.start - 1});
  }
  if (r.end > SURROGATE_RANGE.end) {
    out.push({start: SURROGATE_RANGE.end + 1, end: r.end});
  }
  return out;
}

/** Normalizes, sorts, merges, and strips UTF-16 surrogates from code-point intervals. */
export function normalizeRanges(ranges: readonly CodePointRange[]): readonly CodePointRange[] {
  const split = ranges.flatMap(excludeSurrogates);
  if (split.length <= 1) return split;
  split.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: CodePointRange[] = [split[0]];
  for (let i = 1; i < split.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = split[i];
    if (curr.start <= prev.end + 1) {
      merged[merged.length - 1] = {start: prev.start, end: Math.max(prev.end, curr.end)};
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/** Computes the complement of `ranges` over all Unicode scalar values (`U+0000..U+10FFFF` excluding surrogates). */
export function complementRanges(ranges: readonly CodePointRange[]): readonly CodePointRange[] {
  const excluded = normalizeRanges([...ranges, SURROGATE_RANGE]);
  const result: CodePointRange[] = [];
  let cursor = 0;
  for (const r of excluded) {
    if (r.start > cursor) {
      result.push({start: cursor, end: r.start - 1});
    }
    cursor = r.end + 1;
  }
  if (cursor <= MAX_CODE_POINT) {
    result.push({start: cursor, end: MAX_CODE_POINT});
  }
  return result.flatMap(excludeSurrogates);
}

const NOT_DIGIT_RANGES = complementRanges(DIGIT_RANGES);
const NOT_WORD_RANGES = complementRanges(WORD_RANGES);
const NOT_SPACE_RANGES = complementRanges(SPACE_RANGES);
const DOT_RANGES = complementRanges(LINE_TERMINATOR_RANGES);

const CLASS_ESCAPES = new Map<number, readonly CodePointRange[]>([
  [0x64, DIGIT_RANGES], // \d
  [0x44, NOT_DIGIT_RANGES], // \D
  [0x77, WORD_RANGES], // \w
  [0x57, NOT_WORD_RANGES], // \W
  [0x73, SPACE_RANGES], // \s
  [0x53, NOT_SPACE_RANGES], // \S
]);

/** Returns true if two normalized `CodePointRange` arrays share at least one code point. */
export function rangesOverlap(a: readonly CodePointRange[], b: readonly CodePointRange[]): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i].end < b[j].start) {
      i++;
    } else if (b[j].end < a[i].start) {
      j++;
    } else {
      return true;
    }
  }
  return false;
}

/** Counts Unicode code points in `input`. */
export function countCodePoints(input: string): number {
  let count = 0;
  for (let i = 0; i < input.length; i++) {
    const cu = input.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < input.length) {
      const low = input.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

function toCodePoints(pattern: string): number[] {
  const cps: number[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const cu = pattern.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const low = i + 1 < pattern.length ? pattern.charCodeAt(i + 1) : 0;
      if (low < 0xdc00 || low > 0xdfff) {
        throw new RegexSyntaxError('Lone high surrogate in pattern', true);
      }
      cps.push(0x10000 + ((cu - 0xd800) << 10) + (low - 0xdc00));
      i++;
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      throw new RegexSyntaxError('Lone low surrogate in pattern', true);
    } else {
      cps.push(cu);
    }
  }
  return cps;
}

class Scanner {
  private pos = 0;
  lookaheadDepth = 0;
  constructor(private readonly cps: readonly number[]) {}

  eof(): boolean {
    return this.pos >= this.cps.length;
  }

  peek(offset = 0): number | undefined {
    return this.cps[this.pos + offset];
  }

  next(): number {
    if (this.pos >= this.cps.length) {
      throw new RegexSyntaxError('Unexpected end of pattern', false);
    }
    return this.cps[this.pos++];
  }

  eat(cp: number): boolean {
    if (this.cps[this.pos] === cp) {
      this.pos++;
      return true;
    }
    return false;
  }
}

function isAsciiDigit(cp: number | undefined): cp is number {
  return cp !== undefined && cp >= 0x30 && cp <= 0x39;
}

function hexValue(cp: number | undefined): number {
  if (cp === undefined) return -1;
  if (cp >= 0x30 && cp <= 0x39) return cp - 0x30;
  if (cp >= 0x41 && cp <= 0x46) return cp - 0x41 + 10;
  if (cp >= 0x61 && cp <= 0x66) return cp - 0x61 + 10;
  return -1;
}

function parseFixedHex(s: Scanner, digits: number): number {
  let value = 0;
  for (let i = 0; i < digits; i++) {
    const hv = hexValue(s.peek());
    if (hv < 0) {
      throw new RegexSyntaxError('Invalid hexadecimal escape', false);
    }
    s.next();
    value = (value << 4) | hv;
  }
  return value;
}

function parseUnicodeEscape(s: Scanner): number {
  if (!s.eat(0x7b)) {
    const cp = parseFixedHex(s, 4);
    if (cp >= SURROGATE_RANGE.start && cp <= SURROGATE_RANGE.end) {
      throw new RegexSyntaxError('Surrogate code point escape is not supported', true);
    }
    return cp;
  }
  let value = 0;
  let count = 0;
  while (!s.eof() && s.peek() !== 0x7d) {
    const hv = hexValue(s.peek());
    if (hv < 0) {
      throw new RegexSyntaxError('Invalid braced Unicode escape', false);
    }
    s.next();
    value = value * 16 + hv;
    count++;
    if (value > MAX_CODE_POINT) {
      throw new RegexSyntaxError('Unicode escape exceeds U+10FFFF', false);
    }
  }
  if (count === 0 || !s.eat(0x7d)) {
    throw new RegexSyntaxError('Malformed braced Unicode escape', false);
  }
  if (value >= SURROGATE_RANGE.start && value <= SURROGATE_RANGE.end) {
    throw new RegexSyntaxError('Surrogate code point escape is not supported', true);
  }
  return value;
}

type EscapeResult =
  | {readonly kind: 'single'; readonly cp: number}
  | {readonly kind: 'ranges'; readonly ranges: readonly CodePointRange[]}
  | {readonly kind: 'anchor'; readonly anchor: AnchorKind};

function parseNumericOrHexEscape(s: Scanner, cp: number): number | null {
  if (cp === 0x30) {
    if (isAsciiDigit(s.peek())) {
      throw new RegexSyntaxError('Octal escape is not supported', true);
    }
    return 0x00;
  }
  if (cp >= 0x31 && cp <= 0x39) {
    throw new RegexSyntaxError('Backreference or octal escape is not supported', true);
  }
  if (cp === 0x78) return parseFixedHex(s, 2);
  if (cp === 0x75) return parseUnicodeEscape(s);
  return null;
}

function parseEscape(s: Scanner, inClass: boolean): EscapeResult {
  if (s.eof()) {
    throw new RegexSyntaxError('Trailing backslash in pattern', false);
  }
  const cp = s.next();
  if (cp === 0x62) {
    return inClass ? {kind: 'single', cp: 0x08} : {kind: 'anchor', anchor: 'wordBoundary'};
  }
  if (cp === 0x42) {
    if (inClass) {
      throw new RegexSyntaxError('\\B is not supported inside a character class', true);
    }
    return {kind: 'anchor', anchor: 'notWordBoundary'};
  }
  const classRanges = CLASS_ESCAPES.get(cp);
  if (classRanges !== undefined) return {kind: 'ranges', ranges: classRanges};
  const controlCp = CONTROL_ESCAPES.get(cp);
  if (controlCp !== undefined) return {kind: 'single', cp: controlCp};
  const numOrHex = parseNumericOrHexEscape(s, cp);
  if (numOrHex !== null) return {kind: 'single', cp: numOrHex};
  if (SYNTAX_CHARS.has(cp) || (inClass && cp === 0x2d)) return {kind: 'single', cp};
  throw new RegexSyntaxError('Unsupported escape sequence', true);
}

function parseClassAtom(s: Scanner): {
  readonly single?: number;
  readonly ranges: readonly CodePointRange[];
} {
  const cp = s.peek();
  if (cp === 0x5c) {
    s.next();
    const esc = parseEscape(s, true);
    if (esc.kind === 'single') {
      return {single: esc.cp, ranges: [{start: esc.cp, end: esc.cp}]};
    }
    if (esc.kind === 'ranges') {
      return {ranges: esc.ranges};
    }
    throw new RegexSyntaxError('Assertions are not valid in a character class', true);
  }
  if (cp === 0x5b) {
    throw new RegexSyntaxError('Nested character class is not supported', true);
  }
  if (cp === 0x26 && s.peek(1) === 0x26) {
    throw new RegexSyntaxError('Character class intersection is not supported', true);
  }
  const lit = s.next();
  return {single: lit, ranges: [{start: lit, end: lit}]};
}

function parseClassItem(s: Scanner): readonly CodePointRange[] {
  const firstAtom = parseClassAtom(s);
  if (s.peek() !== 0x2d || s.peek(1) === 0x5d) {
    return firstAtom.ranges;
  }
  s.next();
  if (s.peek() === 0x2d) {
    throw new RegexSyntaxError('Character class subtraction is not supported', true);
  }
  const secondAtom = parseClassAtom(s);
  if (firstAtom.single === undefined || secondAtom.single === undefined) {
    throw new RegexSyntaxError('Character class escape cannot form a range', false);
  }
  if (firstAtom.single > secondAtom.single) {
    throw new RegexSyntaxError('Character class range out of order', false);
  }
  return [{start: firstAtom.single, end: secondAtom.single}];
}

function parseClass(s: Scanner): RegexNode {
  const negated = s.eat(0x5e);
  const ranges: CodePointRange[] = [];
  while (!s.eof() && s.peek() !== 0x5d) {
    ranges.push(...parseClassItem(s));
  }
  if (!s.eat(0x5d)) {
    throw new RegexSyntaxError('Unclosed character class', false);
  }
  if (ranges.length === 0) {
    throw new RegexSyntaxError('Empty character class', false);
  }
  const normalized = normalizeRanges(ranges);
  return {
    kind: 'charSet',
    ranges: negated ? complementRanges(normalized) : normalized,
  };
}

function parseDecimalInt(s: Scanner): number | null {
  if (!isAsciiDigit(s.peek())) return null;
  let value = 0;
  while (isAsciiDigit(s.peek())) {
    value = value * 10 + (s.next() - 0x30);
  }
  return value;
}

function parseBracedBounds(s: Scanner): {min: number; max: number | null} {
  const min = parseDecimalInt(s);
  if (min === null) {
    throw new RegexSyntaxError('Malformed brace quantifier', true);
  }
  if (min > MAX_QUANTIFIER_BOUND) {
    throw new RegexSyntaxError(
      `Quantifier lower bound ${min} exceeds ${MAX_QUANTIFIER_BOUND}`,
      false,
    );
  }
  if (s.eat(0x7d)) {
    return {min, max: min};
  }
  if (!s.eat(0x2c)) {
    throw new RegexSyntaxError('Malformed brace quantifier', true);
  }
  if (s.eat(0x7d)) {
    return {min, max: null};
  }
  const max = parseDecimalInt(s);
  if (max === null || !s.eat(0x7d)) {
    throw new RegexSyntaxError('Malformed brace quantifier', true);
  }
  if (max > MAX_QUANTIFIER_BOUND) {
    throw new RegexSyntaxError(
      `Quantifier upper bound ${max} exceeds ${MAX_QUANTIFIER_BOUND}`,
      false,
    );
  }
  if (max < min) {
    throw new RegexSyntaxError('Quantifier minimum exceeds maximum', false);
  }
  return {min, max};
}

function isQuantifierStart(cp: number | undefined): boolean {
  return cp === 0x2a || cp === 0x2b || cp === 0x3f || cp === 0x7b;
}

function parseQuantifier(s: Scanner, child: RegexNode): RegexNode {
  const q = s.next();
  let min = 0;
  let max: number | null = null;
  if (q === 0x2a) {
    min = 0;
    max = null;
  } else if (q === 0x2b) {
    min = 1;
    max = null;
  } else if (q === 0x3f) {
    min = 0;
    max = 1;
  } else {
    const bounds = parseBracedBounds(s);
    min = bounds.min;
    max = bounds.max;
  }
  const lazy = s.eat(0x3f);
  if (isQuantifierStart(s.peek())) {
    throw new RegexSyntaxError('Possessive or chained quantifiers are not supported', true);
  }
  return {kind: 'repeat', child, min, max, lazy};
}

function parseGroup(s: Scanner): RegexNode {
  if (!s.eat(0x3f)) {
    const body = parseDisjunction(s);
    if (!s.eat(0x29)) {
      throw new RegexSyntaxError('Unclosed group', false);
    }
    return {kind: 'group', capturing: true, child: body};
  }
  const modifier = s.peek();
  if (modifier !== 0x3a && modifier !== 0x3d && modifier !== 0x21) {
    throw new RegexSyntaxError('Unsupported group extension', true);
  }
  if (modifier === 0x3a) {
    s.next();
    const body = parseDisjunction(s);
    if (!s.eat(0x29)) {
      throw new RegexSyntaxError('Unclosed group', false);
    }
    return {kind: 'group', capturing: false, child: body};
  }
  if (s.lookaheadDepth > 0) {
    throw new RegexSyntaxError('Nested lookahead is not supported', true);
  }
  s.next();
  s.lookaheadDepth++;
  let body: RegexNode;
  try {
    body = parseDisjunction(s);
  } finally {
    s.lookaheadDepth--;
  }
  if (!s.eat(0x29)) {
    throw new RegexSyntaxError('Unclosed group', false);
  }
  return {kind: 'lookahead', negated: modifier === 0x21, child: body};
}

function parseAtom(s: Scanner): RegexNode {
  const cp = s.next();
  if (cp === 0x5e) return {kind: 'anchor', anchor: 'start'};
  if (cp === 0x24) return {kind: 'anchor', anchor: 'end'};
  if (cp === 0x2e) return {kind: 'charSet', ranges: DOT_RANGES};
  if (cp === 0x5b) return parseClass(s);
  if (cp === 0x28) return parseGroup(s);
  if (cp === 0x5c) {
    const esc = parseEscape(s, false);
    if (esc.kind === 'anchor') return {kind: 'anchor', anchor: esc.anchor};
    if (esc.kind === 'ranges') return {kind: 'charSet', ranges: esc.ranges};
    return {kind: 'charSet', ranges: [{start: esc.cp, end: esc.cp}]};
  }
  if (cp === 0x7b || cp === 0x7d || cp === 0x5d) {
    throw new RegexSyntaxError('Unescaped brace or bracket is not supported', true);
  }
  if (cp === 0x2a || cp === 0x2b || cp === 0x3f) {
    throw new RegexSyntaxError('Nothing to repeat', false);
  }
  return {kind: 'charSet', ranges: [{start: cp, end: cp}]};
}

function parseTerm(s: Scanner): RegexNode {
  const atom = parseAtom(s);
  if (!isQuantifierStart(s.peek())) {
    return atom;
  }
  if (atom.kind === 'anchor' || atom.kind === 'lookahead') {
    throw new RegexSyntaxError('Quantifier on an assertion is not supported', true);
  }
  return parseQuantifier(s, atom);
}

function parseAlternative(s: Scanner): RegexNode {
  const items: RegexNode[] = [];
  while (!s.eof() && s.peek() !== 0x7c && s.peek() !== 0x29) {
    items.push(parseTerm(s));
  }
  if (items.length === 0) return {kind: 'empty'};
  if (items.length === 1) return items[0];
  return {kind: 'concat', items};
}

function parseDisjunction(s: Scanner): RegexNode {
  const branches: RegexNode[] = [parseAlternative(s)];
  while (s.eat(0x7c)) {
    branches.push(parseAlternative(s));
  }
  if (branches.length === 1) return branches[0];
  return {kind: 'alt', branches};
}

/** Parses an A2UI regex pattern into a `RegexNode` AST or throws `RegexSyntaxError`. */
export function parseRegexSubset(pattern: string): RegexNode {
  const s = new Scanner(toCodePoints(pattern));
  const tree = parseDisjunction(s);
  if (!s.eof()) {
    throw new RegexSyntaxError('Unmatched closing parenthesis', false);
  }
  return tree;
}

/** Strips outer `group` wrappers from `node`. */
export function unwrap(node: RegexNode): RegexNode {
  let curr = node;
  while (curr.kind === 'group') {
    curr = curr.child;
  }
  return curr;
}

/** Returns true if `node` can match the empty string (`""`). */
export function nullable(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'anchor':
    case 'lookahead':
      return true;
    case 'charSet':
      return false;
    case 'group':
      return nullable(node.child);
    case 'repeat':
      return node.min === 0 || nullable(node.child);
    case 'concat':
      return node.items.every(nullable);
    case 'alt':
      return node.branches.some(nullable);
  }
}

/** Returns the normalized set of code points that can start a non-empty match of `node`. */
export function first(node: RegexNode): readonly CodePointRange[] {
  switch (node.kind) {
    case 'empty':
    case 'anchor':
    case 'lookahead':
      return [];
    case 'charSet':
      return node.ranges;
    case 'group':
      return first(node.child);
    case 'repeat':
      return node.max === 0 ? [] : first(node.child);
    case 'alt':
      return normalizeRanges(node.branches.flatMap(first));
    case 'concat': {
      const acc: CodePointRange[] = [];
      for (const item of node.items) {
        acc.push(...first(item));
        if (!nullable(item)) break;
      }
      return normalizeRanges(acc);
    }
  }
}

/** Returns the normalized set of code points that can end a non-empty match of `node`. */
function last(node: RegexNode): readonly CodePointRange[] {
  switch (node.kind) {
    case 'empty':
    case 'anchor':
    case 'lookahead':
      return [];
    case 'charSet':
      return node.ranges;
    case 'group':
      return last(node.child);
    case 'repeat':
      return node.max === 0 ? [] : last(node.child);
    case 'alt':
      return normalizeRanges(node.branches.flatMap(last));
    case 'concat': {
      const acc: CodePointRange[] = [];
      for (let i = node.items.length - 1; i >= 0; i--) {
        acc.push(...last(node.items[i]));
        if (!nullable(node.items[i])) break;
      }
      return normalizeRanges(acc);
    }
  }
}

/** Returns the normalized union of all character sets consumed in `node` outside lookaheads. */
export function chars(node: RegexNode): readonly CodePointRange[] {
  switch (node.kind) {
    case 'empty':
    case 'anchor':
    case 'lookahead':
      return [];
    case 'charSet':
      return node.ranges;
    case 'group':
      return chars(node.child);
    case 'repeat':
      return node.max === 0 ? [] : chars(node.child);
    case 'concat':
      return normalizeRanges(node.items.flatMap(chars));
    case 'alt':
      return normalizeRanges(node.branches.flatMap(chars));
  }
}

/** Returns true if `node` or any descendant contains a quantifier with `max === null`. */
export function hasUnbounded(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'lookahead':
      return hasUnbounded(node.child);
    case 'repeat':
      return node.max === null || hasUnbounded(node.child);
    case 'concat':
      return node.items.some(hasUnbounded);
    case 'alt':
      return node.branches.some(hasUnbounded);
  }
}

function satAdd(a: number, b: number, limit: number): number {
  const sum = a + b;
  return sum > limit ? limit + 1 : sum;
}

function satMul(a: number, b: number, limit: number): number {
  if (a === 0 || b === 0) return 0;
  if (a > limit || b > limit) {
    return limit + 1;
  }
  const prod = a * b;
  return prod > limit ? limit + 1 : prod;
}

function satPow(base: number, exp: number, limit: number): number {
  if (base <= 1 || exp <= 0) return 1;
  let result = 1;
  let factor = base;
  let power = exp;
  while (power > 0) {
    if ((power & 1) !== 0) {
      result = satMul(result, factor, limit);
      if (result > limit) return result;
    }
    power >>>= 1;
    if (power > 0) {
      factor = satMul(factor, factor, limit);
    }
  }
  return result;
}

function hasNestedLookahead(node: RegexNode, insideLookahead: boolean): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'repeat':
      return hasNestedLookahead(node.child, insideLookahead);
    case 'lookahead':
      if (insideLookahead) return true;
      return hasNestedLookahead(node.child, true);
    case 'concat':
      return node.items.some(item => hasNestedLookahead(item, insideLookahead));
    case 'alt':
      return node.branches.some(branch => hasNestedLookahead(branch, insideLookahead));
  }
}

/** Returns true if `node` can execute a lookahead before consuming any non-nullable character. */
function hasLeadingLookahead(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'lookahead':
      return true;
    case 'group':
      return hasLeadingLookahead(node.child);
    case 'repeat':
      return node.max !== 0 && hasLeadingLookahead(node.child);
    case 'alt':
      return node.branches.some(hasLeadingLookahead);
    case 'concat': {
      for (const item of node.items) {
        if (hasLeadingLookahead(item)) return true;
        if (!nullable(item)) break;
      }
      return false;
    }
  }
}

/**
 * Returns true if every match path of `node` begins with a start-of-string anchor (`^`) before
 * any character match, quantifier, or lookahead (so `RegExp.prototype.test` does not retry across
 * every starting offset in the input).
 */
function hasStartAnchor(node: RegexNode): boolean {
  switch (node.kind) {
    case 'anchor':
      return node.anchor === 'start';
    case 'empty':
    case 'charSet':
    case 'lookahead':
      return false;
    case 'group':
      return hasStartAnchor(node.child);
    case 'repeat':
      return node.min > 0 && hasStartAnchor(node.child);
    case 'alt':
      return node.branches.every(hasStartAnchor);
    case 'concat': {
      for (const item of node.items) {
        if (item.kind === 'empty') continue;
        return hasStartAnchor(item);
      }
      return false;
    }
  }
}

function hasNestedQuantifier(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'lookahead':
      return hasNestedQuantifier(node.child);
    case 'repeat': {
      if (node.max !== null && node.max <= 1) {
        return hasNestedQuantifier(node.child);
      }
      if (hasUnbounded(node.child)) {
        return true;
      }
      const inner = unwrap(node.child);
      const innerFirst = first(inner);
      // A repeated nullable body that can consume characters (e.g. `(a?){1000}` or `(a?)+`)
      // lets the matcher partition characters across iterations exponentially.
      if (nullable(inner) && innerFirst.length > 0) {
        return true;
      }
      if (innerFirst.length === 0 && (node.max === null || node.max > MAX_ZERO_WIDTH_REPEAT)) {
        return true;
      }
      return hasNestedQuantifier(node.child);
    }
    case 'concat':
      return node.items.some(hasNestedQuantifier);
    case 'alt':
      return node.branches.some(hasNestedQuantifier);
  }
}

function branchesOverlap(branches: readonly RegexNode[]): boolean {
  const firstSets = branches.map(b => first(unwrap(b)));
  for (let i = 0; i < firstSets.length; i++) {
    for (let j = i + 1; j < firstSets.length; j++) {
      if (rangesOverlap(firstSets[i], firstSets[j])) return true;
    }
  }
  return false;
}

/**
 * Returns true if an overlapping alternation sits inside an unbounded repeat, or inside a bounded
 * repeat whose cumulative branch factor exceeds `MAX_BOUNDED_CHOICES`. Short bounded prefix-sharing
 * alternations (such as `(?:foo|bar|baz){1,5}`) stay accepted.
 */
function hasOverlappingAlternation(node: RegexNode, repeatMultiplier: number): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'lookahead':
      return hasOverlappingAlternation(node.child, repeatMultiplier);
    case 'repeat': {
      if (node.max === 0) return false;
      const nextMultiplier =
        node.max === null
          ? Number.POSITIVE_INFINITY
          : satMul(repeatMultiplier, node.max, MAX_BOUNDED_CHOICES);
      return hasOverlappingAlternation(node.child, nextMultiplier);
    }
    case 'concat':
      return node.items.some(item => hasOverlappingAlternation(item, repeatMultiplier));
    case 'alt': {
      if (branchesOverlap(node.branches)) {
        if (!Number.isFinite(repeatMultiplier)) {
          return true;
        }
        if (
          repeatMultiplier > 1 &&
          satPow(node.branches.length, repeatMultiplier, MAX_BOUNDED_CHOICES) > MAX_BOUNDED_CHOICES
        ) {
          return true;
        }
      }
      return node.branches.some(branch => hasOverlappingAlternation(branch, repeatMultiplier));
    }
  }
}

function containsOverlappingAlt(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'lookahead':
    case 'repeat':
      return containsOverlappingAlt(node.child);
    case 'concat':
      return node.items.some(containsOverlappingAlt);
    case 'alt':
      return branchesOverlap(node.branches) || node.branches.some(containsOverlappingAlt);
  }
}

type SingleQuantifierRejection = 'OVERLAPPING_ALTERNATION' | 'NESTED_QUANTIFIER';

interface WorkEstimate {
  /** Worst-case steps spent evaluating `node` once from a given starting position. */
  readonly work: number;
  /** Distinct ending positions / backtracking retries `node` can feed into what follows it. */
  readonly backtrack: number;
  /** Bounded-only backtracking choice factor, saturated at `MAX_BOUNDED_CHOICES + 1`. */
  readonly boundedChoices: number;
  /**
   * True if a repeating quantifier (`max === null` or `max > 1`) amplifies backtracking choices
   * inside its body beyond the safe budget (e.g. `(a{1,2})+` or `(a{1,2}){30}`).
   */
  readonly ambiguousRepeat: boolean;
  /**
   * Rejection reason when a single repeating quantifier's own choice/span budget overflows (e.g.
   * `^(?:a|ab){11,12}a$`), preserving accurate single-quantifier rejection tokens.
   */
  readonly singleQuantifierOverflow: SingleQuantifierRejection | null;
  /**
   * Exact step count for deterministic unit subexpressions (literals, anchors, empties, and
   * deterministic groups/concats/disjoint alternations of them), or `null` otherwise.
   */
  readonly unitSteps: number | null;
}

/**
 * Estimates worst-case backtracking work and downstream retry multiplicity for `node` given
 * `follow` (code points that may immediately follow `node`) and `followHasLookahead` (whether a
 * lookahead can run before a non-nullable character after `node`).
 */
function analyzeWork(
  node: RegexNode,
  follow: readonly CodePointRange[],
  followHasLookahead: boolean,
): WorkEstimate {
  const n = MAX_REGEX_VALUE_CODE_POINTS;
  switch (node.kind) {
    case 'empty':
    case 'anchor':
    case 'charSet':
      return {
        work: 1,
        backtrack: 1,
        boundedChoices: 1,
        ambiguousRepeat: false,
        singleQuantifierOverflow: null,
        unitSteps: 1,
      };
    case 'group':
      return analyzeWork(node.child, follow, followHasLookahead);
    case 'lookahead': {
      const inner = analyzeWork(node.child, [], false);
      return {
        work: inner.work,
        backtrack: 1,
        // Lookaheads are atomic and never backtrack into subsequent siblings, so only propagate an
        // internal budget overflow rather than multiplying across independent lookaheads.
        boundedChoices: inner.boundedChoices > MAX_BOUNDED_CHOICES ? MAX_BOUNDED_CHOICES + 1 : 1,
        ambiguousRepeat: inner.ambiguousRepeat,
        singleQuantifierOverflow: inner.singleQuantifierOverflow,
        unitSteps: null,
      };
    }
    case 'alt': {
      const estimates = node.branches.map(b => analyzeWork(b, follow, followHasLookahead));
      let nullableCount = 0;
      for (const b of node.branches) {
        if (nullable(b)) nullableCount++;
      }
      const ambiguousRepeat = estimates.some(e => e.ambiguousRepeat);
      const singleQuantifierOverflow =
        estimates.find(e => e.singleQuantifierOverflow !== null)?.singleQuantifierOverflow ?? null;
      const ambiguous =
        branchesOverlap(node.branches) ||
        nullableCount > 1 ||
        (nullableCount > 0 && (rangesOverlap(first(node), follow) || followHasLookahead));
      if (ambiguous) {
        let work = 0;
        let backtrack = 0;
        let boundedChoices = 0;
        for (const est of estimates) {
          work = satAdd(work, est.work, MAX_BACKTRACK_WORK);
          backtrack = satAdd(backtrack, est.backtrack, MAX_BACKTRACK_WORK);
          boundedChoices = satAdd(boundedChoices, est.boundedChoices, MAX_BOUNDED_CHOICES);
        }
        return {
          work,
          backtrack,
          boundedChoices,
          ambiguousRepeat,
          singleQuantifierOverflow,
          unitSteps: null,
        };
      }
      let work = 1;
      let backtrack = 1;
      let boundedChoices = 1;
      let allUnit = true;
      let totalUnitSteps = 0;
      for (const est of estimates) {
        if (est.work > work) work = est.work;
        if (est.backtrack > backtrack) backtrack = est.backtrack;
        if (est.boundedChoices > boundedChoices) boundedChoices = est.boundedChoices;
        if (est.unitSteps === null) {
          allUnit = false;
        } else {
          totalUnitSteps += est.unitSteps;
        }
      }
      return {
        work,
        backtrack,
        boundedChoices,
        ambiguousRepeat,
        singleQuantifierOverflow,
        unitSteps: allUnit ? totalUnitSteps : null,
      };
    }
    case 'concat': {
      const len = node.items.length;
      const itemFollows: Array<readonly CodePointRange[]> = new Array(len);
      const itemLookaheads: boolean[] = new Array(len);
      let suffixFirst: readonly CodePointRange[] = [];
      let suffixNullable = true;
      let suffixHasLookahead = false;
      for (let i = len - 1; i >= 0; i--) {
        const item = node.items[i];
        itemFollows[i] = suffixNullable
          ? normalizeRanges([...suffixFirst, ...follow])
          : suffixFirst;
        itemLookaheads[i] = suffixHasLookahead || (suffixNullable && followHasLookahead);
        const itemLook = hasLeadingLookahead(item);
        if (nullable(item)) {
          suffixFirst = normalizeRanges([...first(item), ...suffixFirst]);
          suffixHasLookahead = itemLook || suffixHasLookahead;
        } else {
          suffixFirst = first(item);
          suffixNullable = false;
          suffixHasLookahead = itemLook;
        }
      }
      let totalWork = 0;
      let prefixBacktrack = 1;
      let boundedChoices = 1;
      let ambiguousRepeat = false;
      let singleQuantifierOverflow: SingleQuantifierRejection | null = null;
      let unitRunLen = 0;
      let allUnit = true;
      let totalUnitSteps = 0;
      const flushUnitRun = () => {
        if (unitRunLen === 0) return;
        const chunks = Math.floor(unitRunLen / UNIT_LITERAL_RUN_CHUNK);
        const runWork = chunks > 0 ? satMul(prefixBacktrack, chunks, MAX_BACKTRACK_WORK) : 1;
        totalWork = satAdd(totalWork, runWork, MAX_BACKTRACK_WORK);
        unitRunLen = 0;
      };
      for (let i = 0; i < len; i++) {
        const item = node.items[i];
        const est = analyzeWork(item, itemFollows[i], itemLookaheads[i]);
        if (est.unitSteps !== null) {
          unitRunLen += est.unitSteps;
          totalUnitSteps += est.unitSteps;
          continue;
        }
        allUnit = false;
        flushUnitRun();
        totalWork = satAdd(
          totalWork,
          satMul(prefixBacktrack, est.work, MAX_BACKTRACK_WORK),
          MAX_BACKTRACK_WORK,
        );
        prefixBacktrack = satMul(prefixBacktrack, est.backtrack, MAX_BACKTRACK_WORK);
        boundedChoices = satMul(boundedChoices, est.boundedChoices, MAX_BOUNDED_CHOICES);
        if (est.ambiguousRepeat) ambiguousRepeat = true;
        if (singleQuantifierOverflow === null && est.singleQuantifierOverflow !== null) {
          singleQuantifierOverflow = est.singleQuantifierOverflow;
        }
      }
      flushUnitRun();
      return {
        work: Math.max(1, totalWork),
        backtrack: prefixBacktrack,
        boundedChoices,
        ambiguousRepeat,
        singleQuantifierOverflow,
        unitSteps: allUnit ? totalUnitSteps : null,
      };
    }
    case 'repeat': {
      if (node.max === 0) {
        return {
          work: 1,
          backtrack: 1,
          boundedChoices: 1,
          ambiguousRepeat: false,
          singleQuantifierOverflow: null,
          unitSteps: 0,
        };
      }
      const repeatsMultiple = node.max === null || node.max > 1;
      const childFollow = repeatsMultiple
        ? normalizeRanges([...first(node.child), ...follow])
        : follow;
      const childFollowHasLookahead =
        (repeatsMultiple && hasLeadingLookahead(node.child)) || followHasLookahead;
      const childEst = analyzeWork(node.child, childFollow, childFollowHasLookahead);
      const canBacktrackToSuffix = rangesOverlap(chars(node.child), follow) || followHasLookahead;
      if (node.max === null) {
        if (childEst.backtrack > 1 || childEst.boundedChoices > 1) {
          return {
            work: MAX_BACKTRACK_WORK + 1,
            backtrack: MAX_BACKTRACK_WORK + 1,
            boundedChoices: MAX_BOUNDED_CHOICES + 1,
            ambiguousRepeat: true,
            singleQuantifierOverflow: childEst.singleQuantifierOverflow,
            unitSteps: null,
          };
        }
        return {
          work: satMul(n, childEst.work, MAX_BACKTRACK_WORK),
          backtrack: canBacktrackToSuffix ? n : 1,
          boundedChoices: canBacktrackToSuffix ? UNBOUNDED_BOUNDED_CHOICE_FACTOR : 1,
          ambiguousRepeat: childEst.ambiguousRepeat,
          singleQuantifierOverflow: childEst.singleQuantifierOverflow,
          unitSteps: null,
        };
      }
      const bodyBacktrack = satPow(childEst.backtrack, node.max, MAX_BACKTRACK_WORK);
      const bodyBounded = satPow(childEst.boundedChoices, node.max, MAX_BOUNDED_CHOICES);
      const bodyWork =
        childEst.backtrack > 1
          ? satMul(bodyBacktrack, childEst.work, MAX_BACKTRACK_WORK)
          : satMul(Math.min(node.max, n), childEst.work, MAX_BACKTRACK_WORK);
      const span = node.min < node.max ? Math.min(node.max - node.min + 1, n) : 1;
      const quantBacktrack = canBacktrackToSuffix ? span : 1;
      const backtrack = satMul(bodyBacktrack, quantBacktrack, MAX_BACKTRACK_WORK);
      const boundedChoices = satMul(bodyBounded, quantBacktrack, MAX_BOUNDED_CHOICES);
      const selfWork = Math.max(bodyWork, backtrack);
      const selfAmbiguousRepeat =
        repeatsMultiple &&
        (bodyBounded > MAX_BOUNDED_CHOICES || bodyBacktrack > MAX_BACKTRACK_WORK);
      let singleQuantifierOverflow = childEst.singleQuantifierOverflow;
      if (
        singleQuantifierOverflow === null &&
        repeatsMultiple &&
        childEst.boundedChoices <= MAX_BOUNDED_CHOICES &&
        childEst.work <= MAX_BACKTRACK_WORK &&
        (boundedChoices > MAX_BOUNDED_CHOICES || selfWork > MAX_BACKTRACK_WORK)
      ) {
        singleQuantifierOverflow = containsOverlappingAlt(node.child)
          ? 'OVERLAPPING_ALTERNATION'
          : 'NESTED_QUANTIFIER';
      }
      return {
        work: selfWork,
        backtrack,
        boundedChoices,
        ambiguousRepeat: childEst.ambiguousRepeat || selfAmbiguousRepeat,
        singleQuantifierOverflow,
        unitSteps: node.min === 1 && node.max === 1 ? childEst.unitSteps : null,
      };
    }
  }
}

type EdgeDirection = 'leading' | 'trailing';

/**
 * Returns the code points of any quantified subexpression matching `extractRepeat` that can sit at
 * the leading or trailing edge of `node` (stopping at non-nullable barriers).
 */
function edgeQuantifiedChars(
  node: RegexNode,
  direction: EdgeDirection,
  extractRepeat: (
    min: number,
    max: number | null,
    child: RegexNode,
  ) => readonly CodePointRange[] | null,
): readonly CodePointRange[] {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
    case 'lookahead':
      return [];
    case 'group':
      return edgeQuantifiedChars(node.child, direction, extractRepeat);
    case 'repeat': {
      if (node.max === 0) return [];
      const extracted = extractRepeat(node.min, node.max, node.child);
      if (extracted !== null) return extracted;
      return edgeQuantifiedChars(node.child, direction, extractRepeat);
    }
    case 'alt':
      return normalizeRanges(
        node.branches.flatMap(branch => edgeQuantifiedChars(branch, direction, extractRepeat)),
      );
    case 'concat': {
      const acc: CodePointRange[] = [];
      if (direction === 'leading') {
        for (const item of node.items) {
          acc.push(...edgeQuantifiedChars(item, direction, extractRepeat));
          if (!nullable(item)) break;
        }
      } else {
        for (let i = node.items.length - 1; i >= 0; i--) {
          acc.push(...edgeQuantifiedChars(node.items[i], direction, extractRepeat));
          if (!nullable(node.items[i])) break;
        }
      }
      return normalizeRanges(acc);
    }
  }
}

const extractUnboundedChars = (
  _min: number,
  max: number | null,
  child: RegexNode,
): readonly CodePointRange[] | null => (max === null ? chars(child) : null);

const extractLeadingLargeBoundedChars = (
  min: number,
  max: number | null,
  child: RegexNode,
): readonly CodePointRange[] | null => {
  if (max === null) return [];
  return max - min > MAX_ADJACENT_BOUNDED_SPAN ? first(child) : null;
};

const extractTrailingLargeBoundedChars = (
  min: number,
  max: number | null,
  child: RegexNode,
): readonly CodePointRange[] | null => {
  if (max === null) return [];
  return max - min > MAX_ADJACENT_BOUNDED_SPAN ? last(child) : null;
};

function concatHasAdjacentOverlap(items: readonly RegexNode[]): boolean {
  for (let i = 0; i < items.length; i++) {
    const xTrailUnbounded = edgeQuantifiedChars(items[i], 'trailing', extractUnboundedChars);
    const xTrailLargeBounded = edgeQuantifiedChars(
      items[i],
      'trailing',
      extractTrailingLargeBoundedChars,
    );
    if (xTrailUnbounded.length === 0 && xTrailLargeBounded.length === 0) continue;
    for (let j = i + 1; j < items.length; j++) {
      const yLeadUnbounded = edgeQuantifiedChars(items[j], 'leading', extractUnboundedChars);
      if (xTrailUnbounded.length > 0) {
        if (yLeadUnbounded.length > 0 && rangesOverlap(xTrailUnbounded, yLeadUnbounded)) {
          return true;
        }
        const yLeadLargeBounded = edgeQuantifiedChars(
          items[j],
          'leading',
          extractLeadingLargeBoundedChars,
        );
        if (yLeadLargeBounded.length > 0 && rangesOverlap(xTrailUnbounded, yLeadLargeBounded)) {
          return true;
        }
      }
      if (
        xTrailLargeBounded.length > 0 &&
        yLeadUnbounded.length > 0 &&
        rangesOverlap(xTrailLargeBounded, yLeadUnbounded)
      ) {
        return true;
      }
      if (!nullable(items[j])) break;
    }
  }
  return false;
}

function hasAdjacentOverlap(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'lookahead':
    case 'repeat':
      return hasAdjacentOverlap(node.child);
    case 'concat':
      return concatHasAdjacentOverlap(node.items) || node.items.some(hasAdjacentOverlap);
    case 'alt':
      return node.branches.some(hasAdjacentOverlap);
  }
}

function hasAnyQuantifier(node: RegexNode): boolean {
  switch (node.kind) {
    case 'empty':
    case 'charSet':
    case 'anchor':
      return false;
    case 'group':
    case 'lookahead':
      return hasAnyQuantifier(node.child);
    case 'repeat':
      if (node.max === 0) return false;
      if (node.min === 1 && node.max === 1) return hasAnyQuantifier(node.child);
      return true;
    case 'concat':
      return node.items.some(hasAnyQuantifier);
    case 'alt':
      return node.branches.some(hasAnyQuantifier);
  }
}

/**
 * If `node` contains a single effective top-level quantifier whose body holds an overlapping
 * alternation or inner quantifier, returns that single-quantifier rejection reason so unanchored
 * `startFactor` work overflows don't fall back to `ADJACENT_OVERLAP`.
 */
function singleQuantifierBudgetReason(node: RegexNode): SingleQuantifierRejection | null {
  let singleRepeat: Extract<RegexNode, {kind: 'repeat'}> | null = null;
  let count = 0;
  const walk = (curr: RegexNode): void => {
    if (count > 1) return;
    switch (curr.kind) {
      case 'empty':
      case 'charSet':
      case 'anchor':
        return;
      case 'group':
      case 'lookahead':
        walk(curr.child);
        return;
      case 'repeat':
        if (curr.max === 0) return;
        if (curr.min === 1 && curr.max === 1) {
          walk(curr.child);
          return;
        }
        count++;
        singleRepeat = curr;
        return;
      case 'concat':
        for (const item of curr.items) {
          walk(item);
          if (count > 1) return;
        }
        return;
      case 'alt': {
        let maxBranchCount = 0;
        let candidate: Extract<RegexNode, {kind: 'repeat'}> | null = null;
        for (const branch of curr.branches) {
          const prevCount = count;
          const prevRepeat = singleRepeat;
          count = 0;
          singleRepeat = null;
          walk(branch);
          if (count > maxBranchCount) {
            maxBranchCount = count;
            candidate = singleRepeat;
          }
          count = prevCount;
          singleRepeat = prevRepeat;
        }
        count += maxBranchCount;
        if (count === 1 && singleRepeat === null) {
          singleRepeat = candidate;
        }
        return;
      }
    }
  };
  walk(node);
  if (count !== 1 || singleRepeat === null) return null;
  const repeat: Extract<RegexNode, {kind: 'repeat'}> = singleRepeat;
  if (containsOverlappingAlt(repeat.child)) return 'OVERLAPPING_ALTERNATION';
  if (hasAnyQuantifier(repeat.child)) return 'NESTED_QUANTIFIER';
  return null;
}

/** Checks the static safety rules on a parsed `RegexNode` AST. Returns `null` if safe. */
export function checkRegexSafety(pattern: string, tree: RegexNode): RegexRejection | null {
  if (countCodePoints(pattern) > MAX_REGEX_PATTERN_CODE_POINTS) {
    return 'PATTERN_TOO_LONG';
  }
  if (hasNestedLookahead(tree, false)) {
    return 'UNSUPPORTED_SYNTAX';
  }
  if (hasNestedQuantifier(tree)) {
    return 'NESTED_QUANTIFIER';
  }
  if (hasOverlappingAlternation(tree, 1)) {
    return 'OVERLAPPING_ALTERNATION';
  }
  const rootEst = analyzeWork(tree, [], false);
  if (rootEst.ambiguousRepeat) {
    return 'NESTED_QUANTIFIER';
  }
  if (rootEst.singleQuantifierOverflow !== null) {
    return rootEst.singleQuantifierOverflow;
  }
  if (hasAdjacentOverlap(tree)) {
    return 'ADJACENT_OVERLAP';
  }
  const startFactor = hasStartAnchor(tree) ? 1 : MAX_REGEX_VALUE_CODE_POINTS;
  const totalWork = satMul(startFactor, rootEst.work, MAX_BACKTRACK_WORK);
  if (rootEst.boundedChoices > MAX_BOUNDED_CHOICES || totalWork > MAX_BACKTRACK_WORK) {
    return singleQuantifierBudgetReason(tree) ?? 'ADJACENT_OVERLAP';
  }
  return null;
}

/**
 * Parses `pattern` against the A2UI portable regex subset and evaluates the static
 * safety rules.
 */
export function analyzeRegex(pattern: string): RegexAnalysisResult {
  if (countCodePoints(pattern) > MAX_REGEX_PATTERN_CODE_POINTS) {
    return {
      ok: false,
      reason: 'PATTERN_TOO_LONG',
      detail: `Pattern exceeds maximum length of ${MAX_REGEX_PATTERN_CODE_POINTS} code points`,
    };
  }
  let tree: RegexNode;
  try {
    tree = parseRegexSubset(pattern);
  } catch (err) {
    if (err instanceof RegexSyntaxError) {
      return {
        ok: false,
        reason: 'UNSUPPORTED_SYNTAX',
        detail: err.message,
      };
    }
    throw err;
  }
  const safetyRejection = checkRegexSafety(pattern, tree);
  if (safetyRejection !== null) {
    return {
      ok: false,
      reason: safetyRejection,
      detail: `Unsafe regex pattern (${safetyRejection})`,
    };
  }
  return {ok: true, tree};
}
