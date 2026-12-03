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
 * Curated zero-egress A2UI Express few-shot examples and host guidance for
 * `get_ui_guide`. Every example is verified in unit tests and Playwright E2E.
 */

import {INTERACTIVE_UI_CATALOG_ID} from './catalog/catalog_id.js';

export const INTERACTIVE_UI_EXAMPLES: Record<string, string> = {
  decision_card: [
    'surface("db_decision", sendDataModel=true)',
    '$/selected_db = ["postgres"]',
    'root = Card(Column([',
    '  Row([',
    '    Text("### Choose primary data store"),',
    '    Badge(text="Decision needed", tone="info")',
    '  ], justify="spaceBetween", align="center"),',
    '  Stepper(steps=[',
    '    {id: "scope", label: "Scope", detail: "Done"},',
    '    {id: "storage", label: "Storage", detail: "Current"},',
    '    {id: "rollout", label: "Rollout", detail: "Next"}',
    '  ], current="storage", tone="info"),',
    '  ChoiceCards(options=[',
    '    {value: "postgres", label: "Managed PostgreSQL", description: "Strong ACID transactions, low operational overhead, straightforward migrations.", badge: "Recommended", tone: "success"},',
    '    {value: "spanner", label: "Global Distributed SQL", description: "Multi-region strong consistency and elastic scaling at higher baseline cost.", badge: "Multi-region", tone: "info"},',
    '    {value: "defer", label: "Defer decision", quiet: true}',
    '  ], value=$/selected_db, variant="single"),',
    '  Row([',
    '    Button(Text("Confirm choice"), variant="primary", action=Event("submit", {action: "confirm_storage", summary: $/selected_db}))',
    '  ], justify="end")',
    ']))',
  ].join('\n'),

  comparison_chart_table: [
    'surface("runtime_benchmark", sendDataModel=true)',
    '$/selected_row = "edge_wasm"',
    '$/selected_bar = ""',
    '$/kpis = [',
    '  {label: "Fastest p95", value: "18 ms", delta: "-42%", tone: "success"},',
    '  {label: "Peak RPS", value: "4,820", delta: "+2.1x", tone: "info"},',
    '  {label: "Memory", value: "64 MB", delta: "-38%", tone: "success"}',
    ']',
    '$/labels = ["Node 24", "Edge Wasm", "Go Service", "Python FastAPI"]',
    '$/series = [',
    '  {name: "p50 latency", values: [22, 9, 12, 34]},',
    '  {name: "p95 latency", values: [48, 18, 25, 79]}',
    ']',
    '$/rows = [',
    '  {id: "edge_wasm", runtime: "Edge Wasm", p95: 18, rps: 4820, readiness: 92, status: {text: "Recommended", tone: "success"}},',
    '  {id: "go_svc", runtime: "Go Service", p95: 25, rps: 4310, readiness: 88, status: {text: "Strong", tone: "info"}},',
    '  {id: "node_24", runtime: "Node 24", p95: 48, rps: 2350, readiness: 96, status: {text: "Baseline", tone: "neutral"}},',
    '  {id: "py_fast", runtime: "Python FastAPI", p95: 79, rps: 1420, readiness: 78, status: {text: "Slower", tone: "warning"}}',
    ']',
    'root = Card(Column([',
    '  Row([',
    '    Text("### Runtime latency comparison"),',
    '    Badge(text="4 candidates", tone="neutral")',
    '  ], justify="spaceBetween", align="center"),',
    '  KpiStrip(items=$/kpis),',
    '  Chart(variant="bar", title="Latency by runtime (lower is better)", labels=$/labels, series=$/series, unit="ms", height=175, selected=$/selected_bar),',
    '  Table(columns=[',
    '    {key: "runtime", label: "Runtime", kind: "text"},',
    '    {key: "p95", label: "p95 (ms)", kind: "number"},',
    '    {key: "rps", label: "Req/s", kind: "number"},',
    '    {key: "readiness", label: "Readiness", kind: "progress"},',
    '    {key: "status", label: "Verdict", kind: "badge"}',
    '  ], rows=$/rows, dense=true, selected=$/selected_row),',
    '  Collapsible(title="Benchmark methodology", summary="10k req warm load, 3 runs", badge="Notes", child=Text("Measured on 4-vCPU containers after a 60-second warm-up with 128 concurrent connections."))',
    ']))',
  ].join('\n'),

  side_by_side_comparison: [
    'surface("option_compare", sendDataModel=true)',
    '$/picked = ["option_a"]',
    '$/specs = [',
    '  {id: "anc", metric: "Noise cancellation", a: "Industry-leading", b: "Top-tier"},',
    '  {id: "battery", metric: "Battery (ANC on)", a: "30 hrs", b: "24 hrs"},',
    '  {id: "fold", metric: "Portability", a: "Swivel flat", b: "Folds compact"}',
    ']',
    'root = Card(Column([',
    '  Row([',
    '    Text("### Compare two options"),',
    '    Badge(text="Side-by-side", tone="info")',
    '  ], justify="spaceBetween", align="center"),',
    '  ChoiceCards(options=[',
    '    {value: "option_a", label: "Option A", description: "30h battery, clear calls, lower price.", badge: "Best value", tone: "success"},',
    '    {value: "option_b", label: "Option B", description: "Plush comfort, compact folding case, spatial audio.", badge: "Best comfort", tone: "info"}',
    '  ], value=$/picked, variant="single", direction="row"),',
    '  Table(columns=[',
    '    {key: "metric", label: "Feature"},',
    '    {key: "a", label: "Option A"},',
    '    {key: "b", label: "Option B"}',
    '  ], rows=$/specs, dense=true),',
    '  Row([',
    '    Button(Text("Continue with pick"), variant="primary", action=Event("submit", {action: "pick_option", summary: $/picked}))',
    '  ], justify="end")',
    ']))',
  ].join('\n'),

  tradeoff_form: [
    'surface("release_controls", sendDataModel=true)',
    '$/rollout_pct = 25',
    '$/auto_rollback = true',
    '$/owner_note = "Hold canary for 2 hours before promoting to 100%."',
    'root = Card(Column([',
    '  Row([',
    '    Text("### Configure canary rollout"),',
    '    Badge(text="Ready", tone="success", pulse=true)',
    '  ], justify="spaceBetween", align="center"),',
    '  ProgressBar(value=$/rollout_pct, max=100, label="Target production traffic", summary=formatString("${/rollout_pct}% traffic"), tone="info"),',
    '  Slider(label="Initial canary percentage", min=5, max=100, steps=19, value=$/rollout_pct),',
    '  Text(formatString("Current target: ${/rollout_pct}% of production traffic"), variant="caption"),',
    '  CheckBox(label="Enable automatic rollback on >0.5% error rate", value=$/auto_rollback),',
    '  TextField(label="Rollout note", value=$/owner_note, placeholder="Optional note for release log"),',
    '  Row([',
    '    Button(Text("Apply rollout settings"), variant="primary", action=Event("submit", {action: "apply_rollout", summary: formatString("${/rollout_pct}% canary (autoRollback=${/auto_rollback}): ${/owner_note}")}))',
    '  ], justify="end")',
    ']))',
  ].join('\n'),
};

/**
 * Examples keyed by catalog ID for `ExpressFormatFactory` (`prompt-generator.ts`
 * looks up `examples[catalog.id]`).
 */
export const INTERACTIVE_UI_CATALOG_EXAMPLES: Record<string, string> = {
  [INTERACTIVE_UI_CATALOG_ID]: Object.entries(INTERACTIVE_UI_EXAMPLES)
    .map(([name, source]) => `#### Example: \`${name}\`\n<a2ui>\n${source}\n</a2ui>`)
    .join('\n\n'),
};

export const INTERACTIVE_UI_EXTRA_INSTRUCTIONS = [
  '## Quick Composition Tips',
  '',
  '- Wrap top-level inline cards in `Card(Column([...]))` for consistent framing across light and dark hosts.',
  '- Use `ChoiceCards` instead of plain `ChoicePicker` when options benefit from descriptions, recommendation badges, side-by-side comparison (`direction="row"`), or a quiet `"Defer"` option.',
  '- Pre-select your recommended choice in `$/...` (for example `$/choice = ["recommended_id"]`) so the user only changes exceptions.',
  '- Do not pass external `http:` or `https:` image URLs and do not use `Icon` (this server is strictly zero-egress under default MCP Apps CSP); use inline SVG `Chart`, `Badge`, `KpiStrip`, `Table`, and clean text.',
  '- For `Table` link cells, pass `{label: "View docs", url: "https://..."}` so clicks open through the host.',
].join('\n');
