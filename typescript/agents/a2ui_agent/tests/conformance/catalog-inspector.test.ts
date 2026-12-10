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

import {expect} from 'vitest';

import {
  CatalogSchemaInspector,
  type PropertyInfo,
  resolveDefaultCatalogId,
} from '../../src/experimental.js';
import {loadCases} from './loader.js';
import {
  assertKnownKeys,
  CASE_METADATA_KEYS,
  conformancePath,
  describeSuite,
  expectThrowsCategory,
  loadCatalogEntry,
} from './suite-helpers.js';

const CASE_KEYS = new Set([
  ...CASE_METADATA_KEYS,
  'protocolVersion',
  'operation',
  'catalog',
  'catalogs',
  'component',
  'property',
  'method',
  'expect',
  'expectError',
  'expect_error',
]);

const EXPECT_KEYS = new Set([
  'catalog_id',
  'protocol_version',
  'component_names',
  'catalog_ids',
  'default_catalog_id',
  'components',
]);

const COMPONENT_EXPECT_KEYS = new Set([
  'description',
  'properties',
  'required',
  'is_checkable',
  'custom_envelope_properties',
  'allowed_parents',
  'allowed_children',
  'property_infos',
]);

const PROPERTY_INFO_KEYS = new Set([
  'name',
  'required',
  'kind',
  'value_type',
  'is_integer',
  'description',
  'enum_values',
  'child_id_key',
  'label_key',
]);

function assertPropertyInfo(
  actual: PropertyInfo,
  propName: string,
  expected: Record<string, unknown>,
): void {
  assertKnownKeys(expected, PROPERTY_INFO_KEYS, `property_infos.${propName}`);
  expect(actual.name).toBe(expected.name ?? propName);
  if ('required' in expected) {
    expect(actual.required).toBe(expected.required);
  }
  if ('kind' in expected) {
    expect(actual.kind).toBe(expected.kind);
  }
  if ('value_type' in expected) {
    expect(actual.valueType).toBe(expected.value_type);
  }
  if ('is_integer' in expected) {
    expect(actual.isInteger).toBe(expected.is_integer);
  }
  if ('description' in expected) {
    expect(actual.description).toBe(expected.description);
  }
  if ('enum_values' in expected) {
    expect(actual.enumValues === null ? null : [...actual.enumValues]).toEqual(
      expected.enum_values,
    );
  }
  if ('child_id_key' in expected) {
    expect(actual.childIdKey).toBe(expected.child_id_key);
  }
  if ('label_key' in expected) {
    expect(actual.labelKey).toBe(expected.label_key);
  }
}

function assertComponentExpectations(
  inspector: CatalogSchemaInspector,
  compName: string,
  expected: Record<string, unknown>,
): void {
  assertKnownKeys(expected, COMPONENT_EXPECT_KEYS, `components.${compName}`);
  if ('description' in expected) {
    expect(inspector.componentDescription(compName)).toBe(expected.description);
  }
  if ('properties' in expected) {
    expect([...inspector.componentProperties(compName)]).toEqual(expected.properties);
  }
  if ('required' in expected) {
    expect(inspector.componentRequired(compName)).toEqual(new Set(expected.required as string[]));
  }
  if ('is_checkable' in expected) {
    expect(inspector.isCheckable(compName)).toBe(expected.is_checkable);
  }
  if ('custom_envelope_properties' in expected) {
    expect(inspector.customEnvelopeProperties(compName)).toEqual(
      new Set(expected.custom_envelope_properties as string[]),
    );
  }
  if ('allowed_parents' in expected) {
    expect([...inspector.allowedParents(compName)]).toEqual(expected.allowed_parents);
  }
  if ('allowed_children' in expected) {
    expect([...inspector.allowedChildren(compName)]).toEqual(expected.allowed_children);
  }
  if ('property_infos' in expected) {
    const byName = new Map(
      inspector.componentPropertyInfos(compName).map(info => [info.name, info]),
    );
    const propExpects = expected.property_infos as Record<string, Record<string, unknown>>;
    for (const [propName, propExpect] of Object.entries(propExpects)) {
      const info = byName.get(propName);
      expect(info, `Missing PropertyInfo for ${compName}.${propName}`).toBeDefined();
      if (!info) continue;
      assertPropertyInfo(info, propName, propExpect);
      expect(inspector.propertyInfo(compName, propName)).toEqual(info);
    }
  }
}

function runLookupComponent(
  inspector: CatalogSchemaInspector,
  method: string,
  component: string,
): unknown {
  const dispatch: Record<string, (name: string) => unknown> = {
    component_description: name => inspector.componentDescription(name),
    component_properties: name => inspector.componentProperties(name),
    component_required: name => inspector.componentRequired(name),
    component_property_infos: name => inspector.componentPropertyInfos(name),
    is_checkable: name => inspector.isCheckable(name),
    custom_envelope_properties: name => inspector.customEnvelopeProperties(name),
    allowed_parents: name => inspector.allowedParents(name),
    allowed_children: name => inspector.allowedChildren(name),
  };
  const fn = dispatch[method];
  if (!fn) {
    throw new Error(`Unknown lookup_component method: ${method}`);
  }
  return fn(component);
}

describeSuite(
  'CatalogSchemaInspector Conformance (agent/experimental/catalog_inspector.yaml)',
  loadCases([conformancePath('agent/experimental/catalog_inspector.yaml')]),
  tc => {
    expect(tc.action).toBe('catalog_inspector');
    assertKnownKeys(tc as Record<string, unknown>, CASE_KEYS, 'catalog_inspector case');

    const op = tc.operation as string;
    const expectErr = (tc.expect_error ?? tc.expectError) as
      | Record<string, unknown>
      | string
      | undefined;

    if (op === 'inspect') {
      const catalog = loadCatalogEntry(tc.catalog).transformedCatalog;
      if (expectErr !== undefined) {
        expectThrowsCategory(() => new CatalogSchemaInspector(catalog), expectErr);
        return;
      }
      const inspector = new CatalogSchemaInspector(catalog);
      const expected = tc.expect as Record<string, unknown>;
      assertKnownKeys(expected, EXPECT_KEYS, 'catalog_inspector expect');
      if ('catalog_id' in expected) {
        expect(inspector.catalogId).toBe(expected.catalog_id);
      }
      if ('protocol_version' in expected) {
        expect(inspector.protocolVersion).toBe(expected.protocol_version);
      }
      if ('component_names' in expected) {
        expect([...inspector.componentNames()]).toEqual(expected.component_names);
      }
      const components = (expected.components ?? {}) as Record<string, Record<string, unknown>>;
      for (const [compName, compExpect] of Object.entries(components)) {
        assertComponentExpectations(inspector, compName, compExpect);
      }
      return;
    }

    if (op === 'for_catalogs') {
      const catalogs = (tc.catalogs as unknown[]).map(c => loadCatalogEntry(c).transformedCatalog);
      if (expectErr !== undefined) {
        expectThrowsCategory(() => CatalogSchemaInspector.forCatalogs(catalogs), expectErr);
        return;
      }
      const inspectors = CatalogSchemaInspector.forCatalogs(catalogs);
      const expected = tc.expect as Record<string, unknown>;
      assertKnownKeys(expected, EXPECT_KEYS, 'catalog_inspector expect');
      expect([...inspectors.keys()]).toEqual(expected.catalog_ids);
      return;
    }

    if (op === 'resolve_default_catalog_id') {
      const catalogs = (tc.catalogs as unknown[]).map(c => loadCatalogEntry(c).transformedCatalog);
      if (expectErr !== undefined) {
        expectThrowsCategory(() => resolveDefaultCatalogId(catalogs), expectErr);
        return;
      }
      const expected = tc.expect as Record<string, unknown>;
      assertKnownKeys(expected, EXPECT_KEYS, 'catalog_inspector expect');
      expect(resolveDefaultCatalogId(catalogs)).toBe(expected.default_catalog_id);
      return;
    }

    if (op === 'lookup_component') {
      const catalog = loadCatalogEntry(tc.catalog).transformedCatalog;
      const inspector = new CatalogSchemaInspector(catalog);
      expect(expectErr).toBeDefined();
      expectThrowsCategory(
        () => runLookupComponent(inspector, tc.method as string, tc.component as string),
        expectErr!,
      );
      return;
    }

    if (op === 'lookup_property') {
      const catalog = loadCatalogEntry(tc.catalog).transformedCatalog;
      const inspector = new CatalogSchemaInspector(catalog);
      expect(expectErr).toBeDefined();
      expectThrowsCategory(
        () => inspector.propertyInfo(tc.component as string, tc.property as string),
        expectErr!,
      );
      return;
    }

    throw new Error(`Unknown catalog_inspector operation: ${op}`);
  },
);
