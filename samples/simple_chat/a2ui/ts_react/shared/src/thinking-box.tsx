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

import {useEffect, useRef} from 'react';

import {AnimatedEllipsis} from './animated-ellipsis.js';
import {Listenable, useListenable} from './listenable.js';
import {Markdown} from './markdown.js';

/**
 * Collects the agent's thinking as it streams in.
 *
 * A `ThinkingBox` listens to this, so chunks can be added from wherever the
 * stream is read without holding on to any component.
 */
export class ThinkingBoxController extends Listenable {
  private _isVisible = false;
  private _isPaused = false;
  private _thought = '';

  /**
   * Whether the box shows at all.
   *
   * Turn this on when a turn starts, before any thought has arrived: the box
   * shows just the ellipsis until the first chunk lands. Turn it off when the
   * turn ends.
   */
  get isVisible(): boolean {
    return this._isVisible;
  }

  set isVisible(value: boolean) {
    if (this._isVisible === value) return;
    this._isVisible = value;
    this.notifyListeners();
  }

  /**
   * Whether the turn is paused.
   *
   * A paused box stays on screen with its thought, and hides its ellipsis
   * until the turn resumes.
   */
  get isPaused(): boolean {
    return this._isPaused;
  }

  set isPaused(value: boolean) {
    if (this._isPaused === value) return;
    this._isPaused = value;
    this.notifyListeners();
  }

  /** Everything added since the last `clear`. */
  get text(): string {
    return this._thought;
  }

  /**
   * Whether no thought has been collected yet.
   *
   * Independent of `isVisible`: a visible box with nothing collected shows
   * the ellipsis on its own.
   */
  get isEmpty(): boolean {
    return this._thought.length === 0;
  }

  /** Appends `mdChunk` to the thought process. */
  addChunk(mdChunk: string): void {
    if (mdChunk.length === 0) return;
    this._thought += mdChunk;
    this.notifyListeners();
  }

  /**
   * Drops the thought collected so far.
   *
   * Leaves `isVisible` alone, so clearing mid-turn falls back to the
   * ellipsis rather than hiding the box.
   */
  clear(): void {
    if (this._thought.length === 0) return;
    this._thought = '';
    this.notifyListeners();
  }
}

export interface ThinkingBoxProps {
  controller: ThinkingBoxController;
}

/**
 * Scroll metrics land a fraction of a pixel short of the end often enough
 * that 'at the bottom' has to be a range rather than an exact match.
 */
const TAIL_TOLERANCE = 8;

/**
 * A card that shows the tail of the thought process in Markdown.
 *
 * When the controller is not visible, nothing is shown. When it is, shows the
 * tail of the collected thought and an animated ellipsis, or just the
 * ellipsis while no thought has arrived yet. The box stops growing at a fixed
 * height and older thought scrolls off the top, so a long ramble cannot push
 * the conversation off screen.
 */
export function ThinkingBox({controller}: ThinkingBoxProps) {
  useListenable(controller);
  const scroller = useRef<HTMLDivElement>(null);

  /**
   * Whether new thought should pull the view down with it.
   *
   * Scrolling up turns this off, so reading back through the thought is not
   * yanked to the bottom by every chunk that lands. Scrolling back to the
   * bottom turns it on again.
   */
  const followTail = useRef(true);

  const thought = controller.text;
  const shown = controller.isVisible && thought.length > 0;
  // The Markdown renders asynchronously, after this effect, so the end is
  // reached only once the content has grown: an observer on the content
  // catches that.
  useEffect(() => {
    if (!shown) {
      // Nothing left to read back through, so the next thought to arrive
      // should pull the view along again.
      followTail.current = true;
      return;
    }
    const element = scroller.current;
    const content = element?.firstElementChild;
    if (!element || !content) return;
    const scrollToEnd = () => {
      if (followTail.current) element.scrollTop = element.scrollHeight;
    };
    scrollToEnd();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(scrollToEnd);
    observer.observe(content);
    return () => observer.disconnect();
  }, [shown]);

  if (!controller.isVisible) return null;

  return (
    <div className="thinking-box">
      {thought.length > 0 && (
        <div
          ref={scroller}
          className="thinking-text"
          onScroll={event => {
            const {scrollTop, scrollHeight, clientHeight} = event.currentTarget;
            followTail.current = scrollTop + clientHeight >= scrollHeight - TAIL_TOLERANCE;
          }}
        >
          <Markdown text={thought} />
        </div>
      )}
      {!controller.isPaused && (
        <div className="thinking-ellipsis">
          <AnimatedEllipsis />
        </div>
      )}
    </div>
  );
}
