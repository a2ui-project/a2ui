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
 * Skill and SkillSet domain objects for A2UI skill packages, including Node.js filesystem export.
 */

import * as fs from 'fs';
import * as path from 'path';

import {A2uiValidationError} from '../errors.js';
import {
  cleanCatalogName,
  resolveCatalogsList,
  Skill,
  type SkillOptions,
  SkillSet as BaseSkillSet,
  validateSkillFilename,
} from './skill-base.js';

export {cleanCatalogName, resolveCatalogsList, Skill, type SkillOptions, validateSkillFilename};

/**
 * Resolves the nearest existing ancestor of `target` (or `target` itself) through any
 * symlinks and checks that it is `outputRoot` or inside it. `outputRoot` must already be
 * resolved. The lexical check in {@link validateSkillFilename} cannot see a symlinked
 * directory under the output directory, and removing or writing through one would reach
 * outside it.
 *
 * @throws {A2uiValidationError} If the resolved path is outside `outputRoot`.
 */
function assertResolvesInside(target: string, outputRoot: string, filename: string): void {
  let existing = target;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const real = fs.realpathSync(existing);
  if (real !== outputRoot && !real.startsWith(outputRoot + path.sep)) {
    throw new A2uiValidationError(
      `Skill filename ${JSON.stringify(filename)} resolves through a symlink to ${JSON.stringify(real)}, outside the output directory.`,
    );
  }
}

/**
 * Collection of Skill objects representing a modular or multi-skill package.
 */
export class SkillSet extends BaseSkillSet {
  /**
   * Exports all skills in the set to the specified output directory on disk.
   *
   * The directory holding each skill file (for example, `{outputDir}/a2ui-core`
   * or `{outputDir}/a2ui-basic`) is removed before writing so no stale files
   * persist. A symlink or file at that path is removed as such, not followed.
   * Unrelated sibling directories and files in `outputDir` are preserved, and
   * `outputDir` itself is never removed.
   *
   * Every filename was checked by {@link validateSkillFilename} when it entered
   * the set, and each skill directory's parent is resolved through symlinks before
   * anything is removed, so nothing here can reach outside `outputDir`.
   *
   * @param outputDir Root directory where skill packages should be written.
   * @returns A dictionary mapping skill filenames to generated markdown content.
   * @throws {A2uiValidationError} If a skill directory's parent is a symlink that
   *     resolves outside `outputDir`. Nothing is removed or written in that case.
   */
  exportToDirectory(outputDir: string): Record<string, string> {
    fs.mkdirSync(outputDir, {recursive: true});
    const outputRoot = fs.realpathSync(outputDir);

    // Check every skill directory before touching any, so a bad one aborts the export whole.
    const skillDirsToClean = new Map<string, string>();
    for (const filename of this.keys()) {
      const dirName = path.dirname(filename);
      if (dirName === '.') continue;
      const skillFolder = path.join(outputDir, dirName);
      assertResolvesInside(path.dirname(skillFolder), outputRoot, filename);
      skillDirsToClean.set(skillFolder, filename);
    }

    for (const skillFolder of skillDirsToClean.keys()) {
      // `rmSync` removes a symlink itself rather than its target.
      fs.rmSync(skillFolder, {recursive: true, force: true});
    }

    const results: Record<string, string> = {};
    for (const [filename, skill] of this.entries()) {
      const filePath = path.join(outputDir, filename);
      fs.mkdirSync(path.dirname(filePath), {recursive: true});
      const markdownText = skill.toMarkdown();
      fs.writeFileSync(filePath, markdownText, 'utf-8');
      results[filename] = markdownText;
    }
    return results;
  }
}
