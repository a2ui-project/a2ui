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

import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';
import {z} from 'zod';

/** The `structuredContent` key that holds the {@link EmbedPayload} in a tool result. */
export const A2UI_STRUCTURED_KEY = 'a2ui';

/**
 * The A2UI content of a tool result, read by the MCP App View (A2UI renderer) from
 * `structuredContent.a2ui`.
 */
export interface EmbedPayload {
  /** The A2UI v1.0 `agent_to_renderer` messages to apply, in order. */
  messages: AgentToRendererMessage[];
  /**
   * A server-constructed message the MCP App View posts to the conversation as a user turn via MCP
   * Apps `ui/message`. Distinct from A2UI v1.0's renderer-side `Event.userMessage`, which
   * `@a2ui/embed` ignores.
   */
  userMessage?: {text: string};
}

/**
 * The shape of an {@link EmbedPayload}. Messages are only checked to be A2UI v1.0 message objects;
 * the MCP server and the MCP App View (A2UI renderer) validate their content against the protocol
 * and catalog schemas.
 */
export const EmbedPayloadSchema = z.object({
  messages: z.array(z.object({version: z.literal('1.0')}).passthrough()),
  userMessage: z.object({text: z.string()}).optional(),
});

/** A tool result that carries an {@link EmbedPayload}, as built by {@link toToolResult}. */
export type EmbedToolResult = {
  content: Array<{type: 'text'; text: string}>;
  structuredContent: {[A2UI_STRUCTURED_KEY]: EmbedPayload};
};

/**
 * Builds a tool result that gives the host model `text` and the MCP App View (A2UI renderer)
 * `payload`. Only `content` reaches the host model; MCP Apps hosts keep `structuredContent` out of
 * the host model context.
 */
export function toToolResult({
  text,
  payload,
}: {
  text: string;
  payload: EmbedPayload;
}): EmbedToolResult {
  return {
    content: [{type: 'text', text}],
    structuredContent: {[A2UI_STRUCTURED_KEY]: payload},
  };
}

/** Why {@link readEmbedPayload} could not read a payload. */
export type EmbedPayloadErrorCode =
  /** The tool result has no `structuredContent.a2ui`. */
  | 'missing'
  /** The payload does not have the {@link EmbedPayload} shape. */
  | 'invalid';

/** The outcome of {@link readEmbedPayload}. */
export type ReadEmbedPayloadResult =
  | {ok: true; payload: EmbedPayload}
  | {ok: false; code: EmbedPayloadErrorCode; message: string};

/**
 * Reads the {@link EmbedPayload} from a tool result's `structuredContent.a2ui`. Never throws: a
 * missing or malformed payload is reported as an error result.
 */
export function readEmbedPayload(
  toolResult: {readonly structuredContent?: unknown} | null | undefined,
): ReadEmbedPayloadResult {
  const structuredContent = toolResult?.structuredContent;
  const raw = isRecord(structuredContent) ? structuredContent[A2UI_STRUCTURED_KEY] : undefined;
  if (raw === undefined) {
    return {
      ok: false,
      code: 'missing',
      message: `The tool result has no structuredContent.${A2UI_STRUCTURED_KEY}.`,
    };
  }
  const parsed = EmbedPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    return {
      ok: false,
      code: 'invalid',
      message: `Invalid ${A2UI_STRUCTURED_KEY} payload: ${details}`,
    };
  }
  // The messages are only shallowly checked here; their content is validated when applied.
  return {ok: true, payload: parsed.data as EmbedPayload};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
