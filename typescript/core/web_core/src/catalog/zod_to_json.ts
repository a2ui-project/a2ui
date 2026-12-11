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

/**
 * @fileoverview Closure-Compiler-safe Zod-to-JSON-Schema converter.
 *
 * Third-party `zod-to-json-schema` constructs JSON Schema objects with unquoted
 * property keys (`{type, properties, required, ...}`), which Closure Compiler
 * `ADVANCED` mode renames. This internal converter reads Zod `_def` fields via
 * consistent dot notation (so Closure renames them alongside Zod) and emits
 * JSON Schema objects with quoted keys so every keyword survives minification.
 */

import type {z} from 'zod';

import {isExclusiveUnionGuard} from './exclusive_union.js';

type JsonObject = Record<string, unknown>;

interface ZodCheckLike {
  readonly kind: string;
  readonly regex?: RegExp;
  readonly value?: unknown;
  readonly inclusive?: boolean;
}

interface ZodDefLike {
  readonly typeName?: string;
  readonly description?: string;
  readonly innerType?: z.ZodTypeAny;
  readonly schema?: z.ZodTypeAny;
  readonly type?: z.ZodTypeAny;
  readonly values?: readonly unknown[] | Record<string, string | number>;
  readonly value?: unknown;
  readonly minLength?: {value: number} | null;
  readonly maxLength?: {value: number} | null;
  readonly exactLength?: {value: number} | null;
  readonly options?: Iterable<z.ZodTypeAny>;
  readonly valueType?: z.ZodTypeAny;
  readonly getter?: () => z.ZodTypeAny;
  readonly unknownKeys?: string;
  readonly catchall?: z.ZodTypeAny;
  readonly defaultValue?: () => unknown;
  readonly checks?: readonly ZodCheckLike[];
  readonly left?: z.ZodTypeAny;
  readonly right?: z.ZodTypeAny;
  readonly in?: z.ZodTypeAny;
  readonly out?: z.ZodTypeAny;
  readonly items?: readonly z.ZodTypeAny[];
  readonly rest?: z.ZodTypeAny | null;
  readonly shape?: () => Record<string, z.ZodTypeAny>;
}

const STRING_FORMATS: Readonly<Record<string, string>> = {
  'email': 'email',
  'url': 'uri',
  'uuid': 'uuid',
  'datetime': 'date-time',
  'date': 'date',
  'time': 'time',
};

function defOf(schema: z.ZodTypeAny): ZodDefLike {
  return schema._def as ZodDefLike;
}

function isSimplePrimitiveType(schema: JsonObject): string | undefined {
  const keys = Object.keys(schema);
  if (keys.length === 1 && keys[0] === 'type' && typeof schema['type'] === 'string') {
    return schema['type'];
  }
  return undefined;
}

function convertUnionBranches(
  options: Iterable<z.ZodTypeAny>,
  seen: Set<object>,
  keyword: 'anyOf' | 'oneOf',
): JsonObject {
  const branches = [...options].map(opt => convertNode(opt, seen, false));
  if (keyword === 'anyOf' && branches.length > 0) {
    const primTypes: string[] = [];
    let allSimple = true;
    for (const branch of branches) {
      const prim = isSimplePrimitiveType(branch);
      if (prim === undefined) {
        allSimple = false;
        break;
      }
      if (!primTypes.includes(prim)) primTypes.push(prim);
    }
    if (allSimple) {
      return {'type': primTypes.length === 1 ? primTypes[0] : primTypes};
    }
  }
  return {[keyword]: branches};
}

function convertString(def: ZodDefLike): JsonObject {
  const result: JsonObject = {'type': 'string'};
  for (const check of def.checks ?? []) {
    if (check.kind === 'regex' && check.regex) result['pattern'] = check.regex.source;
    else if (check.kind === 'min') result['minLength'] = check.value;
    else if (check.kind === 'max') result['maxLength'] = check.value;
    else if (check.kind === 'length') {
      result['minLength'] = check.value;
      result['maxLength'] = check.value;
    } else if (check.kind in STRING_FORMATS) {
      result['format'] = STRING_FORMATS[check.kind];
    }
  }
  return result;
}

function convertNumber(def: ZodDefLike): JsonObject {
  const checks = def.checks ?? [];
  const result: JsonObject = {
    'type': checks.some(check => check.kind === 'int') ? 'integer' : 'number',
  };
  for (const check of checks) {
    if (check.kind === 'min') {
      result[check.inclusive ? 'minimum' : 'exclusiveMinimum'] = check.value;
    } else if (check.kind === 'max') {
      result[check.inclusive ? 'maximum' : 'exclusiveMaximum'] = check.value;
    } else if (check.kind === 'multipleOf') {
      result['multipleOf'] = check.value;
    }
  }
  return result;
}

function convertObject(schema: z.ZodTypeAny, def: ZodDefLike, seen: Set<object>): JsonObject {
  const shapeObj = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
  const properties: JsonObject = {};
  const required: string[] = [];
  for (const [key, propSchema] of Object.entries(shapeObj)) {
    properties[key] = convertNode(propSchema, seen, true);
    if (!propSchema.isOptional()) {
      required.push(key);
    }
  }
  const result: JsonObject = {
    'type': 'object',
    'properties': properties,
  };
  if (required.length > 0) {
    result['required'] = required;
  }
  const catchall = def.catchall;
  if (catchall && defOf(catchall).typeName !== 'ZodNever') {
    result['additionalProperties'] = convertNode(catchall, seen, false);
  } else if (def.unknownKeys === 'passthrough') {
    result['additionalProperties'] = true;
  } else {
    result['additionalProperties'] = false;
  }
  return result;
}

function convertNode(schema: z.ZodTypeAny, seen: Set<object>, isObjectProp: boolean): JsonObject {
  const def = defOf(schema);
  if (seen.has(def)) {
    return {};
  }
  seen.add(def);
  try {
    const outerDesc = def.description;
    let result: JsonObject;

    switch (def.typeName) {
      case 'ZodOptional': {
        const inner = convertNode(def.innerType!, seen, isObjectProp);
        result = isObjectProp ? inner : {'anyOf': [{'not': {}}, inner]};
        break;
      }
      case 'ZodDefault': {
        const inner = convertNode(def.innerType!, seen, isObjectProp);
        result = {...inner, 'default': def.defaultValue!()};
        break;
      }
      case 'ZodCatch':
      case 'ZodReadonly':
        result = convertNode(def.innerType!, seen, isObjectProp);
        break;
      case 'ZodEffects':
        result = convertNode(def.schema!, seen, isObjectProp);
        break;
      case 'ZodBranded':
        result = convertNode(def.type!, seen, isObjectProp);
        break;
      case 'ZodNullable': {
        const inner = convertNode(def.innerType!, seen, false);
        const prim = isSimplePrimitiveType(inner);
        result =
          prim !== undefined ? {'type': [prim, 'null']} : {'anyOf': [inner, {'type': 'null'}]};
        break;
      }
      case 'ZodObject':
        result = convertObject(schema, def, seen);
        break;
      case 'ZodString':
        result = convertString(def);
        break;
      case 'ZodNumber':
        result = convertNumber(def);
        break;
      case 'ZodBoolean':
        result = {'type': 'boolean'};
        break;
      case 'ZodNull':
        result = {'type': 'null'};
        break;
      case 'ZodEnum':
        result = {'type': 'string', 'enum': [...(def.values as readonly unknown[])]};
        break;
      case 'ZodNativeEnum': {
        const enumObj = def.values as Record<string, string | number>;
        const enumValues = Object.keys(enumObj)
          .filter(k => typeof enumObj[enumObj[k] as string] !== 'number')
          .map(k => enumObj[k]);
        const types = new Set(enumValues.map(v => typeof v));
        result =
          types.size === 1 ? {'type': [...types][0], 'enum': enumValues} : {'enum': enumValues};
        break;
      }
      case 'ZodLiteral': {
        const val = def.value;
        if (val === null) {
          result = {'type': 'null'};
        } else if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          result = {'type': typeof val, 'const': val};
        } else {
          result = {'const': val};
        }
        break;
      }
      case 'ZodAny':
      case 'ZodUnknown':
        result = {};
        break;
      case 'ZodNever':
      case 'ZodUndefined':
      case 'ZodVoid':
        result = {'not': {}};
        break;
      case 'ZodArray': {
        result = {
          'type': 'array',
          'items': convertNode(def.type!, seen, false),
        };
        if (def.exactLength) {
          result['minItems'] = def.exactLength.value;
          result['maxItems'] = def.exactLength.value;
        } else {
          if (def.minLength) result['minItems'] = def.minLength.value;
          if (def.maxLength) result['maxItems'] = def.maxLength.value;
        }
        break;
      }
      case 'ZodTuple': {
        const items = (def.items ?? []).map(item => convertNode(item, seen, false));
        result = {
          'type': 'array',
          'minItems': items.length,
          'items': items,
        };
        if (def.rest) {
          result['additionalItems'] = convertNode(def.rest, seen, false);
        } else {
          result['maxItems'] = items.length;
        }
        break;
      }
      case 'ZodUnion':
      case 'ZodDiscriminatedUnion':
        result = convertUnionBranches(def.options!, seen, 'anyOf');
        break;
      case 'ZodPipeline': {
        if (def.in && def.out && isExclusiveUnionGuard(def.in._def)) {
          const outDef = defOf(def.out);
          result = convertUnionBranches(outDef.options!, seen, 'oneOf');
        } else {
          const inSchema = def.in ? convertNode(def.in, seen, false) : {};
          const outSchema = def.out ? convertNode(def.out, seen, false) : {};
          result = {'allOf': [inSchema, outSchema]};
        }
        break;
      }
      case 'ZodIntersection': {
        const left = convertNode(def.left!, seen, false);
        const right = convertNode(def.right!, seen, false);
        const closedObject =
          left['type'] === 'object' &&
          left['additionalProperties'] === false &&
          right['type'] === 'object' &&
          right['additionalProperties'] === false;
        if (closedObject) {
          delete left['additionalProperties'];
          delete right['additionalProperties'];
          result = {'allOf': [left, right], 'unevaluatedProperties': false};
        } else {
          result = {'allOf': [left, right]};
        }
        break;
      }
      case 'ZodRecord':
        result = {
          'type': 'object',
          'additionalProperties': convertNode(def.valueType!, seen, false),
        };
        break;
      case 'ZodLazy':
        result = convertNode(def.getter!(), seen, isObjectProp);
        break;
      case 'ZodDate':
        result = {'type': 'string', 'format': 'date-time'};
        break;
      default:
        result = {};
        break;
    }

    if (typeof outerDesc === 'string') {
      result['description'] = outerDesc;
    }
    return result;
  } finally {
    seen.delete(def);
  }
}

/**
 * Converts a Zod schema to a JSON Schema object using quoted keys so it is
 * safe under Closure Compiler `ADVANCED` optimizations.
 */
export function zodSchemaToJsonSchema(schema: z.ZodTypeAny): JsonObject {
  return convertNode(schema, new Set(), false);
}
