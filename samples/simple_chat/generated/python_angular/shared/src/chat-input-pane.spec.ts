import {Component, signal} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';

import {ChatInputPaneComponent} from './chat-input-pane.component';
import {ChatStatus} from './chat-status';

@Component({
  imports: [ChatInputPaneComponent],
  template: `
    <app-chat-input-pane
      [status]="status()"
      [initialText]="initialText"
      (send)="calls.push('send ' + $event)"
      (pause)="calls.push('pause')"
      (resume)="calls.push('resume')"
      (cancel)="calls.push('cancel')"
    />
  `,
})
class Host {
  readonly status = signal<ChatStatus>('idle');
  initialText = '';
  readonly calls: string[] = [];
}

describe('ChatInputPaneComponent', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;

  async function pumpPane(status: ChatStatus, initialText = '') {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    host.initialText = initialText;
    host.status.set(status);
    await fixture.whenStable();
  }

  const field = () => fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
  const button = (name: string) =>
    fixture.nativeElement.querySelector(`button[aria-label="${name}"]`) as HTMLButtonElement | null;

  async function type(text: string) {
    field().value = text;
    field().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  it('sends the trimmed text and clears the field', async () => {
    await pumpPane('idle', ' Hi ');

    button('Send')!.click();
    await fixture.whenStable();

    expect(host.calls).toEqual(['send Hi']);
    expect(field().value).toBe('');
  });

  it('send is disabled for whitespace only', async () => {
    await pumpPane('idle', '   ');

    expect(button('Send')!.disabled).toBeTrue();
  });

  it('streaming offers pause next to send', async () => {
    await pumpPane('streaming');

    expect(field().placeholder).toBe('Add context, or pause');
    button('Pause')!.click();
    expect(host.calls).toEqual(['pause']);
    expect(button('Send')).not.toBeNull();
  });

  it('paused offers resume and cancel', async () => {
    await pumpPane('paused');

    button('Resume')!.click();
    button('Cancel')!.click();
    expect(host.calls).toEqual(['resume', 'cancel']);
    expect(button('Pause')).toBeNull();
  });

  it('typing while paused turns resume into send and resume', async () => {
    await pumpPane('paused');

    await type('I rent');
    expect(button('Resume')).toBeNull();

    button('Send and resume')!.click();
    expect(host.calls).toEqual(['send I rent']);
  });

  it('enter with an empty field resumes while paused', async () => {
    await pumpPane('paused');

    field().dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));

    expect(host.calls).toEqual(['resume']);
  });

  it('enter sends the text, and shift+enter does not', async () => {
    await pumpPane('idle');
    await type('Hi');

    field().dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', shiftKey: true}));
    expect(host.calls).toEqual([]);

    field().dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}));
    expect(host.calls).toEqual(['send Hi']);
  });
});
