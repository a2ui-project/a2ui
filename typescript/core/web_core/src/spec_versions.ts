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
 * Standard protocol versions supported by the A2UI specification and runtime.
 */
export const SpecVersion = {
  V0_8: 'v0.8',
  V0_9: 'v0.9',
  V0_9_1: 'v0.9.1',
  V1_0: '1.0',
} as const;

export type SpecVersion = (typeof SpecVersion)[keyof typeof SpecVersion];
