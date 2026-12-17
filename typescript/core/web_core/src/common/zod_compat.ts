/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * The single place where web_core reads zod internals or branches on the zod
 * major version.
 *
 * web_core builds every schema it owns with `zod/v4`. Catalogs, however, are
 * authored by host applications that may use zod 3 or zod 4; web_core only
 * reads those schemas (introspection, `safeParse`, JSON Schema, issues) and
 * never composes them with its own `z`. Every such read goes through this
 * module, which names node kinds with the zod 4 lowercase vocabulary
 * (`'object'`, `'array'`, `'union'`, `'pipe'`, ...) for both majors.
 *
 * Not re-exported from any index: only the type aliases are public (through
 * `@a2ui/web_core/catalog`).
 */

import type * as z3 from 'zod/v3';
import type * as z4 from 'zod/v4';
import {toJSONSchema} from 'zod/v4/core';
import {zodToJsonSchema} from 'zod-to-json-schema';

/** A classic (non-mini) zod schema of either major. */
export type AnyZodSchema = z3.ZodTypeAny | z4.ZodType;

/** The output type of a zod 3 or zod 4 schema. */
export type InferAny<S> = S extends z4.ZodType
  ? z4.infer<S>
  : S extends z3.ZodTypeAny
    ? z3.infer<S>
    : never;

/** A validation issue in the zod 4 shape, whichever major produced it. */
export type NormalizedIssue = z4.core.$ZodIssue;

/** The result of {@link safeParseAny}. The error is only guaranteed to carry `issues`. */
export type SafeParseResultAny =
  | {readonly success: true; readonly data: unknown}
  | {readonly success: false; readonly error: {readonly issues: readonly unknown[]}};

/** The layout shared by zod 3 `_def` and zod 4 `_zod.def` objects that this module reads. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Def = Record<string, any>;

/** Whether `s` is a zod 4 schema. */
export function isZod4(s: AnyZodSchema): s is z4.ZodType {
  return typeof s === 'object' && s !== null && '_zod' in s;
}

/** Whether `value` looks like a classic zod 3 or zod 4 schema. */
export function isAnyZodSchema(value: unknown): value is AnyZodSchema {
  if (typeof value !== 'object' || value === null) return false;
  if ('_zod' in value) return true;
  const def = (value as {_def?: Def})._def;
  return (
    typeof def === 'object' &&
    def !== null &&
    typeof def['typeName'] === 'string' &&
    typeof (value as {safeParse?: unknown}).safeParse === 'function'
  );
}

function defOf(s: AnyZodSchema): Def {
  return isZod4(s) ? (s._zod.def as unknown as Def) : (s as unknown as {_def: Def})._def;
}

/** Returns the def object of a schema (`_zod.def` in zod 4, `_def` in zod 3). */
export function zodMetaOf(s: AnyZodSchema): Def {
  return defOf(s);
}

const V3_KIND_OVERRIDES: Readonly<Record<string, string>> = {
  ZodEffects: 'pipe',
  ZodPipeline: 'pipe',
  ZodNativeEnum: 'enum',
  ZodDiscriminatedUnion: 'union',
  ZodBranded: 'branded',
};

/**
 * Returns the node kind as a lowercase zod 4 name for both majors. Throws for
 * anything that is not a recognisable zod node; `path` only improves the message.
 */
export function zodKindOf(s: AnyZodSchema, path = '(root)'): string {
  if (typeof s === 'object' && s !== null) {
    if (isZod4(s)) {
      const type = (s._zod.def as unknown as Def)['type'];
      // `prefault` is zod 4's `default` that parses the value (as zod 3's does),
      // and reads and unwraps like one.
      if (type === 'prefault') return 'default';
      if (typeof type === 'string' && type) return type;
    } else {
      const typeName = ((s as unknown as {_def?: Def})._def ?? {})['typeName'];
      if (typeof typeName === 'string' && typeName.startsWith('Zod')) {
        return V3_KIND_OVERRIDES[typeName] ?? typeName[3].toLowerCase() + typeName.slice(4);
      }
    }
  }
  throw new Error(`a2ui: unrecognised zod schema node at ${path}`);
}

/** The declared shape of an object schema. */
export function zodObjectShapeOf(s: AnyZodSchema): Record<string, AnyZodSchema> {
  const shape = defOf(s)['shape'];
  return ((typeof shape === 'function' ? shape() : shape) ?? {}) as Record<string, AnyZodSchema>;
}

/** How an object schema treats keys it does not declare. */
export function zodObjectCatchallMode(s: AnyZodSchema): 'strict' | 'passthrough' | 'strip' {
  const def = defOf(s);
  if (isZod4(s)) {
    const catchall = def['catchall'] as AnyZodSchema | undefined;
    if (!catchall) return 'strip';
    return zodKindOf(catchall) === 'never' ? 'strict' : 'passthrough';
  }
  const catchall = def['catchall'] as AnyZodSchema | undefined;
  if (catchall && zodKindOf(catchall) !== 'never') return 'passthrough';
  return (def['unknownKeys'] as 'strict' | 'passthrough' | 'strip' | undefined) ?? 'strip';
}

/** The element schema of an array schema. */
export function zodArrayElementOf(s: AnyZodSchema): AnyZodSchema {
  const def = defOf(s);
  return (isZod4(s) ? def['element'] : def['type']) as AnyZodSchema;
}

/** The wrapped schema of an optional, nullable, default, catch or readonly node. */
export function zodInnerTypeOf(s: AnyZodSchema): AnyZodSchema {
  return defOf(s)['innerType'] as AnyZodSchema;
}

/** The options of a union (including discriminated unions in zod 3). */
export function zodUnionOptionsOf(s: AnyZodSchema): readonly AnyZodSchema[] {
  const def = defOf(s);
  if (!isZod4(s) && def['optionsMap'] instanceof Map) {
    return [...(def['optionsMap'] as Map<unknown, AnyZodSchema>).values()];
  }
  return Array.from(def['options'] as Iterable<AnyZodSchema>);
}

/** The input side of a pipe (zod 3 `ZodEffects` and `ZodPipeline` included). */
export function zodPipeInOf(s: AnyZodSchema): AnyZodSchema {
  const def = defOf(s);
  if (isZod4(s)) return def['in'] as AnyZodSchema;
  return (def['typeName'] === 'ZodEffects' ? def['schema'] : def['in']) as AnyZodSchema;
}

/** The output side of a zod 4 pipe (the transform of `.transform()`); `undefined` for zod 3. */
export function zodPipeOutOf(s: AnyZodSchema): AnyZodSchema | undefined {
  return isZod4(s) ? (defOf(s)['out'] as AnyZodSchema) : undefined;
}

/**
 * The refinement checks attached to a zod 4 schema (what `.refine()` and
 * `.superRefine()` add), to re-attach with `.check(...)` on a rebuilt schema.
 * Empty for zod 3, whose refinements are wrapper nodes.
 */
export function zodChecksOf(s: AnyZodSchema): readonly unknown[] {
  if (!isZod4(s)) return [];
  return (defOf(s)['checks'] as readonly unknown[] | undefined) ?? [];
}

/** The target of a lazy schema. */
export function zodLazyTargetOf(s: AnyZodSchema): AnyZodSchema {
  return (defOf(s)['getter'] as () => AnyZodSchema)();
}

/** The getter of a lazy schema, for cycle detection by identity. */
export function zodLazyGetterOf(s: AnyZodSchema): () => AnyZodSchema {
  return defOf(s)['getter'] as () => AnyZodSchema;
}

/** The `[left, right]` operands of an intersection schema. */
export function zodIntersectionOf(s: AnyZodSchema): readonly [AnyZodSchema, AnyZodSchema] {
  const def = defOf(s);
  return [def['left'] as AnyZodSchema, def['right'] as AnyZodSchema];
}

/**
 * The catchall schema of an object schema, or `undefined` when unknown keys are
 * stripped or rejected (a `never` catchall). A zod 4 `.passthrough()` object has
 * an `unknown` catchall.
 */
export function zodObjectCatchallOf(s: AnyZodSchema): AnyZodSchema | undefined {
  const catchall = defOf(s)['catchall'] as AnyZodSchema | undefined;
  return catchall && zodKindOf(catchall) !== 'never' ? catchall : undefined;
}

/**
 * How a `pipe` node (zod 3 `ZodEffects` / `ZodPipeline`, zod 4 pipe) behaves.
 *
 * - `effects`: a single-input wrapper (`transform`, `preprocess`, or a zod 3
 *   refinement): `inner` is the schema that validates the value that matters.
 * - `pipeline`: `in` is parsed first and its output is then parsed by `out`.
 */
export type ZodPipeShape =
  | {
      readonly kind: 'effects';
      readonly effect: 'transform' | 'preprocess' | 'refinement';
      readonly inner: AnyZodSchema;
    }
  | {readonly kind: 'pipeline'; readonly in: AnyZodSchema; readonly out: AnyZodSchema};

/** Classifies a `pipe` node; see {@link ZodPipeShape}. */
export function zodPipeShapeOf(s: AnyZodSchema): ZodPipeShape {
  const def = defOf(s);
  if (!isZod4(s)) {
    if (def['typeName'] === 'ZodPipeline') {
      return {kind: 'pipeline', in: def['in'] as AnyZodSchema, out: def['out'] as AnyZodSchema};
    }
    const effect = (def['effect'] as {type?: string} | undefined)?.type;
    return {
      kind: 'effects',
      effect: effect === 'transform' || effect === 'preprocess' ? effect : 'refinement',
      inner: def['schema'] as AnyZodSchema,
    };
  }
  const input = def['in'] as AnyZodSchema;
  const output = def['out'] as AnyZodSchema;
  // zod 4 models `.transform(fn)` as pipe(schema, transform) and
  // `z.preprocess(fn, schema)` as pipe(transform, schema).
  if (zodKindOf(output) === 'transform') {
    return {kind: 'effects', effect: 'transform', inner: input};
  }
  if (zodKindOf(input) === 'transform') {
    return {kind: 'effects', effect: 'preprocess', inner: output};
  }
  return {kind: 'pipeline', in: input, out: output};
}

/** The allowed values of an enum schema. */
export function zodEnumValuesOf(s: AnyZodSchema): unknown[] {
  const def = defOf(s);
  if (isZod4(s)) return Object.values(def['entries'] as Record<string, unknown>);
  const values = def['values'];
  return Array.isArray(values) ? values : Object.values(values as Record<string, unknown>);
}

/** The value of a literal schema. */
export function zodLiteralValueOf(s: AnyZodSchema): unknown {
  const def = defOf(s);
  return isZod4(s) ? (def['values'] as unknown[])[0] : def['value'];
}

/** The default of a default schema, as a value. */
export function zodDefaultValueOf(s: AnyZodSchema): unknown {
  const value = defOf(s)['defaultValue'];
  // zod 3 stores a thunk; zod 4 exposes the value (older 4.x builds, a thunk).
  return typeof value === 'function' ? (value as () => unknown)() : value;
}

/** The value schema of a record schema. */
export function zodRecordValueOf(s: AnyZodSchema): AnyZodSchema {
  return defOf(s)['valueType'] as AnyZodSchema;
}

/** The discriminator key of a discriminated union, or `undefined` for a plain union. */
export function zodUnionDiscriminatorOf(s: AnyZodSchema): string | undefined {
  const d = defOf(s)['discriminator'];
  return typeof d === 'string' ? d : undefined;
}

/**
 * The option of a discriminated union whose discriminator property accepts `value`, or
 * `undefined` when none does (or the union is not discriminated).
 */
export function zodUnionOptionForDiscriminator(
  s: AnyZodSchema,
  value: unknown,
): AnyZodSchema | undefined {
  const key = zodUnionDiscriminatorOf(s);
  if (key === undefined) return undefined;
  return zodUnionOptionsOf(s).find(opt => {
    if (zodKindOf(opt) !== 'object') return false;
    const prop = zodObjectShapeOf(opt)[key];
    if (!prop) return false;
    const kind = zodKindOf(prop);
    if (kind === 'literal') return zodLiteralValueOf(prop) === value;
    if (kind === 'enum') return zodEnumValuesOf(prop).includes(value);
    return false;
  });
}

/** What a string schema's checks declare, by the JSON Schema keyword they map to. */
export interface ZodStringConstraints {
  minLength?: number;
  maxLength?: number;
  /** The source of the last `regex` check. */
  pattern?: string;
  /** The last named format check: `email`, `url`, `uuid`, `datetime`, `date` or `time`. */
  format?: string;
}

/** What a number schema's checks declare. */
export interface ZodNumberConstraints {
  integer: boolean;
  minimum?: {value: number; inclusive: boolean};
  maximum?: {value: number; inclusive: boolean};
}

const STRING_FORMAT_NAMES = new Set(['email', 'url', 'uuid', 'datetime', 'date', 'time']);
const INTEGER_FORMATS = new Set(['safeint', 'int32', 'uint32']);

/** The check definitions of a schema, in the zod 4 shape of `_zod.def` or zod 3's plain objects. */
function checkDefsOf(s: AnyZodSchema): Def[] {
  const checks = (defOf(s)['checks'] as unknown[] | undefined) ?? [];
  return checks.map(check =>
    isZod4(s) ? ((check as {_zod: {def: Def}})._zod.def as Def) : (check as Def),
  );
}

/** The length, pattern and format checks of a string schema. */
export function zodStringConstraintsOf(s: AnyZodSchema): ZodStringConstraints {
  const result: ZodStringConstraints = {};
  const own = defOf(s);
  const defs = checkDefsOf(s);
  if (isZod4(s) && own['check'] === 'string_format') defs.unshift(own);
  for (const check of defs) {
    if (isZod4(s)) {
      if (check['check'] === 'min_length') result.minLength = check['minimum'] as number;
      else if (check['check'] === 'max_length') result.maxLength = check['maximum'] as number;
      else if (check['check'] === 'string_format') {
        const format = check['format'] as string;
        if (format === 'regex') result.pattern = (check['pattern'] as RegExp).source;
        else if (STRING_FORMAT_NAMES.has(format)) result.format = format;
      }
    } else if (check['kind'] === 'regex') result.pattern = (check['regex'] as RegExp).source;
    else if (check['kind'] === 'min') result.minLength = check['value'] as number;
    else if (check['kind'] === 'max') result.maxLength = check['value'] as number;
    else if (STRING_FORMAT_NAMES.has(check['kind'] as string)) {
      result.format = check['kind'] as string;
    }
  }
  return result;
}

/** The integer and range checks of a number schema; a later bound replaces an earlier one. */
export function zodNumberConstraintsOf(s: AnyZodSchema): ZodNumberConstraints {
  const result: ZodNumberConstraints = {integer: false};
  const own = defOf(s);
  const defs = checkDefsOf(s);
  if (isZod4(s) && own['check'] === 'number_format') defs.unshift(own);
  for (const check of defs) {
    if (isZod4(s)) {
      if (check['check'] === 'number_format' && INTEGER_FORMATS.has(check['format'] as string)) {
        result.integer = true;
      } else if (check['check'] === 'greater_than') {
        result.minimum = {value: check['value'] as number, inclusive: Boolean(check['inclusive'])};
      } else if (check['check'] === 'less_than') {
        result.maximum = {value: check['value'] as number, inclusive: Boolean(check['inclusive'])};
      }
    } else if (check['kind'] === 'int') {
      result.integer = true;
    } else if (check['kind'] === 'min') {
      result.minimum = {value: check['value'] as number, inclusive: Boolean(check['inclusive'])};
    } else if (check['kind'] === 'max') {
      result.maximum = {value: check['value'] as number, inclusive: Boolean(check['inclusive'])};
    }
  }
  return result;
}

/** The `.min()` / `.max()` item counts of an array schema. */
export function zodArrayLengthsOf(s: AnyZodSchema): {min?: number; max?: number} {
  const result: {min?: number; max?: number} = {};
  if (isZod4(s)) {
    for (const check of checkDefsOf(s)) {
      if (check['check'] === 'min_length') result.min = check['minimum'] as number;
      else if (check['check'] === 'max_length') result.max = check['maximum'] as number;
    }
    return result;
  }
  const def = defOf(s);
  const min = def['minLength'] as {value: number} | null | undefined;
  const max = def['maxLength'] as {value: number} | null | undefined;
  if (min) result.min = min.value;
  if (max) result.max = max.value;
  return result;
}

/** The description attached with `.describe()`. */
export function zodDescriptionOf(s: AnyZodSchema): string | undefined {
  return (s as {description?: string}).description;
}

const WRAPPER_KINDS = new Set([
  'optional',
  'nullable',
  'nonoptional',
  'default',
  'prefault',
  'catch',
  'readonly',
  'success',
]);

/**
 * Peels one wrapper layer: optional, nullable, default, catch, readonly,
 * branded -> inner; pipe -> input; lazy -> target. Returns `undefined` for
 * every other node.
 */
export function unwrapZodSchemaOnce(s: AnyZodSchema, path = '(root)'): AnyZodSchema | undefined {
  const kind = zodKindOf(s, path);
  if (WRAPPER_KINDS.has(kind)) return zodInnerTypeOf(s);
  switch (kind) {
    case 'pipe':
      return zodPipeInOf(s);
    case 'lazy':
      return zodLazyTargetOf(s);
    case 'branded':
      return defOf(s)['type'] as AnyZodSchema;
    default:
      return undefined;
  }
}

/**
 * Calls `s.safeParse(data)`. Classic schemas of both majors have it; zod 4
 * mini schemas do not and are not supported.
 */
export function safeParseAny(s: AnyZodSchema, data: unknown): SafeParseResultAny {
  if (isZod4(s) && typeof (s as {safeParse?: unknown}).safeParse !== 'function') {
    throw new Error('a2ui: zod mini schemas are not supported; use classic zod');
  }
  return (s as {safeParse(data: unknown): SafeParseResultAny}).safeParse(data);
}

type RawIssue = {readonly code?: string; readonly [key: string]: unknown};

function normalizeIssue(issue: RawIssue): NormalizedIssue {
  switch (issue.code) {
    case 'invalid_union': {
      const unionErrors = issue['unionErrors'] as Array<{issues: RawIssue[]}> | undefined;
      if (!unionErrors) {
        // zod 4 reports a branch's issue paths relative to the union; normalized
        // branch issues carry absolute paths, as zod 3's always did.
        const errors = issue['errors'] as RawIssue[][] | undefined;
        const parent = (issue['path'] as PropertyKey[] | undefined) ?? [];
        if (!errors) return issue as unknown as NormalizedIssue;
        return {
          ...issue,
          errors: errors.map(branch =>
            branch.map(nested =>
              normalizeIssue({
                ...nested,
                path: [...parent, ...((nested['path'] as PropertyKey[] | undefined) ?? [])],
              }),
            ),
          ),
        } as unknown as NormalizedIssue;
      }
      const {unionErrors: _dropped, ...rest} = issue;
      return {
        ...rest,
        errors: unionErrors.map(e => e.issues.map(normalizeIssue)),
      } as unknown as NormalizedIssue;
    }
    case 'invalid_union_discriminator': {
      const {options: _options, ...rest} = issue;
      return {
        ...rest,
        code: 'invalid_union',
        errors: [],
        note: 'No matching discriminator',
      } as unknown as NormalizedIssue;
    }
    case 'invalid_enum_value': {
      const {options, ...rest} = issue;
      return {...rest, code: 'invalid_value', values: options} as unknown as NormalizedIssue;
    }
    case 'invalid_literal': {
      const {expected, ...rest} = issue;
      return {...rest, code: 'invalid_value', values: [expected]} as unknown as NormalizedIssue;
    }
    case 'invalid_string': {
      const {validation, ...rest} = issue;
      return {
        ...rest,
        code: 'invalid_format',
        format: typeof validation === 'string' ? validation : 'regex',
      } as unknown as NormalizedIssue;
    }
    default:
      return issue as unknown as NormalizedIssue;
  }
}

/** The issues of a zod 3 or zod 4 error, in the zod 4 issue shape. */
export function issuesOf(error: {readonly issues: readonly unknown[]}): NormalizedIssue[] {
  return error.issues.map(issue => normalizeIssue(issue as RawIssue));
}

/** Override hook for {@link toJsonSchemaAny}; applies to zod 4 schemas only. */
export type JsonSchemaOverride = (ctx: {
  readonly zodSchema: z4.core.$ZodType;
  jsonSchema: Record<string, unknown>;
  readonly path: (string | number)[];
}) => void;

/**
 * Converts a schema of either major to a JSON Schema object.
 *
 * zod 4 schemas produce draft 2020-12 (the top-level `$schema` is dropped); zod 3
 * schemas go through `zod-to-json-schema` exactly as before the zod 4 port.
 */
export function toJsonSchemaAny(
  s: AnyZodSchema,
  override?: JsonSchemaOverride,
): Record<string, unknown> {
  if (isZod4(s)) {
    const json = toJSONSchema(s as z4.core.$ZodType, {
      target: 'draft-2020-12',
      io: 'input',
      unrepresentable: 'any',
      reused: 'inline',
      cycles: 'ref',
      override: ctx => {
        // zod 4.0 leaves a prefault's value in `_prefault`; later versions set `default`.
        const json = ctx.jsonSchema;
        if ('_prefault' in json) {
          json['default'] ??= json['_prefault'];
          delete json['_prefault'];
        }
        override?.(ctx);
      },
    }) as Record<string, unknown>;
    delete json['$schema'];
    return json;
  }
  return zodToJsonSchema(s as z3.ZodTypeAny, {
    target: 'jsonSchema2019-09',
    $refStrategy: 'none',
  }) as Record<string, unknown>;
}
