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

import {A2uiRendererService, SurfaceComponent} from '@a2ui/angular';
import {ActionPayload} from '@a2ui/web_core';
import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import {MessageBubbleComponent} from '@simple-chat/shared';

import {AnswerUi} from './a2ui';

/**
 * A model answer: its parts in order, a bubble per run of text, a surface per
 * A2UI block, and a note where a block could not be shown. The last part
 * carries the answer's marks.
 *
 * Each answer has a renderer of its own, so its surfaces keep working after
 * later answers, and an id reused by mistake clashes with nothing.
 */
@Component({
  selector: 'app-model-answer',
  imports: [MessageBubbleComponent, SurfaceComponent],
  providers: [A2uiRendererService],
  template: `
    @for (part of answer().parts(); track $index) {
      @switch (part.kind) {
        @case ('text') {
          <app-message-bubble
            [text]="part.text"
            [interrupted]="interrupted() && $last"
            [isPaused]="isPaused() && $last"
          />
        }
        @case ('surface') {
          <div class="surface"><a2ui-v09-surface [surfaceId]="part.surfaceId" /></div>
        }
        @case ('error') {
          <p class="error">Could not show a part of this answer: {{ part.message }}</p>
        }
      }
    }
    @for (error of errors(); track $index) {
      <p class="error">Could not show a part of this answer: {{ error }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .surface {
      padding: 4px 12px;
    }
    .error {
      padding: 8px;
      color: var(--error, #b00);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ModelAnswerComponent {
  readonly answer = input.required<AnswerUi>();

  /** Whether the user paused this answer before it was finished. */
  readonly interrupted = input(false);

  /** Whether this interrupted answer can still be resumed. */
  readonly isPaused = input(false);

  /** What the user does on the surfaces of this answer. */
  readonly action = output<ActionPayload>();

  /** The messages the renderer rejected. */
  protected readonly errors = signal<string[]>([]);

  private readonly renderer = inject(A2uiRendererService);

  /** The answer whose messages were fed, and how many of its blocks. */
  private shown: AnswerUi | null = null;
  private fed = 0;

  constructor() {
    this.renderer.surfaceGroup.onAction.subscribe(action => this.action.emit(action));
    effect(() => {
      const answer = this.answer();
      // A resumed answer is read again from its start, so its surfaces are
      // made again too.
      if (answer !== this.shown) {
        const group = this.renderer.surfaceGroup;
        for (const id of [...group.surfacesMap.keys()]) group.deleteSurface(id);
        this.shown = answer;
        this.fed = 0;
        this.errors.set([]);
      }
      const blocks = answer.messages();
      for (; this.fed < blocks.length; this.fed++) {
        try {
          this.renderer.processMessages([...blocks[this.fed]]);
        } catch (error) {
          this.errors.update(errors => [...errors, String(error)]);
        }
      }
    });
  }
}
