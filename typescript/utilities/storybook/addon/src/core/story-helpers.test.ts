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

import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {Catalog} from '@a2ui/web_core';
import {describe, expect, it, vi} from 'vitest';

import type {A2uiCatalogSchema} from './schema-resolver.js';
import {type A2uiSurfaceRenderer, createCatalogStoryHelpers} from './story-helpers.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');
const FOUNDATION_SCHEMA = JSON.parse(
  readFileSync(resolve(REPO_ROOT, 'catalogs/foundation/v1/catalog.json'), 'utf8'),
) as A2uiCatalogSchema;
const FOUNDATION_CATALOG = Catalog.fromJson(FOUNDATION_SCHEMA);

describe('createCatalogStoryHelpers', () => {
  it('supports initializing from either a Catalog instance or a raw catalogSchema and throws when neither is provided', () => {
    const fromCatalog = createCatalogStoryHelpers({catalog: FOUNDATION_CATALOG});
    const fromSchema = createCatalogStoryHelpers({catalogSchema: FOUNDATION_SCHEMA});

    expect(fromCatalog.catalogId).toBe(FOUNDATION_CATALOG.id);
    expect(fromSchema.catalogId).toBe(FOUNDATION_SCHEMA.catalogId);
    expect(Object.keys(fromCatalog.argTypes('Button'))).toEqual(
      Object.keys(fromSchema.argTypes('Button')),
    );

    expect(() => createCatalogStoryHelpers({})).toThrow(/catalog.*catalogSchema/i);
  });

  it('wraps surfaces with createSurface, updateComponents, and optional updateDataModel', () => {
    const helpers = createCatalogStoryHelpers({catalog: FOUNDATION_CATALOG});
    const withoutData = helpers.wrapSurface('btn-story', [{id: 'root', component: 'Button'}]);
    expect(withoutData).toEqual([
      {
        version: '1.0',
        createSurface: {surfaceId: 'btn-story', catalogId: FOUNDATION_CATALOG.id},
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'btn-story',
          components: [{id: 'root', component: 'Button'}],
        },
      },
    ]);

    const withData = helpers.wrapSurface('btn-story', [{id: 'root', component: 'Button'}], {
      clicked: false,
    });
    expect(withData).toHaveLength(3);
    expect(withData[2]).toEqual({
      version: '1.0',
      updateDataModel: {surfaceId: 'btn-story', path: '/', value: {clicked: false}},
    });

    const noIdHelpers = createCatalogStoryHelpers({
      catalogSchema: {components: {Box: {type: 'object', properties: {}}}},
    });
    expect(() => noIdHelpers.wrapSurface('s', [])).toThrow(/catalogId/i);
  });

  it('picks schema-typed props across strings, enums, unions, numbers, booleans, Actions, and skips excluded/structural props', () => {
    const helpers = createCatalogStoryHelpers({catalog: FOUNDATION_CATALOG});

    const buttonPicked = helpers.pickProps(
      'Button',
      {
        component: 'Ignored',
        child: 'ignored-child',
        variant: 'tonal',
        color: {light: '#ff0000', dark: '#aa0000'},
        leadingIcon: 'check',
        trailingIcon: '',
        disabled: true,
        visible: false,
        action: 'save_changes',
        unknownStoryOnlyArg: 'should-not-appear',
      },
      {exclude: ['leadingIcon']},
    );

    expect(buttonPicked).toEqual({
      variant: 'tonal',
      color: {light: '#ff0000', dark: '#aa0000'},
      disabled: true,
      visible: false,
      action: {event: {name: 'save_changes'}},
    });

    // Action objects pass through; empty strings are omitted.
    const actionObj = {event: {name: 'submit', context: {id: 7}}};
    expect(helpers.pickProps('Button', {action: actionObj})).toEqual({action: actionObj});
    expect(helpers.pickProps('Button', {action: '   '})).toEqual({});

    // Numbers accept finite numbers and parseable numeric strings, ignoring NaN/empty strings.
    const sliderPicked = helpers.pickProps('Slider', {
      min: 0,
      max: '100',
      step: '',
      value: 'not-a-number',
      disabled: 'not-a-bool',
    });
    expect(sliderPicked).toEqual({min: 0, max: 100});

    // Structural common_types (Child/ChildList/ComponentId) are skipped.
    const badgePicked = helpers.pickProps('Badge', {
      child: 'target_id',
      text: '9+',
      visible: true,
    });
    expect(badgePicked).toEqual({text: '9+', visible: true});

    const structuralHelpers = createCatalogStoryHelpers({
      catalogSchema: {
        catalogId: 'https://example.test/structural.json',
        components: {
          Popover: {
            type: 'object',
            properties: {
              component: {const: 'Popover'},
              anchor: {$ref: 'common_types.json#/$defs/ComponentId'},
              body: {$ref: 'common_types.json#/$defs/Child'},
              slots: {$ref: 'common_types.json#/$defs/ChildList'},
              open: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
            },
          },
        },
      },
    });
    expect(
      structuralHelpers.pickProps('Popover', {
        anchor: 'btn_1',
        body: 'panel_1',
        slots: ['a', 'b'],
        open: true,
      }),
    ).toEqual({open: true});

    // Preserves `@path` and `@call` dynamic binding objects across DynamicString, DynamicNumber, and DynamicBoolean.
    expect(
      helpers.pickProps('Button', {
        labelText: {'@path': '/button/label'},
        disabled: {'@call': 'not', args: {value: {'@path': '/ready'}}},
        visible: {'@path': '/showButton'},
      }),
    ).toEqual({
      labelText: {'@path': '/button/label'},
      disabled: {'@call': 'not', args: {value: {'@path': '/ready'}}},
      visible: {'@path': '/showButton'},
    });
    expect(
      helpers.pickProps('Slider', {
        value: {'@path': '/volume'},
        min: {'@call': 'minValue', args: {}},
        max: {unrelated: true},
      }),
    ).toEqual({
      value: {'@path': '/volume'},
      min: {'@call': 'minValue', args: {}},
    });
    expect(
      helpers.pickProps('Button', {
        labelText: {notABinding: true},
        visible: {notABinding: true},
      }),
    ).toEqual({});

    // Honors custom omitProps and includeStructuralRefs in pickProps and via defaultArgTypesOptions/componentMeta.
    expect(
      structuralHelpers.pickProps(
        'Popover',
        {anchor: 'btn_1', body: 'panel_1', open: true},
        {includeStructuralRefs: true, omitProps: new Set(['component'])},
      ),
    ).toEqual({anchor: 'btn_1', body: 'panel_1', open: true});

    const capturedRender: A2uiSurfaceRenderer<readonly unknown[]> = opts => (args, ctx) =>
      opts.buildMessages(args, ctx);
    const customOptionsHelpers = createCatalogStoryHelpers({
      catalogSchema: {
        catalogId: 'https://example.test/structural.json',
        $defs: {
          Accent: {type: 'string', enum: ['primary', 'secondary']},
        },
        components: {
          Popover: {
            type: 'object',
            properties: {
              component: {const: 'Popover'},
              child: {$ref: 'common_types.json#/$defs/Child'},
              accent: {$ref: '#/$defs/Accent'},
              title: {$ref: 'common_types.json#/$defs/DynamicString'},
            },
          },
        },
      },
      defaultArgTypesOptions: {
        omitProps: new Set(['component']),
        includeStructuralRefs: true,
        refOverrides: {
          Accent: {control: {type: 'inline-radio'}},
          title: {description: 'Default title description'},
        },
      },
      renderSurface: capturedRender,
    });
    const customMeta = customOptionsHelpers.componentMeta({
      component: 'Popover',
      argTypes: {
        refOverrides: {
          title: {description: 'Per-story title override'},
        },
      },
    });
    // Per-call refOverrides merge cleanly on top of defaultArgTypesOptions.refOverrides.
    expect(customMeta.argTypes['accent']?.control).toEqual({type: 'inline-radio'});
    expect(customMeta.argTypes['title']?.description).toBe('Per-story title override');
    expect(customMeta.argTypes['child']).toBeDefined();

    const customMessages = customMeta.render({child: 'body_1', accent: 'primary'}, {});
    const customRoot = (
      customMessages[1] as {updateComponents: {components: Array<Record<string, unknown>>}}
    ).updateComponents.components[0];
    expect(customRoot).toEqual({
      id: 'root',
      component: 'Popover',
      child: 'body_1',
      accent: 'primary',
    });
  });

  it('builds actionEvent payloads and componentDocs/storyDocs parameters cleanly', () => {
    const helpers = createCatalogStoryHelpers({catalog: FOUNDATION_CATALOG});

    expect(helpers.actionEvent('confirm')).toEqual({event: {name: 'confirm'}});
    expect(helpers.actionEvent('confirm', {force: true})).toEqual({
      event: {name: 'confirm', context: {force: true}},
    });
    expect(helpers.actionEvent('')).toBeUndefined();
    expect(helpers.actionEvent(123)).toBeUndefined();

    const compDocs = helpers.componentDocs('Button');
    expect(compDocs.docs.description.component.length).toBeGreaterThan(0);
    expect(helpers.componentDocs('Button', 'Custom override')).toEqual({
      docs: {description: {component: 'Custom override'}},
    });

    expect(helpers.storyDocs('Shows disabled state.', {source: {language: 'json'}})).toEqual({
      docs: {
        source: {language: 'json'},
        description: {story: 'Shows disabled state.'},
      },
    });
  });

  it('builds componentMeta with kebab-case default surfaceId, build overrides/deletions, parameters deep merge, and buildMessages escape hatch', () => {
    const capturedRender: A2uiSurfaceRenderer<readonly unknown[]> = opts => (args, ctx) =>
      opts.buildMessages(args, ctx);

    const helpers = createCatalogStoryHelpers({
      catalog: FOUNDATION_CATALOG,
      defaultArgTypesOptions: {includeEmptyOptionForOptionalSelect: true},
      renderSurface: capturedRender,
    });

    const onAction = vi.fn();
    const meta = {
      title: 'Feedback/ProgressIndicator',
      tags: ['autodocs'],
      ...helpers.componentMeta({
        component: 'ProgressIndicator',
        args: {variant: 'linear', value: 50, indeterminate: false},
        extraArgTypes: {
          indeterminate: {control: {type: 'boolean'}, description: 'Story-only toggle'},
        },
        parameters: {
          actions: {disable: false},
          docs: {canvas: {withToolbar: true}},
        },
        onAction,
        build: args => ({
          props: {
            // Returning `undefined` deletes a picked prop.
            value: args['indeterminate'] ? undefined : args['value'],
          },
          extraComponents: [{id: 'caption', component: 'Text', text: 'Loading'}],
          data: {progress: 0.5},
        }),
      }),
    };

    expect(meta.title).toBe('Feedback/ProgressIndicator');
    expect(meta.tags).toEqual(['autodocs']);
    expect(meta.argTypes?.['indeterminate']).toEqual({
      control: {type: 'boolean'},
      description: 'Story-only toggle',
    });

    // Deep merge preserves schema component description and scoped A2UI defaults alongside overrides.
    expect(meta.parameters.a2ui).toEqual({enabled: true, component: 'ProgressIndicator'});
    expect(meta.parameters.actions).toEqual({disable: false});
    expect(meta.parameters.docs.canvas).toEqual({withToolbar: true});
    expect(meta.parameters.docs.source.type).toBe('code');
    expect(meta.parameters.docs.source.language).toBe('json');
    expect(meta.parameters.toolbar.zoom).toEqual({hidden: true});
    expect((meta.parameters.docs['description'] as {component: string}).component).toBe(
      helpers.componentDocs('ProgressIndicator').docs.description.component,
    );

    const renderFn = meta.render as (
      args: Record<string, unknown>,
      ctx: Record<string, unknown>,
    ) => readonly unknown[];

    const determinateMessages = renderFn({variant: 'linear', value: 50, indeterminate: false}, {});
    expect(determinateMessages).toEqual([
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'progress-indicator-story',
          catalogId: FOUNDATION_CATALOG.id,
        },
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'progress-indicator-story',
          components: [
            {id: 'root', component: 'ProgressIndicator', variant: 'linear', value: 50},
            {id: 'caption', component: 'Text', text: 'Loading'},
          ],
        },
      },
      {
        version: '1.0',
        updateDataModel: {
          surfaceId: 'progress-indicator-story',
          path: '/',
          value: {progress: 0.5},
        },
      },
    ]);

    const indeterminateMessages = renderFn({variant: 'linear', value: 50, indeterminate: true}, {});
    const rootComp = (
      indeterminateMessages[1] as {updateComponents: {components: Array<Record<string, unknown>>}}
    ).updateComponents.components[0];
    expect(rootComp).toEqual({id: 'root', component: 'ProgressIndicator', variant: 'linear'});
    expect('value' in rootComp!).toBe(false);

    // Explicit buildMessages escape hatch bypasses default pickProps/build flow while keeping scoped defaults.
    const customMeta = helpers.componentMeta({
      component: 'Button',
      buildMessages: () => [{version: '1.0', custom: true}],
    });
    expect('title' in customMeta).toBe(false);
    expect('tags' in customMeta).toBe(false);
    expect(customMeta.parameters.a2ui).toEqual({enabled: true, component: 'Button'});
    expect(customMeta.parameters.actions).toEqual({disable: true});
    expect(customMeta.parameters.docs.canvas).toEqual({withToolbar: false});
    expect(customMeta.parameters.toolbar.zoom).toEqual({hidden: true});
    const customRender = customMeta.render;
    expect(customRender({}, {})).toEqual([{version: '1.0', custom: true}]);
  });

  it('throws when componentMeta() is called without renderSurface configured', () => {
    const helpers = createCatalogStoryHelpers({catalog: FOUNDATION_CATALOG});
    expect(() =>
      helpers.componentMeta({
        component: 'Button',
      }),
    ).toThrow(/renderSurface/i);
  });
});
