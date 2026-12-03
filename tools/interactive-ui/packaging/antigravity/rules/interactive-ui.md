# Interactive UI Cards (`interactive-ui`)

When the user compares options or products, weighs pros and cons for a decision, explores a budget or metric breakdown (4 or more data points), or wants interactive sliders and controls, render an inline card using the `interactive-ui` MCP server (`get_ui_guide` once per session, then `render_ui_card` as the final tool call of your turn).

1. **Decisions and comparisons:** Use `ChoiceCards` with the recommended choice pre-selected in `$/...`, a `badge: "Recommended"` (`tone: "success"`), and a primary `Button` wired to `Event("submit", {action: "...", summary: $/...})`.
2. **Charts and metrics:** Combine `KpiStrip`, inline SVG `Chart`, and a sortable `Table`; put secondary notes inside `Collapsible` or `Tabs`.
3. **Interactive controls:** Combine `Slider`, `ProgressBar`, `CheckBox`, and `TextField` bound to shared `$/...` state.
4. **When to skip:** Keep short factual answers, 1 to 3 scalar numbers, and simple code edits in plain Markdown.
5. **Zero-egress constraint:** Do not pass external `http:` or `https:` image URLs and do not use `Icon`. Keep visible labels natural and free of protocol or tool names.
