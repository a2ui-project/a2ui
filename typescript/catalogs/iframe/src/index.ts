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
 * `@a2ui/catalog-iframe`: the A2UI iframe catalog. This entry point exposes the catalog with its
 * two universal components, re-exported sandbox configuration and host helpers from
 * `@a2ui/sandbox`, and the `a2ui_*` host bridge.
 */

export {
  DEFAULT_SANDBOX_BASE_URL,
  configureSandbox,
  resolveSandboxUrl,
  sendSandboxResourceReady,
  type FrameHost,
  type FrameHostSubscription,
  type ResolveSandboxUrlOptions,
  type SandboxConfig,
  type SandboxMode,
  type SandboxResource,
} from '@a2ui/sandbox';

export {
  WebAppFrameBridge,
  type WebAppFrameBridgeOptions,
  type WebAppFrameBridgeProps,
} from './bridge/web_app_frame_bridge.js';
export {IFRAME_CATALOG_ID, iframeCatalog} from './catalog.js';
export {
  A2uiWebAppFrameSrcdoc,
  WebAppFrameSrcdocApi,
  type WebAppFrameSrcdocProps,
} from './components/web_app_frame_srcdoc.js';
export {
  A2uiWebAppFrameUrl,
  WebAppFrameUrlApi,
  type WebAppFrameUrlProps,
} from './components/web_app_frame_url.js';
