import {Component, signal} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';

import {MessageBubbleComponent} from './message-bubble.component';

@Component({
  imports: [MessageBubbleComponent],
  template: `
    <app-message-bubble
      [text]="text()"
      [isUser]="isUser"
      [interrupted]="interrupted()"
      [isPaused]="isPaused()"
    />
  `,
})
class Host {
  readonly text = signal('Hello **there**');
  isUser = false;
  readonly interrupted = signal(false);
  readonly isPaused = signal(false);
}

describe('MessageBubbleComponent', () => {
  let fixture: ComponentFixture<Host>;

  /** Waits for the Markdown, which renders asynchronously. */
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
  });

  it('renders a model message as Markdown', async () => {
    await fixture.whenStable();
    await settle();

    const bubble = fixture.nativeElement.querySelector('.bubble') as HTMLElement;
    expect(bubble.classList).not.toContain('user');
    expect(bubble.querySelector('strong')?.textContent).toBe('there');
    expect(bubble.textContent).not.toContain('**');
  });

  it('shows a user message as typed', async () => {
    fixture.componentInstance.isUser = true;
    await fixture.whenStable();

    const bubble = fixture.nativeElement.querySelector('.bubble') as HTMLElement;
    expect(bubble.classList).toContain('user');
    expect(bubble.textContent?.trim()).toBe('Hello **there**');
  });

  it('marks an interrupted answer as paused, then stopped', async () => {
    const mark = () => fixture.nativeElement.querySelector('.mark')?.textContent?.trim();
    await fixture.whenStable();
    expect(mark()).toBeUndefined();

    fixture.componentInstance.interrupted.set(true);
    fixture.componentInstance.isPaused.set(true);
    await fixture.whenStable();
    expect(mark()).toBe('Paused');

    fixture.componentInstance.isPaused.set(false);
    await fixture.whenStable();
    expect(mark()).toBe('Stopped');
  });
});
