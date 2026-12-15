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

import {
  AngularCatalog,
  BASIC_COMPONENTS,
  CatalogComponent,
  createComponentImplementation,
} from '@a2ui/angular';
import {ComponentApi} from '@a2ui/web_core';
import {ActionSchema, DynamicStringSchema} from '@a2ui/web_core/v1_0';
import {ChangeDetectionStrategy, Component, signal} from '@angular/core';
import {z} from 'zod';

import {MdCard, MdCarouselViewComponent} from '@simple-chat/shared';

/**
 * The catalog this chat renders: a few components of the A2UI basic catalog
 * and `MdCarousel`, under an id of its own. The agent derives the same
 * catalog, so it is what the model writes for.
 */
export const chatCatalogId = 'https://a2ui.org/samples/simple_chat/catalog.json';

/** The basic components the model may use; the carousel does the rest. */
const basicComponents = ['Text', 'Column', 'Row', 'Button'];

/** The prototype's carousel of Markdown cards as an A2UI component. */
export const MdCarouselApi = {
  name: 'MdCarousel',
  schema: z.object({
    items: z.array(z.object({title: z.string(), markdown: z.string()})),
    selected: DynamicStringSchema.optional(),
    onSelect: ActionSchema,
  }),
} satisfies ComponentApi;

/**
 * Pressing Select on a card writes its title to the `selected` path, then
 * fires `onSelect`, whose context and userMessage can read that path.
 */
@Component({
  selector: 'app-md-carousel',
  imports: [MdCarouselViewComponent],
  template: `<app-md-carousel-view [items]="props().items.value()" (select)="onSelect($event)" />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MdCarouselComponent extends CatalogComponent<typeof MdCarouselApi> {
  protected onSelect(card: MdCard) {
    const props = this.props();
    props.selected?.onUpdate(card.title);
    // The renderer resolves an action into a closure that dispatches it.
    (props.onSelect.value() as unknown as () => void)();
  }
}

/** The chat's catalog. */
export function chatCatalog(): AngularCatalog {
  return new AngularCatalog(
    chatCatalogId,
    '1.0',
    [
      ...BASIC_COMPONENTS.filter(component => basicComponents.includes(component.name)),
      createComponentImplementation(MdCarouselApi, MdCarouselComponent),
    ],
    // No functions, as in the catalog the agent derives.
    [],
  );
}

/** What the agent reads out of an answer, besides the thoughts and raw text. */
export type UiEvent =
  | {type: 'text'; text: string}
  | {type: 'a2ui'; messages: readonly unknown[]}
  | {type: 'a2ui_error'; message: string};

/**
 * A part of an answer as the user sees it: a run of text, a surface, or an
 * error where a block could not be shown.
 */
export type AnswerPart =
  | {kind: 'text'; text: string}
  | {kind: 'surface'; surfaceId: string}
  | {kind: 'error'; message: string};

/**
 * The text and surfaces of one answer, in the order the model wrote them.
 *
 * The agent streams the parts it reads out of the answer; the A2UI messages
 * of its blocks are kept here for the renderer of this answer to process.
 */
export class AnswerUi {
  readonly parts = signal<readonly AnswerPart[]>([]);

  /** The A2UI messages of each block, in order. */
  readonly messages = signal<readonly (readonly unknown[])[]>([]);

  add(event: UiEvent) {
    switch (event.type) {
      case 'text':
        this.parts.update(parts => {
          const last = parts.at(-1);
          return last?.kind === 'text'
            ? [...parts.slice(0, -1), {kind: 'text', text: last.text + event.text}]
            : [...parts, {kind: 'text', text: event.text}];
        });
        break;
      case 'a2ui':
        this.messages.update(messages => [...messages, event.messages]);
        // As the agent SDK's StreamedAnswer does: a surface shows where it is
        // created and goes when it is deleted, so a block that only updates a
        // surface of an earlier block shows nothing new.
        this.parts.update(parts => {
          const next = [...parts];
          for (const message of event.messages) {
            const created = surfaceIdOf(message, 'createSurface');
            if (
              created !== undefined &&
              !next.some(part => part.kind === 'surface' && part.surfaceId === created)
            ) {
              next.push({kind: 'surface', surfaceId: created});
            }
            const deleted = surfaceIdOf(message, 'deleteSurface');
            if (deleted !== undefined) {
              const index = next.findIndex(
                part => part.kind === 'surface' && part.surfaceId === deleted,
              );
              if (index >= 0) next.splice(index, 1);
            }
          }
          return next;
        });
        break;
      case 'a2ui_error':
        this.parts.update(parts => [...parts, {kind: 'error', message: event.message}]);
        break;
    }
  }
}

/** The surface that a message's action names, if the message holds that action. */
function surfaceIdOf(message: unknown, action: string): string | undefined {
  const body = (message as Record<string, unknown> | null)?.[action];
  if (!body || typeof body !== 'object') return undefined;
  const surfaceId = (body as Record<string, unknown>)['surfaceId'];
  return typeof surfaceId === 'string' ? surfaceId : undefined;
}
