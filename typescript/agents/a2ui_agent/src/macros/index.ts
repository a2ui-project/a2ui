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
 * The macro API, exported from the package root as the `Macros` namespace. Its value types,
 * such as `Action` and `DynamicString`, have the names of `@a2ui/web_core` types, which the
 * namespace keeps apart.
 */

export {defineMacro, type MacroConfig, type MacroDefinition} from './define-macro.js';
export {
  MacroExpander,
  type MacroExpanderOptions,
  type TransformToTransportOptions,
} from './expander.js';
export {
  type AccessibilityAttributes,
  type Action,
  type ActionEvent,
  type CheckRule,
  type ChildList,
  type DataBinding,
  type DynamicBoolean,
  type DynamicChildList,
  type DynamicNumber,
  type DynamicString,
  type DynamicStringList,
  type DynamicValue,
  type FunctionCall,
} from './parameter-values.js';
export {
  type MacroArgs,
  type MacroInput,
  type MacroParameter,
  type MacroParameters,
  type MacroParameterType,
  param,
  type ParameterOptions,
  type ParameterPresence,
  type StringParameterOptions,
} from './parameters.js';
