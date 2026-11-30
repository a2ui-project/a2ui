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
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  defineCatalog,
  defineComponent,
  defineComponentApi,
  defineFunction,
  defineFunctionApi,
  modelToJsonSchema,
  serializeCatalogDocument,
  spec,
  specDef,
  t,
  type DataTypeDefinition,
} from '@a2ui/web_core/catalog';
import {basicCatalog as builtinBasicV1} from '@a2ui/web_core/catalogs/basic/v1';
// eslint-disable-next-line no-restricted-imports -- test-only parity check against published v0.9 Zod catalog
import {basicCatalog as builtinBasicV09} from '@a2ui/web_core/v0_9/basic_catalog';
import {
  ActionSchema,
  CheckableSchema,
  ChildListSchema,
  DynamicNumberSchema,
  DynamicStringSchema,
} from '@a2ui/web_core/v1_0';
import {describe, expect, it} from 'vitest';
import {z} from 'zod';

import {
  Catalog,
  ComponentPruningTransformer,
  DirectJsonPromptGenerator,
  ExpressDecompiler,
  ExpressPromptGenerator,
  FunctionPruningTransformer,
  type CatalogApi,
} from '../../../src/index.js';
import {ExpressCompiler} from '../../../src/inference-formats/express/compiler.js';
import {
  CatalogSchemaHelper,
  expectsOptionObjects,
  isActionSlot,
} from '../../../src/inference-formats/express/schema-helper.js';

type Spoke = readonly [string, CatalogApi];
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../..');
const {param: p, string: s, number: n} = t;
const REQ = {required: true} as const;
const isModel = (k: string) => k === 'builders' || k === 'catalog-doc' || k === 'catalog-doc-auto';
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function publishedSpokes(rel: string, ver: '1.0' | '0.9', extra: readonly Spoke[] = []): Spoke[] {
  const raw = JSON.parse(readFileSync(join(REPO_ROOT, rel), 'utf8')) as Record<string, unknown>;
  const fromJson = Catalog.fromJson(raw, ver);
  const doc = fromJson.toDocument();
  return [
    ['json-schema', fromJson],
    ['catalog-doc', Catalog.fromDocument(doc)],
    ['catalog-doc-auto', Catalog.fromJson(doc)],
    ...extra,
  ];
}

function splitDirectJson(prompt: string): {prose: string; catalog: Record<string, unknown>} {
  const marker = '### Catalog Schema:\n';
  const start = prompt.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const tail = prompt.slice(start + marker.length);
  const end = tail.indexOf('\n');
  const jsonLine = end === -1 ? tail : tail.slice(0, end);
  return {
    prose: `${prompt.slice(0, start + marker.length)}<CATALOG>${end === -1 ? '' : tail.slice(end)}`,
    catalog: JSON.parse(jsonLine),
  };
}

function buildCustomRichSpokes(): readonly Spoke[] {
  const id = 'https://x/rich';
  const pickerDesc = 'Rich card with enum, options, action, and custom checks.';
  const types: Readonly<Record<string, DataTypeDefinition>> = {
    Tone: t.enum(['neutral', 'good', 'bad'], {valueType: 'string'}),
    OptionItem: t.object([p('label', s({dynamic: true}), REQ), p('value', s(), REQ)]),
    MetricVal: n({min: 0}),
  };
  const pickerParams = [
    p('title', s({dynamic: true}), REQ),
    p('slug', s()),
    p('count', t.integer()),
    p('metric', t.ref('MetricVal')),
    p('tone', t.ref('Tone')),
    p('options', t.array(t.ref('OptionItem'))),
    p('onSelect', t.action()),
    p('checks', n()),
  ];
  const scoreParams = [p('value', n({dynamic: true}), REQ), p('tone', t.ref('Tone'))];
  const model = defineCatalog({
    catalogId: id,
    protocolVersion: '1.0',
    title: 'Rich Parity Catalog',
    types,
    components: [
      defineComponent({
        name: 'Container',
        description: 'Layout container.',
        parameters: [p('children', t.childList(), REQ)],
      }),
      defineComponent({
        name: 'PickerCard',
        description: pickerDesc,
        checkable: true,
        parameters: pickerParams,
      }),
    ],
    functions: [
      defineFunction({
        name: 'scoreOf',
        description: 'Computes score.',
        returnType: 'number',
        parameters: scoreParams,
      }),
    ],
  });
  const doc = serializeCatalogDocument(model);
  const jsonSchema = modelToJsonSchema(model);

  // Pin serialized codec invariants so symmetric hub codec bugs cannot hide.
  const defKeys = Object.keys(jsonSchema['$defs'] as Record<string, unknown>).sort();
  expect(defKeys).toEqual(['MetricVal', 'OptionItem', 'Tone', 'anyComponent', 'anyFunction']);
  expect((doc['components'] as Array<Record<string, unknown>>)[1]['checkable']).toBe(true);

  const dynStr = DynamicStringSchema.describe('REF:#/$defs/DynamicString');
  const dynNum = DynamicNumberSchema.describe('REF:#/$defs/DynamicNumber');
  const actZ = ActionSchema.describe('REF:#/$defs/Action');
  const listZ = ChildListSchema.describe('REF:#/$defs/ChildList');
  const ToneZ = specDef('Tone', z.enum(['neutral', 'good', 'bad']));
  const OptZ = specDef('OptionItem', z.strictObject({label: dynStr, value: z.string()}));
  const MetricZ = specDef('MetricVal', z.number().min(0));
  const containerZ = spec(z.strictObject({children: listZ}).describe('Layout container.'), {
    mixins: ['ComponentCommon'],
  });
  const pickerRaw = z.object({
    title: dynStr,
    slug: z.string().optional(),
    count: z.number().int().optional(),
    metric: MetricZ.optional(),
    tone: ToneZ.optional(),
    options: z.array(OptZ).optional(),
    onSelect: actZ.optional(),
    checks: z.number().optional(),
  });
  const pickerZ = spec(pickerRaw.merge(CheckableSchema).strict().describe(pickerDesc), {
    mixins: ['ComponentCommon', 'Checkable'],
  });
  const scoreZ = spec(z.strictObject({value: dynNum, tone: ToneZ.optional()}), {
    closure: 'unevaluatedProperties',
  });
  const builders = new Catalog(
    id,
    '1.0',
    (model.components ?? []).map(defineComponentApi),
    (model.functions ?? []).map(defineFunctionApi),
    {types, title: 'Rich Parity Catalog'},
  );
  const zComps = [
    {name: 'Container', schema: containerZ},
    {name: 'PickerCard', schema: pickerZ},
  ];
  const zFns = [
    {
      name: 'scoreOf',
      returnType: 'number' as const,
      description: 'Computes score.',
      schema: scoreZ,
    },
  ];
  const zodCat = new Catalog(id, '1.0', zComps, zFns, {
    title: 'Rich Parity Catalog',
    defModels: [ToneZ, OptZ, MetricZ],
  });
  return [
    ['builders', builders],
    ['catalog-doc', Catalog.fromDocument(doc)],
    ['catalog-doc-auto', Catalog.fromJson(doc)],
    ['json-schema', Catalog.fromJson(jsonSchema)],
    ['zod', zodCat],
  ];
}

function compSnap(h: CatalogSchemaHelper, c: string, exactReq: boolean, maskCheckItem?: boolean) {
  const props = h.getComponentProperties(c);
  const rawReq = h.getComponentRequired(c);
  const custom = h.getCustomEnvelopeProperties(c);
  return {
    desc: h.getComponentDescription(c),
    props,
    required: exactReq ? rawReq : [...rawReq.filter(r => r !== 'component')].sort(),
    checkable: h.isCheckable(c),
    checkRuleProp: h.getCheckRuleProperty(c),
    customEnvelope: [...custom].sort(),
    perProp: props.map(prop => {
      const sc = h.getPropertySchema(c, prop);
      const item = sc ? h.resolveItemSchema(sc) : undefined;
      const lbl = item ? h.resolvePropertySchema(item, 'label') : undefined;
      const stdChk =
        maskCheckItem && prop === 'checks' && h.isCheckable(c) && !custom.has('checks');
      return {
        prop,
        enum: h.getPropertyEnum(c, prop),
        admitsPath: h.admitsPath(sc),
        acceptsNumber: h.acceptsNumber(sc),
        actionSlot: sc ? isActionSlot(sc) : false,
        optionObjects: sc ? expectsOptionObjects(sc, h) : false,
        hasItem: stdChk ? 'baseline-mixin-diff' : Boolean(item),
        itemLabelAdmitsPath: lbl ? h.admitsPath(lbl) : false,
      };
    }),
  };
}

function fnSnap(h: CatalogSchemaHelper, f: string, exactReq: boolean) {
  const props = h.getFunctionProperties(f);
  const rawReq = h.getFunctionRequired(f);
  return {
    props,
    required: exactReq ? rawReq : [...rawReq].sort(),
    desc: h.getFunctionDescription(f),
    perProp: props.map(prop => {
      const sc = h.getFunctionPropertySchema(f, prop);
      return {prop, admitsPath: h.admitsPath(sc), acceptsNumber: h.acceptsNumber(sc)};
    }),
  };
}

function assertCatalogParity(
  spokes: readonly Spoke[],
  ver: '1.0' | '0.9',
  expressSample: string,
  checkableItemDiff?: boolean,
): void {
  const [refName, refCat] = spokes[0];
  const refH = new CatalogSchemaHelper(refCat, ver);
  const refComps = [...refH.components.keys()].sort();
  const refFns = [...refH.functions.keys()].sort();
  const refExpress = new ExpressPromptGenerator([refCat], ver).generate();
  const refCompiled = new ExpressCompiler([refCat], ver).compile(expressSample);
  const refDecomp = new ExpressDecompiler([refCat], ver).decompile(refCompiled);
  const refDjGen = new DirectJsonPromptGenerator([refCat], ver);
  const refDj = splitDirectJson(refDjGen.generate());
  const refDjBase = refDjGen.generateBaseRules();
  const verArg = ver === '0.9' ? '0.9' : undefined;
  const refModel = Catalog.fromJson(refDj.catalog, verArg).toModel();
  const docSpoke = spokes.find(([k]) => k === 'catalog-doc');
  const docH = docSpoke ? new CatalogSchemaHelper(docSpoke[1], ver) : refH;
  let sawReqDiff = false;
  let sawChkDiff = false;

  for (const [name, cat] of spokes.slice(1)) {
    const h = new CatalogSchemaHelper(cat, ver);
    expect([...h.components.keys()].sort(), `${name}: comps`).toEqual(refComps);
    expect([...h.functions.keys()].sort(), `${name}: fns`).toEqual(refFns);

    for (const c of refComps) {
      if (isModel(name) && docSpoke) {
        expect(compSnap(h, c, true), `${name}.${c} model`).toEqual(compSnap(docH, c, true));
      } else if (!isModel(name) && !isModel(refName)) {
        expect(h.getComponentRequired(c), `${name}.${c} req`).toEqual(refH.getComponentRequired(c));
      }
      if (
        isModel(name) !== isModel(refName) &&
        !sameJson(h.getComponentRequired(c), refH.getComponentRequired(c))
      ) {
        sawReqDiff = true;
      }
      if (checkableItemDiff && h.isCheckable(c)) {
        const a = Boolean(h.resolveItemSchema(h.getPropertySchema(c, 'checks')));
        const b = Boolean(refH.resolveItemSchema(refH.getPropertySchema(c, 'checks')));
        if (a !== b) sawChkDiff = true;
      }
      expect(compSnap(h, c, false, checkableItemDiff), `${name}.${c}`).toEqual(
        compSnap(refH, c, false, checkableItemDiff),
      );
    }

    for (const f of refFns) {
      if (isModel(name) && docSpoke) {
        expect(h.getFunctionRequired(f), `${name}.fn.${f}`).toEqual(docH.getFunctionRequired(f));
      }
      if (
        isModel(name) !== isModel(refName) &&
        !sameJson(h.getFunctionRequired(f), refH.getFunctionRequired(f))
      ) {
        sawReqDiff = true;
      }
      expect(fnSnap(h, f, false), `${name}.fn.${f}`).toEqual(fnSnap(refH, f, false));
    }

    expect(new ExpressPromptGenerator([cat], ver).generate(), `${name}: express`).toBe(refExpress);
    const compiled = new ExpressCompiler([cat], ver).compile(expressSample);
    expect(compiled, `${name}: compile`).toEqual(refCompiled);
    expect(new ExpressDecompiler([cat], ver).decompile(compiled), `${name}: decomp`).toEqual(
      refDecomp,
    );

    const dj = new DirectJsonPromptGenerator([cat], ver);
    expect(dj.generateBaseRules(), `${name}: dj base`).toBe(refDjBase);
    const direct = splitDirectJson(dj.generate());
    expect(direct.prose, `${name}: dj prose`).toBe(refDj.prose);
    const m = Catalog.fromJson(direct.catalog, verArg).toModel();
    expect([m.components, m.functions, m.types], `${name}: dj model`).toEqual([
      refModel.components,
      refModel.functions,
      refModel.types,
    ]);
  }

  // Step B.1 unlock (Commit 2): once CatalogSchemaHelper unifies on CatalogModel, these fail loudly!
  expect(sawReqDiff, 'expected baseline required diff').toBe(true);
  if (checkableItemDiff) expect(sawChkDiff, 'expected baseline Checkable item diff').toBe(true);
}

describe('Agent Hub-and-Spoke Parity', () => {
  const basicV1 = publishedSpokes('catalogs/basic/v1/catalog.json', '1.0', [
    ['zod-builtin', builtinBasicV1],
  ]);
  const basicV09 = publishedSpokes('catalogs/basic/v0_9/catalog.json', '0.9', [
    ['zod-builtin', builtinBasicV09],
  ]);
  const vegaV1 = publishedSpokes('catalogs/vegachart/v1/catalog.json', '1.0');
  const mcpV1 = () => publishedSpokes('catalogs/mcp/v1/catalog.json', '1.0');
  const basicExpr = (v: string) =>
    `root = Column([h, cta])\nh = Text("Hello", variant="${v}")\ncta = Button(lbl, action=Event("go"))\nlbl = Text("Go")`;
  const richExpr =
    'root = Container([c])\nc = PickerCard("Pick", slug="s1", count=2, metric=3, tone="good", options=[{"label": "One", "value": "1"}], onSelect=Event("picked"), checks=4)';

  const suites: ReadonlyArray<[string, '1.0' | '0.9', () => readonly Spoke[], string, boolean?]> = [
    ['Basic v1.0', '1.0', () => basicV1, basicExpr('body'), true],
    ['Basic v0.9', '0.9', () => basicV09, basicExpr('h2'), true],
    ['MCP v1.0', '1.0', mcpV1, 'root = McpApp(htmlContent="<p>hi</p>")'],
    ['VegaChart v1.0', '1.0', () => vegaV1, 'root = VegaChart(spec={"mark": "bar"})'],
    ['Custom Rich v1.0 (all 5 spokes)', '1.0', buildCustomRichSpokes, richExpr],
  ];

  for (const [title, ver, getSpokes, expr, chkDiff] of suites) {
    it(`maintains CatalogSchemaHelper, Express, and DirectJson parity for ${title}`, () => {
      assertCatalogParity(getSpokes(), ver, expr, chkDiff);
    });
  }

  it('prunes components and functions identically across spokes with zero orphaned $defs and multi-catalog compile parity', () => {
    const pruneC = new ComponentPruningTransformer(['Text', 'Column']);
    const pruneF = new FunctionPruningTransformer(['required', 'formatString']);
    const pruned = basicV1.map(([k, c]) => [k, pruneF.transform(pruneC.transform(c))] as const);
    const refExpress = new ExpressPromptGenerator([pruned[0][1]], '1.0').generate();
    const refDj = splitDirectJson(new DirectJsonPromptGenerator([pruned[0][1]], '1.0').generate());
    const refDjModel = Catalog.fromJson(refDj.catalog, '1.0').toModel();

    for (const [name, cat] of pruned) {
      const h = new CatalogSchemaHelper(cat, '1.0');
      expect([...h.components.keys()].sort(), `${name}: comps`).toEqual(['Column', 'Text']);
      expect([...h.functions.keys()].sort(), `${name}: fns`).toEqual(['formatString', 'required']);
      expect(new ExpressPromptGenerator([cat], '1.0').generate(), `${name}: express`).toBe(
        refExpress,
      );
      const dj = splitDirectJson(new DirectJsonPromptGenerator([cat], '1.0').generate());
      expect(dj.prose, `${name}: dj prose`).toBe(refDj.prose);
      expect(Catalog.fromJson(dj.catalog, '1.0').toModel(), `${name}: dj model`).toEqual(
        refDjModel,
      );
      const defs = (cat.toJson()['$defs'] ?? {}) as Record<string, unknown>;
      expect(defs['Weight'], `${name}: Weight retained`).toBeDefined();
      expect(Object.keys(defs).sort(), `${name}: no orphaned $defs`).toEqual([
        'Weight',
        'anyComponent',
        'anyFunction',
      ]);
    }

    const expr = 'root = Column([chart])\nchart = VegaChart(spec={"mark": "line"})';
    const cDoc = new ExpressCompiler([basicV1[1][1], vegaV1[1][1]], '1.0').compile(expr);
    const cJson = new ExpressCompiler([basicV1[0][1], vegaV1[0][1]], '1.0').compile(expr);
    expect(cDoc).toEqual(cJson);
  });
});
