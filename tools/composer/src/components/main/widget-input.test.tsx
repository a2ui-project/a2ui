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

import {describe, it, expect, vi} from 'vitest';
import {render, screen, fireEvent} from '@testing-library/react';
import {WidgetInput} from './widget-input';

function renderInput() {
  const onSubmit = vi.fn();
  render(<WidgetInput value="날씨 카드" onChange={() => {}} onSubmit={onSubmit} />);
  return {onSubmit, textarea: screen.getByPlaceholderText('Describe your A2UI widget...')};
}

describe('WidgetInput', () => {
  it('submits on Enter', () => {
    const {onSubmit, textarea} = renderInput();
    fireEvent.keyDown(textarea, {key: 'Enter'});
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('does not submit on Shift+Enter', () => {
    const {onSubmit, textarea} = renderInput();
    fireEvent.keyDown(textarea, {key: 'Enter', shiftKey: true});
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('leaves an Enter that confirms an IME composition to the IME', () => {
    const {onSubmit, textarea} = renderInput();
    fireEvent.keyDown(textarea, {key: 'Enter', isComposing: true});
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('leaves an Enter reported with keyCode 229 to the IME', () => {
    // Safari fires the confirming keydown after compositionend, with keyCode 229.
    const {onSubmit, textarea} = renderInput();
    fireEvent.keyDown(textarea, {key: 'Enter', keyCode: 229});
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
