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

/** Input to {@link compileExpressToMessages}. */
export interface CompileExpressInput {
  readonly express: string;
  readonly catalogs: readonly CatalogApi[];
  readonly surfaceId?: string;
  readonly defaultSendDataModel: boolean;
}

/** Result of compiling A2UI Express into v1.0 A2UI messages. */
export interface CompiledExpressResult {
  readonly messages: AgentToRendererMessage[];
  readonly surfaceId: string;
  readonly componentTypes: string[];
}

/** A2UI v1.0 `agent_to_renderer` surface message kinds accepted by `@a2ui/embed` surfaces. */
export const SURFACE_MESSAGE_KINDS = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
] as const;

const FENCE_RE = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```\s*$/;
const LEADING_A2UI_TAG_RE = /^<a2ui(?:\s|>)/i;

/**
 * Extracts raw A2UI Express DSL blocks from input that may be bare, wrapped in one or more
 * `<a2ui>...</a2ui>` blocks, or accidentally wrapped in a markdown code fence.
 *
 * @throws {Error} If an `<a2ui>` block is unterminated.
 */
export function unwrapExpressSource(raw: string, parser: ExpressParser): string[] {
  let source = raw.trim();
  const fenceMatch = FENCE_RE.exec(source);
  if (fenceMatch) {
    source = fenceMatch[1].trim();
  }
  if (source.length === 0) {
    return [];
  }
  if (!LEADING_A2UI_TAG_RE.test(source)) {
    return [source];
  }

  const blocks: string[] = [];
  let sawBlock = false;
  for (const part of parser.unwrap(source)) {
    if (part.type !== 'a2ui') {
      if (LEADING_A2UI_TAG_RE.test(part.text)) {
        throw new Error('Unterminated <a2ui> block in Express source.');
      }
      continue;
    }
    sawBlock = true;
    if (!part.isFinal) {
      throw new Error('Unterminated <a2ui> block in Express source.');
    }
    const trimmed = part.a2uiRaw.trim();
    if (trimmed.length > 0) {
      blocks.push(trimmed);
    }
  }
  if (!sawBlock) {
    throw new Error('Unterminated <a2ui> block in Express source.');
  }
  return blocks;
}

/**
 * Compiles A2UI Express DSL into v1.0 `AgentToRendererMessage[]` and applies
 * `defaultSendDataModel`.
 */
export function compileExpressToMessages(input: CompileExpressInput): CompiledExpressResult {
  if (input.surfaceId !== undefined && input.surfaceId.length === 0) {
    throw new Error('surfaceId must not be empty.');
  }
  const fallbackSurfaceId = input.surfaceId ?? 'main';
  const parser = new ExpressParser([...input.catalogs], fallbackSurfaceId, '1.0');
  const blocks = unwrapExpressSource(input.express, parser);
  if (blocks.length === 0) {
    throw new Error('Express source is empty.');
  }

  const compiled: AgentToRendererMessage[] = [];
  for (const block of blocks) {
    compiled.push(...(parser.compile(block, true) as AgentToRendererMessage[]));
  }

  if (compiled.length === 0) {
    throw new Error('Compiled Express produced zero A2UI messages.');
  }

  const messages = structuredClone(compiled) as Record<string, unknown>[];
  const components: Record<string, unknown>[] = [];
  let resolvedSurfaceId: string | undefined;

  for (const msg of messages) {
    if (resolvedSurfaceId === undefined) {
      resolvedSurfaceId = findMessageSurfaceId(msg);
    }
    if (isPlainRecord(msg['createSurface'])) {
      const cs = msg['createSurface'];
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

  return {
    messages: messages as AgentToRendererMessage[],
    surfaceId: resolvedSurfaceId ?? fallbackSurfaceId,
    componentTypes: extractComponentTypes(components),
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

function findMessageSurfaceId(msg: Record<string, unknown>): string | undefined {
  for (const kind of SURFACE_MESSAGE_KINDS) {
    const body = msg[kind];
    if (
      isPlainRecord(body) &&
      typeof body['surfaceId'] === 'string' &&
      body['surfaceId'].length > 0
    ) {
      return body['surfaceId'];
    }
  }
  return undefined;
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
