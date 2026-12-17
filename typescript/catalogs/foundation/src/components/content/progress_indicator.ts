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

export {ProgressIndicatorComponentApi};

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
    const rawVal = typeof props['value'] === 'number' ? props['value'] : 0;
    const clamped = Math.max(0, Math.min(100, Number.isFinite(rawVal) ? rawVal : 0));

    this.applyColorVars(this, '--a2ui-progress-color', props['indicatorColor']);

    if (variant === 'linear') {
      if (this.currentVariant !== 'linear' || !this.linearTrackEl || !this.linearBarEl) {
        const track = this.ownerDocument.createElement('div');
        track.className = 'a2ui-f-progress-linear';
        track.setAttribute('role', 'progressbar');
        track.setAttribute('aria-valuemin', '0');
        track.setAttribute('aria-valuemax', '100');

        const bar = this.ownerDocument.createElement('span');
        bar.className = 'a2ui-f-progress-linear-bar';
        track.appendChild(bar);

        this.linearTrackEl = track;
        this.linearBarEl = bar;
        this.currentVariant = 'linear';
        this.replaceChildren(track);
        this.setAccessibilityTarget(track);
      }

      const track = this.linearTrackEl;
      const bar = this.linearBarEl;
      track.setAttribute('data-indeterminate', String(indeterminate));
      if (indeterminate) {
        track.removeAttribute('aria-valuenow');
        bar.style.width = '';
      } else {
        track.setAttribute('aria-valuenow', String(clamped));
        bar.style.width = `${clamped}%`;
      }
      return;
    }

    if (this.currentVariant !== 'circular' || !this.circularSvgEl || !this.circularFgEl) {
      const svg = this.ownerDocument.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 36 36');
      svg.setAttribute('role', 'progressbar');
      svg.setAttribute('aria-valuemin', '0');
      svg.setAttribute('aria-valuemax', '100');
      svg.classList.add('a2ui-f-progress-circular');

      const bgCircle = this.ownerDocument.createElementNS(SVG_NS, 'circle');
      bgCircle.setAttribute('cx', '18');
      bgCircle.setAttribute('cy', '18');
      bgCircle.setAttribute('r', String(CIRC_RADIUS));
      bgCircle.setAttribute('fill', 'none');
      bgCircle.setAttribute('stroke', 'var(--a2ui-sys-color-surface-muted)');
      bgCircle.setAttribute('stroke-width', '3.5');

      const fgCircle = this.ownerDocument.createElementNS(SVG_NS, 'circle');
      fgCircle.setAttribute('cx', '18');
      fgCircle.setAttribute('cy', '18');
      fgCircle.setAttribute('r', String(CIRC_RADIUS));
      fgCircle.setAttribute('fill', 'none');
      fgCircle.setAttribute('stroke', 'currentColor');
      fgCircle.setAttribute('stroke-width', '3.5');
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

    const svg = this.circularSvgEl;
    const fgCircle = this.circularFgEl;
    svg.setAttribute('data-indeterminate', String(indeterminate));
    if (indeterminate) {
      svg.removeAttribute('aria-valuenow');
    } else {
      svg.setAttribute('aria-valuenow', String(clamped));
    }
    const pct = indeterminate ? 35 : clamped;
    const offset = CIRC_CIRCUMFERENCE * (1 - pct / 100);
    fgCircle.setAttribute('stroke-dashoffset', String(offset));
  }
}

/** Catalog implementation entry binding {@link ProgressIndicatorComponentApi} to {@link A2uiFoundationProgressIndicatorElement}. */
export const A2uiFoundationProgressIndicator = defineFoundationComponent({
  api: ProgressIndicatorComponentApi,
  tagName: A2uiFoundationProgressIndicatorElement.tagName,
  element: A2uiFoundationProgressIndicatorElement,
});
