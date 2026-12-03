#!/usr/bin/env node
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
 * Runtime-only stdio entrypoint bundled into store distributions (`.vsix`, `.mcpb`,
 * Antigravity, OpenAI Codex). Imports only the zero-egress MCP server with no build
 * tool dependencies.
 */

import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';

import {createInteractiveUiServer} from './server.js';

const {server} = createInteractiveUiServer();
await server.connect(new StdioServerTransport());
