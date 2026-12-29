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
