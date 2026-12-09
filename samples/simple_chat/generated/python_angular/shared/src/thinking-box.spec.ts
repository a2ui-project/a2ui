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
