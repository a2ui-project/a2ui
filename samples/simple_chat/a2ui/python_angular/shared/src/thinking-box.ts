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
  computed,
  ElementRef,
  input,
  signal,
  viewChild,
} from '@angular/core';

import {AnimatedEllipsisComponent} from './animated-ellipsis.component';
import {MarkdownComponent} from './markdown.component';

/**
 * Collects the agent's thinking as it streams in.
 *
 * A `ThinkingBoxComponent` shows it, so chunks can be added from wherever the
 * stream is read without holding on to any component.
 */
export class ThinkingBoxController {
  /**
   * Whether the box shows at all.
   *
   * Turn this on when a turn starts, before any thought has arrived: the box
   * shows just the ellipsis until the first chunk lands. Turn it off when the
   * turn ends.
   */
  readonly isVisible = signal(false);

  /**
   * Whether the turn is paused.
   *
   * A paused box stays on screen with its thought, and hides its ellipsis
   * until the turn resumes.
   */
  readonly isPaused = signal(false);

  /** Everything added since the last `clear`. */
  readonly text = signal('');

  /**
   * Whether no thought has been collected yet.
   *
   * Independent of `isVisible`: a visible box with nothing collected shows
   * the ellipsis on its own.
   */
  readonly isEmpty = computed(() => this.text() === '');

  /** Appends `mdChunk` to the thought process. */
  addChunk(mdChunk: string) {
    if (mdChunk) this.text.update(text => text + mdChunk);
  }

  /**
   * Drops the thought collected so far.
   *
   * Leaves `isVisible` untouched, so clearing mid-turn falls back to the
   * ellipsis rather than hiding the box.
   */
  clear() {
    this.text.set('');
  }
}

/**
 * A card that shows the tail of the thought process in Markdown.
 *
 * When `ThinkingBoxController.isVisible` is false, nothing is shown. When it
 * is true, shows the tail of the collected thought and an animated ellipsis,
 * or just the ellipsis while no thought has arrived yet.
 */
@Component({
  selector: 'app-thinking-box',
  imports: [AnimatedEllipsisComponent, MarkdownComponent],
  template: `
    @if (controller().isVisible()) {
      <div class="box">
        @if (!controller().isEmpty()) {
          <div class="scroll" #scroll (scroll)="onScroll()">
            <app-markdown [text]="controller().text()" />
          </div>
        }
        @if (!controller().isPaused()) {
          <app-animated-ellipsis class="dots" />
        }
      </div>
    }
  `,
  styles: `
    .box {
      display: flex;
      flex-direction: column;
      align-items: center;
      margin: 4px 0;
      padding: 12px;
      border-radius: 12px;
      background: var(--surface-container-highest, #e3e3e3);
      font-size: 0.85em;
      color: var(--on-surface-variant, #555);
    }
    .scroll {
      /* The box stops growing here and older thought scrolls off the top, so
         a long ramble cannot push the conversation off screen. */
      max-height: 120px;
      overflow-y: auto;
      align-self: stretch;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThinkingBoxComponent {
  readonly controller = input.required<ThinkingBoxController>();

  private readonly scroll = viewChild<ElementRef<HTMLElement>>('scroll');

  /**
   * Whether new thought should pull the view down with it.
   *
   * Scrolling up turns this off, so reading back through the thought is not
   * yanked to the bottom by every chunk that lands. Scrolling back to the
   * bottom turns it on again.
   */
  private followTail = true;

  /**
   * Scroll metrics land a fraction of a pixel short of the end often enough
   * that 'at the bottom' has to be a range rather than an exact match.
   */
  private static readonly tailTolerance = 8;

  constructor() {
    // The Markdown renders asynchronously, so the end is reached only once
    // the content has grown: an observer on the content catches that.
    afterRenderEffect(onCleanup => {
      const element = this.scroll()?.nativeElement;
      if (!element) {
        // Nothing left to read back through, so the next thought to arrive
        // should pull the view along again.
        this.followTail = true;
        return;
      }
      // The block inside `app-markdown`: an observer reports nothing for
      // `app-markdown` itself, which is inline.
      const content = element.querySelector('.markdown');
      if (!content) return;
      const observer = new ResizeObserver(() => this.scrollToEnd(element));
      observer.observe(content);
      onCleanup(() => observer.disconnect());
    });
  }

  protected onScroll() {
    const element = this.scroll()?.nativeElement;
    if (!element) return;
    this.followTail =
      element.scrollTop + element.clientHeight >=
      element.scrollHeight - ThinkingBoxComponent.tailTolerance;
  }

  /** Pins the view to the newest thought, unless the reader scrolled away. */
  private scrollToEnd(element: HTMLElement) {
    if (this.followTail) element.scrollTop = element.scrollHeight;
  }
}
