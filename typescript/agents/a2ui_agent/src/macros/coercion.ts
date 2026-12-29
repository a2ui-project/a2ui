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

import {ComponentRef} from '../component-tree/component-builder-node.js';
import {A2uiValidationError} from '../internal/web-core.js';
import {MacroDefinition} from './define-macro.js';
import {MacroParameter} from './parameters.js';

type JsonObject = Record<string, unknown>;

/**
 * Turns the arguments of an invocation into the arguments `render` receives.
 *
 * Every argument must match its parameter, in one of the forms `param` lists for it. The
 * shorthands for an action become a full `Action`, and component IDs become
 * `ComponentRef`s. A parameter the invocation leaves out, or sets to `null`, gets its
 * default.
 *
 * @throws {A2uiValidationError} If an argument has no parameter or doesn't match it, or a
 *     required parameter has no argument.
 */
export function coerceArguments(
  macro: MacroDefinition,
  args: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  for (const name of Object.keys(args)) {
    if (!Object.hasOwn(macro.parameters, name)) {
      throw new A2uiValidationError(`Macro '${macro.name}' has no parameter '${name}'.`);
    }
  }
  const coerced: Record<string, unknown> = {};
  for (const [name, parameter] of Object.entries(macro.parameters)) {
    const value = args[name];
    if (value === undefined || value === null) {
      if (parameter.presence === 'required') {
        throw new A2uiValidationError(`Macro '${macro.name}' requires parameter '${name}'.`);
      }
      coerced[name] = parameter.default;
      continue;
    }
    coerced[name] = coerceValue(value, parameter, `'${name}' of macro '${macro.name}'`);
  }
  return coerced;
}

function coerceValue(value: unknown, parameter: MacroParameter, where: string): unknown {
  const mismatch = (expected: string) =>
    new A2uiValidationError(
      `Parameter ${where} expects ${expected}, got ${JSON.stringify(value)}.`,
    );
  switch (parameter.type) {
    case 'string':
      if (typeof value !== 'string') throw mismatch('a string');
      if (parameter.enum !== undefined && !parameter.enum.includes(value)) {
        throw mismatch(`one of ${JSON.stringify(parameter.enum)}`);
      }
      return value;
    case 'integer':
      if (!Number.isInteger(value)) throw mismatch('an integer');
      return value;
    case 'number':
      if (!isFiniteNumber(value)) throw mismatch('a number');
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') throw mismatch('a boolean');
      return value;
    case 'component':
      if (typeof value !== 'string') throw mismatch('a component ID');
      return new ComponentRef(value);
    case 'componentList':
      if (!isStringArray(value)) throw mismatch('a list of component IDs');
      return value.map(id => new ComponentRef(id));
    case 'childList':
      if (isStringArray(value)) {
        return value.map(id => new ComponentRef(id));
      }
      if (!isDynamicChildList(value)) {
        throw mismatch('a list of component IDs or a {path, componentId} template');
      }
      return {path: value.path, componentId: new ComponentRef(value.componentId)};
    case 'action': {
      const action = toAction(value);
      if (action === undefined) throw mismatch('an action');
      return action;
    }
    case 'dynamicString':
      if (!isDynamicString(value)) throw mismatch('a dynamic string');
      return value;
    case 'dynamicNumber':
      if (!isFiniteNumber(value) && !isBindingOrCall(value)) throw mismatch('a dynamic number');
      return value;
    case 'dynamicBoolean':
      if (typeof value !== 'boolean' && !isBindingOrCall(value)) {
        throw mismatch('a dynamic boolean');
      }
      return value;
    case 'dynamicStringList':
      if (!isStringArray(value) && !isBindingOrCall(value)) {
        throw mismatch('a dynamic string list');
      }
      return value;
    case 'dynamicValue':
      // Bindings, calls and literals all pass as written. A `{path}` or `{call}` object
      // stays a literal object, since v1.0 binds only with `@path` and calls with `@call`.
      return value;
    case 'checkRuleList':
      if (!Array.isArray(value) || !value.every(isCheckRule)) {
        throw mismatch('a list of check rules');
      }
      return value;
    case 'accessibility':
      if (!isAccessibilityAttributes(value)) {
        throw mismatch('accessibility attributes');
      }
      return value;
  }
}

/** Checks each accessibility attribute's value against its type in `common_types.json`. */
const ACCESSIBILITY_ATTRIBUTES: Readonly<Record<string, (value: unknown) => boolean>> = {
  label: isDynamicString,
  description: isDynamicString,
  live: value => value === 'off' || value === 'polite' || value === 'assertive',
  hidden: value => typeof value === 'boolean' || isBindingOrCall(value),
};

function isAccessibilityAttributes(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    Object.entries(value).every(
      ([key, attribute]) =>
        Object.hasOwn(ACCESSIBILITY_ATTRIBUTES, key) && ACCESSIBILITY_ATTRIBUTES[key](attribute),
    )
  );
}

/**
 * Turns the forms a model writes for an action into an `Action`: an event name, an event
 * body (`{name, context, userMessage}`), `{event: name, ...}` with the event body's other
 * fields beside it, or a function call (`{'@call': ...}`). A full `Action`, which has only
 * `event` or only `functionCall`, is kept.
 *
 * @return The action, or `undefined` if `value` is none of these.
 */
function toAction(value: unknown): JsonObject | undefined {
  if (typeof value === 'string') {
    return {event: {name: value}};
  }
  if (!isJsonObject(value)) {
    return undefined;
  }
  const {event, functionCall, ...rest} = value;
  const hasSiblings = Object.keys(rest).length > 0;
  if (functionCall !== undefined) {
    return event === undefined && !hasSiblings && isFunctionCall(functionCall) ? value : undefined;
  }
  if (typeof event === 'string') {
    const body = {...rest, name: event};
    return isActionEvent(body) ? {event: body} : undefined;
  }
  if (event !== undefined) {
    return !hasSiblings && isActionEvent(event) ? value : undefined;
  }
  if (isFunctionCall(value)) {
    return {functionCall: value};
  }
  return isActionEvent(value) ? {event: value} : undefined;
}

const ACTION_EVENT_KEYS: ReadonlySet<string> = new Set(['name', 'context', 'userMessage']);

function isActionEvent(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    typeof value['name'] === 'string' &&
    Object.keys(value).every(key => ACTION_EVENT_KEYS.has(key)) &&
    (value['context'] === undefined || isJsonObject(value['context'])) &&
    (value['userMessage'] === undefined || isDynamicString(value['userMessage']))
  );
}

function isCheckRule(value: unknown): boolean {
  return (
    isJsonObject(value) &&
    isBindingOrCall(value['condition']) &&
    (value['message'] === undefined || typeof value['message'] === 'string')
  );
}

function isDynamicChildList(value: unknown): value is {path: string; componentId: string} {
  return (
    isJsonObject(value) &&
    Object.keys(value).length === 2 &&
    typeof value['path'] === 'string' &&
    typeof value['componentId'] === 'string'
  );
}

/** Whether `value` is a data binding (`{'@path': ...}`) or a function call. */
function isBindingOrCall(value: unknown): boolean {
  return isFunctionCall(value) || isDataBinding(value);
}

function isDataBinding(value: unknown): boolean {
  return (
    isJsonObject(value) && Object.keys(value).length === 1 && typeof value['@path'] === 'string'
  );
}

const FUNCTION_CALL_KEYS: ReadonlySet<string> = new Set(['@call', 'args', 'catalogId']);

function isFunctionCall(value: unknown): value is JsonObject {
  return (
    isJsonObject(value) &&
    typeof value['@call'] === 'string' &&
    value['@call'] !== '' &&
    Object.keys(value).every(key => FUNCTION_CALL_KEYS.has(key)) &&
    (value['args'] === undefined || isJsonObject(value['args'])) &&
    (value['catalogId'] === undefined || typeof value['catalogId'] === 'string')
  );
}

function isDynamicString(value: unknown): boolean {
  return typeof value === 'string' || isBindingOrCall(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
