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

import {NgZone, Type, reflectComponentType} from '@angular/core';
import {
  type A2uiMetadata,
  type ComponentNode,
  effect as webCoreEffect,
  getValue,
} from '@a2ui/web_core';
import type {BoundProperty} from './types';

/** Options for subscribing an Angular host to reactive `ComponentNode.props` changes. */
export interface SubscribeToNodePropsOptions {
  readonly node: ComponentNode;
  readonly ngZone?: NgZone | null;
  readonly getBoundProps: () => Record<string, BoundProperty> | undefined;
  readonly onValuesChanged: () => void;
  readonly onKeysChanged: () => void;
}

/** Options for subscribing an Angular host to reactive `ComponentNode.metadata` changes. */
export interface SubscribeToNodeMetadataOptions {
  readonly node: ComponentNode;
  readonly ngZone?: NgZone | null;
  readonly onMetadataChanged: (metadata: A2uiMetadata | undefined) => void;
}

/**
 * Returns `true` when `nextProps` has the exact same bound property keys and raw definitions
 * as `boundProps`, so existing property signals can update in place without rebinding.
 */
export function hasSameBoundKeys(
  boundProps: Record<string, BoundProperty> | undefined,
  nextProps: Record<string, unknown>,
  rawProps?: Record<string, unknown>,
): boolean {
  if (!boundProps) return false;
  const boundKeys = Object.keys(boundProps);
  const nextKeys = Object.keys(nextProps);
  if (boundKeys.length !== nextKeys.length) return false;
  return nextKeys.every(
    key =>
      Object.prototype.hasOwnProperty.call(boundProps, key) &&
      (!rawProps || boundProps[key].raw === rawProps[key]),
  );
}

/**
 * Returns `true` when the Angular component declares a `'metadata'` input.
 */
export function componentAcceptsMetadata(type: Type<unknown> | null | undefined): boolean {
  if (!type) return false;
  const mirror = reflectComponentType(type);
  return mirror?.inputs.some(i => i.templateName === 'metadata') ?? false;
}

/**
 * Subscribes to `node.props` and dispatches either `onValuesChanged` (when existing bound keys
 * and raw definitions are unchanged) or `onKeysChanged` (when rebinding is required).
 */
export function subscribeToNodeProps(options: SubscribeToNodePropsOptions): () => void {
  let lastProps = getValue(options.node.props);
  return webCoreEffect(() => {
    const nextProps = getValue(options.node.props);
    if (nextProps === lastProps) return;
    lastProps = nextProps;
    const notify = () => {
      if (
        hasSameBoundKeys(
          options.getBoundProps(),
          nextProps,
          options.node.context?.componentModel.properties,
        )
      ) {
        options.onValuesChanged();
      } else {
        options.onKeysChanged();
      }
    };
    if (options.ngZone) {
      options.ngZone.run(notify);
    } else {
      notify();
    }
  });
}

/**
 * Subscribes to `node.metadata` and notifies `onMetadataChanged` inside `ngZone` when present.
 */
export function subscribeToNodeMetadata(options: SubscribeToNodeMetadataOptions): () => void {
  let lastMeta = getValue(options.node.metadata);
  return webCoreEffect(() => {
    const nextMeta = getValue(options.node.metadata);
    if (nextMeta === lastMeta) return;
    lastMeta = nextMeta;
    const notify = () => {
      options.onMetadataChanged(nextMeta);
    };
    if (options.ngZone) {
      options.ngZone.run(notify);
    } else {
      notify();
    }
  });
}
