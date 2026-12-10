/*
 * @license
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {isAtLeastVersion, toCanonicalVersion} from '../common/semver.js';
import {V09_STANDARD_DEFS} from '../v0_9/standard_defs.js';
import {V10_STANDARD_DEFS} from '../v1_0/standard_defs.js';
import {isPlainRecord} from './model/format_validators.js';
import {
  cloneJson,
  extractFunctionArgsRaw,
  jsonSchemaRequiresArgs,
  pickDefined,
  resolveJsonPointer,
  standardDefsForVersion,
} from './model/json_schema_codec.js';
import {
  buildComponentUnion,
  buildFunctionUnion,
  hasEagerSchema,
  serializeCatalogDocument,
  serializeThemeSchema,
  THEME_DOCUMENT_KEYS,
  walkJson,
} from './schema_serializer.js';
import type {
  CatalogInterface,
  ComponentApi,
  ComponentApiLike,
  FunctionApi,
  FunctionApiLike,
} from './types.js';

type Obj = Record<string, unknown>;

const EXT_REF = /^[^#]+#\/(?:\$defs|definitions)\/([^/]+)(\/.*)?$/;
const COMMON_REF = /^(?:([^#]*common_types\.json))?#\/\$defs\/([^/]+)(\/.*)?$/;
const MIXIN_REF = /\/(ComponentCommon|Checkable)$/;
const REF_ANNOTS = new Set(
  'description title default deprecated readOnly writeOnly examples'.split(' '),
);
const ENV_KEYS = new Set('id component catalogId @catalogId'.split(' '));
const GEN_DEFS = new Set('anyComponent anyFunction theme'.split(' '));
const stdPieces = new WeakSet<object>();

const localizeExternalRef = (ref: string): string => {
  const m = EXT_REF.exec(ref);
  return m ? `#/$defs/${m[1]}${m[2] ?? ''}` : `#/$defs/${ref.split('/').pop()}`;
};
const localDefName = (ref: string): string | undefined =>
  ref.startsWith('#/$defs/')
    ? ref.slice('#/$defs/'.length).split('/')[0].replace(/~1/g, '/').replace(/~0/g, '~')
    : undefined;

/** Cleans auto-generated schema artifacts and rewrites `REF:<url>|<desc>` markers in place. */
export function cleanSchemaNode(
  node: unknown,
  vis = new Set<unknown>(),
  opts: {stripAdditionalProperties?: boolean} = {},
): void {
  walkJson(
    node,
    obj => {
      if (typeof obj['description'] === 'string' && obj['description'].startsWith('REF:')) {
        const body = obj['description'].slice(4);
        const pipe = body.indexOf('|');
        const ref = pipe === -1 ? body : body.slice(0, pipe);
        const desc = pipe === -1 ? '' : body.slice(pipe + 1);
        const savedDef = obj['default'];
        for (const k of Object.keys(obj)) delete obj[k];
        obj['$ref'] = ref.startsWith('#') ? ref : localizeExternalRef(ref);
        if (savedDef !== undefined) obj['default'] = savedDef;
        if (desc) obj['description'] = desc;
        return false;
      }
      if (Array.isArray(obj['allOf'])) {
        const ms = obj['allOf'].filter(m => !(isPlainRecord(m) && !Object.keys(m).length));
        const unwrap =
          ms.length === 1 &&
          isPlainRecord(ms[0]) &&
          Object.keys(ms[0]).every(k => !Object.hasOwn(obj, k) || k === 'allOf');
        if (unwrap) {
          delete obj['allOf'];
          Object.assign(obj, ms[0]);
        } else if (!ms.length) delete obj['allOf'];
        else obj['allOf'] = ms;
      }
      for (const k of ['additionalProperties', 'unevaluatedProperties'] as const) {
        if (opts.stripAdditionalProperties) delete obj[k];
        else if (isPlainRecord(obj[k]) && !Object.keys(obj[k]).length) obj[k] = true;
      }
      delete obj['$schema'];
    },
    vis,
  );
}

/** Configuration options for catalog JSON schema generation. */
export interface GenerateValidationSchemaOptions {
  componentEnvelopeRef?: string;
  standardDefs?: Obj;
  protocolVersion?: 'v0.8' | 'v0.9' | 'v0.9.1' | '1.0' | string;
}

function isMirrorDesc(name: string, desc: unknown): boolean {
  if (desc === undefined) return true;
  if (typeof desc !== 'string') return false;
  const unesc = desc.replace(/\\'/g, "'");
  return [V10_STANDARD_DEFS, V09_STANDARD_DEFS].some(ds => {
    const d = ds[name];
    return isPlainRecord(d) && (d['description'] === desc || d['description'] === unesc);
  });
}

function localizeStandardRef(node: Obj, name: string, stdDefs: Obj, ptr = ''): void {
  node['$ref'] = `#/$defs/${name}${ptr}`;
  if (ptr) return;
  const def = stdDefs[name];
  if (!isPlainRecord(def) || !isMirrorDesc(name, node['description'])) return;
  if (typeof def['description'] === 'string') node['description'] = def['description'];
  else delete node['description'];
}

function restoreRefs(node: unknown, stdDefs: Obj, annOnly: boolean): void {
  walkJson(node, obj => {
    const m = typeof obj['$ref'] === 'string' ? COMMON_REF.exec(obj['$ref']) : null;
    if (!m || (m[1] === undefined && !Object.hasOwn(stdDefs, m[2]))) return;
    if (annOnly)
      for (const k of Object.keys(obj)) if (k !== '$ref' && !REF_ANNOTS.has(k)) delete obj[k];
    localizeStandardRef(obj, m[2], stdDefs, m[3]);
    return annOnly ? false : undefined;
  });
}

function localizeRefs(node: unknown, keep?: string): void {
  walkJson(node, obj => {
    const ref = obj['$ref'];
    if (typeof ref === 'string' && !ref.startsWith('#') && ref !== keep) {
      if (!EXT_REF.test(ref))
        throw new Error(`Cannot bundle the external schema reference '${ref}'.`);
      obj['$ref'] = localizeExternalRef(ref);
    }
  });
}

function collectSubSchemas(schema: Obj, rootDoc: Obj, stdDefs: Obj, vis: Set<string>): Obj[] {
  const inline: Obj[] = [];
  const local: Obj[] = [];
  const mixins: Obj[] = [];
  for (const sub of Array.isArray(schema['allOf']) ? schema['allOf'].filter(isPlainRecord) : []) {
    const ref = sub['$ref'];
    if (typeof ref !== 'string') {
      inline.push(...collectSubSchemas(sub, rootDoc, stdDefs, vis));
      continue;
    }
    const mixinName = MIXIN_REF.exec(ref)?.[1];
    const target = ref.startsWith('#/') ? resolveJsonPointer(rootDoc, ref) : undefined;
    if (mixinName === undefined && target) {
      if (!vis.has(ref)) {
        vis.add(ref);
        local.push(...collectSubSchemas(target, rootDoc, stdDefs, vis));
      }
      continue;
    }
    const ext = EXT_REF.exec(ref);
    const name = mixinName ?? (ext && !ext[2] ? ext[1] : undefined);
    const mixin = name !== undefined ? stdDefs[name] : undefined;
    if (isPlainRecord(mixin) && isPlainRecord(mixin['properties'])) {
      const req = Array.isArray(mixin['required']) ? {'required': mixin['required']} : {};
      const piece: Obj = {'properties': cloneJson(mixin['properties']), ...req};
      stdPieces.add(piece);
      mixins.push(piece);
    }
  }
  const pieces = [...mixins, ...local, ...inline];
  if (Object.hasOwn(schema, 'properties') || Object.hasOwn(schema, 'description'))
    pieces.push(schema);
  return pieces;
}

function flattenComp(source: Readonly<Obj>, rootDoc: Obj, stdDefs: Obj) {
  let description: string | undefined;
  const props: Obj = {};
  const ownEnv = new Set<string>();
  const required = new Set<string>();
  for (const piece of collectSubSchemas(source, rootDoc, stdDefs, new Set())) {
    if (typeof piece['description'] === 'string') description = piece['description'];
    if (isPlainRecord(piece['properties'])) {
      Object.assign(props, piece['properties']);
      if (!stdPieces.has(piece)) for (const n of Object.keys(piece['properties'])) ownEnv.add(n);
    }
    if (Array.isArray(piece['required']))
      for (const n of piece['required']) if (typeof n === 'string') required.add(n);
  }
  const isEnv = (n: string) => ENV_KEYS.has(n) && !(n === 'catalogId' && ownEnv.has(n));
  const copied: Obj = {};
  for (const [n, s] of Object.entries(props)) {
    if (isEnv(n)) continue;
    const copy = cloneJson(s);
    restoreRefs(copy, stdDefs, true);
    copied[n] = copy;
  }
  return {props: copied, required: [...required].filter(n => !isEnv(n)).sort(), description};
}

/** Reconstructs a self-contained A2UI catalog validation JSON Schema document. */
export function generateValidationSchema<
  T extends ComponentApiLike = ComponentApi,
  F extends FunctionApiLike = FunctionApi,
>(catalog: CatalogInterface<T, F>, options?: GenerateValidationSchemaOptions): Obj {
  const version = options?.protocolVersion ?? catalog.protocolVersion;
  const isV10 = Boolean(version) && isAtLeastVersion(version, '1.0');
  const isV08 = (toCanonicalVersion(version) ?? version) === '0.8' || /v0[._]8/.test(catalog.id);
  const stdDefs = options?.standardDefs ?? standardDefsForVersion(version);
  const doc = serializeCatalogDocument(
    version !== catalog.protocolVersion ? {...catalog, protocolVersion: version} : catalog,
  );
  const docDefs = isPlainRecord(doc['$defs']) ? (doc['$defs'] as Obj) : {};
  const rootDoc: Obj = {'$defs': docDefs};

  const decl = catalog.declaredProtocolVersion;
  const verField =
    typeof decl === 'string' ? {'protocolVersion': decl.trim().replace(/^[vV](?=\d)/, '')} : {};
  const schema: Obj = {
    '$schema': 'https://json-schema.org/draft/2020-12/schema',
    ...verField,
    'catalogId': catalog.id,
    ...(catalog.instructions ? {'instructions': catalog.instructions} : {}),
  };
  const defs: Obj = {};

  const rawTheme =
    THEME_DOCUMENT_KEYS.map(k => doc[k]).find(isPlainRecord) ??
    (isPlainRecord(docDefs['theme']) ? docDefs['theme'] : undefined) ??
    (catalog.themeSchema
      ? serializeThemeSchema(catalog.themeSchema, {protocolVersion: version})
      : undefined);
  if (rawTheme) {
    const isWrap =
      Object.hasOwn(rawTheme, 'properties') ||
      Object.hasOwn(rawTheme, 'allOf') ||
      rawTheme['type'] === 'object';
    const theme: Obj = cloneJson(isWrap ? rawTheme : {'type': 'object', 'properties': rawTheme});
    restoreRefs(theme, stdDefs, false);
    if (
      !isV08 &&
      theme['additionalProperties'] === undefined &&
      theme['unevaluatedProperties'] === undefined
    )
      theme['additionalProperties'] = true;
    else if (
      isV08 &&
      catalog.themeSchema &&
      !isPlainRecord(docDefs['theme']) &&
      theme['additionalProperties'] === true
    )
      delete theme['additionalProperties'];
    defs['theme'] = theme;
  }

  const docComps = isPlainRecord(doc['components']) ? (doc['components'] as Obj) : {};
  const componentsMap: Obj = {};
  for (const [name, comp] of catalog.components.entries()) {
    const source = isPlainRecord(docComps[name])
      ? (docComps[name] as Obj)
      : {'type': 'object', 'properties': {}};
    const flat = flattenComp(source, rootDoc, stdDefs);
    const zd = hasEagerSchema(comp)
      ? (comp.schema as {description?: unknown})?.description
      : undefined;
    const desc =
      flat.description ??
      comp.definition?.description ??
      (typeof zd === 'string' && !zd.startsWith('REF:') ? zd : undefined);
    const closure =
      source['unevaluatedProperties'] ??
      source['additionalProperties'] ??
      (isV10 ? undefined : false);
    const idNode: Obj = {};
    localizeStandardRef(idNode, 'ComponentId', stdDefs);
    const innerProps = {'id': idNode, ...flat.props, 'component': {'const': name}};
    const innerReq = ['id', ...flat.required, 'component'];
    const envRef = options?.componentEnvelopeRef;
    const tail = pickDefined({'unevaluatedProperties': closure});
    const compObj: Obj = envRef
      ? {
          ...pickDefined({'description': desc}),
          'allOf': [
            {'$ref': envRef},
            {'type': 'object', 'properties': innerProps, 'required': innerReq},
          ],
          ...tail,
        }
      : {
          'type': 'object',
          ...pickDefined({'description': desc}),
          'properties': innerProps,
          'required': innerReq,
          ...tail,
        };
    if (comp.allowedParents?.length) compObj['allowedParents'] = comp.allowedParents;
    if (comp.allowedChildren?.length) compObj['allowedChildren'] = comp.allowedChildren;
    componentsMap[name] = compObj;
  }
  schema['components'] = componentsMap;
  if (catalog.components.size > 0)
    defs['anyComponent'] = buildComponentUnion(catalog.components.keys());

  const rawDocFns = doc['functions'];
  const docFns: Obj = Array.isArray(rawDocFns)
    ? Object.fromEntries(rawDocFns.filter(isPlainRecord).map(f => [String(f['name']), f]))
    : isPlainRecord(rawDocFns)
      ? rawDocFns
      : {};
  const fnNames = [...catalog.functions.keys()].filter(n => !n.startsWith('@'));
  if (fnNames.length > 0) {
    const fnsMap: Obj = {};
    const callKey = isV10 ? '@call' : 'call';
    for (const name of fnNames) {
      const fn = catalog.functions.get(name)!;
      const src = isPlainRecord(docFns[name]) ? (docFns[name] as Obj) : undefined;
      const ext = src ? extractFunctionArgsRaw(src) : undefined;
      let args: Obj;
      if (src && ext === src) {
        const {
          'description': _d,
          'title': _t,
          'name': _n,
          'returnType': _r,
          'allowedCallers': _a,
          'requiresUserActivation': _u,
          ...rest
        } = src;
        args = cloneJson(rest);
      } else args = ext ? cloneJson(ext) : {'type': 'object', 'properties': {}};
      restoreRefs(args, stdDefs, false);
      if (args['type'] === 'object') {
        const addl = args['additionalProperties'];
        delete args['additionalProperties'];
        args['unevaluatedProperties'] = args['unevaluatedProperties'] ?? addl ?? false;
      }
      const req = jsonSchemaRequiresArgs(args, {...docDefs, ...defs})
        ? [callKey, 'args']
        : [callKey];
      const header = pickDefined({
        'description': fn.description || undefined,
        'returnType': isV10 ? fn.returnType : undefined,
        'allowedCallers': isV10 ? fn.allowedCallers : undefined,
        'requiresUserActivation': isV10 ? fn.requiresUserActivation : undefined,
      });
      const props: Obj = {
        [callKey]: {'const': name},
        'args': args,
        ...(!isV10 ? {'returnType': {'const': fn.returnType}} : {}),
      };
      fnsMap[name] = {
        'type': 'object',
        ...header,
        'properties': props,
        'required': req,
        ...(!isV10 ? {'unevaluatedProperties': false} : {}),
      };
    }
    schema['functions'] = fnsMap;
    defs['anyFunction'] = buildFunctionUnion(fnNames);
  }

  localizeRefs(schema, options?.componentEnvelopeRef);
  localizeRefs(defs);

  let before: number;
  do {
    before = Object.keys(defs).length;
    const refs = new Set<string>();
    const collect = (n: unknown) =>
      walkJson(n, o => {
        const r = typeof o['$ref'] === 'string' ? localDefName(o['$ref']) : undefined;
        if (r !== undefined) refs.add(r);
      });
    collect(schema);
    collect(defs);
    if (
      ['DynamicString', 'DynamicNumber', 'DynamicBoolean', 'DynamicValue'].some(k => refs.has(k))
    ) {
      refs.add('DataBinding');
      refs.add('FunctionCall');
    }
    for (const rn of refs) {
      if (Object.hasOwn(defs, rn)) continue;
      if (Object.hasOwn(stdDefs, rn)) {
        const c = cloneJson(stdDefs[rn]);
        localizeRefs(c);
        defs[rn] = c;
      } else if (!GEN_DEFS.has(rn) && Object.hasOwn(docDefs, rn)) {
        const c = cloneJson(docDefs[rn]);
        restoreRefs(c, stdDefs, false);
        localizeRefs(c);
        defs[rn] = c;
      }
    }
    if (refs.has('anyFunction') && !Object.hasOwn(defs, 'anyFunction'))
      defs['anyFunction'] = {'not': {}};
  } while (Object.keys(defs).length > before);

  if (Object.keys(defs).length > 0) schema['$defs'] = defs;
  return schema;
}

/** @deprecated Use {@link GenerateValidationSchemaOptions} instead. */
export type GenerateCatalogSchemaOptions = GenerateValidationSchemaOptions;
/** @deprecated Use {@link generateValidationSchema} instead. */
export const generateCatalogSchema = generateValidationSchema;
