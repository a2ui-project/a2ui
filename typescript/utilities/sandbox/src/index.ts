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
 * `@a2ui/sandbox`: double-iframe sandbox proxy, handshake utilities, payload validation, two-way
 * data model sync, sizing, and host-side frame helpers for A2UI catalogs.
 *
 * This root entry point has no UI framework runtime dependency. Import `@a2ui/sandbox/lit` for the
 * Lit-based `SandboxedFrameElement` base class, `@a2ui/sandbox/testing` for `FakeFrameHost`, and
 * `@a2ui/sandbox/sandbox/*` for the built proxy pages (`sandbox.html`, `sandbox-url.html`,
 * `sandbox.js`).
 */

export {ComponentContextFrameHost} from './component_context_frame_host.js';
export {
  DataModelSync,
  deepEqual,
  resolveBoundPath,
  type DataModelChange,
  type DataModelChangeResult,
  type DataModelSyncOptions,
  type DataModelUpdate,
} from './data_model_sync.js';
export {type FrameHost, type FrameHostSubscription} from './frame_host.js';
export {
  FrameSizing,
  measureHostContext,
  observeHostContext,
  type FrameHostContext,
  type FrameSizingOptions,
} from './frame_sizing.js';
export {
  FORBIDDEN_PROTOTYPE_KEYS,
  MAX_PAYLOAD_NESTING_DEPTH,
  MAX_PAYLOAD_SIZE_BYTES,
  validateMessagePayload,
  type PayloadValidationResult,
} from './payload_validation.js';
export {
  A2uiSandboxMessageType,
  DEFAULT_INNER_SANDBOX,
  HOST_ORIGINS_META_NAME,
  LOGGING_MESSAGE_NOTIFICATION,
  PROXY_READY_NOTIFICATION,
  RESOURCE_READY_NOTIFICATION,
  SANDBOX_PROXY_LOGGER,
  SENSITIVE_PERMISSIONS,
  SandboxErrorCode,
  buildAllowAttribute,
  buildInnerCspContent,
  buildPermissionsPolicy,
  buildProxyFramePolicy,
  createAllowedReferrerPattern,
  createSandboxErrorMessages,
  injectCspMeta,
  normalizeOrigin,
  readAllowedHostOrigins,
  resolveInnerSandbox,
  startSandboxProxy,
  type SandboxCsp,
  type SandboxPermissions,
  type SandboxProxyDocument,
  type SandboxProxyEnvironment,
  type SandboxProxyMessageTarget,
  type SandboxProxyWindow,
} from './sandbox.js';
export {
  createSandboxResourceReadyMessage,
  isMessageFromFrame,
  isSandboxProxyReadyMessage,
  listenForSandboxError,
  listenForSandboxProxyReady,
  readSandboxError,
  sendSandboxResourceReady,
  type MessageListenerTarget,
  type SandboxError,
  type SandboxErrorListenerOptions,
  type SandboxProtocol,
  type SandboxProxyReadyListenerOptions,
  type SandboxResource,
  type SendSandboxResourceReadyOptions,
} from './sandbox_bootstrap.js';
export {
  DEFAULT_SANDBOX_BASE_URL,
  DISABLE_SECURITY_SELF_TEST_PARAM,
  SANDBOX_PAGES,
  configureSandbox,
  getSandboxConfig,
  resetSandboxConfig,
  resolveSandboxUrl,
  type ResolveSandboxUrlOptions,
  type SandboxConfig,
  type SandboxMode,
} from './sandbox_config.js';
