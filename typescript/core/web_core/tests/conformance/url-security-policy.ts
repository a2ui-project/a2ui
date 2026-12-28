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

/**
 * Runs the `url_policy_check`, `url_policy_resolution`, `url_policy_entries`,
 * `url_policy_catalog`, and `url_redact` cases of
 * `conformance/core/url_security_policy.yaml`.
 */

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import {Catalog, ComponentApi} from '../../src/catalog/types.js';
import {basicCatalog as v1BasicCatalog} from '../../src/catalogs/basic/v1/catalog.js';
import {A2uiCatalogError} from '../../src/errors.js';
import {MessageProcessor} from '../../src/processing/message-processor.js';
import {ComponentContext} from '../../src/resolution/component-context.js';
import {GenericBinder} from '../../src/resolution/generic-binder.js';
import {AllowlistUrlSecurityPolicy} from '../../src/security/allowlist_url_security_policy.js';
import {
  applyUrlSecurityPolicy,
  PermissiveUrlSecurityPolicy,
  redactUrl,
  type UrlContext,
  type UrlSecurityPolicy,
} from '../../src/security/url_security_policy.js';
import {A2uiErrorPayload, SurfaceModel} from '../../src/state/surface-model.js';
import {basicCatalog as v09BasicCatalog} from '../../src/v0_9/basic_catalog/catalog.js';

type Json = Record<string, unknown>;

interface PolicySpec {
  type: 'permissive' | 'allowlist';
  media?: string[];
  navigation?: string[];
  embed?: string[];
  allowRelative?: Array<Exclude<UrlContext, 'embed'>>;
  allowHttp?: UrlContext[];
  allowedMediaDataTypes?: string[];
  rewrite?: Partial<Record<UrlContext, {prefix: string}>>;
}

interface CheckCase {
  name: string;
  policy: PolicySpec;
  steps: Array<{url: string; context: UrlContext; expect: string | null}>;
}

interface ResolutionExpect {
  components?: Record<string, Json>;
  theme?: Json;
  openedUrls?: string[];
  errors?: Array<{code?: string; surfaceId?: string; message?: string}>;
  warnings?: Array<{code?: string; surfaceId?: string; message?: string}>;
}

interface CatalogCase {
  name: string;
  protocolVersion?: string;
  steps: Array<{description?: string; catalog: Json; valid: boolean}>;
}

interface EntriesCase {
  name: string;
  steps: Array<{entry: string; valid: boolean}>;
}

interface RedactCase {
  name: string;
  steps: Array<{url: string; expect: string}>;
}

interface ResolutionCase {
  name: string;
  protocolVersion?: string;
  catalogPaths?: string[];
  catalogs?: Json[];
  policy: PolicySpec;
  messages: unknown[];
  expect: ResolutionExpect;
  steps?: Array<{
    messages?: unknown[];
    dispatchAction?: {surfaceId: string; componentId: string; userActivation?: boolean};
    expect: ResolutionExpect;
  }>;
}

const KNOWN_KEYS = {
  check: new Set(['name', 'description', 'features', 'action', 'policy', 'steps']),
  checkStep: new Set(['url', 'context', 'expect']),
  entries: new Set(['name', 'description', 'features', 'action', 'steps']),
  entriesStep: new Set(['entry', 'valid']),
  catalog: new Set(['name', 'description', 'features', 'action', 'protocolVersion', 'steps']),
  catalogStep: new Set(['description', 'catalog', 'valid']),
  redact: new Set(['name', 'description', 'features', 'action', 'steps']),
  redactStep: new Set(['url', 'expect']),
  permissivePolicy: new Set(['type', 'allowRelative', 'allowedMediaDataTypes']),
  allowlistPolicy: new Set([
    'type',
    'media',
    'navigation',
    'embed',
    'allowRelative',
    'allowHttp',
    'allowedMediaDataTypes',
    'rewrite',
  ]),
  rewriteContexts: new Set(['media', 'navigation', 'embed']),
  rewriteEntry: new Set(['prefix']),
  resolution: new Set([
    'name',
    'description',
    'features',
    'action',
    'protocolVersion',
    'catalogPaths',
    'catalogs',
    'policy',
    'messages',
    'expect',
    'steps',
  ]),
  resolutionStep: new Set(['messages', 'dispatchAction', 'expect']),
  dispatchAction: new Set(['surfaceId', 'componentId', 'userActivation']),
  expect: new Set(['components', 'theme', 'openedUrls', 'errors', 'warnings']),
  error: new Set(['code', 'surfaceId', 'message']),
  warning: new Set(['code', 'surfaceId', 'message']),
};

function assertKnownKeys(obj: unknown, allowed: Set<string>, where: string): void {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    assert.ok(allowed.has(key), `${where}: unknown key '${key}'`);
  }
}

/** Builds the policy a case describes. */
function buildPolicy(spec: PolicySpec, where: string): UrlSecurityPolicy {
  if (spec.type === 'permissive') {
    assertKnownKeys(spec, KNOWN_KEYS.permissivePolicy, `${where}.policy`);
    return new PermissiveUrlSecurityPolicy({
      allowRelative: spec.allowRelative,
      allowedMediaDataTypes: spec.allowedMediaDataTypes,
    });
  }
  assert.equal(spec.type, 'allowlist', `${where}: unknown policy type '${spec.type}'`);
  assertKnownKeys(spec, KNOWN_KEYS.allowlistPolicy, `${where}.policy`);
  const rewrite: Partial<Record<UrlContext, (url: string) => string>> = {};
  for (const [context, hook] of Object.entries(spec.rewrite ?? {})) {
    assert.ok(
      KNOWN_KEYS.rewriteContexts.has(context),
      `${where}.policy.rewrite: unknown context '${context}'`,
    );
    assertKnownKeys(hook, KNOWN_KEYS.rewriteEntry, `${where}.policy.rewrite.${context}`);
    assert.equal(
      typeof hook?.prefix,
      'string',
      `${where}.policy.rewrite.${context}.prefix: expected string`,
    );
    // Only absolute http(s) URLs are proxied; others pass unchanged.
    rewrite[context as UrlContext] = url =>
      /^https?:\/\//i.test(url) ? `${hook!.prefix}${encodeURIComponent(url)}` : url;
  }
  return new AllowlistUrlSecurityPolicy({
    media: spec.media,
    navigation: spec.navigation,
    embed: spec.embed,
    allowRelative: spec.allowRelative,
    allowHttp: spec.allowHttp,
    allowedMediaDataTypes: spec.allowedMediaDataTypes,
    rewrite,
  });
}

/** Runs one `url_policy_check` case. */
export function runUrlPolicyCheckCase(testCase: CheckCase): void {
  assertKnownKeys(testCase, KNOWN_KEYS.check, testCase.name);
  assert.ok(testCase.steps.length > 0, `${testCase.name}: expected at least one step`);
  const policy = buildPolicy(testCase.policy, testCase.name);
  testCase.steps.forEach((step, i) => {
    assertKnownKeys(step, KNOWN_KEYS.checkStep, `${testCase.name}.steps[${i}]`);
    const actual = applyUrlSecurityPolicy(policy, step.url, step.context) ?? null;
    assert.equal(
      actual,
      step.expect,
      `${testCase.name}.steps[${i}]: ${JSON.stringify(step.url)} as ${step.context}`,
    );
  });
}

/** Runs one `url_policy_entries` case. */
export function runUrlPolicyEntriesCase(testCase: EntriesCase): void {
  assertKnownKeys(testCase, KNOWN_KEYS.entries, testCase.name);
  assert.ok(testCase.steps.length > 0, `${testCase.name}: expected at least one step`);
  testCase.steps.forEach((step, i) => {
    const where = `${testCase.name}.steps[${i}]: ${JSON.stringify(step.entry)}`;
    assertKnownKeys(step, KNOWN_KEYS.entriesStep, where);
    let error: unknown;
    try {
      new AllowlistUrlSecurityPolicy({media: [step.entry]});
    } catch (e) {
      error = e;
    }
    if (step.valid) {
      assert.equal(error, undefined, `${where} should be accepted`);
    } else {
      assert.ok(error instanceof TypeError, `${where} should be rejected with a TypeError`);
    }
  });
}

/** Runs one `url_policy_catalog` case. */
export function runUrlPolicyCatalogCase(testCase: CatalogCase): void {
  assertKnownKeys(testCase, KNOWN_KEYS.catalog, testCase.name);
  assert.ok(testCase.steps.length > 0, `${testCase.name}: expected at least one step`);
  testCase.steps.forEach((step, i) => {
    const where = `${testCase.name}.steps[${i}]${step.description ? ` (${step.description})` : ''}`;
    assertKnownKeys(step, KNOWN_KEYS.catalogStep, where);
    let error: unknown;
    try {
      Catalog.fromJson(step.catalog, testCase.protocolVersion);
    } catch (e) {
      error = e;
    }
    if (step.valid) {
      assert.equal(error, undefined, `${where} should be accepted, got ${String(error)}`);
    } else {
      assert.ok(
        error instanceof A2uiCatalogError,
        `${where} should be rejected with A2uiCatalogError, got ${String(error)}`,
      );
    }
  });
}

/** Runs one `url_redact` case. */
export function runUrlRedactCase(testCase: RedactCase): void {
  assertKnownKeys(testCase, KNOWN_KEYS.redact, testCase.name);
  assert.ok(testCase.steps.length > 0, `${testCase.name}: expected at least one step`);
  testCase.steps.forEach((step, i) => {
    const where = `${testCase.name}.steps[${i}]: ${JSON.stringify(step.url)}`;
    assertKnownKeys(step, KNOWN_KEYS.redactStep, where);
    assert.equal(redactUrl(step.url), step.expect, where);
  });
}

/** SDK basic catalogs whose function implementations are attached to JSON-loaded catalogs. */
const SDK_FUNCTION_CATALOGS = new Map<string, Catalog<ComponentApi>>([
  [v1BasicCatalog.id, v1BasicCatalog],
  [v09BasicCatalog.id, v09BasicCatalog as unknown as Catalog<ComponentApi>],
]);

function loadCatalogs(testCase: ResolutionCase, conformanceRoot: string): Catalog<ComponentApi>[] {
  const documents = [
    ...(testCase.catalogPaths ?? []).map(
      p => JSON.parse(readFileSync(join(conformanceRoot, '..', p), 'utf8')) as Json,
    ),
    ...(testCase.catalogs ?? []),
  ];
  return documents.map(doc => {
    const parsed = Catalog.fromJson(
      doc,
      testCase.protocolVersion,
    ) as unknown as Catalog<ComponentApi>;
    const sdk = SDK_FUNCTION_CATALOGS.get(parsed.id);
    if (!sdk) return parsed;
    return parsed.copyWith({functions: [...sdk.functions.values()]});
  });
}

/** Drops function-valued and undefined keys, which aren't JSON. */
function toJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === 'object') {
    const out: Json = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v !== 'function' && v !== undefined) out[k] = toJson(v);
    }
    return out;
  }
  return value;
}

/**
 * Checks `actual` against `expected`: `null` matches an absent or null value,
 * top-level component/theme expectation objects match only the keys `expected`
 * names (`partial = true`), nested objects require exact keys (`partial = false`),
 * and everything else compares as JSON.
 */
function assertMatches(actual: unknown, expected: unknown, where: string, partial = false): void {
  if (expected === null) {
    assert.ok(
      actual === undefined || actual === null,
      `${where}: expected null, got ${JSON.stringify(actual)}`,
    );
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${where}: expected an array, got ${JSON.stringify(actual)}`);
    assert.equal(actual.length, expected.length, `${where}: length`);
    expected.forEach((item, i) => assertMatches(actual[i], item, `${where}[${i}]`, false));
    return;
  }
  if (expected && typeof expected === 'object') {
    assert.ok(
      actual && typeof actual === 'object' && !Array.isArray(actual),
      `${where}: expected an object, got ${JSON.stringify(actual)}`,
    );
    const actualObj = actual as Json;
    const expectedObj = expected as Json;
    if (!partial) {
      for (const actualKey of Object.keys(actualObj)) {
        if (actualObj[actualKey] !== undefined) {
          assert.ok(
            Object.hasOwn(expectedObj, actualKey),
            `${where}: unexpected key '${actualKey}' in ${JSON.stringify(actualObj)}`,
          );
        }
      }
    }
    for (const [key, value] of Object.entries(expectedObj)) {
      assertMatches(actualObj[key], value, `${where}.${key}`, false);
    }
    return;
  }
  assert.deepEqual(actual, expected, where);
}

/** Runs one `url_policy_resolution` case. */
export async function runUrlPolicyResolutionCase(
  testCase: ResolutionCase,
  conformanceRoot: string,
): Promise<void> {
  const name = testCase.name;
  assertKnownKeys(testCase, KNOWN_KEYS.resolution, name);
  const openedUrls: string[] = [];
  const errors: A2uiErrorPayload[] = [];
  const warnings: A2uiErrorPayload[] = [];
  const processor = new MessageProcessor(loadCatalogs(testCase, conformanceRoot), undefined, {
    urlSecurityPolicy: buildPolicy(testCase.policy, name),
    reportErrorsOnly: true,
  });
  const hadWindow = 'window' in globalThis;
  const previousWindow = (globalThis as {window?: unknown}).window;
  processor.model.onSurfaceCreated.subscribe(surface => {
    surface.onError.subscribe(error => {
      errors.push(error);
    });
    surface.onWarning.subscribe(warning => {
      warnings.push(warning);
    });
  });
  const binders = new Map<
    string,
    {surface: SurfaceModel<ComponentApi>; binder: GenericBinder<Json>}
  >();
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  const surfaceFor = (componentId: string): SurfaceModel<ComponentApi> => {
    for (const surface of processor.model.surfacesMap.values()) {
      if (surface.componentsModel.get(componentId)) return surface;
    }
    throw new Error(`${name}: no surface has component '${componentId}'`);
  };
  const propsOf = (componentId: string): Json => {
    const surface = surfaceFor(componentId);
    const key = `${surface.id}:${componentId}`;
    let entry = binders.get(key);
    if (!entry || entry.surface !== surface) {
      entry?.binder.dispose();
      const model = surface.componentsModel.get(componentId)!;
      const api = model.catalog.components.get(model.type)!;
      const binder = new GenericBinder<Json>(
        new ComponentContext(surface, componentId),
        api.schema,
      );
      binder.subscribe(() => {});
      entry = {surface, binder};
      binders.set(key, entry);
    }
    return toJson(entry.binder.snapshot) as Json;
  };
  const matchesEvent = (
    actual: A2uiErrorPayload,
    expected: {code?: string; surfaceId?: string; message?: string},
  ): boolean => {
    if (expected.code !== undefined && actual.code !== expected.code) return false;
    if (expected.surfaceId !== undefined && actual.surfaceId !== expected.surfaceId) return false;
    if (
      expected.message !== undefined &&
      !new RegExp(expected.message).test(String(actual.message))
    ) {
      return false;
    }
    return true;
  };
  const assertUnorderedEvents = (
    actual: A2uiErrorPayload[],
    expected: Array<{code?: string; surfaceId?: string; message?: string}>,
    allowedKeys: Set<string>,
    where: string,
  ): void => {
    assert.equal(
      actual.length,
      expected.length,
      `${where}: expected ${expected.length}, got ${actual.length} (${JSON.stringify(actual.map(e => ({code: e.code, surfaceId: e.surfaceId, message: e.message})))})`,
    );
    expected.forEach((e, i) => {
      assertKnownKeys(e, allowedKeys, `${where}[${i}]`);
      assert.ok(
        Object.keys(e).length > 0,
        `${where}[${i}]: event matcher must specify at least one field`,
      );
    });
    const used = new Array<boolean>(actual.length).fill(false);
    const matchFrom = (idx: number): boolean => {
      if (idx === expected.length) return true;
      for (let j = 0; j < actual.length; j++) {
        if (!used[j] && matchesEvent(actual[j], expected[idx])) {
          used[j] = true;
          if (matchFrom(idx + 1)) return true;
          used[j] = false;
        }
      }
      return false;
    };
    assert.ok(
      matchFrom(0),
      `${where}: actual events ${JSON.stringify(actual.map(e => ({code: e.code, surfaceId: e.surfaceId, message: e.message})))} did not match expected ${JSON.stringify(expected)}`,
    );
  };
  const check = (expect: ResolutionExpect, where: string, afterAction: boolean) => {
    assertKnownKeys(expect, KNOWN_KEYS.expect, where);
    for (const [id, props] of Object.entries(expect.components ?? {})) {
      assertMatches(propsOf(id), props, `${where}.components.${id}`, true);
    }
    if (expect.theme !== undefined) {
      assert.ok(!afterAction, `${where}.theme: theme is only checked outside dispatchAction`);
      const surface = processor.model.getSurface('main');
      assert.ok(surface, `${where}.theme: no surface 'main'`);
      assertMatches(surface.theme, expect.theme, `${where}.theme`, true);
    }
    if (expect.warnings !== undefined) {
      assertUnorderedEvents(warnings, expect.warnings, KNOWN_KEYS.warning, `${where}.warnings`);
    }
    if (!afterAction) {
      assert.ok(
        expect.openedUrls === undefined && expect.errors === undefined,
        `${where}: openedUrls and errors are only checked after dispatchAction`,
      );
      assert.deepEqual(errors, [], `${where}.errors`);
      return;
    }
    assert.deepEqual(openedUrls, expect.openedUrls ?? [], `${where}.openedUrls`);
    const expectedErrors = expect.errors ?? [];
    assertUnorderedEvents(errors, expectedErrors, KNOWN_KEYS.error, `${where}.errors`);
  };

  try {
    (globalThis as {window?: unknown}).window = {
      open: (url: string) => {
        openedUrls.push(url);
        return null;
      },
    };
    processor.processMessages(testCase.messages as never);
    await flush();
    check(testCase.expect, `${name}.expect`, false);

    for (const [i, step] of (testCase.steps ?? []).entries()) {
      const where = `${name}.steps[${i}]`;
      assertKnownKeys(step, KNOWN_KEYS.resolutionStep, where);
      assert.ok(
        (step.messages === undefined) !== (step.dispatchAction === undefined),
        `${where}: a step has exactly one of messages and dispatchAction`,
      );
      openedUrls.length = 0;
      errors.length = 0;
      warnings.length = 0;
      if (step.messages) {
        processor.processMessages(step.messages as never);
        await flush();
        check(step.expect, `${where}.expect`, false);
        continue;
      }
      const dispatch = step.dispatchAction!;
      assertKnownKeys(dispatch, KNOWN_KEYS.dispatchAction, `${where}.dispatchAction`);
      const surface = processor.model.getSurface(dispatch.surfaceId);
      assert.ok(surface, `${where}: no surface '${dispatch.surfaceId}'`);
      const context = new ComponentContext(surface, dispatch.componentId);
      const action = context.componentModel.properties['action'];
      let resolved = context.dataContext.resolveAction(action, {
        userActivation: dispatch.userActivation ?? true,
      });
      if (resolved && typeof (resolved as Promise<unknown>).then === 'function') {
        resolved = await resolved;
      }
      if (resolved && typeof resolved === 'object' && 'event' in resolved) {
        await context.dispatchAction(resolved);
      }
      await flush();
      check(step.expect, `${where}.expect`, true);
    }
  } finally {
    if (hadWindow) {
      (globalThis as {window?: unknown}).window = previousWindow;
    } else {
      delete (globalThis as {window?: unknown}).window;
    }
    for (const entry of binders.values()) entry.binder.dispose();
    processor.dispose();
  }
}
