# How PR #4431 adds a new catalog representation with zero breaking changes and net-negative production code

## Problem

At first glance, [Draft PR #4431](https://github.com/a2ui-project/a2ui/pull/4431) (`feat/catalog-doc-typescript`, commit `312d646c28`) looks counterintuitive. It adds a brand-new canonical `CatalogModel`, a `Catalog Document` parser and serializer, a native schema validator, zero-dependency protocol wire validators, and TypeScript prop inference without `z.infer`, while keeping every existing Zod and JSON Schema public API working unchanged. Yet across production source files, the PR **deletes more code than it adds**:

- **Production code (85 files):** `+10,903 / -10,970` (**-67 net LOC**)
- **Tests (16 files):** `+3,916 / -24` (**+3,892 net LOC**, keeping all 14 pre-existing legacy test suites intact plus adding 4 new cross-spoke safety-net suites)
- **Removed runtime dependency:** `zod-to-json-schema` (archived upstream) is deleted from `@a2ui/web_core/package.json` and `src/**`

This guide explains how that net reduction works, where the ~11,000 deleted lines came from, how existing public APIs stay intact, and how downstream builds (such as Google3 Blaze targets) can drop Zod immediately without waiting for a breaking npm major version.

---

## Before and after: from N x M schema scraping to hub-and-spoke

Before this change, `@a2ui/web_core` and `@a2ui/agent` had **no single in-memory representation of a catalog**. Components entered as Zod schemas or JSON Schema Draft 2020-12 documents, and every downstream subsystem had to reverse-engineer semantics by walking raw Zod ASTs or JSON Schema `$ref`/`allOf`/`oneOf` trees independently:

```mermaid
flowchart LR
    subgraph Before["Before: N x M schema scrapers and compilers (~11k duplicated LOC)"]
        B_ZOD["Zod schemas"]
        B_JSON["JSON Schema catalogs"]
        B_LOAD["schema_loader.ts\n(1,799L JSON->Zod)"]
        B_SER["schema_serializer.ts (702L)\n+ spec_shape.ts (818L)\n+ schema_generator.ts (1,110L)\n+ zod-to-json-schema"]
        B_RF["ref-fields.ts\n(1,602L Zod AST walker)"]
        B_GB["generic-binder.ts\n(975L Zod AST scraper)"]
        B_RM["reference-map.ts\n(677L Zod+JSON walker)"]
        B_PV["payload-validator.ts\n(230L Zod return walker)"]
        B_CE["component_envelope.ts\n(446L Zod mixin walker)"]
        B_VC["validation_result_coercion.ts\n(177L Zod REF scan)"]
        B_EX["a2ui_agent schema-helper.ts\n(1,413L JSON Schema crawler)"]

        B_JSON --> B_LOAD --> B_ZOD
        B_ZOD --> B_SER --> B_JSON
        B_ZOD --> B_RF
        B_ZOD --> B_GB
        B_ZOD --> B_RM
        B_JSON --> B_RM
        B_ZOD --> B_PV
        B_ZOD --> B_CE
        B_ZOD --> B_VC
        B_JSON --> B_EX
    end
```

In [PR #4431](https://github.com/a2ui-project/a2ui/pull/4431), every input format converts **once** into a plain, zero-dependency `CatalogModel` (18 closed `TypeDefinition` variants), and every consumer reads from that single hub:

```mermaid
flowchart LR
    subgraph In["Inbound spokes (convert once)"]
        I_DOC["Catalog Document JSON\nparseCatalogDocument()"]
        I_JSON["Legacy JSON Schema\njsonSchemaToModel()"]
        I_CODE["Code builders\ndefineComponent() / t.*"]
        I_ZOD["ONE Zod -> Model walker\nzod_to_model.ts\n(direct AST, cached in WeakMap)"]
    end

    subgraph Hub["Zero-Zod core hub (src/catalog/model/*)"]
        M["CatalogModel\n(18 closed TypeDefinition variants,\nordered parameters, zero Zod)"]
    end

    subgraph Out["Outbound spokes (read from one model)"]
        O_DOC["Catalog Document JSON\nserializeCatalogDocument()"]
        O_JSON["JSON Schema & validationSchema\nmodelToJsonSchema()\n+ thin $defs bundler"]
        O_VAL["Runtime validation\nmodel_validator.ts\n(+ 10L safeParse hook for custom .refine)"]
        O_SEM["ONE semantic analyzer\nmodel_semantics.ts (715L)\nrefs, behavior, envelope, return types, keys"]
        O_AG["@a2ui/agent Express & Direct JSON\nschema-helper.ts (554L, zero JSON crawling)"]
        O_ZOD["ONE Model -> Zod spoke\nmodel_to_zod.ts (457L)\n(lazy .schema compat only)"]
    end

    I_DOC --> M
    I_JSON --> M
    I_CODE --> M
    I_ZOD --> M

    M --> O_DOC
    M --> O_JSON
    M --> O_VAL
    M --> O_SEM
    M --> O_AG
    M --> O_ZOD
```

Instead of seven separate Zod AST walkers, a hand-rolled JSON-Schema-to-Zod compiler, a separate Zod-to-JSON-Schema theorem prover, and a raw JSON Schema crawler in `@a2ui/agent`, there is now **one** canonical model and **one** small switch-based semantic module (`model_semantics.ts`, 715 lines).

---

## Where the ~11,000 deleted production lines came from

Adding the entire canonical stack (model, Catalog Document codec, native validator, zero-dependency wire validators, JSON Schema codec, unified semantics, and both Zod compatibility spokes) took **+10,903 lines**. Collapsing the duplicated scrapers and compilers onto `CatalogModel` deleted **-10,970 lines** (**-67 net production LOC**):

| File (under `typescript/`)                                                                                               | Before (`main`) | After (`312d646c28`) |  Net delta | What disappeared                                                                                         |
| :----------------------------------------------------------------------------------------------------------------------- | --------------: | -------------------: | ---------: | :------------------------------------------------------------------------------------------------------- |
| `core/web_core/src/resolution/ref-fields.ts`                                                                             |           1,602 |                   80 | **-1,522** | Entire Zod AST child-ref walker replaced by thin facade over `model_semantics.ts`                        |
| `core/web_core/src/catalog/schema_loader.ts`                                                                             |           1,799 |                  319 | **-1,480** | Hand-rolled JSON Schema -> Zod compiler replaced by `jsonSchemaToModel` + lazy `model_to_zod`            |
| `agents/a2ui_agent/src/inference-formats/express/schema-helper.ts`                                                       |           1,413 |                  554 |   **-859** | Raw JSON Schema `$ref`/`allOf`/`$defs` crawling replaced by direct `CatalogModel` reads                  |
| `core/web_core/src/resolution/generic-binder.ts`                                                                         |           1,937 |                1,103 |   **-834** | Inline Zod `BehaviorNode` scraper replaced by `definitionToBehavior`                                     |
| `core/web_core/src/catalog/spec_shape.ts`                                                                                |             818 |                    0 |   **-818** | Deleted completely; compact `provablyDisjoint` folded into `json_schema_codec.ts`                        |
| `core/web_core/src/catalog/schema_generator.ts`                                                                          |           1,110 |                  425 |   **-685** | Second `zod-to-json-schema` pass removed; `validationSchema` bundles output of `toJson()`                |
| `core/web_core/src/catalog/reference-map.ts`                                                                             |             677 |                  122 |   **-555** | Parallel Zod and JSON Schema child-ref walkers replaced by `model_semantics.ts`                          |
| `core/web_core/src/validation/payload-validator.ts`                                                                      |           1,114 |                  597 |   **-517** | Zod return-type AST walker and envelope Zod checks replaced by `model_semantics` + `model_validator`     |
| `core/web_core/src/catalog/schema_serializer.ts`                                                                         |             702 |                  375 |   **-327** | `zod-to-json-schema` + `SpecShaper` orchestration replaced by `modelToJsonSchema`                        |
| `core/web_core/src/catalog/component_envelope.ts`                                                                        |             446 |                  169 |   **-277** | Zod AST mixin inspection replaced by `definitionEnvelopeLayout`                                          |
| `agents/a2ui_agent/src/inference-formats/express/prompt-generator.ts`                                                    |           1,042 |                  820 |   **-222** | Duplicate enum and structured-property JSON Schema crawlers removed                                      |
| `core/web_core/src/catalog/validation_result_coercion.ts`                                                                |             177 |                   49 |   **-128** | Zod `.description` `DYNAMIC_BOOLEAN_REF` scan replaced by `coerceModelDynamicBooleans`                   |
| `core/web_core/src/resolution/data-context.ts` + `format-zod-issue.ts` + `exclusive_union.ts` + `envelope-validation.ts` |               — |                    — |   **-128** | `getKnownSchemaKeys` Zod walker, `zod-to-json-schema` override, and agent Zod envelope validator removed |

What replaced those deleted lines:

| New module group                                                                                                                                                                          | Net prod LOC | Role                                                                                                                         |
| :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------: | :--------------------------------------------------------------------------------------------------------------------------- |
| Zero-Zod canonical core (`catalog_model`, `catalog_builders`, `infer_definition_props`, `catalog_document`, `model_validator`, `format_validators`, `model_semantics`, `wire-validators`) |       +3,545 | Permanent, zero-dependency hub for all catalog operations and v0.9/v1.0 wire validation                                      |
| Bidirectional JSON Schema codec (`json_schema_codec.ts`, incl. `provablyDisjoint` and layout hints)                                                                                       |       +1,454 | Translates legacy JSON Schema catalogs in/out of `CatalogModel` (drops by ~1,000L if JSON Schema ingestion is retired later) |
| Isolated Zod compatibility spoke (`src/compat/zod/zod_to_model.ts`, `model_to_zod.ts`, `zod_schema_adapter.ts`, `legacy_schema_adapter.ts`, `compat/zod/index.ts`)                        |       +2,235 | Single isolated boundary ready to move wholesale into an optional `@a2ui/zod` package in a future major version              |
| Facade updates, barrels, and React/Angular `ComponentDefinition` support                                                                                                                  |         +500 | Non-breaking `ComponentApiLike` / `ResolveDefinitionProps` wiring                                                            |

---

## How every key public API stays backward compatible

No consumer has to change a single line of code to adopt this PR:

| Public API / consumer                                                                                                                              | How compatibility is preserved                                                                                                                                                                                                                                                                           |
| :------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new Catalog(id, version, zodComponents, zodFunctions)`                                                                                            | `Catalog.toModel()` converts each Zod schema once via `zod_to_model.ts` (memoized in a `WeakMap`) and runs `GenericBinder`, `NodeResolver`, `IntegrityChecker`, `PayloadValidator`, and `@a2ui/agent` through `CatalogModel`.                                                                            |
| Custom Zod `.refine()`, `.superRefine()`, `.transform()`, `.gt()`, `.lt()`, `.uuid()`                                                              | `hasCustomZodEffects(schema)` (cached in a `WeakMap`) detects custom callbacks or untranslated Zod checks. Standard schemas run native zero-Zod `model_validator.ts`; entries with custom Zod effects dispatch to `zodSchema.safeParse()` so custom validations and transformed values work identically. |
| `Catalog.fromJson(jsonSchema)` and `Catalog.fromJson(catalogDoc)`                                                                                  | Auto-detects `formatVersion: '1.0'` Catalog Documents vs legacy JSON Schema catalogs. JSON Schema catalogs load through `jsonSchemaToModel` with verbatim raw-JSON pass-through for untouched `toJson()` round-trips (`conformance/core/catalog.yaml` passes 100%).                                      |
| `entry.schema` (`JsonComponentApi.schema`, `JsonFunctionApi.schema`)                                                                               | Exposed as a lazy getter backed by `model_to_zod.ts`. Core runtime (`PayloadValidator`, `GenericBinder`, `NodeResolver`, `toJson()`, `validationSchema`, `@a2ui/agent`) never triggers the getter, so Zod schemas are materialized only if external caller code explicitly reads `.schema`.              |
| `Catalog.toJson()`, `Catalog.validationSchema`, `spec()`, `specDef()`                                                                              | `basicCatalog.toJson()` (v0.8, v0.9, v1.0), `vegachart.toJson()`, and all 5 `conformance/test_data/validation_schema/` goldens remain byte-exact via an internal zero-Zod `WeakMap` of `SpecEmissionHint` layout hints (never emitted in Catalog Documents).                                             |
| Legacy introspection helpers (`extractRefFields`, `scrapeComponentBehavior`, `buildComponentRefMap`, `componentMixinLayout`, `getKnownSchemaKeys`) | Exported with identical signatures; each delegates directly to `model_semantics.ts` via `LegacySchemaAdapter` (zero duplicated AST walkers).                                                                                                                                                             |
| Framework renderers (`@a2ui/react`, `@a2ui/angular`, `@a2ui/lit`) and catalogs (`@a2ui/catalog-mcp`, `@a2ui/catalog-vegachart`)                    | Existing Zod `ComponentApi` registrations continue unchanged; new catalogs can alternatively pass `defineComponentApi(defineComponent(...))` for zero-Zod compile-time prop inference (`ResolveDefinitionProps`) without `z.infer`.                                                                      |

---

## Removing Zod as a dependency in monorepo / Blaze builds (e.g. Google3)

Even before a breaking npm major version extracts `src/compat/zod/` into a standalone `@a2ui/zod` package, monorepo builds with fine-grained targets (such as Google3 Blaze `ts_library` rules) can drop Zod immediately:

1. **`zod-to-json-schema` is already gone:** Removed completely from `@a2ui/web_core/package.json` and `src/**`, and banned repo-wide by `zod_boundary.test.ts`.
2. **A zero-Zod `:web_core_no_zod` target compiles cleanly today:** `zod_boundary.test.ts` enforces that every core module (`src/catalog/model/*`, `src/processing/wire-validators.ts`, `message-processor.ts`, `adapters/*`, `payload-validator.ts`, `integrity-checker.ts`, `node-resolver.ts`, `generic-binder.ts`, `data-context.ts`, `ref-fields.ts`, `reference-map.ts`, `component_envelope.ts`, `validation_result_coercion.ts`, `schema_loader.ts`, `schema_serializer.ts`, `schema_generator.ts`, and all of `@a2ui/agent/src/**`) has **zero direct `zod` imports** and communicates with Zod strictly through the optional `LegacySchemaAdapter` interface (`src/catalog/legacy_schema_adapter.ts`).

That seam splits cleanly into two build targets:

1. **`:web_core_no_zod`** includes all core runtime, validation, resolution, `catalog/model`, `wire-validators`, and JSON Schema loader/serializer/generator sources, omitting `src/compat/zod/**`, legacy `src/v*/schema/*.ts` Zod exports, and the auto-registration call in `catalog/types.ts`. Apps authoring catalogs with `defineComponent`, `Catalog.fromDocument`, `Catalog.fromJson`, or Protobuf descriptors link `:web_core_no_zod` with **zero Zod in the bundle** (~18–20 KB min+gzip saved and zero Zod Closure Compiler externs).
2. **`:web_core`** depends on `:web_core_no_zod` plus `src/compat/zod/**` and `zod` for existing Zod-based catalogs until they migrate.
