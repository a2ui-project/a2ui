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

import * as assert from 'node:assert';
import {describe, it} from 'node:test';
import {promises as fsPromises, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {z} from 'zod';
import {A2uiCatalogError, A2uiValidationError} from '../errors.js';
import {Catalog} from './types.js';
import {convertFunctionArgsJsonSchemaToZod, isShorthandParameterMap} from './schema_loader.js';
import {analyzeChildRefSchema} from './reference-map.js';
import {V10_CHILD_REF_OPTIONS} from '../v1_0/standard_defs.js';
import {STRICT_VALIDATION} from '../validation/integrity-checker.js';
import {PayloadValidator} from '../validation/payload-validator.js';

describe('Catalog.fromJson & schema_loader', () => {
  const basicCatalogPath = resolve(process.cwd(), '../../../catalogs/basic/v0_9_1/catalog.json');
  const basicCatalogJson = JSON.parse(readFileSync(basicCatalogPath, 'utf-8'));

  it('loads basic catalog successfully and dynamically resolves weight and accessibility', () => {
    const catalog = Catalog.fromJson(basicCatalogJson, '0.9');

    assert.strictEqual(
      catalog.id,
      'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json',
    );
    assert.ok(catalog.components.size > 0);

    // Text component
    const textComp = catalog.components.get('Text');
    assert.ok(textComp);
    assert.strictEqual(textComp.name, 'Text');
    assert.ok(textComp.schema instanceof z.ZodObject);

    // Verify envelope fields ('component', 'id') are omitted
    const textShape = (textComp.schema as z.ZodObject<any>).shape;
    assert.strictEqual(textShape.id, undefined);
    assert.strictEqual(textShape.component, undefined);

    // Verify text property exists and validates strings & data bindings
    assert.ok(textShape.text);
    const validText = textComp.schema.safeParse({text: 'Hello World'});
    assert.strictEqual(validText.success, true);

    const validBinding = textComp.schema.safeParse({
      text: {path: '/user/name'},
    });
    assert.strictEqual(validBinding.success, true);

    // Verify weight is dynamically resolved from #/$defs/CatalogComponentCommon
    assert.ok(textShape.weight);
    const validWeight = textComp.schema.safeParse({text: 'Hello', weight: 2});
    assert.strictEqual(validWeight.success, true);

    // Verify accessibility is dynamically resolved from common_types.json#/$defs/ComponentCommon
    assert.ok(textShape.accessibility);
    const validAccessibility = textComp.schema.safeParse({
      text: 'Hello',
      accessibility: {label: 'Heading text'},
    });
    assert.strictEqual(validAccessibility.success, true);

    // Row component with ChildList
    const rowComp = catalog.components.get('Row');
    assert.ok(rowComp);
    const rowShape = (rowComp.schema as z.ZodObject<any>).shape;
    assert.ok(rowShape.children);

    const validChildren = rowComp.schema.safeParse({
      children: ['c1', 'c2'],
    });
    assert.strictEqual(validChildren.success, true);

    // Button component with Action
    const btnComp = catalog.components.get('Button');
    assert.ok(btnComp);
    const btnShape = (btnComp.schema as z.ZodObject<any>).shape;
    assert.ok(btnShape.action);

    const validAction = btnComp.schema.safeParse({
      child: 'txt1',
      action: {event: {name: 'click_me'}},
    });
    assert.strictEqual(validAction.success, true);
  });

  it('resolves the Checkable mixin referenced from an external document', () => {
    // Checkable arrives as an allOf $ref into common_types.json, a document the loader never
    // reads. It used to fall through every branch and be discarded without an error, taking
    // `checks` off every input component with it.
    const catalog = Catalog.fromJson(basicCatalogJson);

    for (const name of [
      'Button',
      'TextField',
      'CheckBox',
      'ChoicePicker',
      'Slider',
      'DateTimeInput',
    ]) {
      const comp = catalog.components.get(name);
      assert.ok(comp, `${name} is missing from the basic catalog`);
      const shape = (comp.schema as z.ZodObject<any>).shape;
      assert.ok(shape.checks, `${name} lost its checks property`);
    }

    const button = catalog.components.get('Button');
    assert.ok(button);
    const withChecks = button.schema.safeParse({
      child: 'txt1',
      action: {event: {name: 'submit'}},
      checks: [{condition: {path: '/form/valid'}, message: 'This field is required'}],
    });
    assert.strictEqual(withChecks.success, true);

    // The property is typed, not a free-form escape hatch.
    const badChecks = button.schema.safeParse({
      child: 'txt1',
      action: {event: {name: 'submit'}},
      checks: 'always',
    });
    assert.strictEqual(badChecks.success, false);
  });

  it('resolves an external mixin written as a relative reference', () => {
    // v1.0 catalogs spell the same reference without the absolute URL prefix.
    const catalog = Catalog.fromJson({
      catalogId: 'test_relative_checkable',
      protocolVersion: '1.0',
      components: {
        Input: {
          type: 'object',
          allOf: [
            {$ref: 'common_types.json#/$defs/Checkable'},
            {type: 'object', properties: {label: {type: 'string'}}},
          ],
        },
      },
    } as any);

    const input = catalog.components.get('Input');
    assert.ok(input);
    const shape = (input.schema as z.ZodObject<any>).shape;
    assert.ok(shape.checks);
    assert.ok(shape.label);
  });

  it('resolves the Child reference from common_types.json', () => {
    const v10BasicCatalogPath = resolve(process.cwd(), '../../../catalogs/basic/v1/catalog.json');
    const v10BasicCatalogJson = JSON.parse(readFileSync(v10BasicCatalogPath, 'utf-8'));
    const catalog = Catalog.fromJson(v10BasicCatalogJson);

    // The regression was not that the description stamp went missing, but that
    // `analyzeChildRefSchema` stopped reporting these properties as child references at
    // all, which silently emptied the reference map for v1.0. Assert the outcome, and the
    // stamp only as a secondary detail.
    const expectedChildProps: ReadonlyArray<readonly [string, string]> = [
      ['Card', 'child'],
      ['Button', 'child'],
      ['Modal', 'trigger'],
      ['Modal', 'content'],
    ];

    for (const [componentName, propName] of expectedChildProps) {
      const component = catalog.components.get(componentName);
      assert.ok(component, `${componentName} is missing from the v1.0 basic catalog`);

      const shape = (component.schema as z.ZodObject<any>).shape;
      const prop = shape[propName];
      assert.ok(prop, `${componentName}.${propName} is missing`);

      const analysis = analyzeChildRefSchema(prop, V10_CHILD_REF_OPTIONS);
      assert.equal(
        analysis.isChild,
        true,
        `${componentName}.${propName} is not recognised as a child reference`,
      );
      assert.ok(
        prop.description?.includes('REF:common_types.json#/$defs/Child'),
        `${componentName}.${propName} lost its REF description stamp`,
      );
    }
  });

  it('ignores an external reference that names no canonical protocol type in a v0.9 catalog', () => {
    const catalog = Catalog.fromJson({
      catalogId: 'test_unknown_external_ref',
      components: {
        Widget: {
          type: 'object',
          allOf: [
            {$ref: 'other_document.json#/$defs/NotAProtocolType'},
            {type: 'object', properties: {label: {type: 'string'}}},
          ],
        },
      },
    } as any);

    assert.strictEqual(catalog.protocolVersion, '0.9');
    const widget = catalog.components.get('Widget');
    assert.ok(widget);
    const shape = (widget.schema as z.ZodObject<any>).shape;
    assert.deepStrictEqual(Object.keys(shape), ['label']);
  });

  describe('v1.0 external $ref targets', () => {
    const rejects = (catalog: Record<string, unknown>, ref: string, pointer: string) =>
      assert.throws(
        () =>
          Catalog.fromJson({catalogId: 'test_external_ref', protocolVersion: '1.0', ...catalog}),
        (err: unknown) =>
          err instanceof A2uiCatalogError &&
          err.message ===
            `Unsupported external $ref '${ref}' at ${pointer}: a v1.0 catalog may only ` +
              'reference its own components and functions (#/...) or common_types.json.',
      );

    it('rejects a relative reference to a component of another catalog', () => {
      rejects(
        {
          components: {
            FancyText: {
              type: 'object',
              allOf: [{$ref: 'basic_catalog.json#/components/Text'}],
              properties: {component: {const: 'FancyText'}},
              required: ['component'],
            },
          },
        },
        'basic_catalog.json#/components/Text',
        '/components/FancyText/allOf/0/$ref',
      );
    });

    it('rejects an absolute URI reference to another catalog', () => {
      const ref =
        'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json#/components/Button';
      rejects(
        {
          components: {
            FancyButton: {
              type: 'object',
              properties: {component: {const: 'FancyButton'}, action: {$ref: ref}},
            },
          },
        },
        ref,
        '/components/FancyButton/properties/action/$ref',
      );
    });

    it('rejects a catalog.json reference that is not the bare envelope placeholder', () => {
      rejects(
        {
          components: {
            Widget: {
              type: 'object',
              properties: {component: {const: 'Widget'}, child: {$ref: 'foo/catalog.json#/x'}},
            },
          },
        },
        'foo/catalog.json#/x',
        '/components/Widget/properties/child/$ref',
      );
    });

    it('rejects an external reference nested in function arguments', () => {
      rejects(
        {
          functions: {
            formatBadge: {
              type: 'object',
              returnType: 'string',
              properties: {
                '@call': {const: 'formatBadge'},
                args: {
                  type: 'object',
                  properties: {value: {$ref: 'other_catalog.json#/functions/formatString'}},
                },
              },
            },
          },
        },
        'other_catalog.json#/functions/formatString',
        '/functions/formatBadge/properties/args/properties/value/$ref',
      );
    });

    it('rejects an external reference in $defs and escapes the pointer', () => {
      rejects(
        {
          $defs: {'a/b~c': {anyOf: [{$ref: 'other_catalog.json#/$defs/Thing'}]}},
        },
        'other_catalog.json#/$defs/Thing',
        '/$defs/a~1b~0c/anyOf/0/$ref',
      );
    });

    it('accepts local, catalog.json and common_types.json references', () => {
      const catalog = Catalog.fromJson({
        catalogId: 'test_allowed_refs',
        protocolVersion: '1.0',
        components: {
          Label: {
            type: 'object',
            allOf: [{$ref: 'common_types.json#/$defs/Checkable'}],
            properties: {
              component: {const: 'Label'},
              text: {$ref: 'common_types.json#/$defs/DynamicString'},
              caption: {
                $ref: 'https://a2ui.org/specification/v1_0/common_types.json#/$defs/DynamicString',
              },
              child: {$ref: 'catalog.json#/$defs/anyComponent'},
            },
          },
          Wrapper: {
            type: 'object',
            allOf: [{$ref: '#/components/Label'}],
            properties: {component: {const: 'Wrapper'}},
          },
        },
      });

      assert.deepStrictEqual([...catalog.components.keys()], ['Label', 'Wrapper']);
    });

    it('does not apply to a v0.9 catalog', () => {
      const catalog = Catalog.fromJson(
        {
          catalogId: 'test_v09_external_ref',
          components: {
            FancyText: {
              type: 'object',
              allOf: [
                {$ref: 'basic_catalog.json#/components/Text'},
                {type: 'object', properties: {badge: {type: 'string'}}},
              ],
            },
          },
        },
        '0.9',
      );

      assert.ok(catalog.components.get('FancyText'));
    });
  });

  it('is catalog-agnostic and does not inject weight into custom catalogs lacking weight in $defs', () => {
    const customCatalog = {
      catalogId: 'https://example.com/custom_catalog.json',
      components: {
        CustomButton: {
          type: 'object',
          allOf: [
            {
              $ref: 'https://a2ui.org/specification/v0_9/common_types.json#/$defs/ComponentCommon',
            },
            {
              properties: {
                label: {type: 'string'},
              },
              required: ['label'],
            },
          ],
        },
      },
    };

    const catalog = Catalog.fromJson(customCatalog, '0.9');
    const btn = catalog.components.get('CustomButton');
    assert.ok(btn);

    const shape = (btn.schema as z.ZodObject<any>).shape;
    // Protocol accessibility is present
    assert.ok(shape.accessibility);
    assert.ok(shape.label);
    // weight is NOT present in custom catalog without CatalogComponentCommon
    assert.strictEqual(shape.weight, undefined);
  });

  it('safely converts non-string enums and handles defensive prop schemas', () => {
    const catalogWithEnums = {
      catalogId: 'https://example.com/enum_catalog.json',
      components: {
        EnumWidget: {
          properties: {
            numEnum: {enum: [1, 2, 3]},
            singleEnum: {enum: ['only_one']},
            invalidProp: null,
          },
        },
      },
    };

    const catalog = Catalog.fromJson(catalogWithEnums, '0.9');
    const widget = catalog.components.get('EnumWidget');
    assert.ok(widget);

    const valid = widget.schema.safeParse({numEnum: 2, singleEnum: 'only_one'});
    assert.strictEqual(valid.success, true);

    const invalid = widget.schema.safeParse({numEnum: 99});
    assert.strictEqual(invalid.success, false);
  });

  it('filters non-string elements from allowedParents and allowedChildren', () => {
    const catalogJson = {
      catalogId: 'https://example.com/sanitized_hierarchy_catalog.json',
      components: {
        StrictNode: {
          properties: {id: {type: 'string'}},
          allowedParents: ['ParentValid', 123, null],
          allowedChildren: ['ChildValid', false, {}],
        },
      },
    };

    const catalog = Catalog.fromJson(catalogJson, '0.9');
    const comp = catalog.components.get('StrictNode');
    assert.ok(comp);
    assert.deepStrictEqual(comp.allowedParents, ['ParentValid']);
    assert.deepStrictEqual(comp.allowedChildren, ['ChildValid']);
  });

  it('applies passthrough when additionalProperties is a schema object', () => {
    const catalogJson = {
      catalogId: 'https://example.com/add_props_catalog.json',
      components: {
        FlexibleCard: {
          type: 'object',
          properties: {
            title: {type: 'string'},
          },
          required: ['title'],
          additionalProperties: {type: 'string'},
        },
      },
    };

    const catalog = Catalog.fromJson(catalogJson, '0.9');
    const card = catalog.components.get('FlexibleCard');
    assert.ok(card);
    const result = card.schema.safeParse({
      title: 'Valid title',
      extraField: 'any string value',
    });
    assert.strictEqual(result.success, true);
  });

  it('preserves component and id properties in theme schemas', () => {
    const catalogJson = {
      catalogId: 'https://example.com/theme_props_catalog.json',
      components: {},
      theme: {
        type: 'object',
        properties: {
          id: {type: 'string'},
          component: {type: 'string'},
          primaryColor: {type: 'string'},
        },
        required: ['id', 'component', 'primaryColor'],
      },
    };

    const catalog = Catalog.fromJson(catalogJson, '0.9');
    assert.ok(catalog.themeSchema);
    const result = catalog.themeSchema.safeParse({
      id: 'theme-1',
      component: 'DarkTheme',
      primaryColor: '#000',
    });
    assert.strictEqual(result.success, true);
  });

  it('applies passthrough when unevaluatedProperties is true or a schema object', () => {
    const catalogJson = {
      catalogId: 'https://example.com/uneval_props_catalog.json',
      components: {
        OpenCard: {
          type: 'object',
          properties: {
            title: {type: 'string'},
          },
          unevaluatedProperties: true,
        },
        SchemaCard: {
          type: 'object',
          properties: {
            title: {type: 'string'},
          },
          unevaluatedProperties: {type: 'number'},
        },
        StrictCard: {
          type: 'object',
          properties: {
            title: {type: 'string'},
          },
          unevaluatedProperties: false,
        },
      },
    };

    const catalog = Catalog.fromJson(catalogJson, '0.9');
    const openCard = catalog.components.get('OpenCard');
    const schemaCard = catalog.components.get('SchemaCard');
    const strictCard = catalog.components.get('StrictCard');

    assert.ok(openCard);
    assert.ok(schemaCard);
    assert.ok(strictCard);

    assert.strictEqual(openCard.schema.safeParse({title: 'A', extra: 'allowed'}).success, true);
    assert.strictEqual(schemaCard.schema.safeParse({title: 'B', extra: 123}).success, true);
    assert.strictEqual(strictCard.schema.safeParse({title: 'C', extra: 'rejected'}).success, false);
  });

  it('converts multi-branch oneOf unions to z.union', () => {
    const catalogJson = {
      $id: 'https://example.com/union-cat',
      title: 'Union Catalog',
      components: {
        FlexibleInput: {
          type: 'object',
          properties: {
            value: {
              oneOf: [{type: 'string'}, {type: 'number'}, {type: 'boolean'}],
            },
          },
          required: ['value'],
        },
      },
    };

    const catalog = Catalog.fromJson(catalogJson, '0.9');
    const inputComp = catalog.components.get('FlexibleInput');
    assert.ok(inputComp);

    assert.strictEqual(inputComp.schema.safeParse({value: 'hello'}).success, true);
    assert.strictEqual(inputComp.schema.safeParse({value: 42}).success, true);
    assert.strictEqual(inputComp.schema.safeParse({value: true}).success, true);
    assert.strictEqual(inputComp.schema.safeParse({value: {invalid: 'obj'}}).success, false);
  });

  it('rejects a missing required property whose schema accepts any value', () => {
    const catalog = Catalog.fromJson(
      {
        catalogId: 'https://example.com/any_required.json',
        components: {
          Holder: {
            type: 'object',
            properties: {component: {const: 'Holder'}, payload: {description: 'Anything.'}},
            required: ['payload'],
          },
        },
        functions: {
          required: {
            properties: {
              call: {const: 'required'},
              args: {
                type: 'object',
                properties: {value: {description: 'The value to check.'}},
                required: ['value'],
              },
            },
          },
        },
      },
      '0.9',
    );
    const args = catalog.functions.get('required')!.schema;
    assert.strictEqual(args.safeParse({value: null}).success, true);
    assert.strictEqual(args.safeParse({value: {nested: 1}}).success, true);
    assert.strictEqual(args.safeParse({}).success, false);

    const holder = catalog.components.get('Holder')!.schema;
    assert.strictEqual(holder.safeParse({payload: 0}).success, true);
    assert.strictEqual(holder.safeParse({}).success, false);
  });

  it('applies the default of an optional function argument that is missing', () => {
    const catalog = Catalog.fromJson({
      catalogId: 'https://example.com/fn_defaults_catalog.json',
      protocolVersion: '1.0',
      components: {},
      functions: {
        quote: {
          type: 'object',
          properties: {
            '@call': {const: 'quote'},
            args: {
              type: 'object',
              properties: {
                symbol: {type: 'string'},
                currency: {type: 'string', default: 'USD'},
                options: {
                  type: 'object',
                  properties: {
                    extendedHours: {type: 'boolean', default: false},
                  },
                  additionalProperties: false,
                },
                legs: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      side: {type: 'string', default: 'buy'},
                    },
                    additionalProperties: false,
                  },
                },
              },
              required: ['symbol'],
              additionalProperties: false,
            },
          },
          required: ['@call', 'args'],
        },
      },
    });
    const schema = catalog.functions.get('quote')!.schema;

    assert.deepStrictEqual(schema.parse({symbol: 'GOOG'}), {symbol: 'GOOG', currency: 'USD'});
    assert.deepStrictEqual(
      schema.parse({symbol: 'GOOG', currency: 'EUR', options: {}, legs: [{}]}),
      {
        symbol: 'GOOG',
        currency: 'EUR',
        options: {extendedHours: false},
        legs: [{side: 'buy'}],
      },
    );
    assert.strictEqual(schema.safeParse({currency: 'EUR'}).success, false);
  });

  it('applies passthrough on function argument schemas when unevaluatedProperties is true or a schema object', () => {
    const catalogJson = {
      catalogId: 'https://example.com/fn_uneval_props_catalog.json',
      functions: {
        openFn: {
          properties: {
            args: {
              type: 'object',
              properties: {
                target: {type: 'string'},
              },
              unevaluatedProperties: true,
            },
          },
        },
        schemaFn: {
          properties: {
            args: {
              type: 'object',
              properties: {
                target: {type: 'string'},
              },
              unevaluatedProperties: {type: 'number'},
            },
          },
        },
        strictFn: {
          properties: {
            args: {
              type: 'object',
              properties: {
                target: {type: 'string'},
              },
              unevaluatedProperties: false,
            },
          },
        },
      },
    };

    const catalog = Catalog.fromJson(catalogJson, '0.9');
    const openFn = catalog.functions.get('openFn');
    const schemaFn = catalog.functions.get('schemaFn');
    const strictFn = catalog.functions.get('strictFn');

    assert.ok(openFn);
    assert.ok(schemaFn);
    assert.ok(strictFn);

    assert.strictEqual(openFn.schema.safeParse({target: 'A', extra: 'allowed'}).success, true);
    assert.strictEqual(schemaFn.schema.safeParse({target: 'B', extra: 123}).success, true);
    assert.strictEqual(strictFn.schema.safeParse({target: 'C', extra: 'rejected'}).success, false);
  });

  it('keeps nested child references from inline object array items', () => {
    const catalog = Catalog.fromJson({
      catalogId: 'tabs-cat',
      protocolVersion: '0.9',
      components: {
        Tabs: {
          type: 'object',
          properties: {
            tabs: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: {type: 'string'},
                  child: {$ref: '#/$defs/ComponentId'},
                },
              },
            },
          },
        },
      },
    });

    const refs = catalog.componentRefMap['Tabs'];
    assert.deepStrictEqual([...refs.listRefs], ['tabs']);
    assert.deepStrictEqual([...(refs.nestedRefs?.['tabs'] ?? [])], ['child']);

    // The item schema is structural rather than an opaque record, but still
    // tolerates keys the catalog did not declare.
    const schema = catalog.components.get('Tabs')!.schema;
    assert.ok(schema.safeParse({tabs: [{title: 'Overview', child: 'c1', extra: 1}]}).success);
    assert.ok(!schema.safeParse({tabs: [{title: 42}]}).success);
  });

  /**
   * A v1.0 catalog whose Toggle narrows properties that a standard mixin
   * (`checks` from Checkable), a local definition (`label`, `size` from Base)
   * and an inline branch (`size`) also declare, with the mixins listed last.
   */
  const precedenceCatalog = {
    catalogId: 'https://example.com/precedence.json',
    protocolVersion: '1.0',
    components: {
      Toggle: {
        allOf: [
          {
            properties: {
              component: {const: 'Toggle'},
              checks: {type: 'string', enum: ['strict']},
              label: {type: 'number'},
              size: {type: 'string'},
            },
          },
          {$ref: '#/$defs/Base'},
          {$ref: 'common_types.json#/$defs/Checkable'},
          {$ref: 'common_types.json#/$defs/ComponentCommon'},
        ],
        properties: {size: {type: 'integer'}},
      },
    },
    $defs: {
      Base: {properties: {label: {type: 'string'}, size: {type: 'boolean'}}},
    },
  };

  it('lets a component override a property its mixins and local definitions declare', () => {
    const schema = Catalog.fromJson(precedenceCatalog).components.get('Toggle')!
      .schema as z.ZodObject<z.ZodRawShape>;
    assert.ok(schema.safeParse({checks: 'strict', label: 3, size: 2}).success);
    assert.ok(!schema.safeParse({checks: [{condition: true, message: 'x'}]}).success);
    assert.ok(!schema.safeParse({label: 'text'}).success, 'inline beats the local definition');
    assert.ok(!schema.safeParse({size: 'large'}).success, 'top level beats the inline branch');
    assert.ok(!schema.safeParse({size: true}).success, 'top level beats the local definition');
    assert.deepStrictEqual(Object.keys(schema.shape), [
      'checks',
      '@checks',
      'accessibility',
      '@accessibility',
      '@metadata',
      'label',
      'size',
    ]);
  });

  it('lets a component override a property its mixins declare in validationSchema', () => {
    const schema = Catalog.fromJson(precedenceCatalog).validationSchema;
    const toggle = (schema.components as Record<string, any>).Toggle;
    assert.deepStrictEqual(toggle.properties.checks, {type: 'string', enum: ['strict']});
    assert.deepStrictEqual(toggle.properties.label, {type: 'number'});
    assert.deepStrictEqual(toggle.properties.size, {type: 'integer'});
    assert.ok(!('catalogId' in toggle.properties));
  });

  it('treats catalogId as a component envelope field', () => {
    const catalog = Catalog.fromJson(precedenceCatalog);
    const schema = catalog.components.get('Toggle')!.schema as z.ZodObject<z.ZodRawShape>;
    assert.ok(!('catalogId' in schema.shape));
    assert.ok(!('@catalogId' in schema.shape));
    assert.ok('@metadata' in schema.shape);
    new PayloadValidator(catalog, STRICT_VALIDATION).validateComponent({
      id: 'toggle1',
      component: 'Toggle',
      catalogId: 'https://example.com/precedence.json',
      metadata: {extensions: {source: 'test'}},
      size: 2,
    });
  });

  it('validates parameter names in object-based functions with shorthand parameter maps', () => {
    assert.throws(
      () =>
        Catalog.fromJson({
          catalogId: 'https://example.com/test.json',
          protocolVersion: '1.0',
          functions: {
            customFunc: {
              parameters: {
                'invalid-param': {type: 'string'},
              },
            },
          },
        }),
      /UAX #?31/,
    );

    const catalog = Catalog.fromJson({
      catalogId: 'https://example.com/test.json',
      protocolVersion: '1.0',
      functions: {
        customFunc: {
          parameters: {
            valid_param: {type: 'string'},
          },
        },
      },
    });
    assert.ok(catalog.functions.has('customFunc'));
  });

  it('accepts parameters defined with $ref or combiners without treating them as shorthand maps', () => {
    const catalog = Catalog.fromJson({
      catalogId: 'https://example.com/test-ref.json',
      protocolVersion: '1.0',
      $defs: {
        MyArgs: {
          type: 'object',
          properties: {
            valid_param: {type: 'string'},
          },
          required: ['valid_param'],
        },
        OpenArgs: {
          type: 'object',
          properties: {
            opt: {type: 'number'},
          },
          additionalProperties: true,
        },
      },
      functions: {
        refFunc: {
          parameters: {$ref: '#/$defs/MyArgs'},
          returnType: 'string',
        },
        openFunc: {
          parameters: {$ref: '#/$defs/OpenArgs'},
          returnType: 'string',
        },
        unresolvableFunc: {
          parameters: {$ref: '#/$defs/MissingArgs'},
          returnType: 'string',
        },
        oneOfFunc: {
          parameters: {oneOf: [{type: 'string'}, {type: 'number'}]},
          returnType: 'string',
        },
        allOfFunc: {
          parameters: {
            allOf: [
              {$ref: '#/$defs/MyArgs'},
              {
                type: 'object',
                properties: {extra_arg: {type: 'number'}},
                required: ['extra_arg'],
              },
            ],
          },
          returnType: 'string',
        },
      },
    });

    // 1. refFunc validates arguments against #/$defs/MyArgs
    const refFunc = catalog.functions.get('refFunc')!;
    assert.ok(refFunc);
    assert.strictEqual(refFunc.schema.safeParse({valid_param: 'hello'}).success, true);
    assert.strictEqual(refFunc.schema.safeParse({}).success, false);
    assert.strictEqual(
      refFunc.schema.safeParse({valid_param: 'hello', unexpected: 123}).success,
      false,
    );

    // 2. allOfFunc merges properties and required fields
    const allOfFunc = catalog.functions.get('allOfFunc')!;
    assert.ok(allOfFunc);
    assert.strictEqual(
      allOfFunc.schema.safeParse({valid_param: 'hello', extra_arg: 42}).success,
      true,
    );
    assert.strictEqual(allOfFunc.schema.safeParse({valid_param: 'hello'}).success, false);
    assert.strictEqual(allOfFunc.schema.safeParse({extra_arg: 42}).success, false);
    assert.strictEqual(
      allOfFunc.schema.safeParse({valid_param: 'hello', extra_arg: 42, extra: true}).success,
      false,
    );

    // 3. openFunc allows extra properties
    const openFunc = catalog.functions.get('openFunc')!;
    assert.ok(openFunc);
    assert.strictEqual(openFunc.schema.safeParse({opt: 10, other: 'allowed'}).success, true);

    // 4. unresolvableFunc falls back to passthrough
    const unresolvableFunc = catalog.functions.get('unresolvableFunc')!;
    assert.ok(unresolvableFunc);
    assert.strictEqual(unresolvableFunc.schema.safeParse({anything: 123}).success, true);

    // 5. oneOfFunc falls back to passthrough
    const oneOfFunc = catalog.functions.get('oneOfFunc')!;
    assert.ok(oneOfFunc);
    assert.strictEqual(oneOfFunc.schema.safeParse({anything: 'ok'}).success, true);

    assert.throws(
      () =>
        Catalog.fromJson({
          catalogId: 'https://example.com/test-bad-allof.json',
          protocolVersion: '1.0',
          functions: {
            badFunc: {
              parameters: {
                allOf: [{properties: {'123bad': {type: 'string'}}}],
              },
            },
          },
        }),
      /UAX #?31/,
    );

    assert.throws(
      () =>
        Catalog.fromJson({
          catalogId: 'https://example.com/test-bad-ref.json',
          protocolVersion: '1.0',
          $defs: {
            BadDefs: {
              type: 'object',
              properties: {'123bad': {type: 'string'}},
            },
          },
          functions: {
            badFunc: {
              parameters: {$ref: '#/$defs/BadDefs'},
            },
          },
        }),
      /UAX #?31/,
    );
  });

  it('resolves common_types.json $refs and validates components without network or disk I/O', t => {
    const originalFetch = globalThis.fetch;
    t.mock.method(fsPromises, 'readFile', () => {
      throw new Error('Unexpected fs.promises.readFile during schema resolution');
    });
    globalThis.fetch = (() => {
      throw new Error('Unexpected globalThis.fetch during schema resolution');
    }) as typeof fetch;

    try {
      const v1Catalog = Catalog.fromJson({
        catalogId: 'https://example.com/network_free_v1_0.json',
        protocolVersion: '1.0',
        $defs: {
          Tone: {type: 'string', enum: ['info', 'warning']},
        },
        components: {
          FormField: {
            type: 'object',
            allOf: [{$ref: 'common_types.json#/$defs/Checkable'}],
            properties: {
              component: {const: 'FormField'},
              label: {$ref: 'common_types.json#/$defs/DynamicString'},
              count: {
                $ref: 'https://a2ui.org/specification/v1_0/common_types.json#/$defs/DynamicNumber',
              },
              child: {$ref: 'common_types.json#/$defs/Child'},
              tone: {$ref: '#/$defs/Tone'},
            },
            required: ['component', 'label'],
          },
        },
      });

      const v1Validator = new PayloadValidator(v1Catalog, STRICT_VALIDATION);
      v1Validator.validateComponent({
        id: 'field_1',
        component: 'FormField',
        label: {'@path': '/form/label'},
        count: 5,
        child: 'child_1',
        tone: 'info',
        checks: [{condition: true, message: 'Valid'}],
        accessibility: {label: 'Field label'},
      });

      assert.throws(
        () =>
          v1Validator.validateComponent({
            id: 'field_bad',
            component: 'FormField',
            label: 12345,
          }),
        A2uiValidationError,
      );

      const v09Catalog = Catalog.fromJson(
        {
          catalogId: 'https://example.com/network_free_v0_9.json',
          components: {
            CustomCard: {
              type: 'object',
              allOf: [
                {
                  $ref: 'https://a2ui.org/specification/v0_9/common_types.json#/$defs/ComponentCommon',
                },
              ],
              properties: {
                component: {const: 'CustomCard'},
                title: {
                  $ref: 'https://a2ui.org/specification/v0_9/common_types.json#/$defs/DynamicString',
                },
              },
              required: ['component', 'title'],
            },
          },
        },
        '0.9',
      );

      const v09Validator = new PayloadValidator(v09Catalog, STRICT_VALIDATION);
      v09Validator.validateComponent({
        id: 'card_1',
        component: 'CustomCard',
        title: {path: '/card/title'},
        accessibility: {label: 'Card'},
      });

      assert.throws(
        () =>
          v09Validator.validateComponent({
            id: 'card_bad',
            component: 'CustomCard',
            title: 42,
          }),
        A2uiValidationError,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('preserves custom checks property on a v1.0 Checkable component that also accepts @checks', () => {
    const catalog = Catalog.fromJson(
      {
        catalogId: 'https://example.com/checkable_custom_checks_v1_0.json',
        protocolVersion: '1.0',
        components: {
          ScoreInput: {
            type: 'object',
            allOf: [
              {$ref: 'common_types.json#/$defs/Checkable'},
              {
                type: 'object',
                properties: {
                  component: {const: 'ScoreInput'},
                  checks: {type: 'integer'},
                },
                required: ['component', 'checks'],
              },
            ],
          },
        },
      },
      '1.0',
    );
    const validator = new PayloadValidator(catalog, STRICT_VALIDATION);
    validator.validateComponent({
      id: 'score_1',
      component: 'ScoreInput',
      checks: 3,
      '@checks': [{condition: true, message: 'Must pass'}],
    });
  });

  it('omits @-prefixed envelope mixins from pre-1.0 JSON catalog component schemas', () => {
    const v09Catalog = Catalog.fromJson(
      {
        catalogId: 'https://example.com/v09_checkable.json',
        protocolVersion: '0.9',
        components: {
          Field: {
            type: 'object',
            allOf: [
              {$ref: 'common_types.json#/$defs/ComponentCommon'},
              {$ref: 'common_types.json#/$defs/Checkable'},
              {
                type: 'object',
                properties: {
                  component: {const: 'Field'},
                  label: {type: 'string'},
                },
                required: ['component', 'label'],
              },
            ],
            unevaluatedProperties: false,
          },
        },
      },
      '0.9',
    );
    const shape = (v09Catalog.components.get('Field')!.schema as z.ZodObject<any>).shape;
    assert.ok('accessibility' in shape);
    assert.ok('checks' in shape);
    assert.ok(!('@accessibility' in shape));
    assert.ok(!('@metadata' in shape));
    assert.ok(!('@checks' in shape));

    const v09Validator = new PayloadValidator(v09Catalog, STRICT_VALIDATION);
    assert.throws(
      () =>
        v09Validator.validateComponent({
          id: 'f1',
          component: 'Field',
          label: 'Name',
          '@checks': [{condition: true, message: 'No v1.0 @checks on v0.9'}],
        }),
      A2uiValidationError,
    );
  });

  describe('JSON Schema keyword parity (Issue #3998)', () => {
    it('enforces maxProperties on function argument schemas and nested objects', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          a: {type: 'string'},
          b: {type: 'string'},
        },
        maxProperties: 1,
      });

      assert.strictEqual(schema.safeParse({}).success, true);
      assert.strictEqual(schema.safeParse({a: 'x'}).success, true);
      assert.strictEqual(schema.safeParse({a: 'x', b: 'y'}).success, false);

      const recordSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          bag: {type: 'object', minProperties: 1, maxProperties: 2},
        },
        required: ['bag'],
      });
      assert.strictEqual(recordSchema.safeParse({bag: {}}).success, false);
      assert.strictEqual(recordSchema.safeParse({bag: {k1: 1}}).success, true);
      assert.strictEqual(recordSchema.safeParse({bag: {k1: 1, k2: 2, k3: 3}}).success, false);
    });

    it('enforces minProperties on function argument schemas and typeless-property objects', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          a: {type: 'string'},
        },
        minProperties: 1,
      });

      assert.strictEqual(schema.safeParse({}).success, false);
      assert.strictEqual(schema.safeParse({a: 'x'}).success, true);
    });

    it('enforces typeless "not" subschemas such as {"not": {"required": ["b"]}}', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          payload: {
            type: 'object',
            properties: {
              a: {type: 'string'},
              b: {type: 'string'},
            },
            not: {required: ['b']},
          },
        },
        required: ['payload'],
      });

      assert.strictEqual(schema.safeParse({payload: {a: 'ok'}}).success, true);
      assert.strictEqual(schema.safeParse({payload: {}}).success, true);
      assert.strictEqual(schema.safeParse({payload: {a: 'ok', b: 'forbidden'}}).success, false);
    });

    it('enforces top-level "not" on function argument schemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          a: {type: 'string'},
        },
        not: {required: ['a']},
      });

      assert.strictEqual(schema.safeParse({}).success, true);
      assert.strictEqual(schema.safeParse({a: 'forbidden'}).success, false);
    });

    it('enforces dependentRequired on function argument schemas and nested objects', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          creditCard: {type: 'string'},
          billingAddress: {type: 'string'},
          postalCode: {type: 'string'},
          nested: {
            type: 'object',
            properties: {
              a: {type: 'string'},
              b: {type: 'string'},
            },
            dependentRequired: {
              a: ['b'],
            },
          },
        },
        dependentRequired: {
          creditCard: ['billingAddress', 'postalCode'],
        },
      });

      assert.strictEqual(schema.safeParse({}).success, true);
      assert.strictEqual(schema.safeParse({creditCard: '4111-1111'}).success, false);
      assert.strictEqual(
        schema.safeParse({creditCard: '4111-1111', billingAddress: '123 Main St'}).success,
        false,
      );
      assert.strictEqual(
        schema.safeParse({
          creditCard: '4111-1111',
          billingAddress: '123 Main St',
          postalCode: '78641',
          nested: {a: 'present', b: 'also-present'},
        }).success,
        true,
      );
      assert.strictEqual(schema.safeParse({nested: {a: 'present'}}).success, false);
    });

    it('enforces conditional if/then/else subschemas on function args and nested objects', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          country: {type: 'string'},
          postalCode: {type: 'string'},
          nested: {
            type: 'object',
            properties: {
              mode: {type: 'string'},
              port: {type: 'number'},
            },
            if: {
              properties: {mode: {const: 'network'}},
              required: ['mode'],
            },
            then: {
              required: ['port'],
            },
          },
        },
        if: {
          properties: {country: {const: 'USA'}},
          required: ['country'],
        },
        then: {
          required: ['postalCode'],
          properties: {postalCode: {pattern: '^[0-9]{5}$'}},
        },
        else: {
          properties: {postalCode: {minLength: 3}},
        },
      });

      assert.strictEqual(schema.safeParse({country: 'USA', postalCode: '78641'}).success, true);
      assert.strictEqual(schema.safeParse({country: 'USA'}).success, false);
      assert.strictEqual(schema.safeParse({country: 'USA', postalCode: 'AB'}).success, false);
      assert.strictEqual(schema.safeParse({country: 'CA', postalCode: 'K1A'}).success, true);
      assert.strictEqual(schema.safeParse({country: 'CA', postalCode: 'A'}).success, false);
      assert.strictEqual(schema.safeParse({nested: {mode: 'network'}}).success, false);
      assert.strictEqual(schema.safeParse({nested: {mode: 'local'}}).success, true);
    });

    it('enforces top-level allOf, oneOf, and anyOf combinators on function argument schemas', () => {
      const allOfSchema = convertFunctionArgsJsonSchemaToZod({
        allOf: [
          {
            type: 'object',
            properties: {code: {type: 'string', minLength: 2}},
            required: ['code'],
          },
          {
            type: 'object',
            properties: {code: {type: 'string', maxLength: 4}},
          },
        ],
      });
      assert.strictEqual(allOfSchema.safeParse({code: 'a'}).success, false);
      assert.strictEqual(allOfSchema.safeParse({code: 'ab'}).success, true);
      assert.strictEqual(allOfSchema.safeParse({code: 'abcde'}).success, false);

      const oneOfSchema = convertFunctionArgsJsonSchemaToZod({
        oneOf: [
          {
            type: 'object',
            properties: {url: {type: 'string'}},
            required: ['url'],
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: {path: {type: 'string'}},
            required: ['path'],
            additionalProperties: false,
          },
        ],
      });
      assert.strictEqual(oneOfSchema.safeParse({url: 'https://example.com'}).success, true);
      assert.strictEqual(oneOfSchema.safeParse({path: '/tmp/file'}).success, true);
      assert.strictEqual(oneOfSchema.safeParse({}).success, false);
      assert.strictEqual(
        oneOfSchema.safeParse({url: 'https://example.com', path: '/tmp/file'}).success,
        false,
      );

      const anyOfSchema = convertFunctionArgsJsonSchemaToZod({
        anyOf: [
          {
            type: 'object',
            properties: {email: {type: 'string'}},
            required: ['email'],
          },
          {
            type: 'object',
            properties: {phone: {type: 'string'}},
            required: ['phone'],
          },
        ],
      });
      assert.strictEqual(anyOfSchema.safeParse({email: 'a@b.com'}).success, true);
      assert.strictEqual(anyOfSchema.safeParse({phone: '555-1234'}).success, true);
      assert.strictEqual(
        anyOfSchema.safeParse({email: 'a@b.com', phone: '555-1234'}).success,
        true,
      );
      assert.strictEqual(anyOfSchema.safeParse({}).success, false);
    });

    it('enforces unevaluatedProperties: false and additionalProperties: false per Draft 2020-12 across conditional and combinator branches', () => {
      const nestedConditionalSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        unevaluatedProperties: false,
        properties: {
          mode: {type: 'string'},
        },
        if: {
          properties: {mode: {const: 'advanced'}},
          required: ['mode'],
        },
        then: {
          properties: {tier: {type: 'string'}},
          if: {
            properties: {tier: {const: 'enterprise'}},
            required: ['tier'],
          },
          then: {
            allOf: [
              {
                properties: {
                  ssoUrl: {type: 'string'},
                },
                required: ['ssoUrl'],
              },
            ],
          },
        },
        else: {
          properties: {basicFlag: {type: 'boolean'}},
        },
      });

      assert.strictEqual(
        nestedConditionalSchema.safeParse({
          mode: 'advanced',
          tier: 'enterprise',
          ssoUrl: 'https://example.com',
        }).success,
        true,
      );
      assert.strictEqual(
        nestedConditionalSchema.safeParse({
          mode: 'advanced',
          tier: 'enterprise',
        }).success,
        false,
      );
      // Rejects key from unselected `else` branch when `if` matches
      assert.strictEqual(
        nestedConditionalSchema.safeParse({
          mode: 'advanced',
          tier: 'enterprise',
          ssoUrl: 'https://example.com',
          basicFlag: true,
        }).success,
        false,
      );
      assert.strictEqual(
        nestedConditionalSchema.safeParse({
          mode: 'simple',
          basicFlag: true,
        }).success,
        true,
      );
      // Rejects keys from unselected `then` branch when `if` does not match
      assert.strictEqual(
        nestedConditionalSchema.safeParse({
          mode: 'simple',
          basicFlag: true,
          tier: 'enterprise',
        }).success,
        false,
      );
      assert.strictEqual(
        nestedConditionalSchema.safeParse({
          mode: 'simple',
          basicFlag: true,
          unknownExtra: 123,
        }).success,
        false,
      );

      // Rootless unevaluatedProperties: false with if/then/else
      const rootlessConditionalSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        unevaluatedProperties: false,
        if: {
          properties: {kind: {const: 'a'}},
          required: ['kind'],
        },
        then: {
          properties: {
            kind: {type: 'string'},
            aVal: {type: 'number'},
          },
          required: ['kind', 'aVal'],
        },
        else: {
          properties: {
            kind: {type: 'string'},
            bVal: {type: 'boolean'},
          },
          required: ['kind', 'bVal'],
        },
      });

      assert.strictEqual(rootlessConditionalSchema.safeParse({kind: 'a', aVal: 42}).success, true);
      assert.strictEqual(
        rootlessConditionalSchema.safeParse({kind: 'b', bVal: false}).success,
        true,
      );
      assert.strictEqual(
        rootlessConditionalSchema.safeParse({kind: 'a', aVal: 42, bVal: false}).success,
        false,
      );
      assert.strictEqual(
        rootlessConditionalSchema.safeParse({kind: 'a', aVal: 42, extra: 'nope'}).success,
        false,
      );

      // Rootless unevaluatedProperties: false with oneOf rejects unselected branch keys
      const rootlessOneOfSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        unevaluatedProperties: false,
        oneOf: [
          {
            properties: {url: {type: 'string'}},
            required: ['url'],
          },
          {
            properties: {path: {type: 'string'}},
            required: ['path'],
          },
        ],
      });

      assert.strictEqual(rootlessOneOfSchema.safeParse({url: 'https://example.com'}).success, true);
      assert.strictEqual(rootlessOneOfSchema.safeParse({path: '/var/log'}).success, true);
      assert.strictEqual(
        rootlessOneOfSchema.safeParse({url: 'https://example.com', path: '/var/log'}).success,
        false,
      );
      assert.strictEqual(
        rootlessOneOfSchema.safeParse({url: 'https://example.com', unexpected: true}).success,
        false,
      );

      // anyOf with unevaluatedProperties: false rejects keys from non-matching branches
      const anyOfUnevaluatedSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        unevaluatedProperties: false,
        anyOf: [
          {properties: {a: {type: 'string'}}, required: ['a']},
          {properties: {b: {type: 'string'}, c: {type: 'string'}}, required: ['b', 'c']},
        ],
      });

      assert.strictEqual(anyOfUnevaluatedSchema.safeParse({a: 'x'}).success, true);
      assert.strictEqual(
        anyOfUnevaluatedSchema.safeParse({a: 'x', b: 'unselected'}).success,
        false,
      );
    });

    it('enforces additionalProperties: false locally without accepting keys from sibling anyOf branches', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        anyOf: [{properties: {a: {type: 'string'}}, required: ['a']}],
        additionalProperties: false,
      });

      assert.strictEqual(schema.safeParse({a: 'x'}).success, false);
      assert.strictEqual(schema.safeParse({}).success, false);

      const withLocalProp = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {a: {type: 'string'}},
        anyOf: [{required: ['a']}],
        additionalProperties: false,
      });

      assert.strictEqual(withLocalProp.safeParse({a: 'x'}).success, true);
      assert.strictEqual(withLocalProp.safeParse({a: 'x', zzz: 1}).success, false);
      assert.strictEqual(withLocalProp.safeParse({}).success, false);
    });

    it('does not treat typeless allOf subschemas as shorthand parameter maps', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        unevaluatedProperties: false,
        allOf: [
          {
            type: 'object',
            properties: {
              a: {type: 'string'},
              b: {type: 'string'},
              c: {type: 'string'},
            },
          },
          {
            dependentRequired: {c: ['b']},
          },
          {
            if: {properties: {a: {const: 'req'}}, required: ['a']},
            then: {required: ['b']},
          },
          {
            required: ['a'],
          },
        ],
      });

      assert.strictEqual(schema.safeParse({}).success, false);
      assert.strictEqual(schema.safeParse({a: 'ok'}).success, true);
      assert.strictEqual(schema.safeParse({a: 'ok', c: 'trigger'}).success, false);
      assert.strictEqual(schema.safeParse({a: 'req'}).success, false);
      assert.strictEqual(schema.safeParse({a: 'req', b: 'present'}).success, true);
      assert.strictEqual(schema.safeParse({a: 'ok', b: 'present', extra: 1}).success, false);
    });

    it('isolates typeless schema constraints to their applicable runtime primitive types', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          noReqB: {
            not: {required: ['b']},
          },
          minTen: {
            minimum: 10,
          },
          notDigits: {
            not: {pattern: '^[0-9]+$'},
          },
        },
      });

      // { required: ['b'] } vacuously succeeds on non-objects, so `not: { required: ['b'] }`
      // accepts objects missing 'b' and rejects objects with 'b' as well as non-objects
      assert.strictEqual(schema.safeParse({noReqB: 'hello'}).success, false);
      assert.strictEqual(schema.safeParse({noReqB: 42}).success, false);
      assert.strictEqual(schema.safeParse({noReqB: {a: 1}}).success, true);
      assert.strictEqual(schema.safeParse({noReqB: {b: 1}}).success, false);

      // { minimum: 10 } constrains numbers >= 10 while allowing strings
      assert.strictEqual(schema.safeParse({minTen: 'abc'}).success, true);
      assert.strictEqual(schema.safeParse({minTen: 12}).success, true);
      assert.strictEqual(schema.safeParse({minTen: 5}).success, false);

      // { not: { pattern: '^[0-9]+$' } } accepts non-digit strings and rejects digit-only strings and non-strings
      assert.strictEqual(schema.safeParse({notDigits: 'abc'}).success, true);
      assert.strictEqual(schema.safeParse({notDigits: 42}).success, false);
      assert.strictEqual(schema.safeParse({notDigits: '12345'}).success, false);
    });

    it('merges minProperties, maxProperties, and dependentRequired across allOf subschemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        additionalProperties: true,
        allOf: [
          {
            type: 'object',
            minProperties: 1,
            dependentRequired: {
              a: ['b'],
            },
          },
          {
            type: 'object',
            maxProperties: 3,
            dependentRequired: {
              a: ['c'],
            },
          },
        ],
      });

      // Violates minProperties: 1
      assert.strictEqual(schema.safeParse({}).success, false);
      // Satisfies minProperties: 1 without triggering 'a'
      assert.strictEqual(schema.safeParse({d: 1}).success, true);
      // Triggers 'a' but missing 'c' from second allOf branch
      assert.strictEqual(schema.safeParse({a: 1, b: 2}).success, false);
      // Triggers 'a' but missing 'b' from first allOf branch
      assert.strictEqual(schema.safeParse({a: 1, c: 3}).success, false);
      // Satisfies both dependentRequired branches and key count 3 <= 3
      assert.strictEqual(schema.safeParse({a: 1, b: 2, c: 3}).success, true);
      // Violates maxProperties: 3
      assert.strictEqual(schema.safeParse({a: 1, b: 2, c: 3, d: 4}).success, false);
    });

    it('enforces additionalProperties: false on object schemas with no declared properties and vacuously passes non-objects on minProperties/maxProperties', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          emptyOnly: {
            type: 'object',
            additionalProperties: false,
          },
          typelessBounds: {
            minProperties: 1,
            maxProperties: 2,
          },
        },
        required: ['emptyOnly', 'typelessBounds'],
      });

      assert.strictEqual(schema.safeParse({emptyOnly: {}, typelessBounds: {a: 1}}).success, true);
      assert.strictEqual(
        schema.safeParse({emptyOnly: {unexpected: 1}, typelessBounds: {a: 1}}).success,
        false,
      );

      // Non-object values vacuously pass typeless minProperties / maxProperties constraints
      assert.strictEqual(
        schema.safeParse({emptyOnly: {}, typelessBounds: 'not-an-object'}).success,
        true,
      );
      assert.strictEqual(schema.safeParse({emptyOnly: {}, typelessBounds: 42}).success, true);

      // Object values outside [1, 2] keys fail
      assert.strictEqual(schema.safeParse({emptyOnly: {}, typelessBounds: {}}).success, false);
      assert.strictEqual(
        schema.safeParse({emptyOnly: {}, typelessBounds: {a: 1, b: 2, c: 3}}).success,
        false,
      );
    });

    it('enforces unevaluatedProperties: false in allOf property schemas with conditional branches', () => {
      const doc = {
        $defs: {
          ConditionalPayload: {
            unevaluatedProperties: false,
            allOf: [
              {
                type: 'object',
                properties: {
                  kind: {type: 'string'},
                },
                required: ['kind'],
              },
              {
                if: {
                  properties: {kind: {const: 'alpha'}},
                  required: ['kind'],
                },
                then: {
                  properties: {alphaValue: {type: 'string'}},
                  required: ['alphaValue'],
                },
                else: {
                  properties: {betaValue: {type: 'number'}},
                  required: ['betaValue'],
                },
              },
            ],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            payload: {$ref: '#/$defs/ConditionalPayload'},
          },
          required: ['payload'],
        },
        doc,
      );

      assert.strictEqual(
        schema.safeParse({payload: {kind: 'alpha', alphaValue: 'ok'}}).success,
        true,
      );
      assert.strictEqual(schema.safeParse({payload: {kind: 'beta', betaValue: 42}}).success, true);
      // Rejects key from unselected `else` branch when `if` matches
      assert.strictEqual(
        schema.safeParse({payload: {kind: 'alpha', alphaValue: 'ok', betaValue: 42}}).success,
        false,
      );
      // Rejects key from unselected `then` branch when `if` does not match
      assert.strictEqual(
        schema.safeParse({payload: {kind: 'beta', betaValue: 42, alphaValue: 'no'}}).success,
        false,
      );
    });

    it('isShorthandParameterMap rejects typeless schema applicator objects while preserving valid parameter names', () => {
      assert.strictEqual(isShorthandParameterMap({dependentRequired: {a: ['b']}}), false);
      assert.strictEqual(
        isShorthandParameterMap({
          if: {properties: {a: {const: 'x'}}},
          then: {required: ['b']},
        }),
        false,
      );
      assert.strictEqual(isShorthandParameterMap({required: ['a']}), false);
      assert.strictEqual(isShorthandParameterMap({additionalProperties: false}), false);
      assert.strictEqual(isShorthandParameterMap({unevaluatedProperties: false}), false);
      assert.strictEqual(
        isShorthandParameterMap({patternProperties: {'^x_': {type: 'string'}}}),
        false,
      );
      assert.strictEqual(isShorthandParameterMap({const: {a: 1}}), false);
      assert.strictEqual(isShorthandParameterMap({uniqueItems: true}), false);
      assert.strictEqual(isShorthandParameterMap({readOnly: true}), false);
      assert.strictEqual(isShorthandParameterMap({writeOnly: true}), false);
      assert.strictEqual(isShorthandParameterMap({deprecated: true}), false);
      assert.strictEqual(isShorthandParameterMap({default: false}), false);

      // Valid shorthand parameter maps whose parameter names happen to match primitive or
      // boolean-flag JSON Schema keywords when mapped to object subschemas
      assert.strictEqual(
        isShorthandParameterMap({
          title: {type: 'string'},
          format: {type: 'string'},
          pattern: {type: 'string'},
          deprecated: {type: 'boolean'},
        }),
        true,
      );
    });

    it('enforces Draft 2020-12 additionalProperties: false and unevaluatedProperties: false on nested property schemas with unions and conditionals', () => {
      const doc = {
        $defs: {
          StrictLocalWithAllOfConditional: {
            type: 'object',
            properties: {
              shared: {type: 'string'},
            },
            additionalProperties: false,
            allOf: [
              {
                if: {
                  properties: {shared: {const: 'trigger'}},
                  required: ['shared'],
                },
                then: {
                  properties: {
                    shared: {minLength: 10},
                    branchOnly: {type: 'string'},
                  },
                },
              },
            ],
          },
          ClosedUnionTarget: {
            type: 'object',
            unevaluatedProperties: false,
            oneOf: [
              {
                properties: {url: {type: 'string'}},
                required: ['url'],
              },
              {
                properties: {path: {type: 'string'}},
                required: ['path'],
              },
            ],
          },
          StrictLocalWithAnyOf: {
            type: 'object',
            properties: {
              id: {type: 'string'},
            },
            additionalProperties: false,
            anyOf: [
              {
                properties: {
                  siblingOnly: {type: 'string'},
                },
              },
            ],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            strictAllOf: {$ref: '#/$defs/StrictLocalWithAllOfConditional'},
            closedUnion: {$ref: '#/$defs/ClosedUnionTarget'},
            strictUnion: {$ref: '#/$defs/StrictLocalWithAnyOf'},
          },
        },
        doc,
      );

      // Draft 2020-12 Section 10.3.2.3: additionalProperties: false only sees same-object
      // `properties` and `patternProperties`, NOT properties inside `allOf`/`then`, while
      // the `allOf` conditional still constrains local properties (`shared` minLength: 10).
      assert.strictEqual(schema.safeParse({strictAllOf: {shared: 'ok'}}).success, true);
      assert.strictEqual(schema.safeParse({strictAllOf: {shared: 'trigger'}}).success, false);
      assert.strictEqual(
        schema.safeParse({strictAllOf: {shared: 'trigger-long-enough'}}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({strictAllOf: {shared: 'trigger-long-enough', branchOnly: 'rejected'}})
          .success,
        false,
      );

      // Draft 2020-12 Section 11.3: unevaluatedProperties: false on a union property schema
      // accepts keys from the single matching branch and rejects unselected/extra keys
      assert.strictEqual(
        schema.safeParse({closedUnion: {url: 'https://example.com'}}).success,
        true,
      );
      assert.strictEqual(schema.safeParse({closedUnion: {path: '/var/log'}}).success, true);
      assert.strictEqual(
        schema.safeParse({closedUnion: {url: 'https://example.com', path: '/var/log'}}).success,
        false,
      );
      assert.strictEqual(
        schema.safeParse({closedUnion: {url: 'https://example.com', extra: 1}}).success,
        false,
      );

      // Draft 2020-12 Section 10.3.2.3: additionalProperties: false on a union property schema
      // rejects keys declared only inside sibling `anyOf` branches
      assert.strictEqual(schema.safeParse({strictUnion: {id: '123'}}).success, true);
      assert.strictEqual(
        schema.safeParse({strictUnion: {id: '123', siblingOnly: 'rejected'}}).success,
        false,
      );

      // Per-branch additionalProperties: false in function args is scoped locally to its
      // own branch (even when a sibling branch has additionalProperties: true), whereas
      // top-level unevaluatedProperties: false evaluates keys across all sibling allOf branches.
      const scopedAllOfFuncSchema = convertFunctionArgsJsonSchemaToZod({
        allOf: [
          {
            type: 'object',
            properties: {a: {type: 'string'}},
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: {b: {type: 'string'}},
            additionalProperties: true,
          },
        ],
      });
      assert.strictEqual(scopedAllOfFuncSchema.safeParse({a: 'x'}).success, true);
      assert.strictEqual(scopedAllOfFuncSchema.safeParse({a: 'x', b: 'y'}).success, false);

      const unevaluatedAllOfFuncSchema = convertFunctionArgsJsonSchemaToZod({
        unevaluatedProperties: false,
        allOf: [
          {
            type: 'object',
            properties: {a: {type: 'string'}},
          },
          {
            type: 'object',
            properties: {b: {type: 'string'}},
          },
        ],
      });
      assert.strictEqual(unevaluatedAllOfFuncSchema.safeParse({a: 'x', b: 'y'}).success, true);
      assert.strictEqual(
        unevaluatedAllOfFuncSchema.safeParse({a: 'x', b: 'y', extra: 'z'}).success,
        false,
      );
    });

    it('preserves nested issue.path on conditional and union validation failures', () => {
      const conditionalSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string'},
          config: {
            type: 'object',
            properties: {
              port: {type: 'number'},
            },
          },
        },
        if: {
          properties: {mode: {const: 'strict'}},
          required: ['mode'],
        },
        then: {
          properties: {
            config: {
              type: 'object',
              properties: {
                port: {type: 'number', minimum: 1024},
              },
            },
          },
        },
      });

      const condRes = conditionalSchema.safeParse({mode: 'strict', config: {port: 80}});
      assert.strictEqual(condRes.success, false);
      if (!condRes.success) {
        assert.deepStrictEqual(condRes.error.issues[0]?.path, ['config', 'port']);
      }

      const unionSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        oneOf: [
          {
            properties: {
              endpoint: {
                type: 'object',
                properties: {
                  timeoutMs: {type: 'number', minimum: 100},
                },
                required: ['timeoutMs'],
              },
            },
            required: ['endpoint'],
          },
          {
            properties: {
              disabled: {const: true},
            },
            required: ['disabled'],
          },
        ],
      });

      const unionRes = unionSchema.safeParse({endpoint: {timeoutMs: 10}});
      assert.strictEqual(unionRes.success, false);
      if (!unionRes.success) {
        assert.deepStrictEqual(unionRes.error.issues[0]?.path, ['endpoint', 'timeoutMs']);
      }
    });

    it('evaluates common_types.json mixin keys and open applicator branches under unevaluatedProperties: false', () => {
      const doc = {
        $defs: {
          MixinWithUnevaluatedFalse: {
            unevaluatedProperties: false,
            allOf: [
              {$ref: 'common_types.json#/$defs/Checkable'},
              {$ref: 'common_types.json#/$defs/ComponentCommon'},
              {
                type: 'object',
                properties: {
                  label: {type: 'string'},
                },
                required: ['label'],
              },
            ],
          },
          UnionWithOpenBranch: {
            type: 'object',
            unevaluatedProperties: false,
            oneOf: [
              {
                properties: {
                  mode: {const: 'closed'},
                  fixed: {type: 'string'},
                },
                required: ['mode', 'fixed'],
              },
              {
                properties: {
                  mode: {const: 'open'},
                },
                required: ['mode'],
                additionalProperties: {type: 'number'},
              },
              {
                properties: {
                  mode: {const: 'unevalOpen'},
                },
                required: ['mode'],
                unevaluatedProperties: true,
              },
            ],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            mixinObj: {$ref: '#/$defs/MixinWithUnevaluatedFalse'},
            unionObj: {$ref: '#/$defs/UnionWithOpenBranch'},
          },
        },
        doc,
      );

      // common_types.json mixin properties (`checks`, `accessibility`) are recognized as evaluated
      assert.strictEqual(
        schema.safeParse({
          mixinObj: {
            label: 'Username',
            checks: [{condition: {path: '/valid'}, message: 'Required'}],
            accessibility: {label: 'Username input'},
          },
        }).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({
          mixinObj: {
            label: 'Username',
            undeclaredKey: 'rejected',
          },
        }).success,
        false,
      );

      // Closed branch rejects extra keys under outer unevaluatedProperties: false
      assert.strictEqual(schema.safeParse({unionObj: {mode: 'closed', fixed: 'ok'}}).success, true);
      assert.strictEqual(
        schema.safeParse({unionObj: {mode: 'closed', fixed: 'ok', extra: 1}}).success,
        false,
      );

      // Open branch with additionalProperties schema evaluates remaining keys
      assert.strictEqual(
        schema.safeParse({unionObj: {mode: 'open', dynamicCount: 42}}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({unionObj: {mode: 'open', dynamicCount: 'not-a-number'}}).success,
        false,
      );

      // Open branch with unevaluatedProperties: true evaluates remaining keys
      assert.strictEqual(
        schema.safeParse({unionObj: {mode: 'unevalOpen', anything: 'allowed'}}).success,
        true,
      );
    });

    it('rejects non-object values on schemas declaring type: "object" alongside anyOf, oneOf, or allOf', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          typedAnyOf: {
            type: 'object',
            anyOf: [{properties: {a: {type: 'string'}}, required: ['a']}],
          },
          typedOneOf: {
            type: 'object',
            oneOf: [{properties: {x: {type: 'number'}}, required: ['x']}],
          },
          typedAllOf: {
            type: 'object',
            allOf: [{required: ['id']}],
          },
        },
      });

      for (const badValue of ['hello', 42, true, null, []]) {
        assert.strictEqual(schema.safeParse({typedAnyOf: badValue}).success, false);
        assert.strictEqual(schema.safeParse({typedOneOf: badValue}).success, false);
        assert.strictEqual(schema.safeParse({typedAllOf: badValue}).success, false);
      }

      assert.strictEqual(schema.safeParse({typedAnyOf: {a: 'ok'}}).success, true);
      assert.strictEqual(schema.safeParse({typedOneOf: {x: 1}}).success, true);
      assert.strictEqual(schema.safeParse({typedAllOf: {id: '123'}}).success, true);
    });

    it('enforces required keys on property-less objects and when required keys are omitted from properties', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          typedReqOnly: {
            type: 'object',
            required: ['id'],
          },
          address: {
            type: 'object',
            properties: {
              country: {type: 'string'},
              state: {type: 'string'},
              zip: {type: 'string'},
            },
            if: {
              properties: {country: {const: 'US'}},
              required: ['country'],
            },
            then: {
              properties: {
                zip: {pattern: '^[0-9]{5}$'},
              },
              required: ['zip', 'state'],
            },
          },
        },
      });

      assert.strictEqual(schema.safeParse({typedReqOnly: {}}).success, false);
      assert.strictEqual(schema.safeParse({typedReqOnly: {id: 'abc'}}).success, true);

      // `then` narrows `zip` while requiring `state` (which is omitted from `then.properties`)
      assert.strictEqual(schema.safeParse({address: {country: 'US', zip: '78641'}}).success, false);
      assert.strictEqual(
        schema.safeParse({address: {country: 'US', state: 'TX', zip: '78641'}}).success,
        true,
      );
    });

    it('allows properties introduced in conditional then/else branches on function schemas without unevaluatedProperties: false', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string'},
        },
        if: {
          properties: {mode: {const: 'advanced'}},
          required: ['mode'],
        },
        then: {
          properties: {
            retries: {type: 'number'},
          },
          required: ['retries'],
        },
        else: {
          properties: {
            simpleFlag: {type: 'boolean'},
          },
          required: ['simpleFlag'],
        },
      });

      assert.strictEqual(schema.safeParse({mode: 'advanced', retries: 3}).success, true);
      assert.strictEqual(schema.safeParse({mode: 'advanced'}).success, false);
      assert.strictEqual(schema.safeParse({mode: 'basic', simpleFlag: true}).success, true);
      assert.strictEqual(schema.safeParse({mode: 'basic'}).success, false);
    });

    it('evaluates "not" before defaults and avoids duplicate unevaluatedProperties issues on union function schemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string', default: 'auto'},
          target: {type: 'string'},
        },
        anyOf: [
          {required: ['target']},
          {properties: {fallback: {type: 'boolean'}}, required: ['fallback']},
        ],
        not: {required: ['mode']},
        unevaluatedProperties: false,
      });

      // Omitting `mode` passes pre-default `not: { required: ['mode'] }` and then populates `mode: 'auto'`
      assert.deepStrictEqual(schema.parse({target: 'primary'}), {
        mode: 'auto',
        target: 'primary',
      });

      // Explicitly passing `mode` fails pre-default `not: { required: ['mode'] }`
      assert.strictEqual(schema.safeParse({mode: 'manual', target: 'primary'}).success, false);

      // Invalid extra key emits a single unrecognized_keys issue rather than duplicating it inside unionZod
      const extraRes = schema.safeParse({target: 'primary', bogus: 1});
      assert.strictEqual(extraRes.success, false);
      if (!extraRes.success) {
        const unrecognizedIssues = extraRes.error.issues.filter(
          i => i.code === z.ZodIssueCode.unrecognized_keys,
        );
        assert.strictEqual(unrecognizedIssues.length, 1);
      }
    });

    it('merges overlapping allOf properties when one branch specifies a default and another does not', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        allOf: [
          {
            type: 'object',
            properties: {
              mode: {type: 'string', minLength: 2, default: 'auto'},
              format: {type: 'string', minLength: 2},
            },
          },
          {
            type: 'object',
            properties: {
              mode: {type: 'string', maxLength: 10},
              format: {type: 'string', maxLength: 8, default: 'json'},
            },
          },
        ],
      });

      assert.deepStrictEqual(schema.parse({}), {mode: 'auto', format: 'json'});
      assert.deepStrictEqual(schema.parse({mode: 'manual', format: 'yaml'}), {
        mode: 'manual',
        format: 'yaml',
      });
      assert.strictEqual(schema.safeParse({mode: 'x'}).success, false);
      assert.strictEqual(schema.safeParse({format: 'too-long-format'}).success, false);
    });

    it('enforces dependentSchemas on function arguments and nested objects including unevaluatedProperties: false', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        unevaluatedProperties: false,
        properties: {
          creditCard: {type: 'string'},
          nested: {
            type: 'object',
            properties: {
              enableAuth: {type: 'boolean'},
            },
            dependentSchemas: {
              enableAuth: {
                properties: {
                  token: {type: 'string', minLength: 8},
                },
                required: ['token'],
              },
            },
          },
        },
        dependentSchemas: {
          creditCard: {
            properties: {
              billingZip: {type: 'string', pattern: '^[0-9]{5}$'},
            },
            required: ['billingZip'],
          },
        },
      });

      assert.strictEqual(schema.safeParse({}).success, true);
      assert.strictEqual(schema.safeParse({creditCard: '4111-1111'}).success, false);
      assert.strictEqual(
        schema.safeParse({creditCard: '4111-1111', billingZip: 'bad'}).success,
        false,
      );
      assert.strictEqual(
        schema.safeParse({creditCard: '4111-1111', billingZip: '78641'}).success,
        true,
      );
      // `billingZip` is rejected when `creditCard` is absent (since dependentSchemas was not triggered)
      assert.strictEqual(schema.safeParse({billingZip: '78641'}).success, false);

      // Nested dependentSchemas validation
      assert.strictEqual(schema.safeParse({nested: {enableAuth: true}}).success, false);
      assert.strictEqual(
        schema.safeParse({nested: {enableAuth: true, token: 'short'}}).success,
        false,
      );
      assert.strictEqual(
        schema.safeParse({nested: {enableAuth: true, token: 'long-secret-token'}}).success,
        true,
      );
    });

    it('enforces JSON Schema keywords end-to-end via Catalog.fromJson() for components and AgentFunctions', () => {
      const catalog = Catalog.fromJson({
        catalogId: 'https://example.com',
        protocolVersion: '1.0',
        components: {
          FilterPanel: {
            type: 'object',
            properties: {
              component: {const: 'FilterPanel'},
              filters: {
                type: 'object',
                properties: {
                  query: {type: 'string'},
                  exact: {type: 'boolean'},
                },
                minProperties: 1,
                maxProperties: 2,
                dependentRequired: {
                  exact: ['query'],
                },
                not: {required: ['forbiddenFlag']},
              },
            },
            required: ['component', 'filters'],
          },
        },
        functions: {
          searchItems: {
            type: 'object',
            properties: {
              '@call': {const: 'searchItems'},
              args: {
                type: 'object',
                unevaluatedProperties: false,
                properties: {
                  mode: {type: 'string'},
                },
                if: {
                  properties: {mode: {const: 'range'}},
                  required: ['mode'],
                },
                then: {
                  properties: {
                    min: {type: 'number'},
                    max: {type: 'number'},
                  },
                  required: ['min', 'max'],
                },
                else: {
                  properties: {
                    term: {type: 'string', minLength: 2},
                  },
                  required: ['term'],
                },
              },
            },
            required: ['@call', 'args'],
          },
        },
      });

      // Component property validation via PayloadValidator + Catalog.fromJson()
      const validator = new PayloadValidator(catalog, STRICT_VALIDATION);
      validator.validateComponent({
        id: 'panel_1',
        component: 'FilterPanel',
        filters: {query: 'shoes', exact: true},
      });

      assert.throws(
        () =>
          validator.validateComponent({
            id: 'panel_empty',
            component: 'FilterPanel',
            filters: {},
          }),
        A2uiValidationError,
      );

      assert.throws(
        () =>
          validator.validateComponent({
            id: 'panel_dep',
            component: 'FilterPanel',
            filters: {exact: true},
          }),
        A2uiValidationError,
      );

      assert.throws(
        () =>
          validator.validateComponent({
            id: 'panel_not',
            component: 'FilterPanel',
            filters: {query: 'shoes', forbiddenFlag: true},
          }),
        A2uiValidationError,
      );

      // AgentFunction argument validation via Catalog.fromJson()
      const searchFn = catalog.functions.get('searchItems');
      assert.ok(searchFn);
      assert.strictEqual(searchFn.schema.safeParse({mode: 'range', min: 1, max: 10}).success, true);
      assert.strictEqual(searchFn.schema.safeParse({mode: 'range', min: 1}).success, false);
      assert.strictEqual(searchFn.schema.safeParse({mode: 'keyword', term: 'boots'}).success, true);
      assert.strictEqual(
        searchFn.schema.safeParse({mode: 'keyword', term: 'boots', min: 1}).success,
        false,
      );
    });

    it('enforces typeless array constraints (items, minItems, maxItems, uniqueItems) and negated array bounds', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          typelessList: {
            items: {type: 'string'},
            minItems: 1,
            maxItems: 2,
            uniqueItems: true,
          },
          notNonEmpty: {
            not: {minItems: 1},
          },
        },
      });

      // Empty array fails minItems: 1
      assert.strictEqual(schema.safeParse({typelessList: []}).success, false);
      // Valid 1-2 unique strings succeed
      assert.strictEqual(schema.safeParse({typelessList: ['a']}).success, true);
      assert.strictEqual(schema.safeParse({typelessList: ['a', 'b']}).success, true);
      // Duplicate items fail uniqueItems: true
      assert.strictEqual(schema.safeParse({typelessList: ['a', 'a']}).success, false);
      // > 2 items fail maxItems: 2
      assert.strictEqual(schema.safeParse({typelessList: ['a', 'b', 'c']}).success, false);
      // Wrong item type fails items: { type: 'string' }
      assert.strictEqual(schema.safeParse({typelessList: [123]}).success, false);
      // Non-arrays vacuously pass typeless array constraints
      assert.strictEqual(schema.safeParse({typelessList: 'not-an-array'}).success, true);

      // { not: { minItems: 1 } } accepts empty arrays and rejects non-empty arrays and non-arrays
      assert.strictEqual(schema.safeParse({notNonEmpty: []}).success, true);
      assert.strictEqual(schema.safeParse({notNonEmpty: ['x']}).success, false);
      assert.strictEqual(schema.safeParse({notNonEmpty: 'not-an-array'}).success, false);
    });

    it('formats PayloadValidator errors on additionalProperties: false + anyOf without throwing TypeError', () => {
      const catalog = Catalog.fromJson({
        catalogId: 'https://example.com',
        protocolVersion: '1.0',
        components: {
          StrictUnionCard: {
            type: 'object',
            properties: {
              component: {const: 'StrictUnionCard'},
              payload: {
                type: 'object',
                properties: {
                  id: {type: 'string'},
                },
                additionalProperties: false,
                anyOf: [{properties: {siblingOnly: {type: 'string'}}}],
              },
            },
            required: ['component', 'payload'],
          },
        },
      });

      const validator = new PayloadValidator(catalog, STRICT_VALIDATION);
      assert.throws(
        () =>
          validator.validateComponent({
            id: 'card_1',
            component: 'StrictUnionCard',
            payload: {id: '123', siblingOnly: 'rejected'},
          }),
        A2uiValidationError,
      );
    });

    it('supports patternProperties inside $ref and allOf branches in function arguments', () => {
      const catalog = Catalog.fromJson({
        catalogId: 'https://example.com',
        protocolVersion: '1.0',
        $defs: {
          DynamicMetaBranch: {
            patternProperties: {
              '^x_': {type: 'string'},
            },
          },
        },
        functions: {
          taggedSearch: {
            type: 'object',
            properties: {
              '@call': {const: 'taggedSearch'},
              args: {
                allOf: [
                  {$ref: '#/$defs/DynamicMetaBranch'},
                  {
                    type: 'object',
                    properties: {query: {type: 'string'}},
                    required: ['query'],
                  },
                ],
              },
            },
            required: ['@call', 'args'],
          },
        },
      });

      const taggedSearch = catalog.functions.get('taggedSearch')!;
      assert.strictEqual(
        taggedSearch.schema.safeParse({query: 'shoes', x_tag: 'sale'}).success,
        true,
      );
      assert.strictEqual(
        taggedSearch.schema.safeParse({query: 'shoes', x_tag: 123}).success,
        false,
      );
      assert.strictEqual(
        taggedSearch.schema.safeParse({query: 'shoes', unknownKey: 'nope'}).success,
        false,
      );
    });

    it('handles cyclic $defs with unevaluatedProperties: false without infinite recursion', () => {
      const doc = {
        $defs: {
          TreeNode: {
            type: 'object',
            unevaluatedProperties: false,
            allOf: [
              {
                properties: {
                  name: {type: 'string'},
                  parent: {$ref: '#/$defs/TreeNode'},
                },
                required: ['name'],
              },
            ],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            tree: {$ref: '#/$defs/TreeNode'},
          },
          required: ['tree'],
        },
        doc,
      );

      assert.strictEqual(
        schema.safeParse({tree: {name: 'child', parent: {name: 'root'}}}).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({tree: {name: 'child', undeclared: true}}).success,
        false,
      );
    });

    it('enforces typeless schema-valued additionalProperties on objects while vacuously passing non-objects', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          typedMap: {
            additionalProperties: {type: 'number'},
          },
        },
      });

      assert.strictEqual(schema.safeParse({typedMap: {a: 1, b: 2}}).success, true);
      assert.strictEqual(schema.safeParse({typedMap: {a: 1, b: 'nope'}}).success, false);
      assert.strictEqual(schema.safeParse({typedMap: 'not-an-object'}).success, true);
    });

    it('disqualifies allOf fast-path merging when branches define schema-valued additionalProperties or dependentSchemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          merged: {
            allOf: [
              {
                type: 'object',
                properties: {a: {type: 'string'}},
                additionalProperties: {type: 'number'},
              },
              {
                type: 'object',
                properties: {b: {type: 'number'}},
                dependentSchemas: {
                  b: {required: ['a']},
                },
              },
            ],
          },
          locallyClosed: {
            allOf: [
              {
                type: 'object',
                properties: {a: {type: 'string'}},
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {b: {type: 'string'}},
              },
            ],
          },
        },
      });

      // Valid: a is string, b is number (satisfies branch 1 additionalProperties: number), extra key 'c' is number
      assert.strictEqual(schema.safeParse({merged: {a: 'ok', b: 10, c: 42}}).success, true);
      // Fails branch 1 schema-valued additionalProperties ('c' must be number, not string)
      assert.strictEqual(schema.safeParse({merged: {a: 'ok', b: 10, c: 'bad'}}).success, false);
      // Fails branch 2 dependentSchemas ('b' requires 'a')
      assert.strictEqual(schema.safeParse({merged: {b: 10}}).success, false);

      // Branch 1 additionalProperties: false is scoped locally to branch 1 (rejects sibling branch 2 key 'b')
      assert.strictEqual(schema.safeParse({locallyClosed: {a: 'ok'}}).success, true);
      assert.strictEqual(schema.safeParse({locallyClosed: {a: 'ok', b: 'sibling'}}).success, false);
    });

    it('does not drop property-less allOf branches when another branch expands into multiple subschemas', () => {
      const doc = {
        $defs: {
          ExpandedRef: {
            allOf: [
              {type: 'object', properties: {a: {type: 'string'}}},
              {type: 'object', properties: {b: {type: 'string'}}},
            ],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            item: {
              allOf: [{$ref: '#/$defs/ExpandedRef'}, {type: 'object', minProperties: 3}],
            },
          },
        },
        doc,
      );

      // Branch 1 expands to 2 subschemas while branch 2 has 0 property subschemas; minProperties: 3 must still be enforced
      assert.strictEqual(schema.safeParse({item: {a: '1', b: '2'}}).success, false);
      assert.strictEqual(schema.safeParse({item: {a: '1', b: '2', c: '3'}}).success, true);
    });

    it('handles Object.prototype property names like toString and constructor in function arguments', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          toString: {type: 'string'},
          constructor: {type: 'number'},
          valueOf: {type: 'boolean'},
        },
        required: ['toString'],
      });

      assert.strictEqual(
        schema.safeParse({toString: 'hello', constructor: 42, valueOf: true}).success,
        true,
      );
      assert.strictEqual(schema.safeParse({toString: 123}).success, false);
    });

    it('enforces schema-valued unevaluatedProperties on unrecognized keys', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          known: {type: 'string'},
        },
        allOf: [
          {
            properties: {
              fromBranch: {type: 'boolean'},
            },
          },
        ],
        unevaluatedProperties: {type: 'number'},
      });

      // Evaluated keys ('known' and 'fromBranch') keep their own types; unevaluated keys ('extraCount') must be numbers
      assert.strictEqual(
        schema.safeParse({known: 'hi', fromBranch: true, extraCount: 42}).success,
        true,
      );
      // Unevaluated key with wrong type fails schema-valued unevaluatedProperties
      assert.strictEqual(
        schema.safeParse({known: 'hi', fromBranch: true, extraCount: 'not-a-number'}).success,
        false,
      );
    });

    it('treats shorthand parameter maps with parameters named items or contains as parameter maps rather than JSON Schemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        items: {type: 'array', items: {type: 'string'}},
        contains: {type: 'string'},
      });

      assert.strictEqual(schema.safeParse({items: ['a', 'b'], contains: 'a'}).success, true);
      assert.strictEqual(schema.safeParse({items: 'not-an-array', contains: 'a'}).success, false);
    });

    it('does not emit duplicate validation issues when dependentSchemas is paired with oneOf in function arguments', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string'},
          target: {type: 'string'},
        },
        dependentSchemas: {
          mode: {required: ['target']},
        },
        oneOf: [{properties: {mode: {const: 'fast'}}}, {properties: {mode: {const: 'safe'}}}],
      });

      const res = schema.safeParse({mode: 'fast'});
      assert.strictEqual(res.success, false);
      if (!res.success) {
        assert.strictEqual(res.error.issues.length, 1);
      }
    });

    it('enforces required keys absent from properties in function arguments and allOf fast paths', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          known: {type: 'string'},
          nestedAllOf: {
            allOf: [
              {type: 'object', properties: {a: {type: 'string'}}},
              {type: 'object', required: ['undeclaredReq']},
            ],
          },
        },
        required: ['id'],
        additionalProperties: true,
      });

      assert.strictEqual(schema.safeParse({known: 'hi'}).success, false);
      assert.strictEqual(schema.safeParse({id: '1', nestedAllOf: {a: 'ok'}}).success, false);
      assert.strictEqual(
        schema.safeParse({id: '1', nestedAllOf: {a: 'ok', undeclaredReq: 123}}).success,
        true,
      );
    });

    it('evaluates oneOf independently when combined with a required-disjunction anyOf in function arguments', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          a: {type: 'string'},
          b: {type: 'string'},
          mode: {type: 'string'},
        },
        anyOf: [{required: ['a']}, {required: ['b']}],
        oneOf: [{properties: {mode: {const: 'fast'}}}, {properties: {mode: {const: 'safe'}}}],
      });

      assert.strictEqual(schema.safeParse({a: 'x', mode: 'fast'}).success, true);
      assert.strictEqual(schema.safeParse({a: 'x', mode: 'invalid'}).success, false);
      assert.strictEqual(schema.safeParse({mode: 'fast'}).success, false);
    });

    it('enforces boolean false schemas in conditional then: false and else: false', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          legacy: {type: 'boolean'},
          strictFlag: {type: 'boolean'},
        },
        allOf: [
          {
            if: {properties: {legacy: {const: true}}, required: ['legacy']},
            then: false,
          },
          {
            if: {properties: {strictFlag: {const: true}}, required: ['strictFlag']},
            else: false,
          },
        ],
      });

      assert.strictEqual(schema.safeParse({legacy: false, strictFlag: true}).success, true);
      assert.strictEqual(schema.safeParse({legacy: true, strictFlag: true}).success, false);
      assert.strictEqual(schema.safeParse({legacy: false, strictFlag: false}).success, false);
    });

    it('merges overlapping function argument properties when both allOf branches define default', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        allOf: [
          {
            type: 'object',
            properties: {
              mode: {type: 'string', default: 'fast'},
            },
          },
          {
            type: 'object',
            properties: {
              mode: {type: 'string', minLength: 2, default: 'safe'},
            },
          },
        ],
      });

      assert.deepStrictEqual(schema.parse({}), {mode: 'safe'});
      assert.deepStrictEqual(schema.parse({mode: 'turbo'}), {mode: 'turbo'});
      assert.strictEqual(schema.safeParse({mode: 'x'}).success, false);
    });

    it('handles combinators combining typeless object and primitive keywords without infinite recursion', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          value: {
            minProperties: 1,
            minLength: 3,
            oneOf: [{type: 'object'}, {type: 'string'}],
          },
        },
        required: ['value'],
      });

      assert.strictEqual(schema.safeParse({value: {a: 1}}).success, true);
      assert.strictEqual(schema.safeParse({value: {}}).success, false);
      assert.strictEqual(schema.safeParse({value: 'abc'}).success, true);
      assert.strictEqual(schema.safeParse({value: 'ab'}).success, false);
    });

    it('enforces local additionalProperties on root and allOf branches in function arguments', () => {
      const branchSchemaValued = convertFunctionArgsJsonSchemaToZod({
        allOf: [
          {
            type: 'object',
            properties: {a: {type: 'string'}},
            additionalProperties: {type: 'number'},
          },
          {
            type: 'object',
            properties: {b: {type: 'number'}},
          },
        ],
      });

      assert.strictEqual(branchSchemaValued.safeParse({a: 'ok', b: 1, c: 2}).success, true);
      assert.strictEqual(branchSchemaValued.safeParse({a: 'ok', b: 1, c: 'bad'}).success, false);

      const rootClosedWithAllOf = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {a: {type: 'string'}},
        additionalProperties: false,
        allOf: [
          {
            type: 'object',
            properties: {b: {type: 'string'}},
          },
        ],
      });

      assert.strictEqual(rootClosedWithAllOf.safeParse({a: 'ok'}).success, true);
      assert.strictEqual(rootClosedWithAllOf.safeParse({a: 'ok', b: 'sibling'}).success, false);
    });

    it('routes allOf property schemas with nested constraint nodes or overlapping keys to intersection fallback', () => {
      const definitionsDoc = {
        $defs: {
          MixedAllOfNode: {
            allOf: [{type: 'object', properties: {a: {type: 'string'}}}, {required: ['a']}],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            nestedConstraint: {
              allOf: [
                {$ref: '#/$defs/MixedAllOfNode'},
                {type: 'object', properties: {b: {type: 'number'}}},
              ],
            },
            overlappingProp: {
              allOf: [
                {type: 'object', properties: {code: {type: 'string', minLength: 2}}},
                {type: 'object', properties: {code: {type: 'string', maxLength: 4}}},
              ],
            },
          },
        },
        definitionsDoc,
      );

      assert.strictEqual(schema.safeParse({nestedConstraint: {b: 1}}).success, false);
      assert.strictEqual(schema.safeParse({nestedConstraint: {a: 'ok', b: 1}}).success, true);

      assert.strictEqual(schema.safeParse({overlappingProp: {code: 'x'}}).success, false);
      assert.strictEqual(schema.safeParse({overlappingProp: {code: 'abc'}}).success, true);
      assert.strictEqual(schema.safeParse({overlappingProp: {code: 'abcde'}}).success, false);
    });

    it('expands recursive $def references on child properties under unevaluatedProperties: false', () => {
      const definitionsDoc = {
        $defs: {
          RecursiveNode: {
            type: 'object',
            properties: {
              name: {type: 'string'},
              child: {
                unevaluatedProperties: false,
                allOf: [
                  {$ref: '#/$defs/RecursiveNode'},
                  {
                    type: 'object',
                    properties: {
                      depth: {type: 'number'},
                    },
                  },
                ],
              },
            },
            required: ['name'],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            root: {$ref: '#/$defs/RecursiveNode'},
          },
          required: ['root'],
        },
        definitionsDoc,
      );

      assert.strictEqual(
        schema.safeParse({
          root: {
            name: 'parent',
            child: {
              name: 'nested',
              depth: 1,
            },
          },
        }).success,
        true,
      );

      assert.strictEqual(
        schema.safeParse({
          root: {
            name: 'parent',
            child: {
              name: 'nested',
              depth: 1,
              invalidKey: true,
            },
          },
        }).success,
        false,
      );
    });

    it('evaluates object constraints before property defaults are materialized', () => {
      const maxPropsSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string', default: 'auto'},
          target: {type: 'string'},
        },
        maxProperties: 1,
      });

      assert.deepStrictEqual(maxPropsSchema.parse({target: 'primary'}), {
        mode: 'auto',
        target: 'primary',
      });
      assert.strictEqual(
        maxPropsSchema.safeParse({mode: 'manual', target: 'primary'}).success,
        false,
      );

      const minPropsSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string', default: 'auto'},
        },
        minProperties: 1,
      });

      assert.strictEqual(minPropsSchema.safeParse({}).success, false);
      assert.deepStrictEqual(minPropsSchema.parse({mode: 'manual'}), {mode: 'manual'});

      const depSchema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string', default: 'auto'},
          reason: {type: 'string'},
        },
        dependentRequired: {
          mode: ['reason'],
        },
        dependentSchemas: {
          mode: {required: ['reason']},
        },
      });

      assert.deepStrictEqual(depSchema.parse({}), {mode: 'auto'});
      assert.strictEqual(depSchema.safeParse({mode: 'manual'}).success, false);
      assert.deepStrictEqual(depSchema.parse({mode: 'manual', reason: 'override'}), {
        mode: 'manual',
        reason: 'override',
      });
    });

    it('avoids duplicate validation issues when minProperties or dependentRequired is paired with oneOf in function arguments', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          mode: {type: 'string'},
          target: {type: 'string'},
        },
        minProperties: 2,
        dependentRequired: {
          mode: ['target'],
        },
        oneOf: [{properties: {mode: {const: 'fast'}}}, {properties: {mode: {const: 'safe'}}}],
      });

      const res = schema.safeParse({mode: 'fast'});
      assert.strictEqual(res.success, false);
      if (!res.success) {
        assert.strictEqual(res.error.issues.length, 2);
      }
    });

    it('does not create no-op wrappers for unimplemented propertyNames or contains keywords in typeless schemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          notPropNames: {
            not: {propertyNames: {pattern: '^[a-z]+$'}},
          },
          notContains: {
            not: {contains: {type: 'number'}},
          },
        },
      });

      assert.strictEqual(schema.safeParse({notPropNames: {a: 1}}).success, false);
      assert.strictEqual(schema.safeParse({notContains: [1, 2]}).success, false);
    });

    it('preserves descriptions and REF metadata when merging overlapping defaulted properties across allOf branches', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        allOf: [
          {
            type: 'object',
            properties: {
              label: {
                type: 'string',
                description: 'REF:common_types.json#/$defs/DynamicString|Primary label',
                default: 'Hello',
              },
            },
          },
          {
            type: 'object',
            properties: {
              label: {
                type: 'string',
                minLength: 2,
              },
            },
          },
        ],
      }) as z.ZodObject<z.ZodRawShape>;

      assert.strictEqual(
        schema.shape.label.description,
        'REF:common_types.json#/$defs/DynamicString|Primary label',
      );
      assert.deepStrictEqual(schema.parse({}), {label: 'Hello'});
    });

    it('enforces boolean schemas in conditional if: true / if: false and negation not: true / not: false', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        unevaluatedProperties: false,
        properties: {
          alwaysThen: {
            type: 'object',
            unevaluatedProperties: false,
            if: true,
            then: {
              properties: {a: {type: 'string'}},
              required: ['a'],
            },
            else: {
              properties: {b: {type: 'string'}},
              required: ['b'],
            },
          },
          alwaysElse: {
            type: 'object',
            unevaluatedProperties: false,
            if: false,
            then: {
              properties: {a: {type: 'string'}},
              required: ['a'],
            },
            else: {
              properties: {b: {type: 'string'}},
              required: ['b'],
            },
          },
          neverValid: {
            not: true,
          },
          alwaysValid: {
            not: false,
          },
        },
        if: true,
        then: {
          properties: {
            alwaysThen: {type: 'object'},
            alwaysElse: {type: 'object'},
            neverValid: {},
            alwaysValid: {},
          },
        },
      });

      assert.strictEqual(
        schema.safeParse({
          alwaysThen: {a: 'ok'},
          alwaysElse: {b: 'ok'},
          alwaysValid: 'anything',
        }).success,
        true,
      );
      assert.strictEqual(
        schema.safeParse({
          alwaysThen: {b: 'wrong-branch'},
          alwaysElse: {b: 'ok'},
        }).success,
        false,
      );
      assert.strictEqual(
        schema.safeParse({
          alwaysThen: {a: 'ok'},
          alwaysElse: {a: 'wrong-branch'},
        }).success,
        false,
      );
      assert.strictEqual(
        schema.safeParse({
          alwaysThen: {a: 'ok'},
          alwaysElse: {b: 'ok'},
          neverValid: 'rejected',
        }).success,
        false,
      );

      const topLevelNotTrue = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {a: {type: 'string'}},
        not: true,
      });
      assert.strictEqual(topLevelNotTrue.safeParse({}).success, false);
      assert.strictEqual(topLevelNotTrue.safeParse({a: 'x'}).success, false);
    });

    it('enforces boolean false subschemas in properties and keywords adjacent to $ref', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          forbiddenProp: false,
          allowedAny: true,
          greeting: {
            $ref: 'common_types.json#/$defs/DynamicString',
            default: 'Hi',
          },
        },
      });

      assert.deepStrictEqual(schema.parse({allowedAny: 123}), {
        allowedAny: 123,
        greeting: 'Hi',
      });
      assert.strictEqual(schema.safeParse({forbiddenProp: 'anything'}).success, false);
    });

    it('emits a single unrecognized_keys issue for unevaluatedProperties: false on function arguments', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {a: {type: 'string'}},
        unevaluatedProperties: false,
      });

      const res = schema.safeParse({a: 'ok', extra: 1});
      assert.strictEqual(res.success, false);
      if (!res.success) {
        const unrecognized = res.error.issues.filter(
          i => i.code === z.ZodIssueCode.unrecognized_keys,
        );
        assert.strictEqual(unrecognized.length, 1);
      }
    });

    it('evaluates local additionalProperties: false before sibling branch defaults materialize', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        allOf: [
          {
            type: 'object',
            properties: {a: {type: 'string'}},
            additionalProperties: false,
          },
          {
            type: 'object',
            properties: {b: {type: 'string', default: 'auto'}},
          },
        ],
      });

      assert.deepStrictEqual(schema.parse({a: 'ok'}), {a: 'ok', b: 'auto'});
      assert.strictEqual(schema.safeParse({a: 'ok', b: 'explicit'}).success, false);
    });

    it('disqualifies allOf fast-path merge for $ref sibling keywords, boolean if, and non-object constraints', () => {
      const doc = {
        $defs: {
          BaseObj: {
            type: 'object',
            properties: {a: {type: 'string'}},
          },
          RefWithSibling: {
            allOf: [
              {
                $ref: '#/$defs/BaseObj',
                properties: {b: {type: 'number'}},
                required: ['b'],
              },
            ],
          },
          BooleanIfObj: {
            allOf: [
              {type: 'object', properties: {flag: {type: 'boolean'}}},
              {if: false, then: {required: ['missing']}, else: {required: ['flag']}},
            ],
          },
          MixedStringConstraint: {
            allOf: [{minLength: 3}, {maxLength: 5}],
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            refSibling: {$ref: '#/$defs/RefWithSibling'},
            boolIf: {$ref: '#/$defs/BooleanIfObj'},
            strVal: {$ref: '#/$defs/MixedStringConstraint'},
          },
        },
        doc,
      );

      assert.strictEqual(schema.safeParse({refSibling: {a: 'x'}}).success, false);
      assert.strictEqual(schema.safeParse({refSibling: {a: 'x', b: 1}}).success, true);
      assert.strictEqual(schema.safeParse({boolIf: {}}).success, false);
      assert.strictEqual(schema.safeParse({boolIf: {flag: true}}).success, true);
      assert.strictEqual(schema.safeParse({strVal: 'abcd'}).success, true);
      assert.strictEqual(schema.safeParse({strVal: 'ab'}).success, false);
    });

    it('enforces boolean false subschemas in array items and patternProperties', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          emptyArrOnly: {
            type: 'array',
            items: false,
          },
          noPrivateKeys: {
            type: 'object',
            properties: {ok: {type: 'string'}},
            patternProperties: {'^_': false},
          },
        },
      });

      assert.strictEqual(schema.safeParse({emptyArrOnly: []}).success, true);
      assert.strictEqual(schema.safeParse({emptyArrOnly: ['item']}).success, false);
      assert.strictEqual(schema.safeParse({noPrivateKeys: {ok: 'yes'}}).success, true);
      assert.strictEqual(schema.safeParse({noPrivateKeys: {ok: 'yes', _secret: 1}}).success, false);
    });

    it('preserves default values on optional $ref properties with sibling constraints', () => {
      const doc = {
        $defs: {
          DefaultedMode: {
            type: 'string',
            default: 'standard',
          },
        },
      };

      const schema = convertFunctionArgsJsonSchemaToZod(
        {
          type: 'object',
          properties: {
            mode: {
              $ref: '#/$defs/DefaultedMode',
              not: {const: 'forbidden'},
            },
          },
        },
        doc,
      );

      assert.deepStrictEqual(schema.parse({}), {mode: 'standard'});
      assert.strictEqual(schema.safeParse({mode: 'forbidden'}).success, false);
    });
    it('preserves unrecognized_keys metadata on conditional if/then/else failures', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {mode: {type: 'string'}},
        if: {properties: {mode: {const: 'strict'}}, required: ['mode']},
        then: {
          type: 'object',
          properties: {mode: {type: 'string'}},
          additionalProperties: false,
        },
      });

      const res = schema.safeParse({mode: 'strict', extraKey: 123});
      assert.strictEqual(res.success, false);
      if (!res.success) {
        const unrecognized = res.error.issues.find(
          i => i.code === z.ZodIssueCode.unrecognized_keys,
        );
        assert.ok(unrecognized);
        if (unrecognized?.code === z.ZodIssueCode.unrecognized_keys) {
          assert.deepStrictEqual(unrecognized.keys, ['extraKey']);
        }
      }
    });

    it('enforces function-argument oneOf/anyOf with boolean false branches or array-typed object branches', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          payload: {
            oneOf: [
              {type: ['object', 'null'], properties: {id: {type: 'string'}}, required: ['id']},
              false,
            ],
          },
        },
        anyOf: [
          {type: ['object', 'null'], properties: {payload: {}}, required: ['payload']},
          false,
        ],
      });

      assert.strictEqual(schema.safeParse({payload: {id: '123'}}).success, true);
      assert.strictEqual(schema.safeParse({payload: null}).success, true);
      assert.strictEqual(schema.safeParse({}).success, false);
    });

    it('treats explicit undefined property values as absent for required and dependentSchemas', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        properties: {
          trigger: {type: 'string'},
          target: {type: 'string'},
        },
        required: ['id'],
        dependentSchemas: {
          trigger: {required: ['target']},
        },
      });

      assert.strictEqual(schema.safeParse({id: undefined}).success, false);
      assert.strictEqual(schema.safeParse({id: '1', trigger: undefined}).success, true);
      assert.strictEqual(schema.safeParse({id: '1', trigger: 'on'}).success, false);
      assert.strictEqual(schema.safeParse({id: '1', trigger: 'on', target: 'ok'}).success, true);
    });

    it('preserves REF marker when a second allOf branch overrides plain description on a common type', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        allOf: [
          {
            type: 'object',
            properties: {
              enabled: {$ref: 'common_types.json#/$defs/DynamicBoolean'},
            },
          },
          {
            type: 'object',
            properties: {
              enabled: {description: 'Whether the feature is active'},
            },
          },
        ],
      }) as z.ZodObject<z.ZodRawShape>;

      assert.strictEqual(
        schema.shape.enabled.description,
        'REF:common_types.json#/$defs/DynamicBoolean|Whether the feature is active',
      );
    });

    it('uses Object.prototype.hasOwnProperty in anyOf required-disjunction checks', () => {
      const schema = convertFunctionArgsJsonSchemaToZod({
        type: 'object',
        additionalProperties: true,
        anyOf: [{required: ['toString']}, {required: ['valueOf']}],
      });

      assert.strictEqual(schema.safeParse({}).success, false);
      assert.strictEqual(schema.safeParse({toString: 'custom'}).success, true);
    });
  });
});
