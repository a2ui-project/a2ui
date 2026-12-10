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

import {
  AT_COMPONENT_MIXIN_KEYS,
  componentMixinLayout,
  splitComponentEnvelope,
  type ComponentMixinLayout,
  type ComponentMixinValue,
  type SplitComponent,
} from '../catalog/component_envelope.js';
import {getLegacySchemaAdapter} from '../catalog/legacy_schema_adapter.js';
import type {DataTypeDefinition, TypeDefinition} from '../catalog/model/catalog_model.js';
import {
  allowedReturnTypesForDefinition,
  definitionEnvelopeLayout,
  modelElementType,
  modelNarrowRecordType,
  modelPropertyType,
} from '../catalog/model/model_semantics.js';
import {
  formatValidationIssue,
  validateCatalogValue,
  validateComponentProperties,
  validateFunctionArguments,
  validateSurfaceProperties,
  type ValidationIssue,
  type ValidationOutcome,
} from '../catalog/model/model_validator.js';
import {hasEagerSchema} from '../catalog/schema_serializer.js';
import type {CatalogInterface, ComponentApi, FunctionApi} from '../catalog/types.js';
import {validateMetadata} from '../common/metadata.js';
import {isAtLeastVersion} from '../common/semver.js';
import {isPlainObject} from '../common/settle_deep.js';
import {isValidUax31Identifier} from '../common/uax31.js';
import {A2uiErrorDetail, A2uiValidationError} from '../errors.js';
import {
  validateAccessibilityAttributes,
  validateComponentMetadata,
} from '../processing/wire-validators.js';
import {getKnownSchemaKeys, validateReservedDirectives} from '../resolution/data-context.js';
import {MAX_FUNCTION_CALL_ARGS} from '../types/helpers.js';
import {IndexApi} from '../v1_0/functions/system_functions.js';
import type {ValidationConfig} from './integrity-checker.js';

type Rec = Record<string, unknown>;
type Types = Readonly<Record<string, DataTypeDefinition>>;
type SafeParsable = {
  safeParse(
    v: unknown,
  ): {success: true; data: unknown} | {success: false; error: {issues: readonly ValidationIssue[]}};
};
type ValidationSlot = {readonly typeDef: TypeDefinition; readonly types?: Types};
type CompCtx = {readonly type: string; readonly id: string; readonly catalogId?: string};

const A11Y_SLOT: ValidationSlot = {typeDef: {type: 'accessibility'}};
const getSysFn = (name: string) => (name === IndexApi.name ? IndexApi : undefined);

/** Builds the error message for a v1.0 function call whose `catalogId` is not a string. */
export const nonStringCatalogIdMessage = (name: string): string =>
  `Function call '${name}' has a non-string 'catalogId'.`;

/** Rejects a renderer call to a catalog function whose `allowedCallers` is `agentOnly`. */
export function assertRendererMayCall(
  catalog: {readonly functions: ReadonlyMap<string, {readonly allowedCallers?: string}>},
  name: string,
): void {
  if (catalog.functions.get(name)?.allowedCallers === 'agentOnly') {
    throw new A2uiValidationError(
      `Function '${name}' cannot be called by renderer (allowedCallers is agentOnly).`,
    );
  }
}

/** Decides whether a v1.0 nested function call runs in its component's catalog. */
export const nestedCallRunsInCatalog = (
  callCatalogId: string | undefined,
  catalogId: string,
  {catalogIsDefault}: {catalogIsDefault: boolean},
): boolean => (callCatalogId === undefined ? catalogIsDefault : callCatalogId === catalogId);

const fieldErr = (path: string, code: string, msg: string) =>
  new A2uiValidationError(msg, [{path, code, message: msg}], 'VALIDATION_ERROR', {path});

function throwIssues(
  header: string,
  issues: readonly ValidationIssue[],
  pathPrefix = '',
  singleUnique = false,
  fallbackPath?: string,
): never {
  const details = issuesToDetails(issues, pathPrefix);
  let path: string | undefined = details[0]?.path ?? fallbackPath;
  if (singleUnique) {
    const uniq = new Set(details.map(d => d.path));
    path =
      uniq.size === 1 && details[0]?.path && details[0].path !== '/' ? details[0].path : undefined;
  }
  const msg = `${header}: ${issues.map(formatValidationIssue).join(', ')}`;
  throw new A2uiValidationError(msg, details, 'VALIDATION_ERROR', {path});
}

function slotFromLegacySchema(schema: unknown): ValidationSlot | undefined {
  const adapter = getLegacySchemaAdapter();
  if (!schema || !adapter?.isLegacySchema(schema)) return undefined;
  const {type, types} = adapter.toTypeDefinition(schema);
  return {typeDef: type, types};
}

function validateLegacySchema(
  schema: unknown,
  value: unknown,
  protocolVersion: string,
  catalogTypes?: Types,
  rootDoc?: Readonly<Rec>,
): ValidationOutcome {
  const adapter = getLegacySchemaAdapter();
  if (adapter?.isLegacySchema(schema)) {
    if (!adapter.hasCustomValidation(schema)) {
      const conv = adapter.toTypeDefinition(schema);
      if (!conv.stripUnknown) {
        const types = conv.types ? {...catalogTypes, ...conv.types} : catalogTypes;
        return validateCatalogValue(conv.type, value, {
          types,
          protocolVersion,
          applyDefaults: true,
          rootDoc,
        });
      }
    }
    return adapter.validate(schema, value);
  }
  if (
    schema &&
    typeof schema === 'object' &&
    typeof (schema as {safeParse?: unknown}).safeParse === 'function'
  ) {
    const res = (schema as SafeParsable).safeParse(value);
    return res.success
      ? {success: true, data: res.data}
      : {success: false, issues: res.error.issues};
  }
  return {success: true, data: value};
}

const hasCustomEagerSchema = (entry: {readonly schema?: unknown}): boolean =>
  hasEagerSchema(entry) && Boolean(getLegacySchemaAdapter()?.hasCustomValidation(entry.schema));

const layoutFor = (api: ComponentApi | undefined): ComponentMixinLayout =>
  !api
    ? {customKeys: new Set(), schemaKeys: new Map()}
    : api.definition
      ? definitionEnvelopeLayout(api.definition)
      : componentMixinLayout(api.schema);

/** Validates A2UI payloads against the definitions or legacy schemas of a single catalog. */
export class PayloadValidator {
  private readonly enforceIds: boolean;

  constructor(
    private readonly catalog: CatalogInterface<any, any>,
    private readonly config?: ValidationConfig,
  ) {
    this.enforceIds = isAtLeastVersion(catalog.protocolVersion, '1.0');
  }

  private get allowUnknown(): boolean {
    return this.config ? (this.config.allowUnknownElements ?? false) : true;
  }

  /** Validates a single component payload against its catalog definition, including nested function calls. */
  validateComponent(
    comp: Rec,
    knownType?: string,
    options?: {skipNestedFunctions?: boolean},
  ): void {
    const id = comp['id'];
    if (typeof id !== 'string' || !id) {
      throw fieldErr(
        '/id',
        'missing_field',
        `Component '${comp['component']}' is missing an 'id'; entries require a valid string 'id'.`,
      );
    }
    this.assertId(id, `Component id '${id}' must be a valid UAX #31 identifier`, false, '/id');

    const compType = typeof comp['component'] === 'string' ? comp['component'] : knownType;
    if (!compType)
      throw fieldErr(
        '/component',
        'missing_field',
        `Cannot create component ${id} without a type.`,
      );
    this.assertId(
      compType,
      `Component type '${compType}' must be a valid UAX #31 identifier`,
      false,
      '/component',
    );

    const api = this.catalog.components.get(compType) as ComponentApi | undefined;
    const layout = layoutFor(api);
    const {id: _i, component: _c, ...stripped} = comp;
    const split: SplitComponent = this.enforceIds
      ? splitComponentEnvelope(comp, layout)
      : {properties: stripped, mixins: {}};
    const properties = split.properties;
    const catalogId =
      typeof split.mixins.catalogId?.value === 'string' ? split.mixins.catalogId.value : undefined;
    const ctx: CompCtx = {type: compType, id, catalogId};

    if (!api) {
      if (!this.allowUnknown) {
        throw fieldErr(
          '/component',
          'invalid_value',
          `Unknown component type '${compType}' not found in catalog '${this.catalog.id}'.`,
        );
      }
      this.validateEnvelopeMixins(split.mixins, undefined, properties, ctx);
      if (!options?.skipNestedFunctions) this.validateNestedFunctions(properties, catalogId);
      return;
    }

    if (this.enforceIds) this.validateEnvelopeMixins(split.mixins, layout, properties, ctx);
    else {
      const known = api.definition
        ? new Set((api.definition.parameters ?? []).map(p => p.name))
        : api.schema
          ? getKnownSchemaKeys(api.schema)
          : null;
      this.validateLegacyA11y(properties, known, ctx);
    }

    const ver = String(this.catalog.protocolVersion);
    const rootDoc = this.catalog.defs ? {'$defs': this.catalog.defs} : undefined;
    const result =
      api.definition && !hasCustomEagerSchema(api)
        ? validateComponentProperties(api.definition, properties, {
            types: this.catalog.types,
            protocolVersion: ver,
            rootDoc,
            opaqueTypes: this.catalog.opaqueTypes,
          })
        : validateLegacySchema(api.schema, properties, ver, this.catalog.types, rootDoc);
    if (!result.success)
      throwIssues(`Validation failed for component '${compType}' (${id})`, result.issues, '', true);

    if (!options?.skipNestedFunctions) {
      const checkParams = api.definition?.checkable
        ? [
            ...(api.definition.parameters ?? []),
            {name: 'checks', type: 'array' as const, items: {type: 'checkRule' as const}},
            {name: '@checks', type: 'array' as const, items: {type: 'checkRule' as const}},
          ]
        : api.definition?.parameters;
      const rootSlot: ValidationSlot | undefined = api.definition
        ? {typeDef: {type: 'object', properties: checkParams}, types: this.catalog.types}
        : slotFromLegacySchema(api.schema);
      this.validateNestedFunctions(properties, catalogId, '', rootSlot);
    }
  }

  private validateLegacyA11y(
    properties: Rec,
    knownKeys: Set<string> | null | undefined,
    ctx: CompCtx,
  ): void {
    if (!('accessibility' in properties) || knownKeys?.has('accessibility')) return;
    const accVal = properties['accessibility'];
    delete properties['accessibility'];
    this.assertOutcome(
      validateAccessibilityAttributes(accVal, String(this.catalog.protocolVersion)),
      '/accessibility',
      ctx,
    );
    this.validateNestedFunctions(accVal, undefined, '/accessibility', A11Y_SLOT);
  }

  private validateEnvelopeMixins(
    mixins: SplitComponent['mixins'],
    layout: ComponentMixinLayout | undefined,
    properties: Rec,
    ctx: CompCtx,
  ): void {
    for (const [key, mixin] of Object.entries(mixins) as Array<
      [keyof SplitComponent['mixins'], ComponentMixinValue]
    >) {
      const path = `/${mixin.wireKey}`;
      if (key === 'metadata') {
        this.assertOutcome(validateComponentMetadata(mixin.value), path, ctx);
        rethrowAt(path, () => validateMetadata(mixin.value));
      }
      const schemaKey = layout?.schemaKeys.get(key);
      if (schemaKey !== undefined) {
        properties[schemaKey] = mixin.value;
        continue;
      }
      if (key === 'catalogId' && typeof mixin.value !== 'string') {
        throw fieldErr(
          path,
          'invalid_value',
          `Component '${ctx.id}' has a non-string '${mixin.wireKey}'.`,
        );
      } else if (key === 'accessibility') {
        this.assertOutcome(
          validateAccessibilityAttributes(mixin.value, String(this.catalog.protocolVersion)),
          path,
          ctx,
        );
        this.validateNestedFunctions(mixin.value, ctx.catalogId, path, A11Y_SLOT);
      } else if (key === 'checks') {
        if (layout) {
          throw fieldErr(
            path,
            'invalid_value',
            `Component '${ctx.type}' (${ctx.id}) is not checkable and does not accept '${mixin.wireKey}'.`,
          );
        }
        this.validateNestedFunctions(mixin.value, ctx.catalogId, path);
      }
    }
  }

  private assertOutcome(outcome: ValidationOutcome, path: string, ctx: CompCtx): void {
    if (!outcome.success)
      throwIssues(
        `Validation failed for component '${ctx.type}' (${ctx.id})`,
        outcome.issues,
        path,
      );
  }

  private assertFnIds(name: string, args: unknown): void {
    this.assertId(name, `Function name '${name}' must be a valid UAX #31 identifier`, true);
    if (
      this.enforceIds &&
      args !== undefined &&
      args !== null &&
      (typeof args !== 'object' || Array.isArray(args))
    ) {
      throw new A2uiValidationError(
        `Validation failed for function '${name}': Expected object, received ${Array.isArray(args) ? 'array' : typeof args}`,
      );
    }
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      const keys = Object.keys(args);
      if (keys.length > MAX_FUNCTION_CALL_ARGS) {
        throw new A2uiValidationError(
          `Function call '${name}' exceeds maximum allowed arguments count (${MAX_FUNCTION_CALL_ARGS})`,
        );
      }
      for (const a of keys)
        this.assertId(
          a,
          `Function argument '${a}' in function '${name}' must be a valid UAX #31 identifier`,
        );
    }
  }

  private checkNestedCallRecord(
    record: Rec,
    rawName: string,
    compCatId: string | undefined,
    slot?: ValidationSlot,
  ): void {
    const argsDict = (record['args'] !== undefined ? record['args'] : {}) as Rec;
    if (!this.enforceIds) {
      this.validateFunction(rawName, argsDict);
      return this.assertPreV10ReturnType(record, rawName, slot);
    }
    if (rawName.startsWith('@')) {
      if (record['catalogId'] !== undefined) {
        throw new A2uiValidationError(
          `System function '${rawName}' belongs to no catalog and must not name a catalogId.`,
        );
      }
      this.validateFunction(rawName, argsDict);
      return;
    }
    const callCatId = record['catalogId'];
    if (callCatId !== undefined && typeof callCatId !== 'string')
      throw new A2uiValidationError(nonStringCatalogIdMessage(rawName));
    if (
      nestedCallRunsInCatalog(callCatId, this.catalog.id, {
        catalogIsDefault: compCatId === undefined,
      })
    ) {
      assertRendererMayCall(this.catalog, rawName);
      this.validateFunction(rawName, argsDict);
    } else this.assertFnIds(rawName, argsDict);
  }

  private assertPreV10ReturnType(record: Rec, rawName: string, slot?: ValidationSlot): void {
    const fn = this.catalog.functions.get(rawName);
    const declared = record['returnType'];
    if (declared !== undefined && fn && fn.returnType !== 'any' && declared !== fn.returnType) {
      throw retErr(rawName, fn.returnType, String(declared));
    }
    const allowed = slot
      ? allowedReturnTypesForDefinition(slot.typeDef, slot.types ?? this.catalog.types)
      : undefined;
    if (!allowed) return;
    const declBad =
      declared !== undefined && (typeof declared !== 'string' || !allowed.has(declared));
    const fnBad = fn !== undefined && fn.returnType !== 'any' && !allowed.has(fn.returnType);
    if (declBad || fnBad) {
      throw retErr(
        rawName,
        [...allowed].join("' | '"),
        declared !== undefined ? String(declared) : String(fn?.returnType),
      );
    }
  }

  private withSlot(
    slot: ValidationSlot | undefined,
    fn: (td: TypeDefinition, types?: Types) => TypeDefinition | undefined,
  ): ValidationSlot | undefined {
    if (!slot) return undefined;
    const types = slot.types ?? this.catalog.types;
    const next = fn(slot.typeDef, types);
    return next ? {typeDef: next, types} : undefined;
  }

  private validateNestedFunctions(
    val: unknown,
    compCatId: string | undefined,
    currentPath = '',
    slot?: ValidationSlot,
  ): void {
    if (Array.isArray(val)) {
      const itemSlot = this.withSlot(slot, modelElementType);
      for (let i = 0; i < val.length; i++)
        this.validateNestedFunctions(val[i], compCatId, `${currentPath}/${i}`, itemSlot);
      return;
    }
    if (!isPlainObject(val)) return;
    const record = val;
    if (this.enforceIds) {
      const keys = Object.keys(record);
      const filtered =
        currentPath === '' ? keys.filter(k => !AT_COMPONENT_MIXIN_KEYS.has(k)) : keys;
      validateReservedDirectives(filtered, this.catalog.protocolVersion);
    }
    const rawName = this.enforceIds ? record['@call'] : (record['call'] ?? record['function']);
    const isCall = typeof rawName === 'string' && (this.enforceIds || rawName.length > 0);
    if (isCall)
      rethrowAt(currentPath, () => this.checkNestedCallRecord(record, rawName, compCatId, slot));

    const callArgsSlot = isCall ? this.resolveCallArgsSlot(record, rawName, compCatId) : undefined;
    const recordSlot = isCall
      ? undefined
      : this.withSlot(slot, (td, ts) => modelNarrowRecordType(td, record, ts));
    for (const [k, v] of Object.entries(record)) {
      const childSlot = isCall
        ? k === 'args'
          ? callArgsSlot
          : undefined
        : this.withSlot(recordSlot, (td, ts) => modelPropertyType(td, k, ts, record));
      this.validateNestedFunctions(v, compCatId, `${currentPath}/${k}`, childSlot);
    }
  }

  private resolveCallArgsSlot(
    record: Rec,
    rawName: string,
    compCatId: string | undefined,
  ): ValidationSlot | undefined {
    const fnToSlot = (fn: FunctionApi | undefined): ValidationSlot | undefined => {
      if (!fn) return undefined;
      if (!fn.definition) return slotFromLegacySchema(fn.schema);
      const typeDef: TypeDefinition = {
        type: 'object',
        properties: fn.definition.parameters,
        additionalProperties: fn.definition.additionalParameters,
      };
      return {typeDef, types: this.catalog.types};
    };
    if (!this.enforceIds) return fnToSlot(this.catalog.functions.get(rawName));
    if (rawName.startsWith('@')) return fnToSlot(getSysFn(rawName));
    const callCatId = record['catalogId'];
    const sameCat =
      (callCatId === undefined || typeof callCatId === 'string') &&
      nestedCallRunsInCatalog(callCatId, this.catalog.id, {
        catalogIsDefault: compCatId === undefined,
      });
    return sameCat ? fnToSlot(this.catalog.functions.get(rawName)) : undefined;
  }

  /** Validates the arguments of a function call against the catalog definition. */
  validateFunction(name: string, args?: Rec): Rec {
    this.assertFnIds(name, args);
    const fn = (
      this.enforceIds && name.startsWith('@') ? getSysFn(name) : this.catalog.functions.get(name)
    ) as FunctionApi | undefined;
    if (!fn) {
      if (!this.allowUnknown) throw new A2uiValidationError(`Unrecognized function '${name}'`);
      return (args ?? {}) as Rec;
    }
    if (!fn.definition && !fn.schema) {
      if (
        args !== undefined &&
        (typeof args !== 'object' || args === null || Array.isArray(args))
      ) {
        const msg = `Validation failed for function '${name}': Expected object, received ${Array.isArray(args) ? 'array' : typeof args}`;
        throw new A2uiValidationError(msg, undefined, 'VALIDATION_ERROR', {path: '/args'});
      }
      return (args ?? {}) as Rec;
    }
    const ver = String(this.catalog.protocolVersion);
    const rootDoc = this.catalog.defs ? {'$defs': this.catalog.defs} : undefined;
    const result =
      fn.definition && !hasCustomEagerSchema(fn)
        ? validateFunctionArguments(fn.definition, args ?? {}, {
            types: this.catalog.types,
            protocolVersion: ver,
            rootDoc,
            opaqueTypes: this.catalog.opaqueTypes,
          })
        : validateLegacySchema(fn.schema, args ?? {}, ver, this.catalog.types, rootDoc);
    if (!result.success)
      throwIssues(`Validation failed for function '${name}'`, result.issues, '/args');
    return result.data as Rec;
  }

  /** Validates a surface theme against the catalog's theme schema or canonical `surfaceProperties`. */
  validateTheme(theme: unknown): unknown {
    const {themeSchema, surfaceProperties} = this.catalog;
    if (!themeSchema && !surfaceProperties) return theme;
    const ver = String(this.catalog.protocolVersion);
    const result = themeSchema
      ? validateLegacySchema(themeSchema, theme, ver, this.catalog.types)
      : validateSurfaceProperties(surfaceProperties!, theme, {
          types: this.catalog.types,
          protocolVersion: ver,
          opaqueTypes: this.catalog.opaqueTypes,
        });
    if (!result.success)
      throwIssues('Validation failed for theme', result.issues, '/theme', false, '/theme');
    return result.data;
  }

  private assertId(name: string, message: string, allowLeadingAt = false, path?: string): void {
    if (this.enforceIds && !isValidUax31Identifier(name, allowLeadingAt)) {
      throw new A2uiValidationError(
        message,
        path ? [{path, code: 'invalid_value', message}] : undefined,
        'VALIDATION_ERROR',
        {path},
      );
    }
  }
}

function issuesToDetails(issues: readonly ValidationIssue[], prefix = ''): A2uiErrorDetail[] {
  const esc = (s: unknown) => String(s).replace(/~/g, '~0').replace(/\//g, '~1');
  return issues.map(issue => {
    const segs = issue.path.map(esc);
    if (issue.code === 'unrecognized_keys' && issue.keys?.length) segs.push(esc(issue.keys[0]));
    const fullPath = `${prefix}${segs.length ? `/${segs.join('/')}` : ''}` || '/';
    const isMissing =
      (issue.code === 'invalid_type' && issue.received === 'undefined') ||
      issue.message === 'Required';
    return {
      path: fullPath,
      code: isMissing ? 'missing_field' : 'invalid_value',
      message: issue.message,
    };
  });
}

function rethrowAt(path: string, check: () => void): void {
  try {
    check();
  } catch (err: unknown) {
    if (err instanceof A2uiValidationError)
      err.path = err.path && err.path !== '/' ? `${path}${err.path}` : path;
    throw err;
  }
}

const retErr = (rawName: string, expected: string, received: string): A2uiValidationError =>
  fieldErr(
    '/returnType',
    'invalid_value',
    `Validation failed for function '${rawName}': Expected returnType '${expected}', received '${received}'`,
  );
