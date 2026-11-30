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

/** Registered server actions and follow-up contracts for the Astronomy Discoveries MCP App. */

import {z} from 'zod';

export const VERDICT_VALUES = ['Confirmed', 'Candidate', 'Needs Vetting'] as const;

export const ACTIONS = {
  lock_best_period: {
    description:
      'Locks the observer fine-tuned trial period onto the discovery record and updates the status note.',
    argsSchema: {
      targetId: z.string().min(1).describe('Discovery target identifier ($/id).'),
      trialPeriod: z
        .number()
        .positive()
        .describe('Observer fine-tuned orbital or pulsation period in days ($/trialPeriod).'),
    },
  },
  set_verdict: {
    description:
      'Records the observer verification verdict (Confirmed, Candidate, or Needs Vetting) and updates the submission footer.',
    argsSchema: {
      targetId: z.string().min(1).describe('Discovery target identifier ($/id).'),
      verdict: z.enum(VERDICT_VALUES).describe('Verification verdict ($/verdict).'),
      trialPeriod: z
        .number()
        .nullable()
        .optional()
        .describe('Optional fine-tuned trial period in days ($/trialPeriod).'),
      trialZ: z
        .number()
        .optional()
        .describe('Optional fine-tuned spectroscopic redshift z ($/trialZ).'),
    },
  },
} as const;

export const FOLLOW_UPS = {
  draft_discovery_report: {
    description: 'Asks the host agent to draft a formal astronomical discovery submission report.',
    template:
      'Draft a formal {registryName} discovery verification report for {designation} ({catalogId}) with status {verdict}, summarizing the observational evidence and recommended follow-up observations.',
    argsSchema: {
      designation: z
        .string()
        .min(1)
        .describe('Primary astronomical designation ($/meta/designation).'),
      catalogId: z.string().min(1).describe('Survey catalog identifier ($/meta/catalogId).'),
      registryName: z
        .string()
        .min(1)
        .describe('Target astronomical registry name ($/meta/registryName).'),
      verdict: z.string().min(1).describe('Current verification verdict ($/verdict).'),
    },
    maxValueLength: 100,
  },
} as const;
