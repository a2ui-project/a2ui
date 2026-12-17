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

import type {WebComponentImplementation} from '@a2ui/web_core/universal/host';

import {
  A2uiFoundationButton,
  A2uiFoundationButtonElement,
  ButtonComponentApi,
} from './actions/button.js';
import {
  A2uiFoundationButtonGroup,
  A2uiFoundationButtonGroupElement,
  ButtonGroupComponentApi,
} from './actions/button_group.js';
import {
  A2uiFoundationIconButton,
  A2uiFoundationIconButtonElement,
  IconButtonComponentApi,
} from './actions/icon_button.js';
import {
  A2uiFoundationSegmentedButton,
  A2uiFoundationSegmentedButtonElement,
  SegmentedButtonComponentApi,
} from './actions/segmented_button.js';
import {
  A2uiFoundationBadge,
  A2uiFoundationBadgeElement,
  BadgeComponentApi,
} from './content/badge.js';
import {A2uiFoundationIcon, A2uiFoundationIconElement, IconComponentApi} from './content/icon.js';
import {
  A2uiFoundationImage,
  A2uiFoundationImageElement,
  ImageComponentApi,
} from './content/image.js';
import {
  A2uiFoundationProgressIndicator,
  A2uiFoundationProgressIndicatorElement,
  ProgressIndicatorComponentApi,
} from './content/progress_indicator.js';
import {A2uiFoundationText, A2uiFoundationTextElement, TextComponentApi} from './content/text.js';
import {
  A2uiFoundationColumn,
  A2uiFoundationColumnElement,
  ColumnComponentApi,
} from './layout/column.js';
import {
  A2uiFoundationDivider,
  A2uiFoundationDividerElement,
  DividerComponentApi,
} from './layout/divider.js';
import {A2uiFoundationRow, A2uiFoundationRowElement, RowComponentApi} from './layout/row.js';

export {
  A2uiFoundationBadge,
  A2uiFoundationBadgeElement,
  A2uiFoundationButton,
  A2uiFoundationButtonElement,
  A2uiFoundationButtonGroup,
  A2uiFoundationButtonGroupElement,
  A2uiFoundationColumn,
  A2uiFoundationColumnElement,
  A2uiFoundationDivider,
  A2uiFoundationDividerElement,
  A2uiFoundationIcon,
  A2uiFoundationIconButton,
  A2uiFoundationIconButtonElement,
  A2uiFoundationIconElement,
  A2uiFoundationImage,
  A2uiFoundationImageElement,
  A2uiFoundationProgressIndicator,
  A2uiFoundationProgressIndicatorElement,
  A2uiFoundationRow,
  A2uiFoundationRowElement,
  A2uiFoundationSegmentedButton,
  A2uiFoundationSegmentedButtonElement,
  A2uiFoundationText,
  A2uiFoundationTextElement,
  BadgeComponentApi,
  ButtonComponentApi,
  ButtonGroupComponentApi,
  ColumnComponentApi,
  DividerComponentApi,
  IconComponentApi,
  IconButtonComponentApi,
  ImageComponentApi,
  ProgressIndicatorComponentApi,
  RowComponentApi,
  SegmentedButtonComponentApi,
  TextComponentApi,
};

/**
 * Registered Foundation Catalog (v1) Web Component implementations.
 */
export const FOUNDATION_COMPONENTS: WebComponentImplementation[] = [
  A2uiFoundationRow,
  A2uiFoundationColumn,
  A2uiFoundationText,
  A2uiFoundationImage,
  A2uiFoundationIcon,
  A2uiFoundationBadge,
  A2uiFoundationButton,
  A2uiFoundationButtonGroup,
  A2uiFoundationDivider,
  A2uiFoundationIconButton,
  A2uiFoundationProgressIndicator,
  A2uiFoundationSegmentedButton,
];
