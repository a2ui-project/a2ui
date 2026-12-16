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

import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import {MarkdownComponent} from './markdown.component';

/** A card of a `MdCarouselViewComponent`: a title above Markdown. */
export interface MdCard {
  /** Shown at the top of the card. Titles double as the identity of a card. */
  title: string;
  markdown: string;
}

/**
 * A horizontally scrolling list of Markdown cards, each with a 'Select'
 * button.
 *
 * Arrow buttons overlay the left and right edges. Each one appears only while
 * there is more to scroll in its direction, so on a list that fits entirely
 * on screen neither is shown.
 */
@Component({
  selector: 'app-md-carousel-view',
  imports: [MarkdownComponent],
  template: `
    @if (items().length > 0) {
      <div class="carousel">
        <div class="track" #track (scroll)="syncArrows()">
          @for (card of items(); track card.title) {
            <div class="card">
              <div class="title">{{ card.title }}</div>
              <div class="body"><app-markdown [text]="card.markdown" /></div>
              <button type="button" class="select" (click)="select.emit(card)">Select</button>
            </div>
          }
        </div>
        @if (canScrollBack()) {
          <button type="button" class="arrow left" aria-label="Scroll left" (click)="scrollBy(-1)">
            <span class="material-symbols-outlined" aria-hidden="true">chevron_left</span>
          </button>
        }
        @if (canScrollForward()) {
          <button type="button" class="arrow right" aria-label="Scroll right" (click)="scrollBy(1)">
            <span class="material-symbols-outlined" aria-hidden="true">chevron_right</span>
          </button>
        }
      </div>
    }
  `,
  styles: `
    .carousel {
      position: relative;
      /* Tall enough for a few lines of markdown above the button. */
      height: 280px;
    }
    .track {
      display: flex;
      gap: 12px;
      height: 100%;
      padding: 4px 0;
      overflow-x: auto;
      scroll-behavior: smooth;
      scrollbar-width: none;
    }
    .card {
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      /* Narrow enough that the next card peeks in and hints at the scrolling. */
      flex: 0 0 260px;
      padding: 16px;
      border-radius: 16px;
      background: var(--surface-container-lowest, #fff);
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
    }
    .title {
      font-weight: bold;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      margin-bottom: 8px;
    }
    .body {
      /* The card has a fixed height and the markdown can be any length, so it
         scrolls rather than overflowing. */
      flex: 1;
      overflow-y: auto;
    }
    .select {
      align-self: flex-end;
      margin-top: 12px;
      padding: 8px 20px;
      border: none;
      border-radius: 20px;
      background: var(--primary, #00695c);
      color: var(--on-primary, #fff);
      font: inherit;
      cursor: pointer;
    }
    .arrow {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      display: flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      border: none;
      border-radius: 50%;
      background: var(--secondary-container, #d0e6e2);
      color: var(--on-secondary-container, #000);
      cursor: pointer;
    }
    .arrow.left {
      left: 4px;
    }
    .arrow.right {
      right: 4px;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MdCarouselViewComponent {
  /** The cards to show, in order. */
  readonly items = input.required<readonly MdCard[]>();

  /** Fires with the card whose 'Select' button the user pressed. */
  readonly select = output<MdCard>();

  protected readonly canScrollBack = signal(false);
  protected readonly canScrollForward = signal(false);

  private readonly track = viewChild<ElementRef<HTMLElement>>('track');

  /**
   * One arrow press moves by a whole card, so cards stay roughly aligned with
   * the edges instead of drifting out of step.
   */
  private static readonly scrollStep = 260 + 12;

  constructor() {
    // The viewport can change size without anything scrolling, such as a
    // window resize, and that is the only signal for it, so the arrows would
    // otherwise keep whatever state they had.
    afterRenderEffect(onCleanup => {
      const track = this.track()?.nativeElement;
      if (!track) return;
      const observer = new ResizeObserver(() => this.syncArrows());
      observer.observe(track);
      onCleanup(() => observer.disconnect());
    });
  }

  /** Recomputes which arrows apply. */
  protected syncArrows() {
    const track = this.track()?.nativeElement;
    if (!track) return;
    this.canScrollBack.set(track.scrollLeft > 0);
    this.canScrollForward.set(track.scrollLeft + track.clientWidth < track.scrollWidth - 1);
  }

  protected scrollBy(direction: 1 | -1) {
    this.track()?.nativeElement.scrollBy({left: direction * MdCarouselViewComponent.scrollStep});
  }
}
