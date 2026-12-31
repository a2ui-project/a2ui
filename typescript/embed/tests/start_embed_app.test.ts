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

import type {McpUiHostStyles, McpUiStyles} from '@modelcontextprotocol/ext-apps/app-bridge';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {ACTION_TOOL_NAME} from '../src/contract/index.js';
import type {EmbedAppHandle} from '../src/mcp/index.js';
import {
  deepQuery,
  deepText,
  EmbedTestHost,
  waitFor,
  type EmbedTestHostOptions,
} from './embed_test_host.js';

const CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';
const SURFACE_ID = 'report';

/** A surface with a text bound to `/title` and a button that dispatches `refresh`. */
function reportMessages(title: string) {
  return [
    {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
    {version: '1.0', updateDataModel: {surfaceId: SURFACE_ID, value: {title, region: 'EMEA'}}},
    {
      version: '1.0',
      updateComponents: {
        surfaceId: SURFACE_ID,
        components: [
          {id: 'root', component: 'Column', children: ['title', 'refresh']},
          {id: 'title', component: 'Text', text: {'@path': '/title'}},
          {
            id: 'refresh',
            component: 'Button',
            child: 'refresh_label',
            action: {event: {name: 'refresh', context: {region: {'@path': '/region'}, limit: 10}}},
          },
          {id: 'refresh_label', component: 'Text', text: 'Refresh'},
        ],
      },
    },
  ];
}

function payload(messages: unknown[], extra: Record<string, unknown> = {}) {
  return {messages, ...extra};
}

function actionResult(a2ui: unknown): CallToolResult {
  return {content: [{type: 'text', text: 'Done.'}], structuredContent: {a2ui}};
}

/** Host styles with some of the standard variables; hosts may omit any of them. */
function hostStyles(variables: Record<string, string>): McpUiHostStyles {
  return {variables: variables as McpUiStyles};
}

function titleUpdate(title: string) {
  return [{version: '1.0', updateDataModel: {surfaceId: SURFACE_ID, path: '/title', value: title}}];
}

describe('startEmbedApp', () => {
  let host: EmbedTestHost;

  afterEach(async () => {
    expect(host.cspViolations).withContext('CSP violations').toEqual([]);
    await host.dispose();
  });

  function surfaceText(): string {
    const surface = host.document.querySelector('a2ui-surface');
    return surface ? deepText(surface) : '';
  }

  async function renderReport(title = 'Revenue') {
    await host.sendPayload(payload(reportMessages(title)));
    await waitFor(() => surfaceText().includes(title), 'the report to render');
  }

  async function clickRefresh() {
    const button = await waitFor(
      () => deepQuery(host.document, 'a2ui-basic-button button'),
      'the refresh button',
    );
    button.click();
  }

  function errorCard(): HTMLElement | null {
    return host.document.querySelector('.a2ui-embed__error');
  }

  function notice(): HTMLElement | null {
    return host.document.querySelector('.a2ui-embed__notice');
  }

  function embedApp(): EmbedAppHandle {
    const handle = (host.iframe.contentWindow as Window & {embedApp?: EmbedAppHandle}).embedApp;
    if (!handle) throw new Error('The test app handle is missing.');
    return handle;
  }

  it('shows a loading state on tool input and renders the surfaces of the tool result', async () => {
    host = await EmbedTestHost.start();
    await host.bridge.sendToolInput({arguments: {sql: 'select 1'}});
    await waitFor(
      () => host.document.querySelector('.a2ui-embed__status[role="status"]'),
      'the loading state',
    );

    await renderReport();

    expect(host.document.querySelector('.a2ui-embed__status')).toBeNull();
    expect(host.document.querySelectorAll('a2ui-surface').length).toBe(1);
    expect(surfaceText()).toContain('Refresh');
  });

  it('reports its size to the host', async () => {
    host = await EmbedTestHost.start();
    await renderReport();
    const size = await waitFor(
      () => host.sizes.find(entry => (entry.height ?? 0) > 20),
      'a size-changed notification with the rendered height',
    );
    expect(size.width).toBeGreaterThan(0);
  });

  it('replaces the surfaces when a new tool result arrives', async () => {
    host = await EmbedTestHost.start();
    await renderReport('First');
    await renderReport('Second');
    expect(host.document.querySelectorAll('a2ui-surface').length).toBe(1);
    expect(surfaceText()).not.toContain('First');
  });

  it('shows an error card instead of rendering an invalid payload', async () => {
    host = await EmbedTestHost.start();
    const messages = reportMessages('Revenue');
    messages.push({
      version: '1.0',
      updateComponents: {
        surfaceId: SURFACE_ID,
        components: [{id: 'title', component: 'Text', text: 42}],
      },
    } as never);
    await host.sendPayload(payload(messages));

    const card = await waitFor(errorCard, 'the error card');
    expect(card.getAttribute('role')).toBe('alert');
    expect(card.textContent).toContain('Text');
    expect(host.document.querySelector('a2ui-surface')).toBeNull();
  });

  it('shows an error card for a component missing from the catalogs', async () => {
    host = await EmbedTestHost.start();
    await host.sendPayload(
      payload([
        {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
        {
          version: '1.0',
          updateComponents: {surfaceId: SURFACE_ID, components: [{id: 'root', component: 'Chart'}]},
        },
      ]),
    );
    const card = await waitFor(errorCard, 'the error card');
    expect(card.textContent).toContain('Chart');
  });

  it('shows an error card for a surface whose children are missing', async () => {
    host = await EmbedTestHost.start();
    await host.sendPayload(
      payload([
        {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: SURFACE_ID,
            components: [{id: 'root', component: 'Column', children: ['missing']}],
          },
        },
      ]),
    );
    const card = await waitFor(errorCard, 'the error card');
    expect(card.textContent).toContain('missing');
  });

  it('shows nothing for a text-only tool result', async () => {
    host = await EmbedTestHost.start();
    await renderReport();
    await waitFor(
      () => (host.sizes[host.sizes.length - 1]?.height ?? 0) > 20,
      'the size of the rendered report',
    );

    await host.bridge.sendToolResult({content: [{type: 'text', text: 'Only text.'}]});

    await waitFor(
      () => host.sizes[host.sizes.length - 1]?.height === 0,
      'a size-changed notification with a height of 0',
    );
    expect(host.document.querySelector('a2ui-surface')).toBeNull();
    expect(errorCard()).toBeNull();
    expect(host.document.querySelector('.a2ui-embed__status')).toBeNull();
  });

  it('shows an error card for an invalid A2UI payload', async () => {
    host = await EmbedTestHost.start();
    await host.sendPayload({});
    const card = await waitFor(errorCard, 'the error card');
    expect(card.textContent).toContain('could not be shown');
  });

  it('shows an error card for disallowed message kinds and non-envelope items', async () => {
    host = await EmbedTestHost.start();
    const cases = [
      {
        expected: 'callRendererFunction',
        message: {
          version: '1.0',
          callRendererFunction: {
            functionCallId: 'call_1',
            callFunction: {
              '@call': 'openUrl',
              catalogId: CATALOG_ID,
              args: {url: 'https://a.test'},
            },
          },
        },
      },
      {
        expected: '"messages"',
        message: {version: '1.0', messages: reportMessages('Wrapped')},
      },
      {
        expected: '"type"',
        message: {version: '1.0', type: 'updateDataModel', surfaceId: SURFACE_ID, value: {}},
      },
      {
        expected: '"extra"',
        message: {
          version: '1.0',
          createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID},
          extra: true,
        },
      },
    ];

    for (const {expected, message} of cases) {
      await host.sendPayload(payload([message]));
      const card = await waitFor(
        () => (errorCard()?.textContent?.includes(expected) ? errorCard() : null),
        `an error card mentioning ${expected}`,
      );
      expect(card.getAttribute('role')).toBe('alert');
      expect(host.document.querySelector('a2ui-surface')).toBeNull();
    }
  });

  it('shows the error text of a failed tool', async () => {
    host = await EmbedTestHost.start();
    await host.bridge.sendToolResult({
      content: [{type: 'text', text: 'no such table: sales'}],
      isError: true,
    });
    const card = await waitFor(errorCard, 'the error card');
    expect(card.textContent).toContain('no such table: sales');
  });

  it('calls a2ui_action for an A2UI action and applies the returned messages in place', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () => actionResult(payload(titleUpdate('Refreshed')));
    await renderReport();
    const surfaceBefore = host.document.querySelector('a2ui-surface');

    await clickRefresh();

    await waitFor(() => surfaceText().includes('Refreshed'), 'the in-place update');
    expect(host.toolCalls.map(({name, arguments: args}) => ({name, args}))).toEqual([
      {
        name: ACTION_TOOL_NAME,
        args: {
          name: 'refresh',
          surfaceId: SURFACE_ID,
          sourceComponentId: 'refresh',
          context: {region: 'EMEA', limit: 10},
        },
      },
    ]);
    expect(host.document.querySelector('a2ui-surface')).toBe(surfaceBefore);
    expect(host.messages).toEqual([]);
  });

  it('keeps an open modal visible when an update shrinks the surface', async () => {
    host = await EmbedTestHost.start();
    const lines = (prefix: string, count: number) =>
      Array.from({length: count}, (_, i) => ({
        id: `${prefix}_${i}`,
        component: 'Text',
        text: `${prefix} ${i}`,
      }));
    const rows = lines('row', 10);
    const fields = lines('field', 12);
    // The modal's trigger button also dispatches its event; the action shrinks the surface.
    host.onToolCall = async () =>
      actionResult(
        payload([
          {
            version: '1.0',
            updateComponents: {
              surfaceId: SURFACE_ID,
              components: [{id: 'root', component: 'Column', children: ['filters']}],
            },
          },
        ]),
      );
    await host.sendPayload(
      payload([
        {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: SURFACE_ID,
            components: [
              {id: 'root', component: 'Column', children: ['filters', 'rows']},
              {id: 'filters', component: 'Modal', trigger: 'open_filters', content: 'form'},
              {
                id: 'open_filters',
                component: 'Button',
                child: 'open_label',
                action: {event: {name: 'open_filters'}},
              },
              {id: 'open_label', component: 'Text', text: 'Filters'},
              {id: 'form', component: 'Column', children: fields.map(({id}) => id)},
              ...fields,
              {id: 'rows', component: 'Column', children: rows.map(({id}) => id)},
              ...rows,
            ],
          },
        },
      ]),
    );
    await waitFor(() => surfaceText().includes('row 9'), 'the rows to render');

    deepQuery(host.document, 'a2ui-basic-button button')!.click();
    const dialog = await waitFor(
      () => deepQuery(host.document, 'dialog[open] .a2ui-modal-content, [role="dialog"]'),
      'the modal to open',
    );
    await waitFor(() => !surfaceText().includes('row 0'), 'the update that removes the rows');
    const lastHeight = () => host.sizes[host.sizes.length - 1]?.height ?? 0;
    const modalHeight = dialog.scrollHeight;
    await waitFor(() => lastHeight() >= modalHeight, 'a frame height that fits the modal');

    deepQuery(dialog, '.a2ui-modal-close')!.click();
    await waitFor(() => lastHeight() < modalHeight, 'the frame to shrink once the modal closes');
    expect(host.document.body.style.minHeight).toBe('');
    expect(deepQuery(host.document, 'dialog[open], [role="dialog"]')).toBeNull();
  });

  it('ignores closed and hidden dialogs when sizing the frame', async () => {
    host = await EmbedTestHost.start();
    await renderReport();

    const closedDialog = host.document.createElement('dialog');
    closedDialog.setAttribute('role', 'dialog');
    closedDialog.textContent = 'Closed';
    const hiddenDialog = host.document.createElement('div');
    hiddenDialog.setAttribute('role', 'dialog');
    hiddenDialog.hidden = true;
    hiddenDialog.textContent = 'Hidden';
    const displayNoneAlert = host.document.createElement('div');
    displayNoneAlert.setAttribute('role', 'alertdialog');
    displayNoneAlert.style.display = 'none';
    displayNoneAlert.textContent = 'Display none';
    host.document.body.append(closedDialog, hiddenDialog, displayNoneAlert);

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.document.body.style.minHeight).toBe('');

    closedDialog.showModal();
    await waitFor(() => host.document.body.style.minHeight !== '', 'min-height when dialog opens');
    closedDialog.close();
    await waitFor(
      () => host.document.body.style.minHeight === '',
      'min-height cleared when dialog closes',
    );
  });

  it('posts the userMessage text of an action result as a user message', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () =>
      actionResult(payload([], {userMessage: {text: 'Break down "revenue" by "region"'}}));
    await renderReport();

    await clickRefresh();

    await waitFor(() => host.messages.length > 0, 'the user message');
    expect(host.messages).toEqual([
      {role: 'user', content: [{type: 'text', text: 'Break down "revenue" by "region"'}]},
    ]);
  });

  it('sanitizes userMessage control and bidi characters and ignores empty results', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () =>
      actionResult(payload([], {userMessage: {text: '  Line 1\r\n\u202eLine\u0000 2  '}}));
    await renderReport();

    await clickRefresh();
    await waitFor(() => host.messages.length === 1, 'the sanitized user message');
    expect(host.messages).toEqual([
      {role: 'user', content: [{type: 'text', text: 'Line 1\nLine 2'}]},
    ]);

    host.onToolCall = async () =>
      actionResult(payload([], {userMessage: {text: ' \u0000\u202e\n '}}));
    await clickRefresh();
    await waitFor(() => host.toolCalls.length === 2, 'the second action call');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.messages.length).toBe(1);
    expect(notice()).toBeNull();
  });

  it('shows a notice instead of posting userMessage when the host has no message capability', async () => {
    host = await EmbedTestHost.start({capabilities: {serverTools: {}}});
    host.onToolCall = async () =>
      actionResult(payload(titleUpdate('Refreshed'), {userMessage: {text: 'Break down'}}));
    await renderReport();

    await clickRefresh();

    await waitFor(() => surfaceText().includes('Refreshed'), 'the in-place update');
    const shown = await waitFor(notice, 'the missing message capability notice');
    expect(shown.textContent).toContain('The host does not accept chat messages.');
    expect(shown.textContent).toContain('Break down');
    expect(host.messages).toEqual([]);
  });

  it('shows a notice when the host declines a userMessage', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () =>
      actionResult(payload([], {userMessage: {text: 'Confirm "postgres"'}}));
    host.onMessage = async () => ({isError: true});
    await renderReport();

    await clickRefresh();

    const shown = await waitFor(notice, 'the declined chat message notice');
    expect(shown.textContent).toContain('The host declined the chat message.');
    expect(shown.textContent).toContain('Confirm "postgres"');
    expect(host.messages.length).toBe(1);
  });

  it('does not show a notice when a userMessage fails after the session is replaced', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () => actionResult(payload([], {userMessage: {text: 'Stale message'}}));
    let resolveMessage!: (value: {isError?: boolean}) => void;
    let rejectMessage!: (reason?: unknown) => void;
    host.onMessage = () =>
      new Promise((resolve, reject) => {
        resolveMessage = resolve;
        rejectMessage = reject;
      });
    await renderReport('First');

    await clickRefresh();
    await waitFor(() => host.messages.length === 1, 'the first user message');
    await renderReport('Second');
    resolveMessage({isError: true});
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(notice()).toBeNull();

    await clickRefresh();
    await waitFor(() => host.messages.length === 2, 'the second user message');
    await renderReport('Third');
    rejectMessage(new Error('Host error'));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(notice()).toBeNull();
  });

  it('keeps the surfaces and shows a notice when an action fails', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () => ({
      content: [{type: 'text', text: 'Unknown action "refresh".'}],
      isError: true,
    });
    await renderReport();

    await clickRefresh();

    const shown = await waitFor(notice, 'the notice');
    expect(shown.getAttribute('role')).toBe('alert');
    expect(shown.textContent).toContain('Unknown action "refresh".');
    expect(surfaceText()).toContain('Revenue');

    (shown.querySelector('button') as HTMLButtonElement).click();
    await waitFor(() => !notice(), 'the notice to be dismissed');
  });

  it('keeps the surfaces unchanged when an action returns invalid messages', async () => {
    host = await EmbedTestHost.start();
    host.onToolCall = async () =>
      actionResult(
        payload([
          ...titleUpdate('Half applied'),
          {
            version: '1.0',
            updateComponents: {
              surfaceId: SURFACE_ID,
              components: [{id: 'title', component: 'Text', text: 42}],
            },
          },
        ]),
      );
    await renderReport();

    await clickRefresh();

    const shown = await waitFor(notice, 'the notice');
    expect(shown.textContent).toContain('Text');
    expect(surfaceText()).toContain('Revenue');
    expect(surfaceText()).not.toContain('Half applied');
  });

  it('validates action batches against direct user edits to the data model', async () => {
    host = await EmbedTestHost.start();
    await host.sendPayload(
      payload([
        {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
        {version: '1.0', updateDataModel: {surfaceId: SURFACE_ID, value: {status: 'idle'}}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: SURFACE_ID,
            components: [
              {id: 'root', component: 'Column', children: ['status', 'item', 'apply']},
              {id: 'status', component: 'Text', text: {'@path': '/status'}},
              {id: 'item', component: 'TextField', label: 'Item', value: {'@path': '/item'}},
              {
                id: 'apply',
                component: 'Button',
                child: 'apply_label',
                action: {event: {name: 'apply'}},
              },
              {id: 'apply_label', component: 'Text', text: 'Apply'},
            ],
          },
        },
      ]),
    );
    const input = await waitFor(
      () => deepQuery(host.document, 'a2ui-basic-textfield input') as HTMLInputElement | null,
      'the item input',
    );
    input.value = 'plain-string';
    input.dispatchEvent(new Event('input', {bubbles: true}));

    host.onToolCall = async () =>
      actionResult(
        payload([
          {
            version: '1.0',
            updateDataModel: {surfaceId: SURFACE_ID, path: '/status', value: 'changed'},
          },
          {
            version: '1.0',
            updateDataModel: {surfaceId: SURFACE_ID, path: '/item/detail', value: 'nested'},
          },
        ]),
      );

    deepQuery(host.document, 'a2ui-basic-button button')!.click();

    const shown = await waitFor(notice, 'the validation notice');
    expect(shown.textContent).toContain('/item/detail');
    expect(surfaceText()).toContain('idle');
    expect(surfaceText()).not.toContain('changed');
  });

  it('applies later batches after a user edit changes a data model value shape', async () => {
    host = await EmbedTestHost.start();
    await host.sendPayload(
      payload([
        {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
        {version: '1.0', updateDataModel: {surfaceId: SURFACE_ID, value: {item: 'plain'}}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: SURFACE_ID,
            components: [
              {id: 'root', component: 'Column', children: ['picker', 'apply']},
              {
                id: 'picker',
                component: 'ChoicePicker',
                label: 'Item',
                displayStyle: 'chips',
                options: [
                  {label: 'A', value: 'a'},
                  {label: 'B', value: 'b'},
                ],
                value: {'@path': '/item'},
              },
              {
                id: 'apply',
                component: 'Button',
                child: 'apply_label',
                action: {event: {name: 'apply'}},
              },
              {id: 'apply_label', component: 'Text', text: 'Apply'},
            ],
          },
        },
      ]),
    );
    const chipA = await waitFor(
      () => deepQuery(host.document, 'button.a2ui-chip'),
      'the first choice chip',
    );
    const dataModel = (
      host.document.querySelector('a2ui-surface') as unknown as {
        surface: {dataModel: {get(path: string): unknown}};
      }
    ).surface.dataModel;
    expect(dataModel.get('/item')).toBe('plain');

    // Selecting a chip replaces the string at `/item` with `['a']`.
    chipA.click();
    expect(dataModel.get('/item')).toEqual(['a']);

    const applyButton = deepQuery(host.document, 'a2ui-basic-button button')!;
    host.onToolCall = async () =>
      actionResult(
        payload([
          {version: '1.0', updateDataModel: {surfaceId: SURFACE_ID, path: '/item/0', value: 'b'}},
        ]),
      );
    applyButton.click();
    await waitFor(
      () => JSON.stringify(dataModel.get('/item')) === '["b"]',
      'the first action to update /item/0',
    );
    expect(notice()).toBeNull();

    // A follow-up empty batch must not replay `/item/0` onto the initial string `'plain'`.
    host.onToolCall = async () => actionResult(payload([], {userMessage: {text: 'Done'}}));
    applyButton.click();
    await waitFor(() => host.messages.length === 1, 'the follow-up action to succeed');
    expect(notice()).toBeNull();
    expect(dataModel.get('/item')).toEqual(['b']);
  });

  it('keeps at most four action calls in flight', async () => {
    host = await EmbedTestHost.start();
    const pending: Array<() => void> = [];
    host.onToolCall = () =>
      new Promise(resolve => {
        pending.push(() => resolve(actionResult(payload([]))));
      });
    await renderReport();

    for (let i = 0; i < 6; i++) {
      await clickRefresh();
    }
    await waitFor(() => host.toolCalls.length === 4, 'four calls in flight');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.toolCalls.length).toBe(4);
    expect(host.document.querySelector('.a2ui-embed__content')?.getAttribute('aria-busy')).toBe(
      'true',
    );

    pending.shift()!();
    pending.shift()!();
    await waitFor(() => host.toolCalls.length === 6, 'the queued calls');
    await waitFor(() => pending.length === 4, 'the queued calls to start');
    while (pending.length > 0) {
      pending.shift()!();
    }
    await waitFor(
      () =>
        host.document.querySelector('.a2ui-embed__content')?.getAttribute('aria-busy') === 'false',
      'the content to be idle',
    );
  });

  it('skips queued action calls when a new tool result replaces the session', async () => {
    host = await EmbedTestHost.start();
    const pending: Array<() => void> = [];
    host.onToolCall = () =>
      new Promise(resolve => {
        pending.push(() => resolve(actionResult(payload([]))));
      });
    await renderReport('First');

    for (let i = 0; i < 6; i++) {
      await clickRefresh();
    }
    await waitFor(() => host.toolCalls.length === 4, 'four calls in flight');

    await renderReport('Second');
    while (pending.length > 0) {
      pending.shift()!();
    }
    await waitFor(
      () =>
        host.document.querySelector('.a2ui-embed__content')?.getAttribute('aria-busy') === 'false',
      'the content to be idle',
    );
    expect(host.toolCalls.length).toBe(4);
  });

  it('aborts in-flight action calls and frees slots when the session is replaced', async () => {
    host = await EmbedTestHost.start();
    const app = embedApp().app;
    const originalCall = app.callServerTool.bind(app);
    const clientSignals: Array<AbortSignal | undefined> = [];
    spyOn(app, 'callServerTool').and.callFake((params, options) => {
      clientSignals.push(options?.signal);
      return originalCall(params, options);
    });

    const hostSignals: AbortSignal[] = [];
    let allowResolve = true;
    host.onToolCall = async (_params, extra) => {
      hostSignals.push(extra.signal);
      if (allowResolve) return actionResult(payload(titleUpdate('Updated')));
      return new Promise(() => {});
    };
    await renderReport('First');

    // Completed calls must not be aborted later when the session ends.
    await clickRefresh();
    await waitFor(() => surfaceText().includes('Updated'), 'the completed action');

    allowResolve = false;
    for (let i = 0; i < 4; i++) {
      await clickRefresh();
    }
    await waitFor(() => host.toolCalls.length === 5, 'four calls in flight');

    await renderReport('Second');
    await waitFor(
      () => hostSignals.slice(1).every(signal => signal.aborted),
      'the host to receive cancellation for every in-flight call',
    );
    await waitFor(
      () =>
        host.document.querySelector('.a2ui-embed__content')?.getAttribute('aria-busy') === 'false',
      'the content to be idle without waiting for hung responses',
    );
    expect(clientSignals.length).toBe(5);
    expect(clientSignals[0]?.aborted).toBeFalse();
    expect(clientSignals.slice(1).every(signal => signal?.aborted)).toBeTrue();
    expect(notice()).toBeNull();

    allowResolve = true;
    await clickRefresh();
    await waitFor(() => surfaceText().includes('Updated'), 'the replacement session action');
    expect(host.toolCalls.length).toBe(6);
  });

  it('aborts in-flight action calls when the app closes', async () => {
    host = await EmbedTestHost.start();
    let hostSignal: AbortSignal | undefined;
    host.onToolCall = (_params, extra) => {
      hostSignal = extra.signal;
      return new Promise(() => {});
    };
    await renderReport('First');

    await clickRefresh();
    await waitFor(() => host.toolCalls.length === 1, 'the action call');

    await embedApp().close();
    await waitFor(() => hostSignal?.aborted, 'the host to receive cancellation on close');
  });

  it('passes an explicit 60 s timeout and frees the slot when an action times out', async () => {
    host = await EmbedTestHost.start();
    const app = embedApp().app;
    const originalCall = app.callServerTool.bind(app);
    const recordedTimeouts: Array<number | undefined> = [];
    spyOn(app, 'callServerTool').and.callFake((params, options) => {
      recordedTimeouts.push(options?.timeout);
      return originalCall(params, {...options, timeout: 50});
    });

    let firstSignal: AbortSignal | undefined;
    let hang = true;
    host.onToolCall = async (_params, extra) => {
      if (hang) {
        firstSignal = extra.signal;
        return new Promise(() => {});
      }
      return actionResult(payload(titleUpdate('Recovered')));
    };
    await renderReport('First');

    await clickRefresh();
    const shown = await waitFor(notice, 'the timeout notice');
    expect(shown.textContent).toContain('timed out');
    await waitFor(() => firstSignal?.aborted, 'the host to receive cancellation on timeout');
    await waitFor(
      () =>
        host.document.querySelector('.a2ui-embed__content')?.getAttribute('aria-busy') === 'false',
      'the content to be idle after timeout',
    );
    expect(recordedTimeouts).toEqual([60_000]);
    expect(surfaceText()).toContain('First');

    hang = false;
    await clickRefresh();
    await waitFor(() => surfaceText().includes('Recovered'), 'the action after timeout');
  });

  it('applies the host theme and maps it onto the A2UI theme', async () => {
    host = await EmbedTestHost.start({
      hostContext: {
        theme: 'light',
        styles: hostStyles({'--color-background-primary': 'rgb(255, 255, 255)'}),
      },
    });
    await renderReport();
    const root = host.document.documentElement;
    const embed = host.document.querySelector('.a2ui-embed')!;
    const a2uiVariable = (name: string) => getComputedStyle(embed).getPropertyValue(name).trim();

    expect(root.getAttribute('data-theme')).toBe('light');
    expect(a2uiVariable('--a2ui-color-background')).toBe('rgb(255, 255, 255)');

    host.bridge.setHostContext({
      theme: 'dark',
      styles: hostStyles({
        '--color-background-primary': 'rgb(1, 2, 3)',
        '--color-background-tertiary': 'rgb(40, 50, 60)',
        '--color-text-primary': 'rgb(250, 250, 250)',
        '--color-border-primary': 'rgb(9, 9, 9)',
        '--border-width-regular': '2px',
        '--color-ring-primary': 'rgb(0, 128, 255)',
        '--font-sans': 'Arial',
      }),
    });

    await waitFor(() => root.getAttribute('data-theme') === 'dark', 'the dark theme');
    expect(root.style.colorScheme).toBe('dark');
    expect(a2uiVariable('--a2ui-color-background')).toBe('rgb(1, 2, 3)');
    expect(a2uiVariable('--a2ui-color-on-background')).toBe('rgb(250, 250, 250)');
    expect(a2uiVariable('--a2ui-color-border')).toBe('rgb(9, 9, 9)');
    expect(a2uiVariable('--a2ui-border')).toBe('2px solid rgb(9, 9, 9)');
    expect(a2uiVariable('--a2ui-color-primary')).toBe('rgb(0, 128, 255)');
    expect(a2uiVariable('--a2ui-color-primary-light')).toBe(
      'color-mix(in oklab, rgb(0, 128, 255) 85%, white)',
    );
    expect(a2uiVariable('--a2ui-color-primary-dark')).toBe(
      'color-mix(in oklab, rgb(0, 128, 255) 85%, black)',
    );
    expect(a2uiVariable('--a2ui-color-primary-hover')).toContain('rgb(0, 128, 255)');
    expect(a2uiVariable('--a2ui-color-secondary-light')).toBe(
      'color-mix(in oklab, rgb(40, 50, 60) 85%, white)',
    );
    expect(a2uiVariable('--a2ui-color-secondary-dark')).toBe(
      'color-mix(in oklab, rgb(40, 50, 60) 95%, black)',
    );
    expect(a2uiVariable('--a2ui-color-secondary-hover')).toContain('rgb(40, 50, 60)');
    expect(getComputedStyle(embed).fontFamily).toBe('Arial');
    const body = getComputedStyle(host.document.body);
    expect(body.fontFamily).toBe('Arial');
    expect(body.color).toBe('rgb(250, 250, 250)');
  });

  it('falls back to the A2UI theme when the host sends no style variables', async () => {
    host = await EmbedTestHost.start({hostContext: {theme: 'light'}});
    await renderReport();
    const embed = host.document.querySelector('.a2ui-embed')!;
    expect(getComputedStyle(embed).getPropertyValue('--a2ui-color-primary').trim()).toBe('#17e');
    const body = getComputedStyle(host.document.body);
    expect(body.fontFamily).toBe('system-ui, sans-serif');
    expect(body.color).toBe('rgb(51, 51, 51)');
  });

  it('reads text inside iframe shadow roots via deepText', async () => {
    host = await EmbedTestHost.start();
    const container = host.document.createElement('div');
    container.attachShadow({mode: 'open'}).textContent = 'Shadow content';
    host.document.body.append(container);

    expect(deepText(container)).toBe('Shadow content');
  });
});

describe('startEmbedApp model context', () => {
  const FORM_ID = 'form';
  let host: EmbedTestHost;

  afterEach(async () => {
    expect(host.cspViolations).withContext('CSP violations').toEqual([]);
    await host.dispose();
  });

  /** A surface with a text field bound to `/name`, created with `sendDataModel` when `shared`. */
  function formMessages(surfaceId: string, shared: boolean, name = 'Ada') {
    return [
      {
        version: '1.0',
        createSurface: {surfaceId, catalogId: CATALOG_ID, ...(shared ? {sendDataModel: true} : {})},
      },
      {version: '1.0', updateDataModel: {surfaceId, value: {name}}},
      {
        version: '1.0',
        updateComponents: {
          surfaceId,
          components: [
            {id: 'root', component: 'Column', children: ['name', 'done']},
            {id: 'name', component: 'TextField', label: 'Name', value: {'@path': '/name'}},
            {id: 'done', component: 'Button', child: 'done_label', action: {event: {name: 'done'}}},
            {id: 'done_label', component: 'Text', text: 'Done'},
          ],
        },
      },
    ];
  }

  async function renderForms(...forms: Array<{id: string; shared: boolean}>) {
    await host.sendPayload(payload(forms.flatMap(({id, shared}) => formMessages(id, shared))));
    await waitFor(
      () => host.document.querySelectorAll('a2ui-basic-textfield input').length === forms.length,
      'the text fields',
    );
  }

  function querySurface(surfaceId: string, selector: string): HTMLElement {
    const surface = Array.from(host.document.querySelectorAll('a2ui-surface')).find(
      element => (element as unknown as {surface?: {id: string}}).surface?.id === surfaceId,
    );
    const found = surface && deepQuery(surface, selector);
    if (!found) throw new Error(`No ${selector} in surface ${surfaceId}.`);
    return found;
  }

  function typeInto(surfaceId: string, value: string) {
    const input = querySurface(surfaceId, 'a2ui-basic-textfield input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles: true}));
  }

  function contextText(index: number): string | undefined {
    const block = host.modelContexts[index]?.content?.[0];
    return block?.type === 'text' ? block.text : undefined;
  }

  /** Waits past the debounce, so a pending update would have been sent. */
  function settle(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 600));
  }

  it('sends the data model of a sendDataModel surface after the user edits it', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});

    typeInto(FORM_ID, 'Grace');

    await waitFor(() => host.modelContexts.length > 0, 'a model context update');
    expect(host.modelContexts.length).toBe(1);
    expect(host.modelContexts[0].content?.length).toBe(1);
    expect(contextText(0)).toBe('A2UI surface "form" data model:\n{"name":"Grace"}');
  });

  it('sends nothing for the initial render or server updates', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});
    await settle();
    expect(host.modelContexts).toEqual([]);

    await host.sendPayload(payload(formMessages(FORM_ID, true, 'Server')));
    await settle();
    expect(host.modelContexts).toEqual([]);
  });

  it('sends the data model after an action result changes it', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});
    host.onToolCall = async () =>
      actionResult(
        payload([
          {version: '1.0', updateDataModel: {surfaceId: FORM_ID, path: '/name', value: 'Applied'}},
        ]),
      );

    querySurface(FORM_ID, 'a2ui-basic-button button').click();

    await waitFor(() => host.modelContexts.length > 0, 'a model context update');
    await settle();
    expect(host.modelContexts.length).toBe(1);
    expect(contextText(0)).toBe('A2UI surface "form" data model:\n{"name":"Applied"}');
  });

  it('sends nothing when an action result changes a surface without sendDataModel', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: false});
    host.onToolCall = async () =>
      actionResult(
        payload([
          {version: '1.0', updateDataModel: {surfaceId: FORM_ID, path: '/name', value: 'Applied'}},
        ]),
      );

    querySurface(FORM_ID, 'a2ui-basic-button button').click();
    await waitFor(() => host.toolCalls.length === 1, 'the action call');
    await settle();

    expect(host.modelContexts).toEqual([]);
  });

  it('sends nothing for surfaces without sendDataModel', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: false});

    typeInto(FORM_ID, 'Grace');
    await settle();

    expect(host.modelContexts).toEqual([]);
  });

  it('sends nothing when the host does not accept model context updates', async () => {
    host = await EmbedTestHost.start({capabilities: {serverTools: {}, message: {text: {}}}});
    await renderForms({id: FORM_ID, shared: true});

    typeInto(FORM_ID, 'Grace');
    await settle();

    expect(host.modelContexts).toEqual([]);
  });

  it('sends one update after a burst of edits', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});

    for (const value of ['G', 'Gr', 'Gra', 'Grace']) typeInto(FORM_ID, value);
    await settle();

    expect(host.modelContexts.length).toBe(1);
    expect(contextText(0)).toContain('{"name":"Grace"}');
  });

  it('sends the data models of every sendDataModel surface in one update', async () => {
    host = await EmbedTestHost.start();
    await renderForms(
      {id: 'shipping', shared: true},
      {id: 'notes', shared: false},
      {id: 'billing', shared: true},
    );

    typeInto('billing', 'Grace');
    await waitFor(() => host.modelContexts.length > 0, 'a model context update');

    expect(contextText(0)).toBe(
      'A2UI surface "shipping" data model:\n{"name":"Ada"}\n\n' +
        'A2UI surface "billing" data model:\n{"name":"Grace"}',
    );
  });

  it('clears the shared context when a new tool result replaces the surfaces', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});
    typeInto(FORM_ID, 'Grace');
    await waitFor(() => host.modelContexts.length === 1, 'a model context update');

    await renderForms({id: 'other', shared: true});

    await waitFor(() => host.modelContexts.length === 2, 'the context to clear');
    expect(host.modelContexts[1].content).toEqual([]);
  });

  it('replaces the shared context when a sendDataModel surface is deleted', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: 'shipping', shared: true}, {id: 'billing', shared: true});
    typeInto('billing', 'Grace');
    await waitFor(() => host.modelContexts.length === 1, 'a model context update');
    host.onToolCall = async () =>
      actionResult(payload([{version: '1.0', deleteSurface: {surfaceId: 'billing'}}]));

    querySurface('shipping', 'a2ui-basic-button button').click();

    await waitFor(() => host.modelContexts.length === 2, 'the context without the deleted surface');
    expect(contextText(1)).toBe('A2UI surface "shipping" data model:\n{"name":"Ada"}');
  });

  it('refreshes context once per batch and ignores deleting unshared surfaces', async () => {
    host = await EmbedTestHost.start();
    await renderForms(
      {id: 'a', shared: true},
      {id: 'b', shared: true},
      {id: 'c', shared: true},
      {id: 'notes', shared: false},
    );
    typeInto('a', 'Grace');
    await waitFor(() => host.modelContexts.length === 1, 'the initial model context update');

    host.onToolCall = async () =>
      actionResult(payload([{version: '1.0', deleteSurface: {surfaceId: 'notes'}}]));
    querySurface('a', 'a2ui-basic-button button').click();
    await waitFor(
      () => host.document.querySelectorAll('a2ui-surface').length === 3,
      'the unshared surface to be deleted',
    );
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.modelContexts.length).toBe(1);

    host.onToolCall = async () =>
      actionResult(
        payload([
          {version: '1.0', deleteSurface: {surfaceId: 'b'}},
          {version: '1.0', deleteSurface: {surfaceId: 'c'}},
        ]),
      );
    querySurface('a', 'a2ui-basic-button button').click();
    await waitFor(() => host.modelContexts.length === 2, 'the batched model context update');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.modelContexts.length).toBe(2);
    expect(contextText(1)).toBe('A2UI surface "a" data model:\n{"name":"Grace"}');
  });

  it('flushes pending model context updates before posting userMessage', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});
    let releaseContext!: () => void;
    host.onUpdateModelContext = () =>
      new Promise(resolve => {
        releaseContext = () => resolve({});
      });
    host.onToolCall = async () =>
      actionResult(
        payload(
          [
            {
              version: '1.0',
              updateDataModel: {surfaceId: FORM_ID, path: '/name', value: 'Applied'},
            },
          ],
          {userMessage: {text: 'Review form'}},
        ),
      );

    querySurface(FORM_ID, 'a2ui-basic-button button').click();

    await waitFor(() => host.modelContexts.length === 1, 'the flushed model context update');
    expect(contextText(0)).toBe('A2UI surface "form" data model:\n{"name":"Applied"}');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.messages).toEqual([]);

    releaseContext();
    await waitFor(() => host.messages.length === 1, 'the user message');
    expect(host.messages).toEqual([{role: 'user', content: [{type: 'text', text: 'Review form'}]}]);
    await settle();
    expect(host.modelContexts.length).toBe(1);
  });

  it('skips userMessage when the session is replaced while flushing model context', async () => {
    host = await EmbedTestHost.start();
    await renderForms({id: FORM_ID, shared: true});
    let releaseFirstContext!: () => void;
    host.onUpdateModelContext = async () => {
      if (host.modelContexts.length === 1) {
        await new Promise<void>(resolve => {
          releaseFirstContext = resolve;
        });
      }
      return {};
    };
    host.onToolCall = async () => actionResult(payload([], {userMessage: {text: 'Stale review'}}));

    typeInto(FORM_ID, 'Grace');
    querySurface(FORM_ID, 'a2ui-basic-button button').click();

    await waitFor(() => host.modelContexts.length === 1, 'the flushed model context update');
    await host.sendPayload(payload(formMessages('other', true)));
    await waitFor(() => host.modelContexts.length === 2, 'the cleared model context update');
    releaseFirstContext();
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(host.messages).toEqual([]);
  });
});

describe('startEmbedApp markdown', () => {
  let host: EmbedTestHost;

  afterEach(async () => {
    expect(host.cspViolations).withContext('CSP violations').toEqual([]);
    await host.dispose();
  });

  /** Starts the app and spies on the warnings it logs. */
  async function start(options: EmbedTestHostOptions = {}): Promise<jasmine.Spy> {
    host = await EmbedTestHost.start(options);
    return spyOn(
      (host.iframe.contentWindow as Window & typeof globalThis).console,
      'warn',
    ).and.callThrough();
  }

  async function renderText(text: string) {
    await host.sendPayload(
      payload([
        {version: '1.0', createSurface: {surfaceId: SURFACE_ID, catalogId: CATALOG_ID}},
        {
          version: '1.0',
          updateComponents: {
            surfaceId: SURFACE_ID,
            components: [
              {id: 'root', component: 'Column', children: ['body']},
              {id: 'body', component: 'Text', text},
            ],
          },
        },
      ]),
    );
  }

  /** The rendered body Text, once its content no longer is the plain placeholder. */
  function renderedText(): Promise<HTMLElement> {
    return waitFor(() => {
      const text = deepQuery(host.document, '.a2ui-text-body');
      return text && !text.querySelector('.no-markdown-renderer') ? text : null;
    }, 'the rendered text');
  }

  function markdownWarnings(warn: jasmine.Spy): unknown[][] {
    return warn.calls.allArgs().filter(args => String(args[0]).includes('MarkdownDirective'));
  }

  it('renders headings, lists, code and link and image text without a warning', async () => {
    const warn = await start();
    await renderText(
      '## Steps\n\n- Open the **issue**\n- Run `yarn test`\n\n[Docs](https://a2ui.org/docs) ![Chart](https://a2ui.org/chart.png)',
    );

    const text = await renderedText();

    expect(text.querySelector('h2')?.textContent).toBe('Steps');
    expect(Array.from(text.querySelectorAll('li'), item => item.textContent)).toEqual([
      'Open the issue',
      'Run yarn test',
    ]);
    expect(text.querySelector('strong')?.textContent).toBe('issue');
    expect(text.querySelector('code')?.textContent).toBe('yarn test');
    expect(text.querySelector('a, img')).toBeNull();
    expect(text.textContent).toContain('Docs Chart');
    expect(markdownWarnings(warn)).toEqual([]);
  });

  it('escapes raw HTML and drops script links', async () => {
    await start();
    await renderText(
      '<img src=x onerror="window.injected = true"><b>bold</b> [run](javascript:alert(1))',
    );

    const text = await renderedText();

    expect(text.querySelector('img, b, script')).toBeNull();
    expect(text.querySelector('a')).toBeNull();
    expect(text.textContent).toContain('<b>bold</b>');
    expect(text.textContent).toContain('[run](javascript:alert(1))');
    expect((host.iframe.contentWindow as unknown as {injected?: boolean}).injected).toBeUndefined();
  });

  it('opens links through the host instead of navigating the app', async () => {
    await start({app: 'embed_app_links'});
    await renderText('See [the issue](https://github.com/a2ui-project/a2ui/issues/1).');
    const link = await waitFor(
      () => deepQuery(host.document, '.a2ui-text-body a') as HTMLAnchorElement | null,
      'the link',
    );

    link.click();

    await waitFor(() => host.openedLinks.length === 1, 'the open-link request');
    expect(host.openedLinks).toEqual(['https://github.com/a2ui-project/a2ui/issues/1']);
    expect(host.iframe.contentWindow!.location.href).toBe('about:srcdoc');
    expect(host.document.querySelector('a2ui-surface')).not.toBeNull();
  });

  it('shows a notice when the host does not open links', async () => {
    await start({app: 'embed_app_links', capabilities: {serverTools: {}}});
    await renderText('[Docs](https://a2ui.org/docs)');
    const link = await waitFor(() => deepQuery(host.document, '.a2ui-text-body a'), 'the link');

    link.click();

    const notice = await waitFor(
      () => host.document.querySelector('.a2ui-embed__notice'),
      'the notice',
    );
    expect(notice.textContent).toContain('https://a2ui.org/docs');
    expect(host.openedLinks).toEqual([]);
    expect(host.iframe.contentWindow!.location.href).toBe('about:srcdoc');
  });

  it('shows a notice when opening a link rejects', async () => {
    await start({app: 'embed_app_links'});
    host.onOpenLink = async () => {
      throw new Error('Blocked by policy');
    };
    await renderText('[Docs](https://a2ui.org/docs)');
    const link = await waitFor(() => deepQuery(host.document, '.a2ui-text-body a'), 'the link');

    link.click();

    const notice = await waitFor(
      () => host.document.querySelector('.a2ui-embed__notice'),
      'the open-link error notice',
    );
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.textContent).toContain('The link could not be opened:');
    expect(notice.textContent).toContain('Blocked by policy');
    expect(host.openedLinks).toEqual(['https://a2ui.org/docs']);
  });

  it('suppresses an open-link error notice after the session is replaced', async () => {
    await start({app: 'embed_app_links'});
    let rejectOpenLink: ((error: Error) => void) | undefined;
    host.onOpenLink = () =>
      new Promise((_, reject) => {
        rejectOpenLink = reject;
      });
    await renderText('[Docs](https://a2ui.org/docs)');
    const link = await waitFor(() => deepQuery(host.document, '.a2ui-text-body a'), 'the link');

    link.click();
    await waitFor(() => host.openedLinks.length === 1, 'the open-link request');

    await renderText('Replacement view');
    await waitFor(
      () => deepQuery(host.document, '.a2ui-text-body')?.textContent?.includes('Replacement view'),
      'the replacement view',
    );

    const frame = host.iframe.contentWindow!;
    const errorDelivered = new Promise<void>(resolve => {
      const onMessage = (event: MessageEvent) => {
        if (event.data && typeof event.data === 'object' && 'error' in event.data) {
          frame.removeEventListener('message', onMessage);
          setTimeout(resolve, 0);
        }
      };
      frame.addEventListener('message', onMessage);
    });
    rejectOpenLink!(new Error('Blocked by policy'));
    await errorDelivered;

    expect(host.document.querySelector('.a2ui-embed__notice')).toBeNull();
  });

  it('suppresses an open-link error notice after close', async () => {
    await start({app: 'embed_app_links'});
    let resolveOpenLink: ((result: {isError?: boolean}) => void) | undefined;
    host.onOpenLink = () =>
      new Promise(resolve => {
        resolveOpenLink = resolve;
      });
    await renderText('[Docs](https://a2ui.org/docs)');
    const embed = host.document.querySelector('.a2ui-embed')!;
    const link = await waitFor(() => deepQuery(host.document, '.a2ui-text-body a'), 'the link');

    link.click();
    await waitFor(() => host.openedLinks.length === 1, 'the open-link request');

    await (
      host.iframe.contentWindow as Window & {embedApp?: {close(): Promise<void>}}
    ).embedApp!.close();
    await new Promise(resolve => setTimeout(resolve, 0));
    resolveOpenLink!({});

    expect(embed.querySelector('.a2ui-embed__notice')).toBeNull();
    expect(embed.childElementCount).toBe(0);
  });

  it('scrolls in-page fragment links without navigating the srcdoc frame', async () => {
    await start({app: 'embed_app_links'});
    await renderText('[Jump](#section) [Encoded](#my%20section) [Bad](#bad) [Top](#)');
    const text = await waitFor(() => {
      const body = deepQuery(host.document, '.a2ui-text-body');
      return body && body.querySelectorAll('a').length === 4 ? body : null;
    }, 'the fragment links');
    const links = Array.from(text.querySelectorAll('a'));
    // Set raw malformed percent-encoding directly because markdown-it escapes partial sequences.
    links[2].setAttribute('href', '#%E0%A4%A');

    const section = host.document.createElement('div');
    section.id = 'section';
    const scrollSection = spyOn(section, 'scrollIntoView');
    const encoded = host.document.createElement('div');
    encoded.id = 'my section';
    const scrollEncoded = spyOn(encoded, 'scrollIntoView');
    text.append(section, encoded);

    const frame = host.iframe.contentWindow!;
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.error ?? event.message);
    frame.addEventListener('error', onError);
    for (const link of links) {
      const click = new MouseEvent('click', {bubbles: true, composed: true, cancelable: true});
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBeTrue();
    }
    frame.removeEventListener('error', onError);

    expect(errors).toEqual([]);
    expect(scrollSection).toHaveBeenCalledTimes(1);
    expect(scrollEncoded).toHaveBeenCalledTimes(1);

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.openedLinks).toEqual([]);
    expect(frame.location.href).toBe('about:srcdoc');
  });

  it('prevents navigation and does not open relative or malformed links', async () => {
    await start({app: 'embed_app_links'});
    await renderText(
      '[Local](/docs) [Empty]() [Proto](//example.com/p) [SingleHttps](https:/docs) [SingleHttp](http:/docs)',
    );
    const links = await waitFor(() => {
      const found = deepQuery(host.document, '.a2ui-text-body')?.querySelectorAll('a');
      return found && found.length === 5 ? Array.from(found) : null;
    }, 'the non-openable links');
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      '/docs',
      '',
      '//example.com/p',
      'https:/docs',
      'http:/docs',
    ]);

    for (const link of links) {
      const click = new MouseEvent('click', {bubbles: true, composed: true, cancelable: true});
      link.dispatchEvent(click);
      expect(click.defaultPrevented).toBeTrue();
    }

    // ui/open-link crosses postMessage asynchronously, so yield before checking it stayed empty.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(host.openedLinks).toEqual([]);
    expect(host.iframe.contentWindow!.location.href).toBe('about:srcdoc');
    expect(host.document.querySelector('a2ui-surface')).not.toBeNull();
  });

  it('shows the text as typed without a markdown renderer, and logs no warning', async () => {
    const warn = await start({app: 'embed_app_plain'});
    await renderText('## Steps <b>now</b>');

    const text = await renderedText();

    expect(text.textContent?.trim()).toBe('## Steps <b>now</b>');
    expect(text.querySelector('h2, b')).toBeNull();
    expect(markdownWarnings(warn)).toEqual([]);
  });
});
