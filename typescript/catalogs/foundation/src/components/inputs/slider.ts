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

/** Native `<a2ui-foundation-slider>` custom element rendering the Foundation `Slider` input across standard, discrete, centered, and range variants. */
export class A2uiFoundationSliderElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-slider';
  protected readonly api = SliderComponentApi;

  private fieldEl?: HTMLDivElement;
  private wrapEl?: HTMLDivElement;
  private leadingSlot?: HTMLSpanElement;
  private leadingIconEl?: Element;
  private leadingTextSpan?: HTMLSpanElement;
  private rangeBox?: HTMLDivElement;
  private trackEl?: HTMLDivElement;
  private startInput?: HTMLInputElement;
  private endInput?: HTMLInputElement;
  private trailingSlot?: HTMLSpanElement;
  private trailingTextSpan?: HTMLSpanElement;
  private trailingIconEl?: Element;
  private errorEl?: HTMLDivElement;
  private renderedLeadingIcon?: string;
  private renderedTrailingIcon?: string;

  protected override renderProps(props: Record<string, unknown>): void {
    if (
      !this.fieldEl ||
      !this.wrapEl ||
      !this.leadingSlot ||
      !this.leadingTextSpan ||
      !this.rangeBox ||
      !this.trackEl ||
      !this.startInput ||
      !this.endInput ||
      !this.trailingSlot ||
      !this.trailingTextSpan ||
      !this.errorEl
    ) {
      this.fieldEl = this.ownerDocument.createElement('div');
      this.fieldEl.className = 'a2ui-f-field';

      this.wrapEl = this.ownerDocument.createElement('div');
      this.wrapEl.className = 'a2ui-f-slider-wrap';

      this.leadingSlot = this.ownerDocument.createElement('span');
      this.leadingSlot.className = 'a2ui-f-affix';
      this.leadingTextSpan = this.ownerDocument.createElement('span');
      this.leadingTextSpan.hidden = true;
      this.leadingSlot.appendChild(this.leadingTextSpan);

      this.rangeBox = this.ownerDocument.createElement('div');
      this.rangeBox.className = 'a2ui-f-range-inputs';

      this.trackEl = this.ownerDocument.createElement('div');
      this.trackEl.className = 'a2ui-f-range-track';
      this.trackEl.setAttribute('aria-hidden', 'true');

      this.startInput = this.ownerDocument.createElement('input');
      this.startInput.type = 'range';
      this.startInput.addEventListener('input', () => {
        const minAttr = Number(this.startInput!.min || 0);
        const maxAttr = Number(this.startInput!.max || 100);
        const currentVariant =
          typeof this.currentProps['variant'] === 'string'
            ? this.currentProps['variant']
            : 'standard';
        let val = Number(this.startInput!.value);
        if (currentVariant === 'range') {
          const endVal = Number(this.endInput!.value);
          val = Math.min(val, endVal);
          this.startInput!.value = String(val);
          this.startInput!.style.zIndex = val >= maxAttr ? '3' : '';
          setRangeTrackFill(this.rangeBox!, val, endVal, minAttr, maxAttr);
          const rawStart = this.currentProps['value'];
          const rawEnd = this.currentProps['endValue'];
          const wasInverted =
            typeof rawStart === 'number' && typeof rawEnd === 'number' && rawStart > rawEnd;
          this.setProp('value', val);
          if (wasInverted) {
            this.setProp('endValue', endVal);
          }
        } else {
          setSliderProgress(this.startInput!, val, minAttr, maxAttr, currentVariant);
          this.setProp('value', val);
        }
      });
      this.startInput.addEventListener('change', () => {
        this.dispatchAction(this.currentProps['action']);
      });

      this.endInput = this.ownerDocument.createElement('input');
      this.endInput.type = 'range';
      this.endInput.setAttribute('aria-label', 'Range end');
      this.endInput.addEventListener('input', () => {
        const minAttr = Number(this.endInput!.min || 0);
        const maxAttr = Number(this.endInput!.max || 100);
        const startVal = Number(this.startInput!.value);
        const val = Math.max(Number(this.endInput!.value), startVal);
        this.endInput!.value = String(val);
        this.startInput!.style.zIndex = startVal >= maxAttr ? '3' : '';
        setRangeTrackFill(this.rangeBox!, startVal, val, minAttr, maxAttr);
        const rawStart = this.currentProps['value'];
        const rawEnd = this.currentProps['endValue'];
        const wasInverted =
          typeof rawStart === 'number' && typeof rawEnd === 'number' && rawStart > rawEnd;
        if (wasInverted) {
          this.setProp('value', startVal);
        }
        this.setProp('endValue', val);
      });
      this.endInput.addEventListener('change', () => {
        this.dispatchAction(this.currentProps['action']);
      });

      this.trailingSlot = this.ownerDocument.createElement('span');
      this.trailingSlot.className = 'a2ui-f-affix';
      this.trailingTextSpan = this.ownerDocument.createElement('span');
      this.trailingTextSpan.hidden = true;
      this.trailingSlot.appendChild(this.trailingTextSpan);

      this.errorEl = this.ownerDocument.createElement('div');
      this.errorEl.className = 'a2ui-f-error a2ui-validation-errors';

      this.rangeBox.appendChild(this.trackEl);
      this.rangeBox.appendChild(this.startInput);
      this.rangeBox.appendChild(this.endInput);
      this.wrapEl.appendChild(this.leadingSlot);
      this.wrapEl.appendChild(this.rangeBox);
      this.wrapEl.appendChild(this.trailingSlot);
      this.fieldEl.appendChild(this.wrapEl);
      this.fieldEl.appendChild(this.errorEl);
      this.replaceChildren(this.fieldEl);
      this.setAccessibilityTarget(this.startInput);
    }

    const variant = typeof props['variant'] === 'string' ? props['variant'] : 'standard';
    const orientation = props['orientation'] === 'vertical' ? 'vertical' : 'horizontal';
    const size = typeof props['size'] === 'string' ? props['size'] : 'extra-small';
    const disabled = props['disabled'] === true;
    const min =
      typeof props['min'] === 'number' && Number.isFinite(props['min']) ? props['min'] : 0;
    const max =
      typeof props['max'] === 'number' && Number.isFinite(props['max']) ? props['max'] : 100;
    const rawStep = props['step'];
    const step =
      typeof rawStep === 'number' && Number.isFinite(rawStep) && rawStep > 0
        ? rawStep
        : variant === 'discrete'
          ? 10
          : 1;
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

    this.wrapEl.setAttribute('data-variant', variant);
    this.wrapEl.setAttribute('data-orientation', orientation);
    this.wrapEl.setAttribute('data-f-size', size);

    const stepCount = step > 0 ? (max - min) / step : 0;
    if (variant === 'discrete' && stepCount >= 2 && stepCount <= 50) {
      this.wrapEl.style.setProperty('--a2ui-slider-step-pct', `${(step / (max - min)) * 100}%`);
    } else {
      this.wrapEl.style.removeProperty('--a2ui-slider-step-pct');
    }

    this.applyColorVars(this.wrapEl, '--a2ui-slider-color', props['activeTrackColor']);

    for (const input of [this.startInput, this.endInput]) {
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.disabled = disabled;
      if (orientation === 'vertical') {
        input.setAttribute('aria-orientation', 'vertical');
      } else {
        input.removeAttribute('aria-orientation');
      }
    }

    const a11yLabel = this.resolveAccessibility(props)?.label;
    if (variant === 'range') {
      const clampedStart = Math.min(value, endValue);
      const clampedEnd = Math.max(value, endValue);
      if (Number(this.startInput.value) !== clampedStart) {
        this.startInput.value = String(clampedStart);
      }
      if (Number(this.endInput.value) !== clampedEnd) {
        this.endInput.value = String(clampedEnd);
      }
      if (!a11yLabel) {
        this.startInput.setAttribute('aria-label', 'Range start');
      }
      setSliderProgress(this.startInput, clampedStart, min, max, variant);
      setSliderProgress(this.endInput, clampedEnd, min, max, variant);
      this.trackEl.hidden = false;
      this.endInput.hidden = false;
      setRangeTrackFill(this.rangeBox, clampedStart, clampedEnd, min, max);
      this.startInput.style.zIndex = clampedStart >= max ? '3' : '';
    } else {
      if (Number(this.startInput.value) !== value) {
        this.startInput.value = String(value);
      }
      if (Number(this.endInput.value) !== endValue) {
        this.endInput.value = String(endValue);
      }
      if (!a11yLabel && this.startInput.getAttribute('aria-label') === 'Range start') {
        this.startInput.removeAttribute('aria-label');
      }
      setSliderProgress(this.startInput, value, min, max, variant);
      setSliderProgress(this.endInput, endValue, min, max, variant);
      this.trackEl.hidden = true;
      this.endInput.hidden = true;
      this.startInput.style.zIndex = '';
    }

    const leadingIcon =
      typeof props['leadingIcon'] === 'string' && props['leadingIcon']
        ? props['leadingIcon']
        : undefined;
    if (leadingIcon !== this.renderedLeadingIcon) {
      this.renderedLeadingIcon = leadingIcon;
      this.leadingIconEl?.remove();
      if (leadingIcon) {
        this.leadingIconEl = renderIconElement(this.ownerDocument, leadingIcon, 16);
        this.leadingSlot.insertBefore(this.leadingIconEl, this.leadingTextSpan);
      } else {
        this.leadingIconEl = undefined;
      }
    }
    const leadingText = typeof props['leadingText'] === 'string' ? props['leadingText'] : '';
    this.leadingTextSpan.textContent = leadingText;
    this.leadingTextSpan.hidden = leadingText === '';
    this.leadingSlot.hidden = !leadingIcon && leadingText === '';

    const trailingText = typeof props['trailingText'] === 'string' ? props['trailingText'] : '';
    this.trailingTextSpan.textContent = trailingText;
    this.trailingTextSpan.hidden = trailingText === '';
    const trailingIcon =
      typeof props['trailingIcon'] === 'string' && props['trailingIcon']
        ? props['trailingIcon']
        : undefined;
    if (trailingIcon !== this.renderedTrailingIcon) {
      this.renderedTrailingIcon = trailingIcon;
      this.trailingIconEl?.remove();
      if (trailingIcon) {
        this.trailingIconEl = renderIconElement(this.ownerDocument, trailingIcon, 16);
        this.trailingSlot.appendChild(this.trailingIconEl);
      } else {
        this.trailingIconEl = undefined;
      }
    }
    this.trailingSlot.hidden = !trailingIcon && trailingText === '';

    this.syncValidationErrors(this.errorEl, props as CheckableResolvedProps);
  }
}

/** Catalog implementation entry binding {@link SliderComponentApi} to {@link A2uiFoundationSliderElement}. */
export const A2uiFoundationSlider = defineFoundationComponent({
  api: SliderComponentApi,
  tagName: A2uiFoundationSliderElement.tagName,
  element: A2uiFoundationSliderElement,
});
