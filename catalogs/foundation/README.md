# A2UI Foundation Catalog

An early `v0.1` schema for the A2UI Foundation Catalog targeting protocol v1.0,
serving as a starting point for prototype implementations and follow-up
iteration before `v1` freezes.

## Schemas

| Directory | Protocol | Catalog ID                                                                  |
| --------- | -------- | --------------------------------------------------------------------------- |
| `v0_1/`   | v1.0     | `https://a2ui.org/specification/v1_0/catalogs/foundation/v0_1/catalog.json` |

## Contents

[`v0_1/catalog.json`](v0_1/catalog.json) declares **26 components**, **31
functions**, and shared semantic token and layout definitions:

- **Layout (3):** `Column`, `Row`, `Divider`
- **Content & feedback (5):** `Text`, `Icon`, `Image`, `Badge` (including the
  `label` variant for inline status tags), `ProgressIndicator`
- **Surfaces & overlays (4):** `Banner`, `Card`, `Dialog`, `List`
- **Actions (4):** `Button`, `ButtonGroup`, `IconButton`, `SegmentedButton`
- **Inputs (10):** `Checkbox`, `Chips`, `Datepicker`, `OptionSelector`,
  `RadioButton`, `Search`, `Slider`, `Switch`, `TextField`, `Timepicker`
- **Shared definitions:** `ColorToken` (18 `sys-color-*` roles), `CustomColor`
  (light/dark and contrast-mode hex overrides), `ColorValue`, `TypographyToken`
  (5 `sys-typescale-*` roles), `ShapeToken` (5 `sys-shape-*` steps), `Spacing`
  (8 semantic stops), `ContainerPadding` (`none`, `compact`, `roomy`),
  `SelectOption`, `Weight`, and `Visible`
- **Functions (31):** validation (`required`, `regex`, `length`, `numeric`,
  `email`, `areComponentsValid`), formatting (`formatString`, `formatNumber`,
  `formatCurrency`, `formatDate`, `pluralize`), boolean/comparison (`and`, `or`,
  `not`, `equals`, `compare`, `select`), arithmetic/aggregation (`add`,
  `subtract`, `multiply`, `divide`, `round`, `clamp`, `aggregate`), dates
  (`dateEquals`, `dateIsBefore`, `dateIsBeforeOrEqual`), and user-activated
  actions (`openUrl`, `setValue`, `toggleValue`, `adjustValue`)

## Status and implementations

No renderer packages exist for this catalog yet, and the catalog ID URL above is
not yet published on `a2ui.org`; checking in the schema first provides a shared
target for upcoming prototypes. Expect breaking adjustments during `0.x`
iteration (for example, normalizing the `$id`/`catalogId` URL shape to match
sibling catalogs, refining token prefixing and scope, and revisiting component
decoupling and icon naming).
