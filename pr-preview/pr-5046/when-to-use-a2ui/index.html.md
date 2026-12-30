# When to Use A2UI

> How A2UI compares with MCP Apps, the Vercel AI SDK and json-render, and when to use each.

Canonical URL: https://a2ui.org/when-to-use-a2ui/

A2UI is an open protocol for agent-driven UI. An agent sends layout data, and the app renders it with its own native components on web, Flutter, SwiftUI and Jetpack Compose.

## When should I use A2UI?

- Your app should adapt its UI to many user journeys, using an agent that understands the user and your domain.
- The UI must match your design system, accessibility and theming exactly, rather than look like an embedded page.
- You target more than one platform from the same agent: web, mobile, desktop, TV or wearables.
- The UI comes from a remote, third-party or untrusted agent or MCP server, which must not send code to your app.

A2UI builds the UI either dynamically from low-level components or from predefined templates. The trade-off: you can't drop arbitrary HTML or JavaScript into the app.

## How does A2UI compare?

|                            | A2UI                                                   | MCP Apps                                   | Vercel AI SDK (generative UI)              | json-render                                                       |
| -------------------------- | ------------------------------------------------------ | ------------------------------------------ | ------------------------------------------ | ----------------------------------------------------------------- |
| What the agent sends       | Layout data: components from your catalog, plus data   | A link to a pre-built HTML app (`ui://`)   | Tool calls whose results your code renders | A JSON spec built from components in your catalog                 |
| Who renders it             | Your app, with native components                       | The host, in a sandboxed iframe or webview | Your React (or Vue, Svelte, Angular) code  | json-render renderers                                             |
| Platforms                  | React, Angular, Lit, Flutter, SwiftUI, Jetpack Compose | Web (iframe or webview) in MCP Apps hosts  | JavaScript web frameworks                  | React, Vue, Svelte, Solid, React Native, and PDF, email and video |
| Runs third-party code      | No                                                     | Yes, sandboxed                             | No (your own code)                         | No                                                                |
| Matches your design system | Exactly, through your catalog                          | No, the server owns the look               | Yes, in your own components                | Yes, through your catalog (or prebuilt ones such as shadcn)       |
| Open protocol              | Yes (Apache 2.0, versioned spec)                       | Yes (MCP extension)                        | Library, not a wire protocol               | Library, not a wire protocol                                      |

## How is A2UI different from MCP Apps?

MCP Apps embed an essentially arbitrary third-party web app inside an iframe or webview. You pay the costs of the web (higher latency, more memory, large network payloads, lower UI fidelity on mobile), and in return you get the whole web ecosystem. The agent lives outside the MCP App, in the host app.

With A2UI, the agent or the host app builds the UI natively, within guardrails you set. Latency, memory use and payloads are small, and the UI matches your design system.

The two work together. See the [MCP overview](https://a2ui.org/guides/mcp-overview/): you can embed MCP Apps in A2UI surfaces, render A2UI inside an MCP Apps host, or serve A2UI layouts from an MCP server.

## How is A2UI different from the Vercel AI SDK?

The Vercel AI SDK is a TypeScript toolkit for calling models, streaming and tool calling. Its generative UI renders tool results as your own components in JavaScript web frameworks. A2UI is a UI protocol: the same agent output renders natively on web and mobile, and across trust boundaries.

They aren't exclusive. You can use the AI SDK to call the model and A2UI to describe the UI. See [How to Integrate A2UI into an Agent](https://a2ui.org/guides/agent-integration/).

## How is A2UI different from json-render?

json-render (Vercel Labs) is the closest to A2UI: the model produces a JSON spec built from components in a catalog you define, and json-render streams it into JavaScript renderers such as React, React Native, PDF and email. The differences: A2UI is an open, versioned protocol with incremental updates (`updateComponents`, `updateDataModel`) and native renderers for Flutter, SwiftUI and Jetpack Compose as well as the web, and it's designed for remote and multi-agent setups where the UI crosses a trust boundary.

## Can I start without a decision?

Yes. Start with the [Quickstart](https://a2ui.org/quickstart/). Agents can load the official skill with `npx skills add a2ui-project/a2ui`, or read [llms.txt](https://a2ui.org/llms.txt).
