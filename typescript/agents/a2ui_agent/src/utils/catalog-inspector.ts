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
 * Read-only typed catalog schema inspection for extensions and formats.
 *
 * Experimental interim wrapper over JSON Schema. Will be superseded by canonical
 * `CatalogModel` / `ComponentDefinition` in `@a2ui/web_core`.
 */

import {A2uiCatalogError} from '../errors.js';
import {checkMixedCatalogs, surfaceCatalogId} from '../inference-formats/express/catalogs.js';
import {CatalogSchemaHelper, isActionSlot} from '../inference-formats/express/schema-helper.js';
import {type CatalogApi, isAtLeastVersion, type ProtocolVersion} from '../internal/web-core.js';
import {warnExperimental} from './experimental-warning.js';
import {toWireProtocolVersion} from './protocol-version.js';

export type PropertyKind =
  | 'child'
  | 'child_list'
  | 'named_child_array'
  | 'action'
  | 'enum'
  | 'data_value'
  | 'literal'
  | 'structured';

export type PropertyValueType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any';

/**
 * Experimental typed description of a single component property.
 *
 * Part of the experimental `CatalogSchemaInspector` API; scheduled to be superseded by
 * canonical `CatalogModel` / `ComponentDefinition` in `@a2ui/web_core`.
 */
export interface PropertyInfo {
  readonly name: string;
  readonly required: boolean;
  readonly kind: PropertyKind;
  readonly valueType: PropertyValueType | null;
  readonly isInteger: boolean;
  readonly description: string | null;
  readonly enumValues: readonly unknown[] | null;
  readonly childIdKey: string | null;
  readonly labelKey: string | null;
}

const EXCLUDED_PROPERTIES: ReadonlySet<string> = new Set([
  'component',
  'id',
  'catalogId',
  'checks',
  'accessibility',
  'metadata',
  '@catalogId',
  '@checks',
  '@accessibility',
  '@metadata',
]);

const ALL_COMBINATORS = ['oneOf', 'anyOf', 'allOf'] as const;
const UNION_COMBINATORS = ['oneOf', 'anyOf'] as const;
const ALL_OF_ONLY = ['allOf'] as const;

const DYNAMIC_REF_TYPE_PAIRS: ReadonlyArray<readonly [readonly string[], PropertyValueType]> = [
  [['DynamicString'], 'string'],
  [['DynamicNumber'], 'number'],
  [['DynamicBoolean'], 'boolean'],
  [['DynamicStringList'], 'array'],
  [['DynamicValue'], 'any'],
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function makePropertyInfo(
  partial: Pick<PropertyInfo, 'name' | 'required' | 'kind'> & Partial<PropertyInfo>,
): PropertyInfo {
  return Object.freeze({
    name: partial.name,
    required: partial.required,
    kind: partial.kind,
    valueType: partial.valueType ?? null,
    isInteger: partial.isInteger ?? false,
    description: partial.description ?? null,
    enumValues: partial.enumValues ? Object.freeze([...partial.enumValues]) : null,
    childIdKey: partial.childIdKey ?? null,
    labelKey: partial.labelKey ?? null,
  });
}

function collectRefs(schema: Record<string, unknown>): string[] {
  const refs: string[] = [];
  if (typeof schema.$ref === 'string') {
    refs.push(schema.$ref);
  }
  for (const combinator of ALL_COMBINATORS) {
    const subList = schema[combinator];
    if (!Array.isArray(subList)) continue;
    for (const sub of subList) {
      if (isPlainObject(sub)) {
        refs.push(...collectRefs(sub));
      }
    }
  }
  return refs;
}

function refMatches(refs: readonly string[], suffixes: readonly string[]): boolean {
  for (const ref of refs) {
    for (const suffix of suffixes) {
      if (ref === suffix || ref.endsWith(`/${suffix}`)) {
        return true;
      }
    }
  }
  return false;
}

function combinatorObjects(
  schema: Record<string, unknown>,
  combinators: readonly string[] = ALL_COMBINATORS,
): Record<string, unknown>[] {
  const objs: Record<string, unknown>[] = [];
  for (const combinator of combinators) {
    const subList = schema[combinator];
    if (!Array.isArray(subList)) continue;
    for (const sub of subList) {
      if (isPlainObject(sub)) {
        objs.push(sub);
        objs.push(...combinatorObjects(sub, combinators));
      }
    }
  }
  return objs;
}

function isChildListSchema(propSchema: Record<string, unknown>, refs: readonly string[]): boolean {
  if (refMatches(refs, ['ChildList'])) {
    return true;
  }
  for (const sub of combinatorObjects(propSchema)) {
    const props = sub.properties;
    if (isPlainObject(props) && 'componentId' in props && 'path' in props) {
      return true;
    }
  }
  return false;
}

function dereferenceNestedLocalRefs(
  schema: Record<string, unknown>,
  helper: CatalogSchemaHelper,
  visited: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const ref = typeof schema.$ref === 'string' && schema.$ref.startsWith('#/') ? schema.$ref : null;
  let nextVisited = visited;
  let resolved = schema;
  if (ref !== null) {
    if (visited.has(ref)) {
      return schema;
    }
    const derefed = helper.dereferenceLocalSchema(schema);
    if (derefed !== undefined) {
      resolved = derefed;
      nextVisited = new Set([...visited, ref]);
    }
  }
  const out: Record<string, unknown> = {...resolved};
  for (const combinator of ALL_COMBINATORS) {
    const subList = out[combinator];
    if (Array.isArray(subList)) {
      out[combinator] = subList.map(sub =>
        isPlainObject(sub) ? dereferenceNestedLocalRefs(sub, helper, nextVisited) : sub,
      );
    }
  }
  if (isPlainObject(out.items)) {
    const expandedItems = dereferenceNestedLocalRefs(out.items, helper, nextVisited);
    if (isPlainObject(expandedItems.properties)) {
      const expandedProps: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(expandedItems.properties)) {
        expandedProps[key] = isPlainObject(value)
          ? dereferenceNestedLocalRefs(value, helper, nextVisited)
          : value;
      }
      out.items = {...expandedItems, properties: expandedProps};
    } else {
      out.items = expandedItems;
    }
  }
  return out;
}

function isActionSchema(
  propSchema: Record<string, unknown>,
  refs: readonly string[],
  helper?: CatalogSchemaHelper,
): boolean {
  return refMatches(refs, ['Action']) || isActionSlot(propSchema, helper);
}

function findLabelKey(
  itemsProps: Record<string, unknown>,
  requiredKeys: unknown,
  childIdKey: string,
): string | null {
  const reqSet = new Set(Array.isArray(requiredKeys) ? requiredKeys.map(String) : []);
  const otherKeys = Object.keys(itemsProps).filter(k => k !== childIdKey);
  const reqMatch = otherKeys.find(k => reqSet.has(k));
  if (reqMatch !== undefined) {
    return reqMatch;
  }
  const stringMatch = otherKeys.find(key => {
    const sub = itemsProps[key];
    return (
      isPlainObject(sub) &&
      (sub.type === 'string' || refMatches(collectRefs(sub), ['DynamicString', 'DataBinding']))
    );
  });
  return stringMatch ?? otherKeys[0] ?? null;
}

function classifyNamedChildArray(
  propName: string,
  propSchema: Record<string, unknown>,
  required: boolean,
  description: string | null,
): PropertyInfo | null {
  if (propSchema.type !== 'array') {
    return null;
  }
  const items = propSchema.items;
  if (!isPlainObject(items) || !isPlainObject(items.properties)) {
    return null;
  }
  const itemsProps = items.properties;
  let childIdKey: string | null = null;
  for (const [fieldName, fieldSchema] of Object.entries(itemsProps)) {
    if (
      isPlainObject(fieldSchema) &&
      refMatches(collectRefs(fieldSchema), ['ComponentId', 'Child'])
    ) {
      childIdKey = fieldName;
      break;
    }
  }
  if (childIdKey === null) {
    return null;
  }
  const labelKey = findLabelKey(itemsProps, items.required, childIdKey);
  return makePropertyInfo({
    name: propName,
    required,
    kind: 'named_child_array',
    description,
    childIdKey,
    labelKey,
  });
}

function singlePrimitiveToValueType(primType: unknown): PropertyValueType | null {
  switch (primType) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'array':
      return 'array';
    case 'object':
      return 'object';
    default:
      return null;
  }
}

function primitiveToValueType(primType: unknown): PropertyValueType | null {
  if (typeof primType === 'string') {
    return singlePrimitiveToValueType(primType);
  }
  if (!Array.isArray(primType)) {
    return null;
  }
  const nonNull = primType.filter(t => t !== 'null');
  if (nonNull.length === 0) {
    return null;
  }
  const mapped = nonNull.map(singlePrimitiveToValueType);
  if (mapped.some(m => m === null)) {
    return null;
  }
  const unique = new Set(mapped as PropertyValueType[]);
  return unique.size === 1 ? [...unique][0] : null;
}

function schemaPrimitiveValueType(propSchema: Record<string, unknown>): PropertyValueType | null {
  const direct = primitiveToValueType(propSchema.type);
  if (direct !== null) {
    return direct;
  }
  const allOfTypes = new Set<PropertyValueType>();
  for (const sub of combinatorObjects(propSchema, ALL_OF_ONLY)) {
    const t = primitiveToValueType(sub.type);
    if (t !== null) {
      allOfTypes.add(t);
    }
  }
  return allOfTypes.size === 1 ? [...allOfTypes][0] : null;
}

function typeIsInteger(rawType: unknown): boolean {
  if (rawType === 'integer') {
    return true;
  }
  if (!Array.isArray(rawType)) {
    return false;
  }
  const nonNull = rawType.filter(t => t !== 'null');
  return nonNull.length > 0 && nonNull.every(t => t === 'integer');
}

function isNullBranch(schema: Record<string, unknown>): boolean {
  return (
    schema.type === 'null' &&
    !['$ref', 'oneOf', 'anyOf', 'allOf', 'enum', 'const'].some(k => k in schema)
  );
}

function isIgnoredIntegerUnionBranch(schema: Record<string, unknown>): boolean {
  if (isNullBranch(schema)) {
    return true;
  }
  return (
    typeof schema.$ref === 'string' &&
    !('type' in schema) &&
    refMatches([schema.$ref], ['DataBinding', 'FunctionCall'])
  );
}

function isIntegerSchema(propSchema: Record<string, unknown>): boolean {
  if (typeIsInteger(propSchema.type)) {
    return true;
  }
  if (
    Array.isArray(propSchema.allOf) &&
    propSchema.allOf.some(sub => isPlainObject(sub) && isIntegerSchema(sub))
  ) {
    return true;
  }
  for (const combinator of UNION_COMBINATORS) {
    const branches = propSchema[combinator];
    if (!Array.isArray(branches)) continue;
    const valueBranches = branches.filter(
      (sub): sub is Record<string, unknown> =>
        isPlainObject(sub) && !isIgnoredIntegerUnionBranch(sub),
    );
    if (valueBranches.length > 0 && valueBranches.every(isIntegerSchema)) {
      return true;
    }
  }
  return false;
}

function resolveDataValueType(
  propSchema: Record<string, unknown>,
  refs: readonly string[],
): PropertyValueType | null {
  const matchedTypes = new Set<PropertyValueType>();
  for (const [suffixes, valType] of DYNAMIC_REF_TYPE_PAIRS) {
    if (refMatches(refs, suffixes)) {
      matchedTypes.add(valType);
    }
  }
  if (matchedTypes.size > 0) {
    return matchedTypes.size === 1 ? [...matchedTypes][0] : 'any';
  }
  if (!refMatches(refs, ['DataBinding'])) {
    return null;
  }
  const direct = primitiveToValueType(propSchema.type);
  if (direct !== null) {
    return direct;
  }
  const subTypes = new Set<PropertyValueType>();
  for (const sub of combinatorObjects(propSchema)) {
    const t = primitiveToValueType(sub.type);
    if (t !== null) {
      subTypes.add(t);
    }
  }
  return subTypes.size === 1 ? [...subTypes][0] : 'any';
}

function extractEnumValues(
  propSchema: Record<string, unknown>,
  helperEnum?: readonly unknown[],
): readonly unknown[] | null {
  if (helperEnum && helperEnum.length > 0) {
    return helperEnum;
  }
  if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
    return propSchema.enum;
  }
  for (const sub of combinatorObjects(propSchema)) {
    if (Array.isArray(sub.enum) && sub.enum.length > 0) {
      return sub.enum;
    }
  }
  return null;
}

function hasNonEnumBranch(propSchema: Record<string, unknown>): boolean {
  for (const sub of combinatorObjects(propSchema, UNION_COMBINATORS)) {
    if (sub.enum !== undefined || 'const' in sub || isNullBranch(sub)) {
      continue;
    }
    if (
      '$ref' in sub ||
      sub.type !== undefined ||
      isPlainObject(sub.properties) ||
      'items' in sub
    ) {
      return true;
    }
  }
  return false;
}

function classifyStructuralProperty(
  propName: string,
  propSchema: Record<string, unknown>,
  refs: readonly string[],
  required: boolean,
  description: string | null,
  helper?: CatalogSchemaHelper,
): PropertyInfo | null {
  if (isChildListSchema(propSchema, refs)) {
    return makePropertyInfo({name: propName, required, kind: 'child_list', description});
  }
  const namedArray = classifyNamedChildArray(propName, propSchema, required, description);
  if (namedArray !== null) {
    return namedArray;
  }
  if (refMatches(refs, ['ComponentId', 'Child'])) {
    return makePropertyInfo({name: propName, required, kind: 'child', description});
  }
  if (isActionSchema(propSchema, refs, helper)) {
    return makePropertyInfo({name: propName, required, kind: 'action', description});
  }
  return null;
}

function classifyPropertySchema(
  propName: string,
  propSchema: Record<string, unknown>,
  required: boolean,
  helperEnum?: readonly unknown[],
  helper?: CatalogSchemaHelper,
): PropertyInfo {
  const description =
    typeof propSchema.description === 'string' && propSchema.description
      ? propSchema.description
      : null;
  const refs = collectRefs(propSchema);
  const structural = classifyStructuralProperty(
    propName,
    propSchema,
    refs,
    required,
    description,
    helper,
  );
  if (structural !== null) {
    return structural;
  }

  const isInteger = isIntegerSchema(propSchema);
  const enumValues = extractEnumValues(propSchema, helperEnum);
  const valueType = resolveDataValueType(propSchema, refs);
  if (enumValues !== null && valueType === null && !hasNonEnumBranch(propSchema)) {
    return makePropertyInfo({name: propName, required, kind: 'enum', description, enumValues});
  }
  if (valueType !== null) {
    return makePropertyInfo({
      name: propName,
      required,
      kind: 'data_value',
      valueType,
      isInteger,
      description,
      enumValues,
    });
  }
  const primType = schemaPrimitiveValueType(propSchema);
  if (primType === 'string' || primType === 'number' || primType === 'boolean') {
    return makePropertyInfo({
      name: propName,
      required,
      kind: 'literal',
      valueType: primType,
      isInteger,
      description,
      enumValues,
    });
  }
  return makePropertyInfo({
    name: propName,
    required,
    kind: 'structured',
    valueType: primType ?? 'any',
    isInteger,
    description,
    enumValues,
  });
}

function extractStringList(compSchema: Record<string, unknown>, key: string): readonly string[] {
  const raw = compSchema[key];
  return Array.isArray(raw) ? raw.map(String) : [];
}

/**
 * Read-only typed inspector over a single A2UI `CatalogApi` schema.
 *
 * Experimental interim wrapper over JSON Schema. Will be superseded by canonical
 * `CatalogModel` / `ComponentDefinition` in `@a2ui/web_core`.
 */
export class CatalogSchemaInspector {
  private readonly _catalog: CatalogApi;
  private readonly _protocolVersion: ProtocolVersion;
  private readonly _helper: CatalogSchemaHelper;
  private readonly _propertyInfoCache = new Map<string, readonly PropertyInfo[]>();

  constructor(catalog: CatalogApi) {
    warnExperimental('CatalogSchemaInspector');
    const protocolVersion = toWireProtocolVersion(catalog.protocolVersion);
    if (!isAtLeastVersion(protocolVersion, '0.9')) {
      throw new A2uiCatalogError(
        `CatalogSchemaInspector does not support deprecated A2UI v0.8 catalogs (got '${catalog.id}'); use v0.9 or later.`,
      );
    }
    this._catalog = catalog;
    this._protocolVersion = protocolVersion;
    this._helper = new CatalogSchemaHelper(catalog, protocolVersion);
  }

  /**
   * Builds an ordered read-only map of inspectors for validated `catalogs`.
   *
   * @throws {A2uiCatalogError} If `catalogs` is empty, has duplicate IDs, targets
   *     deprecated v0.8 or mixed protocol versions, or mixes multiple catalogs before v1.0.
   */
  static forCatalogs(catalogs: readonly CatalogApi[]): ReadonlyMap<string, CatalogSchemaInspector> {
    warnExperimental('CatalogSchemaInspector');
    const list = [...catalogs];
    checkMixedCatalogs(list);
    const map = new Map<string, CatalogSchemaInspector>();
    for (const catalog of list) {
      map.set(catalog.id, new CatalogSchemaInspector(catalog));
    }
    return map;
  }

  /** The catalog's unique identifier. */
  get catalogId(): string {
    return this._catalog.id;
  }

  /** The normalized protocol version targeted by this catalog. */
  get protocolVersion(): ProtocolVersion {
    return this._protocolVersion;
  }

  private requireComponent(componentName: string): void {
    if (!this._helper.components.has(componentName)) {
      throw new RangeError(
        `Component '${componentName}' not found in catalog '${this.catalogId}'.`,
      );
    }
  }

  /** Returns declared component names in catalog order. */
  componentNames(): readonly string[] {
    return [...this._helper.components.keys()];
  }

  /**
   * Returns the component description, or `null` if undocumented.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  componentDescription(componentName: string): string | null {
    this.requireComponent(componentName);
    return this._helper.getComponentDescription(componentName) ?? null;
  }

  /**
   * Returns ordered non-structural property names for `componentName`.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  componentProperties(componentName: string): readonly string[] {
    this.requireComponent(componentName);
    const custom = this.customEnvelopeProperties(componentName);
    return this._helper
      .getComponentProperties(componentName)
      .filter(prop => !EXCLUDED_PROPERTIES.has(prop) || custom.has(prop));
  }

  /**
   * Returns required non-structural property names for `componentName`.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  componentRequired(componentName: string): ReadonlySet<string> {
    this.requireComponent(componentName);
    const required = new Set(this._helper.getComponentRequired(componentName));
    const compSchema = this._helper.components.get(componentName);
    if (compSchema && Array.isArray(compSchema.required)) {
      for (const req of compSchema.required) {
        required.add(String(req));
      }
    }
    const custom = this.customEnvelopeProperties(componentName);
    for (const excluded of EXCLUDED_PROPERTIES) {
      if (!custom.has(excluded)) {
        required.delete(excluded);
      }
    }
    return required;
  }

  /**
   * Returns typed `PropertyInfo` descriptors for bindable properties of `componentName`.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  componentPropertyInfos(componentName: string): readonly PropertyInfo[] {
    this.requireComponent(componentName);
    const cached = this._propertyInfoCache.get(componentName);
    if (cached !== undefined) {
      return cached;
    }
    const rawProps = this.componentProperties(componentName);
    const requiredSet = this.componentRequired(componentName);
    const infos: PropertyInfo[] = [];
    for (const propName of rawProps) {
      const rawPropSchema = this._helper.getPropertySchema(componentName, propName);
      if (!isPlainObject(rawPropSchema)) {
        continue;
      }
      const propSchema = dereferenceNestedLocalRefs(rawPropSchema, this._helper);
      infos.push(
        classifyPropertySchema(
          propName,
          propSchema,
          requiredSet.has(propName),
          this._helper.getPropertyEnum(componentName, propName),
          this._helper,
        ),
      );
    }
    const result = Object.freeze(infos);
    this._propertyInfoCache.set(componentName, result);
    return result;
  }

  /**
   * Returns the typed `PropertyInfo` for `propertyName` on `componentName`.
   *
   * @throws {RangeError} If `componentName` or `propertyName` is not found.
   */
  propertyInfo(componentName: string, propertyName: string): PropertyInfo {
    const found = this.componentPropertyInfos(componentName).find(
      info => info.name === propertyName,
    );
    if (!found) {
      throw new RangeError(
        `Property '${propertyName}' not found on component '${componentName}' in catalog '${this.catalogId}'.`,
      );
    }
    return found;
  }

  /**
   * Returns whether `componentName` supports validation checks.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  isCheckable(componentName: string): boolean {
    this.requireComponent(componentName);
    return this._helper.isCheckable(componentName);
  }

  /**
   * Returns envelope-named properties overridden as custom fields.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  customEnvelopeProperties(componentName: string): ReadonlySet<string> {
    this.requireComponent(componentName);
    return this._helper.getCustomEnvelopeProperties(componentName);
  }

  /**
   * Returns declared `allowedParents` hints for `componentName`, or `[]` if unset.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  allowedParents(componentName: string): readonly string[] {
    this.requireComponent(componentName);
    const compSchema = this._helper.components.get(componentName);
    return compSchema ? extractStringList(compSchema, 'allowedParents') : [];
  }

  /**
   * Returns declared `allowedChildren` hints for `componentName`, or `[]` if unset.
   *
   * @throws {RangeError} If `componentName` is not defined in this catalog.
   */
  allowedChildren(componentName: string): readonly string[] {
    this.requireComponent(componentName);
    const compSchema = this._helper.components.get(componentName);
    return compSchema ? extractStringList(compSchema, 'allowedChildren') : [];
  }
}

/**
 * Experimental helper returning the single catalog's ID, or `null` when multiple catalogs are active.
 *
 * @throws {A2uiCatalogError} If `catalogs` is empty, has duplicate IDs, targets mixed
 *     protocol versions, or mixes multiple catalogs before v1.0.
 */
export function resolveDefaultCatalogId(catalogs: readonly CatalogApi[]): string | null {
  warnExperimental('resolveDefaultCatalogId');
  const list = [...catalogs];
  checkMixedCatalogs(list);
  return surfaceCatalogId(list) ?? null;
}
