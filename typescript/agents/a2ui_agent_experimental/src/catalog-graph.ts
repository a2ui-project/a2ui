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
 * Catalog-agnostic component decision graph built on `CatalogSchemaInspector`.
 */

import {A2uiValidationError, type CatalogApi, type ProtocolVersion} from '@a2ui/agent';
import {
  CatalogSchemaInspector,
  type PropertyInfo,
  type PropertyKind,
} from '@a2ui/agent/experimental';

import {type ComponentKey, type ComponentNodeSpec, type ComponentSlot, SlotKind} from './models.js';

const PROPERTY_KIND_TO_SLOT_KIND: Readonly<Record<PropertyKind, SlotKind>> = {
  child: SlotKind.CHILD,
  child_list: SlotKind.CHILD_LIST,
  named_child_array: SlotKind.NAMED_CHILD_ARRAY,
  action: SlotKind.ACTION,
  enum: SlotKind.STATIC_ENUM,
  data_value: SlotKind.DATA_VALUE,
  literal: SlotKind.LITERAL_PRIMITIVE,
  structured: SlotKind.STRUCTURED,
};

const CONTAINER_SLOT_KINDS: ReadonlySet<SlotKind> = new Set([
  SlotKind.CHILD,
  SlotKind.CHILD_LIST,
  SlotKind.NAMED_CHILD_ARRAY,
]);

function slotFromPropertyInfo(info: PropertyInfo): ComponentSlot {
  return Object.freeze({
    name: info.name,
    kind: PROPERTY_KIND_TO_SLOT_KIND[info.kind],
    required: info.required,
    valueType: info.valueType,
    isInteger: info.isInteger,
    enumValues: info.enumValues ? Object.freeze([...info.enumValues]) : Object.freeze([]),
    childIdKey: info.childIdKey,
    description: info.description ?? '',
  });
}

function extractComponentSpec(
  inspector: CatalogSchemaInspector,
  compName: string,
): ComponentNodeSpec {
  const slots = Object.freeze(inspector.componentPropertyInfos(compName).map(slotFromPropertyInfo));
  return Object.freeze({
    name: compName,
    catalogId: inspector.catalogId,
    description: inspector.componentDescription(compName) ?? '',
    slots,
    isContainer: slots.some(s => CONTAINER_SLOT_KINDS.has(s.kind)),
    hasActionSlot: slots.some(s => s.kind === SlotKind.ACTION),
    allowedParents: Object.freeze([...inspector.allowedParents(compName)]),
    allowedChildren: Object.freeze([...inspector.allowedChildren(compName)]),
  });
}

function componentMapKey(catalogId: string, name: string): string {
  return `${catalogId}\0${name}`;
}

/**
 * Catalog-agnostic component decision graph.
 */
export class CatalogDecisionGraph {
  private readonly _catalogs: readonly CatalogApi[];
  private readonly _componentsByKey = new Map<string, ComponentNodeSpec>();
  readonly protocolVersion: ProtocolVersion;
  readonly surfaceCatalogId: string | null;

  constructor(catalogs: readonly CatalogApi[], options: {defaultCatalogId?: string | null} = {}) {
    const inspectors = CatalogSchemaInspector.forCatalogs(catalogs);
    const defaultCatalogId = options.defaultCatalogId ?? null;
    if (defaultCatalogId !== null && !inspectors.has(defaultCatalogId)) {
      throw new A2uiValidationError(
        `defaultCatalogId '${defaultCatalogId}' is not among the provided catalogs: ${JSON.stringify([...inspectors.keys()].sort())}.`,
      );
    }
    this._catalogs = Object.freeze([...catalogs]);
    const firstInspector = inspectors.values().next().value!;
    this.protocolVersion = firstInspector.protocolVersion;
    this.surfaceCatalogId =
      defaultCatalogId ?? (inspectors.size === 1 ? firstInspector.catalogId : null);

    for (const [catalogId, inspector] of inspectors.entries()) {
      for (const compName of inspector.componentNames()) {
        this._componentsByKey.set(
          componentMapKey(catalogId, compName),
          extractComponentSpec(inspector, compName),
        );
      }
    }
  }

  get catalogs(): readonly CatalogApi[] {
    return this._catalogs;
  }

  getComponent(nameOrKey: string | ComponentKey): ComponentNodeSpec | undefined {
    if (Array.isArray(nameOrKey)) {
      return this._componentsByKey.get(componentMapKey(nameOrKey[0], nameOrKey[1]));
    }
    if (this.surfaceCatalogId === null) {
      return undefined;
    }
    return this._componentsByKey.get(componentMapKey(this.surfaceCatalogId, nameOrKey as string));
  }

  getComponentByKey(key: ComponentKey): ComponentNodeSpec | undefined {
    return this._componentsByKey.get(componentMapKey(key[0], key[1]));
  }
}
