/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {A2uiError, ExpressParser, type CatalogApi} from '@a2ui/agent';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';

/** Authoritative server-owned data resolved from an opaque `dataRef` handle. */
export interface ExpressDataRefResult {
  /**
   * Authoritative server data merged into the surface's `dataModel`. By default these top-level
   * keys override any values authored in Express so authoritative records cannot be hallucinated.
   */
  readonly data: Record<string, unknown>;
  /**
   * Top-level keys in `data` that the host model is allowed to initialize or override in Express
   * (for example UI state such as `selectedId`, `sortBy`, or `activeTab`).
   */
  readonly editableKeys?: readonly string[];
  /**
   * Optional domain validation hook checked against all compiled components before rendering.
   * Return a non-empty list of error messages (or throw) to reject the render with repairable
   * feedback to the host model.
   */
  readonly validateComponents?: (
    components: readonly Record<string, unknown>[],
  ) => readonly string[] | void;
}

/** Input to {@link compileExpressToMessages}. */
export interface CompileExpressInput {
  readonly express: string;
  readonly catalogs: readonly CatalogApi[];
  readonly surfaceId?: string;
  readonly defaultSendDataModel: boolean;
  readonly dataRefResult?: ExpressDataRefResult;
}

/** Result of compiling A2UI Express into v1.0 A2UI messages. */
export interface CompiledExpressResult {
  readonly messages: AgentToRendererMessage[];
  readonly surfaceId: string;
  readonly componentTypes: string[];
}

const FENCE_RE = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```\s*$/;
const A2UI_TAG_RE = /<a2ui>\s*([\s\S]*?)\s*<\/a2ui>/i;

/**
 * Extracts raw A2UI Express DSL from input that may be bare, wrapped in `<a2ui>...</a2ui>`, or
 * accidentally wrapped in a markdown code fence.
 */
export function unwrapExpressSource(raw: string): string {
  let source = raw.trim();
  const fenceMatch = FENCE_RE.exec(source);
  if (fenceMatch) {
    source = fenceMatch[1].trim();
  }
  const tagMatch = A2UI_TAG_RE.exec(source);
  if (tagMatch) {
    source = tagMatch[1].trim();
  }
  const innerFence = FENCE_RE.exec(source);
  if (innerFence) {
    source = innerFence[1].trim();
  }
  return source;
}

/**
 * Compiles A2UI Express DSL into v1.0 `AgentToRendererMessage[]`, applies `defaultSendDataModel`,
 * and merges authoritative `dataRef` data when provided.
 */
export function compileExpressToMessages(input: CompileExpressInput): CompiledExpressResult {
  const source = unwrapExpressSource(input.express);
  if (source.length === 0) {
    throw new Error('Express source is empty.');
  }

  const fallbackSurfaceId = input.surfaceId ?? 'main';
  const parser = new ExpressParser([...input.catalogs], fallbackSurfaceId, '1.0');
  const compiled = parser.compile(source, true) as AgentToRendererMessage[];

  if (compiled.length === 0) {
    throw new Error('Compiled Express produced zero A2UI messages.');
  }

  const messages = structuredClone(compiled) as Record<string, unknown>[];
  const components: Record<string, unknown>[] = [];
  let resolvedSurfaceId = fallbackSurfaceId;

  for (const msg of messages) {
    if (isPlainRecord(msg['createSurface'])) {
      const cs = msg['createSurface'];
      if (typeof cs['surfaceId'] === 'string' && cs['surfaceId'].length > 0) {
        resolvedSurfaceId = cs['surfaceId'];
      }
      if (input.defaultSendDataModel && cs['sendDataModel'] === undefined) {
        cs['sendDataModel'] = true;
      }
      if (Array.isArray(cs['components'])) {
        for (const comp of cs['components']) {
          if (isPlainRecord(comp)) components.push(comp);
        }
      }
    }
    if (
      isPlainRecord(msg['updateComponents']) &&
      Array.isArray(msg['updateComponents']['components'])
    ) {
      for (const comp of msg['updateComponents']['components']) {
        if (isPlainRecord(comp)) components.push(comp);
      }
    }
  }

  const baseResult: CompiledExpressResult = {
    messages: messages as AgentToRendererMessage[],
    surfaceId: resolvedSurfaceId,
    componentTypes: extractComponentTypes(components),
  };

  return input.dataRefResult ? applyDataRefResult(baseResult, input.dataRefResult) : baseResult;
}

/**
 * Validates compiled components and merges authoritative `dataRef` records into a compiled
 * surface without re-parsing the Express source.
 */
export function applyDataRefResult(
  compiled: CompiledExpressResult,
  dataRefResult: ExpressDataRefResult,
): CompiledExpressResult {
  const messages = structuredClone(compiled.messages) as unknown as Record<string, unknown>[];
  const components: Record<string, unknown>[] = [];
  let primaryCreateSurface: Record<string, unknown> | undefined;

  for (const msg of messages) {
    if (isPlainRecord(msg['createSurface'])) {
      const cs = msg['createSurface'];
      if (!primaryCreateSurface) {
        primaryCreateSurface = cs;
      }
      if (Array.isArray(cs['components'])) {
        for (const comp of cs['components']) {
          if (isPlainRecord(comp)) components.push(comp);
        }
      }
    }
    if (
      isPlainRecord(msg['updateComponents']) &&
      Array.isArray(msg['updateComponents']['components'])
    ) {
      for (const comp of msg['updateComponents']['components']) {
        if (isPlainRecord(comp)) components.push(comp);
      }
    }
  }

  const {data, editableKeys = [], validateComponents} = dataRefResult;
  if (validateComponents) {
    const violations = validateComponents(components);
    if (violations && violations.length > 0) {
      throw new Error(violations.join('\n'));
    }
  }

  const editable = new Set(editableKeys);
  const modelData: Record<string, unknown> = isPlainRecord(primaryCreateSurface?.['dataModel'])
    ? {...(primaryCreateSurface['dataModel'] as Record<string, unknown>)}
    : {};

  // Fold any root/top-level updateDataModel messages into modelData and strip overrides of
  // authoritative server keys so the server's dataRef remains the source of truth.
  const authoritativeKeys = new Set(Object.keys(data));
  const filteredMessages: Record<string, unknown>[] = [];

  for (const msg of messages) {
    if (isPlainRecord(msg['updateDataModel'])) {
      const udm = msg['updateDataModel'];
      const path = typeof udm['path'] === 'string' ? udm['path'] : '/';
      if (path === '' || path === '/') {
        if (isPlainRecord(udm['value'])) {
          Object.assign(modelData, udm['value']);
        }
        continue;
      }
      const topKey = path.startsWith('/') ? path.slice(1).split('/')[0] : path.split('/')[0];
      if (authoritativeKeys.has(topKey) && !editable.has(topKey)) {
        continue;
      }
    }
    filteredMessages.push(msg);
  }

  const mergedDataModel: Record<string, unknown> = {...modelData};
  for (const [key, value] of Object.entries(data)) {
    if (editable.has(key) && Object.hasOwn(modelData, key) && modelData[key] !== undefined) {
      continue;
    }
    mergedDataModel[key] = structuredClone(value);
  }

  if (primaryCreateSurface) {
    primaryCreateSurface['dataModel'] = mergedDataModel;
  } else {
    filteredMessages.push({
      version: '1.0',
      updateDataModel: {
        surfaceId: compiled.surfaceId,
        path: '/',
        value: mergedDataModel,
      },
    });
  }

  return {
    messages: filteredMessages as AgentToRendererMessage[],
    surfaceId: compiled.surfaceId,
    componentTypes: compiled.componentTypes,
  };
}

/** Formats compiler or validation errors with an actionable repair hint for host models. */
export function formatExpressError(
  error: unknown,
  catalogs: readonly CatalogApi[],
  guideToolName: string,
): string {
  const detail =
    error instanceof A2uiError
      ? `${error.name} (${error.code}): ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);

  const availableComponents = catalogs.flatMap(catalog => [...catalog.components.keys()]);
  const sampleNames =
    availableComponents.length <= 24
      ? availableComponents.join(', ')
      : `${availableComponents.slice(0, 24).join(', ')} (+${availableComponents.length - 24} more)`;

  return [
    `Could not compile or validate A2UI Express: ${detail}`,
    `Available components: ${sampleNames}.`,
    `Call "${guideToolName}" to inspect exact component signatures, registered actions, and examples, then retry.`,
  ].join('\n');
}

function extractComponentTypes(components: readonly Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  const types: string[] = [];
  for (const comp of components) {
    const name = comp['component'];
    if (typeof name === 'string' && !seen.has(name)) {
      seen.add(name);
      types.push(name);
    }
  }
  return types;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
