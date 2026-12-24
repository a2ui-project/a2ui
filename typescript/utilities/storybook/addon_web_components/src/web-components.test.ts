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

import type {LitComponentApi} from '@a2ui/lit';
import {type A2uiStoryRenderContext, transformA2uiStorySource} from '@a2ui/storybook-addon';
import {
  Catalog,
  type ComponentNode,
  copyLoadedDefinition,
  effect,
  getValue,
  isSignal,
  ResolvedBinding,
} from '@a2ui/web_core';
import type {A2uiWebComponentElement} from '@a2ui/web_core/universal';
import {UPDATE_STORY_ARGS} from 'storybook/internal/core-events';
import {addons} from 'storybook/preview-api';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {A2uiStoryHostElement, createCatalogStoryHelpers, renderA2uiSurface} from './index.js';

function resolvePropValue(value: unknown): unknown {
  if (value instanceof ResolvedBinding) {
    return value.value;
  }
  if (isSignal(value)) {
    return getValue(value);
  }
  return value;
}

class TestButtonElement extends HTMLElement implements A2uiWebComponentElement {
  private _node: ComponentNode | undefined;
  private stopEffect: (() => void) | undefined;

  get node(): ComponentNode | undefined {
    return this._node;
  }

  set node(value: ComponentNode | undefined) {
    this._node = value;
    this.bindNode();
  }

  connectedCallback(): void {
    this.bindNode();
  }

  disconnectedCallback(): void {
    this.stopEffect?.();
    this.stopEffect = undefined;
  }

  private bindNode(): void {
    this.stopEffect?.();
    this.stopEffect = undefined;
    if (!this._node) {
      return;
    }
    const currentNode = this._node;
    this.stopEffect = effect(() => {
      const props = getValue(currentNode.props);
      const label = resolvePropValue(props['labelText']);
      const variant = resolvePropValue(props['variant']);
      const checked = resolvePropValue(props['checked']);
      const indeterminate = resolvePropValue(props['indeterminate']);
      const action = props['action'];

      this.setAttribute('data-variant', typeof variant === 'string' ? variant : '');
      this.setAttribute('data-checked', String(Boolean(checked)));
      this.setAttribute('data-indeterminate', String(Boolean(indeterminate)));
      this.textContent = typeof label === 'string' ? label : '';
      this.onclick =
        typeof action === 'function'
          ? () => {
              (action as () => void)();
            }
          : null;
    });
  }
}

if (!customElements.get('test-a2ui-button')) {
  customElements.define('test-a2ui-button', TestButtonElement);
}

function createTestSchemaCatalog(): Catalog<LitComponentApi> {
  const baseCatalog = Catalog.fromJson({
    catalogId: 'https://example.test/wc-story-catalog.json',
    protocolVersion: '1.0',
    components: {
      Button: {
        type: 'object',
        description: 'Interactive button component.',
        properties: {
          component: {const: 'Button'},
          labelText: {$ref: 'common_types.json#/$defs/DynamicString'},
          variant: {
            type: 'string',
            enum: ['filled', 'outlined'],
            default: 'filled',
          },
          disabled: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
          action: {$ref: 'common_types.json#/$defs/Action'},
        },
        required: ['component', 'labelText'],
      },
      Toggle: {
        type: 'object',
        description: 'Two-way bound toggle component.',
        properties: {
          component: {const: 'Toggle'},
          labelText: {$ref: 'common_types.json#/$defs/DynamicString'},
          checked: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
          indeterminate: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
        },
      },
    },
  });

  const buttonApi = baseCatalog.components.get('Button');
  const toggleApi = baseCatalog.components.get('Toggle');
  if (!buttonApi || !toggleApi) {
    throw new Error('Expected test catalog components Button and Toggle to exist.');
  }

  const buttonImpl: LitComponentApi = {
    ...buttonApi,
    tagName: 'test-a2ui-button',
    element: TestButtonElement,
  };
  copyLoadedDefinition(buttonApi, buttonImpl);
  const toggleImpl: LitComponentApi = {
    ...toggleApi,
    tagName: 'test-a2ui-button',
    element: TestButtonElement,
  };
  copyLoadedDefinition(toggleApi, toggleImpl);

  return baseCatalog.withEntries([buttonImpl, toggleImpl], []);
}

function createFakeChannel(): {
  channel: ReturnType<typeof addons.getChannel>;
  emitted: Array<{eventName: string; payload: unknown}>;
} {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const emitted: Array<{eventName: string; payload: unknown}> = [];
  const channel = {
    emit(eventName: string, payload: unknown) {
      emitted.push({eventName, payload});
      for (const listener of listeners.get(eventName) ?? []) {
        listener(payload);
      }
    },
    on(eventName: string, listener: (...args: unknown[]) => void) {
      let set = listeners.get(eventName);
      if (!set) {
        set = new Set();
        listeners.set(eventName, set);
      }
      set.add(listener);
    },
    off(eventName: string, listener: (...args: unknown[]) => void) {
      listeners.get(eventName)?.delete(listener);
    },
  };
  return {
    channel: channel as unknown as ReturnType<typeof addons.getChannel>,
    emitted,
  };
}

describe('@a2ui/storybook-addon-web-components', () => {
  let previousChannel: ReturnType<typeof addons.getChannel> | undefined;

  beforeEach(() => {
    document.body.innerHTML = '';
    try {
      previousChannel = addons.getChannel();
    } catch {
      previousChannel = undefined;
    }
  });

  afterEach(() => {
    document.body.innerHTML = '';
    if (previousChannel) {
      addons.setChannel(previousChannel);
    }
  });

  it('mounts <a2ui-story-host>, renders <a2ui-surface>, and exposes A2UI JSON via transformA2uiStorySource', async () => {
    const catalog = createTestSchemaCatalog();
    const renderFn = renderA2uiSurface<{label: string; variant: string}, LitComponentApi>({
      catalogs: [catalog],
      buildMessages: args => [
        {version: '1.0', createSurface: {surfaceId: 'btn-story', catalogId: catalog.id}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'btn-story',
            components: [
              {
                id: 'root',
                component: 'Button',
                labelText: args.label,
                variant: args.variant,
              },
            ],
          },
        },
      ],
    });

    const container = document.createElement('div');
    document.body.appendChild(container);

    const host = renderFn(
      {label: 'Click me', variant: 'outlined'},
      {id: 'actions-button--default', args: {label: 'Click me', variant: 'outlined'}},
    );
    expect(host).toBeInstanceOf(A2uiStoryHostElement);
    expect(host.tagName.toLowerCase()).toBe('a2ui-story-host');

    container.replaceChildren(host);
    expect(await host.updateComplete).toBe(true);

    const surfaces = host.querySelectorAll('a2ui-surface');
    expect(surfaces.length).toBe(1);
    const renderedButton = surfaces[0]!.querySelector('test-a2ui-button');
    expect(renderedButton).not.toBeNull();
    expect(renderedButton?.textContent).toBe('Click me');
    expect(renderedButton?.getAttribute('data-variant')).toBe('outlined');
    expect(host.querySelector('[role="alert"][data-a2ui-story-error]')).toBeNull();

    const transformed = transformA2uiStorySource('<a2ui-story-host></a2ui-story-host>', {
      id: 'actions-button--default',
      args: {label: 'Updated label', variant: 'filled'},
      originalStoryFn: renderFn,
    });
    expect(JSON.parse(transformed)).toEqual([
      {version: '1.0', createSurface: {surfaceId: 'btn-story', catalogId: catalog.id}},
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'btn-story',
          components: [
            {
              id: 'root',
              component: 'Button',
              labelText: 'Updated label',
              variant: 'filled',
            },
          ],
        },
      },
    ]);

    // Disconnecting tears down the runtime and clears child DOM nodes.
    container.replaceChildren();
    expect(host.controller).toBeUndefined();
    expect(host.querySelectorAll('a2ui-surface').length).toBe(0);
    expect(host.querySelectorAll('[data-a2ui-story-error]').length).toBe(0);
  });

  it('renders inline [role="alert"][data-a2ui-story-error] banner on malformed messages and clears it when valid messages replace them', async () => {
    const catalog = createTestSchemaCatalog();
    const container = document.createElement('div');
    document.body.appendChild(container);

    const host = document.createElement('a2ui-story-host') as A2uiStoryHostElement;
    host.catalogs = [catalog];
    host.messages = [{version: '1.0', unknownOperation: {}}];
    container.replaceChildren(host);
    await host.updateComplete;

    const alerts = host.querySelectorAll('[role="alert"][data-a2ui-story-error]');
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.textContent?.trim().length).toBeGreaterThan(0);
    expect(host.querySelectorAll('a2ui-surface').length).toBe(0);

    // Replacing malformed messages with valid messages clears the error banner and renders <a2ui-surface>.
    host.messages = [
      {version: '1.0', createSurface: {surfaceId: 'recovered', catalogId: catalog.id}},
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'recovered',
          components: [
            {id: 'root', component: 'Button', labelText: 'Recovered', variant: 'filled'},
          ],
        },
      },
    ];
    await host.updateComplete;

    expect(host.querySelectorAll('[role="alert"][data-a2ui-story-error]').length).toBe(0);
    const surfaces = host.querySelectorAll('a2ui-surface');
    expect(surfaces.length).toBe(1);
    expect(surfaces[0]!.querySelector('test-a2ui-button')?.textContent).toBe('Recovered');
  });

  it('reuses the exact same <a2ui-story-host> and SurfaceModel across arg updates, coalesces two-way @path mutations, and resets on storyId change', async () => {
    const {channel, emitted} = createFakeChannel();
    addons.setChannel(channel);

    const catalog = createTestSchemaCatalog();
    const canvasElement = document.createElement('div');
    document.body.appendChild(canvasElement);

    const renderFn = renderA2uiSurface<{checked: boolean; indeterminate: boolean}, LitComponentApi>(
      {
        buildMessages: args => [
          {version: '1.0', createSurface: {surfaceId: 'toggle-story', catalogId: catalog.id}},
          {
            version: '1.0',
            updateComponents: {
              surfaceId: 'toggle-story',
              components: [
                {
                  id: 'root',
                  component: 'Toggle',
                  labelText: 'Enable feature',
                  checked: {'@path': '/checked'},
                  indeterminate: {'@path': '/indeterminate'},
                },
              ],
            },
          },
          {
            version: '1.0',
            updateDataModel: {
              surfaceId: 'toggle-story',
              path: '/',
              value: {checked: args.checked, indeterminate: args.indeterminate},
            },
          },
        ],
      },
    );

    const args1 = {checked: false, indeterminate: false};
    const host1 = renderFn(args1, {
      id: 'inputs-toggle--default',
      args: args1,
      canvasElement,
      parameters: {a2ui: {catalogs: [catalog]}},
    });
    canvasElement.replaceChildren(host1);
    await host1.updateComplete;

    const controller1 = host1.controller;
    const surface1 = controller1?.surface;
    const surfaceEl1 = host1.querySelector('a2ui-surface');
    expect(controller1).toBeDefined();
    expect(surface1).toBeDefined();
    expect(surfaceEl1).not.toBeNull();
    expect(surfaceEl1?.querySelector('test-a2ui-button')?.getAttribute('data-checked')).toBe(
      'false',
    );

    // Updating args on the same canvasElement reuses the exact same host, <a2ui-surface>, controller, and SurfaceModel.
    const args2 = {checked: true, indeterminate: false};
    const host2 = renderFn(args2, {
      id: 'inputs-toggle--default',
      args: args2,
      canvasElement,
      parameters: {a2ui: {catalogs: [catalog]}},
    });
    expect(host2).toBe(host1);
    await host2.updateComplete;

    expect(host2.controller).toBe(controller1);
    expect(host2.controller?.surface).toBe(surface1);
    expect(host2.querySelector('a2ui-surface')).toBe(surfaceEl1);
    expect(surfaceEl1?.querySelector('test-a2ui-button')?.getAttribute('data-checked')).toBe(
      'true',
    );

    // Synchronous two-way @path mutations coalesce into a single UPDATE_STORY_ARGS emission.
    emitted.length = 0;
    surface1!.dataModel.set('/checked', false);
    surface1!.dataModel.set('/indeterminate', true);
    await Promise.resolve();

    const updateEvents = emitted.filter(entry => entry.eventName === UPDATE_STORY_ARGS);
    expect(updateEvents).toEqual([
      {
        eventName: UPDATE_STORY_ARGS,
        payload: {
          storyId: 'inputs-toggle--default',
          updatedArgs: {checked: false, indeterminate: true},
        },
      },
    ]);

    // Record an action entry on story 1 before switching storyId on the same canvasElement.
    await surface1!.dispatchAction({name: 'toggle_clicked', context: {}}, 'root');
    expect(host1.controller?.state.actions.length).toBe(1);

    // Changing storyId on the same canvasElement keeps the host element but resets controller and actions.
    const args3 = {checked: false, indeterminate: false};
    const host3 = renderFn(args3, {
      id: 'inputs-toggle--indeterminate',
      args: args3,
      canvasElement,
      parameters: {a2ui: {catalogs: [catalog]}},
    });
    expect(host3).toBe(host1);
    await host3.updateComplete;

    expect(host3.controller).toBeDefined();
    expect(host3.controller).not.toBe(controller1);
    expect(host3.controller?.surface).not.toBe(surface1);
    expect(host3.controller?.state.actions).toEqual([]);
  });

  it('supports createCatalogStoryHelpers({catalog}) end-to-end with componentMeta, argTypes, build overrides, action wrapping, and docs helpers', async () => {
    const catalog = createTestSchemaCatalog();
    const helpers = createCatalogStoryHelpers({catalog});
    const onAction = vi.fn();

    const meta = helpers.componentMeta({
      title: 'Actions/Button',
      component: 'Button',
      args: {
        labelText: 'Save',
        variant: 'filled',
        action: 'save_changes',
        useDefaultVariant: false,
      },
      extraArgTypes: {
        useDefaultVariant: {control: {type: 'boolean'}},
      },
      parameters: {
        docs: {
          ...helpers.storyDocs('Primary action button story.').docs,
        },
      },
      onAction,
      build: args => ({
        props: {
          variant: args['useDefaultVariant'] ? undefined : args['variant'],
        },
      }),
    });

    expect(meta.title).toBe('Actions/Button');
    expect(meta.argTypes?.['labelText']).toMatchObject({control: {type: 'text'}});
    expect(meta.argTypes?.['variant']).toMatchObject({
      control: {type: 'select'},
      options: ['filled', 'outlined'],
    });
    expect(meta.argTypes?.['action']).toMatchObject({
      control: {type: 'text'},
      table: {category: 'Actions'},
    });
    expect(helpers.componentDocs('Button')).toEqual({
      docs: {description: {component: 'Interactive button component.'}},
    });
    expect(helpers.storyDocs('Inline story summary.')).toEqual({
      docs: {description: {story: 'Inline story summary.'}},
    });
    const docsParams = meta.parameters?.['docs'] as {
      description?: {component?: string; story?: string};
    };
    expect(docsParams.description).toEqual({
      component: 'Interactive button component.',
      story: 'Primary action button story.',
    });

    const container = document.createElement('div');
    document.body.appendChild(container);

    const renderMeta = meta.render as unknown as (
      args: Record<string, unknown>,
      context: A2uiStoryRenderContext,
    ) => A2uiStoryHostElement;

    const initialArgs = {
      labelText: 'Save',
      variant: 'outlined',
      action: 'save_changes',
      useDefaultVariant: false,
    };
    const host = renderMeta(initialArgs, {
      id: 'actions-button--default',
      args: initialArgs,
      canvasElement: container,
      parameters: {a2ui: {catalogs: [catalog]}},
    });
    container.replaceChildren(host);
    await host.updateComplete;

    expect(host.querySelectorAll('a2ui-surface').length).toBe(1);
    const buttonEl = host.querySelector('test-a2ui-button') as HTMLElement | null;
    expect(buttonEl).not.toBeNull();
    expect(buttonEl?.textContent).toBe('Save');
    expect(buttonEl?.getAttribute('data-variant')).toBe('outlined');

    // Triggering the rendered component invokes the auto-wrapped `{event: {name: 'save_changes'}}` action.
    buttonEl!.click();
    await vi.waitFor(() => expect(onAction).toHaveBeenCalledTimes(1));
    expect(onAction.mock.calls[0]?.[0]).toMatchObject({
      name: 'save_changes',
      sourceComponentId: 'root',
    });

    // Returning `undefined` from `build` deletes the `variant` prop from the emitted component.
    const overrideArgs = {
      labelText: 'Save',
      variant: 'outlined',
      action: 'save_changes',
      useDefaultVariant: true,
    };
    renderMeta(overrideArgs, {
      id: 'actions-button--default',
      args: overrideArgs,
      canvasElement: container,
      parameters: {a2ui: {catalogs: [catalog]}},
    });
    await host.updateComplete;

    const wireJson = JSON.parse(host.controller?.state.wireJson ?? '[]') as Array<{
      updateComponents?: {components: Array<Record<string, unknown>>};
    }>;
    const rootComp = wireJson[1]?.updateComponents?.components[0];
    expect(rootComp).toEqual({
      id: 'root',
      component: 'Button',
      labelText: 'Save',
      action: {event: {name: 'save_changes'}},
    });
    expect('variant' in rootComp!).toBe(false);
  });
});
