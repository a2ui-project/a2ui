// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/// Experimental A2UI decision-model kernel, payload helpers, and five tracks
/// (`cascade`, `binder`, `rpc`, `gated`, `prose`).
///
/// Symbols exported from this package are experimental and may change without
/// a major version bump.
library;

export 'src/decision/ask.dart'
    show DecisionAnswers, QuestionSpec, ask, choice, score, yesNo;
export 'src/decision/binder/binder.dart'
    show
        BindResult,
        BinderConfig,
        BindingState,
        ComponentTarget,
        ExpressSurfaceTemplate,
        PointerInspector,
        StateFormatter,
        SurfaceTemplate,
        ToolPointerBinder,
        formatBindingState;
export 'src/decision/cascade/router.dart'
    show
        CascadeBatchFormatter,
        CascadeConfig,
        CascadeTier,
        DecisionCascadeRouter,
        RouteDecision,
        RouteReason,
        SurfaceTemplateSpec;
export 'src/decision/catalog_graph.dart' show CatalogDecisionGraph;
export 'src/decision/gated/evaluator.dart'
    show
        GateDecisionKind,
        GateDecisionRecord,
        GateSpec,
        GatedTemplateEvaluator,
        GatedTemplateResult,
        GatedTemplateSpec,
        VariantGroupSpec,
        VariantOption,
        defaultMaxPairs,
        defaultMinConfidence,
        extractGatesAndVariants,
        gateExtensionKey,
        pruneComponents,
        variantExtensionKey;
export 'src/decision/mock.dart' show MockDecisionModel;
export 'src/decision/models.dart'
    show
        ActionSpec,
        ComponentKey,
        ComponentNodeSpec,
        ComponentSlot,
        ConversationTurn,
        DecisionAnswer,
        DecisionBatch,
        DecisionDistribution,
        DecisionErrorCode,
        DecisionModel,
        DecisionModelError,
        DecisionQuestion,
        ExpressSurfaceSpec,
        InputPart,
        MediaInputPart,
        MediaModality,
        MediaResolution,
        QuestionKind,
        SemanticType,
        SlotKind,
        TextInputPart,
        coerceDecisionPayload;
export 'src/decision/payload_inspector.dart'
    show
        BudgetExhaustedPolicy,
        DefaultSecretFilter,
        FunctionSecretFilter,
        PointerSummary,
        PointerValueType,
        SecretFilter,
        inspectPointers,
        isSecretPointer,
        redactPayload,
        splitPointer;
export 'src/decision/prose/upgrader.dart'
    show
        DeterministicMockExtractor,
        ExtractedField,
        ExtractionResult,
        ExtractionThresholds,
        ExtractorErrorPolicy,
        FieldExtractionError,
        FieldExtractor,
        FieldType,
        ProseSurfaceUpgrader,
        ProseTemplateSpec,
        ProseUpgradeResult,
        StructuredJsonCaller,
        StructuredOutputExtractor,
        TypedFieldSpec,
        buildExtractionJsonSchema,
        buildExtractionPrompt,
        defaultGateThreshold,
        defaultMinTemplateConfidence;
export 'src/decision/rpc/predicates.dart'
    show
        NamedPredicateSpec,
        SessionRateLimiter,
        buildPredicateAgentFunctions,
        rateLimitedErrorCode;
export 'src/decision/runtime.dart'
    show Calibration, answerFromDistribution, invokeDecisionModel;
export 'src/decision/semantic_types.dart'
    show
        BasicEnglishTypeClassifier,
        PointerTypeClassifier,
        classifyArrayField,
        classifyScalar,
        humanizeKey;
