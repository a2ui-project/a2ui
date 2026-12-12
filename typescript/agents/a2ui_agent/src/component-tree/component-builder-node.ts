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

/** The properties of a `ComponentBuilderNode`: the wire properties of its component. */
export interface ComponentBuilderNodeProperties {
  component: string;
  /** Leave it out to have an ID allocated. */
  id?: string;
  [property: string]: unknown;
}

/**
 * A component of a tree that `flattenComponentTree` turns into the flat component list of
 * `updateComponents`.
 *
 * A property may hold another node, directly, in an array, or inside a plain object such
 * as `{path, componentId}`. Only instances of this class count as nodes: a plain object
 * with a `component` property is a value like any other.
 */
export class ComponentBuilderNode {
  [property: string]: unknown;
  readonly component: string;
  readonly id: string | undefined;

  constructor(properties: ComponentBuilderNodeProperties) {
    Object.assign(this, properties);
    this.component = properties.component;
    this.id = properties.id;
  }
}

/**
 * A component that is already on the surface, outside the tree. In a slot it becomes its
 * ID, which `flattenComponentTree` keeps as it is and never emits.
 */
export class ComponentRef extends ComponentBuilderNode {
  declare readonly id: string;

  constructor(id: string) {
    super({component: '', id});
  }
}
