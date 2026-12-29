# A2UI Foundation Catalog

Schemas for the A2UI Foundation Catalog targeting protocol v1.0. `v1/` holds
the `1.0.0-alpha.X` pre-releases of catalog major version 1, matching the
version used internally at Google.

## Schemas

| Directory | Protocol | Catalog ID                                                                     |
| --------- | -------- | ------------------------------------------------------------------------------ |
| `v1/`     | v1.0     | `https://a2ui.org/specification/v1_0/catalogs/foundation/v1alpha/catalog.json` |

## Contents

[`v1/catalog.json`](v1/catalog.json) (`1.0.0-alpha.12`) declares **26
components**, **31 functions**, and shared semantic token and layout
definitions:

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
  `IconToken` (`sys-icon-*` names) and `CustomIcon` (`custom:<name>`),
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
