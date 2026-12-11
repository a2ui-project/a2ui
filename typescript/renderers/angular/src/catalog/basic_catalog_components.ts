/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type {FunctionImplementation} from '@a2ui/web_core';
import type {WebComponentImplementation} from '@a2ui/web_core/universal';
import type {z} from 'zod';
import {type AngularComponentImplementation, createComponentImplementation} from './types';
import {UniversalOnlyComponent} from './universal_only.component';

/**
 * The 18 universal Web Component implementations that compose a basic catalog.
 */
export interface BasicCatalogWebComponents {
  readonly A2uiText: WebComponentImplementation;
  readonly A2uiRow: WebComponentImplementation;
  readonly A2uiColumn: WebComponentImplementation;
  readonly A2uiButton: WebComponentImplementation;
  readonly A2uiTextField: WebComponentImplementation;
  readonly A2uiImage: WebComponentImplementation;
  readonly A2uiIcon: WebComponentImplementation;
  readonly A2uiVideo: WebComponentImplementation;
  readonly A2uiAudioPlayer: WebComponentImplementation;
  readonly A2uiList: WebComponentImplementation;
  readonly A2uiCard: WebComponentImplementation;
  readonly A2uiTabs: WebComponentImplementation;
  readonly A2uiModal: WebComponentImplementation;
  readonly A2uiDivider: WebComponentImplementation;
  readonly A2uiCheckBox: WebComponentImplementation;
  readonly A2uiChoicePicker: WebComponentImplementation;
  readonly A2uiSlider: WebComponentImplementation;
  readonly A2uiDateTimeInput: WebComponentImplementation;
}

/**
 * Shared options accepted by basic catalog constructors across protocol versions.
 */
export interface BasicCatalogOptionsLike<TTheme = unknown> {
  id?: string;
  locale?: string;
  components?: Partial<Record<string, AngularComponentImplementation | WebComponentImplementation>>;
  extraComponents?: Array<AngularComponentImplementation | WebComponentImplementation>;
  functions?: FunctionImplementation[];
  themeSchema?: z.ZodType<TTheme>;
}

/**
 * Version-specific defaults supplied when creating a basic catalog factory.
 */
export interface BasicCatalogFactoryConfig<TTheme = unknown> {
  readonly defaultId: string;
  readonly protocolVersion: string;
  readonly components: BasicCatalogWebComponents;
  readonly createFunctions: (options: {locale?: string}) => FunctionImplementation[];
  readonly defaultThemeSchema: z.ZodType<TTheme>;
}

/**
 * Precomputed basic catalog defaults and constructor argument resolver shared by
 * the v1.0 (`@a2ui/angular`) and v0.9 (`@a2ui/angular/v0_9`) basic catalogs.
 */
export interface BasicCatalogFactory<TTheme = unknown> {
  readonly defaultComponents: Record<string, AngularComponentImplementation>;
  resolveCatalogArgs(
    options?: BasicCatalogOptionsLike<TTheme>,
  ): [
    id: string,
    protocolVersion: string,
    components: Array<AngularComponentImplementation | WebComponentImplementation>,
    functions: FunctionImplementation[],
    themeSchema: z.ZodType<TTheme>,
  ];
}

/**
 * Builds the default component map and constructor argument resolver for a basic catalog version.
 *
 * Implementation detail exported with Angular's `ɵ` prefix solely so the `@a2ui/angular/v0_9`
 * secondary entry point can share this helper with `@a2ui/angular`.
 */
export function ɵcreateBasicCatalogFactory<TTheme>(
  config: BasicCatalogFactoryConfig<TTheme>,
): BasicCatalogFactory<TTheme> {
  const {components} = config;
  // Ignore Prettier to preserve quoted keys, needed to survive property renaming under Closure Compiler.
  // prettier-ignore
  const defaultComponents: Record<string, AngularComponentImplementation> = {
    'text': createComponentImplementation(components.A2uiText, UniversalOnlyComponent),
    'row': createComponentImplementation(components.A2uiRow, UniversalOnlyComponent),
    'column': createComponentImplementation(components.A2uiColumn, UniversalOnlyComponent),
    'button': createComponentImplementation(components.A2uiButton, UniversalOnlyComponent),
    'textField': createComponentImplementation(components.A2uiTextField, UniversalOnlyComponent),
    'image': createComponentImplementation(components.A2uiImage, UniversalOnlyComponent),
    'icon': createComponentImplementation(components.A2uiIcon, UniversalOnlyComponent),
    'video': createComponentImplementation(components.A2uiVideo, UniversalOnlyComponent),
    'audioPlayer': createComponentImplementation(components.A2uiAudioPlayer, UniversalOnlyComponent),
    'list': createComponentImplementation(components.A2uiList, UniversalOnlyComponent),
    'card': createComponentImplementation(components.A2uiCard, UniversalOnlyComponent),
    'tabs': createComponentImplementation(components.A2uiTabs, UniversalOnlyComponent),
    'modal': createComponentImplementation(components.A2uiModal, UniversalOnlyComponent),
    'divider': createComponentImplementation(components.A2uiDivider, UniversalOnlyComponent),
    'checkBox': createComponentImplementation(components.A2uiCheckBox, UniversalOnlyComponent),
    'choicePicker': createComponentImplementation(components.A2uiChoicePicker, UniversalOnlyComponent),
    'slider': createComponentImplementation(components.A2uiSlider, UniversalOnlyComponent),
    'dateTimeInput': createComponentImplementation(components.A2uiDateTimeInput, UniversalOnlyComponent),
  };

  return {
    defaultComponents,
    resolveCatalogArgs(options: BasicCatalogOptionsLike<TTheme> = {}) {
      const id = options.id ?? config.defaultId;
      const functions = options.functions ?? config.createFunctions({locale: options.locale});
      const overrides = options.components ?? {};
      const resolvedComponents: Array<AngularComponentImplementation | WebComponentImplementation> =
        [
          ...Object.entries(defaultComponents).map(([key, defaultValue]) => {
            const impl = overrides[key] ?? defaultValue;
            return impl.name ? impl : {...impl, name: defaultValue.name || key};
          }),
          ...(options.extraComponents ?? []),
        ];
      return [
        id,
        config.protocolVersion,
        resolvedComponents,
        functions,
        options.themeSchema ?? config.defaultThemeSchema,
      ];
    },
  };
}
