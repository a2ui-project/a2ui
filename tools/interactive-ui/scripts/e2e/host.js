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
 * Minimal MCP Apps host built on `@modelcontextprotocol/ext-apps/app-bridge`.
 * Loads `dist/a2ui-app.html` into a cross-origin `sandbox="allow-scripts"` iframe
 * under strict MCP Apps CSP (`default-src 'none'`) and logs `tools/call`,
 * `ui/message`, `ui/update-model-context`, `ui/open-link`, and resize events.
 */

import {AppBridge, PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';

const MAX_FRAME_HEIGHT = 800;

const HOST_CAPABILITIES = {
  serverTools: {},
  message: {text: {}},
  updateModelContext: {text: {}},
  openLinks: {},
};

const THEMES = {
  light: {
    '--color-background-primary': '#ffffff',
    '--color-background-secondary': '#f4f6fa',
    '--color-background-tertiary': '#e6eaf2',
    '--color-text-primary': '#111827',
    '--color-text-secondary': '#4b5563',
    '--color-border-primary': '#d1d5db',
    '--color-ring-primary': '#2563eb',
    '--border-radius-md': '10px',
    '--font-sans': 'system-ui, -apple-system, sans-serif',
  },
  dark: {
    '--color-background-primary': '#111622',
    '--color-background-secondary': '#182030',
    '--color-background-tertiary': '#222d42',
    '--color-text-primary': '#f1f5f9',
    '--color-text-secondary': '#94a3b8',
    '--color-border-primary': '#2a364c',
    '--color-ring-primary': '#3b82f6',
    '--border-radius-md': '10px',
    '--font-sans': 'system-ui, -apple-system, sans-serif',
  },
};

function hostContext(theme) {
  return {
    theme,
    displayMode: 'inline',
    platform: 'web',
    containerDimensions: {maxHeight: MAX_FRAME_HEIGHT},
    styles: {variables: THEMES[theme]},
  };
}

const log = {toolCalls: [], messages: [], modelContexts: [], openLinks: [], sizes: []};
let frameCount = 0;

async function render(appUrl, toolArguments, toolResult, theme = 'dark') {
  const id = `app-${++frameCount}`;
  const section = document.createElement('section');
  section.style.cssText = 'margin: 0 0 16px;';
  const iframe = document.createElement('iframe');
  iframe.id = id;
  iframe.name = id;
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.style.cssText = `width: 740px; height: 150px; border: none; border-radius: 14px; display: block; background: ${THEMES[theme]['--color-background-primary']};`;
  section.append(iframe);
  document.body.append(section);
  section.scrollIntoView();

  const bridge = new AppBridge(
    null,
    {name: 'interactive-ui-e2e-host', version: '0.0.0'},
    HOST_CAPABILITIES,
    {hostContext: hostContext(theme)},
  );
  bridge.oncalltool = async params => {
    log.toolCalls.push({frame: id, params});
    return window.harnessCallTool(params);
  };
  bridge.onmessage = async params => {
    log.messages.push({frame: id, params});
    return {};
  };
  bridge.onupdatemodelcontext = async params => {
    log.modelContexts.push({frame: id, params});
    return {};
  };
  bridge.onopenlink = async params => {
    log.openLinks.push({frame: id, params});
    return {};
  };
  bridge.onsizechange = params => {
    log.sizes.push({frame: id, params});
    if (typeof params.height === 'number') {
      iframe.style.height = `${Math.min(params.height, MAX_FRAME_HEIGHT)}px`;
    }
  };
  const initialized = new Promise(resolve => {
    bridge.oninitialized = resolve;
  });
  iframe.src = appUrl;
  const contentWindow = iframe.contentWindow;
  await bridge.connect(new PostMessageTransport(contentWindow, contentWindow));
  await initialized;
  await bridge.sendToolInput({arguments: toolArguments});
  await bridge.sendToolResult(toolResult);
  return id;
}

window.host = {render, log};
