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

import {A2uiFoundationButton} from './actions/button.js';
import {A2uiFoundationButtonGroup} from './actions/button_group.js';
import {A2uiFoundationIconButton} from './actions/icon_button.js';
import {A2uiFoundationSegmentedButton} from './actions/segmented_button.js';
import {A2uiFoundationBadge} from './content/badge.js';
import {A2uiFoundationIcon} from './content/icon.js';
import {A2uiFoundationImage} from './content/image.js';
import {A2uiFoundationProgressIndicator} from './content/progress_indicator.js';
import {A2uiFoundationText} from './content/text.js';
import {A2uiFoundationCheckbox} from './inputs/checkbox.js';
import {A2uiFoundationChips} from './inputs/chips.js';
import {A2uiFoundationDatepicker} from './inputs/datepicker.js';
import {A2uiFoundationOptionSelector} from './inputs/option_selector.js';
import {A2uiFoundationRadioButton} from './inputs/radio_button.js';
import {A2uiFoundationSearch} from './inputs/search.js';
import {A2uiFoundationSlider} from './inputs/slider.js';
import {A2uiFoundationSwitch} from './inputs/switch.js';
import {A2uiFoundationTextField} from './inputs/text_field.js';
import {A2uiFoundationTimepicker} from './inputs/timepicker.js';
import {A2uiFoundationColumn} from './layout/column.js';
import {A2uiFoundationDivider} from './layout/divider.js';
import {A2uiFoundationRow} from './layout/row.js';
import {A2uiFoundationBanner} from './surfaces/banner.js';
import {A2uiFoundationCard} from './surfaces/card.js';
import {A2uiFoundationDialog} from './surfaces/dialog.js';
import {A2uiFoundationList} from './surfaces/list.js';

/**
 * All 26 Foundation Catalog (v1) Web Component implementations.
 */
export const FOUNDATION_COMPONENTS: WebComponentImplementation[] = [
  A2uiFoundationRow,
  A2uiFoundationColumn,
  A2uiFoundationText,
  A2uiFoundationImage,
  A2uiFoundationIcon,
  A2uiFoundationBadge,
  A2uiFoundationBanner,
  A2uiFoundationButton,
  A2uiFoundationButtonGroup,
  A2uiFoundationCard,
  A2uiFoundationCheckbox,
  A2uiFoundationChips,
  A2uiFoundationDatepicker,
  A2uiFoundationDialog,
  A2uiFoundationDivider,
  A2uiFoundationIconButton,
  A2uiFoundationList,
  A2uiFoundationProgressIndicator,
  A2uiFoundationRadioButton,
  A2uiFoundationSegmentedButton,
  A2uiFoundationSlider,
  A2uiFoundationSwitch,
  A2uiFoundationTextField,
  A2uiFoundationTimepicker,
  A2uiFoundationOptionSelector,
  A2uiFoundationSearch,
];
