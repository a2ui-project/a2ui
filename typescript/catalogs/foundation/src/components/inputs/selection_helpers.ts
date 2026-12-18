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

import {resolveColorCss, resolvePairedForegroundCss} from '../../styles/tokens.js';

/**
 * Applies `--a2ui-selection-color`, optional paired `--a2ui-selection-fg`, and
 * native `accentColor` styling for selection inputs (`Checkbox`, `Switch`, `RadioButton`).
 */
export function syncSelectionColor(
  varTarget: HTMLElement,
  rawColor: unknown,
  accentTarget: HTMLElement = varTarget,
  includeForeground = true,
): void {
  const accent = resolveColorCss(rawColor);
  if (accent) {
    varTarget.style.setProperty('--a2ui-selection-color', accent);
  } else {
    varTarget.style.removeProperty('--a2ui-selection-color');
  }
  if (includeForeground) {
    const fg = resolvePairedForegroundCss(rawColor);
    if (fg) {
      varTarget.style.setProperty('--a2ui-selection-fg', fg);
    } else {
      varTarget.style.removeProperty('--a2ui-selection-fg');
    }
  }
  accentTarget.style.accentColor = accent ?? '';
}
