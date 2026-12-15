# A2UI Decision Playground Client (Lit)

Standalone Lit web client and split-screen pipeline inspector for the [Decision Playground Agent](../../../agent/adk/decision_playground/README.md).

## Running Locally

1. Start the Decision Playground agent on port `10010`:

   ```bash
   cd samples/agent/adk/decision_playground
   ./run.sh mock
   ```

2. Start the Lit client:

   ```bash
   cd samples/client/lit/decision_playground
   yarn serve
   ```

   Open `http://localhost:<port>/` using the port Vite prints. No `?app=` query parameter is required.

## Testing

```bash
yarn test
```
