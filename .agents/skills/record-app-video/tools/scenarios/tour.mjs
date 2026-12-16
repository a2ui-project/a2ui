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
 * Shows any app: waits for it to load, scrolls down through it and back up.
 *
 * The default scenario of record.mjs, for an app that has no scenario of its
 * own. Arguments: `--steps <n>`, the wheel steps to scroll each way, 12 by
 * default.
 *
 * @param {import('../record.mjs').Context} ctx
 */
export default async function tour({args, note, beat, shot, scroll}) {
  const steps = args.includes('--steps') ? Number(args[args.indexOf('--steps') + 1]) : 12;
  if (!Number.isInteger(steps) || steps <= 0) {
    throw new Error('--steps takes a positive whole number of wheel steps.');
  }
  await beat(2500);
  await shot();
  note('scrolls down');
  await scroll(steps);
  await beat(1500);
  await shot();
  note('scrolls back up');
  await scroll(-steps);
  await beat(2000);
}
