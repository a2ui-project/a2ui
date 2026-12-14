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

import {useCallback, useEffect, useRef, useState} from 'react';

import {Markdown} from './markdown.js';

/** One card of a `MdCarouselView`. */
export interface MdCarouselItem {
  /** The name shown at the top of the card, which is also its identity. */
  title: string;
  /** The Markdown rendered below the name. */
  markdown: string;
}

export interface MdCarouselViewProps {
  /** The cards to show, in order. Titles are unique. */
  items: readonly MdCarouselItem[];
  /** Called with the title and markdown of the card whose 'Select' button the user pressed. */
  onSelect?: (title: string, markdown: string) => void;
}

/** Narrow enough that the next card peeks in and hints at the scrolling. */
const CARD_WIDTH = 260;

const CARD_SPACING = 12;

/**
 * One arrow press moves by a whole card, so cards stay roughly aligned
 * with the edges instead of drifting out of step.
 */
const SCROLL_STEP = CARD_WIDTH + CARD_SPACING;

/**
 * A horizontally scrolling list of markdown texts, each with a 'Select'
 * button.
 *
 * Arrow buttons overlay the left and right edges. Each one appears only while
 * there is more to scroll in its direction, so on a list that fits entirely
 * on screen neither is shown.
 */
export function MdCarouselView({items, onSelect}: MdCarouselViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [canScrollBack, setCanScrollBack] = useState(false);
  const [canScrollForward, setCanScrollForward] = useState(false);

  /** Recomputes which arrows apply. */
  const syncArrows = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    setCanScrollBack(element.scrollLeft > 0);
    setCanScrollForward(element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
  }, []);

  // The viewport can change size without anything scrolling, on a window
  // resize or a browser zoom, so the arrows follow the size too.
  useEffect(() => {
    syncArrows();
    const element = scroller.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncArrows);
    observer.observe(element);
    return () => observer.disconnect();
  }, [syncArrows, items]);

  function scrollBy(delta: number) {
    scroller.current?.scrollBy({left: delta, behavior: 'smooth'});
  }

  if (items.length === 0) return null;

  return (
    <div className="md-carousel">
      <div className="md-carousel-cards" ref={scroller} onScroll={syncArrows}>
        {items.map(item => (
          <div className="md-carousel-card" key={item.title} style={{width: CARD_WIDTH}}>
            <div className="md-carousel-title">{item.title}</div>
            {/* The card has a fixed height and the markdown can be any
                length, so it scrolls rather than overflowing. */}
            <div className="md-carousel-body">
              <Markdown text={item.markdown} />
            </div>
            {onSelect && (
              <div className="md-carousel-actions">
                <button
                  type="button"
                  className="text-button filled"
                  onClick={() => onSelect(item.title, item.markdown)}
                >
                  Select
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      <ScrollArrow side="left" visible={canScrollBack} onClick={() => scrollBy(-SCROLL_STEP)} />
      <ScrollArrow side="right" visible={canScrollForward} onClick={() => scrollBy(SCROLL_STEP)} />
    </div>
  );
}

/**
 * One of the two arrows overlaying a `MdCarouselView`.
 *
 * It fades out rather than leaving the tree, so the cards underneath do not
 * shift when the carousel reaches an end. A faded-out arrow does not take
 * clicks, or it would scroll an already-ended list.
 */
function ScrollArrow({
  side,
  visible,
  onClick,
}: {
  side: 'left' | 'right';
  visible: boolean;
  onClick: () => void;
}) {
  const path =
    side === 'left'
      ? 'M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z'
      : 'M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z';
  return (
    <button
      type="button"
      className={`icon-button tonal md-carousel-arrow ${side}`}
      style={{opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none'}}
      aria-label={side === 'left' ? 'Scroll left' : 'Scroll right'}
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        <path d={path} fill="currentColor" />
      </svg>
    </button>
  );
}
