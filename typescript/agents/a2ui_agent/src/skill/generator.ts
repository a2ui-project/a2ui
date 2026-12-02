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
 * SkillGenerator for compiling InferenceFormat and Catalog into Skill and SkillSet packages.
 */

import {
  type GenerateCatalogSkillOptions,
  type GenerateCoreSkillOptions,
  type GenerateSkillOptions,
  type GenerateSkillSetOptions,
  populateSkillSet,
  SkillGenerator as BaseSkillGenerator,
} from './generator-base.js';
import {SkillSet} from './skill.js';

export {
  type GenerateCatalogSkillOptions,
  type GenerateCoreSkillOptions,
  type GenerateSkillOptions,
  type GenerateSkillSetOptions,
};

/**
 * Compiles InferenceFormat rules and Catalog instances into Skill and SkillSet packages.
 */
export class SkillGenerator extends BaseSkillGenerator {
  /**
   * Generates standard modular skills (`a2ui-core` + 1 skill per catalog) for an inference format.
   *
   * If `catalogs` is not specified, defaults to the catalogs configured on the inference format.
   */
  override generateSkillSet(options: GenerateSkillSetOptions = {}): SkillSet {
    const skillSet = new SkillSet();
    populateSkillSet(this, skillSet, options);
    return skillSet;
  }
}
