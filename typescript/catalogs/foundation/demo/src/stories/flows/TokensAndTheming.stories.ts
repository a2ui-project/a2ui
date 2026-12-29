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

import type {ColorValue, CustomColor} from '@a2ui/catalog-foundation/v1';
import {a2uiStoryParameters} from '@a2ui/storybook-addon';
import {waitForA2uiSurface} from '@a2ui/storybook-addon/testing';
import {renderA2uiSurface} from '@a2ui/storybook-addon-web-components';
import type {Meta, StoryObj} from '@storybook/web-components-vite';
import {expect, userEvent} from 'storybook/test';

import {foundationStories, optionalString} from '../catalog-helpers.js';

interface A2uiComponent {
  id: string;
  component: string;
  [key: string]: unknown;
}

interface BrandShowcaseSpec {
  id: string;
  label: string;
  title: string;
  subtitle: string;
  badgeText: string;
  icon: string;
  accentColor: ColorValue;
  surfaceColor?: ColorValue;
  cardShape?: string;
  buttonShape?: string;
  primaryLabel: string;
  primaryIcon: string;
  secondaryLabel: string;
  secondaryVariant: string;
  tertiaryLabel: string;
  tertiaryVariant: string;
  iconAction: string;
  iconActionVariant: string;
  bannerText: string;
  switchLabel: string;
  mappingSummary: string;
}

interface IconButtonSpec {
  id: string;
  icon: string;
  variant: string;
  tooltip: string;
}

interface ButtonVariantRowOptions {
  rowId: string;
  buttonPrefix: string;
  color: ColorValue;
  leadingIcon: string;
  filledLabel?: string;
  containerShape?: string;
  size?: string;
  actionName: string;
  actionContext?: Record<string, unknown>;
  iconButton?: IconButtonSpec;
}

interface BrandedCardOptions {
  cardId: string;
  columnId: string;
  prefix: string;
  titleRowId?: string;
  titleId?: string;
  summaryId?: string;
  cardVariant?: string;
  visible?: Record<string, unknown>;
  title: string;
  subtitle: string;
  icon: string;
  headerTitle: string;
  badgeText: string;
  color: ColorValue;
  containerColor?: ColorValue;
  containerShape?: string;
  bodyIds: readonly string[];
  summaryText: string;
  progressValue: number;
  progressLabel: string;
}

type ColorHexTuple = readonly [string, string, string, string, string, string];

function palette([
  lightMode,
  darkMode,
  mediumContrastLightMode,
  mediumContrastDarkMode,
  highContrastLightMode,
  highContrastDarkMode,
]: ColorHexTuple): CustomColor {
  return {
    lightMode,
    darkMode,
    mediumContrastLightMode,
    mediumContrastDarkMode,
    highContrastLightMode,
    highContrastDarkMode,
  };
}

const SEMANTIC_BADGE_TOKENS: readonly (readonly [string, string])[] = [
  ['badge_primary', 'sys-color-primary'],
  ['badge_brand', 'sys-color-brand'],
  ['badge_info', 'sys-color-info'],
  ['badge_success', 'sys-color-success'],
  ['badge_warning', 'sys-color-warning'],
  ['badge_danger', 'sys-color-danger'],
];

const TYPESCALES: readonly (readonly [string, string, string])[] = [
  [
    'type_headline',
    'sys-typescale-headline',
    'Headline (`sys-typescale-headline`) reads `--a2ui-font-family-title`.',
  ],
  [
    'type_title',
    'sys-typescale-title',
    'Title (`sys-typescale-title`) scales card, dialog, and section headers.',
  ],
  [
    'type_body',
    'sys-typescale-body',
    'Body copy (`sys-typescale-body`) uses `--a2ui-font-family-body`, while inline code like `light-dark()` uses `--a2ui-font-family-monospace`.',
  ],
  [
    'type_label',
    'sys-typescale-label',
    'Label (`sys-typescale-label`) styles form labels, buttons, and metadata.',
  ],
  [
    'type_caption',
    'sys-typescale-caption',
    'Caption (`sys-typescale-caption`) pairs with `--a2ui-sys-color-foreground-muted`.',
  ],
];

const BUTTON_VARIANTS: readonly (readonly [string, string])[] = [
  ['filled', 'Filled'],
  ['elevated', 'Elevated'],
  ['tonal', 'Tonal'],
  ['outlined', 'Outlined'],
  ['text', 'Text'],
];

const COLOR_MODE_ARGS: readonly (readonly [string, string])[] = [
  ['lightMode', 'CustomColor.lightMode hex value (dark enough for light foreground text).'],
  ['darkMode', 'CustomColor.darkMode hex value (light enough for dark foreground text).'],
  ['highContrastLightMode', 'CustomColor.highContrastLightMode hex value.'],
  ['highContrastDarkMode', 'CustomColor.highContrastDarkMode hex value.'],
];

const BRAND_SPECS: readonly BrandShowcaseSpec[] = [
  {
    id: 'host',
    label: 'Host Semantic',
    title: 'Host-Inherited Workspace Card',
    subtitle: 'Delegates palette, typography, and corner radii to the host app.',
    badgeText: 'sys-color-brand',
    icon: 'sys-icon-sliders',
    accentColor: 'sys-color-brand',
    primaryLabel: 'Continue',
    primaryIcon: 'sys-icon-arrow-right',
    secondaryLabel: 'Save Draft',
    secondaryVariant: 'tonal',
    tertiaryLabel: 'Cancel',
    tertiaryVariant: 'outlined',
    iconAction: 'sys-icon-bookmark',
    iconActionVariant: 'tonal',
    bannerText:
      'Uses semantic ColorTokens only — switch Preset (Default Styles, Basecoat Adapter, Editorial, Ocean, Brutalist) in the toolbar above to see the host restyle every control.',
    switchLabel: 'Sync with host preferences',
    mappingSummary:
      'JSON mapping: `color: "sys-color-brand"`, default host `containerShape`, and `sys-color-*` semantic roles.',
  },
  {
    id: 'nova',
    label: 'Nova AI (Pill)',
    title: 'Nova AI — Pro Workspace',
    subtitle: 'Consumer AI brand using violet CustomColor and full pill buttons.',
    badgeText: 'Nova Pro',
    icon: 'sys-icon-sparkles',
    accentColor: palette(['#6d28d9', '#c4b5fd', '#5b21b6', '#ddd6fe', '#3b0764', '#f5f3ff']),
    surfaceColor: palette(['#faf8ff', '#1e1b4b', '#f7f4ff', '#1e1b4b', '#ffffff', '#000000']),
    cardShape: 'sys-shape-large',
    buttonShape: 'sys-shape-full',
    primaryLabel: 'Upgrade to Pro',
    primaryIcon: 'sys-icon-sparkles',
    secondaryLabel: 'Compare Plans',
    secondaryVariant: 'elevated',
    tertiaryLabel: 'View Docs',
    tertiaryVariant: 'outlined',
    iconAction: 'sys-icon-share',
    iconActionVariant: 'tonal',
    bannerText:
      'Paired CustomColor surface (#faf8ff / #1e1b4b) and accent (#6d28d9 / #c4b5fd) adapt automatically to Light, Dark, and High Contrast modes.',
    switchLabel: 'Enable priority model routing',
    mappingSummary:
      'JSON mapping: `CustomColor` violet palette + `containerShape: "sys-shape-full"` (pill) + `filled` / `elevated` / `outlined` buttons.',
  },
  {
    id: 'verdant',
    label: 'Verdant Bank (Sharp)',
    title: 'Verdant Treasury — Wire Approval',
    subtitle: 'Institutional fintech brand using emerald CustomColor and sharp 0px corners.',
    badgeText: 'Verified',
    icon: 'sys-icon-shield',
    accentColor: palette(['#047857', '#6ee7b7', '#065f46', '#a7f3d0', '#022c22', '#ecfdf5']),
    surfaceColor: palette(['#f5fdf9', '#052e16', '#eefbf4', '#052e16', '#ffffff', '#000000']),
    cardShape: 'sys-shape-none',
    buttonShape: 'sys-shape-none',
    primaryLabel: 'Authorize Transfer',
    primaryIcon: 'sys-icon-shield',
    secondaryLabel: 'Review Audit Log',
    secondaryVariant: 'outlined',
    tertiaryLabel: 'Download Receipt',
    tertiaryVariant: 'tonal',
    iconAction: 'sys-icon-lock',
    iconActionVariant: 'outlined',
    bannerText:
      'Sharp sys-shape-none geometry and emerald CustomColor (#047857 / #6ee7b7) preserve institutional branding across every host preset.',
    switchLabel: 'Require dual-key confirmation',
    mappingSummary:
      'JSON mapping: `CustomColor` emerald palette + `containerShape: "sys-shape-none"` (sharp) + `filled` / `outlined` / `tonal` buttons.',
  },
  {
    id: 'ember',
    label: 'Ember Retail (Soft)',
    title: 'Ember Supply — Limited Drop',
    subtitle: 'Warm commerce brand using terracotta CustomColor and soft large radii.',
    badgeText: 'In Stock',
    icon: 'sys-icon-shopping-bag',
    accentColor: palette(['#c2410c', '#fdba74', '#9a3412', '#fed7aa', '#431407', '#fff7ed']),
    surfaceColor: palette(['#fffaf5', '#2b140a', '#fff4eb', '#2b140a', '#ffffff', '#000000']),
    cardShape: 'sys-shape-large',
    buttonShape: 'sys-shape-large',
    primaryLabel: 'Add to Bag',
    primaryIcon: 'sys-icon-shopping-bag',
    secondaryLabel: 'Save for Later',
    secondaryVariant: 'tonal',
    tertiaryLabel: 'Size Guide',
    tertiaryVariant: 'text',
    iconAction: 'sys-icon-heart',
    iconActionVariant: 'filled',
    bannerText:
      'Warm terracotta CustomColor (#c2410c / #fdba74) with sys-shape-large corners keeps storefront CTAs consistent even inside neutral host apps.',
    switchLabel: 'Express next-day delivery',
    mappingSummary:
      'JSON mapping: `CustomColor` terracotta palette + `containerShape: "sys-shape-large"` + `filled` / `tonal` / `text` buttons.',
  },
];

function brandEqualsCondition(brandId: string): Record<string, unknown> {
  return {
    '@call': 'equals',
    args: {a: {'@path': '/brand'}, b: brandId},
  };
}

function buildBrandedCard(
  options: BrandedCardOptions,
  bodyComponents: readonly A2uiComponent[],
): A2uiComponent[] {
  const {prefix} = options;
  const headerId = `${prefix}_header`;
  const titleRowId = options.titleRowId ?? `${prefix}_title_row`;
  const titleId = options.titleId ?? `${prefix}_title`;
  const iconId = `${prefix}_icon`;
  const badgeId = `${prefix}_badge`;
  const divId = `${prefix}_div`;
  const summaryId = options.summaryId ?? `${prefix}_summary`;
  const progressId = `${prefix}_progress`;

  return [
    {
      id: options.cardId,
      component: 'Card',
      variant: options.cardVariant ?? 'outlined',
      ...(options.visible ? {visible: options.visible} : {}),
      title: options.title,
      subtitle: options.subtitle,
      spacing: 'medium',
      padding: 'roomy',
      ...(options.containerColor ? {containerColor: options.containerColor} : {}),
      ...(options.containerShape ? {containerShape: options.containerShape} : {}),
      children: [options.columnId],
    },
    {
      id: options.columnId,
      component: 'Column',
      spacing: 'medium',
      children: [headerId, ...options.bodyIds, divId, summaryId, progressId],
    },
    {
      id: headerId,
      component: 'Row',
      spacing: 'small',
      align: 'center',
      justify: 'spaceBetween',
      children: [titleRowId, badgeId],
    },
    {
      id: titleRowId,
      component: 'Row',
      spacing: 'small',
      align: 'center',
      children: [iconId, titleId],
    },
    {id: iconId, component: 'Icon', icon: options.icon, size: 'medium', iconColor: options.color},
    {
      id: titleId,
      component: 'Text',
      text: options.headerTitle,
      textStyle: 'sys-typescale-title',
      textColor: options.color,
    },
    {
      id: badgeId,
      component: 'Badge',
      variant: 'label',
      text: options.badgeText,
      containerColor: options.color,
    },
    ...bodyComponents,
    {id: divId, component: 'Divider', dividerColor: options.color},
    {
      id: summaryId,
      component: 'Text',
      text: options.summaryText,
      textStyle: 'sys-typescale-caption',
    },
    {
      id: progressId,
      component: 'ProgressIndicator',
      variant: 'linear',
      value: options.progressValue,
      indicatorColor: options.color,
      '@accessibility': {label: options.progressLabel},
    },
  ];
}

function buildButtonVariantRow(options: ButtonVariantRowOptions): A2uiComponent[] {
  const sharedProps: Record<string, unknown> = {
    color: options.color,
    ...(options.size ? {size: options.size} : {}),
    ...(options.containerShape ? {containerShape: options.containerShape} : {}),
  };
  const makeAction = (variant: string): Record<string, unknown> => ({
    event: {name: options.actionName, context: {...options.actionContext, variant}},
  });

  const items: A2uiComponent[] = BUTTON_VARIANTS.map(([variant, defaultLabel]) => ({
    id: `${options.buttonPrefix}_${variant}`,
    component: 'Button',
    labelText: variant === 'filled' && options.filledLabel ? options.filledLabel : defaultLabel,
    ...(variant === 'filled' ? {leadingIcon: options.leadingIcon} : {}),
    variant,
    ...sharedProps,
    action: makeAction(variant),
  }));

  if (options.iconButton) {
    items.push({
      id: options.iconButton.id,
      component: 'IconButton',
      icon: options.iconButton.icon,
      variant: options.iconButton.variant,
      ...sharedProps,
      tooltip: options.iconButton.tooltip,
      action: makeAction('icon'),
    });
  }

  return [
    {
      id: options.rowId,
      component: 'Row',
      spacing: 'small',
      align: 'center',
      overflow: 'wrap',
      children: items.map(item => item.id),
    },
    ...items,
  ];
}

function buildBrandPreviewCardComponents(spec: BrandShowcaseSpec): A2uiComponent[] {
  const p = `preview_${spec.id}`;
  const shapeProp = spec.buttonShape ? {containerShape: spec.buttonShape} : {};
  const bannerColorProps = spec.surfaceColor
    ? {containerColor: spec.surfaceColor, contentColor: spec.accentColor}
    : {containerColor: 'sys-color-info'};
  const ctaButtons: readonly (readonly [string, string, string, string?])[] = [
    ['primary', spec.primaryLabel, 'filled', spec.primaryIcon],
    ['secondary', spec.secondaryLabel, spec.secondaryVariant],
    ['tertiary', spec.tertiaryLabel, spec.tertiaryVariant],
  ];

  return buildBrandedCard(
    {
      cardId: `${p}_card`,
      columnId: `${p}_col`,
      prefix: p,
      titleRowId: `${p}_brand_identity`,
      titleId: `${p}_heading`,
      summaryId: `${p}_meta`,
      visible: brandEqualsCondition(spec.id),
      title: spec.title,
      subtitle: spec.subtitle,
      icon: spec.icon,
      headerTitle: spec.label,
      badgeText: spec.badgeText,
      color: spec.accentColor,
      containerColor: spec.surfaceColor,
      containerShape: spec.cardShape,
      bodyIds: [`${p}_banner`, `${p}_actions`, `${p}_switch`],
      summaryText: spec.mappingSummary,
      progressValue: 72,
      progressLabel: `${spec.label} rollout progress`,
    },
    [
      {
        id: `${p}_banner`,
        component: 'Banner',
        icon: spec.icon,
        text: spec.bannerText,
        ...(spec.cardShape ? {containerShape: spec.cardShape} : {}),
        ...bannerColorProps,
      },
      {
        id: `${p}_actions`,
        component: 'Row',
        spacing: 'small',
        align: 'center',
        overflow: 'wrap',
        children: [`${p}_btn_primary`, `${p}_btn_secondary`, `${p}_btn_tertiary`, `${p}_icon_btn`],
      },
      ...ctaButtons.map(([tier, labelText, variant, leadingIcon]) => ({
        id: `${p}_btn_${tier}`,
        component: 'Button',
        labelText,
        ...(leadingIcon ? {leadingIcon} : {}),
        variant,
        color: spec.accentColor,
        ...shapeProp,
        action: {event: {name: 'brand_cta', context: {brand: spec.id, tier}}},
      })),
      {
        id: `${p}_icon_btn`,
        component: 'IconButton',
        icon: spec.iconAction,
        variant: spec.iconActionVariant,
        color: spec.accentColor,
        tooltip: `${spec.label} quick action`,
        ...shapeProp,
        action: {event: {name: 'brand_cta', context: {brand: spec.id, tier: 'icon'}}},
      },
      {
        id: `${p}_switch`,
        component: 'Switch',
        label: spec.switchLabel,
        selectionColor: spec.accentColor,
        checked: {'@path': `/brandToggles/${spec.id}`},
      },
    ],
  );
}

function buildMatrixRowComponents(spec: BrandShowcaseSpec): A2uiComponent[] {
  const m = `matrix_${spec.id}`;
  return [
    {
      id: `${m}_col`,
      component: 'Column',
      spacing: 'extra-small',
      children: [`${m}_label_row`, `${m}_btn_row`],
    },
    {
      id: `${m}_label_row`,
      component: 'Row',
      spacing: 'small',
      align: 'center',
      children: [`${m}_label`, `${m}_badge`],
    },
    {
      id: `${m}_label`,
      component: 'Text',
      text: spec.label,
      textStyle: 'sys-typescale-label',
      textColor: spec.accentColor,
    },
    {
      id: `${m}_badge`,
      component: 'Badge',
      variant: 'label',
      text: spec.buttonShape ?? 'host-radius',
      containerColor: spec.accentColor,
    },
    ...buildButtonVariantRow({
      rowId: `${m}_btn_row`,
      buttonPrefix: m,
      color: spec.accentColor,
      leadingIcon: spec.primaryIcon,
      containerShape: spec.buttonShape,
      actionName: 'compare_button',
      actionContext: {brand: spec.id},
    }),
  ];
}

const TOKENS_AND_THEMING_COMPONENTS: readonly A2uiComponent[] = [
  {
    id: 'root',
    component: 'Column',
    spacing: 'large',
    children: ['toolbar_hint', 'brand_switcher_card', 'button_matrix_card', 'host_tokens_card'],
  },
  {
    id: 'toolbar_hint',
    component: 'Banner',
    icon: 'sys-icon-info',
    containerColor: 'sys-color-info',
    title: 'Host Theme vs. Agent-Side Color Mapping',
    text: 'Use the Storybook toolbar above (Theme, Contrast, Preset) to change host-side colors, typography, and corner radii. Below, compare host-inherited semantic tokens with agent-styled brand mappings declared in A2UI JSON.',
  },
  {
    id: 'brand_switcher_card',
    component: 'Card',
    variant: 'outlined',
    title: 'Agent-Side Brand Mapping (Interactive)',
    subtitle:
      'Switch between host semantic tokens and three agent-branded surfaces. Each brand maps its own CustomColor palette, button variants, and containerShape in A2UI JSON while automatically respecting Light, Dark, and High Contrast modes.',
    spacing: 'medium',
    padding: 'roomy',
    children: ['brand_switcher_col'],
  },
  {
    id: 'brand_switcher_col',
    component: 'Column',
    spacing: 'medium',
    children: ['brand_selector_group', ...BRAND_SPECS.map(spec => `preview_${spec.id}_card`)],
  },
  {
    id: 'brand_selector_group',
    component: 'ButtonGroup',
    variant: 'connected',
    size: 'small',
    children: BRAND_SPECS.map(spec => `select_brand_${spec.id}`),
  },
  ...BRAND_SPECS.map(spec => ({
    id: `select_brand_${spec.id}`,
    component: 'Button',
    labelText: spec.label,
    leadingIcon: spec.icon,
    variant: 'outlined',
    color: spec.accentColor,
    selected: brandEqualsCondition(spec.id),
    action: {
      functionCall: {'@call': 'setValue', args: {path: '/brand', value: spec.id}},
    },
  })),
  ...BRAND_SPECS.flatMap(buildBrandPreviewCardComponents),
  {
    id: 'button_matrix_card',
    component: 'Card',
    variant: 'outlined',
    title: 'Branded Button Designs (Side-by-Side)',
    subtitle:
      'Compare how the same five Foundation Button variants render across Host Semantic tokens vs. agent-defined brand palettes and shapes. Change Preset in the toolbar above: Host Semantic adapts to the host, while agent brands hold their hue and shape.',
    spacing: 'medium',
    padding: 'roomy',
    children: ['button_matrix_col'],
  },
  {
    id: 'button_matrix_col',
    component: 'Column',
    spacing: 'medium',
    children: BRAND_SPECS.flatMap((spec, i) =>
      i > 0 ? [`matrix_div_${i}`, `matrix_${spec.id}_col`] : [`matrix_${spec.id}_col`],
    ),
  },
  ...BRAND_SPECS.slice(1).map((_, i) => ({id: `matrix_div_${i + 1}`, component: 'Divider'})),
  ...BRAND_SPECS.flatMap(buildMatrixRowComponents),
  {
    id: 'host_tokens_card',
    component: 'Card',
    variant: 'elevated',
    title: 'Host Semantic Palette & Typography Scale',
    subtitle:
      'Switch Preset in the toolbar above to compare Default Styles (built-in Foundation CSS), Basecoat Adapter (Slate + Indigo), Editorial (Condensed + Serif, sharp), Ocean (Serif + Sans, round), and Brutalist (Monospace, sharp).',
    spacing: 'medium',
    padding: 'roomy',
    children: ['host_tokens_col'],
  },
  {
    id: 'host_tokens_col',
    component: 'Column',
    spacing: 'medium',
    children: ['badges_row', 'host_tokens_div', ...TYPESCALES.map(([id]) => id)],
  },
  {
    id: 'badges_row',
    component: 'Row',
    spacing: 'small',
    align: 'center',
    overflow: 'wrap',
    children: SEMANTIC_BADGE_TOKENS.map(([id]) => id),
  },
  ...SEMANTIC_BADGE_TOKENS.map(([id, token]) => ({
    id,
    component: 'Badge',
    variant: 'label',
    text: token,
    containerColor: token,
  })),
  {id: 'host_tokens_div', component: 'Divider'},
  ...TYPESCALES.map(([id, textStyle, text]) => ({
    id,
    component: 'Text',
    text,
    textStyle,
  })),
];

const HEX_COLOR_RE = /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
const SHORT_HEX_RE = /^#([0-9A-Fa-f]{3})$/;
const RGB_RE = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/;

function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  if (HEX_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  const shortMatch = SHORT_HEX_RE.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const rgbMatch = RGB_RE.exec(trimmed);
  if (rgbMatch) {
    const toHex = (raw: string): string =>
      Math.max(0, Math.min(255, Number(raw)))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }
  return fallback;
}

const meta: Meta = {
  title: 'Flows/Tokens & Theming',
  tags: ['autodocs'],
  parameters: a2uiStoryParameters({
    docs: {
      description: {
        component:
          'Demonstrates the separation between host-side theming (controlled via Storybook Theme, Contrast, and Preset toolbar controls) and agent-side color & button design mapping declared in A2UI JSON via semantic ColorTokens, contrast-aware CustomColor objects, Button variants, and ShapeTokens.',
      },
    },
  }),
  render: renderA2uiSurface({
    buildMessages: () =>
      foundationStories.wrapSurface('flow-tokens-theming', TOKENS_AND_THEMING_COMPONENTS, {
        brand: 'nova',
        brandToggles: Object.fromEntries(BRAND_SPECS.map(spec => [spec.id, true])),
      }),
  }),
};

export default meta;

export const Default: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Full theming showcase comparing an interactive brand switcher, a side-by-side button variant matrix, and the host semantic palette and typography scale.',
  ),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const novaCard = a2ui.query<HTMLElement>('[data-a2ui-instance-id="preview_nova_card"]');
    const verdantCard = a2ui.query<HTMLElement>('[data-a2ui-instance-id="preview_verdant_card"]');
    await expect(novaCard?.hidden).toBe(false);
    await expect(verdantCard?.hidden).toBe(true);

    const novaHeading = novaCard?.querySelector<HTMLElement>(
      '[data-a2ui-instance-id="preview_nova_heading"] .a2ui-f-text',
    );
    await expect(novaHeading?.style.getPropertyValue('--a2ui-text-color')).toContain('color-mix(');
    await expect(novaHeading?.style.getPropertyValue('--a2ui-text-color')).toContain(
      '--a2ui-contrast-high',
    );

    const novaPrimaryBtn = novaCard?.querySelector<HTMLButtonElement>(
      '[data-a2ui-instance-id="preview_nova_btn_primary"] button',
    );
    await expect(novaPrimaryBtn?.style.getPropertyValue('--a2ui-btn-radius')).toBe(
      'var(--a2ui-sys-shape-full)',
    );

    const verdantSelectorBtn = a2ui.query<HTMLButtonElement>(
      '[data-a2ui-instance-id="select_brand_verdant"] button',
    );
    await expect(verdantSelectorBtn).toBeTruthy();
    await userEvent.click(verdantSelectorBtn!);
    await a2ui.waitForData<{brand?: string}>(d => d.brand === 'verdant');
    await expect(novaCard?.hidden).toBe(true);
    await expect(verdantCard?.hidden).toBe(false);

    const verdantPrimaryBtn = verdantCard?.querySelector<HTMLButtonElement>(
      '[data-a2ui-instance-id="preview_verdant_btn_primary"] button',
    );
    await expect(verdantPrimaryBtn?.style.getPropertyValue('--a2ui-btn-radius')).toBe(
      'var(--a2ui-sys-shape-none)',
    );

    // Restore initial Nova AI selection so the story preview starts on the default brand.
    const novaSelectorBtn = a2ui.query<HTMLButtonElement>(
      '[data-a2ui-instance-id="select_brand_nova"] button',
    );
    await userEvent.click(novaSelectorBtn!);
    await a2ui.waitForData<{brand?: string}>(d => d.brand === 'nova');
  },
};

const DEFAULT_PLAYGROUND_COLORS = {
  lightMode: '#6d28d9',
  darkMode: '#c4b5fd',
  highContrastLightMode: '#3b0764',
  highContrastDarkMode: '#f5f3ff',
} as const satisfies CustomColor;

export const CustomBrandPlayground: StoryObj = {
  parameters: foundationStories.storyDocs(
    'Interactive brand designer for configuring custom light/dark/high-contrast colors or semantic tokens alongside button shape, size, and card variant.',
  ),
  argTypes: {
    colorStrategy: {
      control: {type: 'inline-radio'},
      options: ['custom-color', 'semantic-token'],
      description: 'Whether the agent emits a contrast-aware CustomColor or a host ColorToken.',
    },
    semanticToken: {
      control: {type: 'select'},
      options: SEMANTIC_BADGE_TOKENS.map(([, token]) => token),
      description: 'Semantic host token used when colorStrategy is "semantic-token".',
      if: {arg: 'colorStrategy', eq: 'semantic-token'},
    },
    ...Object.fromEntries(
      COLOR_MODE_ARGS.map(([key, description]) => [
        key,
        {
          control: {type: 'color'},
          description,
          if: {arg: 'colorStrategy', eq: 'custom-color'},
        },
      ]),
    ),
    buttonShape: {
      control: {type: 'select'},
      options: [
        'sys-shape-none',
        'sys-shape-small',
        'sys-shape-medium',
        'sys-shape-large',
        'sys-shape-full',
      ],
      description: 'ShapeToken applied to Button and IconButton containerShape.',
    },
    buttonSize: {
      control: {type: 'select'},
      options: ['extra-small', 'small', 'medium', 'large', 'extra-large'],
      description: 'Size applied to the button specimens.',
    },
    cardVariant: {
      control: {type: 'inline-radio'},
      options: ['outlined', 'elevated', 'filled'],
      description: 'Container variant for the preview card.',
    },
  },
  args: {
    colorStrategy: 'custom-color',
    semanticToken: 'sys-color-brand',
    ...DEFAULT_PLAYGROUND_COLORS,
    buttonShape: 'sys-shape-full',
    buttonSize: 'medium',
    cardVariant: 'outlined',
  },
  render: renderA2uiSurface({
    buildMessages: args => {
      const strategy = optionalString(args['colorStrategy']) ?? 'custom-color';
      const semanticToken = (optionalString(args['semanticToken']) ??
        'sys-color-brand') as ColorValue;
      const customColor: CustomColor = {
        lightMode: normalizeHexColor(args['lightMode'], DEFAULT_PLAYGROUND_COLORS.lightMode),
        darkMode: normalizeHexColor(args['darkMode'], DEFAULT_PLAYGROUND_COLORS.darkMode),
        highContrastLightMode: normalizeHexColor(
          args['highContrastLightMode'],
          DEFAULT_PLAYGROUND_COLORS.highContrastLightMode,
        ),
        highContrastDarkMode: normalizeHexColor(
          args['highContrastDarkMode'],
          DEFAULT_PLAYGROUND_COLORS.highContrastDarkMode,
        ),
      };
      const colorValue: ColorValue = strategy === 'semantic-token' ? semanticToken : customColor;
      const buttonShape = optionalString(args['buttonShape']) ?? 'sys-shape-full';
      const buttonSize = optionalString(args['buttonSize']) ?? 'medium';
      const cardVariant = optionalString(args['cardVariant']) ?? 'outlined';
      const colorSummary =
        strategy === 'semantic-token'
          ? `Semantic token \`${String(semanticToken)}\` (follows host Preset/Theme/Contrast)`
          : `CustomColor \`lightMode: ${customColor.lightMode}\`, \`darkMode: ${customColor.darkMode}\`, \`highContrastLightMode: ${customColor.highContrastLightMode}\`, \`highContrastDarkMode: ${customColor.highContrastDarkMode}\``;

      return foundationStories.wrapSurface(
        'flow-brand-playground',
        buildBrandedCard(
          {
            cardId: 'root',
            columnId: 'playground_col',
            prefix: 'pg',
            cardVariant,
            title: 'Custom Brand Button Designer',
            subtitle:
              'Adjust Controls to author an agent-side ColorValue and ShapeToken, then inspect the live A2UI Wire JSON below or toggle Theme/Contrast/Preset in the top toolbar.',
            icon: 'sys-icon-sparkles',
            headerTitle:
              strategy === 'semantic-token' ? String(semanticToken) : 'Custom Brand Accent',
            badgeText: buttonShape,
            color: colorValue,
            bodyIds: ['pg_buttons', 'pg_controls_row'],
            summaryText: `${colorSummary} · shape: \`${buttonShape}\` · size: \`${buttonSize}\``,
            progressValue: 65,
            progressLabel: 'Custom brand rollout progress',
          },
          [
            ...buildButtonVariantRow({
              rowId: 'pg_buttons',
              buttonPrefix: 'pg_btn',
              color: colorValue,
              leadingIcon: 'sys-icon-sparkles',
              filledLabel: 'Primary CTA',
              containerShape: buttonShape,
              size: buttonSize,
              actionName: 'playground_action',
              iconButton: {
                id: 'pg_icon_btn',
                icon: 'sys-icon-star',
                variant: 'filled',
                tooltip: 'Favorite',
              },
            }),
            {
              id: 'pg_controls_row',
              component: 'Row',
              spacing: 'large',
              align: 'center',
              overflow: 'wrap',
              children: ['pg_switch', 'pg_checkbox'],
            },
            ...(
              [
                ['pg_switch', 'Switch', 'Branded toggle', '/playground/switchOn'],
                ['pg_checkbox', 'Checkbox', 'Branded checkbox', '/playground/checked'],
              ] as const
            ).map(([id, component, label, path]) => ({
              id,
              component,
              label,
              selectionColor: colorValue,
              checked: {'@path': path},
            })),
          ],
        ),
        {
          playground: {
            switchOn: true,
            checked: true,
          },
        },
      );
    },
  }),
  play: async ({canvasElement}) => {
    const a2ui = await waitForA2uiSurface(canvasElement);
    const pgBtn = a2ui.query<HTMLButtonElement>('[data-a2ui-instance-id="pg_btn_filled"] button');
    await expect(pgBtn?.style.getPropertyValue('--a2ui-btn-color')).toContain('#6d28d9');
    await expect(pgBtn?.style.getPropertyValue('--a2ui-btn-color')).toContain('#c4b5fd');
    await expect(pgBtn?.style.getPropertyValue('--a2ui-btn-radius')).toBe(
      'var(--a2ui-sys-shape-full)',
    );
    await expect(pgBtn?.getAttribute('data-f-size')).toBe('medium');
  },
};
