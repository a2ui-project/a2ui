---
name: interactive-ui
description: Renders interactive inline comparison tables, decision cards, charts, KPI summaries, budgets, and parameter sliders directly in chat via the zero-egress Interactive UI MCP App. Use when the user compares options, asks for help deciding, wants a visual cost or metric breakdown, or wants to tune parameters interactively.
---

# Interactive UI

Use the `interactive-ui` MCP server (`get_ui_guide` and `render_ui_card`) when an interactive visual card communicates better than plain prose or a static Markdown table:

1. Comparisons and option decisions (2 or more options with pros, cons, and recommendations).
2. Quantitative breakdowns, benchmarks, or multi-series charts (4 or more data points).
3. Interactive calculators, planners, or configuration controls (sliders, checkboxes, and live summaries).
4. Step-by-step workflows or multi-section summaries with collapsible detail notes.

Skip interactive cards for short factual answers, 1 to 3 scalar numbers, or simple code edits.

## Workflow

1. Call `get_ui_guide` once per session to inspect component signatures, syntax, and examples.
2. Gather all facts and metrics first before rendering.
3. Call `render_ui_card` as the final tool call of the turn so the host keeps the interactive card hoisted inline above your short reply.
4. Keep cards compact (under 700px tall); put secondary notes inside `Collapsible` or `Tabs`.
5. Pre-select your recommended option in `$/...` and wire a primary `Button` to `Event("submit", {action: "...", summary: $/...})` when the user needs to confirm a choice.

## Constraints

1. This server is strictly zero-egress: do not pass external `http:` or `https:` image URLs and do not use `Icon`. Use inline SVG `Chart`, `Badge`, `KpiStrip`, `ChoiceCards`, `Table`, and clean text instead.
2. Keep visible card copy natural and focused on the user's task; do not mention protocol names, tool names, or syntax tokens in rendered labels.
