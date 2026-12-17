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

import {A2uiFoundationElement} from '../../base/foundation-element.js';
import {ProgressIndicatorComponentApi} from '../../v1/generated_apis.js';
import {defineFoundationComponent} from '../../v1/schema.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CIRC_RADIUS = 14;
const CIRC_CIRCUMFERENCE = 2 * Math.PI * CIRC_RADIUS;

interface LinearProgressElements {
  track: HTMLDivElement;
  bar: HTMLSpanElement;
}

interface CircularProgressElements {
  svg: SVGSVGElement;
  fgCircle: SVGCircleElement;
}

/**
 * Clamps a raw progress prop value to `[0, 100]`, falling back to `0` for non-finite inputs.
 *
 * @return The clamped progress percentage.
 */
function clampProgressValue(raw: unknown): number {
  const numeric = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
  return Math.max(0, Math.min(100, numeric));
}

/** Native Web Component rendering the Foundation `ProgressIndicator` linear or circular progress bar. */
export class A2uiFoundationProgressIndicatorElement extends A2uiFoundationElement {
  static readonly tagName = 'a2ui-foundation-progress-indicator';
  protected readonly api = ProgressIndicatorComponentApi;

  private currentVariant?: 'linear' | 'circular';
  private linearTrackEl?: HTMLDivElement;
  private linearBarEl?: HTMLSpanElement;
  private circularSvgEl?: SVGSVGElement;
  private circularFgEl?: SVGCircleElement;

  protected override renderProps(props: Record<string, unknown>): void {
    const variant = props['variant'] === 'circular' ? 'circular' : 'linear';
    const indeterminate = props['behavior'] === 'indeterminate';
    const clamped = clampProgressValue(props['value']);

    this.applyColorVars(this, '--a2ui-progress-color', props['indicatorColor']);

    if (variant === 'linear') {
      this.renderLinearProgress(indeterminate, clamped);
    } else {
      this.renderCircularProgress(indeterminate, clamped);
    }
  }

  /**
   * Ensures the linear progress DOM structure is mounted and returns its elements.
   *
   * @return The cached linear track and bar elements.
   */
  private ensureLinearElements(): LinearProgressElements {
    if (this.currentVariant !== 'linear' || !this.linearTrackEl || !this.linearBarEl) {
      const track = this.ownerDocument.createElement('div');
      track.className = 'a2ui-f-progress-linear';
      this.initProgressbarAria(track);

      const bar = this.ownerDocument.createElement('span');
      bar.className = 'a2ui-f-progress-linear-bar';
      track.appendChild(bar);

      this.linearTrackEl = track;
      this.linearBarEl = bar;
      this.currentVariant = 'linear';
      this.replaceChildren(track);
      this.setAccessibilityTarget(track);
    }
    return {track: this.linearTrackEl, bar: this.linearBarEl};
  }

  /** Updates the linear progress track ARIA state and fill width. */
  private renderLinearProgress(indeterminate: boolean, clamped: number): void {
    const {track, bar} = this.ensureLinearElements();
    this.syncProgressAria(track, indeterminate, clamped);
    bar.style.width = indeterminate ? '' : `${clamped}%`;
  }

  /**
   * Ensures the circular SVG progress structure is mounted and returns its elements.
   *
   * @return The cached circular SVG root and foreground arc circle.
   */
  private ensureCircularElements(): CircularProgressElements {
    if (this.currentVariant !== 'circular' || !this.circularSvgEl || !this.circularFgEl) {
      const svg = this.ownerDocument.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 36 36');
      this.initProgressbarAria(svg);
      svg.classList.add('a2ui-f-progress-circular');

      const bgCircle = this.createProgressCircle('var(--a2ui-sys-color-surface-muted)');
      const fgCircle = this.createProgressCircle('currentColor');
      fgCircle.setAttribute('stroke-linecap', 'round');
      fgCircle.setAttribute('transform', 'rotate(-90 18 18)');
      fgCircle.setAttribute('stroke-dasharray', String(CIRC_CIRCUMFERENCE));

      svg.appendChild(bgCircle);
      svg.appendChild(fgCircle);

      this.circularSvgEl = svg;
      this.circularFgEl = fgCircle;
      this.currentVariant = 'circular';
      this.replaceChildren(svg);
      this.setAccessibilityTarget(svg);
    }
    return {svg: this.circularSvgEl, fgCircle: this.circularFgEl};
  }

  /**
   * Creates a circular progress SVG ring element with shared geometry attributes.
   *
   * @return The configured SVG `<circle>` element.
   */
  private createProgressCircle(stroke: string): SVGCircleElement {
    const circle = this.ownerDocument.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', '18');
    circle.setAttribute('cy', '18');
    circle.setAttribute('r', String(CIRC_RADIUS));
    circle.setAttribute('fill', 'none');
    circle.setAttribute('stroke', stroke);
    circle.setAttribute('stroke-width', '3.5');
    return circle;
  }

  /** Updates the circular SVG progress ARIA state and stroke dash offset. */
  private renderCircularProgress(indeterminate: boolean, clamped: number): void {
    const {svg, fgCircle} = this.ensureCircularElements();
    this.syncProgressAria(svg, indeterminate, clamped);
    const pct = indeterminate ? 35 : clamped;
    const offset = CIRC_CIRCUMFERENCE * (1 - pct / 100);
    fgCircle.setAttribute('stroke-dashoffset', String(offset));
  }

  /** Sets static `progressbar` role and range bounds on a newly created indicator element. */
  private initProgressbarAria(el: Element): void {
    el.setAttribute('role', 'progressbar');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');
  }

  /** Synchronizes `data-indeterminate` and `aria-valuenow` on the active progressbar element. */
  private syncProgressAria(el: Element, indeterminate: boolean, clamped: number): void {
    el.setAttribute('data-indeterminate', String(indeterminate));
    if (indeterminate) {
      el.removeAttribute('aria-valuenow');
    } else {
      el.setAttribute('aria-valuenow', String(clamped));
    }
  }
}

/** Catalog implementation entry binding {@link ProgressIndicatorComponentApi} to {@link A2uiFoundationProgressIndicatorElement}. */
export const A2uiFoundationProgressIndicator = defineFoundationComponent({
  api: ProgressIndicatorComponentApi,
  tagName: A2uiFoundationProgressIndicatorElement.tagName,
  element: A2uiFoundationProgressIndicatorElement,
});
