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

import type {CheckableResolvedProps} from '@a2ui/web_core/universal/host';

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {renderIconElement} from '../../icons/icons.js';
import {SliderComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

interface SliderAffixDom {
  slot: HTMLSpanElement;
  textSpan: HTMLSpanElement;
  iconEl?: Element;
  renderedIcon?: string;
}

interface SliderRangeBoxDom {
  rangeBox: HTMLDivElement;
  trackEl: HTMLDivElement;
  startInput: HTMLInputElement;
  endInput: HTMLInputElement;
}

interface SliderDom extends SliderRangeBoxDom {
  fieldEl: HTMLDivElement;
  wrapEl: HTMLDivElement;
  leading: SliderAffixDom;
  trailing: SliderAffixDom;
  errorEl: HTMLDivElement;
}

interface SliderRenderState {
  variant: string;
  orientation: 'horizontal' | 'vertical';
  size: string;
  disabled: boolean;
  min: number;
  max: number;
  step: number | 'any';
  value: number;
  endValue: number;
}

function thumbCenter(ratio: number): string {
  return `calc(var(--a2ui-slider-thumb-s) / 2 + ${ratio} * (100% - var(--a2ui-slider-thumb-s)))`;
}

function setSliderProgress(
  input: HTMLInputElement,
  value: number,
  min: number,
  max: number,
  variant: string,
): void {
  const span = max - min;
  const ratio = span > 0 ? Math.min(1, Math.max(0, (value - min) / span)) : 0;
  const fillStart = variant === 'centered' ? (ratio < 0.5 ? thumbCenter(ratio) : '50%') : '0%';
  const fillEnd =
    variant === 'centered'
      ? ratio > 0.5
        ? thumbCenter(ratio)
        : '50%'
      : ratio <= 0
        ? '0%'
        : thumbCenter(ratio);
  input.style.setProperty('--a2ui-slider-fill-start', fillStart);
  input.style.setProperty('--a2ui-slider-fill-end', fillEnd);
}

function setRangeTrackFill(
  container: HTMLElement,
  startVal: number,
  endVal: number,
  min: number,
  max: number,
): void {
  const span = max - min;
  const startRatio = span > 0 ? Math.min(1, Math.max(0, (startVal - min) / span)) : 0;
  const endRatio = span > 0 ? Math.min(1, Math.max(startRatio, (endVal - min) / span)) : startRatio;
  container.style.setProperty('--a2ui-slider-fill-start', thumbCenter(startRatio));
  container.style.setProperty('--a2ui-slider-fill-end', thumbCenter(endRatio));
}

/**
 * Picks the step for a slider that sets none: 10 for `discrete` and 1 otherwise, unless the range
 * is too small or fractional for that step to reach its values.
 *
 * @return A step, or `'any'` for a continuous slider.
 */
function getDefaultStep(variant: string, rawSpan: number): number | 'any' {
  // Drop float error: 2.3 - 0.3 is 1.9999999999999998, and a step rounded up can't reach max.
  const span = Number(rawSpan.toPrecision(12));
  const isDiscrete = variant === 'discrete';
  if (span <= 0 || (isDiscrete && span > 10)) {
    return isDiscrete ? 10 : 1;
  }
  if (Number.isInteger(span) && span > 1) {
    return 1;
  }
  return isDiscrete ? Number((span / 10).toPrecision(12)) : 'any';
}

/**
 * Extracts and normalizes numeric bounds, step, values, and layout props for rendering.
 *
 * @return The resolved slider render state with defaults applied.
 */
function resolveSliderState(props: Record<string, unknown>): SliderRenderState {
  const variant = typeof props['variant'] === 'string' ? props['variant'] : 'standard';
  const orientation = props['orientation'] === 'vertical' ? 'vertical' : 'horizontal';
  const size = typeof props['size'] === 'string' ? props['size'] : 'extra-small';
  const disabled = props['disabled'] === true;
  const min = typeof props['min'] === 'number' && Number.isFinite(props['min']) ? props['min'] : 0;
  const max =
    typeof props['max'] === 'number' && Number.isFinite(props['max']) ? props['max'] : 100;
  const rawStep = props['step'];
  const step =
    typeof rawStep === 'number' && Number.isFinite(rawStep) && rawStep > 0
      ? rawStep
      : getDefaultStep(variant, max - min);
  const value =
    typeof props['value'] === 'number' && Number.isFinite(props['value'])
      ? props['value']
      : variant === 'centered'
        ? (min + max) / 2
        : min;
  const endValue =
    typeof props['endValue'] === 'number' && Number.isFinite(props['endValue'])
      ? props['endValue']
      : max;
  return {variant, orientation, size, disabled, min, max, step, value, endValue};
}

/** Native `<a2ui-foundation-slider>` custom element rendering the Foundation `Slider` input across standard, discrete, centered, and range variants. */
export class A2uiFoundationSliderElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-slider';

  private dom?: SliderDom;

  protected override renderProps(props: Record<string, unknown>): void {
    const dom = this.ensureDom();
    const state = resolveSliderState(props);

    this.syncContainerAttributes(dom.wrapEl, state, props['activeTrackColor']);
    this.syncInputConstraints(dom, state);
    this.syncThumbValues(dom, state, this.resolveAccessibility(props)?.label);
    this.syncAffix(dom.leading, props['leadingIcon'], props['leadingText'], 'before');
    this.syncAffix(dom.trailing, props['trailingIcon'], props['trailingText'], 'after');
    const isInvalid = this.syncValidationErrors(dom.errorEl, props as CheckableResolvedProps);
    this.syncEndValidationAria(
      dom.endInput,
      dom.errorEl.id,
      state.variant === 'range' && isInvalid,
    );
  }

  /**
   * Lazily initializes the persistent Light DOM scaffold for the slider.
   *
   * @return The initialized DOM element references.
   */
  private ensureDom(): SliderDom {
    if (this.dom) {
      return this.dom;
    }

    const fieldEl = this.ownerDocument.createElement('div');
    fieldEl.className = 'a2ui-f-field';

    const wrapEl = this.ownerDocument.createElement('div');
    wrapEl.className = 'a2ui-f-slider-wrap';

    const leading = this.createAffixDom();
    const rangeBoxDom = this.createRangeBoxDom();
    const trailing = this.createAffixDom();

    const errorEl = this.ownerDocument.createElement('div');
    errorEl.className = 'a2ui-f-error a2ui-validation-errors';

    wrapEl.appendChild(leading.slot);
    wrapEl.appendChild(rangeBoxDom.rangeBox);
    wrapEl.appendChild(trailing.slot);
    fieldEl.appendChild(wrapEl);
    fieldEl.appendChild(errorEl);
    this.replaceChildren(fieldEl);
    this.setAccessibilityTarget(rangeBoxDom.startInput);

    this.dom = {fieldEl, wrapEl, leading, ...rangeBoxDom, trailing, errorEl};
    return this.dom;
  }

  /**
   * Creates an affix container and its hidden text span.
   *
   * @return The initialized affix DOM handles.
   */
  private createAffixDom(): SliderAffixDom {
    const slot = this.ownerDocument.createElement('span');
    slot.className = 'a2ui-f-affix';
    const textSpan = this.ownerDocument.createElement('span');
    textSpan.hidden = true;
    slot.appendChild(textSpan);
    return {slot, textSpan};
  }

  /**
   * Creates the shared range track container and its start/end range inputs.
   *
   * @return The range box, decorative track, and range input references.
   */
  private createRangeBoxDom(): SliderRangeBoxDom {
    const rangeBox = this.ownerDocument.createElement('div');
    rangeBox.className = 'a2ui-f-range-inputs';

    const trackEl = this.ownerDocument.createElement('div');
    trackEl.className = 'a2ui-f-range-track';
    trackEl.setAttribute('aria-hidden', 'true');

    const startInput = this.createRangeInput(() => this.handleStartInput());
    const endInput = this.createRangeInput(() => this.handleEndInput(), 'Range end');

    rangeBox.appendChild(trackEl);
    rangeBox.appendChild(startInput);
    rangeBox.appendChild(endInput);
    return {rangeBox, trackEl, startInput, endInput};
  }

  /**
   * Creates a native `<input type="range">` wired to live input and commit change listeners.
   *
   * @return The configured range input element.
   */
  private createRangeInput(onInput: () => void, ariaLabel?: string): HTMLInputElement {
    const input = this.ownerDocument.createElement('input');
    input.type = 'range';
    if (ariaLabel) {
      input.setAttribute('aria-label', ariaLabel);
    }
    input.addEventListener('input', onInput);
    input.addEventListener('change', () => {
      onInput();
      this.dispatchAction(this.currentProps['action']);
    });
    return input;
  }

  /**
   * Checks whether the current `value` and `endValue` props are inverted (`value > endValue`).
   *
   * @return True when both bounds are numeric and `value` exceeds `endValue`.
   */
  private isRangeInverted(): boolean {
    const rawStart = this.currentProps['value'];
    const rawEnd = this.currentProps['endValue'];
    return typeof rawStart === 'number' && typeof rawEnd === 'number' && rawStart > rawEnd;
  }

  /** Handles live input events from the primary (or range-start) slider thumb. */
  private handleStartInput(): void {
    const dom = this.dom;
    if (!dom) return;
    const minAttr = Number(dom.startInput.min || 0);
    const maxAttr = Number(dom.startInput.max || 100);
    const currentVariant =
      typeof this.currentProps['variant'] === 'string' ? this.currentProps['variant'] : 'standard';
    let val = Number(dom.startInput.value);
    if (currentVariant === 'range') {
      const endVal = Number(dom.endInput.value);
      val = Math.min(val, endVal);
      dom.startInput.value = String(val);
      dom.startInput.style.zIndex = val >= maxAttr ? '3' : '';
      setRangeTrackFill(dom.rangeBox, val, endVal, minAttr, maxAttr);
      const wasInverted = this.isRangeInverted();
      this.setProp('value', val);
      if (wasInverted) {
        this.setProp('endValue', endVal);
      }
    } else {
      setSliderProgress(dom.startInput, val, minAttr, maxAttr, currentVariant);
      this.setProp('value', val);
    }
  }

  /** Handles live input events from the range-end slider thumb. */
  private handleEndInput(): void {
    const dom = this.dom;
    if (!dom) return;
    const minAttr = Number(dom.endInput.min || 0);
    const maxAttr = Number(dom.endInput.max || 100);
    const startVal = Number(dom.startInput.value);
    const val = Math.max(Number(dom.endInput.value), startVal);
    dom.endInput.value = String(val);
    dom.startInput.style.zIndex = startVal >= maxAttr ? '3' : '';
    setRangeTrackFill(dom.rangeBox, startVal, val, minAttr, maxAttr);
    const wasInverted = this.isRangeInverted();
    if (wasInverted) {
      this.setProp('value', startVal);
    }
    this.setProp('endValue', val);
  }

  /** Updates wrapper data attributes, discrete tick-step CSS property, and active track color. */
  private syncContainerAttributes(
    wrapEl: HTMLDivElement,
    state: SliderRenderState,
    activeTrackColor: unknown,
  ): void {
    wrapEl.setAttribute('data-variant', state.variant);
    wrapEl.setAttribute('data-orientation', state.orientation);
    wrapEl.setAttribute('data-f-size', state.size);

    const step = state.step === 'any' ? 0 : state.step;
    const stepCount = step > 0 ? (state.max - state.min) / step : 0;
    if (state.variant === 'discrete' && stepCount >= 2 && stepCount <= 50) {
      wrapEl.style.setProperty(
        '--a2ui-slider-step-pct',
        `${(step / (state.max - state.min)) * 100}%`,
      );
    } else {
      wrapEl.style.removeProperty('--a2ui-slider-step-pct');
    }

    this.applyColorVars(wrapEl, '--a2ui-slider-color', activeTrackColor);
  }

  /** Applies shared bounds, step, disabled state, and ARIA orientation to both range inputs. */
  private syncInputConstraints(dom: SliderDom, state: SliderRenderState): void {
    for (const input of [dom.startInput, dom.endInput]) {
      input.min = String(state.min);
      input.max = String(state.max);
      input.step = String(state.step);
      input.disabled = state.disabled;
      if (state.orientation === 'vertical') {
        input.setAttribute('aria-orientation', 'vertical');
      } else {
        input.removeAttribute('aria-orientation');
      }
    }
  }

  /** Synchronizes thumb values, track fill CSS variables, range visibility, and fallback ARIA label. */
  private syncThumbValues(
    dom: SliderDom,
    state: SliderRenderState,
    a11yLabel: string | undefined,
  ): void {
    const {variant, min, max, value, endValue} = state;
    const isRange = variant === 'range';
    const startVal = isRange ? Math.min(value, endValue) : value;
    const endVal = isRange ? Math.max(value, endValue) : endValue;

    if (Number(dom.startInput.value) !== startVal) {
      dom.startInput.value = String(startVal);
    }
    if (Number(dom.endInput.value) !== endVal) {
      dom.endInput.value = String(endVal);
    }

    if (isRange) {
      if (!a11yLabel) {
        dom.startInput.setAttribute('aria-label', 'Range start');
      }
    } else if (!a11yLabel && dom.startInput.getAttribute('aria-label') === 'Range start') {
      dom.startInput.removeAttribute('aria-label');
    }

    setSliderProgress(dom.startInput, startVal, min, max, variant);
    setSliderProgress(dom.endInput, endVal, min, max, variant);
    dom.trackEl.hidden = !isRange;
    dom.endInput.hidden = !isRange;

    if (isRange) {
      setRangeTrackFill(dom.rangeBox, startVal, endVal, min, max);
      dom.startInput.style.zIndex = startVal >= max ? '3' : '';
    } else {
      dom.startInput.style.zIndex = '';
    }
  }

  /** Updates a leading or trailing affix slot's icon and text while preserving icon DOM identity. */
  private syncAffix(
    affix: SliderAffixDom,
    iconProp: unknown,
    textProp: unknown,
    iconPosition: 'before' | 'after',
  ): void {
    const icon = typeof iconProp === 'string' && iconProp ? iconProp : undefined;
    if (icon !== affix.renderedIcon) {
      affix.renderedIcon = icon;
      affix.iconEl?.remove();
      if (icon) {
        affix.iconEl = renderIconElement(this.ownerDocument, icon, 16);
        if (iconPosition === 'before') {
          affix.slot.insertBefore(affix.iconEl, affix.textSpan);
        } else {
          affix.slot.appendChild(affix.iconEl);
        }
      } else {
        affix.iconEl = undefined;
      }
    }
    const text = typeof textProp === 'string' ? textProp : '';
    affix.textSpan.textContent = text;
    affix.textSpan.hidden = text === '';
    affix.slot.hidden = !icon && text === '';
  }

  /** Mirrors validation ARIA attributes onto the range-end input when invalid. */
  private syncEndValidationAria(
    endInput: HTMLInputElement,
    errorId: string,
    showInvalid: boolean,
  ): void {
    if (showInvalid) {
      endInput.setAttribute('aria-invalid', 'true');
      endInput.setAttribute('aria-describedby', errorId);
    } else {
      endInput.removeAttribute('aria-invalid');
      endInput.removeAttribute('aria-describedby');
    }
  }
}

/** Catalog implementation entry binding {@link SliderComponentApi} to {@link A2uiFoundationSliderElement}. */
export const A2uiFoundationSlider = defineFoundationComponent({
  api: SliderComponentApi,
  tagName: A2uiFoundationSliderElement.tagName,
  element: A2uiFoundationSliderElement,
});
