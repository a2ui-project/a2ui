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

import {Component} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';

import {ThinkingBoxComponent, ThinkingBoxController} from './thinking-box';

@Component({
  imports: [ThinkingBoxComponent],
  template: `<app-thinking-box [controller]="controller" />`,
})
class Host {
  readonly controller = new ThinkingBoxController();
}

describe('ThinkingBoxComponent', () => {
  let fixture: ComponentFixture<Host>;
  let controller: ThinkingBoxController;

  const box = () => fixture.nativeElement.querySelector('.box');
  const dots = () => fixture.nativeElement.querySelector('app-animated-ellipsis');
  const markdown = () => fixture.nativeElement.querySelector('app-markdown');

  beforeEach(async () => {
    fixture = TestBed.createComponent(Host);
    controller = fixture.componentInstance.controller;
    await fixture.whenStable();
  });

  it('shows nothing until made visible', async () => {
    expect(box()).toBeNull();

    controller.isVisible.set(true);
    await fixture.whenStable();

    expect(box()).not.toBeNull();
    expect(dots()).not.toBeNull();
    expect(markdown()).toBeNull();
  });

  it('shows the thought with the dots, and without them when paused', async () => {
    controller.isVisible.set(true);
    controller.addChunk('Let me ');
    controller.addChunk('see');
    await fixture.whenStable();
    expect(controller.text()).toBe('Let me see');
    expect(markdown()).not.toBeNull();
    expect(dots()).not.toBeNull();

    controller.isPaused.set(true);
    await fixture.whenStable();
    expect(markdown()).not.toBeNull();
    expect(dots()).toBeNull();
  });

  it('follows the newest thought as it grows past the box', async () => {
    // The Markdown renders asynchronously, and the observer reports a new
    // size before the next frame.
    const rendered = async () => {
      await fixture.whenStable();
      await new Promise(resolve => setTimeout(resolve, 50));
      await new Promise(resolve => requestAnimationFrame(resolve));
    };
    controller.isVisible.set(true);
    controller.addChunk('Let me see.');
    await rendered();

    for (let i = 0; i < 20; i++) controller.addChunk(`\n\nThought ${i}.`);
    await rendered();

    const scroll: HTMLElement = fixture.nativeElement.querySelector('.scroll');
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    expect(scroll.scrollTop + scroll.clientHeight).toBeGreaterThanOrEqual(scroll.scrollHeight - 8);
  });

  it('clearing keeps the box, with the dots alone', async () => {
    controller.isVisible.set(true);
    controller.addChunk('Let me see');
    await fixture.whenStable();

    controller.clear();
    await fixture.whenStable();

    expect(controller.isEmpty()).toBeTrue();
    expect(box()).not.toBeNull();
    expect(markdown()).toBeNull();
  });
});
