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
 * Decision-model prose-to-surface upgrader with fail-closed typed field extraction and grounding.
 */

import {
  A2uiError,
  type AgentToRendererMessage,
  type CatalogApi,
  ExpressCompiler,
  RendererState,
} from '@a2ui/agent';

import {type SurfaceTemplate} from '../binder/binder.js';
import {
  isPlainObject,
  renderSingleSurfaceExpress,
  requireV10Catalogs,
  validateUnitInterval,
} from '../internal.js';
import {
  DecisionBatch,
  type DecisionModel,
  DecisionQuestion,
  ExpressSurfaceSpec,
  QuestionKind,
} from '../models.js';
import {invokeDecisionModel} from '../runtime.js';

export const DEFAULT_GATE_THRESHOLD = 0.5;
export const DEFAULT_MIN_TEMPLATE_CONFIDENCE = 0.6;

const FLAT_POINTER_RE = /^\/[^/]+$/;
const NUMBER_TOKEN_RE = /-?\d[\d,]*(?:\.\d+)?/g;

export const FieldType = {
  TEXT: 'text',
  NUMBER: 'number',
  DATE: 'date',
  TIME: 'time',
  DATETIME: 'datetime',
  DURATION: 'duration',
  BOOLEAN: 'boolean',
  LIST_TEXT: 'list_text',
  LIST_DATE: 'list_date',
} as const;

export type FieldType = (typeof FieldType)[keyof typeof FieldType];

export class TypedFieldSpec {
  readonly path: string;
  readonly fieldType: FieldType;
  readonly description: string;
  readonly required: boolean;

  constructor(init: {path: string; fieldType: FieldType; description: string; required?: boolean}) {
    if (!FLAT_POINTER_RE.test(init.path)) {
      throw new RangeError(
        `TypedFieldSpec.path must be a single-segment JSON Pointer (e.g. '/field'), got '${init.path}'.`,
      );
    }
    if (!init.description.trim()) {
      throw new RangeError(`TypedFieldSpec '${init.path}' requires a non-empty description.`);
    }
    this.path = init.path;
    this.fieldType = init.fieldType;
    this.description = init.description;
    this.required = init.required ?? true;
    Object.freeze(this);
  }

  get key(): string {
    return this.path.slice(1).replace(/~1/g, '/').replace(/~0/g, '~');
  }
}

export class ProseTemplateSpec {
  readonly id: string;
  readonly description: string;
  readonly surface: ExpressSurfaceSpec | SurfaceTemplate;
  readonly fields: readonly TypedFieldSpec[];

  constructor(init: {
    id: string;
    description: string;
    surface: ExpressSurfaceSpec | SurfaceTemplate;
    fields: readonly TypedFieldSpec[];
  }) {
    if (typeof init.id !== 'string' || !init.id.trim()) {
      throw new RangeError('ProseTemplateSpec.id must be non-empty.');
    }
    if (init.id.trim() === 'none') {
      throw new RangeError("ProseTemplateSpec.id cannot be 'none' (reserved for abstention).");
    }
    if (init.fields.length === 0) {
      throw new RangeError(`ProseTemplateSpec '${init.id}' must declare at least one field.`);
    }
    const seen = new Set<string>();
    for (const f of init.fields) {
      if (seen.has(f.path)) {
        throw new RangeError(`Duplicate field path '${f.path}' in ProseTemplateSpec '${init.id}'.`);
      }
      seen.add(f.path);
    }
    this.id = init.id;
    this.description = init.description;
    this.surface = init.surface;
    this.fields = Object.freeze([...init.fields]);
    Object.freeze(this);
  }
}

export interface ExtractedFieldInit {
  readonly path: string;
  readonly value?: unknown;
  readonly found?: boolean;
  readonly confidence?: number;
  readonly pNull?: number;
  readonly truncated?: boolean;
  readonly needsReview?: boolean;
  readonly sourceSpan?: string | null;
}

export class ExtractedField {
  readonly path: string;
  readonly value: unknown;
  readonly found: boolean;
  readonly confidence: number;
  readonly pNull: number;
  readonly truncated: boolean;
  readonly needsReview: boolean;
  readonly sourceSpan: string | null;

  constructor(init: ExtractedFieldInit) {
    this.path = init.path;
    this.value = init.value ?? null;
    this.found = init.found ?? true;
    this.confidence = init.confidence ?? 1.0;
    this.pNull = init.pNull ?? 0.0;
    this.truncated = init.truncated ?? false;
    this.needsReview = init.needsReview ?? false;
    this.sourceSpan = init.sourceSpan ?? null;
    Object.freeze(this);
  }
}

export interface ExtractionResult {
  readonly fields: Readonly<Record<string, ExtractedField>>;
  readonly latencyMs: number;
  readonly modelId: string;
}

export class ExtractionThresholds {
  readonly minFieldConfidence: number;
  readonly maxPNull: number;
  readonly rejectTruncated: boolean;
  readonly rejectNeedsReview: boolean;
  readonly requireGroundedSpan: boolean;

  constructor(
    init: {
      minFieldConfidence?: number;
      maxPNull?: number;
      rejectTruncated?: boolean;
      rejectNeedsReview?: boolean;
      requireGroundedSpan?: boolean;
    } = {},
  ) {
    this.minFieldConfidence = validateUnitInterval(
      init.minFieldConfidence ?? 0.7,
      'minFieldConfidence',
    );
    this.maxPNull = validateUnitInterval(init.maxPNull ?? 0.5, 'maxPNull');
    this.rejectTruncated = init.rejectTruncated ?? true;
    this.rejectNeedsReview = init.rejectNeedsReview ?? true;
    this.requireGroundedSpan = init.requireGroundedSpan ?? true;
    Object.freeze(this);
  }
}

export class FieldExtractionError extends A2uiError {
  static readonly DEFAULT_CODE = 'FIELD_EXTRACTION_ERROR';

  constructor(message: string, code: string = FieldExtractionError.DEFAULT_CODE) {
    super(message, code);
    this.name = 'FieldExtractionError';
  }
}

export interface FieldExtractor {
  extract(
    prose: string,
    fields: readonly TypedFieldSpec[],
    options?: {userQuery?: string},
  ): Promise<ExtractionResult>;
}

export type StructuredJsonCaller = (
  prompt: string,
  jsonSchema: Readonly<Record<string, unknown>>,
) => Promise<Record<string, unknown>>;

function fieldJsonSchema(fieldType: FieldType): Record<string, unknown> {
  switch (fieldType) {
    case FieldType.NUMBER:
      return {type: ['number', 'null']};
    case FieldType.BOOLEAN:
      return {type: ['boolean', 'null']};
    case FieldType.LIST_TEXT:
    case FieldType.LIST_DATE:
      return {type: ['array', 'null'], items: {type: 'string'}};
    default:
      return {type: ['string', 'null']};
  }
}

export function buildExtractionJsonSchema(
  fields: readonly TypedFieldSpec[],
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    properties[field.path] = {
      type: 'object',
      description: field.description,
      properties: {
        value: fieldJsonSchema(field.fieldType),
        found: {type: 'boolean'},
        source_span: {type: ['string', 'null']},
        confidence: {type: 'number', minimum: 0, maximum: 1},
        p_null: {type: 'number', minimum: 0, maximum: 1},
        truncated: {type: 'boolean'},
        needs_review: {type: 'boolean'},
      },
      required: ['value', 'found', 'source_span'],
      additionalProperties: false,
    };
  }
  return {
    type: 'object',
    properties,
    required: fields.map(f => f.path),
    additionalProperties: false,
  };
}

export function buildExtractionPrompt(
  prose: string,
  fields: readonly TypedFieldSpec[],
  userQuery = '',
): string {
  const fieldLines = fields.map(
    f => `- ${f.path} (${f.fieldType}${f.required ? ', required' : ''}): ${f.description}`,
  );
  const queryLine = userQuery ? `User query: ${userQuery}\n` : '';
  return (
    `Extract the requested typed fields strictly from the prose below. ` +
    `Quote the exact verbatim source_span from the prose for each found field.\n` +
    `${queryLine}Fields:\n${fieldLines.join('\n')}\n\nProse:\n${prose}`
  );
}

export class StructuredOutputExtractor implements FieldExtractor {
  private readonly _caller: StructuredJsonCaller;
  readonly modelId: string;

  constructor(caller: StructuredJsonCaller, options: {modelId?: string} = {}) {
    this._caller = caller;
    this.modelId = options.modelId ?? 'structured-json';
  }

  async extract(
    prose: string,
    fields: readonly TypedFieldSpec[],
    options: {userQuery?: string} = {},
  ): Promise<ExtractionResult> {
    const start = performance.now();
    const schema = buildExtractionJsonSchema(fields);
    const prompt = buildExtractionPrompt(prose, fields, options.userQuery ?? '');
    let raw: Record<string, unknown>;
    try {
      raw = await this._caller(prompt, schema);
    } catch (err) {
      throw new FieldExtractionError(`Structured extractor call failed: ${String(err)}`);
    }
    const extracted: Record<string, ExtractedField> = {};
    for (const field of fields) {
      const entry = raw[field.path];
      if (!isPlainObject(entry)) {
        extracted[field.path] = new ExtractedField({path: field.path, found: false, value: null});
        continue;
      }
      extracted[field.path] = new ExtractedField({
        path: field.path,
        value: entry.value ?? null,
        found: Boolean(entry.found),
        confidence: typeof entry.confidence === 'number' ? entry.confidence : 1.0,
        pNull: typeof entry.p_null === 'number' ? entry.p_null : 0.0,
        truncated: Boolean(entry.truncated),
        needsReview: Boolean(entry.needs_review),
        sourceSpan: typeof entry.source_span === 'string' ? entry.source_span : null,
      });
    }
    return Object.freeze({
      fields: Object.freeze(extracted),
      latencyMs: performance.now() - start,
      modelId: this.modelId,
    });
  }
}

export class DeterministicMockExtractor implements FieldExtractor {
  private readonly _fields: Readonly<Record<string, ExtractedField>>;
  readonly modelId: string;
  callCount = 0;

  constructor(fields: Readonly<Record<string, ExtractedField>>, options: {modelId?: string} = {}) {
    this._fields = {...fields};
    this.modelId = options.modelId ?? 'mock-extractor';
  }

  async extract(_prose: string, fields: readonly TypedFieldSpec[]): Promise<ExtractionResult> {
    this.callCount++;
    const out: Record<string, ExtractedField> = {};
    for (const spec of fields) {
      const scripted = this._fields[spec.path];
      out[spec.path] = scripted ?? new ExtractedField({path: spec.path, found: false, value: null});
    }
    return Object.freeze({
      fields: Object.freeze(out),
      latencyMs: 0.1,
      modelId: this.modelId,
    });
  }
}

export interface ProseUpgradeResult {
  readonly messages: readonly AgentToRendererMessage[];
  readonly templateId: string | null;
  readonly extractedData: Readonly<Record<string, unknown>>;
  readonly abstained: boolean;
  readonly reason: string;
  readonly gateProbability: number;
  readonly templateConfidence: number;
  readonly decisionCalls: number;
  readonly extractionLatencyMs: number;
}

function normalizeWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function numberGroundedInText(num: number, text: string): boolean {
  const matches = text.match(NUMBER_TOKEN_RE);
  if (!matches) return false;
  return matches.some(raw => {
    const parsed = Number(raw.replace(/,/g, ''));
    return Number.isFinite(parsed) && Math.abs(parsed - num) <= 1e-6;
  });
}

function isFieldValueGrounded(spec: TypedFieldSpec, field: ExtractedField, prose: string): boolean {
  const span = field.sourceSpan;
  if (!span || !span.trim()) return false;
  const normProse = normalizeWs(prose);
  const normSpan = normalizeWs(span);
  if (!normProse.includes(normSpan)) return false;

  if (spec.fieldType === FieldType.NUMBER) {
    return typeof field.value === 'number' && numberGroundedInText(field.value, span);
  }
  if (spec.fieldType === FieldType.BOOLEAN) {
    return typeof field.value === 'boolean';
  }
  if (spec.fieldType === FieldType.LIST_TEXT || spec.fieldType === FieldType.LIST_DATE) {
    return (
      Array.isArray(field.value) &&
      field.value.every(item => normSpan.includes(normalizeWs(String(item))))
    );
  }
  const strVal = normalizeWs(String(field.value ?? ''));
  return strVal.length > 0 && normSpan.includes(strVal);
}

function checkFieldGuardrails(
  spec: TypedFieldSpec,
  field: ExtractedField | undefined,
  prose: string,
  thresholds: ExtractionThresholds,
): string | null {
  if (!field || !field.found || field.value === null || field.value === undefined) {
    return spec.required ? `Missing required field '${spec.path}'.` : null;
  }
  if (thresholds.rejectTruncated && field.truncated) {
    return `Field '${spec.path}' was truncated.`;
  }
  if (thresholds.rejectNeedsReview && field.needsReview) {
    return `Field '${spec.path}' flagged needs_review.`;
  }
  if (field.confidence < thresholds.minFieldConfidence) {
    return `Field '${spec.path}' confidence ${field.confidence} below threshold.`;
  }
  if (field.pNull > thresholds.maxPNull) {
    return `Field '${spec.path}' p_null ${field.pNull} exceeds threshold.`;
  }
  if (thresholds.requireGroundedSpan && !isFieldValueGrounded(spec, field, prose)) {
    return `Field '${spec.path}' failed grounding check against prose.`;
  }
  return null;
}

export interface ProseSurfaceUpgraderOptions {
  readonly transportCatalogs: readonly CatalogApi[];
  readonly templates: readonly ProseTemplateSpec[];
  readonly gateThreshold?: number;
  readonly minTemplateConfidence?: number;
  readonly thresholds?: ExtractionThresholds;
  readonly timeoutSeconds?: number | null;
}

export interface UpgradeProseOptions {
  readonly userQuery?: string;
  readonly surfaceId?: string;
  readonly rendererState?: RendererState;
}

export class ProseSurfaceUpgrader {
  private readonly _model: DecisionModel;
  private readonly _extractor: FieldExtractor;
  private readonly _catalogs: readonly CatalogApi[];
  private readonly _compiler: ExpressCompiler;
  private readonly _templates: readonly ProseTemplateSpec[];
  private readonly _gateThreshold: number;
  private readonly _minTemplateConfidence: number;
  private readonly _thresholds: ExtractionThresholds;
  private readonly _timeoutSeconds: number | null;

  constructor(
    decisionModel: DecisionModel,
    extractor: FieldExtractor,
    options: ProseSurfaceUpgraderOptions,
  ) {
    requireV10Catalogs(options.transportCatalogs, 'ProseSurfaceUpgrader');
    this._model = decisionModel;
    this._extractor = extractor;
    this._catalogs = Object.freeze([...options.transportCatalogs]);
    this._compiler = new ExpressCompiler([...this._catalogs]);
    this._templates = Object.freeze([...options.templates]);
    this._gateThreshold = validateUnitInterval(
      options.gateThreshold ?? DEFAULT_GATE_THRESHOLD,
      'gateThreshold',
    );
    this._minTemplateConfidence = validateUnitInterval(
      options.minTemplateConfidence ?? DEFAULT_MIN_TEMPLATE_CONFIDENCE,
      'minTemplateConfidence',
    );
    this._thresholds = options.thresholds ?? new ExtractionThresholds();
    this._timeoutSeconds = options.timeoutSeconds ?? null;
  }

  async upgrade(prose: string, options: UpgradeProseOptions = {}): Promise<ProseUpgradeResult> {
    const userQuery = options.userQuery ?? '';
    const batch = new DecisionBatch({
      state: userQuery ? `Query: ${userQuery}\nProse: ${prose}` : prose,
      questions: [
        new DecisionQuestion({
          id: 'gate:has_structured_content',
          kind: QuestionKind.BOOLEAN,
          prompt: 'Does this prose contain structured factual content suitable for a UI surface?',
        }),
        new DecisionQuestion({
          id: 'select:template',
          kind: QuestionKind.CHOICE,
          prompt: 'Which registered prose upgrade template matches this content?',
          options: this._templates.map(t => t.id),
          optionTexts: this._templates.map(t => t.description),
          allowNone: true,
        }),
      ],
    });
    const answers = await invokeDecisionModel(this._model, batch, {
      timeoutSeconds: this._timeoutSeconds,
    });
    const byId = new Map(answers.map(a => [a.questionId, a]));
    const gateProb = byId.get('gate:has_structured_content')?.yes ?? 0.0;
    const tmplAns = byId.get('select:template');
    const tmplConf = tmplAns ? tmplAns.top()[1] : 0.0;

    if (gateProb < this._gateThreshold) {
      return Object.freeze({
        messages: [],
        templateId: null,
        extractedData: {},
        abstained: true,
        reason: `Prose gate rejected content (p=${gateProb.toFixed(2)} < ${this._gateThreshold}).`,
        gateProbability: gateProb,
        templateConfidence: tmplConf,
        decisionCalls: 1,
        extractionLatencyMs: 0.0,
      });
    }

    const chosenId = tmplAns?.pick({minProbability: this._minTemplateConfidence}) ?? null;
    const template = chosenId ? (this._templates.find(t => t.id === chosenId) ?? null) : null;
    if (!template) {
      return Object.freeze({
        messages: [],
        templateId: null,
        extractedData: {},
        abstained: true,
        reason: 'Template selector abstained or below confidence threshold.',
        gateProbability: gateProb,
        templateConfidence: tmplConf,
        decisionCalls: 1,
        extractionLatencyMs: 0.0,
      });
    }

    const extraction = await this._extractor.extract(prose, template.fields, {userQuery});
    const dataModel: Record<string, unknown> = {};
    for (const spec of template.fields) {
      const field = extraction.fields[spec.path];
      const failure = checkFieldGuardrails(spec, field, prose, this._thresholds);
      if (failure !== null) {
        return Object.freeze({
          messages: [],
          templateId: template.id,
          extractedData: {},
          abstained: true,
          reason: failure,
          gateProbability: gateProb,
          templateConfidence: tmplConf,
          decisionCalls: 1,
          extractionLatencyMs: extraction.latencyMs,
        });
      }
      if (field && field.found && field.value !== null && field.value !== undefined) {
        dataModel[spec.key] = field.value;
      }
    }

    const surfaceId = options.surfaceId ?? `prose_${template.id}`;
    const messages =
      template.surface instanceof ExpressSurfaceSpec
        ? renderSingleSurfaceExpress(this._compiler, template.surface.dsl, {
            surfaceId,
            dataModel,
            templateId: template.id,
            label: 'Prose surface template',
          })
        : template.surface.render(surfaceId, dataModel);

    const state = options.rendererState ?? new RendererState([...this._catalogs]);
    state.commit(messages);

    return Object.freeze({
      messages,
      templateId: template.id,
      extractedData: Object.freeze(dataModel),
      abstained: false,
      reason: 'upgraded',
      gateProbability: gateProb,
      templateConfidence: tmplConf,
      decisionCalls: 1,
      extractionLatencyMs: extraction.latencyMs,
    });
  }
}
