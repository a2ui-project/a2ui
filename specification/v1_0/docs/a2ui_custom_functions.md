# Defining Custom Functions

A2UI functions are defined inside a Catalog. When defining your own catalog, you can include custom functions that are specific to your application or design system.

This guide demonstrates how to define a string `trim` function and a hardware query function (`getScreenResolution`) in your catalog.

## 1. Define the Catalog

Create a JSON Schema file (e.g., `my_catalog.json`) that defines your
function parameters.

Use the `functions` property to define a map of function schemas.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://example.com/schemas/custom_catalog.json",
  "catalogId": "https://example.com/schemas/custom_catalog.json",
  "protocolVersion": "1.0",
  "title": "Custom Function Catalog",
  "description": "Extension catalog adding string trimming and screen resolution functions.",
  "functions": {
    "trim": {
      "type": "object",
      "description": "Removes whitespace (or other characters) from the beginning and end of a string.",
      "returnType": "string",
      "properties": {
        "@call": {"const": "trim"},
        "args": {
          "type": "object",
          "properties": {
            "value": {
              "$ref": "common_types.json#/$defs/DynamicString",
              "description": "The string to trim."
            },
            "chars": {
              "$ref": "common_types.json#/$defs/DynamicString",
              "description": "Optional. A set of characters to remove. Defaults to whitespace."
            }
          },
          "required": ["value"],
          "unevaluatedProperties": false
        }
      },
      "required": ["@call", "args"]
    },
    "getScreenResolution": {
      "type": "object",
      "description": "Queries hardware for screen resolution.",
      "returnType": "array",
      "allowedCallers": "rendererOrAgent",
      "properties": {
        "@call": {"const": "getScreenResolution"},
        "args": {
          "type": "object",
          "properties": {
            "screenIndex": {
              "$ref": "common_types.json#/$defs/DynamicNumber",
              "description": "Optional. The index of the screen to query. Defaults to 0 (primary screen)."
            }
          },
          "unevaluatedProperties": false
        }
      },
      "required": ["@call", "args"]
    }
  }
}
```

`allowedCallers` controls who can invoke a function. It defaults to `rendererOnly`, which limits the function to the renderer itself (component property bindings, `checks`, and actions), so `trim` leaves it out. The renderer reads `allowedCallers` from the active catalog definition when the function is called. `getScreenResolution` sets it to `rendererOrAgent` so that the agent can also call it with a [`callRendererFunction`](a2ui_protocol.md#callrendererfunction) message. If the agent calls a `rendererOnly` function (directly or nested in the call's arguments), the renderer rejects the call with an `INVALID_FUNCTION_CALL` error. Use `agentOnly` for functions that only the agent may call.

## 2. Make the functions available

Each catalog exposes its declared functions through an `anyFunction` reference for catalog-level validation, while the wire `FunctionCall` schema validates calls against their resolved catalog (via `catalogId` or the surface default catalog):

```json
{
  "$defs": {
    "anyFunction": {
      "oneOf": [{"$ref": "#/functions/trim"}, {"$ref": "#/functions/getScreenResolution"}]
    }
  }
}
```

If you want to use functions from the Basic Catalog alongside your custom functions, do not use cross-catalog JSON Schema `$ref` links (such as `$ref: "catalogs/basic/catalog.json#/$defs/anyFunction"`), because catalog definitions must be self-contained and only local `#/...` references are permitted. Instead, register both the Basic Catalog and your custom catalog on the surface (multi-catalog composition) and specify `catalogId` on function calls that target a non-default catalog:

```json
{
  "@call": "trim",
  "catalogId": "https://example.com/schemas/custom_catalog.json",
  "args": {"value": {"@path": "/user/name"}}
}
```

## How Validation Works

When a `FunctionCall` is validated:

1. **Discriminator Lookup:** The validator looks at the `@call` property of the
   object.
2. **Schema Matching:**
   - If `@call` is `"length"`, it matches `Functions` -> `length`
     and validates the named arguments in `args` against the length rules.
   - If `@call` is `"trim"`, it matches `CustomFunctions` -> `trim` and
     validates against your custom rules.
   - If `@call` is `"unknownFunc"`, validation FAILS immediately (strict mode).

This strict-by-default approach ensures typos are caught early, while the
modular structure makes it easy to add new capabilities with full type safety.
