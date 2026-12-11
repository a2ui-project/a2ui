/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @externs
 * @fileoverview Google Closure Compiler externs for `@a2ui/web_core/v0_9` types and schemas.
 *
 * Note: When Google Closure Compiler runs in ADVANCED optimization mode, declaring a
 * property on any `@externs` prototype preserves that property name globally across all
 * objects in the entire compilation unit. Therefore, each property is only needed once.
 * Some properties (such as `surfaceId` and `path`) belong to multiple schema interfaces
 * across `@a2ui/web_core/v0_9`, but here we only list one definition for each and document
 * their other usage locations in comments.
 */

/**
 * Externs for `CreateSurfaceMessage` interface (`typescript/core/web_core/src/v0_9/schema/server-to-client.ts`).
 * @record
 * @struct
 */
function CreateSurfaceMessageExterns() {}
/** @type {?} */ CreateSurfaceMessageExterns.prototype.createSurface;
/**
 * Note: Accessed via dot notation (`typescript/core/web_core/src/v0_9/processing/message-processor.ts`, `typescript/core/web_core/src/v0_9/state/surface-model.ts`, and component actions).
 * Also corresponds to `DeleteSurfaceMessage.surfaceId` and `Action.surfaceId`.
 * @type {?}
 */
CreateSurfaceMessageExterns.prototype.surfaceId;
/** @type {?} */ CreateSurfaceMessageExterns.prototype.catalogId;
/** @type {?} */ CreateSurfaceMessageExterns.prototype.theme;
/** @type {?} */ CreateSurfaceMessageExterns.prototype.sendDataModel;

/**
 * Externs for `UpdateComponentsMessage` interface (`typescript/core/web_core/src/v0_9/schema/server-to-client.ts`).
 * @record
 * @struct
 */
function UpdateComponentsMessageExterns() {}
/** @type {?} */ UpdateComponentsMessageExterns.prototype.updateComponents;
/** @type {?} */ UpdateComponentsMessageExterns.prototype.components;

/**
 * Externs for `AnyComponent` interface and component layout schemas (`typescript/core/web_core/src/v0_9/schema/common-types.ts`).
 * @record
 * @struct
 */
function AnyComponentExterns() {}
/** @type {?} */ AnyComponentExterns.prototype.id;
/** @type {?} */ AnyComponentExterns.prototype.component;
/** @type {?} */ AnyComponentExterns.prototype.children;
/** @type {?} */ AnyComponentExterns.prototype.child;
/** @type {?} */ AnyComponentExterns.prototype.text;
/** @type {?} */ AnyComponentExterns.prototype.variant;
/** @type {?} */ AnyComponentExterns.prototype.url;
/** @type {?} */ AnyComponentExterns.prototype.fit;
/** @type {?} */ AnyComponentExterns.prototype.altText;
/** @type {?} */ AnyComponentExterns.prototype.description;
/** @type {?} */ AnyComponentExterns.prototype.name;
/** @type {?} */ AnyComponentExterns.prototype.svgPath;
/** @type {?} */ AnyComponentExterns.prototype.justify;
/** @type {?} */ AnyComponentExterns.prototype.align;
/** @type {?} */ AnyComponentExterns.prototype.distribution;
/** @type {?} */ AnyComponentExterns.prototype.direction;
/** @type {?} */ AnyComponentExterns.prototype.listStyle;
/** @type {?} */ AnyComponentExterns.prototype.axis;
/** @type {?} */ AnyComponentExterns.prototype.tabs;
/** @type {?} */ AnyComponentExterns.prototype.title;
/** @type {?} */ AnyComponentExterns.prototype.weight;
/** @type {?} */ AnyComponentExterns.prototype.label;
/** @type {?} */ AnyComponentExterns.prototype.value;
/** @type {?} */ AnyComponentExterns.prototype.textFieldType;
/** @type {?} */ AnyComponentExterns.prototype.obscured;
/** @type {?} */ AnyComponentExterns.prototype.options;
/** @type {?} */ AnyComponentExterns.prototype.selections;
/** @type {?} */ AnyComponentExterns.prototype.action;
/** @type {?} */ AnyComponentExterns.prototype.trigger;
/** @type {?} */ AnyComponentExterns.prototype.content;
/** @type {?} */ AnyComponentExterns.prototype.min;
/** @type {?} */ AnyComponentExterns.prototype.max;
/** @type {?} */ AnyComponentExterns.prototype.minValue;
/** @type {?} */ AnyComponentExterns.prototype.maxValue;
/** @type {?} */ AnyComponentExterns.prototype.step;
/** @type {?} */ AnyComponentExterns.prototype.steps;
/** @type {?} */ AnyComponentExterns.prototype.posterUrl;
/** @type {?} */ AnyComponentExterns.prototype.placeholder;
/** @type {?} */ AnyComponentExterns.prototype.enableDate;
/** @type {?} */ AnyComponentExterns.prototype.enableTime;
/** @type {?} */ AnyComponentExterns.prototype.accessibility;
/** @type {?} */ AnyComponentExterns.prototype.valid;
/** @type {?} */ AnyComponentExterns.prototype.severity;
/** @type {?} */ AnyComponentExterns.prototype.code;

/**
 * Externs for `UpdateDataModelMessage` interface (`typescript/core/web_core/src/v0_9/schema/server-to-client.ts`).
 * @record
 * @struct
 */
function UpdateDataModelMessageExterns() {}
/** @type {?} */ UpdateDataModelMessageExterns.prototype.updateDataModel;
/**
 * Note: Accessed via dot notation (`typescript/core/web_core/src/v0_9/processing/message-processor.ts` and `typescript/core/web_core/src/v0_9/rendering/generic-binder.ts`).
 * Also corresponds to `ChildList.path`.
 * @type {?}
 */
UpdateDataModelMessageExterns.prototype.path;
/** @type {?} */ UpdateDataModelMessageExterns.prototype.value;

/**
 * Externs for `DeleteSurfaceMessage` interface (`typescript/core/web_core/src/v0_9/schema/server-to-client.ts`).
 * @record
 * @struct
 */
function DeleteSurfaceMessageExterns() {}
/** @type {?} */ DeleteSurfaceMessageExterns.prototype.deleteSurface;

/**
 * Externs for `Action` and `A2uiClientAction` interfaces (`typescript/core/web_core/src/v0_9/schema/common-types.ts`, `typescript/core/web_core/src/v0_9/schema/client-to-server.ts`).
 * @record
 * @struct
 */
function ActionExterns() {}
/** @type {?} */ ActionExterns.prototype.action;
/** @type {?} */ ActionExterns.prototype.event;
/** @type {?} */ ActionExterns.prototype.name;
/** @type {?} */ ActionExterns.prototype.context;
/** @type {?} */ ActionExterns.prototype.sourceComponentId;

/**
 * Externs for `FunctionCall` interface (`typescript/core/web_core/src/v0_9/schema/common-types.ts`).
 * @record
 * @struct
 */
function FunctionCallExterns() {}
/** @type {?} */ FunctionCallExterns.prototype.functionCall;
/** @type {?} */ FunctionCallExterns.prototype.call;
/** @type {?} */ FunctionCallExterns.prototype.args;
/** @type {?} */ FunctionCallExterns.prototype.returnType;
/** @type {?} */ FunctionCallExterns.prototype.schema;

/**
 * Externs for `ChildList` interface (`typescript/core/web_core/src/v0_9/schema/common-types.ts`).
 * @record
 * @struct
 */
function ChildListExterns() {}
/**
 * Note: Accessed via dot notation (`typescript/core/web_core/src/v0_9/rendering/generic-binder.ts`).
 * @type {?}
 */
ChildListExterns.prototype.componentId;

/**
 * Externs for `Signal` and EventSource reactive interfaces (`typescript/core/web_core/src/v0_9/reactivity/signals.ts`, `typescript/core/web_core/src/v0_9/common/events.ts`).
 * @record
 * @struct
 */
function SignalExterns() {}
/** @type {?} */ SignalExterns.prototype.peek;
/** @type {?} */ SignalExterns.prototype.subscribe;

/**
 * Externs for `AndApi` and `OrApi` schema arguments (`typescript/core/web_core/src/v0_9/basic_catalog/functions/basic_functions_api.ts`).
 * @record
 * @struct
 */
function AndApiExterns() {}
/** @type {?} */ AndApiExterns.prototype.values;

/**
 * Externs for `FormatDateApi` schema arguments (`typescript/core/web_core/src/v0_9/basic_catalog/functions/basic_functions_api.ts`).
 * @record
 * @struct
 */
function FormatDateApiExterns() {}
/** @type {?} */ FormatDateApiExterns.prototype.format;

/**
 * Externs for `FormatCurrencyApi` schema arguments (`typescript/core/web_core/src/v0_9/basic_catalog/functions/basic_functions_api.ts`).
 * @record
 * @struct
 */
function FormatCurrencyApiExterns() {}
/** @type {?} */ FormatCurrencyApiExterns.prototype.currency;

/**
 * Externs for `PluralizeApi` schema arguments (`typescript/core/web_core/src/v0_9/basic_catalog/functions/basic_functions_api.ts`).
 * @record
 * @struct
 */
function PluralizeApiExterns() {}
/** @type {?} */ PluralizeApiExterns.prototype.one;
/** @type {?} */ PluralizeApiExterns.prototype.other;

/**
 * Externs for date formatting tokens used by `date-fns`.
 * @record
 * @struct
 */
function DateFormatTokensExterns() {}
/** @type {?} */ DateFormatTokensExterns.prototype.y;
/** @type {?} */ DateFormatTokensExterns.prototype.M;
/** @type {?} */ DateFormatTokensExterns.prototype.d;
/** @type {?} */ DateFormatTokensExterns.prototype.E;
/** @type {?} */ DateFormatTokensExterns.prototype.a;
/** @type {?} */ DateFormatTokensExterns.prototype.h;
/** @type {?} */ DateFormatTokensExterns.prototype.m;

/**
 * Externs for locale and formatting options used by `date-fns` and `Intl`.
 * @record
 * @struct
 */
function LocaleOptionsExterns() {}
/** @type {?} */ LocaleOptionsExterns.prototype.month;
/** @type {?} */ LocaleOptionsExterns.prototype.day;
/** @type {?} */ LocaleOptionsExterns.prototype.dayPeriod;
/** @type {?} */ LocaleOptionsExterns.prototype.locale;
/** @type {?} */ LocaleOptionsExterns.prototype.width;
/** @type {?} */ LocaleOptionsExterns.prototype.abbreviated;
/** @type {?} */ LocaleOptionsExterns.prototype.wide;

/**
 * Externs for VersionAdapter and VersionAdapterFactory interfaces.
 * @record
 * @struct
 */
function VersionAdapterExterns() {}
/** @type {?} */ VersionAdapterExterns.prototype.extractSurfaceProperties;
/** @type {?} */ VersionAdapterExterns.prototype.extractInitialState;
/** @type {?} */ VersionAdapterExterns.prototype.extractMessageType;
/** @type {?} */ VersionAdapterExterns.prototype.resolveFromPayload;
/** @type {?} */ VersionAdapterExterns.prototype.getAdapter;

/**
 * Externs for state models (`ComponentModel`, `SurfaceModel`, `ComponentContext`, etc.).
 * @record
 * @struct
 */
function StateModelExterns() {}
/** @type {?} */ StateModelExterns.prototype.properties;
/** @type {?} */ StateModelExterns.prototype.componentModel;
/** @type {?} */ StateModelExterns.prototype.dataContext;
/** @type {?} */ StateModelExterns.prototype.componentsModel;
/** @type {?} */ StateModelExterns.prototype.dataModel;
/** @type {?} */ StateModelExterns.prototype.surfacesMap;
/** @type {?} */ StateModelExterns.prototype.surfaceComponents;
/** @type {?} */ StateModelExterns.prototype.onUpdated;
/** @type {?} */ StateModelExterns.prototype.onCreated;
/** @type {?} */ StateModelExterns.prototype.onDeleted;
/** @type {?} */ StateModelExterns.prototype.onAction;
/** @type {?} */ StateModelExterns.prototype.onError;
/** @type {?} */ StateModelExterns.prototype.onSurfaceCreated;
/** @type {?} */ StateModelExterns.prototype.onSurfaceDeleted;
/** @type {?} */ StateModelExterns.prototype.resolveSignal;
/** @type {?} */ StateModelExterns.prototype.dispatchAction;
/** @type {?} */ StateModelExterns.prototype.processMessages;
/** @type {?} */ StateModelExterns.prototype.addComponent;
/** @type {?} */ StateModelExterns.prototype.removeComponent;
/** @type {?} */ StateModelExterns.prototype.addSurface;
/** @type {?} */ StateModelExterns.prototype.deleteSurface;
/** @type {?} */ StateModelExterns.prototype.getSurface;

/**
 * Externs for `Surface`, `SurfaceModel`, `ComponentContext`, `DataContext`, and `Catalog` interfaces.
 * @record
 * @struct
 */
function SurfaceModelExterns() {}
/** @type {?} */ SurfaceModelExterns.prototype.componentsModel;
/** @type {?} */ SurfaceModelExterns.prototype.dataModel;
/** @type {?} */ SurfaceModelExterns.prototype.catalog;
/** @type {?} */ SurfaceModelExterns.prototype.dataContext;
/** @type {?} */ SurfaceModelExterns.prototype.componentModel;
/** @type {?} */ SurfaceModelExterns.prototype.components;
/** @type {?} */ SurfaceModelExterns.prototype.functions;
/** @type {?} */ SurfaceModelExterns.prototype.getSignal;
/** @type {?} */ SurfaceModelExterns.prototype.signals;

/**
 * Externs for `MarkdownRenderer` interface.
 * @record
 * @struct
 */
function MarkdownRendererExterns() {}
/** @type {?} */ MarkdownRendererExterns.prototype.render;

/**
 * Externs for Zod v4 runtime properties defined via `Object.defineProperty` or indexed by string format keys.
 * @record
 * @struct
 */
function ZodExterns() {}
/** @type {?} */ ZodExterns.prototype._zod;
/** @type {?} */ ZodExterns.prototype.init;
/** @type {?} */ ZodExterns.prototype._def;
/** @type {?} */ ZodExterns.prototype.issues;
/** @type {?} */ ZodExterns.prototype.propValues;
/** @type {?} */ ZodExterns.prototype.optin;
/** @type {?} */ ZodExterns.prototype.optout;
/** @type {?} */ ZodExterns.prototype.pattern;
/** @type {?} */ ZodExterns.prototype.innerType;
/** @type {?} */ ZodExterns.prototype.shape;
// `_def` members that `@a2ui/web_core`'s `GenericBinder`, `NodeResolver`, and child-reference
// analysis read through plain `_def` objects (`typeName`, `getter`, `unknownKeys`, `catchall`,
// `valueType`, `in`, `out`, `effect`, `left`, `right`) and the `markChildRef` stamp
// (`a2uiChildRef`). Zod creates those `_def` objects in its own classes, so without externs
// ADVANCED mode renames each side differently and every schema reads as `STATIC`: child references
// stay strings and bindings never resolve.
/** @type {?} */ ZodExterns.prototype.typeName;
/** @type {?} */ ZodExterns.prototype.getter;
/** @type {?} */ ZodExterns.prototype.unknownKeys;
/** @type {?} */ ZodExterns.prototype.catchall;
/** @type {?} */ ZodExterns.prototype.valueType;
/** @type {?} */ ZodExterns.prototype.in;
/** @type {?} */ ZodExterns.prototype.out;
/** @type {?} */ ZodExterns.prototype.effect;
/** @type {?} */ ZodExterns.prototype.left;
/** @type {?} */ ZodExterns.prototype.right;
/** @type {?} */ ZodExterns.prototype.a2uiChildRef;
// Additional `_def` and check members read by `@a2ui/web_core`'s unified `zod_to_model.ts` AST walker.
/** @type {?} */ ZodExterns.prototype.type;
/** @type {?} */ ZodExterns.prototype.checks;
/** @type {?} */ ZodExterns.prototype.kind;
/** @type {?} */ ZodExterns.prototype.regex;
/** @type {?} */ ZodExterns.prototype.inclusive;
/** @type {?} */ ZodExterns.prototype.defaultValue;
/** @type {?} */ ZodExterns.prototype.minLength;
/** @type {?} */ ZodExterns.prototype.maxLength;
/** @type {?} */ ZodExterns.prototype.exactLength;
/** @type {?} */ ZodExterns.prototype.items;
/** @type {?} */ ZodExterns.prototype.rest;

/**
 * Externs for Zod's `ZodFirstPartyTypeKind` enum members.
 * Required because esbuild emits the enum with bracket assignments
 * (`ZodFirstPartyTypeKind["ZodObject"] = "ZodObject"`) while Zod constructs every `_def` with a
 * dot read (`typeName: ZodFirstPartyTypeKind.ZodObject`). Without these, ADVANCED mode renames
 * the reads, `_def.typeName` is `undefined` on every schema, and `@a2ui/web_core`'s reflection
 * over `typeName` (`GenericBinder`, `NodeResolver`, child-reference analysis) stops working.
 * @record
 * @struct
 */
function ZodFirstPartyTypeKindExterns() {}
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodAny;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodArray;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodBigInt;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodBoolean;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodBranded;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodCatch;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodDate;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodDefault;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodDiscriminatedUnion;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodEffects;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodEnum;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodFunction;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodIntersection;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodLazy;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodLiteral;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodMap;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodNaN;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodNativeEnum;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodNever;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodNull;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodNullable;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodNumber;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodObject;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodOptional;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodPipeline;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodPromise;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodReadonly;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodRecord;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodSet;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodString;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodSymbol;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodTuple;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodUndefined;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodUnion;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodUnknown;
/** @type {?} */ ZodFirstPartyTypeKindExterns.prototype.ZodVoid;
/** @type {?} */ ZodExterns.prototype.safeint;
/** @type {?} */ ZodExterns.prototype.int32;
/** @type {?} */ ZodExterns.prototype.uint32;
/** @type {?} */ ZodExterns.prototype.float32;
/** @type {?} */ ZodExterns.prototype.float64;
/** @type {?} */ ZodExterns.prototype.int64;
/** @type {?} */ ZodExterns.prototype.uint64;
