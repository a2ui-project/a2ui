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
 * Public facade for `@a2ui/agent-experimental`.
 */

// Kernel models
export {
  ActionSpec,
  coerceDecisionPayload,
  type ComponentKey,
  type ComponentNodeSpec,
  type ComponentSlot,
  ConversationTurn,
  DecisionAnswer,
  DecisionBatch,
  type DecisionBatchInit,
  DecisionDistribution,
  type DecisionErrorCode,
  type DecisionModel,
  type DecisionModelCallOptions,
  DecisionModelError,
  type DecisionPickOptions,
  DecisionQuestion,
  type DecisionQuestionInit,
  ExpressSurfaceSpec,
  type ExpressSurfaceSpecInit,
  type InputPart,
  MediaInputPart,
  type MediaInputPartInit,
  type MediaModality,
  type MediaResolution,
  QuestionKind,
  SemanticType,
  SlotKind,
  TextInputPart,
} from './models.js';

// Kernel runtime, ask, mock, catalog graph
export {answerFromDistribution, Calibration, invokeDecisionModel} from './runtime.js';
export {ask, type AskOptions, choice, DecisionAnswers, QuestionSpec, score, yesNo} from './ask.js';
export {MockDecisionModel, type MockDecisionModelOptions, type ScriptedAnswerSpec} from './mock.js';
export {CatalogDecisionGraph} from './catalog-graph.js';

// Payload inspection & redaction
export {
  BasicEnglishTypeClassifier,
  classifyArrayField,
  classifyScalar,
  DefaultSecretFilter,
  type DefaultSecretFilterOptions,
  humanizeKey,
  inspectPointers,
  type InspectPointersOptions,
  isSecretPointer,
  PointerSummary,
  type PointerSummaryInit,
  type PointerTypeClassifier,
  type PointerValueType,
  redactPayload,
  type RedactPayloadOptions,
  type SecretPredicate,
  splitPointer,
} from './payload-inspector.js';

// Track 1: Cascade router
export {
  type CascadeBatchFormatter,
  type CascadeBatchFormatterInput,
  CascadeConfig,
  type CascadeConfigInit,
  CascadeTier,
  DecisionCascadeRouter,
  type RouteDecision,
  type RouteOptions,
  type RouteReason,
  type SurfaceTemplateSpec,
} from './cascade/router.js';

// Track 2: Tool pointer binder
export {
  BinderConfig,
  type BinderConfigInit,
  type BindingState,
  type BindResult,
  type BindToolOutputOptions,
  ExpressSurfaceTemplate,
  formatBindingState,
  type PointerInspector,
  type StateFormatter,
  type SurfaceTemplate,
  ToolPointerBinder,
  type ToolPointerBinderOptions,
} from './binder/binder.js';

// Track 3: RPC named predicates
export {
  buildPredicateAgentFunctions,
  NamedPredicateSpec,
  type NamedPredicateSpecInit,
  RATE_LIMITED_ERROR_CODE,
  SessionRateLimiter,
  type SessionRateLimiterOptions,
} from './rpc/predicates.js';

// Track 4: Gated templates
export {
  DEFAULT_MAX_PAIRS,
  DEFAULT_MAX_VALUES_CHARS,
  DEFAULT_MIN_CONFIDENCE,
  type EvaluateGatedOptions,
  extractGatesAndVariants,
  GATE_EXTENSION_KEY,
  type GateDecisionRecord,
  GatedTemplateEvaluator,
  type GatedTemplateEvaluatorOptions,
  type GatedTemplateResult,
  GatedTemplateSpec,
  type GatedTemplateSpecInit,
  type GateSpec,
  pruneComponents,
  type PruneComponentsOptions,
  VARIANT_EXTENSION_KEY,
  type VariantGroupSpec,
  type VariantOption,
} from './gated/evaluator.js';

// Track 5: Prose surface upgrader
export {
  buildExtractionJsonSchema,
  buildExtractionPrompt,
  DEFAULT_GATE_THRESHOLD,
  DEFAULT_MIN_TEMPLATE_CONFIDENCE,
  DeterministicMockExtractor,
  ExtractedField,
  type ExtractedFieldInit,
  type ExtractionResult,
  ExtractionThresholds,
  FieldExtractionError,
  type FieldExtractOptions,
  type FieldExtractor,
  FieldType,
  ProseSurfaceUpgrader,
  type ProseSurfaceUpgraderOptions,
  ProseTemplateSpec,
  type ProseUpgradeResult,
  type StructuredJsonCaller,
  StructuredOutputExtractor,
  TypedFieldSpec,
  type UpgradeProseOptions,
} from './prose/upgrader.js';
