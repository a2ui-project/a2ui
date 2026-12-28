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

import {z} from 'zod';

/**
 * The name of the app-only tool that receives A2UI action events (`renderer_to_agent.action`) from
 * the MCP App View (A2UI renderer).
 */
export const ACTION_TOOL_NAME = 'a2ui_action';

/**
 * The arguments the MCP App View (A2UI renderer) passes to {@link ACTION_TOOL_NAME} when a
 * component dispatches an A2UI `Event` (`action.event`).
 */
export const ActionCallSchema = z.object({
  /** The event name, as set in the component's `action.event.name`. */
  name: z.string().min(1),
  /** The surface that dispatched the event. */
  surfaceId: z.string().min(1),
  /** The component that dispatched the event, when the renderer knows it. */
  sourceComponentId: z.string().min(1).optional(),
  /** The resolved `action.event.context` of the event. */
  context: z.record(z.string(), z.unknown()),
});

/** The arguments of the {@link ACTION_TOOL_NAME} tool. */
export type ActionCall = z.infer<typeof ActionCallSchema>;
