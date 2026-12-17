/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * `@a2ui/catalog-foundation` — Standard native Web Component implementation of
 * the A2UI Foundation Catalog (`v1`, `1.0.0-alpha.12`) with Light DOM custom elements and semantic CSS tokens.
 *
 * For versioned component/function APIs and element classes,
 * import from `@a2ui/catalog-foundation/v1`.
 */

export {A2uiFoundationElement} from './base/foundation-element.js';
export {
  getIconRenderer,
  ICON_SIZE_PX,
  ICON_TOKENS,
  renderIconElement,
  resolveIconSizePx,
  setIconRenderer,
  type CustomIcon,
  type IconRenderer,
  type IconSizePreset,
  type IconToken,
  type IconValue,
} from './icons/icons.js';
export {injectFoundationStyles} from './styles/inject.js';
export {
  COLOR_TOKENS,
  CONTAINER_PADDING_TOKENS,
  resolveColorCss,
  resolvePaddingCss,
  resolvePairedForegroundCss,
  resolveShapeCss,
  resolveSpacingCss,
  SHAPE_TOKENS,
  SPACING_TOKENS,
  TYPOGRAPHY_TOKENS,
  typographyClass,
  type ColorContrastMode,
  type ColorResolutionOptions,
  type ColorToken,
  type ColorValue,
  type ContainerPaddingToken,
  type CustomColor,
  type ShapeToken,
  type SpacingToken,
  type TypographyToken,
} from './styles/tokens.js';
export {
  createFoundationCatalogFunctions,
  createFoundationV1Catalog,
  FOUNDATION_COMPONENTS,
  FOUNDATION_FUNCTIONS,
  FOUNDATION_V1_CATALOG_ID,
  foundationV1Catalog,
  type FoundationCatalogFunctionOptions,
  type FoundationCatalogOptions,
  type FoundationComponentEntry,
} from './v1/index.js';
