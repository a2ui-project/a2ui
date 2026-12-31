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

import React, {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {CHANNEL_EVENTS, DOCS_ACTIONS_TOOL_ID, PANEL_ID} from './constants.js';
import type {A2uiActionLogEntry, A2uiInspectorState} from './core/surface-controller.js';

interface RegisteredAddon {
  id: string;
  paramKey?: string;
  disabled?: boolean | ((parameters: Record<string, unknown> | undefined) => boolean);
  render: (props: {active?: boolean}) => React.ReactElement | null;
}

interface NotificationRecord {
  id: string;
  content: {headline: string; subHeadline?: string};
  duration?: number;
  onClick?: (opts: {onDismiss: () => void}) => void;
}

const mockState = {
  storyId: 'actions-button--default',
  refId: undefined as string | undefined,
  viewMode: 'story' as 'story' | 'docs',
  parameters: {a2ui: {enabled: true}} as Record<string, unknown>,
  registered: new Map<string, RegisteredAddon>(),
  channelListeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  emitted: [] as Array<{eventName: string; args: unknown[]}>,
  notifications: [] as NotificationRecord[],
  clearedNotifications: [] as string[],
};

function emitFromPreview(eventName: string, payload: unknown): void {
  for (const listener of mockState.channelListeners.get(eventName) ?? []) {
    listener(payload);
  }
}

vi.mock('storybook/internal/components', () => ({
  AddonPanel: ({active, children}: {active: boolean; children?: React.ReactNode}) => (
    <div data-testid="addon-panel" data-active={String(active)}>
      {children}
    </div>
  ),
  Badge: ({children, status}: {children?: React.ReactNode; status?: string}) => (
    <span data-testid="badge" data-status={status}>
      {children}
    </span>
  ),
  Button: React.forwardRef<
    HTMLButtonElement,
    {children?: React.ReactNode; onClick?: () => void; tooltip?: string}
  >(({children, onClick}, ref) => (
    <button ref={ref} type="button" onClick={onClick}>
      {children}
    </button>
  )),
  PopoverProvider: ({
    visible,
    onVisibleChange,
    popover,
    children,
  }: {
    visible?: boolean;
    onVisibleChange?: (next: boolean) => void;
    popover: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <div>
      <div onClick={() => onVisibleChange?.(!visible)}>{children}</div>
      {visible ? <div data-testid="popover">{popover}</div> : null}
    </div>
  ),
}));

const stableTheme = {
  appBorderColor: '#cbd5e1',
  background: {content: '#ffffff', app: '#f8fafc'},
  color: {
    defaultText: '#0f172a',
    mediumdark: '#64748b',
    secondary: '#1ea7fd',
    negative: '#dc2626',
  },
  typography: {fonts: {mono: 'monospace', base: 'sans-serif'}},
};

const stableApi = {
  addNotification: (n: NotificationRecord) => {
    mockState.notifications.push(n);
  },
  clearNotification: (id: string) => {
    mockState.clearedNotifications.push(id);
  },
};

vi.mock('storybook/theming/emotion', () => ({
  useTheme: () => stableTheme,
}));

vi.mock('storybook/manager-api', () => ({
  types: {PANEL: 'panel', TOOL: 'tool'},
  addons: {
    register: (_id: string, cb: () => void) => cb(),
    add: (
      id: string,
      def: {
        paramKey?: string;
        disabled?: boolean | ((parameters: Record<string, unknown> | undefined) => boolean);
        render: (props: {active?: boolean}) => React.ReactElement | null;
      },
    ) => {
      mockState.registered.set(id, {
        id,
        paramKey: def.paramKey,
        disabled: def.disabled,
        render: def.render,
      });
    },
  },
  useStorybookState: () => ({
    storyId: mockState.storyId,
    refId: mockState.refId,
    viewMode: mockState.viewMode,
  }),
  useParameter: (key: string, defaultValue?: unknown) => mockState.parameters[key] ?? defaultValue,
  useStorybookApi: () => stableApi,
  useChannel: (handlers: Record<string, (...args: unknown[]) => void>) => {
    React.useEffect(() => {
      const entries = Object.entries(handlers);
      for (const [event, fn] of entries) {
        let set = mockState.channelListeners.get(event);
        if (!set) {
          set = new Set();
          mockState.channelListeners.set(event, set);
        }
        set.add(fn);
      }
      return () => {
        for (const [event, fn] of entries) {
          mockState.channelListeners.get(event)?.delete(fn);
        }
      };
    });
    return React.useCallback((eventName: string, ...args: unknown[]) => {
      mockState.emitted.push({eventName, args});
    }, []);
  },
}));

describe('manager UI (A2uiInspectorPanel and A2uiDocsActionsTool)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    (globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
    mockState.storyId = 'actions-button--default';
    mockState.refId = undefined;
    mockState.viewMode = 'story';
    mockState.parameters = {a2ui: {enabled: true}};
    mockState.channelListeners.clear();
    mockState.emitted.length = 0;
    mockState.notifications.length = 0;
    mockState.clearedNotifications.length = 0;

    if (mockState.registered.size === 0) {
      await import('./manager.js');
    }
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    document.body.innerHTML = '';
  });

  it('preserves dirty Wire JSON drafts across panel tab switches and resets on story change', () => {
    const panel = mockState.registered.get(PANEL_ID)!;
    const PanelHost = ({active}: {active: boolean}) => panel.render({active});

    act(() => {
      root.render(<PanelHost active={true} />);
    });

    const sampleState: A2uiInspectorState = {
      wireJson: '[{"version":"1.0"}]',
      dataModelJson: '{"ok":true}',
      error: '',
      catalogIds: ['https://example.test/cat.json'],
      catalogs: [],
      appliedCount: 1,
      totalCount: 1,
      actions: [],
    };
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, sampleState);
    });

    const wireTextarea = container.querySelector('[data-a2ui-wire-json]') as HTMLTextAreaElement;
    expect(wireTextarea.value).toBe('[{"version":"1.0"}]');

    // Edit Wire JSON without clicking Apply, then switch tabs away and back.
    const setNativeValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )!.set!;
    act(() => {
      setNativeValue.call(wireTextarea, '[{"edited":true}]');
      wireTextarea.dispatchEvent(new Event('input', {bubbles: true}));
    });
    expect(wireTextarea.value).toBe('[{"edited":true}]');

    act(() => {
      root.render(<PanelHost active={false} />);
    });
    act(() => {
      root.render(<PanelHost active={true} />);
    });

    // Dirty draft and message counter survive tab switches on the same story.
    expect((container.querySelector('[data-a2ui-wire-json]') as HTMLTextAreaElement).value).toBe(
      '[{"edited":true}]',
    );
    expect(container.textContent).toContain('1 / 1');

    // Navigating to a different story resets drafts and state cleanly.
    mockState.storyId = 'inputs-checkbox--default';
    act(() => {
      root.render(<PanelHost active={true} />);
    });
    expect((container.querySelector('[data-a2ui-wire-json]') as HTMLTextAreaElement).value).toBe(
      '[]',
    );
    expect(container.textContent).toContain('0 / 0');
  });

  it('aggregates Docs actions across previews, fires auto-dismissing toasts, and opens popover on toast click', () => {
    mockState.viewMode = 'docs';
    mockState.storyId = 'surfaces-overlays-dialog--docs';
    const tool = mockState.registered.get(DOCS_ACTIONS_TOOL_ID)!;
    const ToolHost = () => tool.render({});

    act(() => {
      root.render(<ToolHost />);
    });

    const entry1: A2uiActionLogEntry = {
      id: 101,
      timestamp: '12:00:00.001',
      kind: 'action',
      name: 'confirm_deployment',
      sourceComponentId: 'dlg_confirm',
      payload: {build: 4728},
    };
    const entry2: A2uiActionLogEntry = {
      id: 102,
      timestamp: '12:00:01.002',
      kind: 'action',
      name: 'delete_workspace',
      sourceComponentId: 'dlg_confirm',
      payload: {workspace: 'staging'},
    };

    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, entry1);
    });
    expect(mockState.notifications).toHaveLength(1);
    expect(mockState.notifications[0]?.content.headline).toBe(
      'A2UI Action: confirm_deployment (dlg_confirm)',
    );
    expect(container.querySelector('[data-testid="badge"]')?.textContent).toBe('1');

    // Second action clears previous toast and emits a fresh toast.
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, entry2);
    });
    expect(mockState.clearedNotifications).toContain(mockState.notifications[0]?.id);
    expect(mockState.notifications).toHaveLength(2);
    expect(container.querySelector('[data-testid="badge"]')?.textContent).toBe('2');

    // Clicking the latest toast opens the popover displaying both actions.
    act(() => {
      mockState.notifications[1]?.onClick?.({onDismiss: () => {}});
    });
    const popoverText = container.querySelector('[data-a2ui-docs-actions-popover]')?.textContent;
    expect(popoverText).toContain('delete_workspace');
    expect(popoverText).toContain('confirm_deployment');
  });

  it('dismisses the active toast when opening the A2UI Actions popover via the toolbar button', () => {
    mockState.viewMode = 'docs';
    mockState.storyId = 'surfaces-overlays-dialog--docs';
    const tool = mockState.registered.get(DOCS_ACTIONS_TOOL_ID)!;
    const ToolHost = () => tool.render({});

    act(() => {
      root.render(<ToolHost />);
    });

    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, {
        id: 201,
        timestamp: '12:00:00.001',
        kind: 'action',
        name: 'deploy',
        payload: {env: 'prod'},
      } satisfies A2uiActionLogEntry);
    });

    expect(mockState.notifications).toHaveLength(1);
    const toastId = mockState.notifications[0]!.id;
    expect(mockState.clearedNotifications).not.toContain(toastId);

    const toolbarButton = container.querySelector('button') as HTMLButtonElement;
    act(() => {
      toolbarButton.click();
    });

    expect(mockState.clearedNotifications).toContain(toastId);
    expect(container.querySelector('[data-a2ui-docs-actions-popover]')).not.toBeNull();
  });

  it('renders non-serializable payloads (circular objects and BigInt) safely in ActionLogList', () => {
    const circular: Record<string, unknown> = {label: 'cycle'};
    circular['self'] = circular;
    const bigIntPayload = {count: 42n};

    // Verify in A2uiInspectorPanel
    const panel = mockState.registered.get(PANEL_ID)!;
    const PanelHost = ({active}: {active: boolean}) => panel.render({active});

    act(() => {
      root.render(<PanelHost active={true} />);
    });

    const circularEntry: A2uiActionLogEntry = {
      id: 301,
      timestamp: '12:01:00.000',
      kind: 'action',
      name: 'circular_action',
      payload: circular,
    };
    const bigIntEntry: A2uiActionLogEntry = {
      id: 302,
      timestamp: '12:01:01.000',
      kind: 'action',
      name: 'bigint_action',
      payload: bigIntPayload,
    };

    const panelState: A2uiInspectorState = {
      wireJson: '[]',
      dataModelJson: '{}',
      error: '',
      catalogIds: [],
      catalogs: [],
      appliedCount: 0,
      totalCount: 0,
      actions: [circularEntry, bigIntEntry],
    };

    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, panelState);
    });

    const panelLog = container.querySelector('[data-a2ui-actions-log]')?.textContent ?? '';
    expect(panelLog).toContain('circular_action');
    expect(panelLog).toContain('[object Object]');
    expect(panelLog).toContain('bigint_action');

    // Verify in A2uiDocsActionsTool
    mockState.viewMode = 'docs';
    const tool = mockState.registered.get(DOCS_ACTIONS_TOOL_ID)!;
    const ToolHost = () => tool.render({});

    act(() => {
      root.render(<ToolHost />);
    });

    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, circularEntry);
      emitFromPreview(CHANNEL_EVENTS.ACTION, bigIntEntry);
    });

    const toolbarButton = container.querySelector('button') as HTMLButtonElement;
    act(() => {
      toolbarButton.click();
    });

    const docsLog = container.querySelector('[data-a2ui-docs-actions-log]')?.textContent ?? '';
    expect(docsLog).toContain('circular_action');
    expect(docsLog).toContain('[object Object]');
    expect(docsLog).toContain('bigint_action');
  });

  it('handles Apply JSON, Reset JSON, stream stepping buttons, and live Data Model editing in A2uiInspectorPanel', () => {
    const panel = mockState.registered.get(PANEL_ID)!;
    const PanelHost = ({active}: {active: boolean}) => panel.render({active});

    act(() => {
      root.render(<PanelHost active={true} />);
    });

    const baseState: A2uiInspectorState = {
      wireJson: '[{"version":"1.0"}]',
      dataModelJson: '{"count":1}',
      error: '',
      catalogIds: ['https://example.test/cat.json'],
      catalogs: [],
      appliedCount: 1,
      totalCount: 3,
      actions: [],
    };
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, baseState);
    });

    const setNativeValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )!.set!;

    const wireTextarea = container.querySelector('[data-a2ui-wire-json]') as HTMLTextAreaElement;
    act(() => {
      setNativeValue.call(wireTextarea, '[{"version":"1.0","updated":true}]');
      wireTextarea.dispatchEvent(new Event('input', {bubbles: true}));
    });

    const findButtonByText = (label: string): HTMLButtonElement => {
      const btn = Array.from(container.querySelectorAll('button')).find(
        el => el.textContent?.trim() === label,
      );
      if (!btn) {
        throw new Error(`Button "${label}" not found`);
      }
      return btn;
    };

    // Apply JSON emits APPLY_JSON with the edited draft.
    mockState.emitted.length = 0;
    act(() => {
      findButtonByText('Apply JSON').click();
    });
    expect(mockState.emitted).toContainEqual({
      eventName: CHANNEL_EVENTS.APPLY_JSON,
      args: ['[{"version":"1.0","updated":true}]'],
    });

    // Invalid wire JSON error reported by preview renders an error alert banner.
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, {
        ...baseState,
        error: 'Unexpected token in wire JSON',
      });
    });
    expect(container.querySelector('[data-a2ui-inspector-error]')?.textContent).toBe(
      'Unexpected token in wire JSON',
    );

    // Reset JSON emits RESET.
    mockState.emitted.length = 0;
    act(() => {
      findButtonByText('Reset JSON').click();
    });
    expect(mockState.emitted).toContainEqual({
      eventName: CHANNEL_EVENTS.RESET,
      args: [],
    });

    // Stream stepping buttons emit STEP_RESET, STEP_NEXT, and APPLY_ALL.
    mockState.emitted.length = 0;
    act(() => {
      findButtonByText('Reset').click();
      findButtonByText('Next').click();
      findButtonByText('Play All').click();
    });
    expect(mockState.emitted.map(e => e.eventName)).toEqual([
      CHANNEL_EVENTS.STEP_RESET,
      CHANNEL_EVENTS.STEP_NEXT,
      CHANNEL_EVENTS.APPLY_ALL,
    ]);

    // Live Data Model editing emits SET_DATA_MODEL on valid JSON and shows an alert on invalid JSON.
    const dataModelTextarea = container.querySelector(
      '[data-a2ui-data-model]',
    ) as HTMLTextAreaElement;
    mockState.emitted.length = 0;
    act(() => {
      setNativeValue.call(dataModelTextarea, '{"count":2}');
      dataModelTextarea.dispatchEvent(new Event('input', {bubbles: true}));
    });
    expect(mockState.emitted).toContainEqual({
      eventName: CHANNEL_EVENTS.SET_DATA_MODEL,
      args: ['{"count":2}'],
    });

    mockState.emitted.length = 0;
    act(() => {
      setNativeValue.call(dataModelTextarea, '{bad json');
      dataModelTextarea.dispatchEvent(new Event('input', {bubbles: true}));
    });
    expect(mockState.emitted).toEqual([]);
    expect(container.textContent).toContain('Invalid JSON');
    const alerts = Array.from(container.querySelectorAll('[role="alert"]'));
    expect(alerts.length).toBe(2);

    // Blurring an invalid Data Model draft preserves the draft and error across incoming STATE updates.
    act(() => {
      dataModelTextarea.dispatchEvent(new FocusEvent('focusin', {bubbles: true}));
      dataModelTextarea.dispatchEvent(new FocusEvent('focusout', {bubbles: true}));
    });
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, {
        ...baseState,
        dataModelJson: '{"count":99}',
      });
    });
    expect(dataModelTextarea.value).toBe('{bad json');
    expect(container.textContent).toContain('Invalid JSON');

    // Fixing the JSON and blurring formats it cleanly and resumes syncing STATE updates.
    act(() => {
      setNativeValue.call(dataModelTextarea, '{"count":3}');
      dataModelTextarea.dispatchEvent(new Event('input', {bubbles: true}));
    });
    act(() => {
      dataModelTextarea.dispatchEvent(new FocusEvent('focusout', {bubbles: true}));
    });
    expect(dataModelTextarea.value).toBe('{\n  "count": 3\n}');

    // Inspector Clear button emits CLEAR_ACTIONS when actions are present.
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, {
        ...baseState,
        catalogs: [
          {
            id: 'https://example.test/cat.json',
            title: 'Sample Catalog',
            protocolVersion: '1.0',
            componentCount: 4,
            functions: ['formatCurrency'],
          },
        ],
        actions: [
          {
            id: 901,
            timestamp: '12:00:00.000',
            kind: 'action',
            name: 'submit',
            payload: {ok: true},
          },
        ],
      });
    });

    // Toggling Catalog Info expands and collapses catalog metadata.
    expect(container.querySelector('[data-a2ui-catalog-info]')).toBeNull();
    act(() => {
      findButtonByText('Catalog Info').click();
    });
    expect(container.querySelector('[data-a2ui-catalog-info]')?.textContent).toContain(
      'Sample Catalog',
    );
    expect(container.querySelector('[data-a2ui-catalog-info]')?.textContent).toContain(
      'formatCurrency',
    );
    act(() => {
      findButtonByText('Hide Catalog Info').click();
    });
    expect(container.querySelector('[data-a2ui-catalog-info]')).toBeNull();

    mockState.emitted.length = 0;
    act(() => {
      findButtonByText('Clear').click();
    });
    expect(mockState.emitted).toContainEqual({
      eventName: CHANNEL_EVENTS.CLEAR_ACTIONS,
      args: [],
    });
  });

  it('resets Docs actions and clears toasts on storyId change, and ignores actions in story viewMode', () => {
    mockState.viewMode = 'story';
    mockState.storyId = 'actions-button--default';
    const tool = mockState.registered.get(DOCS_ACTIONS_TOOL_ID)!;
    const ToolHost = () => tool.render({});

    act(() => {
      root.render(<ToolHost />);
    });

    // Actions are ignored while viewMode === 'story'.
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, {
        id: 401,
        timestamp: '12:02:00.000',
        kind: 'action',
        name: 'ignored_in_story_mode',
        payload: {},
      } satisfies A2uiActionLogEntry);
    });
    expect(mockState.notifications).toHaveLength(0);
    expect(container.querySelector('[data-testid="badge"]')).toBeNull();

    // Switching to docs mode records actions and emits a toast.
    mockState.viewMode = 'docs';
    mockState.storyId = 'actions-button--docs';
    act(() => {
      root.render(<ToolHost />);
    });
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, {
        id: 402,
        timestamp: '12:02:01.000',
        kind: 'action',
        name: 'docs_action',
        payload: {ok: true},
      } satisfies A2uiActionLogEntry);
    });
    expect(mockState.notifications).toHaveLength(1);
    const toastId = mockState.notifications[0]!.id;
    expect(container.querySelector('[data-testid="badge"]')?.textContent).toBe('1');

    // Navigating to a different story resets accumulated actions and clears the active toast.
    mockState.storyId = 'inputs-checkbox--docs';
    act(() => {
      root.render(<ToolHost />);
    });
    expect(mockState.clearedNotifications).toContain(toastId);
    expect(container.querySelector('[data-testid="badge"]')).toBeNull();

    // Error entries emit an "A2UI Error" toast, negative badge, and can be cleared via the popover Clear button.
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, {
        id: 403,
        timestamp: '12:02:02.000',
        kind: 'error',
        name: 'validation_failed',
        sourceComponentId: 'email_input',
        payload: {message: 'Invalid email'},
      } satisfies A2uiActionLogEntry);
    });
    const errorToast = mockState.notifications.at(-1)!;
    expect(errorToast.content.headline).toBe('A2UI Error: validation_failed (email_input)');
    expect(container.querySelector('[data-testid="badge"]')?.getAttribute('data-status')).toBe(
      'negative',
    );

    // Open the popover and click Clear to wipe Docs actions.
    act(() => {
      (container.querySelector('button') as HTMLButtonElement).click();
    });
    const popoverClearBtn = container.querySelector(
      '[data-a2ui-docs-actions-popover] button',
    ) as HTMLButtonElement;
    expect(popoverClearBtn.disabled).toBe(false);
    act(() => {
      popoverClearBtn.click();
    });
    expect(mockState.clearedNotifications).toContain(errorToast.id);
    expect(container.querySelector('[data-testid="badge"]')).toBeNull();
  });

  it('hides the A2UI Inspector panel and Docs Actions toolbar on non-A2UI stories and resets on composed refId changes', () => {
    const panel = mockState.registered.get(PANEL_ID)!;
    expect(panel.paramKey).toBe('a2ui');
    expect(typeof panel.disabled).toBe('function');
    const isPanelDisabled = panel.disabled as (
      parameters: Record<string, unknown> | undefined,
    ) => boolean;

    // Plain stories (even if project preview sets `a2ui.catalogs`) hide the Inspector panel.
    expect(isPanelDisabled(undefined)).toBe(true);
    expect(isPanelDisabled({})).toBe(true);
    expect(isPanelDisabled({a2ui: {catalogs: []}})).toBe(true);
    expect(isPanelDisabled({a2ui: {enabled: true, disable: true}})).toBe(true);
    expect(isPanelDisabled({a2ui: {component: 'Button', enabled: false}})).toBe(true);

    // Scoped A2UI stories show the Inspector panel.
    expect(isPanelDisabled({a2ui: {enabled: true}})).toBe(false);
    expect(isPanelDisabled({a2ui: {component: 'Button'}})).toBe(false);

    // Non-A2UI Docs pages do not render the Docs Actions toolbar button.
    mockState.viewMode = 'docs';
    mockState.storyId = 'guides-intro--docs';
    mockState.parameters = {a2ui: {catalogs: []}};
    const tool = mockState.registered.get(DOCS_ACTIONS_TOOL_ID)!;
    const ToolHost = () => tool.render({});

    act(() => {
      root.render(<ToolHost />);
    });
    expect(container.querySelector('button')).toBeNull();

    // An MDX page embedding an A2UI canvas activates the button once a surface emits STATE.
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, {
        wireJson: '[]',
        dataModelJson: '{}',
        error: '',
        catalogIds: [],
        catalogs: [],
        appliedCount: 0,
        totalCount: 0,
        actions: [],
      } satisfies A2uiInspectorState);
    });
    expect(container.querySelector('button')).not.toBeNull();

    // Switching composed Storybook `refId` with the same `storyId` resets both tools cleanly.
    mockState.refId = 'vegachart-ref';
    act(() => {
      root.render(<ToolHost />);
    });
    expect(container.querySelector('button')).toBeNull();

    // Explicit `a2ui.disable: true` keeps Docs Actions hidden and suppresses toasts even if actions arrive.
    mockState.parameters = {a2ui: {enabled: true, disable: true}};
    act(() => {
      root.render(<ToolHost />);
    });
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.ACTION, {
        id: 501,
        timestamp: '12:03:00.000',
        kind: 'action',
        name: 'suppressed_action',
        payload: {},
      } satisfies A2uiActionLogEntry);
    });
    expect(container.querySelector('button')).toBeNull();
    expect(mockState.notifications).toHaveLength(0);

    // Inspector panel also resets drafts when `refId` changes even if `storyId` stays identical.
    mockState.viewMode = 'story';
    mockState.storyId = 'actions-button--default';
    mockState.refId = 'foundation-ref';
    const PanelHost = ({active}: {active: boolean}) => panel.render({active});
    act(() => {
      root.render(<PanelHost active={true} />);
    });
    act(() => {
      emitFromPreview(CHANNEL_EVENTS.STATE, {
        wireJson: '[{"version":"1.0"}]',
        dataModelJson: '{"from":"foundation"}',
        error: '',
        catalogIds: [],
        catalogs: [],
        appliedCount: 1,
        totalCount: 1,
        actions: [],
      } satisfies A2uiInspectorState);
    });
    expect((container.querySelector('[data-a2ui-wire-json]') as HTMLTextAreaElement).value).toBe(
      '[{"version":"1.0"}]',
    );

    mockState.refId = 'basic-ref';
    act(() => {
      root.render(<PanelHost active={true} />);
    });
    expect((container.querySelector('[data-a2ui-wire-json]') as HTMLTextAreaElement).value).toBe(
      '[]',
    );
  });
});
