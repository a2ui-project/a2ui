/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// @vitest-environment jsdom

import '@angular/compiler';

import {Input} from '@angular/core';
import {ComponentFixture, TestBed} from '@angular/core/testing';
import {BrowserTestingModule, platformBrowserTesting} from '@angular/platform-browser/testing';
import {afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

import {
  MARKDOWN_RENDERER_SERVICE,
  MarkdownRendererService,
} from '../../../interfaces/markdown-renderer-service';
import {DefaultTextPart} from './default-text-part';

/** A pending `render` call that the test settles by hand. */
interface PendingRender {
  readonly markdown: string;
  readonly resolve: (html: string) => void;
  readonly reject: (error: unknown) => void;
}

/** Records every `render` call and leaves it pending. */
class FakeMarkdownRendererService implements MarkdownRendererService {
  readonly pending: PendingRender[] = [];

  render(markdown: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.pending.push({markdown, resolve, reject});
    });
  }
}

describe('DefaultTextPart', () => {
  let renderer: FakeMarkdownRendererService;
  let fixture: ComponentFixture<DefaultTextPart>;

  beforeAll(() => {
    TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
    // The Angular build adds this decorator to every `input()` field. This
    // spec runs without that build, so it declares the signal input itself.
    // `isSignal` is the option the build emits and is absent from the public
    // `Input` type.
    const signalInput = {isSignal: true, alias: 'uiMessageContent', required: true} as Input;
    Input(signalInput)(DefaultTextPart.prototype, 'uiMessageContent');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  function setText(text: string): void {
    fixture.componentRef.setInput('uiMessageContent', {
      type: 'ui_message_content',
      id: 'test-id',
      data: {kind: 'text', text},
      variant: 'default_text_part',
    });
    fixture.detectChanges();
  }

  /** Lets settled render promises run, then updates the host binding. */
  async function settle(): Promise<void> {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function createComponent(text: string): HTMLElement {
    renderer = new FakeMarkdownRendererService();
    TestBed.configureTestingModule({
      providers: [{provide: MARKDOWN_RENDERER_SERVICE, useValue: renderer}],
    });
    // This spec runs without the Angular build, so nothing inlines the
    // component's template and stylesheet files. The host binding under test
    // does not depend on either.
    TestBed.overrideComponent(DefaultTextPart, {
      set: {template: '', templateUrl: undefined, styleUrls: []},
    });
    fixture = TestBed.createComponent(DefaultTextPart);
    setText(text);
    return fixture.nativeElement as HTMLElement;
  }

  it('binds the rendered HTML to the host element', async () => {
    const host = createComponent('first');
    expect(renderer.pending.map(call => call.markdown)).toEqual(['first']);

    renderer.pending[0].resolve('<p>first</p>');
    await settle();

    expect(host.innerHTML).toBe('<p>first</p>');
  });

  it('keeps the newer render when an older render resolves after it', async () => {
    const host = createComponent('first');
    setText('second');
    expect(renderer.pending.map(call => call.markdown)).toEqual(['first', 'second']);

    renderer.pending[1].resolve('<p>second</p>');
    await settle();
    expect(host.innerHTML).toBe('<p>second</p>');

    renderer.pending[0].resolve('<p>first</p>');
    await settle();
    expect(host.innerHTML).toBe('<p>second</p>');
  });

  it('clears the host and logs the error when rendering rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = createComponent('first');
    renderer.pending[0].resolve('<p>first</p>');
    await settle();
    expect(host.innerHTML).toBe('<p>first</p>');

    setText('second');
    const failure = new Error('renderer failure');
    renderer.pending[1].reject(failure);
    await settle();

    expect(host.innerHTML).toBe('');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('[DefaultTextPart] Markdown rendering failed.', failure);
  });

  it('ignores a rejection from a render that a newer render replaced', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const host = createComponent('first');
    setText('second');

    renderer.pending[1].resolve('<p>second</p>');
    renderer.pending[0].reject(new Error('stale failure'));
    await settle();

    expect(host.innerHTML).toBe('<p>second</p>');
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
