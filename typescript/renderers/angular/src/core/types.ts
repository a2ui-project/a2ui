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

import {Signal} from '@angular/core';
import {z} from 'zod';
import {ComponentApi, type ResolveA2uiProp} from '@a2ui/web_core';
import {Child} from './component-binder.service';

/** Data structure that represents a template used to render a collection of children. */
export interface ComponentTemplate {
  id?: string;
  path?: string;
}

/**
 * Represents a component property bound to an Angular Signal and update logic.
 *
 * This interface is used by {@link ComponentBinder} to expose properties to
 * Angular components. It contains the current value as a Signal, the raw
 * property definition, and an update function.
 *
 * @template T The type of the property value.
 */
export interface BoundProperty<T = unknown> {
  /**
   * The reactive Angular Signal containing the current resolved value.
   *
   * This signal automatically updates whenever the underlying A2UI data
   * model changes.
   */
  readonly value: Signal<T>;

  /**
   * The raw value from the A2UI ComponentModel.
   *
   * This may be a literal value or a data binding path object.
   */
  readonly raw: unknown;

  /** This field is present for "children" props that define their children using a template. */
  readonly template?: ComponentTemplate;

  /**
   * Callback to update the value in the A2UI DataContext.
   *
   * If the property is bound to a path in the data model, calling this
   * will update that path. If the property is a literal value, this
   * is typically a no-op.
   */
  readonly onUpdate: (newValue: T) => void;
}

// `@a2ui/web_core` (the version-agnostic barrel) does not yet export `DataBindingSchema`,
// `FunctionCallSchema`, or its internal `DynamicTypes` union from `generic-binder.ts`: v0.9
// schemas only match `{path}` / `{call}` while v1.0 schemas match `{'@path'}` / `{'@call'}`
// (and `v1_0.FunctionCallSchema` infers as `any`, which would collapse `Exclude<Input, ...>`
// to `never`). Matching both protocol forms explicitly strips dynamic AST branches across v0.9
// and v1.0 component schemas without importing versioned Zod schemas.
// TODO: Export unversioned `DataBindingType` / `FunctionCallType` (or `DynamicTypes`) from
// `@a2ui/web_core` and reuse them here and in other adapters.
type DataBindingType = {path: string} | {'@path': string};
type FunctionCallType = {call: string} | {'@call': string};
type DynamicSchemaValueToRaw<Input> = Exclude<Input, DataBindingType | FunctionCallType>;
/**
 * The resolved value of a property. A property marked as a URL (see `mediaUrl()`) may resolve
 * to `undefined`, since the URL security policy may block its value.
 */
type ResolvedNested<Raw, Depth extends unknown[] = []> = Depth['length'] extends 4
  ? Raw
  : Raw extends readonly (infer Item)[]
    ? ResolvedValue<Item, [...Depth, unknown]>[]
    : Raw extends (...args: never[]) => unknown
      ? Raw
      : Raw extends object
        ? string extends keyof Raw
          ? Raw
          : {[K in keyof Raw]: ResolvedValue<Raw[K], [...Depth, unknown]>}
        : Raw;

type ResolvedValue<Input, Depth extends unknown[] = []> =
  undefined extends ResolveA2uiProp<Input>
    ? ResolvedNested<DynamicSchemaValueToRaw<Input>, Depth> | undefined
    : ResolvedNested<DynamicSchemaValueToRaw<Input>, Depth>;

type InferredInterfaceToProps<InferredSchema> = {
  [K in keyof InferredSchema]: K extends 'children'
    ? BoundProperty<Child[]>
    : K extends 'child' | 'trigger' | 'content'
      ? BoundProperty<Child>
      : BoundProperty<ResolvedValue<InferredSchema[K]>>;
};

/** Structured validation result emitted by check rules. */
export interface CheckValidationResult {
  valid: boolean;
  message: string;
  code?: string;
  severity: 'error' | 'warning' | 'info';
}

interface CheckProps {
  isValid: boolean;
  validationErrors: string[];
  validationResults?: CheckValidationResult[];
}

/**
 * The binder can add some properties to the Props object. This util adds them to the type.
 *
 * A component with check rules, `checks` below v1.0 or `@checks` from v1.0, gets the
 * validation props.
 */
export type ExtendedProps<ComponentProps extends {[key: string]: unknown}> =
  'checks' extends keyof ComponentProps
    ? ComponentProps & CheckProps
    : '@checks' extends keyof ComponentProps
      ? ComponentProps & CheckProps
      : ComponentProps;

/**
 * Utility to convert a component Api Type to the props Type, where the
 * values are wrapped in BoundProperty. This is used to correctly type the props()
 * in a UI component
 *
 * @example
 * export const TextComponentApi = {
 *   name: 'Text',
 *   schema: z.object({
 *     text: z.string(),
 *   })
 *   .strict(),
 * } satisfies ComponentApi;
 * export type TextComponentProps = ComponentApiToProps<typeof TextComponentApi>; // outputs { text: BoundProperty<string>; }
 */
export type ComponentApiToProps<Api extends ComponentApi> = InferredInterfaceToProps<
  ExtendedProps<z.infer<Api['schema']>>
>;
