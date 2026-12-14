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

import {fireEvent, render, screen} from '@testing-library/react';
import {expect, test, vi} from 'vitest';

import {MdCarouselView} from '../src/index.js';

const items = [
  {title: 'Slim', markdown: '**$549**'},
  {title: 'Mini', markdown: '**$399**'},
];

test('shows a card per item, in order, each with a Select button', async () => {
  const onSelect = vi.fn();
  render(<MdCarouselView items={items} onSelect={onSelect} />);

  const titles = [...document.querySelectorAll('.md-carousel-title')].map(e => e.textContent);
  expect(titles).toEqual(['Slim', 'Mini']);
  await screen.findByText('$399');

  fireEvent.click(screen.getAllByRole('button', {name: 'Select'})[1]);
  expect(onSelect).toHaveBeenCalledWith('Mini', '**$399**');
});

test('has no Select buttons without onSelect', () => {
  render(<MdCarouselView items={items} />);

  expect(screen.queryByRole('button', {name: 'Select'})).toBeNull();
});

test('shows nothing for no items', () => {
  const {container} = render(<MdCarouselView items={[]} />);

  expect(container).toBeEmptyDOMElement();
});

test('hides both arrows while the cards fit', () => {
  render(<MdCarouselView items={items} />);

  // jsdom lays nothing out, so nothing can scroll and the arrows stay hidden.
  const arrows = document.querySelectorAll('.md-carousel-arrow');
  expect(arrows).toHaveLength(2);
  for (const arrow of arrows) {
    expect(arrow).toHaveStyle({opacity: '0'});
    expect(arrow).toHaveAttribute('aria-hidden', 'true');
  }
  expect(screen.queryByRole('button', {name: 'Scroll left'})).toBeNull();
});
