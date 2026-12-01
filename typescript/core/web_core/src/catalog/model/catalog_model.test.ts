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

import assert from 'node:assert';
import {describe, it} from 'node:test';

import {A2uiCatalogError} from '../../errors.js';
import {
  a2uiType,
  allowedReturnTypesForDefinition,
  buildModelReferenceMap,
  CATALOG_DOCUMENT_FORMAT_VERSION,
  coerceModelDynamicBooleans,
  componentDefinitionToJsonSchema,
  defineCatalog,
  defineComponent,
  defineFunction,
  defineSurfaceProperties,
  definitionEnvelopeLayout,
  definitionToBehavior,
  extractDefinitionRefFields,
  findDynamicBooleanParamNames,
  functionDefinitionToJsonSchema,
  functionReturnTypeName,
  getFunctionDefinitionParameterNames,
  isCatalogDocument,
  isComponentDefinition,
  isDataBindingValue,
  isFunctionCallValue,
  jsonSchemaToModel,
  modelToJsonSchema,
  parseCatalogDocument,
  serializeCatalogDocument,
  t,
  validateCatalogValue,
  validateComponentProperties,
  validateFunctionArguments,
  validateSurfaceProperties,
  type DataTypeDefinition,
  type ModelValidationResult,
  type ResolveDefinitionProps,
  type ResolveFunctionDefinitionArgs,
} from './index.js';

const {param: p, string: s, number: n, boolean: b} = t;
const REQ = {required: true} as const;
const DYN = {dynamic: true} as const;
const is: typeof assert.strictEqual = assert.strictEqual;
const eq: typeof assert.deepStrictEqual = assert.deepStrictEqual;

describe('Canonical zero-dependency CatalogModel', () => {
  it('authors a typed catalog purely with builders and preserves compile-time literal inference', () => {
    const BadgeDef = defineComponent({
      name: 'Badge',
      description: 'Status badge with dynamic label and optional trailing child.',
      checkable: true,
      allowedParents: ['Row', 'Column', 'Surface'],
      allowedChildren: ['Icon'],
      parameters: [
        p('label', s({dynamic: true, minLength: 1}), REQ),
        p('tone', t.enum(['info', 'warning', 'error'], {default: 'info'})),
        p('count', t.integer({min: 0, max: 99, dynamic: true})),
        p('leading', t.child()),
        p('actions', t.childList()),
        p('onTap', t.action()),
      ],
    });
    const ClampFnDef = defineFunction({
      name: 'clamp',
      description: 'Clamps a number between optional bounds.',
      returnType: 'number',
      parameters: [p('value', n(), REQ), p('min', n()), p('max', n())],
      atLeastOneOf: [['min', 'max']],
    });
    const SurfacePropsDef = defineSurfaceProperties({
      description: 'Theme configuration.',
      properties: [
        p('primaryColor', s({pattern: '^#[0-9a-fA-F]{6}$'})),
        p('density', t.enum(['compact', 'comfortable'])),
      ],
    });
    const catalogModel = defineCatalog({
      catalogId: 'https://example.com/catalogs/badges/v1',
      protocolVersion: '1.0',
      title: 'Badge Catalog',
      types: {Weight: a2uiType.number({min: 0, description: 'Flex weight.'})},
      surfaceProperties: SurfacePropsDef,
      components: [BadgeDef],
      functions: [ClampFnDef],
    });

    is(catalogModel.formatVersion, CATALOG_DOCUMENT_FORMAT_VERSION);
    is(catalogModel.components?.length, 1);
    is(catalogModel.functions?.length, 1);

    // Compile-time type assertions verifying literal inference without Zod.
    type BadgeProps = ResolveDefinitionProps<typeof BadgeDef>;
    const sampleBadgeProps: BadgeProps = {
      label: 'Active',
      tone: 'warning',
      count: 3,
      leading: 'icon-1',
      actions: [{id: 'btn-1', basePath: '/'}],
      onTap: async () => {},
      setLabel: (_v: string) => {},
      setCount: (_v: number) => {},
      isValid: true,
      validationErrors: [],
    };
    is(sampleBadgeProps.label, 'Active');
    is(sampleBadgeProps.tone, 'warning');

    type ClampArgs = ResolveFunctionDefinitionArgs<typeof ClampFnDef>;
    const sampleClampArgs: ClampArgs = {value: 10, min: 0, max: 5};
    is(sampleClampArgs.value, 10);
  });

  describe('Catalog Document parsing and serialization rules', () => {
    const validDoc = {
      formatVersion: '1.0',
      catalogId: 'https://example.com/cat/v1',
      protocolVersion: '1.0',
      title: 'Test Catalog',
      types: {Weight: {type: 'number', min: 0}},
      surfaceProperties: {properties: [{name: 'accent', type: 'string'}]},
      components: [
        {
          name: 'Card',
          description: 'A card container.',
          parameters: [
            {name: 'title', type: 'string', dynamic: true, required: true},
            {name: 'weight', type: 'ref', ref: 'Weight'},
            {name: 'body', type: 'child', required: true},
          ],
        },
      ],
      functions: [
        {
          name: 'openDoc',
          returnType: 'void',
          allowedCallers: 'rendererOnly',
          requiresUserActivation: true,
          parameters: [{name: 'url', type: 'string', format: 'uri', required: true}],
        },
      ],
    };

    it('detects Catalog Documents via isCatalogDocument', () => {
      is(isCatalogDocument(validDoc), true);
      for (const x of [{catalogId: 'legacy', components: {}}, null, []]) {
        is(isCatalogDocument(x), false);
      }
    });

    it('round-trips a valid Catalog Document losslessly', () => {
      const model = parseCatalogDocument(validDoc);
      const serialized = serializeCatalogDocument(model);
      eq(parseCatalogDocument(serialized), model);
      is(serialized['formatVersion'], '1.0');
    });

    it('rejects unsupported formatVersion, invalid identifiers, duplicates, unresolved refs, component-only leaks, and bad atLeastOneOf', () => {
      const bad = {formatVersion: '1.0', catalogId: 'https://example.com/bad'} as const;
      const withC = (components: unknown[]) => ({...bad, components});
      const withF = (functions: unknown[]) => ({...bad, functions});
      const dupFns = [
        {name: 'dupFn', returnType: 'string'},
        {name: 'dupFn', returnType: 'number'},
      ];
      const badRangeFn = {
        name: 'range',
        returnType: 'boolean',
        parameters: [{name: 'min', type: 'number'}],
        atLeastOneOf: [['min', 'missingParam']],
      };
      const cases: ReadonlyArray<readonly [string, Record<string, unknown>, RegExp]> = [
        ['formatVersion 2.0', {...validDoc, formatVersion: '2.0'}, /formatVersion/],
        ['formatVersion 0.9', {...validDoc, formatVersion: '0.9'}, /formatVersion/],
        ['reserved Surface', withC([{name: 'Surface'}]), /Surface/],
        ['non-UAX31 component', withC([{name: '123Invalid'}]), /UAX #31/],
        [
          'non-UAX31 param',
          withC([{name: 'Card', parameters: [{name: 'bad-param', type: 'string'}]}]),
          /UAX #31/,
        ],
        ['duplicate component', withC([{name: 'Dup'}, {name: 'Dup'}]), /Duplicate component/],
        ['duplicate function', withF(dupFns), /Duplicate function/],
        [
          'unresolved ref',
          withC([{name: 'Box', parameters: [{name: 'w', type: 'ref', ref: 'DoesNotExist'}]}]),
          /local type reference 'DoesNotExist'/,
        ],
        [
          'comp-only in fn',
          withF([{name: 'badFn', returnType: 'void', parameters: [{name: 'slot', type: 'child'}]}]),
          /component-only type/i,
        ],
        [
          'comp-only in types',
          {...bad, types: {BadAlias: {type: 'action'}}},
          /component-only type/i,
        ],
        [
          'comp-only in surfaceProps',
          {...bad, surfaceProperties: {properties: [{name: 'badSlot', type: 'childList'}]}},
          /component-only type/i,
        ],
        ['undeclared atLeastOneOf', withF([badRangeFn]), /atLeastOneOf/],
      ];
      for (const [label, doc, pattern] of cases) {
        assert.throws(
          () => parseCatalogDocument(doc),
          err => err instanceof A2uiCatalogError && pattern.test(err.message),
          `expected rejection for ${label}`,
        );
      }

      for (const k of ['id', 'component', '@metadata', '@catalogId', '@accessibility', '@checks']) {
        const doc = withC([{name: 'Widget', parameters: [{name: k, type: 'string'}]}]);
        assert.throws(
          () => parseCatalogDocument(doc),
          A2uiCatalogError,
          `expected '${k}' rejected`,
        );
      }

      for (const disallowed of ['agentOnly', 'rendererOrAgent']) {
        const fn = {
          name: 'risky',
          returnType: 'void',
          allowedCallers: disallowed,
          requiresUserActivation: true,
        };
        assert.throws(
          () => parseCatalogDocument(withF([fn])),
          err => err instanceof A2uiCatalogError && /requiresUserActivation/.test(err.message),
        );
      }
      const okFns = [
        {name: 'clickA', returnType: 'void', requiresUserActivation: true},
        {
          name: 'clickB',
          returnType: 'void',
          allowedCallers: 'rendererOnly',
          requiresUserActivation: true,
        },
      ];
      assert.doesNotThrow(() =>
        parseCatalogDocument({
          formatVersion: '1.0',
          catalogId: 'https://example.com/ok',
          functions: okFns,
        }),
      );

      const rawComp = {
        name: 'Raw',
        parameters: [{name: 'x', type: 'rawJsonSchema' as const, schema: {type: 'string'}}],
      };
      assert.throws(() => parseCatalogDocument(withC([rawComp])), A2uiCatalogError);
      assert.throws(
        () => serializeCatalogDocument({...bad, components: [rawComp]}),
        err => err instanceof A2uiCatalogError && /rawJsonSchema/.test(err.message),
      );
    });
  });

  describe('Zero-dependency runtime validator (validateCatalogValue)', () => {
    it('validates dynamic bindings, bounds, patterns, formats, and defaults', () => {
      const def = defineComponent({
        name: 'Input',
        parameters: [
          p('label', s({dynamic: true, minLength: 2, maxLength: 20}), REQ),
          p('email', s({format: 'email'})),
          p('when', s({dynamic: true, format: ['date', 'time', 'date-time']})),
          p('step', t.integer({min: 1, max: 10, default: 1})),
          p('tags', t.array(s(), {minItems: 1, maxItems: 3, uniqueItems: true})),
          p('mode', t.enum(['a', 'b'])),
        ],
      });

      const okVal = validateComponentProperties(
        def,
        {
          label: {'@path': '/form/label'},
          email: 'ada@example.com',
          when: '2026-03-14T12:00:00Z',
          tags: ['one', 'two'],
          mode: 'a',
        },
        {protocolVersion: '1.0', applyDefaults: true},
      );
      is(okVal.success, true);
      if (okVal.success) is(okVal.data['step'], 1);

      const badPayloads = [
        {label: 'Name', email: {'@path': '/email'}},
        {label: 'Name', email: 'not-an-email'},
        {label: 'Name', tags: ['dup', 'dup']},
        {label: 'Name', step: 2.5},
      ];
      for (const badProps of badPayloads) {
        is(validateComponentProperties(def, badProps, {protocolVersion: '1.0'}).success, false);
      }
    });

    it('enforces exclusive (oneOf) vs inclusive (anyOf) union semantics', () => {
      const excl = t.union([t.enum(['md', 'lg']), s()], {exclusive: true});
      // 'md' matches BOTH branches -> fails exclusive union; '12px' matches only string -> passes.
      is(validateCatalogValue(excl, 'md').success, false);
      is(validateCatalogValue(excl, '12px').success, true);
      const incl = t.union([t.enum(['md', 'lg']), s()], {exclusive: false});
      is(validateCatalogValue(incl, 'md').success, true);
    });

    it('validates function arguments with atLeastOneOf and DynamicBoolean ValidationResult coercion', () => {
      const lengthFn = defineFunction({
        name: 'length',
        returnType: 'validationResult',
        parameters: [
          p('value', s(DYN), REQ),
          p('min', t.integer({min: 0})),
          p('max', t.integer({min: 0})),
        ],
        atLeastOneOf: [['min', 'max']],
      });
      is(validateFunctionArguments(lengthFn, {value: 'hi', min: 1}).success, true);
      is(validateFunctionArguments(lengthFn, {value: 'hi'}).success, false);

      const andFn = defineFunction({
        name: 'and',
        returnType: 'boolean',
        parameters: [p('values', t.array(b(DYN)), REQ)],
      });
      const vals = [
        {valid: true, message: 'ok', severity: 'error'},
        {valid: false, message: 'just a warning', severity: 'warning'},
        {valid: false, message: 'blocking error', severity: 'error'},
      ];
      const coerced = validateFunctionArguments(
        andFn,
        {values: vals},
        {protocolVersion: '1.0', coerceDynamicBoolean: true},
      );
      is(coerced.success, true);
      if (coerced.success) eq(coerced.data['values'], [true, false, false]);
    });

    it('validates surfaceProperties with additionalProperties semantics', () => {
      const sp = defineSurfaceProperties({
        properties: [p('primaryColor', s({pattern: '^#[0-9a-fA-F]{6}$'}))],
        additionalProperties: false,
      });
      is(validateSurfaceProperties(sp, {primaryColor: '#112233'}).success, true);
      is(validateSurfaceProperties(sp, {primaryColor: 'red'}).success, false);
      is(validateSurfaceProperties(sp, {primaryColor: '#112233', unknown: true}).success, false);
    });
  });

  describe('Direct zero-dep semantic helpers', () => {
    it('derives GenericBinder BehaviorNode, RefFields, EnvelopeLayout, and ReturnTypes directly', () => {
      const tabObj = t.object([p('title', s(DYN), REQ), p('panel', t.child(), REQ)]);
      const tabsDef = defineComponent({
        name: 'Tabs',
        checkable: true,
        parameters: [
          p('header', t.child()),
          p('children', t.childList()),
          p('onChange', t.action()),
          p('disabled', b(DYN)),
          p('metadata', s(DYN)), // custom bare 'metadata' property!
          p('tabs', t.array(tabObj)),
        ],
      });

      const behavior = definitionToBehavior(tabsDef);
      is(behavior.type, 'OBJECT');
      if (behavior.type === 'OBJECT') {
        eq(behavior.shape['header'], {type: 'STATIC'});
        eq(behavior.shape['children'], {type: 'STRUCTURAL'});
        eq(behavior.shape['onChange'], {type: 'ACTION'});
        eq(behavior.shape['disabled'], {type: 'DYNAMIC', isBoolean: true});
        eq(behavior.shape['@checks'], {type: 'CHECKABLE'});
        eq(behavior.shape['checks'], {type: 'CHECKABLE'});
        is(behavior.shape['tabs'].type, 'ARRAY');
      }

      const refFields = extractDefinitionRefFields(tabsDef);
      eq(refFields.get('header'), {kind: 'single'});
      eq(refFields.get('children'), {kind: 'list'});
      const tabsRef = refFields.get('tabs');
      assert.ok(tabsRef && tabsRef.kind === 'nested');
      eq([...tabsRef.keys], ['panel']);

      const refMap = buildModelReferenceMap([tabsDef]);
      eq([...refMap['Tabs'].singleRefs], ['header']);
      eq([...refMap['Tabs'].listRefs].sort(), ['children', 'tabs']);
      eq([...(refMap['Tabs'].nestedRefs?.['tabs'] ?? [])], ['panel']);

      const layout = definitionEnvelopeLayout(tabsDef);
      is(layout.customKeys.has('metadata'), true);
      is(layout.customKeys.has('checks'), false);
      is(layout.schemaKeys.get('checks'), '@checks');

      const fnDef = defineFunction({
        name: 'gate',
        returnType: 'boolean',
        parameters: [p('flag', b(DYN), REQ), p('label', s(DYN))],
      });
      eq([...findDynamicBooleanParamNames(fnDef)], ['flag']);
      eq([...(getFunctionDefinitionParameterNames(fnDef) ?? [])], ['flag', 'label']);
      eq([...(allowedReturnTypesForDefinition(s(DYN)) ?? [])], ['string']);
      eq([...(allowedReturnTypesForDefinition(b(DYN)) ?? [])], ['boolean']);
      is(allowedReturnTypesForDefinition(t.any(DYN)), undefined);
    });
  });

  describe('Refinement regression tests (cycles, strict formats, codec, and type inference)', () => {
    it('handles cyclic structural refs across all semantic helpers without stack overflow', () => {
      const cyclicTypes: Record<string, DataTypeDefinition> = {
        Node: t.object([p('label', s(DYN), REQ), p('enabled', b(DYN)), p('next', t.ref('Node'))]),
        RecArr: t.array(t.ref('RecArr')),
        ArrObj: t.array(t.object([p('nested', t.ref('ArrObj'))])),
        RecU: t.union([t.ref('RecU'), s(DYN)]),
        NonExclU: t.union([t.ref('NonExclU'), t.object([p('a', s())], DYN)], {exclusive: false}),
      };
      const treeComp = defineComponent({
        name: 'Tree',
        parameters: [
          p('root', t.ref('Node'), REQ),
          p('matrix', t.ref('RecArr')),
          p('nestedList', t.ref('ArrObj')),
          p('recUnion', t.ref('RecU')),
          p('openUnion', t.ref('NonExclU')),
        ],
      });

      const behavior = definitionToBehavior(treeComp, cyclicTypes);
      is(behavior.type, 'OBJECT');
      if (behavior.type === 'OBJECT') {
        const rootB = behavior.shape['root'];
        is(rootB.type, 'OBJECT');
        if (rootB.type === 'OBJECT') {
          eq(rootB.shape['label'], {type: 'DYNAMIC'});
          eq(rootB.shape['enabled'], {type: 'DYNAMIC', isBoolean: true});
        }
      }

      is(extractDefinitionRefFields(treeComp, cyclicTypes).size, 0);
      eq(buildModelReferenceMap([treeComp], cyclicTypes)['Tree'], {
        singleRefs: new Set(),
        listRefs: new Set(),
        nestedRefs: {},
      });

      const fnDef = defineFunction({
        name: 'walkNode',
        returnType: 'boolean',
        parameters: [p('node', t.ref('Node')), p('rec', t.ref('RecArr'))],
      });
      eq([...findDynamicBooleanParamNames(fnDef, cyclicTypes)], ['node']);
      eq([...(allowedReturnTypesForDefinition(t.ref('RecU'), cyclicTypes) ?? [])], ['string']);
      eq([...(allowedReturnTypesForDefinition(t.ref('NonExclU'), cyclicTypes) ?? [])], ['object']);
    });

    it('validates and coerces recursive ref values at arbitrary depth and errors on unguarded cycles', () => {
      const types: Record<string, DataTypeDefinition> = {
        Node: t.object([p('label', s(), REQ), p('flag', b(DYN)), p('next', t.ref('Node'))]),
      };
      const deep = {label: 'root', next: {label: 'child', next: {label: 'leaf'}}};
      is(validateCatalogValue(t.ref('Node'), deep, {types}).success, true);

      const invalidNested = validateCatalogValue(
        t.ref('Node'),
        {label: 'root', next: {label: 12345, bogusKey: true}},
        {types},
      );
      is(invalidNested.success, false);
      if (!invalidNested.success) {
        assert.ok(invalidNested.issues.some(i => i.path.join('.') === 'next.label'));
        assert.ok(invalidNested.issues.some(i => i.code === 'unrecognized_keys'));
      }

      const fnDef = defineFunction({
        name: 'process',
        returnType: 'void',
        parameters: [
          p('node', t.ref('Node')),
          p('flagsMap', t.object([], {additionalProperties: b(DYN)})),
          p('either', t.union([b(DYN), s()])),
        ],
      });
      const rawArgs = {
        node: {
          label: 'root',
          flag: {valid: false, message: 'bad'},
          next: {label: 'child', flag: 'true'},
        },
        flagsMap: {a: {valid: true}, b: 0},
        either: {valid: false, message: 'nope'},
      };
      eq(coerceModelDynamicBooleans(fnDef, rawArgs, types), {
        node: {label: 'root', flag: false, next: {label: 'child', flag: true}},
        flagsMap: {a: true, b: false},
        either: false,
      });

      // Unguarded alias cycle constructed programmatically must emit a real error.
      const cyclicAlias: Record<string, DataTypeDefinition> = {Loop: t.ref('Loop')};
      is(validateCatalogValue(t.ref('Loop'), 'anything', {types: cyclicAlias}).success, false);
      const exclLoop = t.union([t.ref('Loop'), s()], {exclusive: true});
      const inclLoop = t.union([t.ref('Loop'), s()], {exclusive: false});
      is(validateCatalogValue(exclLoop, 'hello', {types: cyclicAlias}).success, true);
      is(validateCatalogValue(inclLoop, 42, {types: cyclicAlias}).success, false);
    });

    it('enforces compile-time ResolveDefinitionProps and ResolveFunctionDefinitionArgs accuracy', () => {
      type AssertExact<A, B> =
        (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

      // Zero-parameter component must not collapse to Record<string, never>.
      const Divider = defineComponent({name: 'Divider'});
      type DividerProps = ResolveDefinitionProps<typeof Divider>;
      const okDivider: DividerProps = {accessibility: {label: 'Section break'}};
      const okDividerAt: DividerProps = {'@accessibility': {label: 'Section break'}};
      assert.ok(okDivider && okDividerAt);

      // Zero-parameter checkable component preserves CheckProps.
      const CheckOnly = defineComponent({name: 'CheckOnly', checkable: true});
      type CheckOnlyProps = ResolveDefinitionProps<typeof CheckOnly>;
      const checkExact: [
        AssertExact<CheckOnlyProps['isValid'], boolean | undefined>,
        AssertExact<CheckOnlyProps['validationErrors'], string[] | undefined>,
        AssertExact<CheckOnlyProps['validationResults'], ModelValidationResult[] | undefined>,
      ] = [true, true, true];
      assert.ok(checkExact.every(Boolean));

      // t.object without additionalProperties must NOT widen into a 12-member union,
      // and must synthesize required (-?) nested setters for dynamic fields.
      const headerObj = t.object([p('title', s(DYN), REQ), p('count', t.integer())]);
      const CardDef = defineComponent({
        name: 'Card',
        parameters: [
          p('header', headerObj, REQ),
          p('tags', t.array(s())),
          p('bound', t.dataBinding()),
          p('refLabel', t.ref('DynLabel'), REQ),
        ],
      });
      const CardTypes = {DynLabel: s(DYN)} as const;
      type CardProps = ResolveDefinitionProps<typeof CardDef, typeof CardTypes>;
      const cardExact: [
        AssertExact<CardProps['header']['title'], string>,
        AssertExact<CardProps['header']['count'], number | undefined>,
        AssertExact<CardProps['header']['setTitle'], (value: string) => void>,
        AssertExact<CardProps['tags'], string[] | undefined>,
        AssertExact<CardProps['setRefLabel'], (value: string) => void>,
        AssertExact<CardProps['setBound'], (value: unknown) => void>,
      ] = [true, true, true, true, true, true];
      assert.ok(cardExact.every(Boolean));

      // @ts-expect-error header is an object, not a string (proves no TypeDefinition widening)
      const _badHeader: CardProps['header'] = 'not-an-object';
      void _badHeader;

      // ResolveFunctionDefinitionArgs without additionalParameters must not widen.
      const AddFn = defineFunction({
        name: 'add',
        returnType: 'number',
        parameters: [p('a', n(), REQ), p('b', n())],
      });
      type AddArgs = ResolveFunctionDefinitionArgs<typeof AddFn>;
      const addExact: [
        AssertExact<AddArgs['a'], number>,
        AssertExact<AddArgs['b'], number | undefined>,
      ] = [true, true];
      assert.ok(addExact.every(Boolean));
      eq(
        [Divider.name, CheckOnly.checkable, CardDef.name, CardTypes.DynLabel.type, AddFn.name],
        ['Divider', true, 'Card', 'string', 'add'],
      );
    });

    it('round-trips multi-group atLeastOneOf through JSON Schema as allOf of anyOf groups', () => {
      const nums = (ks: string[]) => ks.map(k => p(k, n()));
      const xyGroups = [
        ['minX', 'maxX'],
        ['minY', 'maxY'],
      ];
      const boxGroups = [
        ['left', 'right'],
        ['top', 'bottom'],
      ];
      const bounds = t.object(nums(['left', 'right', 'top', 'bottom']), {atLeastOneOf: boxGroups});
      const xyParams = nums(['minX', 'maxX', 'minY', 'maxY']);
      const model = defineCatalog({
        catalogId: 'https://example.com/multi-group',
        protocolVersion: '1.0',
        components: [
          defineComponent({
            name: 'RangeBox',
            parameters: [...xyParams, p('bounds', bounds)],
            atLeastOneOf: xyGroups,
          }),
        ],
        functions: [
          defineFunction({
            name: 'clamp2d',
            returnType: 'boolean',
            parameters: xyParams,
            atLeastOneOf: xyGroups,
          }),
        ],
      });

      const jsonSchema = modelToJsonSchema(model);
      const compSchema = (jsonSchema['components'] as Record<string, Record<string, unknown>>)[
        'RangeBox'
      ];
      const innerAllOf = compSchema['allOf'] as Array<Record<string, unknown>>;
      assert.ok(Array.isArray(innerAllOf) && innerAllOf.length === 2);
      is(compSchema['anyOf'], undefined);

      const rt = jsonSchemaToModel(jsonSchema);
      const rtComp = rt.components?.find(c => c.name === 'RangeBox');
      eq(rtComp?.atLeastOneOf, xyGroups);
      const boundsParam = rtComp?.parameters?.find(pr => pr.name === 'bounds');
      assert.ok(boundsParam && boundsParam.type === 'object');
      eq(boundsParam.atLeastOneOf, boxGroups);
      eq(rt.functions?.find(f => f.name === 'clamp2d')?.atLeastOneOf, xyGroups);
    });

    it('strictly validates RFC 3339 date/time/date-time, URI schemes, and Unicode code-point lengths', () => {
      const cases: ReadonlyArray<readonly [string, ReturnType<typeof t.string>, string, boolean]> =
        [
          ['date leap day', t.string({format: 'date'}), '2024-02-29', true],
          ['date Feb 31 rollover', t.string({format: 'date'}), '2024-02-31', false],
          ['date non-leap Feb 29', t.string({format: 'date'}), '2023-02-29', false],
          ['date month 13', t.string({format: 'date'}), '2024-13-01', false],
          ['time Z', t.string({format: 'time'}), '12:30:45Z', true],
          ['time offset frac', t.string({format: 'time'}), '23:59:59.123+05:30', true],
          ['time 99:99:99Z', t.string({format: 'time'}), '99:99:99Z', false],
          ['time missing tz', t.string({format: 'time'}), '12:00:00', false],
          ['date-time lowercase', t.string({format: 'date-time'}), '2024-02-29t12:00:00z', true],
          ['date-time Feb 31', t.string({format: 'date-time'}), '2024-02-31T12:00:00Z', false],
          ['date-time missing tz', t.string({format: 'date-time'}), '2024-02-29T12:00:00', false],
          ['uri https', t.string({format: 'uri'}), 'https://example.com/a?b=1', true],
          ['uri schemeless', t.string({format: 'uri'}), 'hello', false],
          ['uri whitespace', t.string({format: 'uri'}), '  https://example.com  ', false],
          ['uri digit scheme', t.string({format: 'uri'}), '123://invalid-scheme', false],
          // Unicode code points (emoji is 1 code point, 2 UTF-16 code units).
          ['emoji maxLength 1', t.string({maxLength: 1}), '😀', true],
          ['emoji minLength 2', t.string({minLength: 2}), '😀', false],
          ['two emoji exact 2', t.string({minLength: 2, maxLength: 2}), '😀🎉', true],
          ['invalid regex pattern', t.string({pattern: '[unclosed'}), 'abc', false],
        ];
      for (const [label, def, val, expected] of cases) {
        assert.strictEqual(validateCatalogValue(def, val).success, expected, label);
      }
    });

    it('rejects unknown keys, inverted bounds, bad enums, bad regex, bad SemVer, and unguarded ref cycles in parseCatalogDocument', () => {
      const base = {
        formatVersion: '1.0',
        catalogId: 'https://example.com/strict',
        protocolVersion: '1.0',
      };
      const cardP = (p: Record<string, unknown>) => ({
        components: [{name: 'Card', parameters: [p]}],
      });
      const invalidCases: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
        ['unknown root key', {bogusRoot: true}],
        ['invalid SemVer', {protocolVersion: 'not-a-semver'}],
        ['typo on component', {components: [{name: 'Card', checkabel: true}]}],
        ['typo on param', cardP({name: 'title', type: 'string', requried: true})],
        ['dynamic on child', cardP({name: 'slot', type: 'child', dynamic: true})],
        ['inverted string length', {types: {BadStr: {type: 'string', minLength: 5, maxLength: 2}}}],
        ['inverted number bounds', {types: {BadNum: {type: 'number', min: 10, max: 5}}}],
        ['inverted array items', {types: {BadArr: {type: 'array', minItems: 3, maxItems: 1}}}],
        ['invalid regex', {types: {BadRe: {type: 'string', pattern: '[unclosed'}}}],
        ['mixed enum values', {types: {Mixed: {type: 'enum', values: ['a', 1]}}}],
        ['numeric enum without valueType', {types: {WrongDef: {type: 'enum', values: [1, 2]}}}],
        ['duplicate enum values', {types: {Dup: {type: 'enum', values: ['a', 'a']}}}],
        [
          'enum default not in values',
          {types: {BadDef: {type: 'enum', values: ['a', 'b'], default: 'c'}}},
        ],
        [
          'non-finite enum value',
          {types: {NonFinite: {type: 'enum', valueType: 'number', values: [1, Number.NaN]}}},
        ],
        ['non-finite const', {types: {BadConst: {type: 'const', value: Number.POSITIVE_INFINITY}}}],
        [
          'non-nullable any default null',
          {types: {BadAny: {type: 'any', nullable: false, default: null}}},
        ],
        ['direct self-ref cycle', {types: {A: {type: 'ref', ref: 'A'}}}],
        ['mutual alias cycle', {types: {A: {type: 'ref', ref: 'B'}, B: {type: 'ref', ref: 'A'}}}],
        [
          'unguarded union ref cycle',
          {types: {A: {type: 'union', variants: [{type: 'ref', ref: 'A'}, {type: 'string'}]}}},
        ],
      ];
      for (const [label, patch] of invalidCases) {
        assert.throws(() => parseCatalogDocument({...base, ...patch}), A2uiCatalogError, label);
      }

      const recProps = [
        {name: 'label', type: 'string', required: true},
        {name: 'next', type: 'ref', ref: 'Node'},
      ];
      const recursiveDoc = parseCatalogDocument({
        ...base,
        types: {Node: {type: 'object', properties: recProps}},
      });
      assert.ok(recursiveDoc.types?.['Node']);
    });

    it('round-trips cyclic $defs, non-dynamic multi-format strings, reversed allOf, v0.9 FunctionCall, and constrained DynamicStringList in jsonSchemaToModel', () => {
      const common = {$ref: 'common_types.json#/$defs/ComponentCommon'};
      const wrapComp = (properties: Record<string, unknown>, required: string[]) => ({
        type: 'object',
        allOf: [common, {type: 'object', properties, required}],
      });
      const nodeSchema = {
        type: 'object',
        properties: {label: {type: 'string'}, next: {$ref: '#/$defs/Node'}},
        required: ['label'],
        additionalProperties: false,
      };
      const cyclicModel = jsonSchemaToModel({
        catalogId: 'https://example.com/cyclic-json-schema',
        protocolVersion: '1.0',
        $defs: {Node: nodeSchema},
        components: {
          Tree: wrapComp({component: {const: 'Tree'}, root: {$ref: '#/$defs/Node'}}, [
            'component',
            'root',
          ]),
        },
      });
      const nodeType = cyclicModel.types?.['Node'];
      assert.ok(nodeType && nodeType.type === 'object');
      assert.deepStrictEqual(
        nodeType.properties?.find(p => p.name === 'next'),
        {
          name: 'next',
          type: 'ref',
          ref: 'Node',
        },
      );

      // 2. Non-dynamic multi-format StringType & dynamic constrained string array round-trip
      const pickerComp = defineComponent({
        name: 'Picker',
        parameters: [
          t.param('when', t.string({format: ['date', 'time']})),
          t.param('tags', t.array(t.string({minLength: 3}), {dynamic: true})),
        ],
      });
      const multiCat = defineCatalog({
        catalogId: 'https://example.com/multi-fmt',
        protocolVersion: '1.0',
        components: [pickerComp],
      });
      const picker = jsonSchemaToModel(modelToJsonSchema(multiCat)).components?.find(
        c => c.name === 'Picker',
      );
      const whenParam = picker?.parameters?.find(p => p.name === 'when');
      assert.ok(whenParam?.type === 'string' && whenParam.dynamic === undefined);
      assert.deepStrictEqual(whenParam.format, ['date', 'time']);
      const tagsParam = picker?.parameters?.find(p => p.name === 'tags');
      assert.ok(
        tagsParam?.type === 'array' && tagsParam.dynamic && tagsParam.items?.type === 'string',
      );
      assert.strictEqual(tagsParam.items.minLength, 3);

      // 3. Reversed allOf ([if/then, DynamicString]) and v0.9 FunctionCall allOf
      const dateValSchema = {
        allOf: [
          {if: {type: 'string'}, then: {format: 'date'}},
          {$ref: 'common_types.json#/$defs/DynamicString'},
        ],
      };
      const v09Call = {
        allOf: [
          {$ref: 'common_types.json#/$defs/FunctionCall'},
          {properties: {returnType: {const: 'string'}}},
        ],
      };
      const v09DynSchema = {
        oneOf: [{type: 'string'}, {$ref: 'common_types.json#/$defs/DataBinding'}, v09Call],
      };
      const inputProps = {
        component: {const: 'Input'},
        dateVal: dateValSchema,
        v09DynStr: v09DynSchema,
      };
      const revModel = jsonSchemaToModel({
        catalogId: 'https://example.com/reversed-allof',
        protocolVersion: '0.9',
        components: {Input: wrapComp(inputProps, ['component'])},
      });
      const inputComp = revModel.components?.find(c => c.name === 'Input');
      const dateVal = inputComp?.parameters?.find(p => p.name === 'dateVal');
      assert.ok(dateVal?.type === 'string' && dateVal.dynamic && dateVal.format === 'date');
      const v09DynStr = inputComp?.parameters?.find(p => p.name === 'v09DynStr');
      assert.ok(v09DynStr?.type === 'string' && v09DynStr.dynamic === true);

      // 4. v0.9 component and map-layout function schema alignment
      const pill = defineComponent({name: 'Pill', parameters: [t.param('label', t.string())]});
      const fmt = defineFunction({
        name: 'fmt',
        returnType: 'string',
        parameters: [t.param('v', t.string())],
      });
      assert.strictEqual(
        componentDefinitionToJsonSchema(pill, {protocolVersion: '0.9'})['unevaluatedProperties'],
        false,
      );
      const v09Fn = functionDefinitionToJsonSchema(fmt, {
        protocolVersion: '0.9',
        functionsLayout: 'map',
      });
      assert.strictEqual(v09Fn['unevaluatedProperties'], false);
      assert.deepStrictEqual((v09Fn['properties'] as Record<string, unknown>)['returnType'], {
        const: 'string',
      });
    });

    it('enforces v0.9 vs v1.0 CheckRule/Action rules, tightened binding/call guards, and catalog_model helpers', () => {
      const ck = t.checkRule();
      const act = t.action();
      const um = {event: {name: 'go', userMessage: 'Going'}};
      const nnAny = t.any({dynamic: false, nullable: false});
      type VC = readonly [
        string,
        Parameters<typeof validateCatalogValue>[0],
        unknown,
        string | undefined,
        boolean,
      ];
      const valueCases: readonly VC[] = [
        ['v0.9 checkRule literal bool + msg', ck, {condition: true, message: 'ok'}, '0.9', true],
        ['v0.9 checkRule missing message', ck, {condition: {path: '/ok'}}, '0.9', false],
        ['v1.0 checkRule rejects literal bool', ck, {condition: true}, '1.0', false],
        ['v1.0 checkRule binding no msg', ck, {condition: {'@path': '/ok'}}, '1.0', true],
        ['v0.9 action rejects userMessage', act, um, '0.9', false],
        ['v1.0 action allows userMessage', act, um, '1.0', true],
        ['non-dynamic any accepts {path: 42}', nnAny, {path: 42}, undefined, true],
      ];
      for (const [label, def, val, ver, expected] of valueCases) {
        const res = validateCatalogValue(def, val, ver ? {protocolVersion: ver} : undefined);
        assert.strictEqual(res.success, expected, label);
      }

      assert.strictEqual(isDataBindingValue({'@path': '/a', path: '/b'}), false);
      for (const badCall of [{'@call': ''}, {'@call': 'f', call: 'f'}, {'@call': 'f', bogus: 1}]) {
        assert.strictEqual(isFunctionCallValue(badCall), false);
      }
      assert.strictEqual(functionReturnTypeName('integer'), 'number');
      assert.strictEqual(functionReturnTypeName(t.integer()), 'number');
      assert.strictEqual(functionReturnTypeName(t.enum([1, 2], {valueType: 'number'})), 'number');
      assert.strictEqual(
        isComponentDefinition({name: 'Foo', parameters: 'garbage', checkable: true}),
        false,
      );
    });
  });
});
