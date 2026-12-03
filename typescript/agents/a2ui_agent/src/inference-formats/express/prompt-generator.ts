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
 * Prompt generator for A2UI Express inference format.
 *
 * Compiles component catalog structures and logic helper catalogs into compact plain-text
 * signatures and instruction blocks.
 */

import {AgentToRendererMessage, CatalogApi, isAtLeastVersion} from '../../internal/web-core.js';
import {PromptGenerator} from '../../prompt/generator.js';
import {agentCallableFunctions} from '../../utils/agent-callable.js';
import {toWireProtocolVersion} from '../../utils/protocol-version.js';
import {buildSchemaHelpers, catalogsDefining, resolveExpressVersion} from './catalogs.js';
import {ExpressDecompiler, RawNumber} from './decompiler.js';
import {
  CatalogSchemaHelper,
  commonDefName,
  getEnvelopeValue,
  isObjectOrRefSchema,
} from './schema-helper.js';

const EVENT_RULE_V10 = `8. Action events: represent server-side actions using the Event helper, \`Event(name, context?, userMessage=...)\`:
   Event("save_deal", {rep: $/form/rep})
   Event("reply", userMessage="Replying now")
   Event("save_deal", {rep: $/form/rep}, userMessage=$/form/summary)
   The context map is optional. Pass \`userMessage=\` as a keyword argument (a string, \`$path\` binding, or function call) to set the message shown on the user's behalf when the event fires.`;

const EVENT_RULE_PRE_V10 = `8. Action events: represent server-side actions using the Event helper:
   Event("save_deal", {rep: $/form/rep})`;

const EXPRESS_RULES_PREFIX = `# A2UI Express DSL Output Contract

You must output the user interface using A2UI Express.

IMPORTANT: You MUST always surround the entire A2UI Express block with the literal sentinel tags \`<a2ui>\` and \`</a2ui>\` (always include both the opening and closing tags; do NOT wrap the tags in backticks or replace the opening tag with a markdown code fence such as \`\`\`a2ui).

The host compiler will compile your A2UI Express output into the correct JSON envelopes automatically.

## Grammar Rules

1. Component constructors can be assigned to variables or nested inline inside parent component arguments:
   header = ComponentA(prop1="val1")
   root = ComponentB([header, ComponentC("Click", action=Event("submit"))])

   Keyword arguments (\`param=value\`) and positional arguments with \`_\` placeholders are supported.

   Variable names MUST start with a letter or underscore, and only contain letters, digits, and underscores.

2. The interface tree must have a single entry point assigned to the reserved variable 'root'.

3. Primitives:
   - Strings: Quoted with \`"\` or \`"""\`. Support for \`\\n\`, \`\\t\`, \`\\\\\`, and \`\\"\` escapes.
     Raw Strings: Prefaced by \`r\` (e.g., \`r"..."\` or \`r"""..."""\`), with no escape processing.
     For code or long multi-line text, write a raw triple-quoted string inline as the argument. Nothing inside it is escaped, and it must never contain \`"""\` or end with \`"\` (use a standard \`"""..."""\` string with \`\\"\` and \`\\\\\` escapes instead):
     snippet = ComponentA(r"""if (ok) {
       log("saved\\n");
     }""")
   - Numbers: write as integers or decimals, e.g., 42
   - Booleans: write true or false
   - Null values: write null
   - Dates & Times: Values for date-time inputs (e.g. in DateTimeInput) must strictly use RFC 3339 format with a timezone offset (e.g. "2026-03-14T00:00:00Z").

4. Lists: represent as arrays, e.g., [child1, child2].

5. Maps: represent as key-value blocks, e.g., {title: "Overview", child: contentCol}. Map keys are always literal strings (dynamic variable resolution is not supported for keys).

6. Data bindings: prefix absolute paths in the data model with '$', e.g., $/user/firstName.
   Prefix relative list scopes with '$', e.g., $firstName.
   A lone '$' represents an empty relative path which resolves to the root of the current context (e.g. inside a template, representing the entire item itself).

7. Logic and validation: prefix client check rules with '?', e.g., ?required or ?regex("^[0-9]{5}$"). To specify a custom error message for validation failures, append it as an extra string argument, e.g. ?regex("^[0-9]{5}$", "Postal code must be 5 digits").`;

const EXPRESS_RULES_SUFFIX = `9. Nested functions: call client functions directly using catalog signatures, for example myFunction("value").

10. Data model population: Assign a value directly to an absolute data path (e.g. $/path/to/key = "value") to populate or initialize values inside the shared dataModel. The value can be a primitive, array, or map.

11. Dynamic list templates: If a component expects a template child list, represent it using the _template helper:
    _template($/path/to/list, itemTemplate)
    And define the template component variable on another line, utilizing relative path references prefixed with $:
    itemTemplate = Image($url)

12. To delete a user interface surface, output the standalone \`deleteSurface(surfaceId)\` command (no variable assignment):
    deleteSurface("dashboard-surface-1")

13. Static properties: Arguments annotated with '(static)' in the signatures below MUST be defined as literal values or arrays inline. You CANNOT use a dynamic data binding path (prefixed by $) for these arguments.

14. Required actions: Parameters named 'action' (or annotated in component signatures) are strictly required. You must pass a valid Event (e.g. Event("click")) or function call. If no specific action is described in the user request, you must provide a dummy click event like Event("click") instead of passing null or omitting the parameter.

15. Surface targeting: Output \`surface(surfaceId)\` to specify or target a user interface surface:
    surface("dashboard-surface-1")
    root = ComponentA(...)`;

export const EXPRESS_RULES = `${EXPRESS_RULES_PREFIX}\n\n${EVENT_RULE_V10}\n\n${EXPRESS_RULES_SUFFIX}`;

const EXPRESS_RULES_PRE_V10 = `${EXPRESS_RULES_PREFIX}\n\n${EVENT_RULE_PRE_V10}\n\n${EXPRESS_RULES_SUFFIX}`;

const COMMON_PROPERTIES_INTRO =
  'Properties shared across components (listed in component signatures below when supported; component-specific notes override these):';

interface ComponentSignatureEntry {
  readonly name: string;
  readonly description: string | undefined;
  readonly orderedArgs: string[];
  readonly propDetails: Array<readonly [propName: string, detail: string]>;
  readonly undocumentedProps: ReadonlySet<string>;
}

/**
 * Returns property details shared by a strict majority of components in a catalog.
 *
 * When a catalog has at least two components, any `(propName, detail)` pair emitted
 * by strictly more than half of the components is promoted to the Common Component
 * Properties section, unless another component declares `propName` without a detail
 * (which would otherwise falsely inherit the common note). Because each component
 * emits at most one detail per property name, at most one detail can reach strict
 * majority for any property name.
 */
function selectCommonComponentPropertyDetails(
  entries: readonly ComponentSignatureEntry[],
): Map<string, string> {
  const total = entries.length;
  if (total < 2) {
    return new Map();
  }
  const countsByProp = new Map<string, Map<string, number>>();
  const undocumentedProps = new Set<string>();
  for (const entry of entries) {
    for (const propName of entry.undocumentedProps) {
      undocumentedProps.add(propName);
    }
    for (const [propName, detail] of entry.propDetails) {
      let detailCounts = countsByProp.get(propName);
      if (!detailCounts) {
        detailCounts = new Map();
        countsByProp.set(propName, detailCounts);
      }
      detailCounts.set(detail, (detailCounts.get(detail) ?? 0) + 1);
    }
  }
  const promoted: Array<readonly [string, string]> = [];
  for (const [propName, detailCounts] of countsByProp) {
    if (undocumentedProps.has(propName)) {
      continue;
    }
    for (const [detail, count] of detailCounts) {
      if (count * 2 > total) {
        promoted.push([propName, detail]);
        break;
      }
    }
  }
  promoted.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return new Map(promoted);
}

/**
 * Rule 15's example line. `generateBaseRules` replaces its placeholder name with a
 * component the active catalogs define, as Python's `_ROOT_EXAMPLE_LINE` does.
 */
const ROOT_EXAMPLE_LINE = 'root = ComponentA(...)';

/**
 * Picks the component that rule 15's `root = ...(...)` example names.
 *
 * The name is read from the catalogs, so the example never shows a component the model
 * can't use. It is the first component that holds a single child reference, as a container
 * such as a card does, or else the first component.
 *
 * @return The component name, or undefined if the catalogs define no component.
 */
function exampleRootComponent(catalogs: readonly CatalogApi[]): string | undefined {
  for (const catalog of catalogs) {
    for (const name of catalog.components.keys()) {
      const refs = Object.hasOwn(catalog.componentRefMap, name)
        ? catalog.componentRefMap[name]
        : undefined;
      if (refs !== undefined && refs.singleRefs.size > 0) {
        return name;
      }
    }
  }
  for (const catalog of catalogs) {
    for (const name of catalog.components.keys()) {
      return name;
    }
  }
  return undefined;
}

function renumberRules(text: string): string {
  let ruleIndex = 0;
  return text.replace(
    /(?<=\n\n)(\d+\. )([^\n]*(?:\n(?!\n)[^\n]*)*)/g,
    (_match, oldPrefix: string, body: string) => {
      ruleIndex += 1;
      const newPrefix = `${ruleIndex}. `;
      const adjustedBody =
        oldPrefix.length === newPrefix.length
          ? body
          : body.replace(
              new RegExp(`\\n {${oldPrefix.length}}`, 'g'),
              '\n' + ' '.repeat(newPrefix.length),
            );
      return `${newPrefix}${adjustedBody}`;
    },
  );
}

/** The message types a fenced JSON example may contain to be rewritten as Express. */
const TRANSLATABLE_MESSAGE_TYPES = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
  'callFunction',
  'callRendererFunction',
] as const;

/**
 * Returns whether a parsed JSON value is a message the decompiler can translate.
 *
 * @param msg One element of a fenced JSON example.
 */
function isTranslatableMessage(msg: unknown): boolean {
  return (
    !!msg &&
    typeof msg === 'object' &&
    TRANSLATABLE_MESSAGE_TYPES.some(type => type in (msg as Record<string, unknown>))
  );
}

function getSchemaEnum(
  propSchema: unknown,
  helper?: CatalogSchemaHelper,
  visited: Set<unknown> = new Set(),
): string[] | undefined {
  if (!propSchema || typeof propSchema !== 'object' || visited.has(propSchema)) {
    return undefined;
  }
  visited.add(propSchema);
  const s = helper?.dereferenceLocalSchema(propSchema) ?? (propSchema as Record<string, unknown>);
  if (Array.isArray(s.enum)) {
    return s.enum as string[];
  }
  for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
    const list = s[key];
    if (Array.isArray(list)) {
      for (const sub of list) {
        const val = getSchemaEnum(sub, helper, visited);
        if (val) {
          return val;
        }
      }
    }
  }
  return undefined;
}

/**
 * Returns whether an object schema is an A2UI protocol wire envelope
 * (`DataBinding`, `FunctionCall`, `ChildList` template, or `Action` branch)
 * rather than a user-defined map property.
 */
function isProtocolWireEnvelope(
  s: Record<string, unknown>,
  helper: CatalogSchemaHelper,
  visited: Set<unknown> = new Set(),
): boolean {
  if (typeof s.$ref === 'string' && commonDefName(s.$ref) !== undefined) {
    return true;
  }
  if (visited.has(s)) {
    return false;
  }
  visited.add(s);
  try {
    if (
      Array.isArray(s.allOf) &&
      s.allOf.some(sub => {
        if (!sub || typeof sub !== 'object' || Array.isArray(sub) || visited.has(sub)) {
          return false;
        }
        const resolved = helper.dereferenceLocalSchema(sub) ?? (sub as Record<string, unknown>);
        const dereferenced = resolved !== sub;
        if (dereferenced) {
          visited.add(sub);
        }
        try {
          return isProtocolWireEnvelope(resolved, helper, visited);
        } finally {
          if (dereferenced) {
            visited.delete(sub);
          }
        }
      })
    ) {
      return true;
    }
    const props =
      s.properties && typeof s.properties === 'object'
        ? (s.properties as Record<string, unknown>)
        : undefined;
    const reqs = Array.isArray(s.required) ? s.required : undefined;
    if (!props || !reqs) {
      return false;
    }
    const keys = Object.keys(props);
    if (keys.length === 1) {
      const k = keys[0];
      if (k === helper.keys.path && reqs.includes(k)) {
        return true;
      }
      if ((k === 'event' || k === 'functionCall') && reqs.includes(k)) {
        return isObjectOrRefSchema(props[k]);
      }
      return false;
    }
    if (helper.keys.call === '@call') {
      if ('@call' in props && reqs.includes('@call')) {
        return true;
      }
    } else if (
      'call' in props &&
      ('args' in props || 'returnType' in props) &&
      reqs.includes('call')
    ) {
      return true;
    }
    return (
      keys.length === 2 &&
      'componentId' in props &&
      'path' in props &&
      reqs.includes('componentId') &&
      reqs.includes('path')
    );
  } finally {
    visited.delete(s);
  }
}

function applyDefaultCatalogToCalls(val: unknown, defaultCatalogId: string): unknown {
  if (val instanceof RawNumber || !val || typeof val !== 'object') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map(item => applyDefaultCatalogToCalls(item, defaultCatalogId));
  }
  const obj = val as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    copy[k] = applyDefaultCatalogToCalls(v, defaultCatalogId);
  }
  const callName =
    typeof copy['@call'] === 'string'
      ? copy['@call']
      : typeof copy.call === 'string'
        ? copy.call
        : undefined;
  // A system function, such as `@index`, belongs to no catalog.
  const isCatalogCall = callName !== undefined && !callName.startsWith('@');
  if (isCatalogCall && !copy.catalogId) {
    copy.catalogId = defaultCatalogId;
  }
  return copy;
}

function applyDefaultCatalogToComponent(
  comp: unknown,
  defaultCatalogId: string,
  atLeastV10: boolean,
  helper?: CatalogSchemaHelper,
): unknown {
  const transformed = applyDefaultCatalogToCalls(comp, defaultCatalogId);
  if (!transformed || typeof transformed !== 'object' || Array.isArray(transformed)) {
    return transformed;
  }
  const copy = transformed as Record<string, unknown>;
  const compName = typeof copy.component === 'string' ? copy.component : undefined;
  if (!compName) {
    return copy;
  }
  const customProps = helper?.getCustomEnvelopeProperties(compName);
  if (getEnvelopeValue(copy, 'catalogId', atLeastV10, customProps) === undefined) {
    copy[atLeastV10 ? '@catalogId' : 'catalogId'] = defaultCatalogId;
  }
  return copy;
}

/**
 * Stamps a default `catalogId` on example messages that belong to a catalog but omit it.
 */
function withDefaultCatalog(
  messages: AgentToRendererMessage[],
  defaultCatalogId?: string,
  atLeastV10 = true,
  helper?: CatalogSchemaHelper,
): AgentToRendererMessage[] {
  if (!defaultCatalogId) {
    return messages;
  }
  const createdSurfaces = new Set<string>();
  return messages.map(rawMsg => {
    if (!rawMsg || typeof rawMsg !== 'object') {
      return rawMsg;
    }
    const copy: Record<string, unknown> = {...rawMsg};

    if (copy.createSurface && typeof copy.createSurface === 'object') {
      const cs = copy.createSurface as Record<string, unknown>;
      const sid =
        typeof cs.surfaceId === 'string' && cs.surfaceId ? cs.surfaceId : 'default_surface';
      createdSurfaces.add(sid);
      if (!cs.catalogId) {
        copy.createSurface = {...cs, catalogId: defaultCatalogId};
      }
    } else if (copy.deleteSurface && typeof copy.deleteSurface === 'object') {
      const ds = copy.deleteSurface as Record<string, unknown>;
      const sid =
        typeof ds.surfaceId === 'string' && ds.surfaceId ? ds.surfaceId : 'default_surface';
      createdSurfaces.delete(sid);
    } else if (copy.updateComponents && typeof copy.updateComponents === 'object') {
      const uc = copy.updateComponents as Record<string, unknown>;
      const sid =
        typeof uc.surfaceId === 'string' && uc.surfaceId ? uc.surfaceId : 'default_surface';
      if (!createdSurfaces.has(sid) && Array.isArray(uc.components)) {
        copy.updateComponents = {
          ...uc,
          components: uc.components.map(comp =>
            applyDefaultCatalogToComponent(comp, defaultCatalogId, atLeastV10, helper),
          ),
        };
      }
    } else if (copy.callRendererFunction && typeof copy.callRendererFunction === 'object') {
      const crf = copy.callRendererFunction as Record<string, unknown>;
      if (crf.callFunction && typeof crf.callFunction === 'object') {
        const cf = crf.callFunction as Record<string, unknown>;
        if (!cf.catalogId) {
          copy.callRendererFunction = {
            ...crf,
            callFunction: {...cf, catalogId: defaultCatalogId},
          };
        }
      }
    } else if (copy.callFunction && typeof copy.callFunction === 'object') {
      const cf = copy.callFunction as Record<string, unknown>;
      if (!cf.catalogId) {
        copy.callFunction = {...cf, catalogId: defaultCatalogId};
      }
    }

    return copy as unknown as AgentToRendererMessage;
  });
}

export class ExpressPromptGenerator extends PromptGenerator {
  private readonly examples?: Record<
    string,
    AgentToRendererMessage[] | AgentToRendererMessage[][] | string
  >;
  private readonly version: string;
  private readonly helpers: Map<string, CatalogSchemaHelper>;

  /**
   * @param catalogs Active catalogs to render instructions for.
   * @param examples Few-shot examples keyed by catalog id.
   * @param allowedMessages Optional allowlist of message names (`createSurface`,
   *     `updateComponents`, `updateDataModel`, `deleteSurface`). The base rules drop the
   *     instructions for messages outside it.
   * @param version Optional wire protocol version override.
   */
  constructor(
    catalogs: CatalogApi[],
    examples?: Record<string, AgentToRendererMessage[] | AgentToRendererMessage[][] | string>,
    private readonly allowedMessages?: readonly string[],
    version?: string,
  ) {
    super(catalogs);
    this.version = resolveExpressVersion(this.catalogs, version);
    this.examples = examples;
    this.helpers = buildSchemaHelpers(this.catalogs, this.version);
  }

  private getHelper(catalog: CatalogApi): CatalogSchemaHelper {
    let helper = this.helpers.get(catalog.id);
    if (!helper) {
      const version = toWireProtocolVersion(catalog.protocolVersion);
      helper = new CatalogSchemaHelper(catalog, version);
      this.helpers.set(catalog.id, helper);
    }
    return helper;
  }

  private multiCatalogRules(): string {
    const catalogIds = [...this.helpers.keys()];
    const exampleId = catalogIds[catalogIds.length - 1];
    const listing = catalogIds.map(catId => `- \`${catId}\``).join('\n');
    const lines = [
      '',
      '## Multiple Catalogs',
      '',
      'Several component catalogs are active. Each is identified by its catalog ID, and the signatures below are grouped by catalog:',
      listing,
      '',
      '16. A surface has no catalog of its own: do not name a catalog on a `surface` line. Each component and function call, including checks, actions, nested function calls and inline child components, is found by its name in whichever catalog defines it.',
      '',
      '17. When several catalogs define the same component or function name, you MUST say which one you mean: add a `catalogId` keyword argument to the component or function call, or a `{catalogId: ...}` argument to a check. Do not add `catalogId` to any other name:',
      `    widget = ComponentName(..., catalogId="${exampleId}")`,
      `    action = functionName(..., catalogId="${exampleId}")`,
      `    ?checkName(..., {catalogId: "${exampleId}"})`,
    ];

    const sharedLines: string[] = [];
    const kinds: ReadonlyArray<['component' | 'function', string]> = [
      ['component', 'Component'],
      ['function', 'Function'],
    ];
    for (const [kind, label] of kinds) {
      const names = new Set<string>();
      for (const helper of this.helpers.values()) {
        const map = kind === 'component' ? helper.components : helper.functions;
        for (const name of map.keys()) {
          names.add(name);
        }
      }
      for (const name of [...names].sort()) {
        const defining = catalogsDefining(this.helpers, kind, name);
        if (defining.length > 1) {
          const ids = defining.map(catId => `\`${catId}\``).join(', ');
          sharedLines.push(`- ${label} \`${name}\`: ${ids}`);
        }
      }
    }

    if (sharedLines.length > 0) {
      lines.push(
        '',
        'These names are defined in several catalogs and need a `catalogId`:',
        ...sharedLines,
      );
    }
    return lines.join('\n');
  }

  /**
   * Returns the core syntax contract and grammar rules for A2UI Express.
   *
   * Matches `EXPRESS_RULES` (and express_base_rules.txt) when no allowlist of message
   * types was given, except that rule 15's `root = ...(...)` example names a component of
   * the active catalogs. Otherwise, also filters out envelope-specific instructions.
   */
  generateBaseRules(): string {
    const allowedMessages = this.allowedMessages;
    let rules = isAtLeastVersion(this.version, '1.0') ? EXPRESS_RULES : EXPRESS_RULES_PRE_V10;
    let wantsComponentsOrData = true;
    let wantsComponents = true;
    const callableFns = isAtLeastVersion(this.version, '1.0')
      ? agentCallableFunctions(this.catalogs)
      : [];
    const callRendererAllowed =
      !allowedMessages ||
      allowedMessages.includes('callRendererFunction') ||
      allowedMessages.includes('CallRendererFunctionMessage');

    if (allowedMessages) {
      // Filter rule 12 if deleteSurface is disallowed
      if (
        !allowedMessages.includes('deleteSurface') &&
        !allowedMessages.includes('DeleteSurfaceMessage')
      ) {
        rules = rules.replace(
          /\n\n12\. To delete a user interface surface, output the standalone `deleteSurface\(surfaceId\)` command \(no variable assignment\):\n {4}deleteSurface\("dashboard-surface-1"\)/,
          '',
        );
      }

      // Filter rule 10 if updateDataModel is disallowed
      if (
        !allowedMessages.includes('updateDataModel') &&
        !allowedMessages.includes('UpdateDataModelMessage')
      ) {
        rules = rules.replace(
          /\n\n10\. Data model population: Assign a value directly to an absolute data path \(e\.g\. \$\/path\/to\/key = "value"\) to populate or initialize values inside the shared dataModel\. The value can be a primitive, array, or map\./,
          '',
        );
      }

      // Rule 15 teaches `surface(...)`, which component and data statements both need to
      // target a surface. Its `root = ...` line applies only to components, and the rule
      // goes when neither kind of statement is allowed.
      const writesComponents =
        allowedMessages.includes('createSurface') ||
        allowedMessages.includes('CreateSurfaceMessage') ||
        allowedMessages.includes('updateComponents') ||
        allowedMessages.includes('UpdateComponentsMessage');
      const writesData =
        allowedMessages.includes('updateDataModel') ||
        allowedMessages.includes('UpdateDataModelMessage');
      wantsComponentsOrData = writesComponents || writesData;
      wantsComponents = writesComponents;
      if (!writesComponents) {
        rules = rules.replace(/\n {4}root = ComponentA\(\.\.\.\)$/, '');
        if (!writesData) {
          rules = rules.replace(
            /\n\n15\. Surface targeting: Output `surface\(surfaceId\)` to specify or target a user interface surface:\n {4}surface\("dashboard-surface-1"\)$/,
            '',
          );
        }
      }
    }

    const hasCallableRule = callRendererAllowed && callableFns.length > 0;
    if (hasCallableRule) {
      const formatted = callableFns.map(name => `\`${name}\``).join(', ');
      const callRule =
        'To have the renderer run a function right away, output the call as a standalone command (no variable assignment):\n' +
        `    ${callableFns[0]}(...)\n` +
        `    Only these functions can be called this way: ${formatted}.`;
      rules = rules.replace(
        /\n\n13\. Static properties:/,
        `\n\n13. ${callRule}\n\n14. Static properties:`,
      );
    }

    const rootComponent = exampleRootComponent(this.catalogs);
    if (rootComponent !== undefined) {
      rules = rules.replace(ROOT_EXAMPLE_LINE, `root = ${rootComponent}(...)`);
    }

    const hasMultiCatalogRules = this.catalogs.length > 1 && wantsComponentsOrData;
    const lines = [rules];
    if (hasMultiCatalogRules) {
      lines.push(this.multiCatalogRules());
    }
    let combined = lines.join('\n');
    if (allowedMessages !== undefined || hasCallableRule || hasMultiCatalogRules) {
      combined = renumberRules(combined);
    }
    if (wantsComponents) {
      const systemFunctions = this.generateSystemFunctionSignatures();
      if (systemFunctions) {
        combined += `\n\n${systemFunctions}`;
      }
    }
    return combined;
  }

  /**
   * Lists the system functions of the target version, such as `@index`.
   *
   * System functions are defined by the protocol rather than a catalog, so they are
   * listed once, in the same signature format as catalog functions, and only for a
   * version that defines them.
   *
   * @return The section, or an empty string if the version defines none.
   */
  private generateSystemFunctionSignatures(): string {
    const helper = this.catalogs.length > 0 ? this.getHelper(this.catalogs[0]) : undefined;
    if (!helper || helper.systemFunctions.size === 0) {
      return '';
    }
    const sigs = this.formatFunctionSignatures(
      helper,
      Array.from(helper.systemFunctions.keys()).sort(),
    );
    return (
      '## System Functions\n\nThese functions are defined by the A2UI protocol, not by a' +
      ' catalog. Call them by their `@` name, like any function, and never add a' +
      ` \`catalogId\` to them:\n${sigs}`
    );
  }

  protected renderCatalogInstructions(catalog: CatalogApi): string {
    const helper = this.getHelper(catalog);
    const hasCustomSignatures =
      this.generateComponentSignatures !==
      ExpressPromptGenerator.prototype.generateComponentSignatures;
    const {commonDetails, signatures: compSigs} = hasCustomSignatures
      ? {commonDetails: [] as string[], signatures: this.generateComponentSignatures(helper)}
      : this.buildComponentSignatures(helper, true);
    const funcSigs = this.generateFunctionSignatures(helper);

    const rawInstructions =
      catalog.instructions || (helper.catalog.instructions as string | undefined) || '';
    let catalogInstructions = rawInstructions;
    if (catalogInstructions) {
      const pattern = /```json\s*\n([\s\S]*?)\n```/g;
      catalogInstructions = catalogInstructions.replace(pattern, (match, jsonContent) =>
        this.replaceJsonBlockInInstructions(match, jsonContent, catalog),
      );
    }

    const catalogInstructionsBlock = catalogInstructions
      ? `\n\n## Catalog Instructions\n\n${catalogInstructions}`
      : '';

    let header = '';
    if (this.catalogs.length > 1) {
      header = `# Catalog: ${catalog.id}\n\n`;
    }

    const commonPropsBlock =
      commonDetails.length > 0
        ? `## Common Component Properties\n\n${COMMON_PROPERTIES_INTRO}\n${commonDetails.join('\n')}\n\n`
        : '';

    return (
      header +
      commonPropsBlock +
      '## Positional Component Signatures\n\n' +
      'Use these exact positional signatures to instantiate components. Do not output property keys:\n' +
      compSigs +
      '\n\n## Positional Function Signatures\n\n' +
      'Use these exact positional signatures to instantiate check rules or logic functions:\n' +
      funcSigs +
      catalogInstructionsBlock
    );
  }

  private replaceJsonBlockInInstructions(
    match: string,
    jsonContent: string,
    catalog: CatalogApi,
  ): string {
    try {
      // Python's json.loads keeps `1500.00` as the float 1500.0, which the decompiler
      // writes as `1500.0`. JS numbers lose that distinction, so integral values written
      // with a decimal point are wrapped in RawNumber. This relies on the reviver's
      // `context.source` argument (JSON.parse source text access, Node 21+); on older
      // runtimes `context` is undefined and such values decompile as integers.
      const reviver = (_key: string, value: unknown, context?: {source?: string}): unknown => {
        if (typeof value === 'number' && context?.source && context.source.includes('.')) {
          if (Number.isInteger(value)) {
            return new RawNumber(`${value}.0`);
          }
        }
        return value;
      };
      const parsed = (
        JSON.parse as (
          text: string,
          reviver?: (_key: string, value: unknown, context?: {source?: string}) => unknown,
        ) => unknown
      )(jsonContent.trim(), reviver);
      const messages: unknown[] = Array.isArray(parsed)
        ? parsed
        : typeof parsed === 'object' && parsed !== null
          ? [parsed]
          : [];
      if (messages.length === 0) {
        return match;
      }
      if (!messages.every(isTranslatableMessage)) {
        return match;
      }

      const fullDsl = this.decompileMessages(messages as AgentToRendererMessage[], catalog);
      return `\`\`\`\n${fullDsl}\n\`\`\``;
    } catch {
      // Mirrors prompt_generator.py:446 (except Exception:)
      return match;
    }
  }

  private formatSignatureEntry(
    name: string,
    orderedArgs: string[],
    description: string | undefined,
    propDetails: string[],
  ): string {
    let sig = `• ${name}(${orderedArgs.join(', ')})`;
    if (description) {
      const descIndented = description.replaceAll('\n', '\n    ');
      sig += `\n  - Description: ${descIndented}`;
    }
    if (propDetails.length > 0) {
      sig += '\n' + propDetails.join('\n');
    }
    return sig;
  }

  private formatComponentArgLabel(
    propName: string,
    isRequired: boolean,
    pSchema: Record<string, unknown> | undefined,
    helper: CatalogSchemaHelper,
  ): string {
    let argLabel = `${propName}${isRequired ? '' : '?'}`;
    const ref =
      pSchema && typeof pSchema === 'object' && typeof pSchema.$ref === 'string'
        ? pSchema.$ref
        : undefined;
    if (ref && commonDefName(ref) === 'ComponentId') {
      argLabel += ' (component ID)';
    } else if (!helper.admitsPath(pSchema)) {
      argLabel += ' (static)';
    }
    return argLabel;
  }

  private formatSubKeyLines(
    properties: Record<string, unknown>,
    helper: CatalogSchemaHelper,
  ): string {
    return Object.entries(properties)
      .map(([subK, subV]) => {
        const resolvedSub = helper.dereferenceLocalSchema(subV);
        const desc =
          resolvedSub && typeof resolvedSub.description === 'string' ? resolvedSub.description : '';
        return `    * ${subK}${desc ? ` - ${desc}` : ''}`;
      })
      .join('\n');
  }

  private resolveObjectProperties(
    schema: unknown,
    helper: CatalogSchemaHelper,
    visited: Set<unknown> = new Set(),
  ): Record<string, unknown> | undefined {
    if (!schema || typeof schema !== 'object' || visited.has(schema)) {
      return undefined;
    }
    visited.add(schema);
    try {
      const s = helper.dereferenceLocalSchema(schema);
      if (!s || isProtocolWireEnvelope(s, helper)) {
        return undefined;
      }
      if (Array.isArray(s.allOf)) {
        const mergedProps: Record<string, unknown> = {};
        for (const sub of s.allOf) {
          const subProps = this.resolveObjectProperties(sub, helper, visited);
          if (subProps) {
            Object.assign(mergedProps, subProps);
          }
        }
        if (s.properties && typeof s.properties === 'object') {
          Object.assign(mergedProps, s.properties as Record<string, unknown>);
        }
        if (Object.keys(mergedProps).length > 0) {
          return mergedProps;
        }
      }
      if (
        (s.type === 'object' || s.type === undefined) &&
        s.properties &&
        typeof s.properties === 'object' &&
        Object.keys(s.properties as Record<string, unknown>).length > 0
      ) {
        return s.properties as Record<string, unknown>;
      }
      for (const key of ['oneOf', 'anyOf'] as const) {
        const list = s[key];
        if (Array.isArray(list)) {
          for (const sub of list) {
            const props = this.resolveObjectProperties(sub, helper, visited);
            if (props) {
              return props;
            }
          }
        }
      }
      return undefined;
    } finally {
      visited.delete(schema);
    }
  }

  private resolveStructuredProperty(
    schema: unknown,
    helper: CatalogSchemaHelper,
    visited: Set<unknown> = new Set(),
  ):
    | {kind: 'object'; properties: Record<string, unknown>}
    | {kind: 'array'; properties: Record<string, unknown>}
    | undefined {
    if (!schema || typeof schema !== 'object' || visited.has(schema)) {
      return undefined;
    }
    const s = helper.dereferenceLocalSchema(schema);
    if (!s || isProtocolWireEnvelope(s, helper)) {
      return undefined;
    }
    if (Array.isArray(s.allOf)) {
      const objProps = this.resolveObjectProperties(schema, helper);
      if (objProps) {
        return {kind: 'object', properties: objProps};
      }
    }
    visited.add(schema);
    try {
      if (
        (s.type === 'object' || s.type === undefined) &&
        s.properties &&
        typeof s.properties === 'object' &&
        Object.keys(s.properties as Record<string, unknown>).length > 0
      ) {
        return {kind: 'object', properties: s.properties as Record<string, unknown>};
      }
      if (s.type === 'array' && s.items && typeof s.items === 'object') {
        const itemProps = this.resolveObjectProperties(s.items, helper);
        if (itemProps) {
          return {kind: 'array', properties: itemProps};
        }
      }
      for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
        const list = s[key];
        if (Array.isArray(list)) {
          for (const sub of list) {
            const resolved = this.resolveStructuredProperty(sub, helper, visited);
            if (resolved) {
              return resolved;
            }
          }
        }
      }
      return undefined;
    } finally {
      visited.delete(schema);
    }
  }

  private formatComponentPropertyDetail(
    propName: string,
    pSchema: Record<string, unknown> | undefined,
    helper: CatalogSchemaHelper,
  ): string | undefined {
    if (!pSchema || typeof pSchema !== 'object') {
      return undefined;
    }

    const pDesc = typeof pSchema.description === 'string' ? pSchema.description : undefined;
    const enumVals = getSchemaEnum(pSchema, helper);
    const lineParts: string[] = [];
    if (pDesc) {
      lineParts.push(pDesc);
    }
    if (enumVals) {
      lineParts.push(`Must be one of: ${enumVals.map(v => `'${v}'`).join(', ')}`);
    }

    let detail = lineParts.length > 0 ? `  - ${propName}: ${lineParts.join(' ')}` : undefined;

    if (!enumVals) {
      const structured = this.resolveStructuredProperty(pSchema, helper);
      if (structured?.kind === 'object') {
        const subKeys = this.formatSubKeyLines(structured.properties, helper);
        detail = detail
          ? `${detail}\n    Map keys:\n${subKeys}`
          : `  - ${propName}: Map with keys:\n${subKeys}`;
      } else if (structured?.kind === 'array') {
        const subKeys = this.formatSubKeyLines(structured.properties, helper);
        detail = detail
          ? `${detail}\n    List of maps keys:\n${subKeys}`
          : `  - ${propName}: List of maps with keys:\n${subKeys}`;
      }
    }

    return detail;
  }

  private buildComponentSignatures(
    helper: CatalogSchemaHelper,
    deduplicateCommon: boolean,
  ): {commonDetails: string[]; signatures: string} {
    const compNames = Array.from(helper.components.keys()).sort();
    const entries: ComponentSignatureEntry[] = compNames.map(name => {
      const props = helper.getComponentProperties(name);
      const reqs = helper.getComponentRequired(name);
      const orderedArgs: string[] = [];
      const propDetails: Array<readonly [propName: string, detail: string]> = [];
      const undocumentedProps = new Set<string>();

      for (const p of props) {
        const pSchema = helper.getPropertySchema(name, p);
        orderedArgs.push(this.formatComponentArgLabel(p, reqs.includes(p), pSchema, helper));
        const detail = this.formatComponentPropertyDetail(p, pSchema, helper);
        if (detail) {
          propDetails.push([p, detail]);
        } else {
          undocumentedProps.add(p);
        }
      }

      return {
        name,
        description: helper.getComponentDescription(name),
        orderedArgs,
        propDetails,
        undocumentedProps,
      };
    });

    const commonMap = deduplicateCommon
      ? selectCommonComponentPropertyDetails(entries)
      : new Map<string, string>();
    const signatures = entries
      .map(entry => {
        const keptDetails = entry.propDetails
          .filter(([propName, detail]) => commonMap.get(propName) !== detail)
          .map(([, detail]) => detail);
        return this.formatSignatureEntry(
          entry.name,
          entry.orderedArgs,
          entry.description,
          keptDetails,
        );
      })
      .join('\n');

    return {
      commonDetails: Array.from(commonMap.values()),
      signatures,
    };
  }

  generateComponentSignatures(helper: CatalogSchemaHelper): string {
    return this.buildComponentSignatures(helper, false).signatures;
  }

  generateFunctionSignatures(helper: CatalogSchemaHelper): string {
    return this.formatFunctionSignatures(helper, Array.from(helper.functions.keys()).sort());
  }

  /** Writes one signature, with its descriptions, for each named function. */
  private formatFunctionSignatures(helper: CatalogSchemaHelper, fnNames: string[]): string {
    return fnNames
      .map(name => {
        const props = helper.getFunctionProperties(name);
        const reqs = helper.getFunctionRequired(name);
        const orderedArgs: string[] = [];
        const propDetails: string[] = [];

        for (const p of props) {
          orderedArgs.push(`${p}${reqs.includes(p) ? '' : '?'}`);
          const pSchema = helper.getFunctionPropertySchema(name, p);
          const pDesc =
            pSchema && typeof pSchema.description === 'string' ? pSchema.description : undefined;
          if (pDesc) {
            propDetails.push(`  - ${p}: ${pDesc}`);
          }
        }

        return this.formatSignatureEntry(
          name,
          orderedArgs,
          helper.getFunctionDescription(name),
          propDetails,
        );
      })
      .join('\n');
  }

  transformExamples(rawExamplesMarkdown: string, catalog?: CatalogApi): string {
    const pattern = /```json\s*\n([\s\S]*?)\n```/g;
    return rawExamplesMarkdown.replace(pattern, (match, jsonContent) =>
      this.replaceJsonBlock(match, jsonContent, catalog),
    );
  }

  private replaceJsonBlock(match: string, jsonContent: string, catalog?: CatalogApi): string {
    try {
      const parsed = JSON.parse(jsonContent.trim());
      const messages: unknown[] = Array.isArray(parsed)
        ? parsed
        : typeof parsed === 'object' && parsed !== null
          ? [parsed]
          : [];
      if (messages.length === 0) {
        return match;
      }
      if (!messages.every(isTranslatableMessage)) {
        return match;
      }

      return this.decompileMessages(messages as AgentToRendererMessage[], catalog);
    } catch {
      // Mirrors prompt_generator.py:477 (except Exception:)
      return match;
    }
  }

  /**
   * Decompiles a list of messages into one sentinel-wrapped Express block.
   *
   * The list goes to the decompiler as a whole so that messages for the same surface
   * (e.g. `createSurface` followed by `updateComponents`) merge under a single
   * `surface(...)` header. Decompiling them one at a time would emit an empty
   * `surface(...)` scope per message, which fails to compile.
   *
   * @param messages The messages of one example.
   * @param catalog Optional catalog the example belongs to, used as the default catalog.
   */
  private decompileMessages(messages: AgentToRendererMessage[], catalog?: CatalogApi): string {
    const decompiler = new ExpressDecompiler(this.catalogs, this.version);
    const helper = catalog ? this.getHelper(catalog) : undefined;
    const normalized = withDefaultCatalog(messages, catalog?.id, this.version === '1.0', helper);
    return decompiler.wrap([
      {type: 'a2ui', a2uiRaw: decompiler.decompile(normalized), isFinal: true},
    ]);
  }

  protected renderExamples(catalog: CatalogApi): string {
    if (!this.examples || !this.examples[catalog.id]) {
      return '';
    }

    const exampleMessages = this.examples[catalog.id];
    if (typeof exampleMessages === 'string') {
      return this.transformExamples(exampleMessages, catalog);
    }

    if (Array.isArray(exampleMessages) && exampleMessages.length > 0) {
      if (Array.isArray(exampleMessages[0])) {
        const decompiler = new ExpressDecompiler(this.catalogs, this.version);
        const helper = this.getHelper(catalog);
        const blocks: string[] = [];
        for (const turn of exampleMessages as AgentToRendererMessage[][]) {
          const dsl = decompiler.decompile(
            withDefaultCatalog(turn, catalog.id, this.version === '1.0', helper),
          );
          if (dsl) {
            blocks.push(decompiler.wrap([{type: 'a2ui', a2uiRaw: dsl, isFinal: true}]));
          }
        }
        return blocks.join('\n\n');
      }
      return this.decompileMessages(exampleMessages as AgentToRendererMessage[], catalog);
    }

    return '';
  }
}
