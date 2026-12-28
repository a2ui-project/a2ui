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

import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import type {AnySchema} from '@modelcontextprotocol/sdk/server/zod-compat.js';
import {z} from 'zod';
import {z as z4} from 'zod/v4';
import {describeActionRoutes, type DescribedActionRoute} from './describe_actions.js';

describe('describeActionRoutes', () => {
  it('returns an empty string when no routes are registered', () => {
    assert.equal(describeActionRoutes(new Map()), '');
  });

  it('describes registered actions in registration order', () => {
    const routes = new Map<string, DescribedActionRoute>([
      [
        'filter_flights',
        {
          description: 'Filters and re-queries flights in place.',
          argsSchema: {
            date: z.string().describe('Departure date in YYYY-MM-DD format'),
            cabin: z.enum(['economy', 'business']).optional().describe('Cabin class'),
            maxStops: z.number().int().default(1),
            carriers: z.array(z.string()),
            bounds: z.object({maxPrice: z.number(), nonstopOnly: z.boolean().optional()}),
          },
        },
      ],
      ['reset_filters', {argsSchema: {}}],
      [
        'ask_layover',
        {
          description: 'Asks the assistant to plan transit during the layover.',
          argsSchema: {airport: z.string().describe('IATA airport code')},
        },
      ],
    ]);

    assert.equal(
      describeActionRoutes(routes),
      [
        'Registered MCP server actions:',
        'Bind interactive component events ONLY to the registered event names listed below. Never invent unregistered event names such as `"click"`.',
        '',
        '- `filter_flights`: Filters and re-queries flights in place.',
        '  - `context`:',
        '    - `date` (`string`, required): Departure date in YYYY-MM-DD format',
        '    - `cabin` (`"economy" | "business"`, optional): Cabin class',
        '    - `maxStops` (`integer`, optional, default `1`)',
        '    - `carriers` (`string[]`, required)',
        '    - `bounds` (`{maxPrice: number; nonstopOnly?: boolean}`, required)',
        '- `reset_filters`',
        '  - `context`: `{}` (no parameters)',
        '- `ask_layover`: Asks the assistant to plan transit during the layover.',
        '  - `context`:',
        '    - `airport` (`string`, required): IATA airport code',
      ].join('\n'),
    );
  });

  it('produces identical output for equivalent Zod v3 and Zod v4 shapes', () => {
    const v3Routes = new Map<string, DescribedActionRoute>([
      [
        'select_date',
        {
          description: 'Loads results for the chosen date.',
          argsSchema: {
            date: z.string().describe('ISO date'),
            cabin: z.enum(['economy', 'business']).optional().describe('Cabin class'),
            limit: z.number().default(10),
            tags: z.array(z.string()),
            filter: z.object({maxPrice: z.number(), nonstop: z.boolean().optional()}),
          },
        },
      ],
    ]);

    const v4Routes = new Map<string, DescribedActionRoute>([
      [
        'select_date',
        {
          description: 'Loads results for the chosen date.',
          argsSchema: {
            date: z4.string().describe('ISO date'),
            cabin: z4.enum(['economy', 'business']).optional().describe('Cabin class'),
            limit: z4.number().default(10),
            tags: z4.array(z4.string()),
            filter: z4.object({maxPrice: z4.number(), nonstop: z4.boolean().optional()}),
          },
        },
      ],
    ]);

    assert.equal(describeActionRoutes(v3Routes), describeActionRoutes(v4Routes));
  });

  it('never throws on custom, async, or unrecognized schemas', () => {
    const routes = new Map<string, DescribedActionRoute>([
      [
        'custom_route',
        {
          argsSchema: {
            known: z4.string().describe('Known string'),
            custom: z4
              .custom<symbol>((val): val is symbol => typeof val === 'symbol')
              .describe('Custom token'),
            asyncField: z.string().refine(async () => true),
            broken: {} as unknown as AnySchema,
          },
        },
      ],
    ]);

    const text = describeActionRoutes(routes);
    assert.match(text, /`known` \(`string`, required\): Known string/);
    assert.match(text, /`custom` \(`unknown`, required\): Custom token/);
    assert.match(text, /`asyncField` \(`string`, required\)/);
    assert.match(text, /`broken` \(`unknown`, required\)/);
  });

  it('resolves local $ref pointers for reused Zod v3 schemas to match Zod v4', () => {
    const pointV3 = z.object({x: z.number(), y: z.number()});
    const boxV3 = z.object({min: pointV3, max: pointV3});
    const tagV3 = z.object({key: z.string()});
    const v3Routes = new Map<string, DescribedActionRoute>([
      [
        'draw_region',
        {
          argsSchema: {
            start: pointV3,
            end: pointV3,
            primary: boxV3,
            secondary: boxV3,
            points: z.array(pointV3),
            tags: z.tuple([tagV3, tagV3]),
          },
        },
      ],
    ]);

    const pointV4 = z4.object({x: z4.number(), y: z4.number()});
    const boxV4 = z4.object({min: pointV4, max: pointV4});
    const tagV4 = z4.object({key: z4.string()});
    const v4Routes = new Map<string, DescribedActionRoute>([
      [
        'draw_region',
        {
          argsSchema: {
            start: pointV4,
            end: pointV4,
            primary: boxV4,
            secondary: boxV4,
            points: z4.array(pointV4),
            tags: z4.tuple([tagV4, tagV4]),
          },
        },
      ],
    ]);

    const v3Text = describeActionRoutes(v3Routes);
    assert.equal(v3Text, describeActionRoutes(v4Routes));
    assert.match(v3Text, /`end` \(`\{x: number; y: number\}`, required\)/);
    assert.match(
      v3Text,
      /`secondary` \(`\{min: \{x: number; y: number\}; max: \{x: number; y: number\}\}`, required\)/,
    );
    assert.match(v3Text, /`points` \(`\{x: number; y: number\}\[\]`, required\)/);
    assert.match(v3Text, /`tags` \(`\[\{key: string\}, \{key: string\}\]`, required\)/);
  });

  it('resolves $ref pointers in the per-field fallback and terminates on cyclic schemas', () => {
    const point = z.object({x: z.number(), y: z.number()});
    type TreeNode = {value: string; next?: TreeNode};
    const nodeSchema: z.ZodType<TreeNode> = z.lazy(() =>
      z.object({value: z.string(), next: nodeSchema.optional()}),
    );

    const routes = new Map<string, DescribedActionRoute>([
      [
        'fallback_and_cycle',
        {
          argsSchema: {
            segment: z.object({from: point, to: point}),
            tree: nodeSchema,
            unconvertible: z4.custom<symbol>((val): val is symbol => typeof val === 'symbol'),
          },
        },
      ],
    ]);

    const text = describeActionRoutes(routes);
    assert.match(
      text,
      /`segment` \(`\{from: \{x: number; y: number\}; to: \{x: number; y: number\}\}`, required\)/,
    );
    assert.match(text, /`tree` \(`\{value: string; next\?: unknown\}`, required\)/);
    assert.match(text, /`unconvertible` \(`unknown`, required\)/);
  });
});
