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

import {z} from 'zod';

import {exclusiveUnion} from '../../compat/zod/index.js';
import {MessageProcessor, RpcErrorCode} from '../../processing/index.js';
import {getValue} from '../../reactivity/index.js';
import {
  ComponentContext,
  extractRefFields,
  GenericBinder,
  getKnownSchemaKeys,
  isComponentNode,
  isWritable,
  NodeResolver,
  ResolvedBinding,
  scrapeComponentBehavior,
  validateFunctionArgs,
} from '../../resolution/index.js';
import {
  AccessibilityAttributesSchema as A11yZ,
  ActionSchema as ActZ,
  CheckableSchema as CheckableZ,
  CheckRuleSchema as CheckRuleZ,
  ChildListSchema as ChildListZ,
  ComponentIdSchema as IdZ,
  DataBindingSchema as BindZ,
  DynamicBooleanSchema as DynBoolZ,
  DynamicNumberSchema as DynNumZ,
  DynamicStringSchema as DynStrZ,
  DynamicValueSchema as DynValZ,
  FunctionCallSchema as CallZ,
} from '../../v1_0/index.js';
import {
  buildComponentRefMap,
  PayloadValidator,
  STRICT_VALIDATION,
  V10_CHILD_REF_OPTIONS,
} from '../../validation/index.js';
import {componentMixinLayout} from '../component_envelope.js';
import {
  allowedReturnTypesForDefinition,
  Catalog,
  createFunctionImplementation,
  defineCatalog,
  defineComponent,
  defineComponentApi,
  defineFunction,
  defineFunctionApi,
  defineSurfaceProperties,
  definitionToBehavior,
  extractDefinitionRefFields,
  getFunctionDefinitionParameterNames,
  isCatalogDocument,
  modelToJsonSchema,
  serializeCatalogDocument,
  spec,
  specDef,
  t,
  validateComponentProperties,
  type AnyFunctionImplementation,
  type ComponentApiLike,
  type DataTypeDefinition,
  type FunctionApiLike,
} from '../index.js';
import {isValidRfc3339Date, isValidRfc3339Time, isValidUri} from './format_validators.js';

type Obj = Record<string, unknown>;
type Cat = Catalog<ComponentApiLike, FunctionApiLike>;
type Spoke = readonly [string, Cat];

const ID = 'https://x/k/v1';
const {param: p, string: s, number: n, boolean: b} = t;
const REQ = {required: true} as const;
const DYN = {dynamic: true} as const;
const is: typeof assert.strictEqual = assert.strictEqual;
const eq: typeof assert.deepStrictEqual = assert.deepStrictEqual;
const ok = (fn: () => void, m?: string) => assert.doesNotThrow(fn, m);
const fail = (fn: () => void, m?: string) => assert.throws(fn, Error, m);
const opt = <T extends z.ZodTypeAny>(x: T) => x.optional();
const card = (o: Obj = {}): Obj => ({id: 'c1', component: 'KitchenCard', title: 'Hello', ...o});
const EXT = {extensions: {suite: 'hub-spoke'}};
const TIER = {extensions: {tier: 'core'}};
const CARD_PARENTS = ['Surface', 'KitchenTabs'];
const LEAF_PARENTS = ['KitchenTabs', 'KitchenCard'];
const TAB_CHILDREN = ['KitchenCard', 'CustomChecks', 'LeafBadge'];
const MIX = {mixins: ['ComponentCommon', 'Checkable'] as const};
const atRule = [{condition: {'@path': '/ok'}, message: 'm'}];
const rpcMsg = (functionCallId: string, call: string, args: Obj): Obj => ({
  version: '1.0',
  callRendererFunction: {
    surfaceId: 's1',
    functionCallId,
    callFunction: {'@call': call, catalogId: ID, args},
  },
});

const KitchenTypes: Readonly<Record<string, DataTypeDefinition>> = {
  Tone: t.enum(['info', 'warn', 'error'], {valueType: 'string'}),
  TreeNode: t.object([p('label', s(DYN), REQ), p('value', n(DYN)), p('next', t.ref('TreeNode'))]),
};
const rangeGroups = [
  ['min', 'max'],
  ['unit', 'currency'],
];
const rangeType = t.object([p('min', n()), p('max', n()), p('unit', s()), p('currency', s())], {
  atLeastOneOf: rangeGroups,
});
const modeType = t.union([t.object([p('url', s(), REQ)]), t.object([p('path', s(), REQ)])], {
  exclusive: true,
});
const KitchenCardDef = defineComponent({
  name: 'KitchenCard',
  description: 'Exercises all 18 canonical TypeDefinition variants and custom bare metadata.',
  checkable: true,
  allowedParents: CARD_PARENTS,
  metadata: TIER,
  parameters: [
    p('title', s({dynamic: true, minLength: 1, maxLength: 40}), REQ),
    p('slug', s({pattern: '^[a-z0-9-]+$', default: 'default-slug'})),
    p('dueDate', s({format: ['date', 'time']})),
    p('score', n({dynamic: true, min: 0, max: 100})),
    p('priority', t.integer({min: 1, max: 5, default: 3})),
    p('enabled', b(DYN)),
    p('tone', t.ref('Tone')),
    p('kind', t.const('card-v1')),
    p('tags', t.array(s({minLength: 1}), {minItems: 1, maxItems: 3, uniqueItems: true})),
    p('extras', t.object([], {additionalProperties: s(DYN)})),
    p('range', rangeType),
    p('mode', modeType),
    p('branch', t.union([s({minLength: 1}), n({min: 0})], {exclusive: false})),
    p('tree', t.ref('TreeNode')),
    p('dynPayload', t.any({dynamic: true, nullable: false})),
    p('header', t.child()),
    p('onPress', t.action()),
    p('inlineRules', t.array(t.checkRule())),
    p('a11yOverride', t.accessibility()),
    p('boundPath', t.dataBinding()),
    p('expr', t.functionCall()),
    p('metadata', s(DYN)),
  ],
});
const tabItem = t.object([p('label', s(DYN), REQ), p('panel', t.child(), REQ)]);
const tabParams = [
  p('items', t.childList(), REQ),
  p('tabs', t.array(tabItem)),
  p('extraSlots', t.childList()),
];
const KitchenTabsDef = defineComponent({
  name: 'KitchenTabs',
  allowedChildren: TAB_CHILDREN,
  parameters: tabParams,
});
const CustomChecksDef = defineComponent({
  name: 'CustomChecks',
  checkable: true,
  parameters: [p('checks', n({min: 0}), REQ)],
});
const LeafBadgeDef = defineComponent({
  name: 'LeafBadge',
  allowedParents: LEAF_PARENTS,
  parameters: [p('text', s(DYN), REQ)],
});
const gateParams = [
  p('a', b(DYN)),
  p('b', b(DYN)),
  p('c', s(DYN)),
  p('d', n(DYN)),
  p('flags', t.array(b(DYN))),
];
const gateGroups = [
  ['a', 'b'],
  ['c', 'd'],
];
const GateFnDef = defineFunction({
  name: 'gate',
  returnType: 'boolean',
  allowedCallers: 'rendererOnly',
  atLeastOneOf: gateGroups,
  parameters: gateParams,
});
const OpenLinkFnDef = defineFunction({
  name: 'openLink',
  returnType: 'string',
  allowedCallers: 'rendererOnly',
  requiresUserActivation: true,
  parameters: [p('url', s({format: 'uri'}), REQ)],
});
const AgentQueryFnDef = defineFunction({
  name: 'agentQuery',
  returnType: 'string',
  allowedCallers: 'agentOnly',
  additionalParameters: true,
  parameters: [p('query', s(), REQ), p('prefix', s({default: '>'}))],
});
const themeProps = [
  p('accent', s({pattern: '^#[0-9a-fA-F]{6}$'})),
  p('density', t.enum(['compact', 'regular'], {valueType: 'string'})),
];
const KitchenSurfaceProps = defineSurfaceProperties({properties: themeProps});
const KitchenModel = defineCatalog({
  catalogId: ID,
  protocolVersion: '1.0',
  title: 'Kitchen Sink Catalog',
  metadata: EXT,
  types: KitchenTypes,
  surfaceProperties: KitchenSurfaceProps,
  components: [KitchenCardDef, KitchenTabsDef, CustomChecksDef, LeafBadgeDef],
  functions: [GateFnDef, OpenLinkFnDef, AgentQueryFnDef],
});
const KitchenDoc = serializeCatalogDocument(KitchenModel);
const KitchenJson = modelToJsonSchema(KitchenModel);

// Pin serialized codec invariants so symmetric hub codec bugs cannot hide (H1).
{
  assert.ok((KitchenJson['$defs'] as Obj)['TreeNode']);
  const cs = (KitchenJson['components'] as Record<string, Obj>)['KitchenCard'];
  const allOf = cs['allOf'] as Obj[] | undefined;
  const props = ((allOf ? allOf[allOf.length - 1] : cs)['properties'] ?? {}) as Record<string, Obj>;
  assert.ok(Array.isArray(props['mode']['oneOf']) && Array.isArray(props['branch']['anyOf']));
  is((props['range']['allOf'] as unknown[]).length, 2);
  // Step B.2 unlock (Commit 3): json_schema_codec omits additionalProperties: true on defaultClosed
  // function args; this self-unmasking assertion fails loudly once fixed!
  const fns = KitchenJson['functions'] as Record<string, Obj>;
  const aqArgs = (fns['agentQuery']['properties'] as Record<string, Obj>)['args'];
  is(aqArgs['additionalProperties'], undefined);
  aqArgs['additionalProperties'] = true;
}

function buildZodSpoke(): Cat {
  const {string: zs, number: zn, strictObject: zo} = z;
  const re = (r: RegExp) => zs().regex(r);
  const mkCheck = (o: z.AnyZodObject) => spec(o.merge(CheckableZ).strict(), MIX);
  const ToneZ = specDef('Tone', z.enum(['info', 'warn', 'error']));
  const TreeNodeZ: z.ZodTypeAny = specDef(
    'TreeNode',
    z.lazy(() => zo({label: DynStrZ, value: opt(DynNumZ), next: opt(TreeNodeZ)})),
  );
  const hasAny = (o: Obj, ks: string[]) => ks.some(k => o[k] !== undefined);
  const dueZ = zs().refine(v => isValidRfc3339Date(v) || isValidRfc3339Time(v));
  const tagsZ = z
    .array(zs().min(1))
    .min(1)
    .max(3)
    .refine(a => new Set(a).size === a.length);
  const rangeZ = zo({min: opt(zn()), max: opt(zn()), unit: opt(zs()), currency: opt(zs())}).refine(
    v => hasAny(v, ['min', 'max']) && hasAny(v, ['unit', 'currency']),
  );
  const cardRaw = z.object({
    title: z.union([zs().min(1).max(40), BindZ, CallZ]),
    slug: opt(re(/^[a-z0-9-]+$/).default('default-slug')),
    dueDate: opt(dueZ),
    score: opt(z.union([zn().min(0).max(100), BindZ, CallZ])),
    priority: opt(zn().int().min(1).max(5).default(3)),
    enabled: opt(DynBoolZ),
    tone: opt(ToneZ),
    kind: opt(z.literal('card-v1')),
    tags: opt(tagsZ),
    extras: opt(z.record(DynStrZ)),
    range: opt(rangeZ),
    mode: opt(exclusiveUnion([zo({url: zs()}), zo({path: zs()})])),
    branch: opt(z.union([zs().min(1), zn().min(0)])),
    tree: opt(TreeNodeZ),
    dynPayload: opt(DynValZ.refine(v => v !== null)),
    header: opt(IdZ),
    onPress: opt(ActZ),
    inlineRules: opt(z.array(CheckRuleZ)),
    a11yOverride: opt(A11yZ),
    boundPath: opt(BindZ),
    expr: opt(CallZ),
    metadata: opt(DynStrZ),
  });
  const tabZ = zo({label: DynStrZ, panel: IdZ});
  const tabsZ = zo({items: ChildListZ, tabs: opt(z.array(tabZ)), extraSlots: opt(ChildListZ)});
  const gateZ = zo({
    a: opt(DynBoolZ),
    b: opt(DynBoolZ),
    c: opt(DynStrZ),
    d: opt(DynNumZ),
    flags: opt(z.array(DynBoolZ)),
  }).refine(v => hasAny(v, ['a', 'b']) && hasAny(v, ['c', 'd']));
  const aqZ = z.object({query: zs(), prefix: opt(zs().default('>'))}).passthrough();
  const themeZ = zo({
    accent: opt(re(/^#[0-9a-fA-F]{6}$/)),
    density: opt(z.enum(['compact', 'regular'])),
  });
  const zFn = (
    name: string,
    returnType: 'boolean' | 'string',
    allowedCallers: 'rendererOnly' | 'agentOnly',
    schema: z.ZodTypeAny,
    act?: boolean,
  ) => ({name, returnType, allowedCallers, schema, ...(act ? {requiresUserActivation: true} : {})});
  const comps = [
    {name: 'KitchenCard', allowedParents: CARD_PARENTS, metadata: TIER, schema: mkCheck(cardRaw)},
    {name: 'KitchenTabs', allowedChildren: TAB_CHILDREN, schema: tabsZ},
    {name: 'CustomChecks', schema: mkCheck(z.object({checks: zn().min(0)}))},
    {name: 'LeafBadge', allowedParents: LEAF_PARENTS, schema: zo({text: DynStrZ})},
  ];
  const fns = [
    zFn('gate', 'boolean', 'rendererOnly', gateZ),
    zFn('openLink', 'string', 'rendererOnly', zo({url: zs().refine(isValidUri)}), true),
    zFn('agentQuery', 'string', 'agentOnly', aqZ),
  ];
  return new Catalog(ID, '1.0', comps, fns, {
    title: 'Kitchen Sink Catalog',
    metadata: EXT,
    defModels: [ToneZ, TreeNodeZ],
    themeSchema: themeZ,
  });
}

function attachRuntimeImplementations(cat: Cat, gateFlagLog?: boolean[][]): Cat {
  const impls: Readonly<Record<string, AnyFunctionImplementation>> = {
    gate: createFunctionImplementation(GateFnDef, args => {
      if (gateFlagLog && Array.isArray(args.flags)) gateFlagLog.push(args.flags as boolean[]);
      return Boolean(args.a || args.b) && Boolean(args.c || args.d);
    }),
    openLink: createFunctionImplementation(
      defineFunctionApi(OpenLinkFnDef),
      a => `OPENED:${a.url}`,
    ),
    agentQuery: createFunctionImplementation(
      AgentQueryFnDef,
      a => `${a.prefix ?? '>'}Q:${a.query}`,
    ),
  };
  const bind = (fn: FunctionApiLike) =>
    impls[fn.name]
      ? Object.assign(Object.create(Object.getPrototypeOf(fn)), fn, {
          execute: impls[fn.name].execute,
        })
      : fn;
  return cat.copyWith({functions: [...cat.functions.values()].map(bind)});
}

const refsOf = (c: ComponentApiLike, cat: Cat) =>
  c.definition ? extractDefinitionRefFields(c.definition, cat.types) : extractRefFields(c.schema!);
const behaviorOf = (c: ComponentApiLike, cat: Cat) =>
  c.definition ? definitionToBehavior(c.definition, cat.types) : scrapeComponentBehavior(c.schema!);
const fnKeysOf = (f: FunctionApiLike) =>
  f.definition ? getFunctionDefinitionParameterNames(f.definition) : getKnownSchemaKeys(f.schema!);

function collectRefs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach(x => collectRefs(x, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Obj)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else collectRefs(v, out);
    }
  }
  return out;
}

const resolvePtr = (root: Obj, ptr: string): unknown =>
  ptr
    .slice(2)
    .split('/')
    .reduce<unknown>((c, k) => (c && typeof c === 'object' ? (c as Obj)[k] : undefined), root);
const updateComps = (proc: MessageProcessor<ComponentApiLike>, components: Obj[]) =>
  proc.processMessages([{version: '1.0', updateComponents: {surfaceId: 's1', components}}]);
const inlineCaps = (proc: MessageProcessor<ComponentApiLike>, ver: '1.0' | 'v0.9'): Obj[] => {
  const caps = proc.getRendererCapabilities({versions: [ver], includeInlineCatalogs: true});
  return (caps as Record<string, {inlineCatalogs?: Obj[]}>)[ver]?.inlineCatalogs ?? [];
};

const initData = {
  title: 'Live Title',
  meta: 'custom-meta',
  ok: true,
  vrTrue: {valid: true},
  vrFalse: {valid: false, message: 'disabled'},
  items: [{t: 'row0'}, {t: 'row1'}],
};
const gateArgs = {
  a: {'@path': '/vrTrue'},
  c: 'yes',
  flags: [{'@path': '/vrTrue'}, {'@path': '/vrFalse'}],
};
const initComps: Obj[] = [
  {
    id: 'root',
    component: 'KitchenTabs',
    items: ['card1', 'cc1'],
    tabs: [{label: 'Tab A', panel: 'badgeA'}],
    extraSlots: {componentId: 'tplLeaf', path: '/items'},
  },
  {
    id: 'card1',
    component: 'KitchenCard',
    title: {'@path': '/title'},
    enabled: {'@call': 'gate', args: gateArgs},
    header: 'badgeHdr',
    metadata: {'@path': '/meta'},
    onPress: {event: {name: 'clicked', context: {t: {'@path': '/title'}}}},
    '@metadata': {extensions: {origin: 'e2e'}},
    '@accessibility': {label: {'@path': '/title'}},
    '@checks': [{condition: {'@path': '/ok'}, message: 'Title required'}],
  },
  {id: 'cc1', component: 'CustomChecks', checks: 7, '@checks': atRule},
  {id: 'badgeA', component: 'LeafBadge', text: 'Panel A'},
  {id: 'badgeHdr', component: 'LeafBadge', text: 'Header'},
  {id: 'tplLeaf', component: 'LeafBadge', text: {'@path': 't'}},
];
const V10_INIT_MESSAGES: Obj[] = [
  {version: '1.0', createSurface: {surfaceId: 's1', catalogId: ID}},
  {version: '1.0', updateDataModel: {surfaceId: 's1', path: '/', value: initData}},
  {version: '1.0', updateComponents: {surfaceId: 's1', components: initComps}},
];

describe('Hub-and-Spoke Semantic Equivalence (All 5 Spokes -> All 11 Consumers)', () => {
  const buildersCat = new Catalog(
    ID,
    '1.0',
    [KitchenCardDef, KitchenTabsDef, CustomChecksDef, LeafBadgeDef].map(defineComponentApi),
    [GateFnDef, OpenLinkFnDef, AgentQueryFnDef].map(defineFunctionApi),
    {
      title: 'Kitchen Sink Catalog',
      types: KitchenTypes,
      surfaceProperties: KitchenSurfaceProps,
      metadata: EXT,
    },
  );
  const spokes: readonly Spoke[] = [
    ['builders', buildersCat],
    ['catalog-doc', Catalog.fromDocument(KitchenDoc)],
    ['catalog-doc-auto', Catalog.fromJson(KitchenDoc)],
    ['json-schema', Catalog.fromJson(KitchenJson)],
    ['zod', buildZodSpoke()],
  ];

  it('1. matches pinned ground-truth metadata, refs, behaviors, mixin layouts, and function keys across all spokes', () => {
    for (const e of [...buildersCat.components.values(), ...buildersCat.functions.values()]) {
      is(e.schema, undefined, `builders.${e.name} must carry no Zod schema`);
    }

    // Explicit ground-truth pins on buildersCat so Commit 2 cannot degrade to f(x) === f(x) (H1).
    const refMap = buildComponentRefMap(buildersCat, V10_CHILD_REF_OPTIONS);
    const cardRef = buildersCat.components.get('KitchenCard')!;
    const tabsRef = buildersCat.components.get('KitchenTabs')!;
    eq(refsOf(cardRef, buildersCat).get('header'), {kind: 'single'});
    eq(refsOf(tabsRef, buildersCat).get('items'), {kind: 'list'});
    eq(refsOf(tabsRef, buildersCat).get('tabs'), {kind: 'nested', keys: new Set(['panel'])});
    eq([...(refMap['KitchenCard']?.singleRefs ?? [])], ['header']);
    eq([...(refMap['KitchenTabs']?.listRefs ?? [])].sort(), ['extraSlots', 'items', 'tabs']);

    const refCardBeh = behaviorOf(cardRef, buildersCat);
    is(refCardBeh.type, 'OBJECT');
    const pin =
      'title:DYNAMIC enabled:DYNAMIC header:STATIC onPress:ACTION inlineRules:CHECKABLE a11yOverride:OBJECT extras:OBJECT tree:OBJECT metadata:DYNAMIC @accessibility:OBJECT @checks:CHECKABLE';
    for (const pair of pin.split(' ')) {
      const [k, exp] = pair.split(':');
      is(refCardBeh.shape[k]?.type, exp, k);
    }
    const extrasBeh = refCardBeh.shape['extras'];
    assert.ok(extrasBeh?.type === 'OBJECT' && extrasBeh.catchall?.type === 'DYNAMIC');
    eq([...(fnKeysOf(buildersCat.functions.get('gate')!) ?? [])].sort(), [
      'a',
      'b',
      'c',
      'd',
      'flags',
    ]);
    is(fnKeysOf(buildersCat.functions.get('agentQuery')!), null);

    const compMeta = (c: ComponentApiLike, cat: Cat) => [
      c.allowedParents,
      c.allowedChildren,
      c.metadata,
      refsOf(c, cat),
      componentMixinLayout(c),
    ];
    const fnSnap = (x: FunctionApiLike) => [
      x.allowedCallers,
      x.requiresUserActivation,
      fnKeysOf(x),
    ];

    // Note for Step B.1 (Commit 2): model_semantics.ts also tracks union([list, nested]) /
    // array(union(object({child}))) and recursive union OBJECT+catchall merge parity.
    for (const [name, catalog] of spokes) {
      // Step B.2 unlock (Commit 3): legacy schema_loader drops top-level catalog.metadata.
      eq(catalog.metadata, name === 'json-schema' ? undefined : buildersCat.metadata, name);
      eq(buildComponentRefMap(catalog, V10_CHILD_REF_OPTIONS), refMap, `${name}: refMap`);
      for (const compName of buildersCat.components.keys()) {
        const comp = catalog.components.get(compName)!;
        const refComp = buildersCat.components.get(compName)!;
        eq(compMeta(comp, catalog), compMeta(refComp, buildersCat), `${name}.${compName}`);
        const beh = behaviorOf(comp, catalog);
        const refBeh = behaviorOf(refComp, buildersCat);
        is(beh.type, 'OBJECT', `${name}.${compName}`);
        is(refBeh.type, 'OBJECT');
        for (const [k, v] of Object.entries(refBeh.shape)) {
          // Step B.1 / B.2 unlocks (Commits 2–3): self-unmasking baseline divergences.
          if (name === 'json-schema' && compName === 'KitchenCard' && k === 'extras') {
            const actual = beh.shape[k];
            assert.ok(actual?.type === 'OBJECT' && actual.catchall === undefined);
          } else if (
            (name === 'json-schema' || name === 'zod') &&
            compName === 'KitchenCard' &&
            k === 'mode'
          ) {
            is(beh.shape[k]?.type, 'DYNAMIC');
          } else if (name === 'zod' && compName === 'KitchenCard' && k === 'checks') {
            is(beh.shape[k], undefined);
          } else {
            is(beh.shape[k]?.type, v.type, `${name}.${compName}.${k}`);
          }
        }
      }
      for (const fnName of buildersCat.functions.keys()) {
        eq(
          fnSnap(catalog.functions.get(fnName)!),
          fnSnap(buildersCat.functions.get(fnName)!),
          `${name}.${fnName}`,
        );
      }
      ok(() => validateFunctionArgs('gate', {a: true, c: 'ok'}, catalog));
      fail(() => validateFunctionArgs('gate', {a: true, c: 'ok', bogus: 1}, catalog));
      ok(() => validateFunctionArgs('agentQuery', {query: 'hi', extra: 1}, catalog));
    }

    // Open top-level component parity across JSON Schema and Zod spokes (fallback refs + extra keys).
    const openSpec = {
      type: 'object',
      properties: {label: {type: 'string'}},
      additionalProperties: true,
    };
    const openJson = Catalog.fromJson({
      catalogId: 'https://x/open',
      protocolVersion: '1.0',
      components: {OpenBox: openSpec},
    });
    const openZod = new Catalog('https://x/open', '1.0', [
      {name: 'OpenBox', schema: z.object({label: opt(z.string())}).passthrough()},
    ]);
    for (const oCat of [openJson, openZod]) {
      const oMap = buildComponentRefMap(oCat, V10_CHILD_REF_OPTIONS);
      eq([...(oMap['OpenBox']?.singleRefs ?? [])], ['child']);
      eq([...(oMap['OpenBox']?.listRefs ?? [])], ['children']);
      ok(() =>
        new PayloadValidator(oCat).validateComponent({
          id: 'o1',
          component: 'OpenBox',
          label: 'ok',
          extra: 42,
        }),
      );
    }
    eq([...(allowedReturnTypesForDefinition(b(DYN)) ?? [])], ['boolean']);
  });

  it('2. matches PayloadValidator accept/reject corpus, defaults, theme, and v0.9 return types across all spokes', () => {
    const validFull = card({
      slug: 'card-01',
      score: 42,
      priority: 4,
      enabled: true,
      tone: 'warn',
      kind: 'card-v1',
      tags: ['alpha', 'beta'],
      extras: {k1: 'v1', k2: {'@path': '/x'}},
      range: {min: 1, unit: 'px'},
      mode: {url: 'https://a2ui.org'},
      branch: 7,
      tree: {label: 'root', value: 1, next: {label: 'leaf'}},
      dynPayload: {'@path': '/any'},
      header: 'badge1',
      onPress: {event: {name: 'go'}},
      inlineRules: atRule,
      a11yOverride: {label: 'card'},
      boundPath: {'@path': '/b'},
      expr: {'@call': 'gate', args: {a: true, c: 'x'}},
      metadata: 'custom',
      '@metadata': {extensions: {v: 1}},
      '@accessibility': {label: 'a11y'},
      '@checks': atRule,
    });
    const badRule = card({inlineRules: [{condition: true, message: 'm'}]});
    const ccOk = {id: 'cc1', component: 'CustomChecks', checks: 3, '@checks': atRule};

    // [label, payload, expected, legacyJsonSchemaLoaderGap?] — self-unmasking in Step B.2 (Commit 3).
    const corpus: ReadonlyArray<readonly [string, Obj, boolean, boolean?]> = [
      ['full valid', validFull, true],
      ['missing title', {id: 'c1', component: 'KitchenCard'}, false],
      ['empty title minLength', card({title: ''}), false],
      ['title > maxLength 40', card({title: 'x'.repeat(41)}), false],
      ['title emoji len 1', card({title: '😀'}), true],
      ['bad slug pattern', card({slug: 'BAD SLUG'}), false],
      ['leap date dueDate', card({dueDate: '2024-02-29'}), true, true],
      ['time dueDate', card({dueDate: '12:30:00Z'}), true, true],
      ['rollover dueDate', card({dueDate: '2024-02-30'}), false],
      ['score > 100', card({score: 101}), false],
      ['priority float', card({priority: 2.5}), false],
      ['priority < 1', card({priority: 0}), false],
      ['bad ref enum tone', card({tone: 'awful'}), false],
      ['wrong const kind', card({kind: 'wrong'}), false],
      ['dup tags', card({tags: ['a', 'a']}), false],
      ['range missing group', card({range: {min: 1}}), false, true],
      ['mode both keys', card({mode: {url: 'u', path: 'p'}}), false],
      ['tree bad depth-2', card({tree: {label: 'a', next: {label: 123}}}), false],
      ['dynPayload null', card({dynPayload: null}), false],
      ['inlineRules bool v1.0', badRule, false, true],
      ['boundPath plain', card({boundPath: 'plain'}), false],
      ['expr plain', card({expr: 'plain'}), false],
      ['unknown extra key', card({bogus: 1}), false],
      ['CustomChecks bare+mixin', ccOk, true],
    ];
    const defOpts = {types: KitchenTypes, protocolVersion: '1.0', applyDefaults: true};
    const withDef = validateComponentProperties(KitchenCardDef, {title: 'Hi'}, defOpts);
    assert.ok(
      withDef.success &&
        withDef.data?.['slug'] === 'default-slug' &&
        withDef.data?.['priority'] === 3,
    );

    for (const [name, catalog] of spokes) {
      const v = new PayloadValidator(catalog);
      for (const [label, payload, rawExp, gap] of corpus) {
        const exp = gap && name === 'json-schema' ? !rawExp : rawExp;
        (exp ? ok : fail)(() => v.validateComponent(payload), `${name}: ${label}`);
      }
      ok(() => v.validateTheme({accent: '#112233', density: 'compact'}), name);
      fail(() => v.validateTheme({accent: 'not-hex'}), name);
      ok(() => v.validateFunction('gate', {a: true, c: 'x'}), name);
      fail(() => v.validateFunction('gate', {a: true}), name);
      ok(() => v.validateFunction('agentQuery', {query: 'hi', extra: 1}), name);
    }

    const v09Doc = {
      formatVersion: '1.0',
      catalogId: 'https://x/v09-ret',
      protocolVersion: '0.9',
      components: [
        {name: 'C', parameters: [{name: 's', type: 'string', dynamic: true, required: true}]},
      ],
      functions: [
        {name: 'numFn', returnType: 'number'},
        {name: 'strFn', returnType: 'string'},
      ],
    };
    const v09Json = modelToJsonSchema(Catalog.fromDocument(v09Doc).toModel());
    for (const c of [
      Catalog.fromDocument(v09Doc),
      Catalog.fromJson(v09Doc),
      Catalog.fromJson(v09Json, '0.9'),
    ]) {
      const v = new PayloadValidator(c);
      ok(() => v.validateComponent({id: 'c1', component: 'C', s: {call: 'strFn'}}));
      fail(() => v.validateComponent({id: 'c2', component: 'C', s: {call: 'numFn'}}));
    }
  });

  it('3. matches E2E MessageProcessor, NodeResolver, GenericBinder, IntegrityChecker, RPC, and permissions across all spokes', async () => {
    const badRoot: Obj = {
      version: '1.0',
      createSurface: {
        surfaceId: 'sBad',
        catalogId: ID,
        components: [{id: 'root', component: 'LeafBadge', text: 'no'}],
      },
    };
    for (const [name, baseCatalog] of spokes) {
      const gateFlags: boolean[][] = [];
      const catalog = attachRuntimeImplementations(baseCatalog, gateFlags);
      const dispatched: Obj[] = [];
      const outbound: Obj[] = [];
      const proc = new MessageProcessor([catalog], a => void dispatched.push(a as unknown as Obj), {
        validationConfig: STRICT_VALIDATION,
        outboundListener: m => void outbound.push(m as unknown as Obj),
      });
      proc.processMessages(V10_INIT_MESSAGES);
      const surface = proc.model.getSurface('s1')!;
      const resolver = new NodeResolver(surface);
      const rootProps = getValue(getValue(resolver.rootNode)!.props);
      const items = rootProps['items'] as unknown[];
      assert.ok(items.length === 2 && isComponentNode(items[0]) && isComponentNode(items[1]), name);
      is((rootProps['extraSlots'] as unknown[]).length, 2, `${name}: template childList`);

      const cardNode = items[0];
      const cp = getValue(cardNode.props);
      assert.ok(cp['title'] instanceof ResolvedBinding && cp['title'].value === 'Live Title');
      is((cp['enabled'] as ResolvedBinding<unknown>).value, true, `${name}: gate coerced`);
      eq(gateFlags[0], [true, false], `${name}: gate.flags nested ValidationResult coercion`);
      assert.ok(isComponentNode(cp['header']), `${name}: header ref`);
      is(cardNode.context?.componentModel.metadata?.extensions?.['origin'], 'e2e');
      is(cp['isValid'], true);

      // Writable custom bare metadata + reactive check flip (folded from catalog_integration)
      const meta = cp['metadata'];
      assert.ok(meta instanceof ResolvedBinding && isWritable(meta), `${name}: metadata writable`);
      meta.set('updated-meta');
      is(surface.dataModel.get('/meta'), 'updated-meta');
      surface.dataModel.set('/ok', false);
      is(getValue(cardNode.props)['isValid'], false);
      eq(getValue(cardNode.props)['validationErrors'], ['Title required']);
      surface.dataModel.set('/ok', true);
      is(getValue(cardNode.props)['isValid'], true);

      await (cp['onPress'] as () => Promise<void>)();
      assert.ok(dispatched.length === 1 && dispatched[0]['name'] === 'clicked');

      const cardCtx = new ComponentContext(surface, 'card1', '/');
      const target = name === 'builders' ? KitchenCardDef : catalog.components.get('KitchenCard')!;
      const binder = new GenericBinder<{title: string; metadata?: string}>(cardCtx, target);
      const sub = binder.subscribe(() => {});
      surface.dataModel.set('/title', 'Renamed');
      assert.ok(binder.snapshot.title === 'Renamed' && binder.snapshot.metadata === 'updated-meta');
      sub.unsubscribe();
      binder.dispose();

      // IntegrityChecker: dangling ref, allowedChildren, allowedParents with explicit regexes
      const badRef = [{id: 'root', component: 'KitchenTabs', items: ['missing']}];
      const badChild = [{id: 'root', component: 'KitchenTabs', items: ['root']}];
      assert.throws(() => updateComps(proc, badRef), /Dangling reference/i, name);
      assert.throws(() => updateComps(proc, badChild), /Allowed children|Cycle/i, name);
      assert.throws(() => proc.processMessages([badRoot]), /Allowed parents/i, name);

      // RPC: allowedCallers (agentOnly succeeds from agent; rendererOnly -> INVALID_FUNCTION_CALL)
      outbound.length = 0;
      proc.processMessages([
        rpcMsg('ok', 'agentQuery', {query: 'ping'}),
        rpcMsg('blk', 'gate', {a: true, c: 'x'}),
      ]);
      await new Promise(r => setTimeout(r, 0));
      const respOf = (id: string) =>
        outbound.find(m => (m['rendererFunctionResponse'] as Obj)?.['functionCallId'] === id)![
          'rendererFunctionResponse'
        ] as Obj;
      is(respOf('ok')['value'], '>Q:ping');
      const blkErr = respOf('blk')['error'] as Obj;
      is(blkErr['code'], RpcErrorCode.INVALID_FUNCTION_CALL);
      assert.match(String(blkErr['message']), /rendererOnly/i);

      // Renderer permission boundaries (B1): exact error count + regexes + activated positive control!
      const errs: Array<{message: string}> = [];
      surface.onError.subscribe(e => void errs.push(e));
      cardCtx.dataContext.resolveDynamicValue({
        '@call': 'agentQuery',
        args: {query: 'from-renderer'},
      });
      is(errs.length, 1, `${name}: agentOnly from renderer`);
      assert.match(errs[0].message, /agentOnly/i);

      const openCall = {'@call': 'openLink', args: {url: 'https://a2ui.org'}};
      getValue(cardCtx.dataContext.resolveSignal(openCall));
      is(errs.length, 2, `${name}: requiresUserActivation without gesture`);
      assert.match(errs[1].message, /user activation/i);

      const activated = cardCtx.dataContext.resolveAction(
        {functionCall: openCall},
        {userActivation: true},
      );
      is(activated, 'OPENED:https://a2ui.org', `${name}: openLink succeeds with gesture`);
      is(errs.length, 2, `${name}: no extra error on activated openLink`);

      // Inline capabilities check for v1.0 & v0.9
      const v10Inline = inlineCaps(proc, '1.0');
      assert.ok(v10Inline.length === 1 && v10Inline[0]['catalogId'] === ID);
      is(Object.keys((v10Inline[0]['components'] ?? {}) as Obj).length, 4);

      const p09 = new MessageProcessor([catalog.copyWith({protocolVersion: '0.9'})], undefined, {
        validationConfig: STRICT_VALIDATION,
      });
      is(inlineCaps(p09, 'v0.9').length, 1, `${name}: v0.9 inline`);
      p09.dispose();
      resolver.dispose();
      proc.dispose();
    }
  });

  it('4. round-trips toDocument(), toJson(), and self-contained validationSchema with full reloaded runtime validation (B2)', () => {
    const validCard = card({tone: 'info', priority: 2});
    const invalidCards: ReadonlyArray<[string, Obj]> = [
      ['missing title', {id: 'c1', component: 'KitchenCard'}],
      ['minLength 1', card({title: ''})],
      ['priority min 1', card({priority: 0})],
      ['invalid enum tone', card({tone: 'awful'})],
    ];
    for (const [name, catalog] of spokes) {
      const doc = catalog.toDocument();
      is(isCatalogDocument(doc), true, `${name}: isCatalogDocument`);
      const reloadedDoc = Catalog.fromDocument(doc);
      const reloadedJson = Catalog.fromJson(catalog.toJson());
      eq(
        [...reloadedDoc.components.keys()].sort(),
        [...buildersCat.components.keys()].sort(),
        name,
      );
      eq([...reloadedDoc.functions.keys()].sort(), [...buildersCat.functions.keys()].sort(), name);
      assert.ok(reloadedDoc.toModel().types?.['Tone'] && reloadedDoc.toModel().types?.['TreeNode']);

      for (const [tag, r] of [
        ['fromDocument', reloadedDoc],
        ['fromJson', reloadedJson],
      ] as const) {
        const v = new PayloadValidator(r);
        ok(() => v.validateComponent(validCard), `${name}.${tag}: valid`);
        for (const [lbl, bad] of invalidCards)
          fail(() => v.validateComponent(bad), `${name}.${tag}: ${lbl}`);
      }

      const valSchema = catalog.validationSchema as Obj;
      is(Object.keys((valSchema['components'] ?? {}) as Obj).length, 4);
      const refs = collectRefs(valSchema);
      assert.ok(refs.length > 0, `${name}: expected $refs`);
      for (const ref of refs) {
        assert.ok(
          ref.startsWith('#/') && resolvePtr(valSchema, ref) !== undefined,
          `${name}: ${ref}`,
        );
      }
    }
  });
});
