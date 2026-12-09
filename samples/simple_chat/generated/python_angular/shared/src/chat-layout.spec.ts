import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';

import {ChatLayoutComponent} from './chat-layout.component';

@Component({
  imports: [ChatLayoutComponent],
  template: `
    <app-chat-layout>
      <div messages>
        <p>first</p>
        <p>second</p>
      </div>
      <div input>field</div>
    </app-chat-layout>
  `,
})
class Host {}

describe('ChatLayoutComponent', () => {
  it('puts the messages above the input, in order', async () => {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();

    const frame = fixture.nativeElement.querySelector('.frame') as HTMLElement;
    expect(frame.children.length).toBe(2);
    expect(frame.children[0].textContent).toBe('firstsecond');
    expect(frame.children[1].textContent).toBe('field');
  });
});
