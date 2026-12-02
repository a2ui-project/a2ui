// Copyright 2024 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {describe, it, test, expect, beforeEach, afterEach, vi} from 'vitest';
import {basicCatalog} from '@a2ui/lit/v0_9';
import type {A2UILayoutEditor} from '../app.js';
import {playgroundConfig} from '../configs/playground.js';
import {playgroundThemeSheet} from '../theme/playground-theme.js';
import type {PlaygroundMode, PlaygroundTurnTrace} from '../types/inspector.js';

/**
 * Smoke test to ensure that the Vite dev server compilation pipeline correctly
 * transpiles Lit decorators. In Vite 8, a target compilation bug can cause
 * esbuild to serve uncompiled Stage-3 class decorators raw to the browser,
 * resulting in runtime SyntaxErrors.
 */
/**
 * Vite dev server compilation under JSDOM can be slow during cold runs,
 * particularly on CI environments. We use an increased timeout of 30 seconds
 * to prevent sporadic/flaky test timeouts.
 */
const VITE_COMPILE_TIMEOUT = 30000;

function makeSmokeTrace(
  query: string,
  mode: PlaygroundMode,
  backend: string,
  modelId: string,
  options?: {stage1Source?: 'direct_tool' | 'pasted_json'; includeDecisionInput?: boolean},
): PlaygroundTurnTrace {
  return {
    schemaVersion: 1,
    turn: 1,
    query,
    activeMode: mode,
    compare: false,
    stage1: {
      source: options?.stage1Source ?? 'direct_tool',
      model: 'playground',
      llmCalls: 0,
      latencyMs: 1,
      promptTokens: 0,
      outputTokens: 0,
      rawText: null,
      toolName: null,
      toolArgs: null,
      block: null,
      error: null,
    },
    candidates: [
      {
        mode,
        surfaceId: 'main',
        ok: true,
        error: null,
        metrics: {
          backend,
          modelId,
          llmCalls: 0,
          decisionLatencyMs: 1,
          totalLatencyMs: 1,
          decisionCalls: 0,
          promptTokens: 0,
          outputTokens: 0,
          cacheHit: false,
        },
        decisionInput: options?.includeDecisionInput
          ? {
              backendKind: backend,
              modelId,
              endpointUrl: null,
              wireFormat: backend === 'gemini' ? 'gemini_decisions' : 'in_process',
              decisionCalls: 0,
              cacheHit: false,
              shapeSignature: null,
              contextJson: '{}',
              questionCount: 0,
              questions: [],
              wireRequest: null,
            }
          : null,
        decisionOutput: null,
        llmStage2: null,
        wireOutput: {
          surfaceId: 'main',
          operation: 'create_surface',
          messageCount: 0,
          messageKinds: [],
          messages: [],
          decompiledExpress: '',
        },
      },
    ],
  };
}

test(
  'a2ui-shell compiles and registers without syntax errors',
  async () => {
    const mod = await import('../app.js');
    expect(mod.A2UILayoutEditor).toBeDefined();
    expect(customElements.get('a2ui-shell')).toBeDefined();
  },
  VITE_COMPILE_TIMEOUT,
);

describe('a2ui-shell layout and inspector integration', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.body.innerHTML = '';
    document.adoptedStyleSheets = [];
    window.history.replaceState({}, '', '/');
  });

  it('renders <playground-inspector> by default at / and toggles/resets cleanly', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    expect(el.hasAttribute('inspector-layout')).toBe(true);
    const inspector = el.shadowRoot?.querySelector('playground-inspector') as
      | (HTMLElement & {trace: unknown})
      | null;
    expect(inspector).not.toBeNull();
    // Floating drawer toggle is hidden while the inspector panel is open
    expect(el.shadowRoot?.querySelector('.inspector-drawer-toggle')).toBeNull();

    // Click the "x" close button inside the inspector panel header
    const closeBtn = inspector!.shadowRoot?.querySelector<HTMLButtonElement>(
      '[data-testid="toggle-inspector"]',
    );
    expect(closeBtn).not.toBeNull();
    expect(closeBtn!.textContent).toContain('close');
    closeBtn!.click();
    await el.updateComplete;
    expect(el.hasAttribute('inspector-collapsed')).toBe(true);
    expect(el.shadowRoot?.querySelector('playground-inspector')).toBeNull();

    // Re-open via the floating Show Inspector button that appears when collapsed
    const toggleBtn = el.shadowRoot?.querySelector('.inspector-drawer-toggle') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.textContent).toContain('Show Inspector');
    toggleBtn.click();
    await el.updateComplete;
    expect(el.hasAttribute('inspector-collapsed')).toBe(false);
    expect(el.shadowRoot?.querySelector('.inspector-drawer-toggle')).toBeNull();
    const reopened = el.shadowRoot?.querySelector('playground-inspector') as
      | (HTMLElement & {trace: PlaygroundTurnTrace | null})
      | null;
    expect(reopened).not.toBeNull();

    // Seed non-default mode, non-null trace, active surface, and contextId before reset.
    const internal = el as unknown as {
      _activeMode: string;
      _trace: PlaygroundTurnTrace | null;
      _processor: {
        processMessages: (msgs: unknown[]) => void;
        model: {surfacesMap: Map<string, unknown>};
      };
      _a2uiClient: {
        resetSession: () => void;
        contextId: string | null;
      };
    };
    const resetSpy = vi.spyOn(internal._a2uiClient, 'resetSession');
    internal._activeMode = 'binder';
    internal._processor.processMessages([
      {version: 'v0.9', createSurface: {surfaceId: 'main', catalogId: basicCatalog.id}},
    ]);
    internal._trace = {
      schemaVersion: 1,
      turn: 1,
      query: 'test',
      compare: false,
      activeMode: 'binder',
      stage1: {
        source: 'direct_tool',
        model: null,
        llmCalls: 0,
        latencyMs: 1,
        promptTokens: 0,
        outputTokens: 0,
        rawText: null,
        toolName: null,
        toolArgs: null,
        block: null,
        error: null,
      },
      candidates: [],
    };
    await el.updateComplete;
    expect(reopened!.trace).not.toBeNull();
    expect(internal._processor.model.surfacesMap.size).toBe(1);

    // Dispatch reset-session event
    reopened!.dispatchEvent(new CustomEvent('reset-session', {bubbles: true, composed: true}));
    await el.updateComplete;
    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(reopened!.trace).toBeNull();
    expect(internal._activeMode).toBe('cascade');
    expect(internal._processor.model.surfacesMap.size).toBe(0);
    expect(internal._a2uiClient.contextId).toBeNull();
  });

  it('omits <playground-inspector> when inspector is disabled in config', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    el.config = {...playgroundConfig, inspector: false};
    document.body.appendChild(el);
    await el.updateComplete;

    expect(el.hasAttribute('inspector-layout')).toBe(false);
    expect(el.shadowRoot?.querySelector('playground-inspector')).toBeNull();
  });

  it('prunes main surface when switching to turn-* render surfaces but preserves main on status cards', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    const internal = el as unknown as {
      _processor: {
        processMessages: (msgs: unknown[]) => void;
        getRendererCapabilities: (opts: {versions: string[]}) => {supportedCatalogIds: string[]};
        model: {surfacesMap: Map<string, unknown>};
      };
      _a2uiClient: {
        sendTurn: (msg: unknown) => Promise<{messages: unknown[]; trace: null; contextId: string}>;
      };
    };

    const catalogId = basicCatalog.id;
    const turns: unknown[][] = [
      [{version: 'v0.9', createSurface: {surfaceId: 'main', catalogId}}],
      [{version: 'v0.9', createSurface: {surfaceId: 'turn-1-status', catalogId}}],
      [{version: 'v0.9', createSurface: {surfaceId: 'turn-2-decision', catalogId}}],
    ];
    internal._a2uiClient.sendTurn = async () => ({
      messages: turns.shift() ?? [],
      trace: null,
      contextId: 'ctx-1',
    });

    const quickActionBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('.quick-action-btn');
    expect(quickActionBtn).not.toBeNull();
    if (!quickActionBtn) {
      throw new Error('Expected .quick-action-btn in shadowRoot');
    }

    // Turn 1 creates 'main'
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual(['main']);

    // Turn 2 creates 'turn-1-status' (slash command card) and preserves 'main'
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual([
      'main',
      'turn-1-status',
    ]);

    // Turn 3 creates 'turn-2-decision' (compare/express render surface) and prunes both 'main' and 'turn-1-status' (M3)
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual(['turn-2-decision']);
  });

  it('preserves active turn-* render surfaces on slash-command status and empty batches', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    const internal = el as unknown as {
      _processor: {
        model: {surfacesMap: Map<string, unknown>};
      };
      _a2uiClient: {
        sendTurn: (msg: unknown) => Promise<{messages: unknown[]; trace: null; contextId: string}>;
      };
    };

    const catalogId = basicCatalog.id;
    const turns: unknown[][] = [
      [{version: 'v0.9', createSurface: {surfaceId: 'turn-1-decision', catalogId}}],
      [{version: 'v0.9', createSurface: {surfaceId: 'turn-2-status', catalogId}}],
      [],
      [{version: 'v0.9', createSurface: {surfaceId: 'main', catalogId}}],
    ];
    internal._a2uiClient.sendTurn = async () => ({
      messages: turns.shift() ?? [],
      trace: null,
      contextId: 'ctx-1',
    });

    const quickActionBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('.quick-action-btn');
    if (!quickActionBtn) {
      throw new Error('Expected .quick-action-btn in shadowRoot');
    }

    // Turn 1 creates a non-status turn-* render surface.
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual(['turn-1-decision']);

    // Turn 2 creates a slash-command status card; turn-1-decision must remain intact.
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual([
      'turn-1-decision',
      'turn-2-status',
    ]);

    // Turn 3 returns an empty batch; both existing surfaces must be preserved.
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual([
      'turn-1-decision',
      'turn-2-status',
    ]);

    // Turn 4 targets 'main'; both turn-* surfaces are pruned.
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual(['main']);
  });

  it('removes playgroundThemeSheet from adoptedStyleSheets on unmount and config switch', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    expect(document.adoptedStyleSheets).toContain(playgroundThemeSheet);
    if (el.shadowRoot && Array.isArray(el.shadowRoot.adoptedStyleSheets)) {
      expect(el.shadowRoot.adoptedStyleSheets).toContain(playgroundThemeSheet);
    }

    // Switching to a config without cssOverrides removes playgroundThemeSheet.
    el.config = {...playgroundConfig, cssOverrides: undefined};
    await el.updateComplete;
    expect(document.adoptedStyleSheets).not.toContain(playgroundThemeSheet);

    // Switch back to playgroundConfig, then unmount; playgroundThemeSheet must be cleaned up.
    el.config = playgroundConfig;
    await el.updateComplete;
    expect(document.adoptedStyleSheets).toContain(playgroundThemeSheet);
    if (el.shadowRoot && Array.isArray(el.shadowRoot.adoptedStyleSheets)) {
      expect(el.shadowRoot.adoptedStyleSheets).toContain(playgroundThemeSheet);
    }

    el.remove();
    expect(document.adoptedStyleSheets).not.toContain(playgroundThemeSheet);
    if (el.shadowRoot && Array.isArray(el.shadowRoot.adoptedStyleSheets)) {
      expect(el.shadowRoot.adoptedStyleSheets).not.toContain(playgroundThemeSheet);
    }
  });

  it('renders header mode/backend pills and syncs active state from trace', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    const sentPayloads: unknown[] = [];
    const internal = el as unknown as {
      _a2uiClient: {
        sendTurn: (message: unknown) => Promise<{messages: unknown[]; trace?: PlaygroundTurnTrace}>;
      };
    };
    internal._a2uiClient.sendTurn = async (message: unknown) => {
      sentPayloads.push(message);
      return {
        messages: [],
        trace: makeSmokeTrace('/mode binder', 'binder', 'gemini', 'gemini-decision-1', {
          includeDecisionInput: true,
        }),
      };
    };

    const explainerBefore = el.shadowRoot?.querySelector('[data-testid="mode-explainer"]');
    expect(explainerBefore?.textContent).toContain('Cascade Mode');
    const quickLabelsBefore = Array.from(
      el.shadowRoot?.querySelectorAll('.quick-action-btn') ?? [],
    ).map(b => b.textContent?.trim());
    expect(quickLabelsBefore).toContain('Host Health');
    expect(quickLabelsBefore).not.toContain('Bug Report');

    const rpcBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-mode="rpc"]');
    expect(rpcBtn).not.toBeNull();
    internal._a2uiClient.sendTurn = async (message: unknown) => {
      sentPayloads.push(message);
      const mode = (String(message).split(' ')[1] ?? 'cascade') as PlaygroundMode;
      return {
        messages: [],
        trace: makeSmokeTrace(String(message), mode, 'gemini', 'gemini-decision-1', {
          includeDecisionInput: true,
        }),
      };
    };
    rpcBtn!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    const rpcQuickLabels = Array.from(
      el.shadowRoot?.querySelectorAll('.quick-action-btn') ?? [],
    ).map(b => b.textContent?.trim());
    expect(rpcQuickLabels).toEqual(['Bug Report', 'Product Feedback', 'Refund Request']);

    const binderBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-mode="binder"]');
    expect(binderBtn).not.toBeNull();
    binderBtn!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;

    expect(sentPayloads).toEqual(['/mode rpc', '/mode binder']);
    expect(binderBtn!.classList.contains('active')).toBe(true);
    expect(binderBtn!.getAttribute('aria-pressed')).toBe('true');
    const explainerAfter = el.shadowRoot?.querySelector('[data-testid="mode-explainer"]');
    expect(explainerAfter?.textContent).toContain('Binder Mode');

    const geminiBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-backend="gemini"]');
    expect(geminiBtn).not.toBeNull();
    expect(geminiBtn!.classList.contains('active')).toBe(true);
    expect(geminiBtn!.getAttribute('aria-pressed')).toBe('true');
  });

  it('forwards outbound callAgentFunction via sendTurn and cancels pending debounced RPC on mode switch', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    const sentPayloads: unknown[] = [];
    const internal = el as unknown as {
      _processor: {
        processMessages: (msgs: unknown[]) => void;
        model: {surfacesMap: Map<string, unknown>};
      };
      _a2uiClient: {
        sendTurn: (message: unknown) => Promise<{messages: unknown[]; trace?: PlaygroundTurnTrace}>;
      };
    };

    internal._processor.processMessages([
      {
        version: 'v0.9',
        createSurface: {surfaceId: 'main', catalogId: basicCatalog.id},
      },
    ]);
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual(['main']);

    internal._a2uiClient.sendTurn = async (message: unknown) => {
      sentPayloads.push(message);
      return {
        messages: [
          {
            version: '1.0',
            agentFunctionResponse: {
              functionCallId: 'call-1',
              value: true,
            },
          },
        ],
        trace: makeSmokeTrace('callAgentFunction', 'rpc', 'mock', 'playground-mock', {
          stage1Source: 'pasted_json',
        }),
      };
    };

    const callEnvelope = {
      version: '1.0',
      callAgentFunction: {
        functionCallId: 'call-1',
        surfaceId: 'main',
        callFunction: {
          '@call': 'is_specific_bug_report',
          catalogId: 'https://a2ui.org/samples/decision_playground/rpc/v1',
          args: {value: 'Crash'},
        },
      },
    };
    const debouncedEnvelope = {
      version: '1.0',
      callAgentFunction: {
        functionCallId: 'call-debounced-2',
        surfaceId: 'main',
        callFunction: {
          '@call': 'is_specific_bug_report',
          catalogId: 'https://a2ui.org/samples/decision_playground/rpc/v1',
          args: {value: 'Second edit'},
        },
      },
    };
    const outboundListener = (
      internal._processor as unknown as {
        outboundListener?: (msg: unknown) => void;
      }
    ).outboundListener;
    expect(outboundListener).toBeDefined();
    outboundListener!(callEnvelope);
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(sentPayloads).toEqual([callEnvelope]);
    expect(Array.from(internal._processor.model.surfacesMap.keys())).toEqual(['main']);

    // Queue a debounced RPC call, then switch mode before the 800 ms timer fires.
    vi.useFakeTimers();
    try {
      outboundListener!(debouncedEnvelope);
      const binderBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('[data-mode="binder"]');
      binderBtn!.click();
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sentPayloads).not.toContainEqual(debouncedEnvelope);
  });

  it('shows gated presets in gated mode and macro example only in binder mode', () => {
    const gatedActions = (playgroundConfig.quickActions ?? []).filter(
      a => !a.modes || a.modes.includes('gated'),
    );
    expect(gatedActions.map(a => a.label)).toEqual([
      'Incident (Degraded)',
      'Incident (Healthy)',
      'Order (Delayed)',
      'Order (Delivered)',
    ]);

    const binderActions = (playgroundConfig.quickActions ?? []).filter(
      a => !a.modes || a.modes.includes('binder'),
    );
    expect(binderActions.map(a => a.label)).toContain('Incident Alert (Macro)');

    const cascadeActions = (playgroundConfig.quickActions ?? []).filter(
      a => !a.modes || a.modes.includes('cascade'),
    );
    expect(cascadeActions.map(a => a.label)).not.toContain('Incident Alert (Macro)');
    expect(cascadeActions.map(a => a.label)).not.toContain('Incident (Degraded)');

    const proseActions = (playgroundConfig.quickActions ?? []).filter(
      a => !a.modes || a.modes.includes('prose'),
    );
    expect(proseActions.map(a => a.label)).toEqual([
      'Order Prose',
      'Host Prose',
      'Ski Report Prose',
      'Unstructured Prose',
    ]);

    expect(playgroundConfig.modeControls?.modes).toContain('synthesizer');
    expect(playgroundConfig.modeControls?.modeExplainers?.synthesizer?.title).toContain(
      'Synthesizer Mode',
    );
    const synthesizerActions = (playgroundConfig.quickActions ?? []).filter(
      a => !a.modes || a.modes.includes('synthesizer'),
    );
    expect(synthesizerActions.map(a => a.label)).toEqual([
      'Host Health',
      'Ski Resorts',
      'Transfer Quote',
      'Playback Settings',
      'Order Details',
    ]);
  });

  it('catches invalid A2UI message batches, shows an error toast, and keeps trace', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    const trace = makeSmokeTrace('bad batch', 'express', 'mock', 'mock-v1');
    const badBatch = [
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'turn-9-express',
          components: [{id: 'root', component: 'Text', text: 'orphan'}],
        },
      },
    ];
    const internal = el as unknown as {
      _a2uiClient: {
        sendTurn: (msg: unknown) => Promise<{messages: unknown[]; trace: PlaygroundTurnTrace}>;
      };
      _trace: PlaygroundTurnTrace | null;
      _lastMessages: unknown[];
    };
    internal._a2uiClient.sendTurn = async () => ({
      messages: badBatch,
      trace,
    });

    const quickActionBtn = el.shadowRoot?.querySelector<HTMLButtonElement>('.quick-action-btn');
    if (!quickActionBtn) {
      throw new Error('Expected .quick-action-btn in shadowRoot');
    }
    quickActionBtn.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    await el.updateComplete;

    expect(internal._trace).toEqual(trace);
    expect(internal._lastMessages).toEqual(badBatch);
    const toast = el.shadowRoot?.querySelector('.custom-toast.error');
    expect(toast).not.toBeNull();
    expect(toast?.textContent).toContain('turn-9-express');
  });

  it('emits v1.0 {version, action} envelopes matching renderer_to_agent.json', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const schemaPath = path.resolve(
      process.cwd(),
      '../../../../specification/v1_0/json/renderer_to_agent.json',
    );
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as {
      minProperties: number;
      maxProperties: number;
      properties: {
        version: {const: string};
        action: {required: string[]};
      };
    };

    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    const sentPayloads: unknown[] = [];
    const internal = el as unknown as {
      _a2uiClient: {
        sendTurn: (msg: unknown) => Promise<{messages: unknown[]; trace: null}>;
      };
      _processor: {
        actionHandler: (action: {
          name: string;
          surfaceId: string;
          sourceComponentId: string;
          context: Record<string, unknown>;
        }) => Promise<void>;
      };
    };
    internal._a2uiClient.sendTurn = async (msg: unknown) => {
      sentPayloads.push(msg);
      return {messages: [], trace: null};
    };

    await internal._processor.actionHandler({
      name: 'submit_bug',
      surfaceId: 'main',
      sourceComponentId: 'btn_submit',
      context: {severity: 'high'},
    });

    expect(sentPayloads).toHaveLength(1);
    const envelope = sentPayloads[0] as Record<string, unknown>;
    const keys = Object.keys(envelope);
    expect(keys.length).toBeGreaterThanOrEqual(schema.minProperties);
    expect(keys.length).toBeLessThanOrEqual(schema.maxProperties);
    expect(envelope).not.toHaveProperty('userAction');
    expect(envelope.version).toBe(schema.properties.version.const);
    const actionBody = envelope.action as Record<string, unknown>;
    for (const reqField of schema.properties.action.required) {
      expect(actionBody).toHaveProperty(reqField);
    }
    expect(actionBody.name).toBe('submit_bug');
    expect(actionBody.surfaceId).toBe('main');
    expect(actionBody.sourceComponentId).toBe('btn_submit');
    expect(actionBody.context).toEqual({severity: 'high'});
  });

  it('settles stale-epoch failed outbound RPC as CANCELLED on the live session', async () => {
    await import('../app.js');
    const el = document.createElement('a2ui-shell') as A2UILayoutEditor;
    document.body.appendChild(el);
    await el.updateComplete;

    let rejectSend!: (err: Error) => void;
    const processed: unknown[][] = [];
    const internal = el as unknown as {
      _a2uiClient: {
        sendTurn: (msg: unknown) => Promise<{messages: unknown[]; trace: null}>;
      };
      _processor: {
        processMessages: (msgs: unknown[]) => void;
        outboundListener?: (msg: unknown) => void;
      };
      _rpcEpoch: number;
    };
    internal._a2uiClient.sendTurn = () =>
      new Promise((_resolve, reject) => {
        rejectSend = reject;
      });
    const origProcess = internal._processor.processMessages.bind(internal._processor);
    internal._processor.processMessages = (msgs: unknown[]) => {
      processed.push(msgs);
      try {
        origProcess(msgs);
      } catch {
        // Ignore missing surface errors when asserting the settled RPC payload shape.
      }
    };

    const rpcEnvelope = {
      version: '1.0',
      callAgentFunction: {
        surfaceId: 'main',
        functionCallId: 'fc-stale-err-1',
        callFunction: {'@call': 'is_specific_bug_report', args: {description: 'crash'}},
      },
    };
    internal._processor.outboundListener?.(rpcEnvelope);
    // Advance the RPC epoch (simulating mode switch / quick action) before the transport fails.
    internal._rpcEpoch += 1;
    rejectSend(new Error('network down'));
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(processed.length).toBeGreaterThanOrEqual(1);
    const settled = processed[processed.length - 1][0] as {
      agentFunctionResponse?: {functionCallId?: string; error?: {code?: string}};
    };
    expect(settled.agentFunctionResponse?.functionCallId).toBe('fc-stale-err-1');
    expect(settled.agentFunctionResponse?.error?.code).toBe('CANCELLED');
  });
});
