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

import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  A2uiRecursionError,
  A2uiValidationError,
  type AgentToRendererMessage,
  type ComponentBuilderNode,
  ComponentRef,
  Macros,
} from '../../../src/index.js';
import {node} from '../../helpers/component-node.js';

const {defineMacro, MacroExpander, param} = Macros;

const Label = defineMacro({
  name: 'Label',
  parameters: {
    text: param.string(),
    tone: param.string({enum: ['info', 'warning'], default: 'info'}),
    count: param.integer({required: false}),
    targets: param.componentList({required: false}),
  },
  render: ({text, tone, targets}) =>
    node('Column', {children: [node('Text', {text, variant: tone}), ...(targets ?? [])]}),
});

function update(components: unknown[]): AgentToRendererMessage[] {
  return [
    {version: 'v1.0', updateComponents: {surfaceId: 's', components}},
  ] as unknown as AgentToRendererMessage[];
}

function lowerComponents(
  macros: readonly Macros.MacroDefinition[],
  components: unknown[],
): Array<Record<string, unknown>> {
  const [message] = new MacroExpander(macros, {onError: 'raise'}).transformToTransport(
    update(components),
  ) as unknown as Array<{updateComponents: {components: Array<Record<string, unknown>>}}>;
  return message.updateComponents.components;
}

describe('MacroExpander.transformToTransport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replaces an invocation with its components, root last with the invocation ID', () => {
    expect(lowerComponents([Label], [{component: 'Label', id: 'l', text: 'Hi'}])).toEqual([
      {component: 'Text', id: 'l__text_1', text: 'Hi', variant: 'info'},
      {component: 'Column', id: 'l', children: ['l__text_1']},
    ]);
  });

  it('allocates no ID that another component of the message has', () => {
    const components = [
      {component: 'Column', id: 'root', children: ['m1', 'm1__text_1']},
      {component: 'Label', id: 'm1', text: 'New'},
      {component: 'Text', id: 'm1__text_1', text: 'Existing sibling'},
    ];

    expect(lowerComponents([Label], components)).toEqual([
      {component: 'Column', id: 'root', children: ['m1', 'm1__text_1']},
      {component: 'Text', id: 'm1__text_2', text: 'New', variant: 'info'},
      {component: 'Column', id: 'm1', children: ['m1__text_2']},
      {component: 'Text', id: 'm1__text_1', text: 'Existing sibling'},
    ]);
  });

  it('keeps the IDs of a macro lowered inside another clear of the message', () => {
    const Panel = defineMacro({
      name: 'Panel',
      parameters: {},
      render: () => node('Card', {child: node('Label', {text: 'Inner'})}),
    });
    const components = [
      {component: 'Panel', id: 'p'},
      {component: 'Text', id: 'p__label_1__text_1', text: 'Existing sibling'},
    ];

    expect(lowerComponents([Label, Panel], components)).toEqual([
      {component: 'Text', id: 'p__label_1__text_2', text: 'Inner', variant: 'info'},
      {component: 'Column', id: 'p__label_1', children: ['p__label_1__text_2']},
      {component: 'Card', id: 'p', child: 'p__label_1'},
      {component: 'Text', id: 'p__label_1__text_1', text: 'Existing sibling'},
    ]);
  });

  it('lowers invocations in createSurface components and keeps other messages', () => {
    const messages = [
      {
        version: 'v1.0',
        createSurface: {
          surfaceId: 's',
          catalogId: 'c',
          components: [{component: 'Label', id: 'a', text: 'A'}],
        },
      },
      {version: 'v1.0', deleteSurface: {surfaceId: 's'}},
    ] as unknown as AgentToRendererMessage[];

    const lowered = new MacroExpander([Label]).transformToTransport(messages);

    expect(lowered).toEqual([
      {
        version: 'v1.0',
        createSurface: {
          surfaceId: 's',
          catalogId: 'c',
          components: [
            {component: 'Text', id: 'a__text_1', text: 'A', variant: 'info'},
            {component: 'Column', id: 'a', children: ['a__text_1']},
          ],
        },
      },
      {version: 'v1.0', deleteSurface: {surfaceId: 's'}},
    ]);
  });

  it('leaves the messages it was given unchanged', () => {
    const messages = update([
      {component: 'Text', id: 't', text: 'plain'},
      {component: 'Label', id: 'l', text: 'Hi', targets: ['t']},
    ]);
    const before = structuredClone(messages);

    new MacroExpander([Label]).transformToTransport(messages);

    expect(messages).toEqual(before);
  });

  it('lowers macros that a rendered tree uses, namespaced under their own ID', () => {
    const Outer = defineMacro({
      name: 'Outer',
      render: () => node('Card', {child: node('Label', {text: 'In'})}),
    });

    expect(lowerComponents([Label, Outer], [{component: 'Outer', id: 'o'}])).toEqual([
      {component: 'Text', id: 'o__label_1__text_1', text: 'In', variant: 'info'},
      {component: 'Column', id: 'o__label_1', children: ['o__label_1__text_1']},
      {component: 'Card', id: 'o', child: 'o__label_1'},
    ]);
  });

  it('throws A2uiRecursionError for a render that calls itself', () => {
    const Loop: Macros.MacroDefinition = defineMacro({
      name: 'Loop',
      render: () => node('Card', {child: Loop.render({})}),
    });

    expect(() => lowerComponents([Loop], [{component: 'Loop', id: 'x'}])).toThrow(
      A2uiRecursionError,
    );
  });

  it("throws A2uiRecursionError for SpiderMonkey's InternalError on a stack overflow", () => {
    const Loop = defineMacro({
      name: 'Loop',
      render: (): ComponentBuilderNode => {
        const error = new Error('too much recursion');
        error.name = 'InternalError';
        throw error;
      },
    });

    expect(() => lowerComponents([Loop], [{component: 'Loop', id: 'x'}])).toThrow(
      A2uiRecursionError,
    );
  });

  it('throws A2uiRecursionError for a macro whose tree uses it again', () => {
    const Loop = defineMacro({
      name: 'Loop',
      render: () => node('Card', {child: node('Loop')}),
    });

    expect(() => lowerComponents([Loop], [{component: 'Loop', id: 'x'}])).toThrow(
      A2uiRecursionError,
    );
  });

  it.each([
    ['a string', 'Text'],
    ['a plain object', {component: 'Text'}],
    ['a ComponentRef', new ComponentRef('existing')],
  ])('throws when render returns %s', (_case, tree) => {
    const Broken = defineMacro({
      name: 'Broken',
      render: () => tree as unknown as ComponentBuilderNode,
    });

    expect(() => lowerComponents([Broken], [{component: 'Broken', id: 'x'}])).toThrow(
      A2uiValidationError,
    );
  });

  it('keeps a plain object with a component property in an argument as a value', () => {
    const PayloadAction = defineMacro({
      name: 'PayloadAction',
      parameters: {payload: param.dynamicValue()},
      render: ({payload}) =>
        node('Button', {
          child: node('Text', {text: 'Inspect'}),
          action: {event: {name: 'inspect', context: {payload}}},
        }),
    });

    expect(
      lowerComponents(
        [PayloadAction],
        [
          {
            component: 'PayloadAction',
            id: 'btn',
            payload: {component: 'auth-service', status: 'ok'},
          },
        ],
      ),
    ).toEqual([
      {component: 'Text', id: 'btn__text_1', text: 'Inspect'},
      {
        component: 'Button',
        id: 'btn',
        child: 'btn__text_1',
        action: {
          event: {name: 'inspect', context: {payload: {component: 'auth-service', status: 'ok'}}},
        },
      },
    ]);
  });

  it('passes the default for an argument set to null', () => {
    expect(
      lowerComponents([Label], [{component: 'Label', id: 'l', text: 'Hi', tone: null}])[0],
    ).toEqual({component: 'Text', id: 'l__text_1', text: 'Hi', variant: 'info'});
  });

  it.each([
    ['an argument without a parameter', {text: 'Hi', weight: 2}],
    ['a missing required argument', {}],
    ['a value outside the enum', {text: 'Hi', tone: 'loud'}],
    ['a binding for a string', {text: {'@path': '/t'}}],
    ['a boolean for an integer', {text: 'Hi', count: true}],
    ['a fraction for an integer', {text: 'Hi', count: 1.5}],
    ['a template map for a component list', {text: 'Hi', targets: {path: '/p', componentId: 't'}}],
  ])('rejects %s', (_case, args) => {
    expect(() => lowerComponents([Label], [{component: 'Label', id: 'l', ...args}])).toThrow(
      A2uiValidationError,
    );
  });

  it('rejects messages of another protocol version, with or without macros', () => {
    const v09 = [
      {version: 'v0.9', updateComponents: {surfaceId: 's', components: []}},
    ] as unknown as AgentToRendererMessage[];

    expect(() => new MacroExpander([Label]).transformToTransport(v09)).toThrow(A2uiValidationError);
    expect(() => new MacroExpander([]).transformToTransport(v09)).toThrow(A2uiValidationError);
  });

  it('throws for a macro that renders a Surface whatever onError says', () => {
    const Bad = defineMacro({name: 'Bad', render: () => node('Ｓurface')});

    expect(() =>
      new MacroExpander([Bad]).transformToTransport(update([{component: 'Bad', id: 'b'}])),
    ).toThrow(A2uiValidationError);
  });

  it('keeps a failed invocation unexpanded and logs it under onError passthrough', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const [message] = new MacroExpander([Label]).transformToTransport(
      update([
        {component: 'Label', id: 'bad', text: 'Hi', weight: 2},
        {component: 'Label', id: 'ok', text: 'Ok'},
      ]),
    ) as unknown as Array<{updateComponents: {components: Array<Record<string, unknown>>}}>;

    expect(message.updateComponents.components.map(component => component['id'])).toEqual([
      'bad',
      'ok__text_1',
      'ok',
    ]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('wraps an error from render in A2uiValidationError under onError raise', () => {
    const Throws = defineMacro({
      name: 'Throws',
      render: (): ComponentBuilderNode => {
        throw new Error('boom');
      },
    });

    expect(() => lowerComponents([Throws], [{component: 'Throws', id: 't'}])).toThrow(
      /Failed to expand macro 'Throws' \(id="t"\): Error: boom/,
    );
  });
});

describe('MacroExpander.transformToInference', () => {
  it('returns the messages as they are', () => {
    const messages = update([{component: 'Text', id: 't', text: 'plain'}]);

    const lifted = new MacroExpander([Label]).transformToInference(messages);

    expect(lifted).toEqual(messages);
    expect(lifted).not.toBe(messages);
  });
});
