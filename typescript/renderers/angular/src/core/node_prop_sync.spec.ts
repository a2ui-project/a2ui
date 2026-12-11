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

import {Component, EnvironmentInjector, NgZone, input, signal} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {
  type A2uiMetadata,
  type ComponentApi,
  ComponentModel,
  NodeResolver,
  SurfaceModel,
  getValue,
} from '@a2ui/web_core';
import {DynamicStringSchema} from '@a2ui/web_core/v0_9';
import {z} from 'zod';
import {AngularCatalog, createComponentImplementation} from '../catalog/types';
import {CatalogComponent} from './catalog_component';
import {ComponentBinder} from './component-binder.service';
import {
  componentAcceptsMetadata,
  hasSameBoundKeys,
  subscribeToNodeMetadata,
  subscribeToNodeProps,
} from './node_prop_sync';
import {initializeAngularReactivity} from './reactivity';
import type {BoundProperty} from './types';

@Component({
  selector: 'test-sync-with-metadata',
  template: '',
  standalone: true,
})
class WithMetadataComponent extends CatalogComponent<ComponentApi> {}

@Component({
  selector: 'test-sync-without-metadata',
  template: '',
  standalone: true,
})
class WithoutMetadataComponent {
  readonly props = input<Record<string, unknown>>({});
}

function makeBoundProp(raw: unknown): BoundProperty {
  return {
    value: signal(raw),
    raw,
    onUpdate: () => {},
  };
}

describe('node_prop_sync', () => {
  describe('hasSameBoundKeys', () => {
    it('returns false when boundProps is undefined or key count differs', () => {
      expect(hasSameBoundKeys(undefined, {text: 'a'})).toBeFalse();
      expect(hasSameBoundKeys({text: makeBoundProp('a')}, {text: 'a', other: 'b'})).toBeFalse();
    });

    it('returns true when keys and raw property definitions match', () => {
      const rawText = {path: '/greeting'};
      const boundProps = {text: makeBoundProp(rawText)};
      expect(hasSameBoundKeys(boundProps, {text: 'updated'}, {text: rawText})).toBeTrue();
    });

    it('returns false when a raw property definition changes', () => {
      const boundProps = {text: makeBoundProp({path: '/a'})};
      expect(hasSameBoundKeys(boundProps, {text: 'val'}, {text: {path: '/b'}})).toBeFalse();
    });
  });

  describe('componentAcceptsMetadata', () => {
    it('returns true for components declaring a metadata input and false otherwise', () => {
      expect(componentAcceptsMetadata(WithMetadataComponent)).toBeTrue();
      expect(componentAcceptsMetadata(WithoutMetadataComponent)).toBeFalse();
      expect(componentAcceptsMetadata(null)).toBeFalse();
      expect(componentAcceptsMetadata(undefined)).toBeFalse();
    });
  });

  describe('subscribeToNodeProps and subscribeToNodeMetadata', () => {
    beforeEach(() => {
      TestBed.configureTestingModule({providers: [ComponentBinder]});
      initializeAngularReactivity(TestBed.inject(EnvironmentInjector));
    });

    it('distinguishes in-place value updates from key additions and notifies metadata changes', async () => {
      const impl = createComponentImplementation(
        {
          name: 'SyncWidget',
          schema: z.object({
            text: DynamicStringSchema.optional(),
            other: DynamicStringSchema.optional(),
          }),
        },
        WithMetadataComponent,
      );
      const catalog = new AngularCatalog('sync-catalog', '0.9', [impl]);
      const surface = new SurfaceModel('sync-surf', catalog);
      surface.dataModel.set('/greeting', 'Hello');
      const model = new ComponentModel('root', 'SyncWidget', {text: {path: '/greeting'}}, catalog);
      surface.componentsModel.addComponent(model);

      const resolver = new NodeResolver(surface, catalog);
      const node = getValue(resolver.rootNode)!;
      const binder = TestBed.inject(ComponentBinder);
      const ngZone = TestBed.inject(NgZone);
      let boundProps = binder.bindNode(node);

      const onValuesChanged = jasmine.createSpy('onValuesChanged');
      const onKeysChanged = jasmine.createSpy('onKeysChanged').and.callFake(() => {
        binder.unbind(boundProps);
        boundProps = binder.bindNode(node);
      });
      const seenMetadata: Array<A2uiMetadata | undefined> = [];

      const stopProps = subscribeToNodeProps({
        node,
        ngZone,
        getBoundProps: () => boundProps,
        onValuesChanged,
        onKeysChanged,
      });
      const stopMetadata = subscribeToNodeMetadata({
        node,
        ngZone,
        onMetadataChanged: meta => {
          seenMetadata.push(meta);
        },
      });

      // Data-only change keeps keys and raw definitions identical.
      surface.dataModel.set('/greeting', 'Updated');
      TestBed.tick();
      expect(onValuesChanged).toHaveBeenCalledTimes(1);
      expect(onKeysChanged).not.toHaveBeenCalled();

      // Adding a property triggers rebinding.
      model.properties = {text: {path: '/greeting'}, other: 'Extra'};
      await new Promise<void>(resolve => setTimeout(resolve));
      TestBed.tick();
      expect(onKeysChanged).toHaveBeenCalledTimes(1);

      // Metadata updates propagate reactively.
      model.setExtension('badge', 'new');
      TestBed.tick();
      model.removeExtension('badge');
      TestBed.tick();
      expect(seenMetadata).toEqual([{extensions: {badge: 'new'}}, undefined]);

      stopProps();
      stopMetadata();
      binder.unbind(boundProps);
      resolver.dispose();
    });
  });
});
