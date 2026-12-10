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
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, it} from 'node:test';

import {z} from 'zod';

import {componentMixinLayout} from '../../catalog/component_envelope.js';
import {
  Catalog,
  createFunctionImplementation,
  defineComponent,
  definitionEnvelopeLayout,
  spec,
  specDef,
  t,
  validateCatalogValue,
  validateComponentProperties,
  validateFunctionArguments,
} from '../../catalog/index.js';
import {
  classifyTypeRefKind,
  modelNarrowRecordType,
  typeToBehavior,
} from '../../catalog/model/model_semantics.js';
import {MessageProcessor} from '../../processing/index.js';
import {
  ComponentContext,
  extractRefFields,
  getKnownSchemaKeys,
  scrapeComponentBehavior,
} from '../../resolution/index.js';
import {
  CheckableSchema,
  CheckRuleSchema,
  ComponentIdSchema,
  DynamicNumberSchema,
  DynamicStringSchema,
  markChildRef,
} from '../../v1_0/index.js';
import {
  buildComponentRefMap,
  PayloadValidator,
  V10_CHILD_REF_OPTIONS,
} from '../../validation/index.js';
import {
  componentDefinitionToZod,
  exclusiveUnion,
  fromZodComponent,
  fromZodFunction,
  modelTypeToZod,
} from './index.js';
import {hasCustomZodEffects, zodToComponentEnvelopeLayout, zodToTypeDef} from './zod_to_model.js';

type Obj = Record<string, unknown>;
const is: typeof assert.strictEqual = assert.strictEqual;
const eq: typeof assert.deepStrictEqual = assert.deepStrictEqual;
const pr = (name: string, type: string, x?: Obj): Obj => ({name, type, ...x});
const readJson = (rel: string): Obj =>
  JSON.parse(readFileSync(resolve(process.cwd(), '../../..', rel), 'utf8')) as Obj;
const mkCat = (name: string, schema: z.ZodTypeAny) =>
  new Catalog('https://x/t', '1.0', [{name, schema}]);
const checkVal = (v: PayloadValidator, payload: Obj, ok: boolean, lbl?: string): void => {
  if (ok) assert.doesNotThrow(() => v.validateComponent(payload), lbl);
  else assert.throws(() => v.validateComponent(payload), Error, lbl);
};

describe('Zod Spoke Differential Oracle & Feature Preservation', () => {
  it('Part A: matches Catalog.fromJson(doc) lazy .schema against validateComponentProperties on edge cases', () => {
    const numProps = ['a', 'b', 'c', 'd'].map(k => pr(k, 'number'));
    const exclV = ['x', 'y'].map(k => ({
      type: 'object',
      properties: [pr(k, 'number', {required: true})],
    }));
    const fmts = (['date', 'time', 'date-time', 'uri', 'email'] as const).map(format =>
      pr(format === 'date-time' ? 'dt' : format, 'string', {format}),
    );
    const rangeGroups = [
      ['a', 'b'],
      ['c', 'd'],
    ];
    const diffParams = [
      pr('u', 'string', {minLength: 2, maxLength: 3}),
      ...fmts,
      pr('n', 'number', {min: 0, max: 10}),
      pr('range', 'object', {properties: numProps, atLeastOneOf: rangeGroups}),
      pr('excl', 'union', {exclusive: true, variants: exclV}),
      pr('check', 'checkRule'),
      pr('tree', 'ref', {ref: 'TreeNode'}),
    ];
    const treeProps = [
      pr('label', 'string', {dynamic: true, required: true}),
      pr('next', 'ref', {ref: 'TreeNode'}),
    ];
    const anyParams = [
      pr('reqAny', 'any', {nullable: false, required: true}),
      pr('nullAny', 'any', {nullable: true}),
    ];
    const cat = Catalog.fromJson({
      formatVersion: '1.0',
      catalogId: 'https://x/diff',
      protocolVersion: '1.0',
      types: {TreeNode: {type: 'object', properties: treeProps}},
      components: [
        {name: 'DiffKit', parameters: diffParams},
        {name: 'AnyHost', parameters: anyParams},
      ],
    });
    const diffComp = cat.components.get('DiffKit')!;
    const anyComp = cat.components.get('AnyHost')!;
    const opts = {types: cat.types, protocolVersion: '1.0'};

    // [payload, expected] — lazy .schema and validateComponentProperties must agree 100%.
    const cases: ReadonlyArray<readonly [Obj, boolean]> = [
      [{u: '😀'}, false],
      [{u: '😀a'}, true],
      [{u: '😀a🎉'}, true],
      [{u: '😀a🎉b'}, false],
      [{date: '2024-02-29'}, true],
      [{date: '2023-02-29'}, false],
      [{date: '2024-02-30'}, false],
      [{time: '12:30:00Z'}, true],
      [{time: '25:00:00Z'}, false],
      [{time: '12:30:00'}, false],
      [{dt: '2024-02-29T23:59:59+02:00'}, true],
      [{dt: '2023-02-29T00:00:00Z'}, false],
      [{uri: 'https://a2ui.org/x?a=1'}, true],
      [{uri: 'mailto:dev@a2ui.org'}, true],
      [{uri: 'not-a-uri'}, false],
      [{uri: 'https://a2ui.org/a b'}, false],
      [{email: 'a@b.co'}, true],
      [{email: 'not-an-email'}, false],
      [{n: 0.3}, true],
      [{n: -0}, true],
      [{n: Number.NaN}, false],
      [{n: Number.POSITIVE_INFINITY}, false],
      [{n: -1}, false],
      [{n: 10.1}, false],
      [{range: {a: 1, c: 2}}, true],
      [{range: {a: 1}}, false],
      [{range: {c: 2}}, false],
      [{range: {}}, false],
      [{excl: {x: 1}}, true],
      [{excl: {x: 1, y: 2}}, false],
      [{check: {condition: {'@path': '/ok'}, message: 'm'}}, true],
      [{check: {condition: true, message: 'm'}}, false],
      [{tree: {label: 'a', next: {label: 'b', next: {label: 'c'}}}}, true],
      [{tree: {label: 'a', next: {next: {label: 'c'}}}}, false],
    ];
    for (const [payload, ok] of cases) {
      const k = Object.keys(payload)[0];
      is(validateComponentProperties(diffComp.definition!, payload, opts).success, ok, `m:${k}`);
      is(diffComp.schema!.safeParse(payload).success, ok, `z:${k}`);
    }

    const anyCases: ReadonlyArray<readonly [Obj, boolean]> = [
      [{}, false],
      [{reqAny: undefined}, false],
      [{reqAny: null}, false],
      [{reqAny: 0}, true],
      [{reqAny: {k: 1}, nullAny: null}, true],
    ];
    for (const [payload, ok] of anyCases) {
      is(validateComponentProperties(anyComp.definition!, payload, opts).success, ok);
      is(anyComp.schema!.safeParse(payload).success, ok);
    }

    // Direct zod -> zodToTypeDef -> modelTypeToZod round-trip differential oracle
    const directOracle: ReadonlyArray<[string, z.ZodTypeAny, ReadonlyArray<[unknown, boolean]>]> = [
      [
        'string bounds+regex',
        z
          .string()
          .min(2)
          .max(4)
          .regex(/^[a-z]+$/),
        [
          ['ab', true],
          ['abcd', true],
          ['a', false],
          ['abcde', false],
          ['AB', false],
        ],
      ],
      [
        'int bounds',
        z.number().int().min(1).max(5),
        [
          [1, true],
          [5, true],
          [0, false],
          [2.5, false],
          [6, false],
        ],
      ],
      [
        'enum+const',
        z.strictObject({kind: z.literal('v1'), tone: z.enum(['ok', 'warn'])}),
        [
          [{kind: 'v1', tone: 'ok'}, true],
          [{kind: 'v2', tone: 'ok'}, false],
          [{kind: 'v1', tone: 'bad'}, false],
          [{kind: 'v1', tone: 'ok', extra: 1}, false],
        ],
      ],
      [
        'exclusiveUnion',
        exclusiveUnion([z.object({a: z.string()}), z.object({b: z.number()})]),
        [
          [{a: 'x'}, true],
          [{b: 1}, true],
          [{a: 'x', b: 1}, false],
          [{}, false],
        ],
      ],
      [
        'dynamicString',
        DynamicStringSchema,
        [
          ['hi', true],
          [{'@path': '/x'}, true],
          [{'@call': 'fn'}, true],
          [42, false],
        ],
      ],
    ];
    for (const [label, orig, rows] of directOracle) {
      const converted = zodToTypeDef(orig);
      const rt = modelTypeToZod(converted.type, converted.types, {protocolVersion: '1.0'});
      const rtOpts = {types: converted.types, protocolVersion: '1.0'};
      for (const [input, exp] of rows) {
        is(orig.safeParse(input).success, exp, `orig:${label}`);
        is(rt.safeParse(input).success, exp, `rt:${label}`);
        is(validateCatalogValue(converted.type, input, rtOpts).success, exp, `model:${label}`);
      }
      eq(zodToTypeDef(rt).type, converted.type, `reverse-cache:${label}`);
    }

    // Float multipleOf + exclusive bounds across .schema and PayloadValidator
    const meterProps = {
      ratio: {type: 'number', minimum: 0, maximum: 1, multipleOf: 0.1},
      open: {type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1},
    };
    const meter = {
      type: 'object',
      properties: meterProps,
      required: ['ratio'],
      additionalProperties: false,
    };
    const meterCat = Catalog.fromJson({
      catalogId: 'https://x/m',
      protocolVersion: '1.0',
      components: {Meter: meter},
    });
    const meterVal = new PayloadValidator(meterCat);
    const meterCases: ReadonlyArray<[Obj, boolean]> = [
      [{ratio: 0.3, open: 0.5}, true],
      [{ratio: 0.7}, true],
      [{ratio: 0.15}, false],
      [{ratio: Number.NaN}, false],
      [{ratio: 0.3, open: 0}, false],
      [{ratio: 0.3, open: 1}, false],
    ];
    for (const [payload, ok] of meterCases) {
      is(meterCat.components.get('Meter')!.schema!.safeParse(payload).success, ok);
      checkVal(meterVal, {id: 'm1', component: 'Meter', ...payload}, ok);
    }
  });

  it('Part A (published catalogs): agrees with explicit ground truth across all 4 published catalogs', () => {
    const checkPub = (
      path: string,
      ver: string | undefined,
      checks: Array<[string, Obj, boolean]>,
    ) => {
      const cat = Catalog.fromJson(readJson(path), ver);
      const model = cat.toModel();
      const opts = {types: model.types, protocolVersion: String(cat.protocolVersion)};
      for (const [comp, payload, ok] of checks) {
        const def = (model.components ?? []).find(c => c.name === comp)!;
        is(validateComponentProperties(def, payload, opts).success, ok, `${path}#${comp} m`);
        is(cat.components.get(comp)!.schema!.safeParse(payload).success, ok, `${path}#${comp} z`);
      }
    };
    checkPub('catalogs/basic/v1/catalog.json', undefined, [
      ['Text', {text: 'hello', variant: 'body'}, true],
      ['Text', {text: 'hello', variant: 'bogus'}, false],
      ['Slider', {value: 5, min: 0, max: 10}, true],
      ['Slider', {value: 5}, false],
      ['DateTimeInput', {value: '2024-02-29', enableDate: true}, true],
    ]);
    checkPub('catalogs/basic/v0_9/catalog.json', '0.9', [
      ['Text', {text: 'hi', variant: 'body'}, true],
      ['Button', {child: 'lbl', action: {event: {name: 'go'}}}, true],
      ['Button', {child: 'lbl'}, false],
    ]);
    checkPub('catalogs/mcp/v1/catalog.json', undefined, [
      ['McpApp', {htmlContent: '<p>hi</p>'}, true],
      ['McpApp', {}, false],
    ]);
    checkPub('catalogs/vegachart/v1/catalog.json', undefined, [
      ['VegaChart', {spec: {mark: 'bar'}}, true],
      ['VegaChart', {}, false],
    ]);
  });

  it('Part B: preserves .refine(), .superRefine(), .transform(), z.lazy, exclusiveUnion, z.pipeline, z.intersection, and z.discriminatedUnion', () => {
    const pairZ = z.strictObject({lo: z.number(), hi: z.number()}).superRefine((v, ctx) => {
      if (v.lo > v.hi) ctx.addIssue({code: z.ZodIssueCode.custom, message: 'lo must be <= hi'});
    });
    const evenZ = z.strictObject({
      count: z
        .number()
        .int()
        .refine(n => n % 2 === 0, 'must be even'),
      pair: pairZ.optional(),
    });
    const tagZ = z.strictObject({tag: z.string().transform(s => s.trim().toUpperCase())});
    const trimTag = createFunctionImplementation(
      {name: 'trimTag', returnType: 'string' as const, schema: tagZ},
      a => `TAG:${a.tag}`,
    );
    const customCat = new Catalog('https://x/c', '1.0', [{name: 'Even', schema: evenZ}], [trimTag]);
    const val = new PayloadValidator(customCat);
    checkVal(val, {id: 'e1', component: 'Even', count: 4, pair: {lo: 1, hi: 2}}, true);
    assert.throws(() => val.validateComponent({id: 'e2', component: 'Even', count: 3}), /even/);
    const badPair = {id: 'e3', component: 'Even', count: 4, pair: {lo: 5, hi: 2}};
    assert.throws(() => val.validateComponent(badPair), /lo must be <= hi/);
    const proc = new MessageProcessor([customCat]);
    const cs = {
      surfaceId: 's1',
      catalogId: customCat.id,
      components: [{id: 'r', component: 'Even', count: 2}],
    };
    proc.processMessages([{version: '1.0', createSurface: cs}]);
    const ctx = new ComponentContext(proc.model.getSurface('s1')!, 'r');
    is(ctx.dataContext.resolveDynamicValue({'@call': 'trimTag', args: {tag: '  hi  '}}), 'TAG:HI');
    proc.dispose();

    // Recursive z.lazy
    const LazyTree: z.ZodTypeAny = z.lazy(() =>
      z.strictObject({
        label: DynamicStringSchema,
        child: ComponentIdSchema.optional(),
        next: LazyTree.optional(),
      }),
    );
    const lazyRefs = extractRefFields(LazyTree);
    assert.ok(lazyRefs.size === 1 && lazyRefs.get('child')?.kind === 'single');
    const lazyBeh = scrapeComponentBehavior(LazyTree);
    is(lazyBeh.type, 'OBJECT');
    assert.ok(
      lazyBeh.shape['label']?.type === 'DYNAMIC' && lazyBeh.shape['child']?.type === 'STATIC',
    );
    const lazyCat = mkCat('L', LazyTree);
    const lazyVal = new PayloadValidator(lazyCat);
    checkVal(
      lazyVal,
      {id: 'r', component: 'L', label: 'a', next: {label: 'b', next: {label: 'c'}}},
      true,
    );
    checkVal(lazyVal, {id: 'r', component: 'L', label: 'a', next: {next: {label: 'c'}}}, false);
    const lNames = (lazyCat.toModel().components?.[0]?.parameters ?? []).map(x => x.name);
    eq(lNames, ['label', 'child', 'next']);

    // exclusiveUnion (oneOf) vs z.union (anyOf)
    const A = z.object({a: z.string()});
    const B = z.object({b: z.number()});
    const excl = exclusiveUnion([A, B]);
    const incl = z.union([A, B]);
    is(excl.safeParse({a: 'x', b: 1}).success, false);
    is(incl.safeParse({a: 'x', b: 1}).success, true);
    const uJson = mkCat('U', z.strictObject({e: excl, i: incl})).toJson();
    const uProps = (uJson['components'] as Record<string, Obj>)['U']['properties'] as Record<
      string,
      Obj
    >;
    assert.ok(Array.isArray(uProps['e']['oneOf']) && Array.isArray(uProps['i']['anyOf']));

    // z.pipeline (compatible + transform) & z.intersection
    const txPipe = z
      .string()
      .transform(s => s.length)
      .pipe(z.number().min(2));
    const pairs: ReadonlyArray<[z.ZodTypeAny, unknown, unknown]> = [
      [z.string().min(2).pipe(z.string().max(4)), 'abc', 'abcde'],
      [txPipe, 'ab', 'a'],
      [z.intersection(A, B), {a: 'x', b: 1}, {a: 'x'}],
    ];
    for (const [schema, good, bad] of pairs) {
      const c = mkCat('P', z.strictObject({v: schema}));
      const v = new PayloadValidator(c);
      checkVal(v, {id: 'p1', component: 'P', v: good}, true);
      checkVal(v, {id: 'p2', component: 'P', v: bad}, false);
      is(c.toModel().components?.[0]?.name, 'P');
    }

    // z.discriminatedUnion union-narrowed return types (positive + negative control)
    const itemZ = z.discriminatedUnion('kind', [
      z.strictObject({kind: z.literal('text'), value: DynamicStringSchema}),
      z.strictObject({kind: z.literal('num'), value: DynamicNumberSchema}),
    ]);
    const numFn = {name: 'numFn', returnType: 'number' as const, schema: z.strictObject({})};
    const slotComp = {name: 'Slot', schema: z.strictObject({item: itemZ})};
    const duVal = new PayloadValidator(new Catalog('https://x/du', '0.9', [slotComp], [numFn]));
    checkVal(
      duVal,
      {id: 's1', component: 'Slot', item: {kind: 'num', value: {call: 'numFn'}}},
      true,
    );
    checkVal(
      duVal,
      {id: 's2', component: 'Slot', item: {kind: 'text', value: {call: 'numFn'}}},
      false,
    );
  });

  it('Part B: preserves spec()/specDef(), markChildRef (single+list), open/strict objects, WeakMap memoization, and lazy .schema', () => {
    const Shared = specDef('Shared', z.string().describe('base desc'));
    const bareZ = spec(z.object({spec: z.record(z.unknown()), tag: Shared.describe('call-site')}), {
      mixins: [],
    });
    const shapedZ = spec(z.object({a: z.string(), b: z.string()}).merge(CheckableSchema), {
      mixins: ['ComponentCommon', 'Checkable'],
      required: ['b', 'a'],
    });
    const fnZ = spec(z.strictObject({flag: z.boolean()}), {closure: 'unevaluatedProperties'});
    const sComps = [
      {name: 'BareChart', schema: bareZ},
      {name: 'Shaped', schema: shapedZ},
    ];
    const sFns = [{name: 'closedFn', returnType: 'boolean' as const, schema: fnZ}];
    const specCat = new Catalog('https://x/spec', '1.0', sComps, sFns, {defModels: [Shared]});
    const specJson = specCat.toJson() as Obj;
    const comps = specJson['components'] as Record<string, Obj>;
    const fns = specJson['functions'] as Record<string, Obj>;
    is(comps['BareChart']['allOf'], undefined);
    is(
      (comps['BareChart']['properties'] as Record<string, Obj>)['tag']['description'],
      'call-site',
    );
    const shapedAllOf = comps['Shaped']['allOf'] as Obj[];
    eq(shapedAllOf[shapedAllOf.length - 1]['required'], ['component', 'b', 'a']);
    is(
      (fns['closedFn']['properties'] as Record<string, Obj>)['args']['unevaluatedProperties'],
      false,
    );
    assert.ok((specJson['$defs'] as Obj)['Shared']);
    is(componentMixinLayout(specCat.components.get('Shaped')!).schemaKeys.has('checks'), true);

    // markChildRef (single + list without REF description) + open vs strict-empty
    const marked = z.strictObject({
      target: markChildRef(z.string().min(1), 'component-id'),
      items: markChildRef(z.array(z.string()), 'child-list'),
      plain: z.string().describe('A single child component ID'),
    });
    const mRefs = extractRefFields(marked);
    assert.ok(
      mRefs.get('target')?.kind === 'single' &&
        mRefs.get('items')?.kind === 'list' &&
        !mRefs.has('plain'),
    );
    const open = z.object({}).passthrough();
    const strictEmpty = z.strictObject({});
    const openRefs = extractRefFields(open);
    assert.ok(
      openRefs.get('child')?.kind === 'single' && openRefs.get('children')?.kind === 'list',
    );
    is(extractRefFields(strictEmpty).size, 0);
    is(getKnownSchemaKeys(open), null);
    is(getKnownSchemaKeys(strictEmpty)?.size, 0);

    // Real WeakMap memoization spy (strict equality after 1st call)
    let lazyCalls = 0;
    const spiedLazy: z.ZodTypeAny = z.lazy(() => {
      lazyCalls++;
      return z.strictObject({child: ComponentIdSchema.optional(), title: DynamicStringSchema});
    });
    const assertMemo = (label: string, run: () => void) => {
      run();
      const afterFirst = lazyCalls;
      assert.ok(afterFirst >= 1, label);
      run();
      is(lazyCalls, afterFirst, `${label}: WeakMap memoized`);
    };
    const spyCat = mkCat('S', spiedLazy);
    assertMemo('zodToTypeDef', () => zodToTypeDef(spiedLazy));
    assertMemo('extractRefFields', () => extractRefFields(spiedLazy));
    assertMemo('scrapeComponentBehavior', () => scrapeComponentBehavior(spiedLazy));
    assertMemo('buildComponentRefMap', () => buildComponentRefMap(spyCat, V10_CHILD_REF_OPTIONS));
    assertMemo('getKnownSchemaKeys', () => {
      eq([...(getKnownSchemaKeys(spiedLazy) ?? [])].sort(), ['child', 'title']);
    });
    const plainObj = z.strictObject({x: z.string()});
    is(getKnownSchemaKeys(plainObj), getKnownSchemaKeys(plainObj));

    // Step A closed model_semantics parity gaps: array(union(object)), [list, nested], standard envelope mixins
    const unionItemArr = t.array(
      t.union([t.object([t.param('child', t.child())]), t.object([t.param('label', t.string())])]),
    );
    eq(classifyTypeRefKind(unionItemArr), {kind: 'nested', keys: new Set(['child'])});
    eq(
      classifyTypeRefKind(t.union([t.childList(), unionItemArr])),
      classifyTypeRefKind(t.union([unionItemArr, t.childList()])),
    );
    const stdEnv = definitionEnvelopeLayout(
      defineComponent({
        name: 'StdMixins',
        parameters: [
          t.param('accessibility', t.accessibility()),
          t.param('checks', t.array(t.checkRule())),
        ],
      }),
    );
    is(stdEnv.customKeys.size, 0);
    is(stdEnv.schemaKeys.get('accessibility'), 'accessibility');
    is(stdEnv.schemaKeys.get('checks'), 'checks');

    // Regression checks (B1, B2, H3.3, H3.4): nullable object union, intersection algebra,
    // exclusive/untranslated Zod checks, Checkable custom checks, closed-object narrowing, freeze.
    eq(
      typeToBehavior(
        t.union([t.object([t.param('label', t.string({dynamic: true}))]), t.const(null)]),
      ),
      {
        type: 'OBJECT',
        shape: {label: {type: 'DYNAMIC'}},
      },
    );
    const dynAndPlain = zodToTypeDef(DynamicStringSchema.and(z.string())).type;
    is(dynAndPlain.type === 'string' && !dynAndPlain.dynamic, true);
    const tightened = zodToTypeDef(z.string().min(5).max(10).and(z.string().min(2).max(20))).type;
    eq(tightened, {type: 'string', minLength: 5, maxLength: 10});
    eq(zodToTypeDef(z.literal('a').and(z.literal('b'))).type, {type: 'union', variants: []});
    eq(zodToTypeDef(z.strictObject({a: z.string()}).and(z.object({b: z.string()}))).type, {
      type: 'union',
      variants: [],
    });
    const u5 = z.union([
      z.literal('a'),
      z.literal('b'),
      z.literal('c'),
      z.literal('d'),
      z.literal('e'),
    ]);
    const capped = zodToTypeDef(
      z.intersection(z.intersection(u5, u5), z.intersection(u5, u5)),
    ).type;
    assert.ok(capped.type === 'any' || (capped.type === 'union' && capped.variants.length <= 64));
    const excl = zodToTypeDef(z.number().gt(0).lt(10));
    is(Object.isFrozen(excl), true);
    eq(excl.type, {type: 'number'});
    for (const s of [
      z.number().gt(0),
      z.number().lt(10),
      z.number().multipleOf(2),
      z.string().uuid(),
      z.string().startsWith('a'),
      z.string().endsWith('z'),
      z.string().includes('x'),
    ]) {
      is(hasCustomZodEffects(s), true);
    }
    for (const s of [
      z.string().min(1).max(5).email(),
      z.number().int().min(0).max(10),
      exclusiveUnion([z.object({a: z.string()}), z.object({b: z.number()})]),
    ]) {
      is(hasCustomZodEffects(s), false);
    }
    const customCheckable = zodToComponentEnvelopeLayout(
      spec(z.object({checks: z.number()}), {mixins: ['Checkable']}),
    );
    is(customCheckable.customKeys.has('checks'), true);
    const dualStd = zodToComponentEnvelopeLayout(
      z.object({'@checks': z.array(CheckRuleSchema), checks: z.array(CheckRuleSchema)}),
    );
    is(dualStd.customKeys.has('checks'), false);
    const narrowed = modelNarrowRecordType(
      t.union([
        t.object([t.param('a', t.string())]),
        t.object([t.param('a', t.string()), t.param('b', t.number())]),
      ]),
      {a: 'ok', b: 1},
    );
    is(narrowed?.type === 'object' && narrowed.properties?.length === 2, true);

    // toJson() / validationSchema fresh-copy immutability & lazy .schema non-invocation
    const fromDocAuto = Catalog.fromJson({
      formatVersion: '1.0',
      catalogId: 'https://x/lazy',
      protocolVersion: '1.0',
      components: [{name: 'Card', parameters: [pr('title', 'string', {required: true})]}],
      functions: [{name: 'ping', returnType: 'boolean', parameters: [pr('x', 'number')]}],
    });
    for (const e of [...fromDocAuto.components.values(), ...fromDocAuto.functions.values()]) {
      assert.ok(Object.getOwnPropertyDescriptor(e, 'schema')?.get, 'expected lazy .schema');
    }
    let getterHits = 0;
    const spy = <T extends {definition?: unknown}>(e: T): T => ({
      ...e,
      get schema(): z.ZodTypeAny {
        getterHits++;
        throw new Error('lazy .schema must not be invoked');
      },
    });
    const sc = [...fromDocAuto.components.values()].map(spy);
    const sf = [...fromDocAuto.functions.values()].map(spy);
    const spyDocCat = new Catalog(fromDocAuto.id, '1.0', sc, sf);
    spyDocCat.toJson()['catalogId'] = 'mutated';
    is(spyDocCat.toJson()['catalogId'], 'https://x/lazy');
    (spyDocCat.validationSchema as Obj)['$id'] = 'mutated';
    assert.notStrictEqual((spyDocCat.validationSchema as Obj)['$id'], 'mutated');
    const pingDef = spyDocCat.functions.get('ping')!.definition!;
    is(validateFunctionArguments(pingDef, {x: 1}).success, true);
    new PayloadValidator(spyDocCat).validateComponent({id: 'c1', component: 'Card', title: 'hi'});
    is(getterHits, 0, 'model-backed operations must not trigger lazy .schema');
  });

  it('preserves nested modelTypeToZod constraints, $defs rootDoc, ZodNull, required any-refs, eager custom effects, and nested strip objects', () => {
    // B2.1: nested modelTypeToZod superRefine constraints survive outer Zod object walk
    const dateCat = mkCat(
      'DateBox',
      z.strictObject({d: modelTypeToZod(t.string({format: 'date', minLength: 10}))}),
    );
    const datePv = new PayloadValidator(dateCat);
    datePv.validateComponent({id: 'd1', component: 'DateBox', d: '2026-05-01'});
    assert.throws(() => datePv.validateComponent({id: 'd1', component: 'DateBox', d: 'not-date'}));

    // B2.2: PayloadValidator & Catalog.invoker pass rootDoc ($defs) for rawJsonSchema / rawArgsSchema
    const rawDefsCat = Catalog.fromJson({
      catalogId: 'https://x/raw-defs',
      protocolVersion: '1.0',
      $defs: {Tag: {type: 'string', minLength: 2}},
      components: {
        MapBox: {
          type: 'object',
          properties: {
            id: {type: 'string'},
            component: {const: 'MapBox'},
            labels: {
              type: 'object',
              patternProperties: {'^x_': {$ref: '#/$defs/Tag'}},
              additionalProperties: false,
            },
          },
        },
      },
      functions: {
        checkMap: {
          type: 'object',
          returnType: 'boolean',
          properties: {
            '@call': {const: 'checkMap'},
            args: {
              type: 'object',
              patternProperties: {'^x_': {$ref: '#/$defs/Tag'}},
              additionalProperties: false,
            },
          },
          required: ['@call', 'args'],
        },
      },
    });
    const rawPv = new PayloadValidator(rawDefsCat);
    rawPv.validateComponent({id: 'm1', component: 'MapBox', labels: {x_a: 'ok'}});
    assert.throws(() =>
      rawPv.validateComponent({id: 'm1', component: 'MapBox', labels: {x_a: 'a'}}),
    );
    rawPv.validateFunction('checkMap', {x_a: 'ok'});
    assert.throws(() => rawPv.validateFunction('checkMap', {x_a: 'a'}));
    const implCat = rawDefsCat.copyWith({
      functions: [
        {
          name: 'checkMap',
          returnType: 'boolean',
          definition: rawDefsCat.functions.get('checkMap')!.definition!,
          execute: () => true,
        },
      ],
    });
    is(implCat.invoker('checkMap', {x_a: 'ok'}, undefined as never), true);
    assert.throws(() => implCat.invoker('checkMap', {x_a: 'a'}, undefined as never));

    // B2.3: z.null() rejects non-null values in PayloadValidator
    const nullPv = new PayloadValidator(mkCat('NullBox', z.strictObject({n: z.null()})));
    nullPv.validateComponent({id: 'n1', component: 'NullBox', n: null});
    assert.throws(() => nullPv.validateComponent({id: 'n1', component: 'NullBox', n: 'nope'}));

    // B2.4: required ref-to-any, unresolved ref, and union-containing-any reject missing keys
    const reqAnyZod = componentDefinitionToZod(
      defineComponent({
        name: 'ReqAny',
        parameters: [
          t.param('a', t.ref('AnyAlias'), {required: true}),
          t.param('u', t.union([t.string(), t.any()]), {required: true}),
        ],
      }),
      {AnyAlias: t.any()},
    );
    is(reqAnyZod.safeParse({}).success, false);
    is(reqAnyZod.safeParse({a: 1}).success, false);
    is(reqAnyZod.safeParse({a: null, u: 42}).success, true);
    is(
      modelTypeToZod(t.object([t.param('x', t.ref('Missing'), {required: true})])).safeParse({})
        .success,
      false,
    );

    // B2.5: fromZodComponent / fromZodFunction with eager custom .refine() / .gt() are not bypassed
    const customCat = new Catalog(
      'https://x/custom-eager',
      '1.0',
      [
        fromZodComponent({
          name: 'Even',
          schema: z.strictObject({n: z.number().refine(v => v % 2 === 0, 'even')}),
        }),
      ],
      [
        {
          ...fromZodFunction({
            name: 'pos',
            returnType: 'number',
            schema: z.strictObject({n: z.number().gt(0)}),
          }),
          execute: (args: Record<string, unknown>) => args['n'],
        },
      ],
    );
    const customPv = new PayloadValidator(customCat);
    customPv.validateComponent({id: 'e1', component: 'Even', n: 4});
    assert.throws(() => customPv.validateComponent({id: 'e1', component: 'Even', n: 3}));
    customPv.validateFunction('pos', {n: 1});
    assert.throws(() => customPv.validateFunction('pos', {n: 0}));
    is(customCat.invoker('pos', {n: 2}, undefined as never), 2);
    assert.throws(() => customCat.invoker('pos', {n: 0}, undefined as never));

    // B2.6: nested default-strip z.object inside .strict() outer object preserves strip vs strict
    const nestPv = new PayloadValidator(
      mkCat('Nest', z.strictObject({nested: z.object({x: z.string()})})),
    );
    nestPv.validateComponent({id: 's1', component: 'Nest', nested: {x: 'ok', extra: 1}});
    assert.throws(() =>
      nestPv.validateComponent({id: 's1', component: 'Nest', nested: {x: 'ok'}, topExtra: 1}),
    );
  });
});
