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
 * Wires `verify_celestial_discovery`, in-place server actions (`lock_best_period`,
 * `set_verdict`), and the `draft_discovery_report` follow-up into an `@a2ui/embed`
 * MCP server, registering all actions BEFORE building the `@a2ui/agent` composer
 * so `app.describeActions()` auto-generates the exact action contract.
 */

import {readFileSync} from 'node:fs';

import type {CatalogSchemaFile} from '@a2ui/embed/contract';
import {createA2uiApp, type A2uiApp, type A2uiToolOutput} from '@a2ui/embed/mcp/server';
import type {AgentToRendererMessage} from '@a2ui/web_core/v1_0';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';

import {ASTRO_CATALOG_ID} from './catalog/catalog_id.js';
import type {AstroDiscoveryData, DiscoveryCategory} from './catalog/model.js';
import {updateData, type A2uiMessage} from './compose/a2ui.js';
import {
  createAgentExpressComposer,
  createExpressLlmFromEnv,
  type ExpressLlmClient,
} from './compose/agent_express_composer.js';
import {ACTIONS, FOLLOW_UPS} from './compose/events.js';
import {appHtmlPath, catalogSchemaPath, loadEnvFile} from './config.js';
import {
  analyzeObservationInput,
  getCuratedDiscovery,
  listCuratedTargets,
  type AnalyzeObservationInput,
} from './domain/analyzer.js';
import type {CuratedDiscoveryId} from './domain/datasets.js';
import {TAIL_HOIST_RULE, VERIFY_CELESTIAL_DISCOVERY_TOOL} from './tools.js';

export const SERVER_INSTRUCTIONS = [
  'Interactive Astronomy Discovery Verification Workbench MCP App supporting variable stars / eclipsing binaries, transiting exoplanets, moving Solar System bodies (asteroids/NEOs), optical transients / supernovae, and compact stellar remnants (white dwarfs), plus custom user-supplied observational datasets.',
  'Call verify_celestial_discovery whenever the user wants to inspect, phase-fold, vet, classify, blink, or prepare a registry submission (VSX, ExoFOP, MPC ADES, TNS, Gaia DR3) for an astronomical discovery or raw observational data.',
  TAIL_HOIST_RULE,
].join('\n');

const CATEGORY_DEFAULT_TARGET: Record<DiscoveryCategory, CuratedDiscoveryId> = {
  variable_binary: 'emont_v1',
  exoplanet: 'toi_6412_b',
  solar_system: 'neo_2026_ux4',
  transient: 'sn_2026abx',
  compact_remnant: 'wd_j1914',
};

function toAgentMessages(messages: readonly A2uiMessage[]): AgentToRendererMessage[] {
  return messages as unknown as AgentToRendererMessage[];
}

function resolveTargetDiscovery(args: {
  readonly target?: string;
  readonly prompt?: string;
  readonly category?: DiscoveryCategory;
  readonly designation?: string;
  readonly catalog_id?: string;
  readonly ra_j2000?: string;
  readonly dec_j2000?: string;
  readonly period_days?: number;
  readonly y_mode?: AnalyzeObservationInput['y_mode'];
  readonly photometry_points?: AnalyzeObservationInput['photometry_points'];
  readonly rv_points?: AnalyzeObservationInput['rv_points'];
  readonly spectrum_points?: AnalyzeObservationInput['spectrum_points'];
  readonly spectrum_template?: AnalyzeObservationInput['spectrum_template'];
  readonly redshift_z?: number;
  readonly ejecta_kms?: number;
  readonly astrometry_epochs?: AnalyzeObservationInput['astrometry_epochs'];
  readonly sky_mode?: AnalyzeObservationInput['sky_mode'];
  readonly gaia_params?: AnalyzeObservationInput['gaia_params'];
  readonly vetting?: Omit<
    NonNullable<AnalyzeObservationInput['vetting']>,
    'oddCurve' | 'evenCurve'
  > & {
    readonly oddCurve: readonly (readonly number[])[];
    readonly evenCurve: readonly (readonly number[])[];
  };
}): AstroDiscoveryData | null {
  const hasRawData = Boolean(
    (args.photometry_points && args.photometry_points.length > 0) ||
    (args.rv_points && args.rv_points.length > 0) ||
    (args.spectrum_points && args.spectrum_points.length > 0) ||
    (args.astrometry_epochs && args.astrometry_epochs.length > 0) ||
    args.gaia_params ||
    args.vetting,
  );

  if (hasRawData) {
    const vetting = args.vetting
      ? {
          ...args.vetting,
          oddCurve: args.vetting.oddCurve.map(
            pair => [pair[0] ?? 0, pair[1] ?? 0] as [number, number],
          ),
          evenCurve: args.vetting.evenCurve.map(
            pair => [pair[0] ?? 0, pair[1] ?? 0] as [number, number],
          ),
        }
      : undefined;
    return analyzeObservationInput({
      target_id: args.target,
      designation: args.designation ?? args.target,
      catalog_id: args.catalog_id,
      category: args.category,
      ra_j2000: args.ra_j2000,
      dec_j2000: args.dec_j2000,
      period_days: args.period_days,
      y_mode: args.y_mode,
      photometry_points: args.photometry_points,
      rv_points: args.rv_points,
      spectrum_points: args.spectrum_points,
      spectrum_template: args.spectrum_template,
      redshift_z: args.redshift_z,
      ejecta_kms: args.ejecta_kms,
      astrometry_epochs: args.astrometry_epochs,
      sky_mode: args.sky_mode,
      gaia_params: args.gaia_params,
      vetting,
    });
  }

  if (args.target?.trim()) {
    const matched = getCuratedDiscovery(args.target);
    if (matched) return matched;
    if (args.category) {
      return getCuratedDiscovery(CATEGORY_DEFAULT_TARGET[args.category]);
    }
    return null;
  }

  if (args.category) {
    return getCuratedDiscovery(CATEGORY_DEFAULT_TARGET[args.category]);
  }

  if (args.prompt?.trim()) {
    const fromPrompt = getCuratedDiscovery(args.prompt);
    if (fromPrompt) return fromPrompt;
  }

  return getCuratedDiscovery('emont_v1');
}

export interface CreateServerOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly llm?: ExpressLlmClient;
}

export function createServer(options: CreateServerOptions = {}): {
  server: McpServer;
  app: A2uiApp;
} {
  const env = options.env ?? process.env;
  loadEnvFile(env);
  const llm = options.llm ?? createExpressLlmFromEnv(env);

  const server = new McpServer(
    {name: 'a2ui-embed-astro', version: '0.1.0'},
    {instructions: SERVER_INSTRUCTIONS},
  );

  const catalogSchemaFile = JSON.parse(
    readFileSync(catalogSchemaPath(env), 'utf8'),
  ) as CatalogSchemaFile;
  if (!catalogSchemaFile.catalogs[ASTRO_CATALOG_ID]) {
    throw new Error(`${catalogSchemaPath(env)} has no schema for ${ASTRO_CATALOG_ID}.`);
  }

  const app = createA2uiApp(server, {
    html: appHtmlPath(env),
    catalogSchema: catalogSchemaFile,
    resourceName: 'Astronomy Discovery Workbench',
  });

  const targetLabelsById = new Map<string, string>();

  function resolveTargetLabel(targetId: string): string {
    const remembered = targetLabelsById.get(targetId);
    if (remembered) return remembered;
    const curated = getCuratedDiscovery(targetId);
    return curated?.meta.designation ?? targetId;
  }

  // Register ALL server actions & follow-ups BEFORE building the @a2ui/agent composer
  // so app.describeActions() automatically injects the exact action contract into the prompt.
  app.action(
    'lock_best_period',
    {
      description: ACTIONS.lock_best_period.description,
      argsSchema: ACTIONS.lock_best_period.argsSchema,
    },
    async (args, {surfaceId}) => {
      const roundedPeriod = Math.round(args.trialPeriod * 1e7) / 1e7;
      const label = resolveTargetLabel(args.targetId);
      const note = `Locked period P = ${roundedPeriod.toFixed(7)} d for ${label}`;
      const updates: A2uiMessage[] = [
        updateData(surfaceId, '/trialPeriod', roundedPeriod),
        updateData(surfaceId, '/statusNote', note),
      ];
      return {text: note, a2ui: toAgentMessages(updates)};
    },
  );

  app.action(
    'set_verdict',
    {
      description: ACTIONS.set_verdict.description,
      argsSchema: ACTIONS.set_verdict.argsSchema,
    },
    async (args, {surfaceId}) => {
      const label = resolveTargetLabel(args.targetId);
      const qualifiers: string[] = [];
      const updates: A2uiMessage[] = [updateData(surfaceId, '/verdict', args.verdict)];

      if (
        typeof args.trialPeriod === 'number' &&
        Number.isFinite(args.trialPeriod) &&
        args.trialPeriod > 0
      ) {
        const roundedPeriod = Math.round(args.trialPeriod * 1e7) / 1e7;
        updates.push(updateData(surfaceId, '/trialPeriod', roundedPeriod));
        qualifiers.push(`P = ${roundedPeriod.toFixed(5)} d`);
      }

      if (typeof args.trialZ === 'number' && Number.isFinite(args.trialZ) && args.trialZ !== 0) {
        const roundedZ = Math.round(args.trialZ * 1e5) / 1e5;
        updates.push(updateData(surfaceId, '/trialZ', roundedZ));
        qualifiers.push(`z = ${roundedZ.toFixed(4)}`);
      }

      const suffix = qualifiers.length > 0 ? ` (${qualifiers.join(', ')})` : '';
      const note = `Verdict recorded: ${args.verdict} · ${label}${suffix}`;
      updates.push(updateData(surfaceId, '/statusNote', note));
      return {text: note, a2ui: toAgentMessages(updates)};
    },
  );

  app.followUp('draft_discovery_report', {
    description: FOLLOW_UPS.draft_discovery_report.description,
    template: FOLLOW_UPS.draft_discovery_report.template,
    argsSchema: FOLLOW_UPS.draft_discovery_report.argsSchema,
    maxValueLength: FOLLOW_UPS.draft_discovery_report.maxValueLength,
  });

  const actionInstructions = app.describeActions();
  const expressComposer = createAgentExpressComposer({
    catalogSchemaFile,
    actionInstructions,
    ...(llm ? {llm} : {}),
  });

  app.tool(
    VERIFY_CELESTIAL_DISCOVERY_TOOL.name,
    VERIFY_CELESTIAL_DISCOVERY_TOOL.config,
    async (args): Promise<A2uiToolOutput> => {
      const discovery = resolveTargetDiscovery(args);
      if (!discovery) {
        const available = listCuratedTargets()
          .map(t => `- ${t.designation} (${t.catalogId}, id="${t.id}", ${t.categoryLabel})`)
          .join('\n');
        return {
          text: [
            `No curated discovery matched target "${args.target ?? ''}". Pass one of the curated targets below or supply custom observational arrays (photometry_points, rv_points, spectrum_points, astrometry_epochs, gaia_params):`,
            available,
            TAIL_HOIST_RULE,
          ].join('\n'),
        };
      }

      targetLabelsById.set(discovery.id, discovery.meta.designation);

      const composed = await expressComposer.composeDiscovery(
        discovery,
        {prompt: args.prompt},
        messages => app.validate(messages),
      );

      const check = app.validate(composed.a2ui);
      if (!check.ok) {
        throw new Error(`Invalid A2UI composition: ${check.errors.map(e => e.message).join('; ')}`);
      }

      return {
        text: composed.text,
        a2ui: toAgentMessages(composed.a2ui),
      };
    },
  );

  return {server, app};
}
