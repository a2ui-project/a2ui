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

import {Component, signal} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';

import {MdCard, MdCarouselViewComponent} from './md-carousel-view.component';

@Component({
  imports: [MdCarouselViewComponent],
  template: `
    <div [style.width.px]="width()">
      <app-md-carousel-view [items]="items" (select)="selected.push($event)" />
    </div>
  `,
})
class Host {
  readonly width = signal(1000);
  items: MdCard[] = [
    {title: 'Slim', markdown: '**$549**'},
    {title: 'Mini', markdown: '**$399**'},
  ];
  readonly selected: MdCard[] = [];
}

describe('MdCarouselViewComponent', () => {
  let fixture: ComponentFixture<Host>;

  const buttons = (name: string) =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).filter(
      b => b.ariaLabel === name || b.textContent?.trim() === name,
    );

  /** Waits for the layout and the resize observer that reads it. */
  const settle = () => new Promise(resolve => setTimeout(resolve, 50));

  beforeEach(async () => {
    fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    await settle();
  });

  it('shows a card per item, with a Select button', () => {
    const titles = Array.from(fixture.nativeElement.querySelectorAll('.title')).map(t =>
      (t as HTMLElement).textContent?.trim(),
    );
    expect(titles).toEqual(['Slim', 'Mini']);
    expect(buttons('Select').length).toBe(2);
  });

  it('selecting a card reports it', () => {
    buttons('Select')[1].click();

    expect(fixture.componentInstance.selected).toEqual([{title: 'Mini', markdown: '**$399**'}]);
  });

  it('shows no arrows when every card fits', () => {
    expect(buttons('Scroll left').length).toBe(0);
    expect(buttons('Scroll right').length).toBe(0);
  });

  it('shows the arrow for the direction that has more to scroll', async () => {
    fixture.componentInstance.width.set(300);
    await fixture.whenStable();
    await settle();
    expect(buttons('Scroll left').length).toBe(0);
    expect(buttons('Scroll right').length).toBe(1);

    const track = fixture.nativeElement.querySelector('.track') as HTMLElement;
    // Instant, because the track scrolls smoothly otherwise.
    track.scrollTo({left: track.scrollWidth, behavior: 'instant'});
    track.dispatchEvent(new Event('scroll'));
    await fixture.whenStable();
    expect(buttons('Scroll left').length).toBe(1);
    expect(buttons('Scroll right').length).toBe(0);
  });
});
